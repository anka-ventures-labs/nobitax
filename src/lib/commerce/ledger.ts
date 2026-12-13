import { randomUUID } from "node:crypto";

export type LedgerSourceKind =
  | "starter"
  | "pack"
  | "pass"
  | "bonus"
  | "turn_debit"
  | "turn_refund";

export interface MessageLedgerEntry {
  seq: number;
  id: string;
  accountId: string;
  delta: number;
  balanceAfter: number;
  sourceKind: LedgerSourceKind;
  sourceRef: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface PaidTurnReservation {
  id: string;
  accountId: string;
  requestKey: string;
  bucketKind: "pass" | "pack_or_bonus";
  status: "reserved" | "committed" | "released";
  createdAt: string;
  settledAt: string | null;
}

interface MessageLedgerStore {
  seq: number;
  entriesByAccount: Map<string, MessageLedgerEntry[]>;
  grantedSourceRefs: Set<string>;
  reservationsByRequestKey: Map<string, PaidTurnReservation>;
}

declare global {
  var __nobitaxMessageLedger: MessageLedgerStore | undefined;
}

function getLedgerStore(): MessageLedgerStore {
  if (!globalThis.__nobitaxMessageLedger) {
    globalThis.__nobitaxMessageLedger = {
      seq: 0,
      entriesByAccount: new Map(),
      grantedSourceRefs: new Set(),
      reservationsByRequestKey: new Map(),
    };
  }
  return globalThis.__nobitaxMessageLedger;
}

export function resetMessageLedger(): void {
  globalThis.__nobitaxMessageLedger = {
    seq: 0,
    entriesByAccount: new Map(),
    grantedSourceRefs: new Set(),
    reservationsByRequestKey: new Map(),
  };
}

export interface AccountPaidBalance {
  passRemaining: number;
  packAndBonusRemaining: number;
  totalPaidRemaining: number;
  passExpiresAt: string | null;
}

export function getAccountPaidBalance(
  accountId: string,
  nowMs: number = Date.now(),
): AccountPaidBalance {
  const store = getLedgerStore();
  const entries = store.entriesByAccount.get(accountId) ?? [];

  let passGranted = 0;
  let packBonusGranted = 0;
  let latestPassExpiry: string | null = null;

  for (const e of entries) {
    if (e.sourceKind === "pass" && e.delta > 0) {
      if (!e.expiresAt || Date.parse(e.expiresAt) > nowMs) {
        passGranted += e.delta;
        if (
          e.expiresAt &&
          (!latestPassExpiry || Date.parse(e.expiresAt) > Date.parse(latestPassExpiry))
        ) {
          latestPassExpiry = e.expiresAt;
        }
      }
    } else if ((e.sourceKind === "pack" || e.sourceKind === "bonus") && e.delta > 0) {
      packBonusGranted += e.delta;
    }
  }

  let passUsed = 0;
  let packBonusUsed = 0;
  for (const r of store.reservationsByRequestKey.values()) {
    if (r.accountId !== accountId) continue;
    if (r.status === "released") continue;
    if (r.bucketKind === "pass") passUsed += 1;
    else packBonusUsed += 1;
  }

  const passRemaining = Math.max(0, passGranted - passUsed);
  const packAndBonusRemaining = Math.max(0, packBonusGranted - packBonusUsed);

  return {
    passRemaining,
    packAndBonusRemaining,
    totalPaidRemaining: passRemaining + packAndBonusRemaining,
    passExpiresAt: passRemaining > 0 ? latestPassExpiry : null,
  };
}

/**
 * Idempotently grant paid/bonus messages keyed by `(accountId, sourceKind, sourceRef)`.
 * Guarantees bonus messages are granted strictly ONCE per purchase (F1.5-10, F1.5-12).
 */
export function grantMessagesOnce(input: {
  accountId: string;
  amount: number;
  sourceKind: "pack" | "pass" | "bonus";
  sourceRef: string;
  expiresAt?: string | null;
}): { granted: boolean; entry: MessageLedgerEntry | null; balance: AccountPaidBalance } {
  const store = getLedgerStore();
  const idempKey = `${input.accountId}:${input.sourceKind}:${input.sourceRef}`;
  if (store.grantedSourceRefs.has(idempKey) || input.amount <= 0) {
    return {
      granted: false,
      entry: null,
      balance: getAccountPaidBalance(input.accountId),
    };
  }

  store.grantedSourceRefs.add(idempKey);
  const prevBalance = getAccountPaidBalance(input.accountId).totalPaidRemaining;
  const entry: MessageLedgerEntry = {
    seq: ++store.seq,
    id: `mled_${randomUUID()}`,
    accountId: input.accountId,
    delta: input.amount,
    balanceAfter: prevBalance + input.amount,
    sourceKind: input.sourceKind,
    sourceRef: input.sourceRef,
    expiresAt: input.expiresAt ?? null,
    createdAt: new Date().toISOString(),
  };
  const list = store.entriesByAccount.get(input.accountId) ?? [];
  list.push(entry);
  store.entriesByAccount.set(input.accountId, list);

  return {
    granted: true,
    entry,
    balance: getAccountPaidBalance(input.accountId),
  };
}

/**
 * Reserve 1 paid message after starter allowance is exhausted.
 * Consumption order per PRODUCT_AND_TOOLS.md §2.1: pass (expiring) -> pack/bonus (non-expiring).
 */
export function reservePaidMessageTurn(input: {
  accountId: string;
  requestKey: string;
}):
  | { ok: true; reservation: PaidTurnReservation; balanceAfter: AccountPaidBalance }
  | { ok: false; reason: "balance_exhausted" } {
  const store = getLedgerStore();
  const compositeKey = `${input.accountId}:${input.requestKey}`;
  const existing = store.reservationsByRequestKey.get(compositeKey);
  if (existing && existing.status !== "released") {
    return {
      ok: true,
      reservation: existing,
      balanceAfter: getAccountPaidBalance(input.accountId),
    };
  }

  const bal = getAccountPaidBalance(input.accountId);
  if (bal.totalPaidRemaining <= 0) {
    return { ok: false, reason: "balance_exhausted" };
  }

  const bucketKind: "pass" | "pack_or_bonus" =
    bal.passRemaining > 0 ? "pass" : "pack_or_bonus";

  const reservation: PaidTurnReservation = {
    id: `pres_${randomUUID()}`,
    accountId: input.accountId,
    requestKey: input.requestKey,
    bucketKind,
    status: "reserved",
    createdAt: new Date().toISOString(),
    settledAt: null,
  };
  store.reservationsByRequestKey.set(compositeKey, reservation);

  return {
    ok: true,
    reservation,
    balanceAfter: getAccountPaidBalance(input.accountId),
  };
}

export function settlePaidMessageReservation(
  accountId: string,
  requestKey: string,
  status: "committed" | "released",
): PaidTurnReservation | null {
  const store = getLedgerStore();
  const compositeKey = `${accountId}:${requestKey}`;
  const existing = store.reservationsByRequestKey.get(compositeKey);
  if (!existing) return null;
  if (existing.status !== "reserved") return existing;

  const updated: PaidTurnReservation = {
    ...existing,
    status,
    settledAt: new Date().toISOString(),
  };
  store.reservationsByRequestKey.set(compositeKey, updated);

  if (status === "committed") {
    const list = store.entriesByAccount.get(existing.accountId) ?? [];
    const bal = getAccountPaidBalance(existing.accountId).totalPaidRemaining;
    list.push({
      seq: ++store.seq,
      id: `mled_${randomUUID()}`,
      accountId: existing.accountId,
      delta: -1,
      balanceAfter: bal,
      sourceKind: "turn_debit",
      sourceRef: requestKey,
      expiresAt: null,
      createdAt: new Date().toISOString(),
    });
    store.entriesByAccount.set(existing.accountId, list);
  }

  return updated;
}

export function listAccountMessageLedger(accountId: string): MessageLedgerEntry[] {
  return [...(getLedgerStore().entriesByAccount.get(accountId) ?? [])];
}
