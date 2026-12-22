import { createHash } from "node:crypto";
import { z } from "zod";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import {
  ATUM_LINK_ATTEMPT_PATTERN,
  exactHttpsOrigin,
  exactOrigin,
  type ClaimCreateProfile,
} from "./auth";
import {
  beginAtumClaimRequest,
  markAtumClaimRequestFailed,
  markAtumClaimRequestIssued,
} from "./store";

const DEFAULT_CLAIM_TTL_SECONDS = 900;
const EXPIRY_SKEW_MS = 30_000;
const OUTBOUND_TIMEOUT_MS = 5_000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/u;
const EXTERNAL_REF_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

const ClaimCreateResponseSchema = z
  .object({
    profile: z.enum(["atum.claims/1", "atum.claims/2"]),
    claim_id: z.string().uuid(),
    claim_token: z.string().regex(/^[A-Za-z0-9_-]{43,}$/u),
    status: z.literal("pending"),
    expires_at: z.string().datetime({ offset: true }),
    redemption_uri: z
      .string()
      .url()
      .max(4_096)
      .refine((value) => {
        try {
          const parsed = new URL(value);
          return (
            parsed.protocol === "https:" &&
            parsed.username === "" &&
            parsed.password === "" &&
            parsed.search === "" &&
            parsed.hash === ""
          );
        } catch {
          return false;
        }
      }, "redemption_uri must be a clean HTTPS URL without query or fragment"),
  })
  .strict();

const ClaimCreateReplayResponseSchema = z
  .object({
    profile: z.enum(["atum.claims/1", "atum.claims/2"]),
    claim_id: z.string().uuid(),
    expires_at: z.string().datetime({ offset: true }),
    token_returned: z.literal(false),
  })
  .strict();

export type ClaimIssueResult =
  | {
      ok: true;
      claimId: string;
      expiresAt: string;
      redemptionUrl: string;
      profile: ClaimCreateProfile;
    }
  | {
      ok: false;
      status: 400 | 409 | 503;
      error: string;
      retryable: boolean;
    };

