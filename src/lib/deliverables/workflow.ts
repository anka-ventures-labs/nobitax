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
  computeEntityKnownRevenue,
  evaluateEntityEvidence,
  getEntityFilingProfileAsync,
  getOrCreateEntityIntakeState,
  saveEntityIntakeState,
  type FilingProfile,
} from "@/lib/nobi/state";
import {
  generatePersonalizedAdvisorMemo,
  type AdvisorMemo,
} from "./advisor-memo";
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

        const consentCheckpoint = await captureDocumentConsentCheckpoint(
          entitlement.accountId,
          repo,
        );
        const audit = computeDeterministicRiskAudit(
          evaluated,
          activeVersion.legalDataAsOf,
          activeVersion.versionSetId,
        );
        const intake = getOrCreateEntityIntakeState(entity);
        const totalRevenueVnd = Math.round(
          entity.entityType === "hkd"
            ? evaluated.personYearHkdRevenue
            : computeEntityKnownRevenue(intake),
        );
        const deductibleExpensesVnd = Math.round(
          intake.ledgerEntries
            .filter((e) => e.direction === "outflow")
            .reduce((acc, e) => acc + Math.max(0, Math.round(e.amount)), 0),
        );
        const workerEntries: WorkerEntrySnapshot[] = intake.ledgerEntries
          .filter((e) => e.direction === "inflow")
          .map((e, idx) => ({
            date: e.date,
            voucher_no: `${e.sourceKind.toUpperCase()}-${String(idx + 1).padStart(3, "0")}`,
            description: `Doanh thu đối chiếu từ ${e.sourceKind} (${e.counterpartyKey})`,
            quarter: quarterFromCivilDate(e.date),
            sector_line: "Sản xuất, vận tải, dịch vụ gắn hàng hóa",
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

        const filingProfile = await getEntityFilingProfileAsync(entity);
        const resolvedSku: "risk_audit" | "filing_pack" | "tax_rescue" =
          entitlement.sku === "tax_rescue"
            ? "tax_rescue"
            : entitlement.sku === "filing_pack"
              ? "filing_pack"
              : "risk_audit";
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
          totalRevenueVnd,
          deductibleExpensesVnd,
          hkdMethod: intake.hkdMethod ?? "percentage",
          softwareStack: entity.softwareStack,
          filingProfile,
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

        const exemptionForMemo = prepared.taxYear >= 2026 ? 1_000_000_000 : 100_000_000;
        const vatForMemo =
          prepared.totalRevenueVnd > exemptionForMemo
            ? Math.round(prepared.totalRevenueVnd * 0.03)
            : 0;
        const pitBaseForMemo = Math.max(0, prepared.totalRevenueVnd - exemptionForMemo);
        const pitRawForMemo = Math.round(pitBaseForMemo * 0.015);
        const pitReliefForMemo =
          prepared.taxYear >= 2026 ? Math.round(pitRawForMemo * 0.3) : 0;
        const pitDueForMemo = Math.max(0, pitRawForMemo - pitReliefForMemo);
        const rescueDaysLate = prepared.sku === "tax_rescue" ? 45 : 0;
        const rescueLateInterest = Math.round((vatForMemo + pitDueForMemo) * 0.0003 * rescueDaysLate);

        const advisorMemo = await generatePersonalizedAdvisorMemo({
          accountId: prepared.accountId,
          sku: prepared.sku,
          entityType: prepared.entityType,
          taxYear: prepared.taxYear,
          totalRevenueVnd: prepared.totalRevenueVnd,
          deductibleExpensesVnd: prepared.deductibleExpensesVnd,
          hkdMethod: prepared.hkdMethod,
          vatPayableVnd: vatForMemo,
          pitPayableVnd: pitDueForMemo,
          pitReliefVnd: pitReliefForMemo,
          topRiskSummaries: urgentSteps,
          softwareStack: prepared.softwareStack,
          delayReason: prepared.filingProfile?.delayReason,
          lateInterestVnd: rescueLateInterest,
          penaltyRangeVnd:
            prepared.sku === "tax_rescue"
              ? { min: 1_000_000, max: 4_000_000 }
              : undefined,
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

        const exemptionVnd = prepared.taxYear >= 2026 ? 1_000_000_000 : 100_000_000;
        const ledgerType = prepared.totalRevenueVnd <= exemptionVnd ? "S1a" : "S2a";
        const workerMethod =
          prepared.hkdMethod === "profit"
            ? "profit"
            : prepared.totalRevenueVnd <= exemptionVnd
              ? "exempt"
              : "percentage";
        const taxablePitBaseVnd = Math.max(0, prepared.totalRevenueVnd - exemptionVnd);
        const vatRate = 0.03;
        const pitRate = 0.015;
        const reliefRate = prepared.taxYear >= 2026 ? 0.3 : 0.0;
        const vatPayableVnd =
          prepared.totalRevenueVnd > exemptionVnd
            ? Math.round(prepared.totalRevenueVnd * vatRate)
            : 0;
        const pitBeforeReliefVnd = Math.round(taxablePitBaseVnd * pitRate);
        const pitReliefVnd = Math.round(pitBeforeReliefVnd * reliefRate);
        const pitPayableVnd = Math.max(0, pitBeforeReliefVnd - pitReliefVnd);

        const workerFindings = prepared.audit.categories.map((c) => ({
          id: c.id,
          severity: c.severity,
          summary: c.summary,
          evidence_used:
            c.missingEvidence && c.missingEvidence.length > 0
              ? `Thiếu: ${c.missingEvidence.join("; ")}`
              : "Chứng từ đã đối chiếu trong Kho hồ sơ",
          legal_basis: c.legalBasis || "—",
          effective_dates: prepared.taxYear >= 2026 ? "2026-01-01.." : "2025-01-01..",
          next_step: c.nextStep || "Kiểm tra lại trước khi nộp.",
        }));

        const fp = prepared.filingProfile;
        const principalTaxVnd = vatPayableVnd + pitPayableVnd;
        const rescueDaysLate = prepared.sku === "tax_rescue" ? 45 : 0;
        const rescueLateInterestVnd = Math.round(principalTaxVnd * 0.0003 * rescueDaysLate);

        const snapshotPayload: Record<string, unknown> = {
          run_id: runId,
          entity_id: prepared.entityId,
          entity_name: fp?.taxpayerName || prepared.entityName,
          entity_type: prepared.entityType,
          entity: {
            id: prepared.entityId,
            name: fp?.taxpayerName || prepared.entityName,
            owner_name: fp?.taxpayerName || prepared.entityName,
            tax_code: fp?.taxCode || null,
            address: fp?.businessAddress || null,
            tax_authority: fp?.taxAuthority || null,
            sign_date: fp?.plannedFilingDate || prepared.asOfDate,
            type: prepared.entityType,
          },
          advisor_memo: interpretation.advisorMemo,
          tax_principal_vnd: principalTaxVnd,
          days_late: rescueDaysLate,
          late_interest_vnd: rescueLateInterestVnd,
          penalty_min_vnd: prepared.sku === "tax_rescue" ? 1_000_000 : 0,
          penalty_max_vnd: prepared.sku === "tax_rescue" ? 4_000_000 : 0,
          delay_reason: fp?.delayReason || null,
          rescue_periods:
            prepared.sku === "tax_rescue"
              ? [
                  {
                    period_label: `Kỳ tồn đọng ${prepared.taxYear}`,
                    tax_year: prepared.taxYear,
                    threshold_vnd: exemptionVnd,
                    revenue_vnd: prepared.totalRevenueVnd,
                    tax_principal_vnd: principalTaxVnd,
                    days_late: rescueDaysLate,
                    late_interest_vnd: rescueLateInterestVnd,
                    penalty_min_vnd: 1_000_000,
                    penalty_max_vnd: 4_000_000,
                  },
                ]
              : [],
          taxpayer_key: prepared.taxpayerKey,
          tax_year: prepared.taxYear,
          as_of_date: prepared.asOfDate,
          version_set: prepared.versionSetId,
          evidence_snapshot_hash: prepared.evidenceSnapshotHash,
          evidence_complete: true,
          legal_data_stale: false,
          variant: prepared.entityType === "hkd" ? "hkd" : "pit",
          ledger_type: ledgerType,
          ledger_code: ledgerType,
          method: workerMethod,
          total_revenue_vnd: prepared.totalRevenueVnd,
          person_year_other_revenue_vnd: 0,
          entries: prepared.workerEntries,
          thresholds: {
            exemption_vnd: exemptionVnd,
            profit_mandatory_vnd: 3_000_000_000,
          },
          comparison: {
            resident: true,
            vat_rate: vatRate,
            pit_rate: pitRate,
            profit_tax_rate: 0.15,
            deductible_expenses_vnd: prepared.deductibleExpensesVnd,
            decree_398_relief_rate: reliefRate,
            decree_398_revenue_ceiling_vnd: 10_000_000_000,
          },
          rule_versions: [
            {
              provision: "Luật 109/2025/QH15 Điều 7 & NĐ 141/2026/NĐ-CP Điều 1",
              effective_interval: "2026-01-01..",
              applicability_interval: `Kỳ thuế ${prepared.taxYear}`,
              tier: 1,
              note: "Ngưỡng miễn thuế 1 tỷ đồng & thuế suất HKD",
            },
            {
              provision: "Nghị định 398/2026/NĐ-CP Điều 2",
              effective_interval: "2026-10-29..",
              applicability_interval: "Kỳ thuế 2026–2027",
              tier: 1,
              note: "Giảm 30% thuế TNCN kinh doanh (chỉ áp dụng TNCN, không giảm GTGT)",
            },
            {
              provision: "Thông tư 152/2025/TT-BTC",
              effective_interval: "2026-01-01..",
              applicability_interval: `Kỳ thuế ${prepared.taxYear}`,
              tier: 1,
              note: "Sổ doanh thu S1a-HKD / S2a-HKD",
            },
          ],
          overall_severity: prepared.audit.overall,
          audit: prepared.audit,
          categories: prepared.audit.categories,
          findings: workerFindings,
          zero_activity_declarations: prepared.zeroActivityDeclarations,
          summary_vi: interpretation.summaryVi,
          action_plan: interpretation.actionPlanSteps,
          action_plan_30d: interpretation.actionPlanSteps.map((step, idx) => ({
            title: step,
            target_date: prepared.asOfDate,
            form_or_guide:
              idx === 0
                ? "eTax Mobile / Thuedientu"
                : "Kho hồ sơ Nobitax (Bản nháp tham khảo)",
            done_criteria: "Đã đối chiếu lại số liệu với chứng từ gốc",
          })),
          calendar_items: [
            {
              id: `q4-${prepared.taxYear}`,
              due_date: `${prepared.taxYear + 1}-02-01`,
              title: `Hạn nộp tờ khai & thuế Q4/${prepared.taxYear}`,
              description: "Nộp trên eTax Mobile hoặc Thuedientu trước hạn.",
            },
            {
              id: `q1-${prepared.taxYear + 1}`,
              due_date: `${prepared.taxYear + 1}-05-04`,
              title: `Hạn nộp tờ khai & thuế Q1/${prepared.taxYear + 1}`,
              description: "Đối chiếu sổ doanh thu và chứng từ sàn trước hạn.",
            },
          ],
          form_code: prepared.entityType === "hkd" ? "01/CNKD" : "02/QTT-TNCN",
          filing_period: `Kỳ thuế năm ${prepared.taxYear}`,
          reconciled_summary: [
            {
              label: `Tổng doanh thu đối chiếu năm ${prepared.taxYear}`,
              amount_vnd: prepared.totalRevenueVnd,
              legal_basis: "TT 152/2025/TT-BTC",
            },
            {
              label: "Phần doanh thu tính thuế TNCN (sau trừ ngưỡng miễn)",
              amount_vnd: taxablePitBaseVnd,
              legal_basis: "NĐ 141/2026/NĐ-CP Điều 1",
            },
            {
              label: "Thuế GTGT dự kiến theo tỷ lệ ngành (không thuộc phạm vi giảm NĐ 398)",
              amount_vnd: vatPayableVnd,
              legal_basis: "Luật GTGT; NĐ 68/2026",
            },
            {
              label: "Thuế TNCN sau giảm NĐ 398/2026/NĐ-CP (chỉ giảm TNCN)",
              amount_vnd: pitPayableVnd,
              legal_basis: "Luật 109/2025/QH15; NĐ 398/2026/NĐ-CP Điều 2",
            },
          ],
          optimization_trace: [
            {
              step: "Kiểm tra giảm thuế TNCN theo NĐ 398/2026/NĐ-CP",
              detail:
                "Chỉ áp dụng giảm 30% trên phần thuế TNCN của cá nhân cư trú (không áp dụng cho thuế GTGT).",
              amount_vnd: pitReliefVnd,
              legal_basis: "NĐ 398/2026/NĐ-CP Điều 2",
            },
          ],
          etax_field_mapping: [
            {
              box_code: "[04]",
              field_name: "Mã số thuế người nộp thuế",
              value: fp?.taxCode || null,
              is_admin_field: true,
              screen_path: "eTax Mobile → Hộ, CNKD → Khai thuế → 01/CNKD → Thông tin chung",
            },
            {
              box_code: "[05]",
              field_name: "Tên người nộp thuế / Hộ kinh doanh",
              value: fp?.taxpayerName || prepared.entityName,
              is_admin_field: true,
              screen_path: "Thông tin chung",
            },
            {
              box_code: "[08]",
              field_name: "Địa chỉ kinh doanh",
              value: fp?.businessAddress || null,
              is_admin_field: true,
              screen_path: "Thông tin chung",
            },
            {
              box_code: "[CQT]",
              field_name: "Cơ quan thuế quản lý trực tiếp",
              value: fp?.taxAuthority || null,
              is_admin_field: true,
              screen_path: "Thông tin chung (tự động ánh xạ theo MST)",
            },
            {
              box_code: "[28]",
              field_name: "Tổng doanh thu tính thuế GTGT",
              value: prepared.totalRevenueVnd,
              is_admin_field: false,
              screen_path: "Mục A · Doanh thu nhóm ngành",
            },
            {
              box_code: "[29]",
              field_name: "Thuế GTGT phải nộp (dự kiến)",
              value: vatPayableVnd,
              is_admin_field: false,
              screen_path: "Mục A · Đối chiếu lại trên cổng eTax",
            },
            {
              box_code: "[31]",
              field_name: "Thuế TNCN phải nộp sau giảm NĐ 398",
              value: pitPayableVnd,
              is_admin_field: false,
              screen_path: "Mục A · Đính kèm bảng kê giảm thuế TNCN",
            },
          ],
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
