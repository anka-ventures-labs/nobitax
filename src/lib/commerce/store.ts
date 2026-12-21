import { resolvePgExecutor, type NobitaxRepository } from "@/lib/db";
import type { ProductSku } from "./catalog";

export type PurchaseStatus = "pending" | "paid" | "expired" | "refunded";
export type EntitlementStatus =
  | "paid"
  | "held_for_evidence"
  | "admitted"
  | "published";

export interface PurchaseRecord {
  id: string;
  idempotencyKey: string;
  accountId: string;
  entityId: string | null;
  taxYear: number | null;
  sku: ProductSku;
  amountVnd: number;
  firstTimeDiscountApplied: boolean;
  status: PurchaseStatus;
  evidenceRevision: number | null;
  evidenceSnapshotHash: string | null;
  payosOrderCode: string;
  payosQrUrl: string;
  payosTransferNote: string;
  payosPaymentLinkId?: string | null;
  payosCheckoutUrl?: string | null;
  payosQrCode?: string | null;
  payosAccountNumber?: string | null;
  payosAccountName?: string | null;
  payosBin?: string | null;
  paidAmountVnd?: number | null;
  grantEvidence?: Record<string, unknown> | null;
  receiptHash: string | null;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
}

export interface EntitlementRecord {
  id: string;
  purchaseId: string;
  accountId: string;
  entityId: string;
  taxYear: number;
  sku: ProductSku;
  status: EntitlementStatus;
  holdReason: string | null;
  holdMessage: string | null;
  deliverableRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CommerceOperationClaimRecord {
  operationKey: string;
  accountId?: string | null;
  status: "claimed" | "settled" | "compensated";
  output?: unknown;
  receipt?: unknown;
  updatedAt?: string;
}

interface CommerceStoreState {
  orderSeq: number;
  reconcileSequence: Map<string, number>;
  purchasesById: Map<string, PurchaseRecord>;
  purchaseByOrderCode: Map<string, string>;
  purchaseByAccountIdempotencyKey: Map<string, string>;
  purchaseByIdempotencyKey: Map<string, string>;
  entitlementsById: Map<string, EntitlementRecord>;
  entitlementByPurchaseId: Map<string, string>;
  claimsByOperationKey: Map<string, CommerceOperationClaimRecord>;
  webhookReceiptHashes: Set<string>;
}

declare global {
  var __nobitaxCommerceStore: CommerceStoreState | undefined;
}

function getCommerceStore(): CommerceStoreState {
  if (!globalThis.__nobitaxCommerceStore) {
    globalThis.__nobitaxCommerceStore = {
      orderSeq: 100_000,
      reconcileSequence: new Map(),
      purchasesById: new Map(),
      purchaseByOrderCode: new Map(),
      purchaseByAccountIdempotencyKey: new Map(),
      purchaseByIdempotencyKey: new Map(),
      entitlementsById: new Map(),
      entitlementByPurchaseId: new Map(),
      claimsByOperationKey: new Map(),
      webhookReceiptHashes: new Set(),
    };
  }
  return globalThis.__nobitaxCommerceStore;
}

export function resetCommerceStore(): void {
  globalThis.__nobitaxCommerceStore = {
    orderSeq: 100_000,
    reconcileSequence: new Map(),
    purchasesById: new Map(),
    purchaseByOrderCode: new Map(),
    purchaseByAccountIdempotencyKey: new Map(),
    purchaseByIdempotencyKey: new Map(),
    entitlementsById: new Map(),
    entitlementByPurchaseId: new Map(),
    claimsByOperationKey: new Map(),
    webhookReceiptHashes: new Set(),
  };
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapPurchaseRow(r: any): PurchaseRecord {
  const createdAt = toIso(r.created_at);
  return {
    id: r.id,
    idempotencyKey: r.idempotency_key ?? r.id,
    accountId: r.account_id,
    entityId: r.entity_id ?? null,
    taxYear: r.tax_year !== null && r.tax_year !== undefined ? Number(r.tax_year) : null,
    sku: r.sku as ProductSku,
    amountVnd: Number(r.amount_vnd),
    firstTimeDiscountApplied: Boolean(r.first_time_discount_applied),
    status: r.status as PurchaseStatus,
    evidenceRevision:
      r.evidence_revision !== null && r.evidence_revision !== undefined
        ? Number(r.evidence_revision)
        : null,
    evidenceSnapshotHash: r.evidence_snapshot_hash ?? null,
    payosOrderCode: String(r.payos_order_code),
    payosQrUrl: r.payos_qr_url ?? "",
    payosTransferNote: r.payos_transfer_note ?? "",
    payosPaymentLinkId: r.payos_payment_link_id ?? null,
    payosCheckoutUrl: r.payos_checkout_url ?? null,
    payosQrCode: r.payos_qr_code ?? null,
    payosAccountNumber: r.payos_account_number ?? null,
    payosAccountName: r.payos_account_name ?? null,
    payosBin: r.payos_bin ?? null,
    paidAmountVnd:
      r.paid_amount_vnd !== null && r.paid_amount_vnd !== undefined
        ? Number(r.paid_amount_vnd)
        : null,
    grantEvidence:
      r.grant_evidence && typeof r.grant_evidence === "object"
        ? (r.grant_evidence as Record<string, unknown>)
        : null,
    receiptHash: r.receipt_hash ?? null,
    createdAt,
    expiresAt: r.expires_at ? toIso(r.expires_at) : createdAt,
    paidAt: toNullableIso(r.paid_at),
  };
}

function mapEntitlementRow(r: any): EntitlementRecord {
  return {
    id: r.id,
    purchaseId: r.purchase_id,
    accountId: r.account_id,
    entityId: r.entity_id,
    taxYear: Number(r.tax_year),
    sku: r.sku as ProductSku,
    status: r.status as EntitlementStatus,
    holdReason: r.hold_reason ?? null,
    holdMessage: r.hold_message ?? null,
    deliverableRunId: r.deliverable_run_id ?? null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ===== Synchronous in-memory store helpers (used when running without DATABASE_URL in unit tests) =====

export function nextPayosOrderCode(): string {
  const s = getCommerceStore();
  s.orderSeq += 1;
  return String(s.orderSeq);
}

export function savePurchase(purchase: PurchaseRecord): PurchaseRecord {
  const s = getCommerceStore();
  s.purchasesById.set(purchase.id, purchase);
  s.purchaseByOrderCode.set(purchase.payosOrderCode, purchase.id);
  s.purchaseByAccountIdempotencyKey.set(
    `${purchase.accountId}:${purchase.idempotencyKey}`,
    purchase.id,
  );
  s.purchaseByIdempotencyKey.set(purchase.idempotencyKey, purchase.id);
  return purchase;
}

export function findPurchaseById(purchaseId: string): PurchaseRecord | null {
  return getCommerceStore().purchasesById.get(purchaseId) ?? null;
}

export function findPurchaseByOrderCode(orderCode: string): PurchaseRecord | null {
  const s = getCommerceStore();
  const id = s.purchaseByOrderCode.get(String(orderCode));
  return id ? s.purchasesById.get(id) ?? null : null;
}

export function findPurchaseByIdempotencyKey(
  key: string,
  accountId?: string,
): PurchaseRecord | null {
  const s = getCommerceStore();
  const id = accountId
    ? s.purchaseByAccountIdempotencyKey.get(`${accountId}:${key}`)
    : s.purchaseByIdempotencyKey.get(key);
  return id ? s.purchasesById.get(id) ?? null : null;
}

export function listAccountPurchases(accountId: string): PurchaseRecord[] {
  return [...getCommerceStore().purchasesById.values()]
    .filter((p) => p.accountId === accountId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listAccountPaidSkus(accountId: string): ProductSku[] {
  return listAccountPurchases(accountId)
    .filter((p) => p.status === "paid")
    .map((p) => p.sku);
}

export function listPurchasesForReconciliation(options: {
  limit?: number;
  expiredLookbackMs?: number;
} = {}): PurchaseRecord[] {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const lookbackMs = options.expiredLookbackMs ?? 24 * 60 * 60 * 1000;
  const expiredCutoff = Date.now() - lookbackMs;
  const { purchasesById, reconcileSequence } = getCommerceStore();
  const batch = [...purchasesById.values()]
    .filter((p) => {
      if (p.status === "pending") return true;
      if (p.status === "expired") {
        const createdMs = Date.parse(p.createdAt);
        return Number.isFinite(createdMs) && createdMs >= expiredCutoff;
      }
      return false;
    })
    .sort((a, b) => (reconcileSequence.get(a.id) ?? 0) - (reconcileSequence.get(b.id) ?? 0)
      || a.createdAt.localeCompare(b.createdAt))
    .slice(0, limit);
  let sequence = 0;
  for (const last of reconcileSequence.values()) sequence = Math.max(sequence, last);
  for (const purchase of batch) reconcileSequence.set(purchase.id, ++sequence);
  return batch;
}

export function saveEntitlement(entitlement: EntitlementRecord): EntitlementRecord {
  const s = getCommerceStore();
  s.entitlementsById.set(entitlement.id, entitlement);
  s.entitlementByPurchaseId.set(entitlement.purchaseId, entitlement.id);
  return entitlement;
}

export function findEntitlementByPurchaseId(
  purchaseId: string,
): EntitlementRecord | null {
  const s = getCommerceStore();
  const id = s.entitlementByPurchaseId.get(purchaseId);
  return id ? s.entitlementsById.get(id) ?? null : null;
}

export function findEntitlementById(id: string): EntitlementRecord | null {
  return getCommerceStore().entitlementsById.get(id) ?? null;
}

export function listAccountEntitlements(accountId: string): EntitlementRecord[] {
  return [...getCommerceStore().entitlementsById.values()]
    .filter((e) => e.accountId === accountId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getCommerceClaim(
  operationKey: string,
): CommerceOperationClaimRecord | null {
  return getCommerceStore().claimsByOperationKey.get(operationKey) ?? null;
}

export function setCommerceClaim(record: CommerceOperationClaimRecord): void {
  getCommerceStore().claimsByOperationKey.set(record.operationKey, record);
}

export function deleteCommerceClaim(operationKey: string): void {
  getCommerceStore().claimsByOperationKey.delete(operationKey);
}

export function recordWebhookReceiptHash(hash: string): boolean {
  const s = getCommerceStore();
  if (s.webhookReceiptHashes.has(hash)) return false;
  s.webhookReceiptHashes.add(hash);
  return true;
}

// ===== PG-backed async commerce store operations (fall back to memory ONLY when DATABASE_URL is absent) =====

export async function nextPayosOrderCodeAsync(
  repo?: NobitaxRepository,
): Promise<string> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return nextPayosOrderCode();
  const res = await pg.query(
    "SELECT nextval('payos_order_code_seq')::text AS order_code",
  );
  return String(res.rows[0]?.order_code);
}

export async function savePurchaseAsync(
  purchase: PurchaseRecord,
  repo?: NobitaxRepository,
): Promise<PurchaseRecord> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return savePurchase(purchase);
  const res = await pg.query(
    `INSERT INTO purchases
      (id, idempotency_key, account_id, entity_id, tax_year, sku, amount_vnd, first_time_discount_applied,
       status, evidence_revision, evidence_snapshot_hash, payos_order_code, payos_qr_url, payos_transfer_note,
       receipt_hash, created_at, expires_at, paid_at,
       payos_payment_link_id, payos_checkout_url, payos_qr_code, payos_account_number, payos_account_name,
       payos_bin, paid_amount_vnd, grant_evidence)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       receipt_hash = COALESCE(EXCLUDED.receipt_hash, purchases.receipt_hash),
       paid_at = COALESCE(EXCLUDED.paid_at, purchases.paid_at),
       evidence_revision = EXCLUDED.evidence_revision,
       evidence_snapshot_hash = EXCLUDED.evidence_snapshot_hash,
       payos_payment_link_id = COALESCE(EXCLUDED.payos_payment_link_id, purchases.payos_payment_link_id),
       payos_checkout_url = COALESCE(EXCLUDED.payos_checkout_url, purchases.payos_checkout_url),
       payos_qr_code = COALESCE(EXCLUDED.payos_qr_code, purchases.payos_qr_code),
       payos_account_number = COALESCE(EXCLUDED.payos_account_number, purchases.payos_account_number),
       payos_account_name = COALESCE(EXCLUDED.payos_account_name, purchases.payos_account_name),
       payos_bin = COALESCE(EXCLUDED.payos_bin, purchases.payos_bin),
       paid_amount_vnd = COALESCE(EXCLUDED.paid_amount_vnd, purchases.paid_amount_vnd),
       grant_evidence = COALESCE(EXCLUDED.grant_evidence, purchases.grant_evidence)
     RETURNING *`,
    [
      purchase.id,
      purchase.idempotencyKey,
      purchase.accountId,
      purchase.entityId,
      purchase.taxYear,
      purchase.sku,
      purchase.amountVnd,
      purchase.firstTimeDiscountApplied,
      purchase.status,
      purchase.evidenceRevision,
      purchase.evidenceSnapshotHash,
      purchase.payosOrderCode,
      purchase.payosQrUrl,
      purchase.payosTransferNote,
      purchase.receiptHash,
      purchase.createdAt,
      purchase.expiresAt,
      purchase.paidAt,
      purchase.payosPaymentLinkId ?? null,
      purchase.payosCheckoutUrl ?? null,
      purchase.payosQrCode ?? null,
      purchase.payosAccountNumber ?? null,
      purchase.payosAccountName ?? null,
      purchase.payosBin ?? null,
      purchase.paidAmountVnd ?? null,
      purchase.grantEvidence ? JSON.stringify(purchase.grantEvidence) : null,
    ],
  );
  return res.rows[0] ? mapPurchaseRow(res.rows[0]) : purchase;
}

export async function findPurchaseByIdAsync(
  purchaseId: string,
  repo?: NobitaxRepository,
): Promise<PurchaseRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return findPurchaseById(purchaseId);
  const res = await pg.query("SELECT * FROM purchases WHERE id = $1 LIMIT 1", [
    purchaseId,
  ]);
  return res.rows[0] ? mapPurchaseRow(res.rows[0]) : null;
}

export async function findPurchaseByOrderCodeAsync(
  orderCode: string,
  repo?: NobitaxRepository,
): Promise<PurchaseRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return findPurchaseByOrderCode(orderCode);
  const res = await pg.query(
    "SELECT * FROM purchases WHERE payos_order_code = $1 LIMIT 1",
    [String(orderCode)],
  );
  return res.rows[0] ? mapPurchaseRow(res.rows[0]) : null;
}

export async function findPurchaseByIdempotencyKeyAsync(
  accountId: string,
  key: string,
  repo?: NobitaxRepository,
): Promise<PurchaseRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return findPurchaseByIdempotencyKey(key, accountId);
  const res = await pg.query(
    "SELECT * FROM purchases WHERE account_id = $1 AND idempotency_key = $2 LIMIT 1",
    [accountId, key],
  );
  return res.rows[0] ? mapPurchaseRow(res.rows[0]) : null;
}

export async function listAccountPurchasesAsync(
  accountId: string,
  repo?: NobitaxRepository,
): Promise<PurchaseRecord[]> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return listAccountPurchases(accountId);
  const res = await pg.query(
    "SELECT * FROM purchases WHERE account_id = $1 ORDER BY created_at DESC",
    [accountId],
  );
  return res.rows.map(mapPurchaseRow);
}

export async function listAccountPaidSkusAsync(
  accountId: string,
  repo?: NobitaxRepository,
): Promise<ProductSku[]> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return listAccountPaidSkus(accountId);
  const res = await pg.query(
    "SELECT sku FROM purchases WHERE account_id = $1 AND status = 'paid' ORDER BY created_at DESC",
    [accountId],
  );
  return res.rows.map((r) => r.sku as ProductSku);
}

// A webhook may settle while a claim or cron is awaiting PayOS.
export async function expirePendingPurchaseAsync(id: string): Promise<PurchaseRecord | null> {
  const pg = resolvePgExecutor();
  if (!pg) {
    const current = findPurchaseById(id);
    return current?.status === "pending" ? savePurchase({ ...current, status: "expired" }) : current;
  }
  const res = await pg.query(
    "UPDATE purchases SET status = 'expired' WHERE id = $1 AND status = 'pending' RETURNING *",
    [id],
  );
  return res.rows[0] ? mapPurchaseRow(res.rows[0]) : findPurchaseByIdAsync(id);
}

export async function listPurchasesForReconciliationAsync(
  options: {
    limit?: number;
    expiredLookbackMs?: number;
  } = {},
  repo?: NobitaxRepository,
): Promise<PurchaseRecord[]> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const lookbackMs = options.expiredLookbackMs ?? 24 * 60 * 60 * 1000;
  const pg = resolvePgExecutor(repo);
  if (!pg) return listPurchasesForReconciliation({ limit, expiredLookbackMs: lookbackMs });

