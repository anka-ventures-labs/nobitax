import { createHash, randomUUID } from "node:crypto";
import {
  runDurableArtifactWorkflow,
  type DurableArtifactWorkflowResult,
  type WorkflowLeasePort,
  type WorkflowStorePort,
} from "@anka-ventures/expert-workflows";
import type { RiskAuditOutput } from "@nobitax/tax-engine";
import {
  findEntitlementByIdAsync,
  saveEntitlementAsync,
  type EntitlementRecord,
} from "@/lib/commerce/store";
import {
  captureDocumentConsentCheckpoint,
  recheckDocumentConsentCheckpoint,
  requireDocumentConsent,
} from "@/lib/consent/service";
import {
  getRepository,
  type NobitaxRepository,
} from "@/lib/db";
import {
  computeDeterministicRiskAudit,
  evaluateEntityEvidence,
  evaluateFilingProfileGate,
  getEntityFilingProfileAsync,
  getOrCreateEntityIntakeState,
  saveEntityIntakeState,
  type FilingProfile,
} from "@/lib/nobi/state";
import {
  generatePersonalizedAdvisorMemo,
  type AdvisorMemo,
} from "./advisor-memo";
import {
  buildDated30DayActionPlan,
  buildDossierVisualWalkthroughs,
  buildNamedFieldMapping,
  computePreparedDeliverable,
  type PreparedEngineComputation,
} from "./prepared-computation";
import { getStorageAdapter, type VaultStorageAdapter } from "@/lib/storage";
import {
  claimWorkflowLeaseAsync,
  commitWorkflowCheckpointAsync,
  commitWorkflowPublicationAsync,
  findDeliverableRunByIdAsync,
  getExternalCallIntentAsync,
  openWorkflowCheckpointAsync,
  openWorkflowPublicationAsync,
  recordWorkflowHoldAsync,
  releaseWorkflowLeaseAsync,
  saveDeliverableRunAsync,
  saveExternalCallIntentAsync,
  verifyWorkflowLeaseAsync,
  type DeliverableRunRecord,
  type PreExportReceiptRecord,
  type StoredArtifactFile,
} from "./store";
import {
  buildDraftWatermark,
  renderDeliverableWithWorker,
  type WorkerRenderResponse,
} from "./worker-client";

export const DELIVERABLE_STAGE_LABELS = {
  prepare: "1/4 · Đang kiểm tra và chuẩn hóa chứng từ",
  interpret: "2/4 · Đang đối chiếu luật thuế & tính toán chi tiết",
  render: "3/4 · Đang tạo báo cáo, bảng Excel và lịch thuế",
  publish: "4/4 · Đang hoàn tất và lưu vào Kho hồ sơ",
} as const;

export const PRE_EXPORT_MODAL_COPY = {
  title: "Xác nhận trước khi tải bản nháp",
  checkboxLabel:
    "Tôi đã hiểu đây là bản nháp tham khảo và sẽ tự kiểm tra trước khi nộp.",
  ctaLabel: "Tải bộ hồ sơ",
} as const;

interface WorkerEntrySnapshot {
  date: string;
  voucher_no: string;
  description: string;
  quarter: "Q1" | "Q2" | "Q3" | "Q4";
  sector_line: string;
  gross_revenue_vnd: number;
  platform_vat_withheld_vnd: number;
  platform_pit_withheld_vnd: number;
  source_note: string;
}

interface PreparedSnapshot {
  runId: string;
  accountId: string;
  entityId: string;
  entityName: string;
  entityType: string;
  taxpayerKey: string;
  taxYear: number;
  sku: "risk_audit" | "filing_pack" | "tax_rescue";
  asOfDate: string;
  versionSetId: string;
  evidenceRevision: number;
  evidenceSnapshotHash: string;
  totalRevenueVnd: number;
  deductibleExpensesVnd: number;
  hkdMethod: string;
  softwareStack: string[];
  filingProfile: FilingProfile | null;
  profileComplete: boolean;
  computed: PreparedEngineComputation;
  workerEntries: WorkerEntrySnapshot[];
  zeroActivityDeclarations: Array<{
    source: string;
    period: string;
    declared_at: string;
  }>;
  audit: RiskAuditOutput;
  consentCheckpoint: Awaited<ReturnType<typeof captureDocumentConsentCheckpoint>>;
}

function quarterFromCivilDate(dateStr: string): "Q1" | "Q2" | "Q3" | "Q4" {
  const m = Number(dateStr.split("-")[1] ?? "1");
  if (m <= 3) return "Q1";
  if (m <= 6) return "Q2";
  if (m <= 9) return "Q3";
  return "Q4";
}

interface InterpretedDigest {
  summaryVi: string;
  actionPlanSteps: string[];
  advisorMemo: AdvisorMemo;
  intentKey: string;
}

interface RenderedBundle {
  workerResponse: WorkerRenderResponse;
}

export interface PublishReceipt {
  runId: string;
  publicationKey: string;
  storedArtifacts: StoredArtifactFile[];
  publishedAt: string;
}

