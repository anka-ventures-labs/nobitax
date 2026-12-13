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
  requireDocumentConsent,
} from "@/lib/consent/service";
import { getRepository } from "@/lib/db";
import { callWorkerOcrRedact } from "@/lib/deliverables/worker-client";
import {
  evaluateEntityEvidence,
  getEntityFilingProfileAsync,
  getOrCreateEntityIntakeState,
  isFilingProfileComplete,
  saveEntityFilingProfileAsync,
  saveEntityIntakeState,
} from "@/lib/nobi/state";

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
        fact: z.string().min(1),
        value: z.string().min(1),
        source: z.enum(["user_declared", "public_lookup"]).optional(),
      })
      .optional(),
  }),
  z.object({
    action: z.literal("set_filing_profile"),
    entityId: z.string().min(1).optional(),
    taxpayerName: z.string().min(1).max(200),
    taxCode: z.string().min(10).max(14),
    businessAddress: z.string().min(3).max(300),
    taxAuthority: z.string().min(2).max(200),
    sectorLine: z.string().max(160).optional(),
    plannedFilingDate: z.string().max(20).optional(),
    delayReason: z.string().max(500).optional(),
  }),
]);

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
  const entity = entityId
    ? await repo.findTaxEntityById(auth.account.id, entityId)
    : await repo.getActiveTaxEntity(auth.account.id);

  if (!entity) {
    return NextResponse.json({ error: "no_active_entity" }, { status: 404 });
  }

  const activeVersion = await repo.getActiveVersion();
  const [evaluated, filingProfile] = await Promise.all([
    evaluateEntityEvidence(entity, repo),
    getEntityFilingProfileAsync(entity),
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
    filingProfile: filingProfile ?? null,
    filingProfileComplete: isFilingProfileComplete(filingProfile),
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

    if (data.action === "set_filing_profile") {
      const saved = await saveEntityFilingProfileAsync(targetEntity, {
        taxpayerName: data.taxpayerName,
        taxCode: data.taxCode,
        businessAddress: data.businessAddress,
        taxAuthority: data.taxAuthority,
        sectorLine: data.sectorLine,
        plannedFilingDate: data.plannedFilingDate,
        delayReason: data.delayReason,
      });
      return NextResponse.json({
        ok: true,
        action: data.action,
        filingProfile: saved,
        filingProfileComplete: isFilingProfileComplete(saved),
      });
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
      const state = getOrCreateEntityIntakeState(targetEntity);
      if (data.hkdMethod) state.hkdMethod = data.hkdMethod;
      if (data.freelancerClassification) {
        state.freelancerClassification = data.freelancerClassification;
      }
      if (data.knownSources) {
        state.knownSources = data.knownSources;
      }
      if (data.declaredFact) {
        state.declaredFacts[data.declaredFact.fact] = {
          fact: data.declaredFact.fact,
          value: data.declaredFact.value,
          date: activeVersion.legalDataAsOf,
          source: data.declaredFact.source ?? "user_declared",
          recordedAt: new Date().toISOString(),
        };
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
      const existingPeriods = new Set(state.uploadedSourcesByPeriod[tabularKind] ?? [  z.object({
    action: z.literal("set_filing_profile"),
    entityId: z.string().min(1).optional(),
    taxpayerName: z.string().min(1).max(200),
    taxCode: z.string().min(10).max(14),
    businessAddress: z.string().min(3).max(300),
    taxAuthority: z.string().min(2).max(200),
    sectorLine: z.string().max(160).optional(),
    plannedFilingDate: z.string().max(20).optional(),
    delayReason: z.string().max(500).optional(),
  }),
]);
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
