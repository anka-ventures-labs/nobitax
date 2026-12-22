/**
 * Atum Bot API Telegram-shaped protocol helpers:
 * - Constant-time webhook secret verification (`X-Telegram-Bot-Api-Secret-Token`)
 * - Strict private DM update parser (text & photo only; ignores groups/bots/unsupported kinds)
 * - Deterministic reply chunker (<= 3800 chars per chunk)
 * - Validated native in-chat HTTPS URL button builder
 */

import {
  readAtumActionReply,
  readAtumPanelContext,
  type AtumBotMessage,
  type AtumPanelContext,
} from "@anka-ventures/expert-atum/bot-api";
import { timingSafeEqualStrings } from "@/lib/auth/verify";
import { resolvePgExecutor, type NobitaxRepository } from "@/lib/db";
import {
  assertExactHttpsOrigin,
  DEFAULT_ATUM_BOT_API_BASE_URL,
  getAtumWebhookSecret,
} from "./config";

export const MAX_ATUM_BOT_INBOUND_TEXT_CHARS = 4096;
export const MAX_ATUM_BOT_CHUNK_CHARS = 3800;
export const MAX_ATUM_BOT_FILE_ID_CHARS = 512;
const MAX_SAFE_BOT_CHAT_ID = 2 ** 52;
const UNKNOWN_DISPLAY_NAME = "Atum user";

export interface ParsedAtumBotUpdate {
  updateId: number;
  chatId: number;
  pairwiseUserId: number;
  messageId: number;
  firstName: string;
  languageCode?: string;
  text: string;
  photoFileId?: string;
  /** What the Atum side panel showed. An untrusted hint, resolved again before use. */
  panelContext?: AtumPanelContext;
}

export type AtumBotReplyMarkup = NonNullable<AtumBotMessage["reply_markup"]>;

/** Validate a stored hint with the same strict reader the webhook uses. */
export function parseStoredPanelContext(value: unknown): AtumPanelContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { routeId, ...rest } = value as Record<string, unknown>;
  return readAtumPanelContext({
    message: {
      chat: { id: 1, type: "private" },
      from: { id: 1, is_bot: false },
      atum_panel_context: { ...rest, route_id: routeId },
    },
  });
}

/** A frozen button row: a link on https, or a text the user sends by tapping it. */
export function parseStoredReplyMarkup(value: unknown): AtumBotReplyMarkup | undefined {
  const rows = (value as { inline_keyboard?: unknown } | null | undefined)?.inline_keyboard;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 8) return undefined;
  const valid = rows.every(
    (row) =>
      Array.isArray(row) &&
      row.length > 0 &&
      row.every((button: unknown) => {
        const { text, url, atum_reply: reply } = (button ?? {}) as {
          text?: unknown;
          url?: unknown;
          atum_reply?: { text?: unknown };
        };
        if (typeof text !== "string" || !text || text.length > 64) return false;
        return url === undefined
          ? typeof reply?.text === "string" && readAtumActionReply(reply.text) !== null
          : typeof url === "string" && url.startsWith("https://") && reply === undefined;
      }),
  );
  return valid ? (value as AtumBotReplyMarkup) : undefined;
}

/** A confirm or cancel message whose code is damaged. It must not reach the model. */
export function isBrokenActionReply(text: string): boolean {
  const match = /^(?:xác\s+nhận|xac\s+nhan|hủy|huỷ|huy)\s+([0-9a-z]{12,24})$/iu.exec(
    text.normalize("NFC").trim(),
  );
  return match !== null && /\d/.test(match[1]!) && readAtumActionReply(text) === null;
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function isPositiveSafeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

/**
 * Verifies `X-Telegram-Bot-Api-Secret-Token` against `ATUM_WEBHOOK_SECRET` in constant time.
 * Fails closed when `ATUM_WEBHOOK_SECRET` is unset or the header is missing/mismatched.
 */
export function verifyAtumWebhookSecret(request: Request): boolean {
  const expected = getAtumWebhookSecret();
  if (!expected) {
    return false;
  }
  const supplied = request.headers.get("x-telegram-bot-api-secret-token");
  if (!supplied) {
    return false;
  }
  return timingSafeEqualStrings(supplied, expected);
}

/**
 * Returns true if the incoming update belongs to a group or supergroup chat.
 */
export function isGroupChatUpdate(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const message = (raw as { message?: unknown }).message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return false;
  }
  const chatType = (message as { chat?: { type?: unknown } }).chat?.type;
  return chatType === "group" || chatType === "supergroup" || chatType === "channel";
}

