import type { ArtifactStageId } from "@anka-ventures/expert-workflows";
import type { RiskAuditOutput } from "@nobitax/tax-engine";
import type { ProductSku } from "@/lib/commerce/catalog";
import { resolvePgExecutor, type NobitaxRepository } from "@/lib/db";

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
  activeLeases: Map<string, { leaseToken: string; acquiredAtMs: number }>; // runId -> lease info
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

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapDeliverableRunRow(r: any): DeliverableRunRecord {
  return {
    id: r.id,
    entitlementId: r.entitlement_id,
    accountId: r.account_id,
    entityId: r.entity_id,
    taxYear: Number(r.tax_year),
    sku: r.sku as ProductSku,
    versionSetId: r.version_set_id,
    asOfDate: r.as_of_date ?? "",
    evidenceRevision: Number(r.evidence_revision ?? 1),
    evidenceSnapshotHash: r.evidence_snapshot_hash,
    consentCheckpointJson: r.consent_checkpoint_json ?? null,
    status: r.status,
    currentStage: r.current_stage ?? null,
    stageLabelsCompleted: Array.isArray(r.stage_labels_completed_json)
      ? r.stage_labels_completed_json
      : [],
    holdReason: r.hold_reason ?? null,
    watermark: r.watermark ?? null,
    artifacts: Array.isArray(r.artifacts_json) ? r.artifacts_json : [],
    scorecard: r.scorecard_json ?? null,
    preExportReceipts: Array.isArray(r.pre_export_receipts_json)
      ? r.pre_export_receipts_json
      : [],
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapExternalCallIntentRow(r: any): ExternalCallIntentRecord {
  return {
    idempotencyKey: r.idempotency_key,
    runId: r.run_id,
    phase: r.phase,
    requestHash: r.request_hash,
    status: r.status,
    storedResponse: r.stored_response_json ?? undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ===== Synchronous in-memory helpers (used in unit tests without DATABASE_URL) =====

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

// ===== PG-backed async deliverables store operations =====

export async function saveDeliverableRunAsync(
  run: DeliverableRunRecord,
  repo?: NobitaxRepository,
): Promise<DeliverableRunRecord> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return saveDeliverableRun(run);
  const res = await pg.query(
    `INSERT INTO deliverable_runs
      (id, entitlement_id, account_id, entity_id, tax_year, sku, version_set_id, as_of_date,
       evidence_revision, evidence_snapshot_hash, consent_checkpoint_json, status, current_stage,
       stage_labels_completed_json, hold_reason, watermark, artifacts_json, scorecard_json,
       pre_export_receipts_json, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15,$16,$17::jsonb,$18::jsonb,$19::jsonb,$20,$21)
     ON CONFLICT (id) DO UPDATE SET
       as_of_date = EXCLUDED.as_of_date,
       evidence_revision = EXCLUDED.evidence_revision,
       evidence_snapshot_hash = EXCLUDED.evidence_snapshot_hash,
       consent_checkpoint_json = EXCLUDED.consent_checkpoint_json,
       status = EXCLUDED.status,
       current_stage = EXCLUDED.current_stage,
       stage_labels_completed_json = EXCLUDED.stage_labels_completed_json,
       hold_reason = EXCLUDED.hold_reason,
       watermark = EXCLUDED.watermark,
       artifacts_json = EXCLUDED.artifacts_json,
       scorecard_json = EXCLUDED.scorecard_json,
       pre_export_receipts_json = EXCLUDED.pre_export_receipts_json,
       updated_at = EXCLUDED.updated_at
     RETURNING *`,
    [
      run.id,
      run.entitlementId,
      run.accountId,
      run.entityId,
      run.taxYear,
      run.sku,
      run.versionSetId,
      run.asOfDate,
      run.evidenceRevision,
      run.evidenceSnapshotHash,
      run.consentCheckpointJson ? JSON.stringify(run.consentCheckpointJson) : null,
      run.status,
      run.currentStage,
      JSON.stringify(run.stageLabelsCompleted),
      run.holdReason,
      run.watermark,
      JSON.stringify(run.artifacts),
      run.scorecard ? JSON.stringify(run.scorecard) : null,
      JSON.stringify(run.preExportReceipts),
      run.createdAt,
      run.updatedAt,
    ],
  );
  return res.rows[0] ? mapDeliverableRunRow(res.rows[0]) : run;
}

export async function findDeliverableRunByIdAsync(
  runId: string,
  repo?: NobitaxRepository,
): Promise<DeliverableRunRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return findDeliverableRunById(runId);
  const res = await pg.query(
    "SELECT * FROM deliverable_runs WHERE id = $1 LIMIT 1",
    [runId],
  );
  return res.rows[0] ? mapDeliverableRunRow(res.rows[0]) : null;
}

export async function listAccountDeliverableRunsAsync(
  accountId: string,
  entityId?: string,
  repo?: NobitaxRepository,
): Promise<DeliverableRunRecord[]> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return listAccountDeliverableRuns(accountId, entityId);
  const res = await pg.query(
    `SELECT * FROM deliverable_runs
     WHERE account_id = $1 AND ($2::text IS NULL OR entity_id = $2)
     ORDER BY created_at DESC`,
    [accountId, entityId ?? null],
  );
  return res.rows.map(mapDeliverableRunRow);
}

export async function getExternalCallIntentAsync(
  idempotencyKey: string,
  repo?: NobitaxRepository,
): Promise<ExternalCallIntentRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return getExternalCallIntent(idempotencyKey);
  const res = await pg.query(
    "SELECT * FROM deliverable_external_call_intents WHERE idempotency_key = $1 LIMIT 1",
    [idempotencyKey],
  );
  return res.rows[0] ? mapExternalCallIntentRow(res.rows[0]) : null;
}

