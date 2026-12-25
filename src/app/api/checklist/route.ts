import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  checkVnEInvoiceXml,
  getRetrievalGuide,
  parseCsvLedger,
  renderHrRequestMessage,
  validateZeroActivityDeclaration,
  type RetrievalGuideSource,
  type TabularSourceKind,
} from "@nobitax/tax-engine";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  ConsentRequiredError,
  requireBaselineConsent,
  requireDocumentConsent,
} from "@/lib/consent/service";
import { requestIsSameOrigin } from "@/lib/atum/auth";
import { lookupBusinessTaxId } from "@/lib/nobi/business-lookup";
import { DECLARABLE_FACTS } from "@/lib/nobi/capabilities";
import { getRepository } from "@/lib/db";
import { callWorkerOcrRedact } from "@/lib/deliverables/worker-client";
import {
  evaluateEntityEvidence,
  evaluateFilingProfileGate,
  getEntityFilingProfileAsync,
  getOrCreateEntityIntakeState,
  isFilingProfileComplete,
  saveDeclaredFact,
  saveEntityFilingProfileAsync,
  saveEntityIntakeState,
  validateTaxId,
  type OverduePeriodInput,
} from "@/lib/nobi/state";

const OverduePeriodSchema = z.object({
  periodKey: z.string().min(4).max(16),
  taxYear: z.number().int().refine((y) => y === 2025 || y === 2026, {
    message: "Bản v1 chỉ hỗ trợ kỳ thuế năm 2025 hoặc 2026.",
  }),
  obligation: z.enum(["hkd_return", "pit_finalization"]),
  regime: z.enum(["ke_khai", "khoan", "exempt_notice", "pit_self_finalization"]),
  kind: z.enum(["never_filed", "filed_understated", "filed_paid_late"]),
  originalFiledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  declaredRevenueVnd: z.number().int().nonnegative().optional(),
  taxAlreadyPaidVnd: z
    .object({
      vat: z.number().int().nonnegative(),
      pit: z.number().int().nonnegative(),
      paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .optional(),
  plannedFilingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  plannedPaymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hasMitigatingCircumstances: z.boolean().optional(),
  inspectionStatus: z.enum(["none", "notice_received", "decision_announced"]),
});

const ChecklistActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("confirm_blurry_field"),
    entityId: z.string().min(1),
    expectedEvidenceRevision: z.number().int().positive(),
    fieldId: z.string().min(1),
    confirmedValue: z.number().int().nonnegative(),
  }),
  z.object({
    action: z.literal("mark_zero_activity"),
    entityId: z.string().min(1),
    expectedEvidenceRevision: z.number().int().positive(),
    source: z.string().min(1),
    period: z.string().min(1),
  }),
  z.object({
    action: z.literal("parse_uploaded_doc"),
    entityId: z.string().min(1).optional(),
    documentId: z.string().min(1).optional(),
    sourceKind: z.enum([
      "bank_statement",
      "misa_sales",
      "shopee_settlement",
      "tiktok_settlement",
      "einvoice_xml",
      "withholding_certificate",
      "ocr_photo",
    ]),
    periods: z.array(z.string().min(1)).optional(),
    payerKey: z.string().min(1).optional(),
    csvText: z.string().optional(),
    xmlText: z.string().optional(),
    rawOcrText: z.string().optional(),
    layoutSeparable: z.boolean().optional(),
    blurryFieldCandidates: z
      .array(
        z.object({
          fieldId: z.string().min(1),
          label: z.string().min(1),
          candidateValues: z.array(z.number().int().nonnegative()).min(1),
        }),
      )
      .optional(),
  }),
  z.object({
    action: z.literal("set_classification"),
    entityId: z.string().min(1).optional(),
    hkdMethod: z.enum(["percentage", "profit", "exempt", "unknown"]).optional(),
    freelancerClassification: z
      .enum(["salary_type", "business_income", "unclassified"])
      .optional(),
    knownSources: z.array(z.string().min(1)).optional(),
    declaredFact: z
      .object({
        fact: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        value: z.string().min(1).max(200),
        source: z.enum(["user_declared", "public_lookup"]).optional(),
      })
      .optional(),
  }),
  z.object({
    action: z.literal("set_filing_profile"),
    entityId: z.string().min(1).optional(),
    taxpayerName: z.string().min(2).max(200),
    taxCode: z.string().min(10).max(16),
    businessAddress: z.string().min(3).max(300),
    taxAuthority: z.string().min(3).max(200),
    hkdCategory: z
      .enum([
        "distribution",
        "services",
        "rental_agency",
        "production",
        "digital_content",
        "other",
      ])
      .optional(),
    sectorLine: z.string().max(160).optional(),
    resident: z.boolean().optional(),
    bankName: z.string().max(120).optional(),
    bankAccountNumber: z.string().max(32).optional(),
    bankHolderName: z.string().max(160).optional(),
    filingPeriod: z.enum(["year", "Q1", "Q2", "Q3", "Q4"]).optional(),
    signPlace: z.string().max(120).optional(),
    plannedFilingDate: z.string().max(20).optional(),
    plannedPaymentDate: z.string().max(20).optional(),
    phone: z.string().max(24).optional(),
    delayReason: z.string().max(500).optional(),
    overduePeriods: z.array(OverduePeriodSchema).max(12).optional(),
  }),
  z.object({
    action: z.literal("set_overdue_periods"),
    entityId: z.string().min(1).optional(),
    overduePeriods: z.array(OverduePeriodSchema).min(1).max(12),
    delayReason: z.string().max(500).optional(),
  }),
]);

