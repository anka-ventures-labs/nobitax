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
  status: "claimed" | "settled" | "compensated";
  output?: unknown;
  receipt?: unknown;
}

interface CommerceStoreState {
  orderSeq: number;
  purchasesById: Map<string, PurchaseRecord>;
  purchaseByOrderCode: Map<string, string>;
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
      purchasesById: new Map(),
      purchaseByOrderCode: new Map(),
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
    purchasesById: new Map(),
    purchaseByOrderCode: new Map(),
    purchaseByIdempotencyKey: new Map(),
    entitlementsById: new Map(),
    entitlementByPurchaseId: new Map(),
    claimsByOperationKey: new Map(),
    webhookReceiptHashes: new Set(),
  };
}

export function nextPayosOrderCode(): string {
  const s = getCommerceStore();
  s.orderSeq += 1;
  return String(s.orderSeq);
}

export function savePurchase(purchase: PurchaseRecord): PurchaseRecord {
  const s = getCommerceStore();
  s.purchasesById.set(purchase.id, purchase);
  s.purchaseByOrderCode.set(purchase.payosOrderCode, purchase.id);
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

export function findPurchaseByIdempotencyKey(key: string): PurchaseRecord | null {
  const s = getCommerceStore();
  const id = s.purchaseByIdempotencyKey.get(key);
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