export async function saveExternalCallIntentAsync(
  intent: ExternalCallIntentRecord,
  repo?: NobitaxRepository,
): Promise<ExternalCallIntentRecord> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return saveExternalCallIntent(intent);
  const res = await pg.query(
    `INSERT INTO deliverable_external_call_intents
      (idempotency_key, run_id, phase, request_hash, status, stored_response_json, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
     ON CONFLICT (idempotency_key) DO UPDATE SET
       status = EXCLUDED.status,
       stored_response_json = EXCLUDED.stored_response_json,
       updated_at = EXCLUDED.updated_at
     RETURNING *`,
    [
      intent.idempotencyKey,
      intent.runId,
      intent.phase,
      intent.requestHash,
      intent.status,
      intent.storedResponse !== undefined ? JSON.stringify(intent.storedResponse) : null,
      intent.createdAt,
      intent.updatedAt,
    ],
  );
  return res.rows[0] ? mapExternalCallIntentRow(res.rows[0]) : intent;
}

// ===== PG-backed durable workflow lease, checkpoint, publication & hold ports =====

const DEFAULT_WORKFLOW_LEASE_TTL_MS = 120_000;

export async function claimWorkflowLeaseAsync(
  runId: string,
  leaseToken: string,
  repo?: NobitaxRepository,
  leaseTtlMs = DEFAULT_WORKFLOW_LEASE_TTL_MS,
): Promise<boolean> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const internals = getStore();
    const existing = internals.activeLeases.get(runId);
    const nowMs = Date.now();
    if (existing && nowMs - existing.acquiredAtMs < leaseTtlMs) {
      return false;
    }
    internals.activeLeases.set(runId, { leaseToken, acquiredAtMs: nowMs });
    return true;
  }
  const res = await pg.query(
    `INSERT INTO deliverable_workflow_leases (run_id, lease_token, acquired_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (run_id) DO UPDATE SET
       lease_token = EXCLUDED.lease_token,
       acquired_at = NOW()
     WHERE deliverable_workflow_leases.acquired_at < NOW() - ($3 * INTERVAL '1 millisecond')
     RETURNING run_id`,
    [runId, leaseToken, leaseTtlMs],
  );
  return (res.rowCount ?? res.rows.length) > 0;
}

export async function releaseWorkflowLeaseAsync(
  runId: string,
  leaseToken: string,
  repo?: NobitaxRepository,
): Promise<void> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const internals = getStore();
    if (internals.activeLeases.get(runId)?.leaseToken === leaseToken) {
      internals.activeLeases.delete(runId);
    }
    return;
  }
  await pg.query(
    "DELETE FROM deliverable_workflow_leases WHERE run_id = $1 AND lease_token = $2",
    [runId, leaseToken],
  );
}

export async function verifyWorkflowLeaseAsync(
  runId: string,
  leaseToken: string,
  repo?: NobitaxRepository,
): Promise<boolean> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    return getStore().activeLeases.get(runId)?.leaseToken === leaseToken;
  }
  const res = await pg.query(
    "SELECT lease_token FROM deliverable_workflow_leases WHERE run_id = $1 LIMIT 1",
    [runId],
  );
  return res.rows[0]?.lease_token === leaseToken;
}

export async function openWorkflowCheckpointAsync(
  runId: string,
  stageId: ArtifactStageId,
  claimToken: string,
  repo?: NobitaxRepository,
): Promise<
  | { status: "acquired"; claimToken: string }
  | { status: "cached"; output: unknown }
  | { status: "uncertain"; reason: string }
> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const internals = getStore();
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
    internals.checkpoints.set(key, { status: "acquired", claimToken });
    return { status: "acquired", claimToken };
  }

  const inserted = await pg.query(
    `INSERT INTO deliverable_workflow_checkpoints (run_id, stage_id, status, claim_token)
     VALUES ($1, $2, 'acquired', $3)
     ON CONFLICT (run_id, stage_id) DO NOTHING
     RETURNING claim_token`,
    [runId, stageId, claimToken],
  );
  if ((inserted.rowCount ?? inserted.rows.length) > 0) {
    return { status: "acquired", claimToken };
  }

  const existing = await pg.query(
    `SELECT status, output_json FROM deliverable_workflow_checkpoints
     WHERE run_id = $1 AND stage_id = $2 LIMIT 1`,
    [runId, stageId],
  );
  const row = existing.rows[0];
  if (row?.status === "cached") {
    return { status: "cached", output: row.output_json };
  }
  return {
    status: "uncertain",
    reason: `Checkpoint ${stageId} was acquired previously without commit acknowledgement.`,
  };
}

