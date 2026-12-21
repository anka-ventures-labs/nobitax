import { timingSafeEqualStrings } from "@/lib/auth/verify";

export type AtumCredentialSource = "current" | "previous";
export type ClaimCreateProfile = "atum.claims/1" | "atum.claims/2";
export type BrowserAttemptState = "valid" | "missing" | "malformed";

export const ATUM_LINK_ATTEMPT_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
export const ATUM_LINK_IN_FLIGHT_COOKIE = "nobitax_atum_link_inflight";
export const ATUM_LINK_IN_FLIGHT_MAX_AGE_SECONDS = 30 * 60;
export const ATUM_LINK_IN_FLIGHT_PATH = "/atum/lien-ket";

/**
 * Dormant by default — returns true ONLY when `NOBITAX_ATUM_CLAIMS_ENABLED === "true"`.
 */
export function isAtumClaimsEnabled(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  return env.NOBITAX_ATUM_CLAIMS_ENABLED === "true";
}

export function isAtumClaimIssuancePaused(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  return env.NOBITAX_ATUM_CLAIM_ISSUANCE_PAUSED === "true";
}

function secretMatches(
  provided: string | undefined,
  expected: string | undefined,
): boolean {
  const normalizedProvided = provided?.trim();
  const normalizedExpected = expected?.trim();
  if (!normalizedProvided || !normalizedExpected) return false;
  return timingSafeEqualStrings(normalizedProvided, normalizedExpected);
}

/**
 * Constant-time Bearer token check against `ATUM_LIFECYCLE_TOKEN_CURRENT` and
 * `ATUM_LIFECYCLE_TOKEN_PREVIOUS`. Fails closed when both are unset or empty.
 */
export function authenticateAtumLifecycleRequest(
  request: Pick<Request, "headers">,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): AtumCredentialSource | null {
  const match = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1];
  if (!token) return null;
  if (secretMatches(token, env.ATUM_LIFECYCLE_TOKEN_CURRENT)) return "current";
  if (secretMatches(token, env.ATUM_LIFECYCLE_TOKEN_PREVIOUS)) return "previous";
  return null;
}

/**
 * Exact HTTPS origin validator: rejects non-HTTPS, credentials, non-root paths,
 * trailing slashes, query strings, and fragments.
 */
export function exactHttpsOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== "" ||
      value !== url.origin
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Exact origin validator that optionally allows loopback HTTP in non-production
 * environments (for local app origin / return URI derivation).
 */
export function exactOrigin(
  value: string | undefined,
  allowLoopbackHttp = false,
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const isLoopback =
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "::1";
    const allowedProtocol =
      url.protocol === "https:" ||
      (allowLoopbackHttp && isLoopback && url.protocol === "http:");
    if (
      !allowedProtocol ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== "" ||
      value !== url.origin
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/** Next's request URL may be the loopback listener behind the production tunnel. */
export function browserOrigin(request: Request): string {
  return exactOrigin(process.env.NOBITAX_APP_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim(),
    process.env.NODE_ENV !== "production") ?? new URL(request.url).origin;
}

export function requestIsSameOrigin(
  input: { url: string; headers: Pick<Headers, "get"> },
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  const originHeader = input.headers.get("origin");
  if (!originHeader) {
    return input.headers.get("sec-fetch-site") === "same-origin";
  }
  try {
    const origin = new URL(originHeader).origin;
    const requestOrigin = new URL(input.url).origin;
    if (origin === requestOrigin) return true;

    // Reverse-proxy support (e.g. Cloudflare Tunnel -> 127.0.0.1:3100)
    const configuredAppUrl = (
      env.NOBITAX_APP_URL ??
      env.NEXT_PUBLIC_APP_URL ??
      ""
    ).trim();
    const configuredOrigin = exactOrigin(
      configuredAppUrl,
      env.NODE_ENV !== "production",
    );
    if (configuredOrigin && origin === configuredOrigin) {
      const forwardedHost = input.headers
        .get("x-forwarded-host")
        ?.split(",")[0]
        ?.trim();
      const host = forwardedHost || input.headers.get("host")?.trim();
      if (host && host.toLowerCase() === new URL(configuredOrigin).host.toLowerCase()) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function parseBrowserAttempt(value: unknown): {
  state: BrowserAttemptState;
  value: string | null;
} {
  if (value === undefined || value === null || value === "") {
    return { state: "missing", value: null };
  }
  if (typeof value !== "string" || !ATUM_LINK_ATTEMPT_PATTERN.test(value)) {
    return { state: "malformed", value: null };
  }
  return { state: "valid", value };
}

/**
 * `atum.claims/1` is retained only when `claim_profile` is omitted.
 * An explicit unknown value fails closed (`null`).
 */
export function parseClaimProfile(value: unknown): ClaimCreateProfile | null {
  if (value === undefined || value === null || value === "") {
    return "atum.claims/1";
  }
  if (value === "atum.claims/1" || value === "atum.claims/2") {
    return value;
  }
  return null;
}

export function atumLinkPath(
  attempt: string,
  profile: ClaimCreateProfile = "atum.claims/1",
): string {
  const parsed = parseBrowserAttempt(attempt);
  if (!parsed.value) return ATUM_LINK_IN_FLIGHT_PATH;
  const params = new URLSearchParams({ attempt: parsed.value });
  if (profile === "atum.claims/2") {
    params.set("claim_profile", profile);
  }
  return `${ATUM_LINK_IN_FLIGHT_PATH}?${params.toString()}`;
}

export function buildInFlightCookieHeader(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): string {
  const appUrl = (
    env.NOBITAX_APP_URL ??
    env.NEXT_PUBLIC_APP_URL ??
    ""
  )
    .trim()
    .toLowerCase();
  const isHttpDev =
    env.NOBITAX_ENV === "development" && appUrl.startsWith("http://");
  const secure =
    env.NODE_ENV === "production" && !isHttpDev ? "; Secure" : "";
  return `${ATUM_LINK_IN_FLIGHT_COOKIE}=1; Path=${ATUM_LINK_IN_FLIGHT_PATH}; HttpOnly; SameSite=Lax; Max-Age=${ATUM_LINK_IN_FLIGHT_MAX_AGE_SECONDS}${secure}`;
}

export function buildClearInFlightCookieHeader(): string {
  return `${ATUM_LINK_IN_FLIGHT_COOKIE}=; Path=${ATUM_LINK_IN_FLIGHT_PATH}; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function isFormSubmissionRequest(request: Pick<Request, "headers">): boolean {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  return (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  );
}
