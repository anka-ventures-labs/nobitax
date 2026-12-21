import { createHmac, timingSafeEqual } from "node:crypto";

export interface NativeLinkConsentContext {
  accountId: string;
  attempt: string;
  claimProfile: "atum.claims/2";
  idempotencyKey: string;
}

export interface VerifyNativeLinkConsentContext {
  accountId: string;
  attempt: string;
  claimProfile: "atum.claims/2";
  idempotencyKey?: string;
}

const CONSENT_DOMAIN = "nobitax.atum.native-consent.v1\0";
const CONSENT_TTL_MS = 10 * 60_000;
const MIN_SECRET_LENGTH = 32;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/u;
const TOKEN_PATTERN = /^\d{13}\.[A-Za-z0-9_-]{1,280}\.[A-Za-z0-9_-]{43}$/u;

function resolveConsentSecret(key?: string): string | null {
  // Dedicated provider-only secret with ZERO fallback to outbound Atum API keys.
  const normalized = (key ?? process.env.NOBITAX_ATUM_CONSENT_SECRET)?.trim();
  if (!normalized || normalized.length < MIN_SECRET_LENGTH) {
    return null;
  }
  return normalized;
}

function computeSignature(
  context: NativeLinkConsentContext,
  expiresAt: number,
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update(
      `${CONSENT_DOMAIN}${JSON.stringify([
        context.accountId,
        context.attempt,
        context.claimProfile,
        context.idempotencyKey,
        expiresAt,
      ])}`,
      "utf8",
    )
    .digest("base64url");
}

/**
 * Mints a short-lived (10-minute TTL) domain-separated HMAC-SHA256 native link
 * consent token binding `(accountId, attempt, claimProfile, idempotencyKey, expiresAt)`
 * under `NOBITAX_ATUM_CONSENT_SECRET` (32+ chars, zero fallback to outbound keys).
 */
export function mintNativeLinkConsent(
  context: NativeLinkConsentContext,
  now = Date.now(),
  key?: string,
): string | null {
  const secret = resolveConsentSecret(key);
  if (!secret) return null;
  if (
    !context.accountId ||
    !context.attempt ||
    context.claimProfile !== "atum.claims/2" ||
    !IDEMPOTENCY_KEY_PATTERN.test(context.idempotencyKey)
  ) {
    return null;
  }
  const expiresAt = now + CONSENT_TTL_MS;
  const encodedKey = Buffer.from(context.idempotencyKey, "utf8").toString(
    "base64url",
  );
  const mac = computeSignature(context, expiresAt, secret);
  return `${expiresAt}.${encodedKey}.${mac}`;
}

export function verifyAndParseNativeLinkConsent(
  token: unknown,
  context: VerifyNativeLinkConsentContext,
  now = Date.now(),
  key?: string,
): { ok: true; idempotencyKey: string; expiresAt: number } | { ok: false } {
  const secret = resolveConsentSecret(key);
  if (!secret) return { ok: false };
  if (
    typeof token !== "string" ||
    !TOKEN_PATTERN.test(token) ||
    !context.accountId ||
    !context.attempt ||
    context.claimProfile !== "atum.claims/2"
  ) {
    return { ok: false };
  }

  const [expiryStr, encodedKey, providedMac] = token.split(".");
  const expiresAt = Number(expiryStr);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + CONSENT_TTL_MS
  ) {
    return { ok: false };
  }

  const decodedKey = Buffer.from(encodedKey, "base64url").toString("utf8");
  if (
    Buffer.from(decodedKey, "utf8").toString("base64url") !== encodedKey ||
    !IDEMPOTENCY_KEY_PATTERN.test(decodedKey)
  ) {
    return { ok: false };
  }

  if (
    context.idempotencyKey !== undefined &&
    context.idempotencyKey !== decodedKey
  ) {
    return { ok: false };
  }

  const expectedMac = computeSignature(
    {
      accountId: context.accountId,
      attempt: context.attempt,
      claimProfile: context.claimProfile,
      idempotencyKey: decodedKey,
    },
    expiresAt,
    secret,
  );

  const providedBuf = Buffer.from(providedMac, "utf8");
  const expectedBuf = Buffer.from(expectedMac, "utf8");
  if (
    providedBuf.byteLength !== expectedBuf.byteLength ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false };
  }

  return { ok: true, idempotencyKey: decodedKey, expiresAt };
}

export function verifyNativeLinkConsent(
  token: unknown,
  context: VerifyNativeLinkConsentContext,
  now = Date.now(),
  key?: string,
): boolean {
  return verifyAndParseNativeLinkConsent(token, context, now, key).ok;
}