export async function commitWorkflowCheckpointAsync(
  runId: string,
  stageId: ArtifactStageId,
  claimToken: string,
  output: unknown,
  repo?: NobitaxRepository,
): Promise<
  | { status: "cached"; output: unknown }
  | { status: "refused"; reason: string }
> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const internals = getStore();
    const key = `${runId}:${stageId}`;
    const existing = internals.checkpoints.get(key);
    if (!existing || existing.claimToken !== claimToken) {
      return { status: "refused", reason: "Checkpoint claim token mismatch." };
    }
    internals.checkpoints.set(key, { status: "cached", claimToken, output });
    return { status: "cached", output };
  }

  const res = await pg.query(
    `UPDATE deliverable_workflow_checkpoints
     SET status = 'cached', output_json = $4::jsonb, updated_at = NOW()
     WHERE run_id = $1 AND stage_id = $2 AND claim_token = $3
     RETURNING output_json`,
    [runId, stageId, claimToken, JSON.stringify(output)],
  );
  if ((res.rowCount ?? res.rows.length) === 0) {
    return { status: "refused", reason: "Checkpoint claim token mismatch." };
  }
  return { status: "cached", output };
}

export async function openWorkflowPublicationAsync(
  runId: string,
  publicationKey: string,
  claimToken: string,
  repo?: NobitaxRepository,
): Promise<
  | { status: "acquired"; claimToken: string }
  | { status: "cached"; receipt: unknown }
  | { status: "uncertain"; reason: string }
> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const internals = getStore();
    const key = `${runId}:${publicationKey}`;
    const existing = internals.publications.get(key);
    if (existing?.status === "cached") {
      return { status: "cached", receipt: existing.receipt };
    }
    if (existing?.status === "acquired") {
      return {
        status: "uncertain",
        reason:
          "Publication intent was acquired earlier without acknowledgement; reconcile first.",
      };
    }
    internals.publications.set(key, { status: "acquired", claimToken });
    return { status: "acquired", claimToken };
  }

  const inserted = await pg.query(
    `INSERT INTO deliverable_workflow_publications (run_id, publication_key, status, claim_token)
     VALUES ($1, $2, 'acquired', $3)
     ON CONFLICT (run_id, publication_key) DO NOTHING
     RETURNING claim_token`,
    [runId, publicationKey, claimToken],
  );
  if ((inserted.rowCount ?? inserted.rows.length) > 0) {
    return { status: "acquired", claimToken };
  }

  const existing = await pg.query(
    `SELECT status, receipt_json FROM deliverable_workflow_publications
     WHERE run_id = $1 AND publication_key = $2 LIMIT 1`,
    [runId, publicationKey],
  );
  const row = existing.rows[0];
  if (row?.status === "cached") {
    return { status: "cached", receipt: row.receipt_json };
  }
  return {
    status: "uncertain",
    reason:
      "Publication intent was acquired earlier without acknowledgement; reconcile first.",
  };
}

export async function commitWorkflowPublicationAsync(
  runId: string,
  publicationKey: string,
  claimToken: string,
  receipt: unknown,
  repo?: NobitaxRepository,
): Promise<
  | { status: "cached"; receipt: unknown }
  | { status: "refused"; reason: string }
> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const internals = getStore();
    const key = `${runId}:${publicationKey}`;
    const existing = internals.publications.get(key);
    if (!existing || existing.claimToken !== claimToken) {
      return { status: "refused", reason: "Publication claim token mismatch." };
    }
    internals.publications.set(key, { status: "cached", claimToken, receipt });
    return { status: "cached", receipt };
  }

  const res = await pg.query(
    `UPDATE deliverable_workflow_publications
     SET status = 'cached', receipt_json = $4::jsonb, updated_at = NOW()
     WHERE run_id = $1 AND publication_key = $2 AND claim_token = $3
     RETURNING receipt_json`,
    [runId, publicationKey, claimToken, JSON.stringify(receipt)],
  );
  if ((res.rowCount ?? res.rows.length) === 0) {
    return { status: "refused", reason: "Publication claim token mismatch." };
  }
  return { status: "cached", receipt };
}

export async function recordWorkflowHoldAsync(
  input: {
    runId: string;
    phase: string;
    status: "acquired" | "uncertain";
    reason: string;
  },
  repo?: NobitaxRepository,
): Promise<void> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    getStore().holds.push({
      ...input,
      recordedAt: new Date().toISOString(),
    });
    return;
  }
  await pg.query(
    `INSERT INTO deliverable_workflow_holds (run_id, phase, status, reason)
     VALUES ($1, $2, $3, $4)`,
    [input.runId, input.phase, input.status, input.reason],
  );
}