function resolveReturnUri(
  env: Partial<NodeJS.ProcessEnv>,
  appOrigin: string,
  allowLoopbackHttp: boolean,
): string | null {
  const configured =
    env.NOBITAX_ATUM_CLAIM_RETURN_URI?.trim() ||
    env.ATUM_LINK_RETURN_URI?.trim() ||
    `${appOrigin}/atum/lien-ket/hoan-tat`;
  try {
    const parsed = new URL(configured);
    const isLoopback =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1";
    const allowedProtocol =
      parsed.protocol === "https:" ||
      (allowLoopbackHttp && isLoopback && parsed.protocol === "http:");
    if (
      !allowedProtocol ||
      parsed.origin !== appOrigin ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function derivePlatformIdempotencyKey(
  accountId: string,
  idempotencyKey: string,
): string {
  return createHash("sha256")
    .update(`nobitax.atum.claim.create\0${accountId}\0${idempotencyKey}`, "utf8")
    .digest("hex");
}

export interface IssueAtumAccountClaimOptions {
  accountId: string;
  idempotencyKey: string;
  nativeAttempt?: string;
  ttlSeconds?: number;
  repo?: NobitaxRepository;
  env?: Partial<NodeJS.ProcessEnv>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Outbound Atum account claim issuer (`atum.claims/1` and `atum.claims/2`).
 *
 * Security invariants:
 * - Serializes claim creation per account under `repo.withAccountLock(accountId)`.
 * - Sends only the stable random 32-byte base64url `external_account_ref_hash` (never email/UUID).
 * - Validates returned `redemption_uri` is HTTPS on exact `ATUM_PLATFORM_ISSUER` origin
 *   (must match Atum production `ATUM_APP_LAUNCH_ISSUER_ORIGIN`, `https://api.atumplatform.com`).
 * - Rejects platform expiry outside requested TTL (15m) + 30s clock skew.
 * - NEVER stores or logs the raw `claim_token`.
 */
export async function issueAtumAccountClaim(
  options: IssueAtumAccountClaimOptions,
): Promise<ClaimIssueResult> {
  const env = options.env ?? process.env;
  const repo = options.repo ?? getRepository();
  const nowFn = options.now ?? Date.now;

  const platformOrigin = exactHttpsOrigin(env.ATUM_PLATFORM_ISSUER?.trim());
  const allowLoopbackApp = env.NODE_ENV !== "production";
  const rawAppUrl = (
    env.NOBITAX_APP_URL ??
    env.NEXT_PUBLIC_APP_URL ??
    ""
  ).trim();
  const appOrigin = exactOrigin(rawAppUrl, allowLoopbackApp);
  const returnUri = appOrigin
    ? resolveReturnUri(env, appOrigin, allowLoopbackApp)
    : null;
  const credential = env.ATUM_CLAIM_CREATE_CREDENTIAL?.trim();

  if (!platformOrigin || !appOrigin || !returnUri || !credential) {
    return {
      ok: false,
      status: 503,
      error: "claims_not_configured",
      retryable: false,
    };
  }

  if (!IDEMPOTENCY_KEY_PATTERN.test(options.idempotencyKey)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      retryable: false,
    };
  }

  if (
    options.nativeAttempt !== undefined &&
    !ATUM_LINK_ATTEMPT_PATTERN.test(options.nativeAttempt)
  ) {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      retryable: false,
    };
  }

  const profile: ClaimCreateProfile =
    options.nativeAttempt === undefined ? "atum.claims/1" : "atum.claims/2";
  const ttlSeconds =
    options.ttlSeconds !== undefined &&
    Number.isInteger(options.ttlSeconds) &&
    options.ttlSeconds >= 60 &&
    options.ttlSeconds <= 900
      ? options.ttlSeconds
      : DEFAULT_CLAIM_TTL_SECONDS;

  let begun;
  try {
    begun = await beginAtumClaimRequest(
      {
        accountId: options.accountId,
        idempotencyKey: options.idempotencyKey,
        attempt: options.nativeAttempt ?? null,
        claimProfile: profile,
        ttlSeconds,
        now: nowFn(),
      },
      repo,
    );
  } catch {
    return {
      ok: false,
      status: 503,
      error: "claim_state_unavailable",
      retryable: true,
    };
  }

  if (begun.state === "already_linked") {
    return {
      ok: false,
      status: 409,
      error: "already_linked",
      retryable: false,
    };
  }
  if (begun.state === "restart_required") {
    return {
      ok: false,
      status: 409,
      error: "claim_restart_required",
      retryable: false,
    };
  }
  if (
    begun.state !== "pending" ||
    !EXTERNAL_REF_PATTERN.test(begun.externalAccountRefHash)
  ) {
    return {
      ok: false,
      status: 409,
      error: "claim_conflict",
      retryable: false,
    };
  }

  const requestBody: Record<string, unknown> = {
    profile,
    ...(options.nativeAttempt === undefined
      ? {}
      : { link_attempt: options.nativeAttempt }),
    external_account_ref_hash: begun.externalAccountRefHash,
    idempotency_key: derivePlatformIdempotencyKey(
      options.accountId,
      options.idempotencyKey,
    ),
    ttl_seconds: ttlSeconds,
    return_uri: returnUri,
  };

  let response: Response;
  const requestedAt = nowFn();
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  try {
    response = await fetchFn(`${platformOrigin}/api/platform/identity/claims`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${credential}`,
        "atum-protocol-version": "0",
        "content-type": "application/json",
      },
      body: JSON.stringify(requestBody),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      status: 503,
      error: "atum_unavailable",
      retryable: true,
    };
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return {
      ok: false,
      status: 503,
      error: "invalid_platform_response",
      retryable: true,
    };
  }

  if (response.status === 200) {
    const replay = ClaimCreateReplayResponseSchema.safeParse(json);
    if (replay.success && replay.data.profile === profile) {
      const released = await markAtumClaimRequestFailed(
        { accountId: options.accountId, requestId: begun.request.id },
        repo,
      ).catch(() => false);
      if (!released) {
        return {
          ok: false,
          status: 503,
          error: "claim_state_unavailable",
          retryable: true,
        };
      }
      return {
        ok: false,
        status: 409,
        error: "claim_restart_required",
        retryable: false,
      };
    }
  }

  const created = ClaimCreateResponseSchema.safeParse(json);
  if (
    response.status !== 201 ||
    !created.success ||
    created.data.profile !== profile
  ) {
    if (response.status < 500) {
      const released = await markAtumClaimRequestFailed(
        { accountId: options.accountId, requestId: begun.request.id },
        repo,
      ).catch(() => false);
      if (!released) {
        return {
          ok: false,
          status: 503,
          error: "claim_state_unavailable",
          retryable: true,
        };
      }
    }
    return {
      ok: false,
      status: response.status >= 500 ? 503 : 409,
      error: "platform_rejected_claim",
      retryable: response.status >= 500,
    };
  }

  const redemptionOrigin = new URL(created.data.redemption_uri).origin;
  if (redemptionOrigin !== platformOrigin) {
    const released = await markAtumClaimRequestFailed(
      { accountId: options.accountId, requestId: begun.request.id },
      repo,
    ).catch(() => false);
    if (!released) {
      return {
        ok: false,
        status: 503,
        error: "claim_state_unavailable",
        retryable: true,
      };
    }
    return {
      ok: false,
      status: 409,
      error: "platform_rejected_claim",
      retryable: false,
    };
  }

  const expiresAtMs = Date.parse(created.data.expires_at);
  if (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= requestedAt ||
    expiresAtMs > requestedAt + ttlSeconds * 1_000 + EXPIRY_SKEW_MS
  ) {
    const released = await markAtumClaimRequestFailed(
      { accountId: options.accountId, requestId: begun.request.id },
      repo,
    ).catch(() => false);
    if (!released) {
      return {
        ok: false,
        status: 503,
        error: "claim_state_unavailable",
        retryable: true,
      };
    }
    return {
      ok: false,
      status: 409,
      error: "platform_rejected_claim",
      retryable: false,
    };
  }

  const marked = await markAtumClaimRequestIssued(
    {
      accountId: options.accountId,
      requestId: begun.request.id,
      platformClaimId: created.data.claim_id,
      expiresAt: created.data.expires_at,
    },
    repo,
  ).catch(() => false);

  if (!marked) {
    return {
      ok: false,
      status: 503,
      error: "claim_state_unavailable",
      retryable: true,
    };
  }

  // Raw claim token lives strictly in the returned fragment URL; never stored or logged.
  return {
    ok: true,
    claimId: created.data.claim_id,
    expiresAt: created.data.expires_at,
    redemptionUrl: `${created.data.redemption_uri}#${created.data.claim_token}`,
    profile,
  };
}
