import { randomUUID } from "node:crypto";
import {
  resolvePgExecutor,
  type NobitaxRepository,
  type TurnSurface,
} from "@/lib/db";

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
  surface: TurnSurface;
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

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapLedgerEntry(r: any): MessageLedgerEntry {
  return {
    seq: Number(r.seq),
    id: r.id,
    accountId: r.account_id,
    delta: Number(r.delta),
    balanceAfter: Number(r.balance_after),
    sourceKind: r.source_kind as LedgerSourceKind,
    sourceRef: r.source_ref,
    expiresAt: toNullableIso(r.expires_at),
    createdAt: toIso(r.created_at),
  };
}

function mapPaidReservation(r: any): PaidTurnReservation {
  return {
    id: r.id,
    accountId: r.account_id,
    surface: (r.surface as TurnSurface) ?? "web",
    requestKey: r.request_key,
    bucketKind: r.bucket_kind as "pass" | "pack_or_bonus",
    status: r.status as "reserved" | "committed" | "released",
    createdAt: toIso(r.created_at),
    settledAt: toNullableIso(r.settled_at),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ===== Synchronous in-memory ledger helpers (used when running without DATABASE_URL) =====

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
 * Scoped to `(accountId, surface, requestKey)` (P1.5).
 * Consumption order per PRODUCT_AND_TOOLS.md §2.1: pass (expiring) -> pack/bonus (non-expiring).
 */
export function reservePaidMessageTurn(input: {
  accountId: string;
  surface?: TurnSurface;
  requestKey: string;
}):
  | { ok: true; reservation: PaidTurnReservation; balanceAfter: AccountPaidBalance }
  | { ok: false; reason: "balance_exhausted" } {
  const store = getLedgerStore();
  const surface: TurnSurface = input.surface ?? "web";
  const compositeKey = `${input.accountId}:${surface}:${input.requestKey}`;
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
    surface,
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
  surface: TurnSurface = "web",
): PaidTurnReservation | null {
  const store = getLedgerStore();
  const compositeKey = `${accountId}:${surface}:${requestKey}`;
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
      sourceRef: `${surface}:${requestKey}`,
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

// ===== PG-backed async ledger operations (execute inside active withAccountLock PoolClient transaction) =====

export async function getAccountPaidBalanceAsync(
  accountId: string,
  nowMs: number = Date.now(),
  repo?: NobitaxRepository,
): Promise<AccountPaidBalance> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return getAccountPaidBalance(accountId, nowMs);

  const nowIso = new Date(nowMs).toISOString();
  const grantsRes = await pg.query(
    `SELECT source_kind, delta, expires_at
     FROM message_ledger
     WHERE account_id = $1 AND source_kind IN ('pass', 'pack', 'bonus') AND delta > 0`,
    [accountId],
  );

  let passGranted = 0;
  let packBonusGranted = 0;
  let latestPassExpiry: string | null = null;

  for (const row of grantsRes.rows) {
    const delta = Number(row.delta);
    const expiresAt = toNullableIso(row.expires_at);
    if (row.source_kind === "pass") {
      if (!expiresAt || Date.parse(expiresAt) > Date.parse(nowIso)) {
        passGranted += delta;
        if (
          expiresAt &&
          (!latestPassExpiry || Date.parse(expiresAt) > Date.parse(latestPassExpiry))
        ) {
          latestPassExpiry = expiresAt;
        }
      }
    } else {
      packBonusGranted += delta;
    }
  }

  const usedRes = await pg.query(
    `SELECT bucket_kind, COUNT(*)::int AS cnt
     FROM paid_message_reservations
     WHERE account_id = $1 AND status IN ('reserved', 'committed')
     GROUP BY bucket_kind`,
    [accountId],
  );

  let passUsed = 0;
  let packBonusUsed = 0;
  for (const row of usedRes.rows) {
    if (row.bucket_kind === "pass") passUsed = Number(row.cnt ?? 0);
    else packBonusUsed = Number(row.cnt ?? 0);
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

export async function grantMessagesOnceAsync(
  input: {
    accountId: string;
    amount: number;
    sourceKind: "pack" | "pass" | "bonus";
    sourceRef: string;
    expiresAt?: string | null;
  },
  repo?: NobitaxRepository,
): Promise<{ granted: boolean; entry: MessageLedgerEntry | null; balance: AccountPaidBalance }> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return grantMessagesOnce(input);

  if (input.amount <= 0) {
    return {
      granted: false,
      entry: null,
      balance: await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo),
    };
  }

  const prevBalance = (
    await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo)
  ).totalPaidRemaining;
  const entryId = `mled_${randomUUID()}`;
  const createdAt = new Date().toISOString();

  const res = await pg.query(
    `INSERT INTO message_ledger
      (id, account_id, delta, balance_after, source_kind, source_ref, expires_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (account_id, source_kind, source_ref)
     WHERE source_kind IN ('pack', 'pass', 'bonus')
     DO NOTHING
     RETURNING *`,
    [
      entryId,
      input.accountId,
      input.amount,
      prevBalance + input.amount,
      input.sourceKind,
      input.sourceRef,
      input.expiresAt ?? null,
      createdAt,
    ],
  );

  const inserted = res.rows[0] ? mapLedgerEntry(res.rows[0]) : null;
  const balance = await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo);
  return {
    granted: Boolean(inserted),
    entry: inserted,
    balance,
  };
}