function createHostWorkflowPorts(repo: NobitaxRepository): {
  leases: WorkflowLeasePort;
  store: WorkflowStorePort;
} {
  const leases: WorkflowLeasePort = {
    async claimRun({ runId }) {
      const leaseToken = `lease_${randomUUID()}`;
      const acquired = await claimWorkflowLeaseAsync(runId, leaseToken, repo);
      if (!acquired) {
        return { status: "busy", reason: "Run already holds an active lease." };
      }
      return { status: "acquired", leaseToken };
    },
    async releaseRun({ runId, leaseToken }) {
      await releaseWorkflowLeaseAsync(runId, leaseToken, repo);
    },
  };

  const store: WorkflowStorePort = {
    async openCheckpoint({ runId, leaseToken, stageId }) {
      if (!(await verifyWorkflowLeaseAsync(runId, leaseToken, repo))) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      const claimToken = `chk_${stageId}_${randomUUID()}`;
      return openWorkflowCheckpointAsync(runId, stageId, claimToken, repo);
    },

    async commitCheckpoint({ runId, leaseToken, stageId, claimToken, output }) {
      if (!(await verifyWorkflowLeaseAsync(runId, leaseToken, repo))) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      return commitWorkflowCheckpointAsync(runId, stageId, claimToken, output, repo);
    },

    async openPublication({ runId, leaseToken, publicationKey }) {
      if (!(await verifyWorkflowLeaseAsync(runId, leaseToken, repo))) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      const claimToken = `pub_${randomUUID()}`;
      return openWorkflowPublicationAsync(runId, publicationKey, claimToken, repo);
    },

    async commitPublication({ runId, leaseToken, publicationKey, claimToken, receipt }) {
      if (!(await verifyWorkflowLeaseAsync(runId, leaseToken, repo))) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      return commitWorkflowPublicationAsync(
        runId,
        publicationKey,
        claimToken,
        receipt,
        repo,
      );
    },

    async recordHold({ runId, phase, status, reason }) {
      await recordWorkflowHoldAsync({ runId, phase, status, reason }, repo);
      const run = await findDeliverableRunByIdAsync(runId, repo);
      if (run) {
        const preserveExplicit =
          run.status === "cancelled" ||
          run.status === "failed" ||
          run.status === "held_for_evidence";
        const nextStatus = preserveExplicit
          ? run.status
          : status === "uncertain"
            ? "needs_operator"
            : "held_for_evidence";
        await saveDeliverableRunAsync(
          {
            ...run,
            status: nextStatus,
            holdReason: preserveExplicit ? (run.holdReason ?? reason) : reason,
            updatedAt: new Date().toISOString(),
          },
          repo,
        );
      }
    },
  };

  return { leases, store };
}

export interface AdmitAndExecuteDeliverableOptions {
  repo?: NobitaxRepository;
  storage?: VaultStorageAdapter;
  workerUrl?: string;
  hmacSecret?: string;
  fetchImpl?: typeof fetch;
  allowTestFixtureXlsx?: boolean;
  /** Optional test hook to simulate crash / unacknowledged external call (F1.5-11) or consent withdrawal / erasure race mid-run */
  onBeforeStage?: (
    stage: "prepare" | "interpret" | "render" | "publish",
    runId: string,
  ) => Promise<void>;
  simulateUncertainPhase?: "interpret" | "publish";
}

/**
 * Admit a durable deliverable run for an entitlement and execute it via `@anka-ventures/expert-workflows`
 * (`runDurableArtifactWorkflow`: prepare -> interpret -> render -> publish).
 */