/**
 * Parses a Telegram-shaped Atum Bot API DM update.
 * Accepts ONLY private non-bot text or photo messages; ignores groups, bots, and unsupported kinds.
 */
export function parseAtumBotUpdate(value: unknown): ParsedAtumBotUpdate | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const updateId = (value as { update_id?: unknown }).update_id;
  const message = (value as { message?: unknown }).message;
  if (
    !isPositiveSafeInt(updateId) ||
    !message ||
    typeof message !== "object" ||
    Array.isArray(message)
  ) {
    return null;
  }

  const wire = message as {
    message_id?: unknown;
    date?: unknown;
    chat?: { id?: unknown; type?: unknown };
    from?: {
      id?: unknown;
      is_bot?: unknown;
      first_name?: unknown;
      language_code?: unknown;
    };
    text?: unknown;
    caption?: unknown;
    photo?: Array<{ file_id?: unknown }>;
  };

  const chatId = wire.chat?.id;
  const senderId = wire.from?.id;

  if (
    wire.chat?.type !== "private" ||
    !isPositiveSafeInt(chatId) ||
    chatId >= MAX_SAFE_BOT_CHAT_ID ||
    !isPositiveSafeInt(senderId) ||
    senderId >= MAX_SAFE_BOT_CHAT_ID ||
    chatId !== senderId ||
    wire.from?.is_bot !== false ||
    !isPositiveSafeInt(wire.message_id) ||
    (wire.date !== undefined && !isPositiveSafeInt(wire.date))
  ) {
    return null;
  }

  if (
    (typeof wire.from?.first_name === "string" &&
      hasLoneSurrogate(wire.from.first_name)) ||
    (typeof wire.text === "string" && hasLoneSurrogate(wire.text)) ||
    (typeof wire.caption === "string" && hasLoneSurrogate(wire.caption))
  ) {
    return null;
  }

  const firstName =
    typeof wire.from?.first_name === "string"
      ? Array.from(wire.from.first_name.trim()).slice(0, 200).join("") ||
        UNKNOWN_DISPLAY_NAME
      : UNKNOWN_DISPLAY_NAME;

  const languageCode =
    typeof wire.from?.language_code === "string" &&
    wire.from.language_code.trim().length > 0 &&
    wire.from.language_code.trim().length <= 16
      ? wire.from.language_code.trim()
      : undefined;

  const panelContext = readAtumPanelContext(value);
  const base = {
    updateId,
    chatId,
    pairwiseUserId: senderId,
    messageId: wire.message_id,
    firstName,
    ...(languageCode ? { languageCode } : {}),
    ...(panelContext ? { panelContext } : {}),
  };

  if (
    typeof wire.text === "string" &&
    wire.text.trim().length > 0 &&
    wire.text.length <= MAX_ATUM_BOT_INBOUND_TEXT_CHARS
  ) {
    // Only a message the user sent themselves can confirm something.
    const forwarded = Object.keys(message).some((key) => key.startsWith("forward_"));
    if ((forwarded || wire.photo || wire.caption !== undefined) && readAtumActionReply(wire.text)) return null;
    return {
      ...base,
      text: wire.text,
    };
  }

  if (Array.isArray(wire.photo) && wire.photo.length > 0) {
    const largest = wire.photo[wire.photo.length - 1];
    if (
      !largest ||
      typeof largest !== "object" ||
      typeof largest.file_id !== "string" ||
      largest.file_id.length === 0 ||
      largest.file_id.length > MAX_ATUM_BOT_FILE_ID_CHARS ||
      hasLoneSurrogate(largest.file_id)
    ) {
      return null;
    }
    const caption =
      typeof wire.caption === "string" &&
      wire.caption.length <= MAX_ATUM_BOT_INBOUND_TEXT_CHARS
        ? wire.caption
        : "";
    return {
      ...base,
      text: caption,
      photoFileId: largest.file_id,
    };
  }

  return null;
}

/**
 * Splits a long outbound reply into chunks of at most `maxChars` (default 3800),
 * preferring paragraph breaks, line breaks, and word boundaries.
 */
