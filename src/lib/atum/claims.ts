import {
  CLAIM_IDEMPOTENCY_KEY_PATTERN,
  CLAIM_PROFILE_V1,
  CLAIM_PROFILE_V2,
  EXTERNAL_ACCOUNT_REF_HASH_PATTERN,
  LINK_ATTEMPT_PATTERN,
  deriveClaimIdempotencyKey,
  issueAccountClaim as issueSdkAccountClaim,
} from "@anka-ventures/expert-atum/claims";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import {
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
const OUTBOUND_TIMEOUT_MS = 5_000;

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
 * Outbound Atum account claim issuer (`atum.claims/1` and `atum.claims/2`)
 * backed by `@anka-ventures/expert-atum/claims`.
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

  if (!CLAIM_IDEMPOTENCY_KEY_PATTERN.test(options.idempotencyKey)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      retryable: false,
    };
  }

  if (
    options.nativeAttempt !== undefined &&
    !LINK_ATTEMPT_PATTERN.test(options.nativeAttempt)
  ) {
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      retryable: false,
    };
  }

  const profile: ClaimCreateProfile =
    options.nativeAttempt === undefined ? CLAIM_PROFILE_V1 : CLAIM_PROFILE_V2;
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
    !EXTERNAL_ACCOUNT_REF_HASH_PATTERN.test(begun.externalAccountRefHash)
  ) {
    return {
      ok: false,
      status: 409,
      error: "claim_conflict",
      retryable: false,
    };
  }

  const appScope =
    env.ATUM_PLATFORM_APP_ID?.trim() || env.ATUM_APP_ID?.trim() || "nobitax";
  const sdkResult = await issueSdkAccountClaim({
    platformOrigin,
    credential,
    externalAccountRefHash: begun.externalAccountRefHash,
    idempotencyKey: deriveClaimIdempotencyKey({
      appId: appScope,
      accountId: options.accountId,
      idempotencyKey: options.idempotencyKey,
    }),
    returnUri,
    linkAttempt: options.nativeAttempt,
    profile,
    ttlSeconds,
    allowLoopbackReturnUri: allowLoopbackApp,
    timeoutMs: OUTBOUND_TIMEOUT_MS,
    fetch: options.fetchImpl,
    now: nowFn,
  });

  if (!sdkResult.ok) {
    if (sdkResult.retryable) {
      return {
        ok: false,
        status: 503,
        error: sdkResult.error,
        retryable: true,
      };
    }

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

    if (sdkResult.error === "claim_restart_required") {
      return {
        ok: false,
        status: 409,
        error: "claim_restart_required",
        retryable: false,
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
      platformClaimId: sdkResult.claimId,
      expiresAt: sdkResult.expiresAt,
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
    claimId: sdkResult.claimId,
    expiresAt: sdkResult.expiresAt,
    redemptionUrl: sdkResult.redemptionUrl,
    profile: sdkResult.profile,
  };
}
