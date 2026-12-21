/**
 * HMAC-SHA256 signed 10-minute one-use login-link tokens for unlinked Atum Bot DM users.
 *
 * Domain-separated with `nobitax.atum-bot-login.v1\0` and bound to:
 * `(nonceId, botId, pairwiseUserId, chatId, expiresAt)`.
 */

import { createHmac } from "node:crypto";
import { timingSafeEqualStrings } from "@/lib/auth/verify";
import { getAtumLoginLinkSecret, getNobitaxAppOrigin } from "./config";

export const ATUM_BOT_LOGIN_TOKEN_PROFILE = "nobitax.atum-bot-login/1" as const;
export const ATUM_BOT_LOGIN_TOKEN_DOMAIN = "nobitax.atum-bot-login.v1\0" as const;
export const ATUM_BOT_LINK_PATH = "/api/atum-bot/link" as const;
export const ATUM_BOT_LOGIN_TTL_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 30_000;
const MAX_TOKEN_CHARS = 4096;
const NONCE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/u;

export interface AtumBotLoginTokenClaim {
  profile: typeof ATUM_BOT_LOGIN_TOKEN_PROFILE;
  route: typeof ATUM_BOT_LINK_PATH;
  nonceId: string;
  botId: string;
  pairwiseUserId: number;
  chatId: number;
  issuedAt: number;
  expiresAt: number;
}

export interface SignAtumBotLoginTokenInput {
  nonceId: string;
  botId: string;
  pairwiseUserId: number;
  chatId: number;
  issuedAt?: number;
  expiresAt?: number;
}

function computeMac(payloadBase64Url: string): string {
  return createHmac("sha256", getAtumLoginLinkSecret())
    .update(`${ATUM_BOT_LOGIN_TOKEN_DOMAIN}${payloadBase64Url}`, "utf8")
    .digest("base64url");
}

export function signAtumBotLoginToken(input: SignAtumBotLoginTokenInput): string {
  const issuedAt = input.issuedAt ?? Date.now();
  const expiresAt = input.expiresAt ?? issuedAt + ATUM_BOT_LOGIN_TTL_MS;

  if (!NONCE_ID_PATTERN.test(input.nonceId)) {
    throw new Error("invalid_login_nonce_id");
  }
  if (!input.botId || input.botId.length > 200) {
    throw new Error("invalid_login_bot_id");
  }
  if (
    !Number.isSafeInteger(input.pairwiseUserId) ||
    input.pairwiseUserId <= 0 ||
    !Number.isSafeInteger(input.chatId) ||
    input.chatId !== input.pairwiseUserId
  ) {
    throw new Error("invalid_login_chat_binding");
  }
  if (
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > ATUM_BOT_LOGIN_TTL_MS
  ) {
    throw new Error("invalid_login_token_ttl");
  }

  const claim: AtumBotLoginTokenClaim = {
    profile: ATUM_BOT_LOGIN_TOKEN_PROFILE,
    route: ATUM_BOT_LINK_PATH,
    nonceId: input.nonceId,
    botId: input.botId,
    pairwiseUserId: input.pairwiseUserId,
    chatId: input.chatId,
    issuedAt,
    expiresAt,
  };

  const payload = Buffer.from(JSON.stringify(claim), "utf8").toString("base64url");
  const signature = computeMac(payload);
  return `${payload}.${signature}`;
}

export function verifyAtumBotLoginToken(
  token: string,
  options?: {
    nowMs?: number;
    expectedBotId?: string;
    expectedRoute?: string;
  },
): AtumBotLoginTokenClaim {
  const nowMs = options?.nowMs ?? Date.now();
  if (!token || token.length > MAX_TOKEN_CHARS) {
    throw new Error("invalid_login_token");
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    throw new Error("invalid_login_token");
  }
  const [payload, signature] = parts;
  if (!payload || !signature) {
    throw new Error("invalid_login_token");
  }

  const expectedSignature = computeMac(payload);
  if (!timingSafeEqualStrings(signature, expectedSignature)) {
    throw new Error("invalid_login_token_signature");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new Error("invalid_login_token_payload");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid_login_token_payload");
  }

  const claim = parsed as Partial<AtumBotLoginTokenClaim>;
  if (
    claim.profile !== ATUM_BOT_LOGIN_TOKEN_PROFILE ||
    claim.route !== ATUM_BOT_LINK_PATH ||
    (options?.expectedRoute !== undefined &&
      claim.route !== options.expectedRoute) ||
    typeof claim.nonceId !== "string" ||
    !NONCE_ID_PATTERN.test(claim.nonceId) ||
    typeof claim.botId !== "string" ||
    claim.botId.length === 0 ||
    claim.botId.length > 200 ||
    (options?.expectedBotId !== undefined &&
      claim.botId !== options.expectedBotId) ||
    !Number.isSafeInteger(claim.pairwiseUserId) ||
    (claim.pairwiseUserId as number) <= 0 ||
    !Number.isSafeInteger(claim.chatId) ||
    claim.chatId !== claim.pairwiseUserId ||
    !Number.isSafeInteger(claim.issuedAt) ||
    !Number.isSafeInteger(claim.expiresAt) ||
    (claim.expiresAt as number) <= nowMs ||
    (claim.issuedAt as number) > nowMs + MAX_CLOCK_SKEW_MS ||
    (claim.expiresAt as number) - (claim.issuedAt as number) >
      ATUM_BOT_LOGIN_TTL_MS
  ) {
    throw new Error("invalid_login_token_claim");
  }

  return claim as AtumBotLoginTokenClaim;
}

export function buildAtumBotLoginUrl(
  input: SignAtumBotLoginTokenInput & { origin?: string },
): string {
  const origin = input.origin ?? getNobitaxAppOrigin();
  const url = new URL(ATUM_BOT_LINK_PATH, origin);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw new Error("invalid_app_origin");
  }
  const token = signAtumBotLoginToken(input);
  url.searchParams.set("token", token);
  return url.toString();
}