function declaredFactNotSaved() {
  return NextResponse.json(
    {
      ok: false,
      error: "declared_fact_not_saved",
      message: "Hồ sơ vừa thay đổi nên thông tin chưa được lưu. Vui lòng tải lại và thử lại.",
    },
    { status: 409 },
  );
}

/**
 * GET /api/checklist — cell-level evidence checklist, detected gaps, blockers & retrieval guides.
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const repo = getRepository();
  const url = new URL(request.url);
  const entityId = url.searchParams.get("entityId") ?? undefined;
  const [entity, activeVersion] = await Promise.all([
    entityId
      ? repo.findTaxEntityById(auth.account.id, entityId)
      : repo.getActiveTaxEntity(auth.account.id),
    repo.getActiveVersion(),
  ]);

  if (!entity) {
    return NextResponse.json({ error: "no_active_entity" }, { status: 404 });
  }

  const isCommerceFreeSurface =
    request.headers.get("x-nobitax-surface") === "atum_bot" ||
    request.headers.get("x-nobitax-commerce-free") === "1";

  const [evaluated, filingProfile] = await Promise.all([
    evaluateEntityEvidence(entity, repo),
    isCommerceFreeSurface ? Promise.resolve(null) : getEntityFilingProfileAsync(entity),
  ]);

  const guideIds = new Set<RetrievalGuideSource>();
  for (const cell of evaluated.gapAnalysis.cells) {
    if (cell.guideId) {
      guideIds.add(cell.guideId as RetrievalGuideSource);
    } else if (cell.source === "bank_statement") {
      guideIds.add("bank");
    } else if (cell.source === "misa_sales") {
      guideIds.add("misa");
    } else if (cell.source === "shopee_settlement") {
      guideIds.add("shopee");
    } else if (cell.source === "tiktok_settlement") {
      guideIds.add("tiktok_shop");
    }
  }
  const guides = [...guideIds]
    .map((id) => getRetrievalGuide(id, activeVersion.legalDataAsOf))
    .filter((g): g is NonNullable<typeof g> => g !== null);

  return NextResponse.json({
    ok: true,
    entityId: entity.id,
    entityName: entity.customName,
    entityType: entity.entityType,
    taxYear: entity.taxYear,
    evidenceRevision: entity.evidenceRevision,
    evidenceSnapshotHash: evaluated.evidenceSnapshotHash,
    complete: evaluated.gapAnalysis.complete,
    doneCount: evaluated.gapAnalysis.doneCount,
    totalCount: evaluated.gapAnalysis.totalCount,
    checklistTitle: evaluated.gapAnalysis.checklistTitle,
    cells: evaluated.gapAnalysis.cells,
    blockers: evaluated.gapAnalysis.blockers,
    detectedUnmatchedSources: evaluated.gapAnalysis.detectedUnmatchedSources,
    missingSummaryList: evaluated.gapAnalysis.missingSummaryList,
    blurryFields: evaluated.state.blurryFields,
    zeroDeclarations: evaluated.state.zeroDeclarations,
    hkdMethod: evaluated.state.hkdMethod ?? null,
    freelancerClassification: evaluated.state.freelancerClassification ?? null,
    filingProfile: isCommerceFreeSurface ? null : (filingProfile ?? null),
    filingProfileComplete: isCommerceFreeSurface ? false : isFilingProfileComplete(filingProfile),
    filingProfileGates: isCommerceFreeSurface
      ? null
      : {
          filing_pack: evaluateFilingProfileGate(entity, filingProfile, "filing_pack"),
          tax_rescue: evaluateFilingProfileGate(entity, filingProfile, "tax_rescue"),
        },
    guides,
    hrRequestTemplate: renderHrRequestMessage({
      fullName: auth.account.displayName,
      taxYear: entity.taxYear,
    }),
  });
}

/**
 * POST /api/checklist — deterministic host actions:
 * - `confirm_blurry_field` (scope + evidenceRevision fenced)
 * - `mark_zero_activity` (revalidated via `validateZeroActivityDeclaration`, F1.5-03)
 * - `parse_uploaded_doc` (scoped `sensitive_doc_processing` consent gated; parses CSV/XML/OCR, invalidates conflicting zero-declarations F1.5-02)
 * - `set_classification` (stores explicit method/classification/declared fact)
 */
