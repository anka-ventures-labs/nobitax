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
  getOrCreateEntityIntakeState,
  saveEntityIntakeState,
} from "@/lib/nobi/state";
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