export async function reservePaidMessageTurnAsync(
  input: {
    accountId: string;
    surface: TurnSurface;
    requestKey: string;
  },
  repo?: NobitaxRepository,
): Promise<
  | { ok: true; reservation: PaidTurnReservation; balanceAfter: AccountPaidBalance }
  | { ok: false; reason: "balance_exhausted" }
> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return reservePaidMessageTurn(input);

  const existingRes = await pg.query(
    `SELECT * FROM paid_message_reservations
     WHERE account_id = $1 AND surface = $2 AND request_key = $3
     LIMIT 1`,
    [input.accountId, input.surface, input.requestKey],
  );
  if (existingRes.rows[0] && existingRes.rows[0].status !== "released") {
    return {
      ok: true,
      reservation: mapPaidReservation(existingRes.rows[0]),
      balanceAfter: await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo),
    };
  }

  const bal = await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo);
  if (bal.totalPaidRemaining <= 0) {
    return { ok: false, reason: "balance_exhausted" };
  }

  const bucketKind: "pass" | "pack_or_bonus" =
    bal.passRemaining > 0 ? "pass" : "pack_or_bonus";

  let reservation: PaidTurnReservation;
  if (existingRes.rows[0] && existingRes.rows[0].status === "released") {
    const updated = await pg.query(
      `UPDATE paid_message_reservations
       SET status = 'reserved', bucket_kind = $4, settled_at = NULL
       WHERE account_id = $1 AND surface = $2 AND request_key = $3
       RETURNING *`,
      [input.accountId, input.surface, input.requestKey, bucketKind],
    );
    reservation = mapPaidReservation(updated.rows[0]);
  } else {
    const id = `pres_${randomUUID()}`;
    const inserted = await pg.query(
      `INSERT INTO paid_message_reservations
        (id, account_id, surface, request_key, bucket_kind, status)
       VALUES ($1,$2,$3,$4,$5,'reserved')
       RETURNING *`,
      [id, input.accountId, input.surface, input.requestKey, bucketKind],
    );
    reservation = mapPaidReservation(inserted.rows[0]);
  }

  return {
    ok: true,
    reservation,
    balanceAfter: await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo),
  };
}

export async function settlePaidMessageReservationAsync(
  accountId: string,
  surface: TurnSurface,
  requestKey: string,
  status: "committed" | "released",
  repo?: NobitaxRepository,
): Promise<PaidTurnReservation | null> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return settlePaidMessageReservation(accountId, requestKey, status, surface);

  const res = await pg.query(
    `UPDATE paid_message_reservations
     SET status = $4, settled_at = NOW()
     WHERE account_id = $1 AND surface = $2 AND request_key = $3 AND status = 'reserved'
     RETURNING *`,
    [accountId, surface, requestKey, status],
  );

  if (res.rows[0]) {
    const settled = mapPaidReservation(res.rows[0]);
    if (status === "committed") {
      const bal = (
        await getAccountPaidBalanceAsync(accountId, Date.now(), repo)
      ).totalPaidRemaining;
      await pg.query(
        `INSERT INTO message_ledger
          (id, account_id, delta, balance_after, source_kind, source_ref, expires_at, created_at)
         VALUES ($1,$2,-1,$3,'turn_debit',$4,NULL,NOW())`,
        [`mled_${randomUUID()}`, accountId, bal, `${surface}:${requestKey}`],
      );
    }
    return settled;
  }

  const existing = await pg.query(
    `SELECT * FROM paid_message_reservations
     WHERE account_id = $1 AND surface = $2 AND request_key = $3
     LIMIT 1`,
    [accountId, surface, requestKey],
  );
  return existing.rows[0] ? mapPaidReservation(existing.rows[0]) : null;
}

export async function listAccountMessageLedgerAsync(
  accountId: string,
  repo?: NobitaxRepository,
): Promise<MessageLedgerEntry[]> {
  const pg = resolvePgExecutor(repo);
  if (!pg) return listAccountMessageLedger(accountId);
  const res = await pg.query(
    "SELECT * FROM message_ledger WHERE account_id = $1 ORDER BY seq ASC",
    [accountId],
  );
  return res.rows.map(mapLedgerEntry);
}
