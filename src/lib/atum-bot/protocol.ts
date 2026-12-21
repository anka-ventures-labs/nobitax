/**
 * Atum Bot API Telegram-shaped protocol helpers:
 * - Constant-time webhook secret verification (`X-Telegram-Bot-Api-Secret-Token`)
 * - Strict private DM update parser (text & photo only; ignores groups/bots/unsupported kinds)
 * - Deterministic reply chunker (<= 3800 chars per chunk)
 * - Validated native in-chat HTTPS URL button builder
 */

import type { AtumBotMessage } from "@anka-ventures/expert-atum/bot-api";
import { timingSafeEqualStrings } from "@/lib/auth/verify";
import { getAtumWebhookSecret } from "./config";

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
    wire.from?.is_bot === true ||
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

  const base = {
    updateId,
    chatId,
    pairwiseUserId: senderId,
    messageId: wire.message_id,
    firstName,
    ...(languageCode ? { languageCode } : {}),
  };

  if (
    typeof wire.text === "string" &&
    wire.text.trim().length > 0 &&
    wire.text.length <= MAX_ATUM_BOT_INBOUND_TEXT_CHARS
  ) {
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
