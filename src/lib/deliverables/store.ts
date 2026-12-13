import type { ArtifactStageId } from "@anka-ventures/expert-workflows";
import type { RiskAuditOutput } from "@nobitax/tax-engine";
import type { ProductSku } from "@/lib/commerce/catalog";

export interface StoredArtifactFile {
  kind: string;
  filename: string;
  contentType: string;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
}

export interface PreExportReceiptRecord {
  id: string;
  runId: string;
  accountId: string;
  artifactFilename: string;
  asOfDate: string;
  watermark: string;
  confirmedDraftDisclaimer: true;
  confirmedAt: string;
}

export interface ExternalCallIntentRecord {
  idempotencyKey: string;
  runId: string;
  phase: "interpret" | "publish";
  requestHash: string;
  status: "started" | "acknowledged" | "reconciled_not_happened" | "needs_operator";
  storedResponse?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface DeliverableRunRecord {
  id: string;
  entitlementId: string;
  accountId: string;
  entityId: string;
  taxYear: number;
  sku: ProductSku;
  versionSetId: string;
  asOfDate: string;
  evidenceRevision: number;
  evidenceSnapshotHash: string;
  consentCheckpointJson: Record<string, unknown> | null;
  status:
    | "queued"
    | "running"
    | "retrying"
    | "held_for_evidence"
    | "needs_operator"
    | "ready"
    | "failed"
    | "cancelled";
  currentStage: ArtifactStageId | "publish" | null;
  stageLabelsCompleted: string[];
  holdReason: string | null;
  watermark: string | null;
  artifacts: StoredArtifactFile[];
  scorecard: RiskAuditOutput | null;
  preExportReceipts: PreExportReceiptRecord[];
  createdAt: string;
  updatedAt: string;
}

interface CheckpointRecord {
  status: "acquired" | "cached";
  claimToken: string;
  output?: unknown;
}

interface PublicationRecord {
  status: "acquired" | "cached";
  claimToken: string;
  receipt?: unknown;
}

interface DeliverablesStoreState {
  runsById: Map<string, DeliverableRunRecord>;
  activeLeases: Map<string, string>; // runId -> leaseToken
  checkpoints: Map<string, CheckpointRecord>; // `${runId}:${stageId}`
  publications: Map<string, PublicationRecord>; // `${runId}:${publicationKey}`
  holds: Array<{
    runId: string;
    phase: string;
    status: "acquired" | "uncertain";
    reason: string;
    recordedAt: string;
  }>;
  externalCallIntents: Map<string, ExternalCallIntentRecord>;
}

declare global {
  var __nobitaxDeliverablesStore: DeliverablesStoreState | undefined;
}

function getStore(): DeliverablesStoreState {
  if (!globalThis.__nobitaxDeliverablesStore) {
    globalThis.__nobitaxDeliverablesStore = {
      runsById: new Map(),
      activeLeases: new Map(),
      checkpoints: new Map(),
      publications: new Map(),
      holds: [],
      externalCallIntents: new Map(),
    };
  }
  return globalThis.__nobitaxDeliverablesStore;
}

export function resetDeliverablesStore(): void {
  globalThis.__nobitaxDeliverablesStore = {
    runsById: new Map(),
    activeLeases: new Map(),
    checkpoints: new Map(),
    publications: new Map(),
    holds: [],
    externalCallIntents: new Map(),
  };
}

export function saveDeliverableRun(run: DeliverableRunRecord): DeliverableRunRecord {
  getStore().runsById.set(run.id, run);
  return run;
}

export function findDeliverableRunById(runId: string): DeliverableRunRecord | null {
  return getStore().runsById.get(runId) ?? null;
}

export function listAccountDeliverableRuns(
  accountId: string,
  entityId?: string,
): DeliverableRunRecord[] {
  return [...getStore().runsById.values()]
    .filter(
      (r) =>
        r.accountId === accountId &&
        (entityId === undefined || r.entityId === entityId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getDeliverablesWorkflowInternals(): DeliverablesStoreState {
  return getStore();
}

export function getExternalCallIntent(
  idempotencyKey: string,
): ExternalCallIntentRecord | null {
  return getStore().externalCallIntents.get(idempotencyKey) ?? null;
}

export function saveExternalCallIntent(
  intent: ExternalCallIntentRecord,
): ExternalCallIntentRecord {
  getStore().externalCallIntents.set(intent.idempotencyKey, intent);
  return intent;
}
