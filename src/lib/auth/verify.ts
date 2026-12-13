import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const LIFECYCLE_TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;

/**
 * Constant-time string comparison (hashes both sides to equal-length 32-byte digests
 * so neither secret content nor secret length leaks via timing).
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}

/**
 * Fail-closed Bearer token check. Returns false if expectedToken is unset/empty or header mismatches.
 */
export function verifyBearerToken(
  request: Request,
  expectedToken: string | undefined,
): boolean {
  const expected = expectedToken?.trim();
  if (!expected) return false;
  const header = request.headers.get("authorization");
  if (!header || !header.toLowerCase().startsWith("bearer ")) {
    return false;
  }
  const provided = header.slice(7).trim();
  if (!provided) return false;
  return timingSafeEqualStrings(provided, expected);
}

/**
 * Fail-closed exact header secret check.
 */
export function verifyHeaderSecret(
  request: Request,
  headerName: string,
  expectedSecret: string | undefined,
): boolean {
  const expected = expectedSecret?.trim();
  if (!expected) return false;
  const provided = request.headers.get(headerName)?.trim();
  if (!provided) return false;
  return timingSafeEqualStrings(provided, expected);
}

export function computeHmacSha256Hex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

/**
 * Verify a signed Atum lifecycle webhook envelope using HMAC-SHA256.
 * Fails closed whenever signingSecret is unset or signature/timestamp is missing/invalid.
 */
export function verifyLifecycleEnvelopeSignature(
  request: Request,
  rawBody: string,
  signingSecret: string | undefined,
): boolean {
  const secret = signingSecret?.trim();
  if (!secret) return false;

  const rawSig = request.headers.get("x-atum-lifecycle-signature")?.trim();
  if (!rawSig) return false;

  const providedHex = rawSig.toLowerCase().startsWith("sha256=")
    ? rawSig.slice(7).trim().toLowerCase()
    : rawSig.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }

  const tsHeader = request.headers.get("x-atum-lifecycle-timestamp")?.trim();
  let signingInput = rawBody;
  if (tsHeader) {
    const parsedTs = Number(tsHeader);
    if (!Number.isFinite(parsedTs)) return false;
    const tsMs = parsedTs < 1e12 ? parsedTs * 1000 : parsedTs;
    if (Math.abs(Date.now() - tsMs) > LIFECYCLE_TIMESTAMP_WINDOW_MS) {
      return false;
    }
    signingInput = `${tsHeader}.${rawBody}`;
  }

  const expectedHex = computeHmacSha256Hex(secret, signingInput);
  return timingSafeEqualStrings(providedHex, expectedHex);
}