export async function admitAndExecuteDeliverableRun(
  entitlement: EntitlementRecord,
  options: AdmitAndExecuteDeliverableOptions = {},
): Promise<{
  run: DeliverableRunRecord;
  workflowResult: DurableArtifactWorkflowResult<RenderedBundle, PublishReceipt>;
}> {
  const repo = options.repo ?? getRepository();
  const storage = options.storage ?? getStorageAdapter();
  const activeVersion = await repo.getActiveVersion();

  const runId = entitlement.deliverableRunId || `run_${randomUUID()}`;
  const now = new Date().toISOString();

  let runRecord = await findDeliverableRunByIdAsync(runId, repo);
  if (!runRecord) {
    const entity = await repo.findTaxEntityById(
      entitlement.accountId,
      entitlement.entityId,
    );
    const evaluated = entity ? await evaluateEntityEvidence(entity, repo) : null;
    runRecord = await saveDeliverableRunAsync(
      {
        id: runId,
        entitlementId: entitlement.id,
        accountId: entitlement.accountId,
        entityId: entitlement.entityId,
        taxYear: entitlement.taxYear,
        sku: entitlement.sku,
        versionSetId: activeVersion.versionSetId,
        asOfDate: activeVersion.legalDataAsOf,
        evidenceRevision: entity?.evidenceRevision ?? 1,
        evidenceSnapshotHash: evaluated?.evidenceSnapshotHash ?? "",
        consentCheckpointJson: null,
        status: "queued",
        currentStage: null,
        stageLabelsCompleted: [],
        holdReason: null,
        watermark: null,
        artifacts: [],
        scorecard: null,
        preExportReceipts: [],
        createdAt: now,
        updatedAt: now,
      },
      repo,
    );
  }

  const { leases, store } = createHostWorkflowPorts(repo);

  const workflowResult = await runDurableArtifactWorkflow<
    PreparedSnapshot,
    InterpretedDigest,
    RenderedBundle,
    PublishReceipt
  >({
    runId,
    leases,
    store,
    executors: {
      prepare: async () => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("prepare", runId);
        }
        const current = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...current,
            status: "running",
            currentStage: "prepare",
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        const entity = await repo.findTaxEntityById(
          entitlement.accountId,
          entitlement.entityId,
        );
        if (!entity) {
          return { status: "refused", reason: "Active tax entity not found." };
        }

        const evaluated = await evaluateEntityEvidence(entity, repo);
        if (!evaluated.gapAnalysis.complete) {
          await saveDeliverableRunAsync(
            {
              ...(await findDeliverableRunByIdAsync(runId, repo))!,
              status: "held_for_evidence",
              holdReason: "evidence_incomplete_at_prepare",
              updatedAt: new Date().toISOString(),
            },
            repo,
          );
          return {
            status: "refused",
            reason: `evidence_incomplete:${evaluated.gapAnalysis.missingSummaryList.join("; ")}`,
          };
        }

        const filingProfile = await getEntityFilingProfileAsync(entity);
        const resolvedSku: "risk_audit" | "filing_pack" | "tax_rescue" =
          entitlement.sku === "tax_rescue"
            ? "tax_rescue"
            : entitlement.sku === "filing_pack"
              ? "filing_pack"
              : "risk_audit";

        const profileGate = evaluateFilingProfileGate(
          entity,
          filingProfile,
          resolvedSku,
        );
        if (!profileGate.complete) {
          await saveDeliverableRunAsync(
            {
              ...(await findDeliverableRunByIdAsync(runId, repo))!,
              status: "held_for_evidence",
              holdReason: `filing_profile_incomplete:${profileGate.missing.join(",")}`,
              updatedAt: new Date().toISOString(),
            },
            repo,
          );
          return {
            status: "refused",
            reason: `filing_profile_incomplete:${profileGate.missing.join(",")}`,
          };
        }

        const consentCheckpoint = await captureDocumentConsentCheckpoint(
          entitlement.accountId,
          repo,
        );
        const audit = computeDeterministicRiskAudit(
          evaluated,
          activeVersion.legalDataAsOf,
          activeVersion.versionSetId,
        );
        const computed = computePreparedDeliverable({
          evaluated,
          filingProfile,
          sku: resolvedSku,
          asOfDate: activeVersion.legalDataAsOf,
          versionSetId: activeVersion.versionSetId,
        });
        if (computed.holdReason) {
          await saveDeliverableRunAsync(
            {
              ...(await findDeliverableRunByIdAsync(runId, repo))!,
              status: "held_for_evidence",
              holdReason: computed.holdReason,
              updatedAt: new Date().toISOString(),
            },
            repo,
          );
          return {
            status: "refused",
            reason: computed.holdReason,
          };
        }

        const intake = evaluated.state;
        const sectorLabel =
          computed.hkdCategoryLabelVi ?? "Phân phối, cung cấp hàng hóa";
        const workerEntries: WorkerEntrySnapshot[] = intake.ledgerEntries
          .filter((e) => e.direction === "inflow")
          .map((e, idx) => ({
            date: e.date,
            voucher_no: `${e.sourceKind.toUpperCase()}-${String(idx + 1).padStart(3, "0")}`,
            description: `Doanh thu đối chiếu từ ${e.sourceKind} (${e.counterpartyKey})`,
            quarter: quarterFromCivilDate(e.date),
            sector_line: sectorLabel,
            gross_revenue_vnd: Math.max(0, Math.round(e.amount)),
            platform_vat_withheld_vnd: Math.max(0, Math.round(e.taxWithheldVat ?? 0)),
            platform_pit_withheld_vnd: Math.max(0, Math.round(e.taxWithheldPit ?? 0)),
            source_note: e.sourceKind,
          }));
        const zeroActivityDeclarations = intake.zeroDeclarations.map((z) => ({
          source: z.source,
          period: z.period,
          declared_at: z.declaredAt,
        }));

        const prepared: PreparedSnapshot = {
          runId,
          accountId: entitlement.accountId,
          entityId: entity.id,
          entityName: entity.customName,
          entityType: entity.entityType,
          taxpayerKey: entity.taxpayerKey,
          taxYear: entity.taxYear,
          sku: resolvedSku,
          asOfDate: activeVersion.legalDataAsOf,
          versionSetId: activeVersion.versionSetId,
          evidenceRevision: entity.evidenceRevision,
          evidenceSnapshotHash: evaluated.evidenceSnapshotHash,
          totalRevenueVnd: computed.totalRevenueVnd,
          deductibleExpensesVnd: computed.deductibleExpensesVnd,
          hkdMethod: intake.hkdMethod ?? "percentage",
          softwareStack: entity.softwareStack,
          filingProfile,
          profileComplete: profileGate.complete,
          computed,
          workerEntries,
          zeroActivityDeclarations,
          audit,
          consentCheckpoint,
        };

        const afterPrepare = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...afterPrepare,
            evidenceRevision: entity.evidenceRevision,
            evidenceSnapshotHash: evaluated.evidenceSnapshotHash,
            consentCheckpointJson: consentCheckpoint
              ? (consentCheckpoint as unknown as Record<string, unknown>)
              : null,
            stageLabelsCompleted: [DELIVERABLE_STAGE_LABELS.prepare],
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        return { status: "acquired", answer: Promise.resolve(prepared) };
      },

      interpret: async ({ prepared }) => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("interpret", runId);
        }
        const current = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...current,
            currentStage: "interpret",
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        // F1.5-11: External call intent ledger — never repeat an unacknowledged external call automatically!
        const intentKey = `intent:${runId}:interpret`;
        const requestHash = createHash("sha256")
          .update(`${runId}:${prepared.evidenceSnapshotHash}:${prepared.versionSetId}`)
          .digest("hex");
        const existingIntent = await getExternalCallIntentAsync(intentKey, repo);
        if (existingIntent?.status === "started") {
          await saveExternalCallIntentAsync(
            {
              ...existingIntent,
              status: "needs_operator",
              updatedAt: new Date().toISOString(),
            },
            repo,
          );
          return {
            status: "uncertain",
            reason:
              "Uncertain prior interpret call without acknowledgement — reconciled to operator queue without automatic retry.",
          };
        }
        if (existingIntent?.status === "acknowledged" && existingIntent.storedResponse) {
          return {
            status: "cached",
            output: existingIntent.storedResponse as InterpretedDigest,
          };
        }

        const intentNow = new Date().toISOString();
        await saveExternalCallIntentAsync(
          {
            idempotencyKey: intentKey,
            runId,
            phase: "interpret",
            requestHash,
            status: "started",
            createdAt: intentNow,
            updatedAt: intentNow,
          },
          repo,
        );

        if (options.simulateUncertainPhase === "interpret") {
          return {
            status: "uncertain",
            reason: "Simulated crash during interpret call before acknowledgement (F1.5-11).",
          };
        }

        const urgentSteps = prepared.audit.categories
          .filter((c) => c.severity === "red" || c.severity === "yellow")
          .map((c) => `${c.id}: ${c.nextStep}`);

        const comp = prepared.computed;
        // S0 / TA-8: Strictly closed-enum facts ONLY (zero delayReason, zero free text, zero PII!)
        const advisorMemo = await generatePersonalizedAdvisorMemo({
          accountId: prepared.accountId,
          sku: prepared.sku,
          entityType: prepared.entityType,
          taxYear: prepared.taxYear,
          totalRevenueVnd: comp.totalRevenueVnd,
          deductibleExpensesVnd: comp.deductibleExpensesVnd,
          hkdMethod: comp.workerMethod,
          categories: comp.hkdCategory ? [comp.hkdCategory] : [],
          formCode: comp.formCode,
          vatPayableVnd: comp.vatPayableVnd,
          pitPayableVnd: comp.pitPayableVnd,
          pitReliefVnd: comp.pitReliefVnd,
          pitBalanceDirection: comp.pitBalanceDirection,
          riskCodes: prepared.audit.categories.map((c) => ({
            id: c.id,
            severity: c.severity,
          })),
          softwareStack: prepared.softwareStack,
          filingDaysLate: comp.maxFilingDaysLate,
          interestDays: comp.maxInterestDays,
          lateInterestVnd: comp.totalLateInterestVnd,
          penaltyRangeVnd:
            prepared.sku === "tax_rescue" && comp.totalPenaltyMaxVnd > 0
              ? { min: comp.totalPenaltyMinVnd, max: comp.totalPenaltyMaxVnd }
              : undefined,
          rescueActionKinds: comp.rescuePeriods.map((r) => r.actionKind),
          escalationRequired: comp.escalationRequired,
        });

        const digest: InterpretedDigest = {
          summaryVi: advisorMemo.headline,
          actionPlanSteps:
            advisorMemo.strategicRecommendations.length > 0
              ? [...advisorMemo.strategicRecommendations]
              : urgentSteps.length > 0
                ? urgentSteps
                : [
                    "Lưu giữ đầy đủ chứng từ kế toán và sao kê theo quy định 5 năm.",
                    "Theo dõi lịch hạn nộp tờ khai cá nhân (.ics) đính kèm.",
                  ],
          advisorMemo,
          intentKey,
        };

        await saveExternalCallIntentAsync(
          {
            idempotencyKey: intentKey,
            runId,
            phase: "interpret",
            requestHash,
            status: "acknowledged",
            storedResponse: digest,
            createdAt: intentNow,
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        const afterInterpret = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...afterInterpret,
            stageLabelsCompleted: [
              DELIVERABLE_STAGE_LABELS.prepare,
              DELIVERABLE_STAGE_LABELS.interpret,
            ],
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        return { status: "acquired", answer: Promise.resolve(digest) };
      },

      render: async ({ prepared, interpretation }) => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("render", runId);
        }
        const current = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...current,
            currentStage: "render",
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        const comp = prepared.computed;
        const fp = prepared.filingProfile;
        const workerFindings = prepared.audit.categories.map((c) => ({
          id: c.id,
          severity: c.severity,
          summary: c.summary,
          evidence_used:
            c.missingEvidence && c.missingEvidence.length > 0
              ? `Thiếu: ${c.missingEvidence.join("; ")}`
              : "Chứng từ đã đối chiếu trong Kho hồ sơ",
          legal_basis: c.legalBasis || "—",
          effective_dates: `${prepared.taxYear}-01-01..`,
          next_step: c.nextStep || "Kiểm tra lại trước khi nộp.",
        }));

        const principalTaxVnd =
          comp.variant === "pit"
            ? comp.pit?.balanceDirection === "due"
              ? comp.pit.balanceAmount
              : 0
            : comp.vatPayableVnd + comp.pitPayableVnd;

        const namedFieldMapping = buildNamedFieldMapping({
          comp,
          profile: fp,
          entityName: prepared.entityName,
          taxYear: prepared.taxYear,
        });

        const visualWalkthroughs = buildDossierVisualWalkthroughs({
          sku: prepared.sku,
          comp,
          profile: fp,
          taxYear: prepared.taxYear,
        });

        const ruleVersionsFromTrace = comp.trace.map((t) => ({
          provision: t.provision,
          effective_interval: `${prepared.taxYear}-01-01..`,
          applicability_interval: `Kỳ thuế ${prepared.taxYear}`,
          tier: t.tier,
          note: `${t.ruleId} (${t.version})${t.note ? ` · ${t.note}` : ""}`,
        }));

        const reconciledSummary =
          comp.variant === "pit"
            ? [
                {
                  label: `Tổng thu nhập chịu thuế năm ${prepared.taxYear}`,
                  amount_vnd: comp.pit?.totalGrossIncome ?? 0,
                  legal_basis: comp.trace[0]?.provision ?? "Luật Thuế TNCN",
                },
                {
                  label: "Thu nhập tính thuế sau giảm trừ gia cảnh & bảo hiểm",
                  amount_vnd: comp.pit?.annualTaxableIncome ?? 0,
                  legal_basis: comp.trace[0]?.provision ?? "Luật Thuế TNCN",
                },
                {
                  label: "Thuế TNCN phát sinh theo biểu thuế lũy tiến",
                  amount_vnd: comp.pit?.annualTaxLiability ?? 0,
                  legal_basis: comp.trace[0]?.provision ?? "Luật Thuế TNCN",
                },
                {
                  label: "Thuế TNCN đã khấu trừ theo chứng từ",
                  amount_vnd: comp.pit?.totalTaxWithheld ?? 0,
                  legal_basis: comp.trace[0]?.provision ?? "Luật Thuế TNCN",
                },
                {
                  label:
                    comp.pit?.balanceDirection === "refund"
                      ? "Thuế TNCN nộp thừa dự kiến đề nghị hoàn"
                      : "Thuế TNCN còn phải nộp dự kiến",
                  amount_vnd: comp.pit?.balanceAmount ?? 0,
                  legal_basis: comp.trace[0]?.provision ?? "Luật Thuế TNCN",
                },
              ]
            : [
                {
                  label: `Tổng doanh thu đối chiếu kỳ ${prepared.taxYear}`,
                  amount_vnd: comp.totalRevenueVnd,
                  legal_basis: comp.trace[0]?.provision ?? "Bảng quy tắc HKD",
                },
                {
                  label: "Thuế GTGT dự kiến theo nhóm ngành (không giảm theo NĐ 398)",
                  amount_vnd: comp.vatPayableVnd,
                  legal_basis: "Luật Thuế GTGT 48/2024/QH15 Điều 12 khoản 2",
                },
                {
                  label:
                    comp.pitReliefVnd > 0
                      ? "Thuế TNCN dự kiến sau phần giảm NĐ 398/2026 (chỉ giảm TNCN)"
                      : "Thuế TNCN dự kiến",
                  amount_vnd: comp.pitPayableVnd,
                  legal_basis: comp.trace[0]?.provision ?? "Luật Thuế TNCN",
                },
              ];

        const snapshotPayload: Record<string, unknown> = {
          run_id: runId,
          entity_id: prepared.entityId,
          entity_name: fp?.taxpayerName || prepared.entityName,
          entity_type: prepared.entityType,
          profile_complete: prepared.profileComplete,
          entity: {
            id: prepared.entityId,
            name: fp?.taxpayerName || prepared.entityName,
            owner_name: fp?.taxpayerName || prepared.entityName,
            preparer_name: fp?.taxpayerName || prepared.entityName,
            tax_code: fp?.taxCode || null,
            tax_id_kind: fp?.taxIdKind || null,
            address: fp?.businessAddress || null,
            tax_authority: fp?.taxAuthority || null,
            sign_place: fp?.signPlace || "Việt Nam",
            sign_date: fp?.plannedFilingDate || prepared.asOfDate,
            signature_date: fp?.plannedFilingDate || prepared.asOfDate,
            bank_name: fp?.bankName || null,
            bank_account_number: fp?.bankAccountNumber || null,
            bank_holder_name: fp?.bankHolderName || fp?.taxpayerName || null,
            phone: fp?.phone || null,
            type: prepared.entityType,
          },
          advisor_memo: interpretation.advisorMemo,
          visual_walkthroughs: visualWalkthroughs,
          tax_principal_vnd: principalTaxVnd,
          days_late: comp.maxFilingDaysLate,
          interest_days: comp.maxInterestDays,
          late_interest_vnd: comp.totalLateInterestVnd,
          daily_interest_rate: comp.dailyInterestRate,
          penalty_min_vnd: comp.totalPenaltyMinVnd,
          penalty_max_vnd: comp.totalPenaltyMaxVnd,
          escalation_required: comp.escalationRequired,
          delay_reason: fp?.delayReason || null,
          rescue_periods: comp.rescuePeriods.map((r) => ({
            period_label: r.periodKey,
            tax_year: r.taxYear,
            obligation: r.obligation,
            regime: r.regime,
            kind: r.kind,
            action_kind: r.actionKind,
            action_label_vi: r.actionLabelVi,
            form_code: r.formCode,
            threshold_vnd: r.thresholdVnd,
            declared_revenue_vnd: r.declaredRevenueVnd,
            revenue_vnd: r.reconciledRevenueVnd,
            vat_diff_vnd: r.vatDiffVnd,
            pit_diff_vnd: r.pitDiffVnd,
            tax_principal_vnd: r.principalTaxVnd,
            statutory_due_date: r.statutoryDueDate,
            effective_due_date: r.effectiveDueDate,
            planned_filing_date: r.plannedFilingDate,
            planned_payment_date: r.plannedPaymentDate,
            days_late: r.filingDaysLate,
            interest_days: r.interestDays,
            late_interest_vnd: r.lateInterestVnd,
            penalty_band_id: r.penaltyBandId,
            penalty_min_vnd: r.penaltyMinVnd,
            penalty_max_vnd: r.penaltyMaxVnd,
            penalty_provision: r.penaltyProvision,
            past_ninety_day_cliff: r.pastNinetyDayCliff,
            escalation_required: r.escalationRequired,
            excluded_from_totals: r.excludedFromTotals,
            notes: r.notes,
          })),
          taxpayer_key: prepared.taxpayerKey,
          tax_year: prepared.taxYear,
          as_of_date: prepared.asOfDate,
          version_set: prepared.versionSetId,
          evidence_snapshot_hash: prepared.evidenceSnapshotHash,
          evidence_complete: true,
          legal_data_stale: false,
          variant: comp.variant,
          ledger_type: comp.ledgerType === "PIT" ? "S2a" : comp.ledgerType,
          ledger_code: comp.ledgerType,
          method: comp.workerMethod === "pit" ? "percentage" : comp.workerMethod,
          hkd_category: comp.hkdCategory ?? null,
          hkd_category_label: comp.hkdCategoryLabelVi ?? null,
          total_revenue_vnd: comp.totalRevenueVnd,
          person_year_other_revenue_vnd: Math.max(
            0,
            comp.totalRevenueVnd -
              prepared.workerEntries.reduce((a, e) => a + e.gross_revenue_vnd, 0),
          ),
          entries: prepared.workerEntries,
          pit_sources: comp.pitSources.map((s) => ({
            payer_ref: s.payerRef,
            payer_label: s.payerLabel,
            kind: s.kind,
            months: s.months,
            income_vnd: s.incomeVnd,
            insurance_vnd: s.insuranceVnd,
            tax_withheld_vnd: s.taxWithheldVnd,
            certificate_received: s.certificateReceived,
          })),
          pit_brackets: comp.pitBrackets,
          pit_summary: comp.pit
            ? {
                duty: comp.pit.duty,
                duty_reasons: comp.pit.dutyReasons,
                total_gross_income: comp.pit.totalGrossIncome,
                total_insurance: comp.pit.totalInsurance,
                personal_deduction_annual: comp.pit.personalDeductionAnnual,
                dependent_deduction_annual: comp.pit.dependentDeductionAnnual,
                annual_taxable_income: comp.pit.annualTaxableIncome,
                annual_tax_liability: comp.pit.annualTaxLiability,
                total_tax_withheld: comp.pit.totalTaxWithheld,
                balance_amount: comp.pit.balanceAmount,
                balance_direction: comp.pit.balanceDirection,
                form: comp.pit.form,
              }
            : null,
          thresholds: {
            exemption_vnd: comp.hkdRates?.exemptThresholdVnd ?? 0,
            profit_mandatory_vnd: comp.hkdRates?.profitMandatoryVnd ?? 0,
          },
          comparison: {
            resident: comp.resident,
            vat_rate: comp.hkdRates
              ? comp.hkdRates.vatRate.num / comp.hkdRates.vatRate.den
              : 0,
            vat_rate_rational: comp.hkdRates?.vatRate ?? { num: 0, den: 1 },
            pit_rate: comp.hkdRates
              ? comp.hkdRates.pitRate.num / comp.hkdRates.pitRate.den
              : 0,
            pit_rate_rational: comp.hkdRates?.pitRate ?? { num: 0, den: 1 },
            profit_tax_rate: comp.hkdRates
              ? comp.hkdRates.profitTaxRate.num / comp.hkdRates.profitTaxRate.den
              : 0,
            profit_tax_rate_rational: comp.hkdRates?.profitTaxRate ?? { num: 0, den: 1 },
            deductible_expenses_vnd: comp.deductibleExpensesVnd,
            decree_398_relief_rate: comp.hkdRates
              ? comp.hkdRates.reliefRate.num / comp.hkdRates.reliefRate.den
              : 0,
            decree_398_relief_rate_rational: comp.hkdRates?.reliefRate ?? { num: 0, den: 1 },
            decree_398_revenue_ceiling_vnd: comp.hkdRates?.reliefCeilingVnd ?? 0,
          },
          rule_versions: ruleVersionsFromTrace,
          overall_severity: prepared.audit.overall,
          audit: prepared.audit,
          categories: prepared.audit.categories,
          findings: workerFindings,
          zero_activity_declarations: prepared.zeroActivityDeclarations,
          summary_vi: interpretation.summaryVi,
          action_plan: interpretation.actionPlanSteps,
          action_plan_30d: buildDated30DayActionPlan(
            interpretation.actionPlanSteps,
            prepared.asOfDate,
            comp.calendarEvents,
          ),
          calendar_items: comp.calendarEvents.map((ev) => ({
            id: ev.uid,
            due_date: ev.dueDate,
            statutory_date: ev.statutoryDate,
            shifted: ev.shifted,
            title: ev.obligation,
            description: `Mẫu ${ev.form} · Kỳ ${ev.period}${ev.shifted ? ` (dời từ ${ev.statutoryDate})` : ""}`,
          })),
          calendar_ics: comp.calendarIcs,
          form_code: comp.formCode,
          filing_period: fp?.filingPeriod
            ? `${fp.filingPeriod}/${prepared.taxYear}`
            : `Kỳ thuế năm ${prepared.taxYear}`,
          reconciled_summary: reconciledSummary,
          optimization_trace:
            comp.variant === "hkd" && comp.pitReliefVnd > 0
              ? [
                  {
                    step: "Áp dụng giảm thuế TNCN kinh doanh theo Nghị định 398/2026/NĐ-CP",
                    detail:
                      "Chỉ áp dụng giảm trên phần thuế TNCN của cá nhân cư trú đạt điều kiện hạn mức; giữ nguyên 100% thuế GTGT.",
                    amount_vnd: comp.pitReliefVnd,
                    legal_basis: "Nghị định 398/2026/NĐ-CP Điều 2",
                  },
                ]
              : [],
          etax_field_mapping: namedFieldMapping,
        };

        let workerResponse: WorkerRenderResponse;
        try {
          workerResponse = await renderDeliverableWithWorker(
            {
              kind: prepared.sku,
              snapshot: snapshotPayload,
              try_pdf: false,
            },
            {
              workerUrl: options.workerUrl,
              hmacSecret: options.hmacSecret,
              fetchImpl: options.fetchImpl,
              allowTestFixtureXlsx: options.allowTestFixtureXlsx,
            },
          );
        } catch (err) {
          const reason =
            err instanceof Error ? err.message : "worker_render_failed";
          const failedRun = (await findDeliverableRunByIdAsync(runId, repo))!;
          await saveDeliverableRunAsync(
            {
              ...failedRun,
              status: "failed",
              holdReason: reason,
              updatedAt: new Date().toISOString(),
            },
            repo,
          );
          return {
            status: "uncertain",
            reason,
          };
        }

        // OD-4: Attach structured reference payload JSON + UTF-8 CSV (no HTKK/eTax XML in v1!)
        if (prepared.sku === "filing_pack") {
          const payloadDoc = {
            schema: "nobitax.filing.v1",
            disclaimer:
              "Bản tổng hợp tham khảo theo tên trường (không phải tệp XML nộp trực tiếp).",
            form_code: comp.formCode,
            tax_year: prepared.taxYear,
            as_of_date: prepared.asOfDate,
            version_set: prepared.versionSetId,
            evidence_snapshot_hash: prepared.evidenceSnapshotHash,
            fields: namedFieldMapping.map((f) => ({
              field_id: f.field_id,
              field_name: f.field_name,
              value: f.value,
            })),
          };
          const jsonText = JSON.stringify(payloadDoc, null, 2);
          const jsonBytes = Buffer.from(jsonText, "utf8");
          workerResponse.artifacts.push({
            kind: "filing_payload_json",
            filename: `Du_lieu_doi_chieu_${prepared.taxYear}.json`,
            content_type: "application/json; charset=utf-8",
            sha256: createHash("sha256").update(jsonBytes).digest("hex"),
            size_bytes: jsonBytes.byteLength,
            encoding: "utf-8",
            content: jsonText,
          });

          const csvEscape = (v: unknown) => {
            const s = String(v ?? "");
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          };
          const csvLines = [
            "field_id,field_name,value",
            ...namedFieldMapping.map((f) =>
              [csvEscape(f.field_id), csvEscape(f.field_name), csvEscape(f.value)].join(","),
            ),
          ];
          const csvText = `\uFEFF${csvLines.join("\r\n")}\r\n`;
          const csvBytes = Buffer.from(csvText, "utf8");
          workerResponse.artifacts.push({
            kind: "filing_payload_csv",
            filename: `Du_lieu_doi_chieu_${prepared.taxYear}.csv`,
            content_type: "text/csv; charset=utf-8",
            sha256: createHash("sha256").update(csvBytes).digest("hex"),
            size_bytes: csvBytes.byteLength,
            encoding: "utf-8",
            content: csvText,
          });
        }

        const afterRender = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...afterRender,
            watermark: workerResponse.watermark || buildDraftWatermark(prepared.asOfDate),
            stageLabelsCompleted: [
              DELIVERABLE_STAGE_LABELS.prepare,
              DELIVERABLE_STAGE_LABELS.interpret,
              DELIVERABLE_STAGE_LABELS.render,
            ],
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        return {
          status: "acquired",
          answer: Promise.resolve({ workerResponse }),
        };
      },

      publish: async ({ artifact, publicationKey }) => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("publish", runId);
        }
        const currentBeforeLock = (await findDeliverableRunByIdAsync(runId, repo))!;
        await saveDeliverableRunAsync(
          {
            ...currentBeforeLock,
            currentStage: "publish",
            updatedAt: new Date().toISOString(),
          },
          repo,
        );

        // F1.5-11: External call intent ledger for publish
        const pubIntentKey = `intent:${runId}:publish:${publicationKey}`;
        const existingPubIntent = await getExternalCallIntentAsync(pubIntentKey, repo);
        if (existingPubIntent?.status === "started") {
          await saveExternalCallIntentAsync(
            {
              ...existingPubIntent,
              status: "needs_operator",
              updatedAt: new Date().toISOString(),
            },
            repo,
          );
          return {
            status: "uncertain",
            reason:
              "Uncertain prior publish call without acknowledgement — awaiting reconciliation.",
          };
        }

        // P1.7: Fence publish checks + storage writes + commit atomically under withAccountLock
        // so erasure sweeps and document consent withdrawals serialize strictly against artifact writes!
        return repo.withAccountLock(entitlement.accountId, async () => {
          const current = (await findDeliverableRunByIdAsync(runId, repo))!;

          // 1. Recheck erasure tombstones & active account/erasure state BEFORE writing any bytes
          const [tombstone, account, privacyReqs] = await Promise.all([
            repo.findErasureTombstone(entitlement.accountId),
            repo.findAccountById(entitlement.accountId),
            repo.listPrivacyRequests(entitlement.accountId),
          ]);
          const erasureInProgress = privacyReqs.some(
            (r) =>
              r.requestType === "erasure" &&
              (r.status === "processing" || r.status === "completed"),
          );
          if (tombstone || !account || account.status !== "active" || erasureInProgress) {
            await saveDeliverableRunAsync(
              {
                ...current,
                status: "cancelled",
                holdReason: "account_erased_before_publish",
                updatedAt: new Date().toISOString(),
              },
              repo,
            );
            return {
              status: "refused" as const,
              reason: "Account is erasing or erased; publish aborted before storage write.",
            };
          }

          // 2. Recheck scoped document consent (`sensitive_doc_processing`) immediately BEFORE storage write!
          let docConsentStillValid = false;
          if (current.consentCheckpointJson) {
            const cp =
              current.consentCheckpointJson as unknown as Parameters<
                typeof recheckDocumentConsentCheckpoint
              >[1];
            docConsentStillValid = await recheckDocumentConsentCheckpoint(
              entitlement.accountId,
              cp,
              repo,
            );
          } else {
            try {
              await requireDocumentConsent(
                entitlement.accountId,
                () => true,
                undefined,
                repo,
              );
              docConsentStillValid = true;
            } catch {
              docConsentStillValid = false;
            }
          }

          if (!docConsentStillValid) {
            await saveDeliverableRunAsync(
              {
                ...current,
                status: "cancelled",
                holdReason: "consent_withdrawn_before_publish",
                updatedAt: new Date().toISOString(),
              },
              repo,
            );
            return {
              status: "refused" as const,
              reason: "Document consent was withdrawn before publish; run stopped.",
            };
          }

          // 3. Recheck evidence snapshot hash has not changed since `prepare`
          const entity = await repo.findTaxEntityById(
            entitlement.accountId,
            entitlement.entityId,
          );
          if (!entity) {
            return {
              status: "refused" as const,
              reason: "Entity disappeared before publish.",
            };
          }
          const freshEvaluated = await evaluateEntityEvidence(entity, repo);
          if (
            current.evidenceSnapshotHash &&
            freshEvaluated.evidenceSnapshotHash !== current.evidenceSnapshotHash
          ) {
            await saveDeliverableRunAsync(
              {
                ...current,
                status: "held_for_evidence",
                holdReason: "evidence_changed_before_publish",
                updatedAt: new Date().toISOString(),
              },
              repo,
            );
            return {
              status: "refused" as const,
              reason: "Evidence changed before publish; run re-held.",
            };
          }

          const intentStart = new Date().toISOString();
          await saveExternalCallIntentAsync(
            {
              idempotencyKey: pubIntentKey,
              runId,
              phase: "publish",
              requestHash: current.evidenceSnapshotHash,
              status: "started",
              createdAt: intentStart,
              updatedAt: intentStart,
            },
            repo,
          );

          if (options.simulateUncertainPhase === "publish") {
            return {
              status: "uncertain" as const,
              reason: "Simulated crash during publish before acknowledgement (F1.5-11).",
            };
          }

          // 4. Persist every artifact into `LocalFsStorageAdapter` inside the account lock fence
          const storedArtifacts: StoredArtifactFile[] = [];
          for (const art of artifact.workerResponse.artifacts) {
            const bytes =
              art.encoding === "base64"
                ? Buffer.from(art.content, "base64")
                : Buffer.from(art.content, "utf8");
            const storageKey = `artifacts/${entitlement.accountId}/${runId}/${art.filename}`;
            const savedObj = await storage.putObject(storageKey, new Uint8Array(bytes));
            storedArtifacts.push({
              kind: art.kind,
              filename: art.filename,
              contentType: art.content_type,
              storageKey,
              sha256: savedObj.sha256,
              sizeBytes: savedObj.sizeBytes,
            });
          }

          const finalAudit = computeDeterministicRiskAudit(
            freshEvaluated,
            current.asOfDate,
            current.versionSetId,
          );

          // Save frozen 14-rule scorecard onto entity state for `/api/risk/audit`
          const intakeState = getOrCreateEntityIntakeState(entity);
          intakeState.latestAudit = {
            runId,
            accountId: entitlement.accountId,
            entityId: entity.id,
            taxYear: entity.taxYear,
            evidenceRevision: entity.evidenceRevision,
            evidenceSnapshotHash: freshEvaluated.evidenceSnapshotHash,
            audit: finalAudit,
            createdAt: new Date().toISOString(),
          };
          saveEntityIntakeState(intakeState);

          const publishedAt = new Date().toISOString();
          const receipt: PublishReceipt = {
            runId,
            publicationKey,
            storedArtifacts,
            publishedAt,
          };

          await saveExternalCallIntentAsync(
            {
              idempotencyKey: pubIntentKey,
              runId,
              phase: "publish",
              requestHash: current.evidenceSnapshotHash,
              status: "acknowledged",
              storedResponse: receipt,
              createdAt: intentStart,
              updatedAt: publishedAt,
            },
            repo,
          );

          await saveDeliverableRunAsync(
            {
              ...(await findDeliverableRunByIdAsync(runId, repo))!,
              status: "ready",
              currentStage: "publish",
              stageLabelsCompleted: [
                DELIVERABLE_STAGE_LABELS.prepare,
                DELIVERABLE_STAGE_LABELS.interpret,
                DELIVERABLE_STAGE_LABELS.render,
                DELIVERABLE_STAGE_LABELS.publish,
              ],
              watermark:
                artifact.workerResponse.watermark ||
                buildDraftWatermark(current.asOfDate),
              artifacts: storedArtifacts,
              scorecard: finalAudit,
              updatedAt: publishedAt,
            },
            repo,
          );

          const freshEnt = await findEntitlementByIdAsync(entitlement.id, repo);
          if (freshEnt) {
            await saveEntitlementAsync(
              {
                ...freshEnt,
                status: "published",
                deliverableRunId: runId,
                updatedAt: publishedAt,
              },
              repo,
            );
          }

          return { status: "acquired" as const, answer: Promise.resolve(receipt) };
        });
      },
    },
  });

  const finalRun = (await findDeliverableRunByIdAsync(runId, repo))!;
  return { run: finalRun, workflowResult };
}