  const cutoffIso = new Date(Date.now() - lookbackMs).toISOString();
  const res = await pg.query(
    `WITH batch AS (
       SELECT id FROM purchases
       WHERE status = 'pending'
          OR (status = 'expired' AND created_at >= $1)
       ORDER BY last_reconciled_at ASC NULLS FIRST, created_at ASC, id
       LIMIT $2 FOR UPDATE SKIP LOCKED
     )
     UPDATE purchases p SET last_reconciled_at = NOW()
     FROM batch WHERE p.id = batch.id RETURNING p.*`,
    [cutoffIso, limit],
  );
  return res.rows.map(mapPurchaseRow);
}

export async function saveEntitlementAsync(
  entitlement: EntitlementRecord,
  repo?: NobitaxRepository,
): Promise<EntitlementRecord> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return saveEntitlement(entitlement);
  const res = await pg.query(
    `INSERT INTO entitlements
      (id, purchase_id, account_id, entity_id, tax_year, sku, status, hold_reason, hold_message, deliverable_run_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       hold_reason = EXCLUDED.hold_reason,
       hold_message = EXCLUDED.hold_message,
       deliverable_run_id = EXCLUDED.deliverable_run_id,
       updated_at = EXCLUDED.updated_at
     RETURNING *`,
    [
      entitlement.id,
      entitlement.purchaseId,
      entitlement.accountId,
      entitlement.entityId,
      entitlement.taxYear,
      entitlement.sku,
      entitlement.status,
      entitlement.holdReason,
      entitlement.holdMessage,
      entitlement.deliverableRunId,
      entitlement.createdAt,
      entitlement.updatedAt,
    ],
  );
  return res.rows[0] ? mapEntitlementRow(res.rows[0]) : entitlement;
}

