import { authenticateLifecycleBearer } from "@anka-ventures/expert-atum/lifecycle";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  exactHttpsOrigin,
  exactOrigin as sdkExactOrigin,
  requestIsSameOrigin as sdkRequestIsSameOrigin,
} from "@anka-ventures/expert-runtime/proxy";

export { exactHttpsOrigin };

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

/**
 * Constant-time Bearer token check against `ATUM_LIFECYCLE_TOKEN_CURRENT` and
 * `ATUM_LIFECYCLE_TOKEN_PREVIOUS`. Fails closed when both are unset or empty.
 */
export function authenticateAtumLifecycleRequest(
  request: Pick<Request, "headers">,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): AtumCredentialSource | null {
  return authenticateLifecycleBearer(request, {
    current: env.ATUM_LIFECYCLE_TOKEN_CURRENT,
    previous: env.ATUM_LIFECYCLE_TOKEN_PREVIOUS
      ? [env.ATUM_LIFECYCLE_TOKEN_PREVIOUS]
      : undefined,
  });
}

/**
 * Exact origin validator that optionally allows loopback HTTP in non-production
 * environments (for local app origin / return URI derivation).
 */
export function exactOrigin(
  value: string | undefined,
  allowLoopbackHttp = false,
): string | null {
  return sdkExactOrigin(value, { allowLoopbackHttp });
}

/** Next's request URL may be the loopback listener behind the production tunnel. */
export function browserOrigin(request: Request): string {
  return (
    exactOrigin(
      process.env.NOBITAX_APP_URL?.trim() ||
        process.env.NEXT_PUBLIC_APP_URL?.trim(),
      process.env.NODE_ENV !== "production",
    ) ?? new URL(request.url).origin
  );
}

export function requestIsSameOrigin(
  input: { url: string; headers: Pick<Headers, "get"> },
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  const allowLoopbackHttp = env.NODE_ENV !== "production";
  if (sdkRequestIsSameOrigin(input, { allowLoopbackHttp })) {
    return true;
  }
  const configuredOrigin = exactOrigin(
    (env.NOBITAX_APP_URL ?? env.NEXT_PUBLIC_APP_URL ?? "").trim(),
    allowLoopbackHttp,
  );
  if (!configuredOrigin) return false;
  return sdkRequestIsSameOrigin(input, {
    configuredOrigin,
    allowLoopbackHttp,
  });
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

function isSecureCookieEnv(env: Partial<NodeJS.ProcessEnv>): boolean {
  const appUrl = (env.NOBITAX_APP_URL ?? env.NEXT_PUBLIC_APP_URL ?? "")
    .trim()
    .toLowerCase();
  const isHttpDev =
    env.NOBITAX_ENV === "development" && appUrl.startsWith("http://");
  return env.NODE_ENV === "production" && !isHttpDev;
}

export function buildInFlightCookieHeader(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): string {
  return buildSessionCookieHeader({
    name: ATUM_LINK_IN_FLIGHT_COOKIE,
    value: "1",
    path: ATUM_LINK_IN_FLIGHT_PATH,
    httpOnly: true,
    sameSite: "Lax",
    maxAgeSeconds: ATUM_LINK_IN_FLIGHT_MAX_AGE_SECONDS,
    secure: isSecureCookieEnv(env),
  });
}

export function buildClearInFlightCookieHeader(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): string {
  return buildClearSessionCookieHeader({
    name: ATUM_LINK_IN_FLIGHT_COOKIE,
    path: ATUM_LINK_IN_FLIGHT_PATH,
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureCookieEnv(env),
  });
}

export function isFormSubmissionRequest(
  request: Pick<Request, "headers">,
): boolean {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  return (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  );
}