export interface DownloadDeliverableResult {
  ok: true;
  bytes: Uint8Array;
  artifact: StoredArtifactFile;
  receipt: PreExportReceiptRecord;
}

export interface DownloadDeliverableRefusal {
  ok: false;
  code:
    | "not_found"
    | "not_ready"
    | "pre_export_confirmation_required"
    | "artifact_not_found";
  httpStatus: number;
  message: string;
  modalCopy?: typeof PRE_EXPORT_MODAL_COPY;
}

/**
 * Enforce explicit pre-export draft confirmation checkbox before streaming artifact bytes
 * from `LocalFsStorageAdapter` (PRODUCT_AND_TOOLS.md S11).
 * Sol R2 P2: Returns `404 artifact_not_found` when an explicit `filename` or `kind` matches nothing
 * (never silently falls back to `run.artifacts[0]`).
 */
export async function confirmAndDownloadDeliverableArtifact(
  input: {
    accountId: string;
    runId: string;
    filename?: string;
    kind?: string;
    confirmedDraftDisclaimer: boolean;
  },
  storage: VaultStorageAdapter = getStorageAdapter(),
  repo: NobitaxRepository = getRepository(),
): Promise<DownloadDeliverableResult | DownloadDeliverableRefusal> {
  const run = await findDeliverableRunByIdAsync(input.runId, repo);
  if (!run || run.accountId !== input.accountId) {
    return {
      ok: false,
      code: "not_found",
      httpStatus: 404,
      message: "Deliverable run not found.",
    };
  }
  if (run.status !== "ready" || run.artifacts.length === 0) {
    return {
      ok: false,
      code: "not_ready",
      httpStatus: 409,
      message: "Deliverable is not ready for download yet.",
    };
  }

  // Strictly enforce explicit pre-export confirmation checkbox!
  if (input.confirmedDraftDisclaimer !== true) {
    return {
      ok: false,
      code: "pre_export_confirmation_required",
      httpStatus: 422,
      message:
        "Bạn cần tick xác nhận hiểu đây là bản nháp tham khảo và sẽ tự kiểm tra trước khi nộp.",
      modalCopy: PRE_EXPORT_MODAL_COPY,
    };
  }

  let target: StoredArtifactFile | undefined;
  if (input.filename && input.kind) {
    target = run.artifacts.find(
      (a) => a.filename === input.filename && a.kind === input.kind,
    );
  } else if (input.filename) {
    target = run.artifacts.find((a) => a.filename === input.filename);
  } else if (input.kind) {
    target = run.artifacts.find((a) => a.kind === input.kind);
  } else {
    target = run.artifacts[0];
  }

  if (!target) {
    return {
      ok: false,
      code: "artifact_not_found",
      httpStatus: 404,
      message: "Requested artifact file not found in this deliverable run.",
    };
  }

  const obj = await storage.getObject(target.storageKey);
  if (!obj) {
    return {
      ok: false,
      code: "artifact_not_found",
      httpStatus: 404,
      message: "Artifact object is missing from vault storage.",
    };
  }

  const receipt: PreExportReceiptRecord = {
    id: `exp_${randomUUID()}`,
    runId: run.id,
    accountId: input.accountId,
    artifactFilename: target.filename,
    asOfDate: run.asOfDate,
    watermark: run.watermark ?? buildDraftWatermark(run.asOfDate),
    confirmedDraftDisclaimer: true,
    confirmedAt: new Date().toISOString(),
  };

  await saveDeliverableRunAsync(
    {
      ...run,
      preExportReceipts: [...run.preExportReceipts, receipt],
      updatedAt: receipt.confirmedAt,
    },
    repo,
  );

  return {
    ok: true,
    bytes: obj,
    artifact: target,
    receipt,
  };
}