export async function findEntitlementByPurchaseIdAsync(
  purchaseId: string,
  repo?: NobitaxRepository,
): Promise<EntitlementRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return findEntitlementByPurchaseId(purchaseId);
  const res = await pg.query(
    "SELECT * FROM entitlements WHERE purchase_id = $1 LIMIT 1",
    [purchaseId],
  );
  return res.rows[0] ? mapEntitlementRow(res.rows[0]) : null;
}

export async function findEntitlementByIdAsync(
  id: string,
  repo?: NobitaxRepository,
): Promise<EntitlementRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return findEntitlementById(id);
  const res = await pg.query("SELECT * FROM entitlements WHERE id = $1 LIMIT 1", [
    id,
  ]);
  return res.rows[0] ? mapEntitlementRow(res.rows[0]) : null;
}

export async function listAccountEntitlementsAsync(
  accountId: string,
  repo?: NobitaxRepository,
): Promise<EntitlementRecord[]> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return listAccountEntitlements(accountId);
  const res = await pg.query(
    "SELECT * FROM entitlements WHERE account_id = $1 ORDER BY created_at DESC",
    [accountId],
  );
  return res.rows.map(mapEntitlementRow);
}

export async function getCommerceClaimAsync(
  operationKey: string,
  repo?: NobitaxRepository,
): Promise<CommerceOperationClaimRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return getCommerceClaim(operationKey);
  const res = await pg.query(
    "SELECT * FROM commerce_operation_claims WHERE operation_key = $1 LIMIT 1",
    [operationKey],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    operationKey: r.operation_key,
    accountId: r.account_id ?? null,
    status: r.status,
    output: r.output_json ?? undefined,
    receipt: r.receipt_json ?? undefined,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
  };
}

