import { createHash, randomUUID } from "node:crypto";
import {
  runDurableArtifactWorkflow,
  type DurableArtifactWorkflowResult,
  type WorkflowLeasePort,
  type WorkflowStorePort,
} from "@anka-ventures/expert-workflows";
import type { RiskAuditOutput } from "@nobitax/tax-engine";
import {
  findEntitlementById,
  saveEntitlement,
  type EntitlementRecord,
} from "@/lib/commerce/store";
import {
  captureDocumentConsentCheckpoint,
  recheckDocumentConsentCheckpoint,
} from "@/lib/consent/service";
import {
  getRepository,
  type NobitaxRepository,
} from "@/lib/db";
import {
  computeDeterministicRiskAudit,
  computeEntityKnownRevenue,
  evaluateEntityEvidence,
  getOrCreateEntityIntakeState,
  saveEntityIntakeState,
} from "@/lib/nobi/state";
import { getStorageAdapter, type VaultStorageAdapter } from "@/lib/storage";
import {
  findDeliverableRunById,
  getDeliverablesWorkflowInternals,
  getExternalCallIntent,
  saveDeliverableRun,
  saveExternalCallIntent,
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

interface PreparedSnapshot {
  runId: string;
  accountId: string;
  entityId: string;
  entityName: string;
  entityType: string;
  taxpayerKey: string;
  taxYear: number;
  sku: "risk_audit" | "filing_pack";
  asOfDate: string;
  versionSetId: string;
  evidenceRevision: number;
  evidenceSnapshotHash: string;
  totalRevenueVnd: number;
  hkdMethod: string;
  audit: RiskAuditOutput;
  consentCheckpoint: Awaited<ReturnType<typeof captureDocumentConsentCheckpoint>>;
}

interface InterpretedDigest {
  summaryVi: string;
  actionPlanSteps: string[];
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

function createHostWorkflowPorts(): {
  leases: WorkflowLeasePort;
  store: WorkflowStorePort;
} {
  const internals = getDeliverablesWorkflowInternals();

  const leases: WorkflowLeasePort = {
    claimRun({ runId }) {
      if (internals.activeLeases.has(runId)) {
        return { status: "busy", reason: "Run already holds an active lease." };
      }
      const leaseToken = `lease_${randomUUID()}`;
      internals.activeLeases.set(runId, leaseToken);
      return { status: "acquired", leaseToken };
    },
    releaseRun({ runId, leaseToken }) {
      if (internals.activeLeases.get(runId) === leaseToken) {
        internals.activeLeases.delete(runId);
      }
    },
  };

  const store: WorkflowStorePort = {
    openCheckpoint({ runId, leaseToken, stageId }) {
      if (internals.activeLeases.get(runId) !== leaseToken) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      const key = `${runId}:${stageId}`;
      const existing = internals.checkpoints.get(key);
      if (existing?.status === "cached") {
        return { status: "cached", output: existing.output };
      }
      if (existing?.status === "acquired") {
        return {
          status: "uncertain",
          reason: `Checkpoint ${stageId} was acquired previously without commit acknowledgement.`,
        };
      }
      const claimToken = `chk_${stageId}_${randomUUID()}`;
      internals.checkpoints.set(key, { status: "acquired", claimToken });
      return { status: "acquired", claimToken };
    },

    commitCheckpoint({ runId, leaseToken, stageId, claimToken, output }) {
      if (internals.activeLeases.get(runId) !== leaseToken) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      const key = `${runId}:${stageId}`;
      const existing = internals.checkpoints.get(key);
      if (!existing || existing.claimToken !== claimToken) {
        return { status: "refused", reason: "Checkpoint claim token mismatch." };
      }
      internals.checkpoints.set(key, {
        status: "cached",
        claimToken,
        output,
      });
      return { status: "cached", output };
    },

    openPublication({ runId, leaseToken, publicationKey }) {
      if (internals.activeLeases.get(runId) !== leaseToken) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      const key = `${runId}:${publicationKey}`;
      const existing = internals.publications.get(key);
      if (existing?.status === "cached") {
        return { status: "cached", receipt: existing.receipt };
      }
      if (existing?.status === "acquired") {
        return {
          status: "uncertain",
          reason: "Publication intent was acquired earlier without acknowledgement; reconcile first.",
        };
      }
      const claimToken = `pub_${randomUUID()}`;
      internals.publications.set(key, { status: "acquired", claimToken });
      return { status: "acquired", claimToken };
    },

    commitPublication({ runId, leaseToken, publicationKey, claimToken, receipt }) {
      if (internals.activeLeases.get(runId) !== leaseToken) {
        return { status: "refused", reason: "Stale workflow lease token." };
      }
      const key = `${runId}:${publicationKey}`;
      const existing = internals.publications.get(key);
      if (!existing || existing.claimToken !== claimToken) {
        return { status: "refused", reason: "Publication claim token mismatch." };
      }
      internals.publications.set(key, {
        status: "cached",
        claimToken,
        receipt,
      });
      return { status: "cached", receipt };
    },

    recordHold({ runId, phase, status, reason }) {
      internals.holds.push({
        runId,
        phase,
        status,
        reason,
        recordedAt: new Date().toISOString(),
      });
      const run = findDeliverableRunById(runId);
      if (run) {
        saveDeliverableRun({
          ...run,
          status: status === "uncertain" ? "needs_operator" : "held_for_evidence",
          holdReason: reason,
          updatedAt: new Date().toISOString(),
        });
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
  /** Optional test hook to simulate crash / unacknowledged external call (F1.5-11) or consent withdrawal mid-run (F1.4-04) */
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

  let runRecord = findDeliverableRunById(runId);
  if (!runRecord) {
    const entity = await repo.findTaxEntityById(
      entitlement.accountId,
      entitlement.entityId,
    );
    const evaluated = entity ? await evaluateEntityEvidence(entity, repo) : null;
    runRecord = saveDeliverableRun({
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
    });
  }

  const { leases, store } = createHostWorkflowPorts();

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
        const current = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...current,
          status: "running",
          currentStage: "prepare",
          updatedAt: new Date().toISOString(),
        });

        const entity = await repo.findTaxEntityById(
          entitlement.accountId,
          entitlement.entityId,
        );
        if (!entity) {
          return { status: "refused", reason: "Active tax entity not found." };
        }

        const evaluated = await evaluateEntityEvidence(entity, repo);
        if (!evaluated.gapAnalysis.complete) {
          saveDeliverableRun({
            ...findDeliverableRunById(runId)!,
            status: "held_for_evidence",
            holdReason: "evidence_incomplete_at_prepare",
            updatedAt: new Date().toISOString(),
          });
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
        const totalRevenueVnd =
          entity.entityType === "hkd"
            ? evaluated.personYearHkdRevenue
            : computeEntityKnownRevenue(intake);

        const prepared: PreparedSnapshot = {
          runId,
          accountId: entitlement.accountId,
          entityId: entity.id,
          entityName: entity.customName,
          entityType: entity.entityType,
          taxpayerKey: entity.taxpayerKey,
          taxYear: entity.taxYear,
          sku: entitlement.sku === "filing_pack" ? "filing_pack" : "risk_audit",
          asOfDate: activeVersion.legalDataAsOf,
          versionSetId: activeVersion.versionSetId,
          evidenceRevision: entity.evidenceRevision,
          evidenceSnapshotHash: evaluated.evidenceSnapshotHash,
          totalRevenueVnd,
          hkdMethod: intake.hkdMethod ?? "percentage",
          audit,
          consentCheckpoint,
        };

        const afterPrepare = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...afterPrepare,
          evidenceRevision: entity.evidenceRevision,
          evidenceSnapshotHash: evaluated.evidenceSnapshotHash,
          consentCheckpointJson: consentCheckpoint
            ? (consentCheckpoint as unknown as Record<string, unknown>)
            : null,
          stageLabelsCompleted: [DELIVERABLE_STAGE_LABELS.prepare],
          updatedAt: new Date().toISOString(),
        });

        return { status: "acquired", answer: Promise.resolve(prepared) };
      },

      interpret: async ({ prepared }) => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("interpret", runId);
        }
        const current = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...current,
          currentStage: "interpret",
          updatedAt: new Date().toISOString(),
        });

        // F1.5-11: External call intent ledger — never repeat an unacknowledged external call automatically!
        const intentKey = `intent:${runId}:interpret`;
        const requestHash = createHash("sha256")
          .update(`${runId}:${prepared.evidenceSnapshotHash}:${prepared.versionSetId}`)
          .digest("hex");
        const existingIntent = getExternalCallIntent(intentKey);
        if (existingIntent?.status === "started") {
          saveExternalCallIntent({
            ...existingIntent,
            status: "needs_operator",
            updatedAt: new Date().toISOString(),
          });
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
        saveExternalCallIntent({
          idempotencyKey: intentKey,
          runId,
          phase: "interpret",
          requestHash,
          status: "started",
          createdAt: intentNow,
          updatedAt: intentNow,
        });

        if (options.simulateUncertainPhase === "interpret") {
          return {
            status: "uncertain",
            reason: "Simulated crash during interpret call before acknowledgement (F1.5-11).",
          };
        }

        const urgentSteps = prepared.audit.categories
          .filter((c) => c.severity === "red" || c.severity === "yellow")
          .map((c) => `${c.id}: ${c.nextStep}`);
        const digest: InterpretedDigest = {
          summaryVi: `Tổng hợp 14 hạng mục rủi ro cho ${prepared.entityName} (kỳ ${prepared.taxYear}): ${prepared.audit.overallBadgeFull}.`,
          actionPlanSteps:
            urgentSteps.length > 0
              ? urgentSteps
              : [
                  "Lưu giữ đầy đủ chứng từ kế toán và sao kê theo quy định 5 năm.",
                  "Theo dõi lịch hạn nộp tờ khai cá nhân (.ics) đính kèm.",
                ],
          intentKey,
        };

        saveExternalCallIntent({
          idempotencyKey: intentKey,
          runId,
          phase: "interpret",
          requestHash,
          status: "acknowledged",
          storedResponse: digest,
          createdAt: intentNow,
          updatedAt: new Date().toISOString(),
        });

        const afterInterpret = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...afterInterpret,
          stageLabelsCompleted: [
            DELIVERABLE_STAGE_LABELS.prepare,
            DELIVERABLE_STAGE_LABELS.interpret,
          ],
          updatedAt: new Date().toISOString(),
        });

        return { status: "acquired", answer: Promise.resolve(digest) };
      },

      render: async ({ prepared, interpretation }) => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("render", runId);
        }
        const current = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...current,
          currentStage: "render",
          updatedAt: new Date().toISOString(),
        });

        const snapshotPayload: Record<string, unknown> = {
          run_id: runId,
          entity_id: prepared.entityId,
          entity_name: prepared.entityName,
          entity_type: prepared.entityType,
          taxpayer_key: prepared.taxpayerKey,
          tax_year: prepared.taxYear,
          as_of_date: prepared.asOfDate,
          version_set: prepared.versionSetId,
          variant: prepared.entityType === "hkd" ? "hkd" : "pit",
          ledger_code: prepared.totalRevenueVnd <= 1_000_000_000 ? "S1a" : "S2a",
          total_revenue_vnd: prepared.totalRevenueVnd,
          method: prepared.hkdMethod,
          overall_severity: prepared.audit.overall,
          audit: prepared.audit,
          categories: prepared.audit.categories,
          findings: prepared.audit.categories,
          summary_vi: interpretation.summaryVi,
          action_plan: interpretation.actionPlanSteps,
        };

        const workerResponse = await renderDeliverableWithWorker(
          {
            kind: prepared.sku,
            snapshot: snapshotPayload,
            try_pdf: false,
          },
          {
            workerUrl: options.workerUrl,
            hmacSecret: options.hmacSecret,
            fetchImpl: options.fetchImpl,
          },
        );

        const afterRender = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...afterRender,
          watermark: workerResponse.watermark || buildDraftWatermark(prepared.asOfDate),
          stageLabelsCompleted: [
            DELIVERABLE_STAGE_LABELS.prepare,
            DELIVERABLE_STAGE_LABELS.interpret,
            DELIVERABLE_STAGE_LABELS.render,
          ],
          updatedAt: new Date().toISOString(),
        });

        return {
          status: "acquired",
          answer: Promise.resolve({ workerResponse }),
        };
      },

      publish: async ({ artifact, publicationKey }) => {
        if (options.onBeforeStage) {
          await options.onBeforeStage("publish", runId);
        }
        const current = findDeliverableRunById(runId)!;
        saveDeliverableRun({
          ...current,
          currentStage: "publish",
          updatedAt: new Date().toISOString(),
        });

        // F1.5-11: External call intent ledger for publish
        const pubIntentKey = `intent:${runId}:publish:${publicationKey}`;
        const existingPubIntent = getExternalCallIntent(pubIntentKey);
        if (existingPubIntent?.status === "started") {
          saveExternalCallIntent({
            ...existingPubIntent,
            status: "needs_operator",
            updatedAt: new Date().toISOString(),
          });
          return {
            status: "uncertain",
            reason:
              "Uncertain prior publish call without acknowledgement — awaiting reconciliation.",
          };
        }

        // Recheck scoped document consent checkpoint before publishing (F1.4-04)!
        if (current.consentCheckpointJson) {
          const cp =
            current.consentCheckpointJson as unknown as Parameters<
              typeof recheckDocumentConsentCheckpoint
            >[1];
          const stillGranted = await recheckDocumentConsentCheckpoint(
            entitlement.accountId,
            cp,
            repo,
          );
          if (!stillGranted) {
            saveDeliverableRun({
              ...current,
              status: "cancelled",
              holdReason: "consent_withdrawn_before_publish",
              updatedAt: new Date().toISOString(),
            });
            return {
              status: "refused",
              reason: "Document consent was withdrawn before publish; run stopped.",
            };
          }
        }

        // Recheck evidence snapshot hash has not changed since `prepare`
        const entity = await repo.findTaxEntityById(
          entitlement.accountId,
          entitlement.entityId,
        );
        if (!entity) {
          return { status: "refused", reason: "Entity disappeared before publish." };
        }
        const freshEvaluated = await evaluateEntityEvidence(entity, repo);
        if (
          current.evidenceSnapshotHash &&
          freshEvaluated.evidenceSnapshotHash !== current.evidenceSnapshotHash
        ) {
          saveDeliverableRun({
            ...current,
            status: "held_for_evidence",
            holdReason: "evidence_changed_before_publish",
            updatedAt: new Date().toISOString(),
          });
          return {
            status: "refused",
            reason: "Evidence changed before publish; run re-held.",
          };
        }

        const intentStart = new Date().toISOString();
        saveExternalCallIntent({
          idempotencyKey: pubIntentKey,
          runId,
          phase: "publish",
          requestHash: current.evidenceSnapshotHash,
          status: "started",
          createdAt: intentStart,
          updatedAt: intentStart,
        });

        if (options.simulateUncertainPhase === "publish") {
          return {
            status: "uncertain",
            reason: "Simulated crash during publish before acknowledgement (F1.5-11).",
          };
        }

        // Persist every artifact into `LocalFsStorageAdapter`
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

        saveExternalCallIntent({
          idempotencyKey: pubIntentKey,
          runId,
          phase: "publish",
          requestHash: current.evidenceSnapshotHash,
          status: "acknowledged",
          storedResponse: receipt,
          createdAt: intentStart,
          updatedAt: publishedAt,
        });

        saveDeliverableRun({
          ...findDeliverableRunById(runId)!,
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
        });

        const freshEnt = findEntitlementById(entitlement.id);
        if (freshEnt) {
          saveEntitlement({
            ...freshEnt,
            status: "published",
            deliverableRunId: runId,
            updatedAt: publishedAt,
          });
        }

        return { status: "acquired", answer: Promise.resolve(receipt) };
      },
    },
  });

  const finalRun = findDeliverableRunById(runId)!;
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
): Promise<DownloadDeliverableResult | DownloadDeliverableRefusal> {
  const run = findDeliverableRunById(input.runId);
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

  const target =
    (input.filename
      ? run.artifacts.find((a) => a.filename === input.filename)
      : undefined) ??
    (input.kind
      ? run.artifacts.find((a) => a.kind === input.kind)
      : undefined) ??
    run.artifacts[0];

  if (!target) {
    return {
      ok: false,
      code: "artifact_not_found",
      httpStatus: 404,
      message: "Requested artifact file not found in this deliverable run.",
    };
  }

  const bytes = await storage.getObject(target.storageKey);
  if (!bytes) {
    return {
      ok: false,
      code: "artifact_not_found",
      httpStatus: 404,
      message: "Artifact object missing from storage.",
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

  saveDeliverableRun({
    ...run,
    preExportReceipts: [...run.preExportReceipts, receipt],
    updatedAt: receipt.confirmedAt,
  });

  return {
    ok: true,
    bytes,
    artifact: target,
    receipt,
  };
}