export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = ChecklistActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const repo = getRepository();
  const data = parsed.data;
  const activeVersion = await repo.getActiveVersion();

  return repo.withAccountLock(auth.account.id, async () => {
    const activeEntity = await repo.getActiveTaxEntity(auth.account.id);
    const targetEntity =
      "entityId" in data && data.entityId
        ? await repo.findTaxEntityById(auth.account.id, data.entityId)
        : activeEntity;

    if (!targetEntity) {
      return NextResponse.json({ error: "no_active_entity" }, { status: 404 });
    }

    if (data.action === "set_overdue_periods" || (data.action === "set_classification" && data.declaredFact)) {
      if (!/^Bearer +\S/i.test(request.headers.get("authorization") ?? "") && !requestIsSameOrigin(request)) {
        return NextResponse.json({ error: "forbidden" }, { status: 403 });
      }
      try {
        await requireBaselineConsent(auth.account.id, () => true, undefined, repo);
      } catch (error) {
        if (!(error instanceof ConsentRequiredError)) throw error;
        return NextResponse.json({ error: "consent_required" }, { status: 403 });
      }
      if (targetEntity.id !== activeEntity?.id) return declaredFactNotSaved();
    }

    if (data.action === "set_filing_profile") {
      if (
        request.headers.get("x-nobitax-surface") === "atum_bot" ||
        request.headers.get("x-nobitax-commerce-free") === "1"
      ) {
        return NextResponse.json(
          {
            ok: false,
            error: "first_party_web_only",
            message: "Thông tin định danh tờ khai chỉ được nhập trực tiếp trên trang web Nobitax.",
          },
          { status: 403 },
        );
      }
      const idCheck = validateTaxId(data.taxCode);
      if (!idCheck.valid) {
        return NextResponse.json(
          {
            ok: false,
            error: "invalid_tax_code",
            message: idCheck.reason,
          },
          { status: 422 },
        );
      }
      const existingProfile = await getEntityFilingProfileAsync(targetEntity);
      try {
        const saved = await saveEntityFilingProfileAsync(targetEntity, {
          taxpayerName: data.taxpayerName,
          taxCode: data.taxCode,
          businessAddress: data.businessAddress,
          taxAuthority: data.taxAuthority,
          hkdCategory: data.hkdCategory ?? existingProfile?.hkdCategory,
          sectorLine: data.sectorLine ?? existingProfile?.sectorLine,
          resident: data.resident ?? existingProfile?.resident,
          bankName: data.bankName ?? existingProfile?.bankName,
          bankAccountNumber:
            data.bankAccountNumber ?? existingProfile?.bankAccountNumber,
          bankHolderName: data.bankHolderName ?? existingProfile?.bankHolderName,
          filingPeriod: data.filingPeriod ?? existingProfile?.filingPeriod,
          signPlace: data.signPlace ?? existingProfile?.signPlace,
          plannedFilingDate:
            data.plannedFilingDate ?? existingProfile?.plannedFilingDate,
          plannedPaymentDate:
            data.plannedPaymentDate ?? existingProfile?.plannedPaymentDate,
          phone: data.phone ?? existingProfile?.phone,
          delayReason: data.delayReason ?? existingProfile?.delayReason,
          overduePeriods:
            (data.overduePeriods as OverduePeriodInput[] | undefined) ??
            existingProfile?.overduePeriods,
        });
        return NextResponse.json({
          ok: true,
          action: data.action,
          filingProfile: saved,
          filingProfileComplete: isFilingProfileComplete(saved),
          filingProfileGates: {
            filing_pack: evaluateFilingProfileGate(targetEntity, saved, "filing_pack"),
            tax_rescue: evaluateFilingProfileGate(targetEntity, saved, "tax_rescue"),
          },
        });
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            error: "filing_profile_persist_failed",
            message:
              err instanceof Error
                ? `Không thể lưu thông tin tờ khai (${err.message}). Vui lòng thử lại.`
                : "Không thể lưu thông tin tờ khai. Vui lòng thử lại.",
          },
          { status: 500 },
        );
      }
    }

    if (data.action === "set_overdue_periods") {
      const existing = await getEntityFilingProfileAsync(targetEntity);
      if (!existing || !isFilingProfileComplete(existing)) {
        const saved = await saveDeclaredFact(
          {
            entity: targetEntity,
            record: {
              fact: "overdue_periods",
              value: JSON.stringify(data.overduePeriods),
              date: activeVersion.legalDataAsOf,
              source: "user_declared",
              recordedAt: new Date().toISOString(),
            },
          },
          repo,
        );
        if (!saved) return declaredFactNotSaved();
        return NextResponse.json({
          ok: true,
          action: data.action,
          overduePeriods: data.overduePeriods,
          needsFilingProfile: true,
        });
      }
      try {
        const saved = await saveEntityFilingProfileAsync(targetEntity, {
          ...existing,
          overduePeriods: data.overduePeriods as OverduePeriodInput[],
          ...(data.delayReason?.trim() ? { delayReason: data.delayReason.trim() } : {}),
        });
        return NextResponse.json({
          ok: true,
          action: data.action,
          filingProfile: saved,
          overduePeriods: saved.overduePeriods ?? [],
          filingProfileGates: {
            filing_pack: evaluateFilingProfileGate(targetEntity, saved, "filing_pack"),
            tax_rescue: evaluateFilingProfileGate(targetEntity, saved, "tax_rescue"),
          },
        });
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            error: "filing_profile_persist_failed",
            message:
              err instanceof Error
                ? err.message
                : "Không thể lưu danh sách kỳ tồn đọng.",
          },
          { status: 500 },
        );
      }
    }

    if (data.action === "confirm_blurry_field") {
      if (
        !activeEntity ||
        activeEntity.id !== data.entityId ||
        activeEntity.evidenceRevision !== data.expectedEvidenceRevision
      ) {
        return NextResponse.json(
          {
            ok: false,
            error: "stale_scope_or_revision",
            message:
              "Nút xác nhận đã cũ sau khi đổi chủ thể hoặc tải chứng từ mới. Vui lòng làm mới danh mục.",
          },
          { status: 409 },
        );
      }
      const state = getOrCreateEntityIntakeState(targetEntity);
      const idx = state.blurryFields.findIndex((b) => b.fieldId === data.fieldId);
      if (idx === -1) {
        return NextResponse.json(
          { ok: false, error: "blurry_field_not_found" },
          { status: 404 },
        );
      }
      const existing = state.blurryFields[idx]!;
      state.blurryFields = [
        ...state.blurryFields.slice(0, idx),
        { ...existing, confirmedValue: data.confirmedValue },
        ...state.blurryFields.slice(idx + 1),
      ];
      saveEntityIntakeState(state);
      const evaluated = await evaluateEntityEvidence(targetEntity, repo);
      return NextResponse.json({
        ok: true,
        action: data.action,
        evidenceRevision: targetEntity.evidenceRevision,
        complete: evaluated.gapAnalysis.complete,
        doneCount: evaluated.gapAnalysis.doneCount,
        totalCount: evaluated.gapAnalysis.totalCount,
        cells: evaluated.gapAnalysis.cells,
        blockers: evaluated.gapAnalysis.blockers,
      });
    }

    if (data.action === "mark_zero_activity") {
      if (
        !activeEntity ||
        activeEntity.id !== data.entityId ||
        activeEntity.evidenceRevision !== data.expectedEvidenceRevision
      ) {
        return NextResponse.json(
          {
            ok: false,
            error: "stale_scope_or_revision",
            message:
              "Nút xác nhận không phát sinh đã cũ sau khi đổi chủ thể hoặc tải chứng từ mới.",
          },
          { status: 409 },
        );
      }
      const evaluated = await evaluateEntityEvidence(targetEntity, repo);
      const cellKey = `${data.source}:${data.period}`;
      const cell = evaluated.gapAnalysis.cells.find((c) => c.cellKey === cellKey);
      if (!cell) {
        return NextResponse.json(
          {
            ok: false,
            error: "zero_activity_refused",
            message: `Không tìm thấy hạng mục ${cellKey} hợp lệ để xác nhận không phát sinh.`,
          },
          { status: 422 },
        );
      }

      const check = validateZeroActivityDeclaration({
        cell,
        ledgerEntries: evaluated.state.ledgerEntries,
        sourceFilter: data.source,
        period: data.period,
      });
      if (!check.allowed) {
        return NextResponse.json(
          {
            ok: false,
            error: "zero_activity_refused",
            message: check.reason,
          },
          { status: 422 },
        );
      }

      const alreadyDeclared = evaluated.state.zeroDeclarations.some(
        (z) => z.cellKey === cellKey,
      );
      if (!alreadyDeclared) {
        evaluated.state.zeroDeclarations = [
          ...evaluated.state.zeroDeclarations,
          {
            cellKey,
            source: data.source,
            period: data.period,
            declaredAt: activeVersion.legalDataAsOf,
            evidenceRevision: targetEntity.evidenceRevision,
          },
        ];
        saveEntityIntakeState(evaluated.state);
      }

      const after = await evaluateEntityEvidence(targetEntity, repo);
      return NextResponse.json({
        ok: true,
        action: data.action,
        evidenceRevision: targetEntity.evidenceRevision,
        complete: after.gapAnalysis.complete,
        doneCount: after.gapAnalysis.doneCount,
        totalCount: after.gapAnalysis.totalCount,
        cells: after.gapAnalysis.cells,
        blockers: after.gapAnalysis.blockers,
      });
    }

    if (data.action === "set_classification") {
      if (data.declaredFact) {
        const { fact, value, source } = data.declaredFact;
        if (source === "public_lookup") {
          // Public provenance is earned by re-reading the gated registry.
          const code = value.split(" · ")[0]!;
          if (fact !== "counterparty_business_tax_id" || !/^\d{10}$/.test(code)) return declaredFactNotSaved();
          const { result } = await lookupBusinessTaxId(code, activeVersion.legalDataAsOf);
          const record = result.status === "ok" ? result.record : null;
          if (!record || value !== [record.taxCode, record.legalName, record.operatingStatusLabelVi].join(" · ")) {
            return declaredFactNotSaved();
          }
        } else if (fact === "counterparty_business_tax_id" ? !/^\d{10}(?:-?\d{3})?$/.test(value)
          : !Object.hasOwn(DECLARABLE_FACTS, fact) || !Object.hasOwn(DECLARABLE_FACTS[fact]!.values, value)) {
          return declaredFactNotSaved();
        }
        const saved = await saveDeclaredFact(
          {
            entity: targetEntity,
            record: {
              fact: data.declaredFact.fact,
              value: data.declaredFact.value,
              date: activeVersion.legalDataAsOf,
              source: data.declaredFact.source ?? "user_declared",
              recordedAt: new Date().toISOString(),
            },
          },
          repo,
        );
        if (!saved) return declaredFactNotSaved();
      }
      const state = getOrCreateEntityIntakeState(targetEntity);
      if (data.hkdMethod) state.hkdMethod = data.hkdMethod;
      if (data.freelancerClassification) {
        state.freelancerClassification = data.freelancerClassification;
      }
      if (data.knownSources) {
        state.knownSources = data.knownSources;
      }
      saveEntityIntakeState(state);
      const after = await evaluateEntityEvidence(targetEntity, repo);
      return NextResponse.json({
        ok: true,
        action: data.action,
        evidenceRevision: targetEntity.evidenceRevision,
        complete: after.gapAnalysis.complete,
        doneCount: after.gapAnalysis.doneCount,
        totalCount: after.gapAnalysis.totalCount,
        hkdMethod: state.hkdMethod ?? null,
        freelancerClassification: state.freelancerClassification ?? null,
      });
    }

    // `parse_uploaded_doc`: strictly requires scoped `sensitive_doc_processing` grant!
    try {
      await requireDocumentConsent(auth.account.id, () => true, undefined, repo);
    } catch (err) {
      if (err instanceof ConsentRequiredError) {
        return NextResponse.json(
          {
            ok: false,
            error: "document_consent_required",
            purpose: err.purpose,
            message:
              "Cần xác nhận đồng ý xử lý chứng từ (sensitive_doc_processing) trước khi đọc và đối soát chứng từ.",
          },
          { status: 403 },
        );
      }
      throw err;
    }

    const bumpedEntity = await repo.bumpEntityEvidenceRevision(
      auth.account.id,
      targetEntity.id,
    );
    const state = getOrCreateEntityIntakeState(bumpedEntity);
    const docId = data.documentId ?? `doc_${randomUUID()}`;
    let parseDetails: Record<string, unknown> = {};

    if (data.sourceKind === "einvoice_xml") {
      const xml = data.xmlText ?? "";
      const report = checkVnEInvoiceXml(xml, {
        expectedTaxYear: bumpedEntity.taxYear,
      });
      state.invoiceXmlByDocId[docId] = xml;
      parseDetails = { invoiceReport: report };
    } else if (data.sourceKind === "withholding_certificate") {
      if (data.payerKey && !state.uploadedCertificatesForPayers.includes(data.payerKey)) {
        state.uploadedCertificatesForPayers = [
          ...state.uploadedCertificatesForPayers,
          data.payerKey,
        ];
      }
      parseDetails = { payerKey: data.payerKey ?? null };
    } else if (data.sourceKind === "ocr_photo") {
      const ocr = await callWorkerOcrRedact({
        raw_text: data.rawOcrText ?? "",
        consent_granted: true,
        layout_separable: data.layoutSeparable ?? true,
      });
      if (ocr.status === "refused") {
        return NextResponse.json(
          {
            ok: false,
            error: "unredactable_photo_refused",
            message: ocr.refusal_message,
          },
          { status: 422 },
        );
      }
      if (data.blurryFieldCandidates && data.blurryFieldCandidates.length > 0) {
        for (const bf of data.blurryFieldCandidates) {
          state.blurryFields.push({
            fieldId: bf.fieldId,
            documentId: docId,
            label: bf.label,
            candidateValues: bf.candidateValues,
            evidenceRevision: bumpedEntity.evidenceRevision,
          });
        }
      } else {
        for (const cf of ocr.candidate_fields) {
          if (typeof cf.value === "number") {
            state.blurryFields.push({
              fieldId: `${docId}_${cf.field_key}`,
              documentId: docId,
              label: cf.label,
              candidateValues: [cf.value],
              evidenceRevision: bumpedEntity.evidenceRevision,
            });
          }
        }
      }
      parseDetails = { ocr };
    } else {
      // Tabular source: bank_statement | misa_sales | shopee_settlement | tiktok_settlement
      const tabularKind = data.sourceKind as TabularSourceKind;
      const existingPeriods = new Set<string>(
        state.uploadedSourcesByPeriod[tabularKind] ?? [],
      );
      for (const p of data.periods ?? []) {
        existingPeriods.add(p);
      }

      if (data.csvText) {
        const parsedCsv = parseCsvLedger(data.csvText, tabularKind);
        state.ledgerEntries = [...state.ledgerEntries, ...parsedCsv.entries];
        for (const entry of parsedCsv.entries) {
          const month = Number(entry.date.slice(5, 7));
          const q = `Q${Math.ceil(month / 3)}`;
          existingPeriods.add(q);
        }
        parseDetails = {
          entryCount: parsedCsv.entries.length,
          totalInflow: parsedCsv.totalInflow,
          selfCheckPassed: parsedCsv.selfCheckPassed,
          rejectedRows: parsedCsv.rejectedRows,
        };
      }
      state.uploadedSourcesByPeriod[tabularKind] = [...existingPeriods].sort();
    }

    saveEntityIntakeState(state);
    const after = await evaluateEntityEvidence(bumpedEntity, repo);

    return NextResponse.json({
      ok: true,
      action: data.action,
      documentId: docId,
      evidenceRevision: bumpedEntity.evidenceRevision,
      evidenceSnapshotHash: after.evidenceSnapshotHash,
      complete: after.gapAnalysis.complete,
      doneCount: after.gapAnalysis.doneCount,
      totalCount: after.gapAnalysis.totalCount,
      cells: after.gapAnalysis.cells,
      blockers: after.gapAnalysis.blockers,
      invalidatedZeroDeclarations: after.gapAnalysis.invalidatedZeroDeclarations,
      parseDetails,
    });
  });
}