const DEFAULT_COMMERCE_CLAIM_STALE_MS = 60_000;

/**
 * Atomically acquire a commerce operation claim.
 * - Inserts a new `claimed` row when absent.
 * - Reclaims a stale `claimed` row (older than `staleAfterMs`) so process exits never strand payment confirmations.
 * - Never overwrites a `settled` row or an active in-flight `claimed` row.
 */
export async function tryAcquireCommerceClaimAsync(
  operationKey: string,
  accountId: string | null,
  repo?: NobitaxRepository,
  staleAfterMs = DEFAULT_COMMERCE_CLAIM_STALE_MS,
): Promise<
  | { kind: "acquired" }
  | { kind: "settled"; record: CommerceOperationClaimRecord }
  | { kind: "busy"; record: CommerceOperationClaimRecord }
> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const existing = getCommerceClaim(operationKey);
    if (existing?.status === "settled") {
      return { kind: "settled", record: existing };
    }
    if (existing?.status === "claimed") {
      const updatedMs = existing.updatedAt ? Date.parse(existing.updatedAt) : Date.now();
      const isStale =
        Number.isFinite(updatedMs) && Date.now() - updatedMs >= staleAfterMs;
      if (!isStale) {
        return { kind: "busy", record: existing };
      }
    }
    setCommerceClaim({
      operationKey,
      accountId,
      status: "claimed",
      updatedAt: new Date().toISOString(),
    });
    return { kind: "acquired" };
  }

  const res = await pg.query(
    `INSERT INTO commerce_operation_claims
      (operation_key, account_id, status, updated_at)
     VALUES ($1, $2, 'claimed', NOW())
     ON CONFLICT (operation_key) DO UPDATE SET
       account_id = COALESCE(EXCLUDED.account_id, commerce_operation_claims.account_id),
       status = 'claimed',
       updated_at = NOW()
     WHERE commerce_operation_claims.status = 'claimed'
       AND commerce_operation_claims.updated_at < NOW() - ($3 * INTERVAL '1 millisecond')
     RETURNING operation_key`,
    [operationKey, accountId, staleAfterMs],
  );

  if ((res.rowCount ?? res.rows.length) > 0) {
    return { kind: "acquired" };
  }

  const current = await getCommerceClaimAsync(operationKey, repo);
  if (current?.status === "settled") {
    return { kind: "settled", record: current };
  }
  return {
    kind: "busy",
    record: current ?? {
      operationKey,
      accountId,
      status: "claimed",
    },
  };
}

