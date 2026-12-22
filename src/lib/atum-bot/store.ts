/**
 * Dual PostgreSQL (`resolvePgExecutor`) + in-memory store for the Atum Bot API DM channel:
 * - `atum_bot_queue` (idempotent `(bot_id, update_id)` primary key, frozen reply snapshot)
 * - `atum_bot_welcome_throttle` (max 2 welcomes per 24h, min 30s spacing)
 * - `atum_bot_login_nonces` (single-use atomic redemption)
 * - `pruneAtumBotData()` (deletes `done`/`skipped` queue rows & welcome throttle rows older than 30 days)
 */

import { randomBytes, randomUUID } from "node:crypto";
import type { AtumPanelContext } from "@anka-ventures/expert-atum/bot-api";
import {
  getRepository,
  resolvePgExecutor,
  type NobitaxRepository,
} from "@/lib/db";
import {
  parseStoredPanelContext,
  parseStoredReplyMarkup,
  type AtumBotReplyMarkup,
} from "./protocol";

export const ATUM_BOT_WELCOME_MAX_PER_24H = 2;
export const ATUM_BOT_WELCOME_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ATUM_BOT_WELCOME_MIN_SPACING_MS = 30 * 1000;
export const ATUM_BOT_RETENTION_DAYS = 30;
export const ATUM_BOT_STALE_PROCESSING_LEASE_MS = 60 * 1000;
export const ATUM_BOT_MAX_ATTEMPTS = 5;

export type AtumBotQueueStatus =
  | "pending"
  | "processing"
  | "done"
  | "skipped"
  | "failed";

export type AtumBotFrozenReply =
  | {
      kind: "welcome";
      text: string;
      buttonLabel: string;
      buttonUrl: string;
      nonceId: string;
    }
  | {
      kind: "reply";
      chunks: string[];
      accountId?: string;
      bindingRevision?: number;
      turnId?: string;
      messageId?: string;
      buttonLabel?: string;
      buttonUrl?: string;
      /** App-action buttons for the last chunk, frozen with their confirmation code. */
      replyMarkup?: AtumBotReplyMarkup;
    };