export function chunkAtumBotReply(
  text: string,
  maxChars: number = MAX_ATUM_BOT_CHUNK_CHARS,
): string[] {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
    throw new RangeError("maxChars must be a positive integer");
  }
  const normalized = text.trim();
  if (!normalized) {
    return [];
  }
  if (normalized.length <= maxChars) {
    return [normalized];
  }

  const chunks: string[] = [];
  let remaining = normalized;
  while (remaining.length > 0) {
    if (remaining.length <= maxChars) {
      chunks.push(remaining);
      break;
    }

    let splitAt = remaining.lastIndexOf("\n\n", maxChars);
    if (splitAt <= 0) splitAt = remaining.lastIndexOf("\n", maxChars);
    if (splitAt <= 0) splitAt = remaining.lastIndexOf(" ", maxChars);
    if (splitAt <= 0) splitAt = maxChars;

    // Avoid splitting inside a UTF-16 surrogate pair
    const lastUnit = remaining.charCodeAt(splitAt - 1);
    if (lastUnit >= 0xd800 && lastUnit <= 0xdbff && splitAt > 1) {
      splitAt -= 1;
    }

    const piece = remaining.slice(0, splitAt).trimEnd();
    if (piece.length > 0) {
      chunks.push(piece);
    }
    remaining = remaining.slice(splitAt).trimStart();
  }
  return chunks;
}

/**
 * Builds an Atum native single-button HTTPS URL inline keyboard markup.
 */