export async function setCommerceClaimAsync(
  record: CommerceOperationClaimRecord,
  repo?: NobitaxRepository,
): Promise<void> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    setCommerceClaim(record);
    return;
  }
  await pg.query(
    `INSERT INTO commerce_operation_claims
      (operation_key, account_id, status, output_json, receipt_json, updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,NOW())
     ON CONFLICT (operation_key) DO UPDATE SET
       account_id = COALESCE(EXCLUDED.account_id, commerce_operation_claims.account_id),
       status = EXCLUDED.status,
       output_json = EXCLUDED.output_json,
       receipt_json = EXCLUDED.receipt_json,
       updated_at = NOW()`,
    [
      record.operationKey,
      record.accountId ?? null,
      record.status,
      record.output !== undefined ? JSON.stringify(record.output) : null,
      record.receipt !== undefined ? JSON.stringify(record.receipt) : null,
    ],
  );
}

export async function deleteCommerceClaimAsync(
  operationKey: string,
  repo?: NobitaxRepository,
): Promise<void> {
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    deleteCommerceClaim(operationKey);
    return;
  }
  await pg.query(
    "DELETE FROM commerce_operation_claims WHERE operation_key = $1",
    [operationKey],
  );
}

export async function recordWebhookReceiptHashAsync(
  hash: string,
  meta?: { purchaseId?: string; payosOrderCode?: string },
  repo?: NobitaxRepository,
): Promise<boolean> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return recordWebhookReceiptHash(hash);
  const res = await pg.query(
    `INSERT INTO payos_webhook_events (receipt_hash, purchase_id, payos_order_code)
     VALUES ($1, $2, $3)
     ON CONFLICT (receipt_hash) DO NOTHING
     RETURNING receipt_hash`,
    [hash, meta?.purchaseId ?? null, meta?.payosOrderCode ?? null],
  );
  return (res.rowCount ?? res.rows.length) > 0;
}