export interface AtumBotQueueRow {
  botId: string;
  updateId: number;
  pairwiseUserId: number;
  chatId: number;
  messageId: number;
  messageText: string;
  photoFileId: string | null;
  firstName: string | null;
  status: AtumBotQueueStatus;
  attempts: number;
  nextAttemptAt: string;
  frozenReplyJson: AtumBotFrozenReply | null;
  /** Untrusted panel hint of this message. Cleared once the message is handled. */
  panelContext: AtumPanelContext | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface AtumBotWelcomeRow {
  id: string;
  botId: string;
  pairwiseUserId: number;
  sentAt: string;
}

export interface AtumBotLoginNonceRow {
  nonceId: string;
  botId: string;
  pairwiseUserId: number;
  chatId: number;
  expiresAt: string;
  redeemedAt: string | null;
  accountId: string | null;
  createdAt: string;
}

interface InMemoryAtumBotState {
  queue: Map<string, AtumBotQueueRow>;
  welcomes: Map<string, AtumBotWelcomeRow>;
  nonces: Map<string, AtumBotLoginNonceRow>;
}

declare global {
  var __nobitaxAtumBotStores: WeakMap<object, InMemoryAtumBotState> | undefined;
}
const memoryStoreByRepo = globalThis.__nobitaxAtumBotStores ??= new WeakMap<object, InMemoryAtumBotState>();

function getMemoryState(repo: NobitaxRepository): InMemoryAtumBotState {
  let state = memoryStoreByRepo.get(repo);
  if (!state) {
    state = {
      queue: new Map(),
      welcomes: new Map(),
      nonces: new Map(),
    };
    memoryStoreByRepo.set(repo, state);
  }
  return state;
}

export function resetAtumBotMemoryStore(
  repo: NobitaxRepository = getRepository(),
): void {
  memoryStoreByRepo.delete(repo);
}

function queueKey(botId: string, updateId: number): string {
  return `${botId}:${updateId}`;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function parseFrozenReply(value: unknown): AtumBotFrozenReply | null {
  if (value === null || value === undefined) return null;
  const obj =
    typeof value === "string"
      ? (JSON.parse(value) as Record<string, unknown>)
      : (value as Record<string, unknown>);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return null;
  }
  if (
    obj.kind === "welcome" &&
    typeof obj.text === "string" &&
    typeof obj.buttonLabel === "string" &&
    typeof obj.buttonUrl === "string" &&
    typeof obj.nonceId === "string"
  ) {
    return {
      kind: "welcome",
      text: obj.text,
      buttonLabel: obj.buttonLabel,
      buttonUrl: obj.buttonUrl,
      nonceId: obj.nonceId,
    };
  }
  if (
    obj.kind === "reply" &&
    Array.isArray(obj.chunks) &&
    obj.chunks.every((c) => typeof c === "string" && c.length > 0)
  ) {
    const replyMarkup = parseStoredReplyMarkup(obj.replyMarkup);
    return {
      kind: "reply",
      chunks: [...obj.chunks],
      accountId: typeof obj.accountId === "string" ? obj.accountId : undefined,
      bindingRevision: typeof obj.bindingRevision === "number" ? obj.bindingRevision : undefined,
      ...(typeof obj.turnId === "string" ? { turnId: obj.turnId } : {}),
      ...(typeof obj.messageId === "string" ? { messageId: obj.messageId } : {}),
      ...(typeof obj.buttonLabel === "string"
        ? { buttonLabel: obj.buttonLabel }
        : {}),
      ...(typeof obj.buttonUrl === "string" ? { buttonUrl: obj.buttonUrl } : {}),
      ...(replyMarkup ? { replyMarkup } : {}),
    };
  }
  return null;
}

function mapQueueRow(r: Record<string, unknown>): AtumBotQueueRow {
  return {
    botId: String(r.bot_id),
    updateId: Number(r.update_id),
    pairwiseUserId: Number(r.pairwise_user_id),
    chatId: Number(r.chat_id),
    messageId: Number(r.message_id),
    messageText: String(r.message_text ?? ""),
    photoFileId:
      r.photo_file_id === null || r.photo_file_id === undefined
        ? null
        : String(r.photo_file_id),
    firstName:
      r.first_name === null || r.first_name === undefined
        ? null
        : String(r.first_name),
    status: String(r.status) as AtumBotQueueStatus,
    attempts: Number(r.attempts ?? 0),
    nextAttemptAt: toIso(r.next_attempt_at),
    frozenReplyJson: parseFrozenReply(r.frozen_reply_json),
    panelContext: parseStoredPanelContext(r.panel_context),
    lastError:
      r.last_error === null || r.last_error === undefined
        ? null
        : String(r.last_error),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    completedAt: toNullableIso(r.completed_at),
  };
}

function mapNonceRow(r: Record<string, unknown>): AtumBotLoginNonceRow {
  return {
    nonceId: String(r.nonce_id),
    botId: String(r.bot_id),
    pairwiseUserId: Number(r.pairwise_user_id),
    chatId: Number(r.chat_id),
    expiresAt: toIso(r.expires_at),
    redeemedAt: toNullableIso(r.redeemed_at),
    accountId:
      r.account_id === null || r.account_id === undefined
        ? null
        : String(r.account_id),
    createdAt: toIso(r.created_at),
  };
}

export async function enqueueAtumBotUpdate(
  input: {
    botId: string;
    updateId: number;
    pairwiseUserId: number;
    chatId: number;
    messageId: number;
    messageText: string;
    photoFileId?: string | null;
    firstName?: string | null;
    panelContext?: AtumPanelContext | null;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<{ inserted: boolean; duplicate: boolean; row?: AtumBotQueueRow }> {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    try {
      const res = await pg.query(
        `INSERT INTO atum_bot_queue (
           bot_id, update_id, pairwise_user_id, chat_id, message_id,
           message_text, photo_file_id, first_name, status,
           attempts, next_attempt_at, created_at, updated_at, panel_context
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', 0, $9::timestamptz, $9::timestamptz, $9::timestamptz, $10::jsonb)
         ON CONFLICT (bot_id, update_id) DO NOTHING
         RETURNING *`,
        [
          input.botId,
          input.updateId,
          input.pairwiseUserId,
          input.chatId,
          input.messageId,
          input.messageText,
          input.photoFileId ?? null,
          input.firstName ?? null,
          nowIso,
          input.panelContext ? JSON.stringify(input.panelContext) : null,
        ],
      );
      if (res.rows.length === 0) {
        return { inserted: false, duplicate: true };
      }
      return {
        inserted: true,
        duplicate: false,
        row: mapQueueRow(res.rows[0] as Record<string, unknown>),
      };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "23505") {
        return { inserted: false, duplicate: true };
      }
      throw error;
    }
  }

  const state = getMemoryState(repo);
  const key = queueKey(input.botId, input.updateId);
  if (state.queue.has(key)) {
    return { inserted: false, duplicate: true };
  }
  const row: AtumBotQueueRow = {
    botId: input.botId,
    updateId: input.updateId,
    pairwiseUserId: input.pairwiseUserId,
    chatId: input.chatId,
    messageId: input.messageId,
    messageText: input.messageText,
    photoFileId: input.photoFileId ?? null,
    firstName: input.firstName ?? null,
    status: "pending",
    attempts: 0,
    nextAttemptAt: nowIso,
    frozenReplyJson: null,
    panelContext: input.panelContext ? structuredClone(input.panelContext) : null,
    lastError: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
  };
  state.queue.set(key, row);
  return { inserted: true, duplicate: false, row: { ...row } };
}

export async function claimRunnableAtumBotUpdates(
  input: {
    botId: string;
    updateId?: number;
    limit?: number;
    nowMs?: number;
    staleLeaseMs?: number;
    maxAttempts?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumBotQueueRow[]> {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleBeforeIso = new Date(
    nowMs - (input.staleLeaseMs ?? ATUM_BOT_STALE_PROCESSING_LEASE_MS),
  ).toISOString();
  const limit = input.limit ?? 10;
  const maxAttempts = input.maxAttempts ?? ATUM_BOT_MAX_ATTEMPTS;
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const params: unknown[] = [
      input.botId,
      maxAttempts,
      nowIso,
      staleBeforeIso,
      limit,
    ];
    const targetClause =
      input.updateId !== undefined ? `AND update_id = $6` : "";
    if (input.updateId !== undefined) {
      params.push(input.updateId);
    }

    const res = await pg.query(
      `WITH candidates AS (
         SELECT bot_id, update_id
         FROM atum_bot_queue
         WHERE bot_id = $1
           AND attempts < $2
           AND (
             (status IN ('pending', 'failed') AND next_attempt_at <= $3::timestamptz)
             OR (status = 'processing' AND updated_at <= $4::timestamptz)
           )
           ${targetClause}
         ORDER BY next_attempt_at ASC, created_at ASC
         LIMIT $5
         FOR UPDATE SKIP LOCKED
       )
       UPDATE atum_bot_queue q
       SET status = 'processing',
           updated_at = $3::timestamptz
       FROM candidates c
       WHERE q.bot_id = c.bot_id AND q.update_id = c.update_id
       RETURNING q.*`,
      params,
    );
    return res.rows.map((r) => mapQueueRow(r as Record<string, unknown>));
  }

  const state = getMemoryState(repo);
  const staleCutoffMs =
    nowMs - (input.staleLeaseMs ?? ATUM_BOT_STALE_PROCESSING_LEASE_MS);
  const matched = [...state.queue.values()]
    .filter((row) => {
      if (row.botId !== input.botId) return false;
      if (input.updateId !== undefined && row.updateId !== input.updateId) {
        return false;
      }
      if (row.attempts >= maxAttempts) return false;
      if (row.status === "pending" || row.status === "failed") {
        return Date.parse(row.nextAttemptAt) <= nowMs;
      }
      if (row.status === "processing") {
        return Date.parse(row.updatedAt) <= staleCutoffMs;
      }
      return false;
    })
    .sort((a, b) => {
      const byNext = a.nextAttemptAt.localeCompare(b.nextAttemptAt);
      return byNext !== 0 ? byNext : a.createdAt.localeCompare(b.createdAt);
    })
    .slice(0, limit);

  const claimed: AtumBotQueueRow[] = [];
  for (const row of matched) {
    row.status = "processing";
    row.updatedAt = nowIso;
    claimed.push({
      ...row,
      frozenReplyJson: row.frozenReplyJson ? { ...row.frozenReplyJson } : null,
    });
  }
  return claimed;
}

export async function freezeAtumBotQueueReply(
  input: {
    botId: string;
    updateId: number;
    frozenReply: AtumBotFrozenReply;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumBotFrozenReply> {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const res = await pg.query(
      `UPDATE atum_bot_queue
       SET frozen_reply_json = COALESCE(frozen_reply_json, $3::jsonb),
           updated_at = $4::timestamptz
       WHERE bot_id = $1 AND update_id = $2
       RETURNING frozen_reply_json`,
      [
        input.botId,
        input.updateId,
        JSON.stringify(input.frozenReply),
        nowIso,
      ],
    );
    const saved = parseFrozenReply(res.rows[0]?.frozen_reply_json);
    return saved ?? input.frozenReply;
  }

  const state = getMemoryState(repo);
  const row = state.queue.get(queueKey(input.botId, input.updateId));
  if (!row) {
    throw new Error("atum_bot_queue_row_not_found");
  }
  if (!row.frozenReplyJson) {
    row.frozenReplyJson = structuredClone(input.frozenReply);
  }
  row.updatedAt = nowIso;
  return structuredClone(row.frozenReplyJson);
}

export async function completeAtumBotQueueItem(
  input: {
    botId: string;
    updateId: number;
    status: "done" | "skipped";
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<void> {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    await pg.query(
      `UPDATE atum_bot_queue
       SET status = $3,
           last_error = NULL,
           panel_context = NULL,
           updated_at = $4::timestamptz,
           completed_at = $4::timestamptz
       WHERE bot_id = $1 AND update_id = $2`,
      [input.botId, input.updateId, input.status, nowIso],
    );
    return;
  }

  const state = getMemoryState(repo);
  const row = state.queue.get(queueKey(input.botId, input.updateId));
  if (!row) return;
  row.status = input.status;
  row.panelContext = null;
  row.lastError = null;
  row.updatedAt = nowIso;
  row.completedAt = nowIso;
}

export async function failAtumBotQueueItem(
  input: {
    botId: string;
    updateId: number;
    attempts: number;
    nextAttemptAt: string;
    lastError: string;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<void> {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    await pg.query(
      `UPDATE atum_bot_queue
       SET status = 'failed',
           attempts = $3,
           panel_context = CASE WHEN $3::int >= $7::int THEN NULL ELSE panel_context END,
           next_attempt_at = $4::timestamptz,
           last_error = $5,
           updated_at = $6::timestamptz
       WHERE bot_id = $1 AND update_id = $2`,
      [
        input.botId,
        input.updateId,
        input.attempts,
        input.nextAttemptAt,
        input.lastError,
        nowIso,
        ATUM_BOT_MAX_ATTEMPTS,
      ],
    );
    return;
  }

  const state = getMemoryState(repo);
  const row = state.queue.get(queueKey(input.botId, input.updateId));
  if (!row) return;
  row.status = "failed";
  row.attempts = input.attempts;
  if (row.attempts >= ATUM_BOT_MAX_ATTEMPTS) row.panelContext = null;
  row.nextAttemptAt = input.nextAttemptAt;
  row.lastError = input.lastError;
  row.updatedAt = nowIso;
}

export async function getAtumBotQueueRow(
  botId: string,
  updateId: number,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumBotQueueRow | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT * FROM atum_bot_queue WHERE bot_id = $1 AND update_id = $2`,
      [botId, updateId],
    );
    return res.rows[0]
      ? mapQueueRow(res.rows[0] as Record<string, unknown>)
      : null;
  }
  const state = getMemoryState(repo);
  const row = state.queue.get(queueKey(botId, updateId));
  return row
    ? {
        ...row,
        frozenReplyJson: row.frozenReplyJson
          ? structuredClone(row.frozenReplyJson)
          : null,
      }
    : null;
}

export async function listAtumBotQueueRows(
  botId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumBotQueueRow[]> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT * FROM atum_bot_queue WHERE bot_id = $1 ORDER BY created_at ASC`,
      [botId],
    );
    return res.rows.map((r) => mapQueueRow(r as Record<string, unknown>));
  }
  const state = getMemoryState(repo);
  return [...state.queue.values()]
    .filter((r) => r.botId === botId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((r) => ({
      ...r,
      frozenReplyJson: r.frozenReplyJson
        ? structuredClone(r.frozenReplyJson)
        : null,
    }));
}

/**
 * Atomically enforces welcome throttling for an unlinked pairwise user:
 * - At most 2 welcomes in any rolling 24-hour window
 * - At least 30 seconds spacing between consecutive welcomes
 */
export async function reserveAtumBotWelcome(
  input: {
    botId: string;
    pairwiseUserId: number;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { allowed: true; id: string }
  | { allowed: false; reason: "min_spacing_30s" | "rate_limited_24h" }
> {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const windowCutoffIso = new Date(
    nowMs - ATUM_BOT_WELCOME_WINDOW_MS,
  ).toISOString();
  const spacingCutoffIso = new Date(
    nowMs - ATUM_BOT_WELCOME_MIN_SPACING_MS,
  ).toISOString();
  const id = `wlc_${randomUUID()}`;
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const insertRes = await pg.query(
      `INSERT INTO atum_bot_welcome_throttle (id, bot_id, pairwise_user_id, sent_at)
       SELECT $1, $2, $3, $4::timestamptz
       WHERE (
         SELECT COUNT(*)
         FROM atum_bot_welcome_throttle
         WHERE bot_id = $2
           AND pairwise_user_id = $3
           AND sent_at > $5::timestamptz
       ) < $7
       AND NOT EXISTS (
         SELECT 1
         FROM atum_bot_welcome_throttle
         WHERE bot_id = $2
           AND pairwise_user_id = $3
           AND sent_at > $6::timestamptz
       )
       RETURNING id`,
      [
        id,
        input.botId,
        input.pairwiseUserId,
        nowIso,
        windowCutoffIso,
        spacingCutoffIso,
        ATUM_BOT_WELCOME_MAX_PER_24H,
      ],
    );
    if (insertRes.rows.length > 0) {
      return { allowed: true, id: String(insertRes.rows[0].id) };
    }
    const checkSpacing = await pg.query(
      `SELECT 1 FROM atum_bot_welcome_throttle
       WHERE bot_id = $1 AND pairwise_user_id = $2 AND sent_at > $3::timestamptz
       LIMIT 1`,
      [input.botId, input.pairwiseUserId, spacingCutoffIso],
    );
    return {
      allowed: false,
      reason:
        checkSpacing.rows.length > 0 ? "min_spacing_30s" : "rate_limited_24h",
    };
  }

  const state = getMemoryState(repo);
  const recent = [...state.welcomes.values()].filter(
    (w) =>
      w.botId === input.botId &&
      w.pairwiseUserId === input.pairwiseUserId &&
      Date.parse(w.sentAt) > nowMs - ATUM_BOT_WELCOME_WINDOW_MS,
  );
  if (
    recent.some(
      (w) => Date.parse(w.sentAt) > nowMs - ATUM_BOT_WELCOME_MIN_SPACING_MS,
    )
  ) {
    return { allowed: false, reason: "min_spacing_30s" };
  }
  if (recent.length >= ATUM_BOT_WELCOME_MAX_PER_24H) {
    return { allowed: false, reason: "rate_limited_24h" };
  }
  state.welcomes.set(id, {
    id,
    botId: input.botId,
    pairwiseUserId: input.pairwiseUserId,
    sentAt: nowIso,
  });
  return { allowed: true, id };
}

export async function listAtumBotWelcomes(
  botId: string,
  pairwiseUserId?: number,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumBotWelcomeRow[]> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res =
      pairwiseUserId !== undefined
        ? await pg.query(
            `SELECT * FROM atum_bot_welcome_throttle WHERE bot_id = $1 AND pairwise_user_id = $2 ORDER BY sent_at ASC`,
            [botId, pairwiseUserId],
          )
        : await pg.query(
            `SELECT * FROM atum_bot_welcome_throttle WHERE bot_id = $1 ORDER BY sent_at ASC`,
            [botId],
          );
    return res.rows.map((r) => ({
      id: String(r.id),
      botId: String(r.bot_id),
      pairwiseUserId: Number(r.pairwise_user_id),
      sentAt: toIso(r.sent_at),
    }));
  }
  const state = getMemoryState(repo);
  return [...state.welcomes.values()]
    .filter(
      (w) =>
        w.botId === botId &&
        (pairwiseUserId === undefined || w.pairwiseUserId === pairwiseUserId),
    )
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    .map((w) => ({ ...w }));
}

export async function createAtumBotLoginNonce(
  input: {
    nonceId?: string;
    botId: string;
    pairwiseUserId: number;
    chatId: number;
    expiresAt: string;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumBotLoginNonceRow> {
  const nonceId =
    input.nonceId ?? `abl_${randomBytes(18).toString("base64url")}`;
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const res = await pg.query(
      `INSERT INTO atum_bot_login_nonces (
         nonce_id, bot_id, pairwise_user_id, chat_id, expires_at, created_at
       )
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz)
       RETURNING *`,
      [
        nonceId,
        input.botId,
        input.pairwiseUserId,
        input.chatId,
        input.expiresAt,
        nowIso,
      ],
    );
    return mapNonceRow(res.rows[0] as Record<string, unknown>);
  }

  const state = getMemoryState(repo);
  const row: AtumBotLoginNonceRow = {
    nonceId,
    botId: input.botId,
    pairwiseUserId: input.pairwiseUserId,
    chatId: input.chatId,
    expiresAt: input.expiresAt,
    redeemedAt: null,
    accountId: null,
    createdAt: nowIso,
  };
  state.nonces.set(nonceId, row);
  return { ...row };
}

/**
 * Single-use atomic redemption of a durable login-link nonce.
 */
export async function redeemAtumBotLoginNonce(
  input: {
    nonceId: string;
    botId: string;
    pairwiseUserId: number;
    chatId: number;
    accountId: string;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { redeemed: true; row: AtumBotLoginNonceRow }
  | {
      redeemed: false;
      reason: "not_found" | "already_redeemed" | "expired" | "mismatch";
    }
> {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const res = await pg.query(
      `UPDATE atum_bot_login_nonces
       SET redeemed_at = $6::timestamptz,
           account_id = $5
       WHERE nonce_id = $1
         AND bot_id = $2
         AND pairwise_user_id = $3
         AND chat_id = $4
         AND redeemed_at IS NULL
         AND expires_at > $6::timestamptz
       RETURNING *`,
      [
        input.nonceId,
        input.botId,
        input.pairwiseUserId,
        input.chatId,
        input.accountId,
        nowIso,
      ],
    );
    if (res.rows.length > 0) {
      return {
        redeemed: true,
        row: mapNonceRow(res.rows[0] as Record<string, unknown>),
      };
    }

    const existingRes = await pg.query(
      `SELECT * FROM atum_bot_login_nonces WHERE nonce_id = $1`,
      [input.nonceId],
    );
    if (existingRes.rows.length === 0) {
      return { redeemed: false, reason: "not_found" };
    }
    const existing = mapNonceRow(existingRes.rows[0] as Record<string, unknown>);
    if (
      existing.botId !== input.botId ||
      existing.pairwiseUserId !== input.pairwiseUserId ||
      existing.chatId !== input.chatId
    ) {
      return { redeemed: false, reason: "mismatch" };
    }
    if (existing.redeemedAt !== null) {
      return { redeemed: false, reason: "already_redeemed" };
    }
    return { redeemed: false, reason: "expired" };
  }

  const state = getMemoryState(repo);
  const existing = state.nonces.get(input.nonceId);
  if (!existing) {
    return { redeemed: false, reason: "not_found" };
  }
  if (
    existing.botId !== input.botId ||
    existing.pairwiseUserId !== input.pairwiseUserId ||
    existing.chatId !== input.chatId
  ) {
    return { redeemed: false, reason: "mismatch" };
  }
  if (existing.redeemedAt !== null) {
    return { redeemed: false, reason: "already_redeemed" };
  }
  if (Date.parse(existing.expiresAt) <= nowMs) {
    return { redeemed: false, reason: "expired" };
  }
  existing.redeemedAt = nowIso;
  existing.accountId = input.accountId;
  return { redeemed: true, row: { ...existing } };
}

/**
 * Deletes `done`/`skipped` queue rows and welcome throttle rows older than 30 days
 * (plus expired login nonces older than 30 days). Failed/pending/processing rows
 * are preserved for diagnosis and recovery.
 */
export async function pruneAtumBotData(
  options?: {
    nowMs?: number;
    retentionDays?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<{
  queueDeleted: number;
  welcomeDeleted: number;
  noncesDeleted: number;
  totalPruned: number;
}> {
  const nowMs = options?.nowMs ?? Date.now();
  const retentionDays = options?.retentionDays ?? ATUM_BOT_RETENTION_DAYS;
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  const cutoffIso = new Date(cutoffMs).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const [qRes, wRes, nRes] = await Promise.all([
      pg.query(
        `DELETE FROM atum_bot_queue
         WHERE status IN ('done', 'skipped')
           AND COALESCE(completed_at, updated_at) < $1::timestamptz`,
        [cutoffIso],
      ),
      pg.query(
        `DELETE FROM atum_bot_welcome_throttle
         WHERE sent_at < $1::timestamptz`,
        [cutoffIso],
      ),
      pg.query(
        `DELETE FROM atum_bot_login_nonces
         WHERE expires_at < $1::timestamptz`,
        [cutoffIso],
      ),
    ]);
    const queueDeleted = qRes.rowCount ?? 0;
    const welcomeDeleted = wRes.rowCount ?? 0;
    const noncesDeleted = nRes.rowCount ?? 0;
    return {
      queueDeleted,
      welcomeDeleted,
      noncesDeleted,
      totalPruned: queueDeleted + welcomeDeleted + noncesDeleted,
    };
  }

  const state = getMemoryState(repo);
  let queueDeleted = 0;
  let welcomeDeleted = 0;
  let noncesDeleted = 0;

  for (const [key, row] of state.queue.entries()) {
    if (row.status === "done" || row.status === "skipped") {
      const refIso = row.completedAt ?? row.updatedAt;
      if (Date.parse(refIso) < cutoffMs) {
        state.queue.delete(key);
        queueDeleted += 1;
      }
    }
  }
  for (const [key, row] of state.welcomes.entries()) {
    if (Date.parse(row.sentAt) < cutoffMs) {
      state.welcomes.delete(key);
      welcomeDeleted += 1;
    }
  }
  for (const [key, row] of state.nonces.entries()) {
    if (Date.parse(row.expiresAt) < cutoffMs) {
      state.nonces.delete(key);
      noncesDeleted += 1;
    }
  }

  return {
    queueDeleted,
    welcomeDeleted,
    noncesDeleted,
    totalPruned: queueDeleted + welcomeDeleted + noncesDeleted,
  };
}