export function buildAtumUrlButtonMarkup(
  label: string,
  targetUrl: string,
): NonNullable<AtumBotMessage["reply_markup"]> {
  const cleanLabel = label.trim();
  if (!cleanLabel || Array.from(cleanLabel).length > 64) {
    throw Object.assign(new Error("invalid_atum_url_button_label"), {
      deliveryNotDispatched: true,
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw Object.assign(new Error("invalid_atum_url_button_url"), {
      deliveryNotDispatched: true,
    });
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw Object.assign(new Error("invalid_atum_url_button_url"), {
      deliveryNotDispatched: true,
    });
  }
  return {
    inline_keyboard: [[{ text: cleanLabel, url: parsed.toString() }]],
  };
}

const SYNC_BOT_TOKEN_PATTERN = /^[A-Za-z0-9_:-]{12,256}$/u;
const SYNC_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SYNC_REPORT_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;
const DEFAULT_BINDING_SYNC_TIMEOUT_MS = 3_000;

export interface SyncAtumBotBindingInput {
  pairwiseUserId: number;
  accountId: string;
  state: "linked" | "unlinked";
  bindingRevision: number;
  reportId?: string;
  repo?: NobitaxRepository;
  env?: Partial<NodeJS.ProcessEnv>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface SyncAtumBotBindingResult {
  attempted: boolean;
  completedLink: boolean;
  reportedBinding: boolean;
  platformBindingRevision: number | null;
}

async function postBotApiJson(
  apiBase: string,
  token: string,
  method: "getLinkAttempt" | "completeLink" | "reportBinding",
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; result: unknown } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status !== 200) return null;
    const body = (await response.json().catch(() => null)) as {
      ok?: unknown;
      result?: unknown;
    } | null;
    if (body?.ok !== true) return null;
    return { ok: true, result: body.result };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Best-effort Bot API 1.6 binding sync (`getLinkAttempt` -> `completeLink` and
 * `reportBinding`) after a local bot binding commits or updates.
 *
 * Never throws or blocks user redirects/webhooks on platform errors. When the
 * platform returns an authoritative positive `binding_revision`, updates the
 * local `atum_bot_bindings` row if it still belongs to the same account and
 * state so subsequent `atum.app-launch/2` launches stay in revision sync.
 */
export async function syncAtumBotBindingWithPlatform(
  input: SyncAtumBotBindingInput,
): Promise<SyncAtumBotBindingResult> {
  const env = input.env ?? process.env;
  const token = env.ATUM_BOT_TOKEN?.trim() ?? "";
  if (!SYNC_BOT_TOKEN_PATTERN.test(token)) {
    return {
      attempted: false,
      completedLink: false,
      reportedBinding: false,
      platformBindingRevision: null,
    };
  }
  if (
    !Number.isSafeInteger(input.pairwiseUserId) ||
    input.pairwiseUserId <= 0 ||
    input.pairwiseUserId >= MAX_SAFE_BOT_CHAT_ID
  ) {
    return {
      attempted: false,
      completedLink: false,
      reportedBinding: false,
      platformBindingRevision: null,
    };
  }

  let apiBase: string;
  try {
    apiBase = assertExactHttpsOrigin(
      "ATUM_BOT_API_BASE_URL",
      env.ATUM_BOT_API_BASE_URL?.trim() ||
        env.ATUM_BOT_API_BASE?.trim() ||
        DEFAULT_ATUM_BOT_API_BASE_URL,
    );
  } catch {
    return {
      attempted: false,
      completedLink: false,
      reportedBinding: false,
      platformBindingRevision: null,
    };
  }

  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_BINDING_SYNC_TIMEOUT_MS;
  let completedLink = false;
  let reportedBinding = false;
  let platformBindingRevision: number | null = null;

  // 1. Complete any owner-issued pending panel-link attempt (`getLinkAttempt` -> `completeLink`).
  const attemptResp = await postBotApiJson(
    apiBase,
    token,
    "getLinkAttempt",
    { user_id: input.pairwiseUserId },
    fetchImpl,
    timeoutMs,
  );
  if (
    attemptResp?.result &&
    typeof attemptResp.result === "object" &&
    !Array.isArray(attemptResp.result)
  ) {
    const attempt = attemptResp.result as {
      attempt_id?: unknown;
      app_version_id?: unknown;
      user_id?: unknown;
      expected_revision?: unknown;
    };
    if (
      typeof attempt.attempt_id === "string" &&
      SYNC_UUID_PATTERN.test(attempt.attempt_id) &&
      typeof attempt.app_version_id === "string" &&
      SYNC_UUID_PATTERN.test(attempt.app_version_id) &&
      attempt.user_id === input.pairwiseUserId &&
      typeof attempt.expected_revision === "number" &&
      Number.isSafeInteger(attempt.expected_revision) &&
      attempt.expected_revision >= 0
    ) {
      const completionResp = await postBotApiJson(
        apiBase,
        token,
        "completeLink",
        {
          profile: "atum.bot-link-completion/1",
          attempt_id: attempt.attempt_id,
          app_version_id: attempt.app_version_id,
          user_id: input.pairwiseUserId,
          expected_revision: attempt.expected_revision,
          state: input.state,
        },
        fetchImpl,
        timeoutMs,
      );
      if (
        completionResp?.result &&
        typeof completionResp.result === "object" &&
        !Array.isArray(completionResp.result)
      ) {
        completedLink = true;
        const rev = (completionResp.result as { binding_revision?: unknown })
          .binding_revision;
        if (typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0) {
          platformBindingRevision = rev;
        }
      }
    }
  }

  // 2. Report binding state via Bot API 1.6 `reportBinding` so platform and local revisions converge.
  const reportSeq = Math.max(
    1,
    Number.isSafeInteger(input.bindingRevision) ? input.bindingRevision : 1,
  );
  // Atum rejects a second report_id for the same user and sequence (409).
  const rawReportId =
    input.reportId && SYNC_REPORT_ID_PATTERN.test(input.reportId)
      ? input.reportId
      : `nobitax_${input.state}_${input.pairwiseUserId}_${reportSeq}`;
  const reportResp = await postBotApiJson(
    apiBase,
    token,
    "reportBinding",
    {
      user_id: input.pairwiseUserId,
      state: input.state,
      report_id: rawReportId,
      report_seq: reportSeq,
    },
    fetchImpl,
    timeoutMs,
  );
  if (
    reportResp?.result &&
    typeof reportResp.result === "object" &&
    !Array.isArray(reportResp.result)
  ) {
    const report = reportResp.result as {
      binding_revision?: unknown;
      stale?: unknown;
      linked?: unknown;
    };
    const rev = report.binding_revision;
    if (report.stale === false && report.linked === (input.state === "linked") &&
        typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0) {
      reportedBinding = true;
      platformBindingRevision = Math.max(platformBindingRevision ?? 0, rev);
    } else {
      // A stale report describes a different generation, even on HTTP 200.
      platformBindingRevision = null;
    }
  }

  // Keep report_seq and frozen DM replies fenced by the local generation.
  // A late HTTP response must never overwrite a newer link or chip dismissal.
  const revision = platformBindingRevision;
  if (revision !== null && input.repo) {
    const repo = input.repo;
    const expectedStatus = input.state === "linked" ? "active" : "withdrawn";
    await repo.withAccountLock(input.accountId, async () => {
      const pg = resolvePgExecutor(repo);
      if (pg) {
        await pg.query(
          `UPDATE atum_bot_bindings SET platform_binding_revision = $1
           WHERE bot_person_id = $2 AND account_id = $3 AND status = $4
             AND binding_revision = $5 AND COALESCE(platform_binding_revision, 0) < $1`,
          [revision, input.pairwiseUserId, input.accountId, expectedStatus, input.bindingRevision],
        );
        return;
      }
      const current = await repo.findBotBinding(input.pairwiseUserId);
      if (current?.accountId === input.accountId && current.status === expectedStatus &&
          current.bindingRevision === input.bindingRevision &&
          (current.platformBindingRevision ?? 0) < revision) {
        await repo.upsertBotBinding({ ...current, platformBindingRevision: revision });
      }
    }).catch(() => undefined);
  }

  return {
    attempted: true,
    completedLink,
    reportedBinding,
    platformBindingRevision,
  };
}
