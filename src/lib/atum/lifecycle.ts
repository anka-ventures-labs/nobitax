import {
  APP_LIFECYCLE_V2_PROFILE,
  APP_LIFECYCLE_V2_SIGNING_DOMAIN,
  MAX_LIFECYCLE_BODY_BYTES,
  loadEd25519KeyRing,
  loadEd25519KeyRingFromEnv,
  parsePreservedJsonFrame,
  verifyEd25519Signature as verifySdkEd25519Signature,
  verifyLifecycleV2Envelope,
  type Ed25519KeyRing,
  type VerifiedLifecycleV2Envelope,
} from "@anka-ventures/expert-atum/lifecycle";
import { syncAtumBotBindingWithPlatform } from "@/lib/atum-bot/protocol";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import { exactHttpsOrigin } from "./auth";
import {
  applyAtumLifecycleEvent,
  type ApplyLifecycleEventResult,
} from "./store";

export {
  APP_LIFECYCLE_V2_PROFILE,
  APP_LIFECYCLE_V2_SIGNING_DOMAIN,
  MAX_LIFECYCLE_BODY_BYTES,
};
export type { Ed25519KeyRing };

/**
 * Strictly parses UTF-8 JSON bytes bounded to `MAX_LIFECYCLE_BODY_BYTES` (32 KiB).
 * Rejects BOM, invalid UTF-8, duplicate object keys, non-canonical/unsafe numbers,
 * and trailing data via `@anka-ventures/expert-atum/lifecycle`.
 */
export function parseStrictJsonBytes(
  bytes: Uint8Array,
  maxBytes = MAX_LIFECYCLE_BODY_BYTES,
): unknown {
  return parsePreservedJsonFrame(bytes, maxBytes);
}

/**
 * Reads `ATUM_LIFECYCLE_KEY_ID_{CURRENT,PREVIOUS}` and
 * `ATUM_LIFECYCLE_PUBLIC_KEY_{CURRENT,PREVIOUS}`. Throws if any slot is
 * half-configured, malformed, duplicates a key id, or collides with launch keys.
 */
export function lifecyclePublicKeys(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): Ed25519KeyRing {
  const ring = loadEd25519KeyRingFromEnv(env, {
    prefix: "ATUM_LIFECYCLE",
    ringName: "lifecycle",
  });
  const launchRawKeys = new Set(
    [
      env.ATUM_LAUNCH_PUBLIC_KEY_CURRENT?.trim(),
      env.ATUM_LAUNCH_PUBLIC_KEY_PREVIOUS?.trim(),
    ].filter((v): v is string => Boolean(v)),
  );
  for (const entry of ring.values()) {
    if (launchRawKeys.has(entry.publicKeyBase64url)) {
      throw new Error("lifecycle key collides with launch ring");
    }
  }
  return ring;
}

function normalizeLifecycleKeyRing(
  publicKeys: Ed25519KeyRing | ReadonlyMap<string, string>,
): Ed25519KeyRing {
  const first = publicKeys.values().next().value;
  if (typeof first === "string") {
    return loadEd25519KeyRing(
      Object.fromEntries(publicKeys as ReadonlyMap<string, string>),
      { ringName: "lifecycle" },
    );
  }
  return publicKeys as Ed25519KeyRing;
}

export function verifyEd25519Signature(
  signingInput: Uint8Array,
  signature: string,
  keyId: string,
  publicKeys: Ed25519KeyRing | ReadonlyMap<string, string>,
): boolean {
  try {
    return verifySdkEd25519Signature(
      signingInput,
      signature,
      keyId,
      normalizeLifecycleKeyRing(publicKeys),
    );
  } catch {
    return false;
  }
}

export interface AtumLifecycleExpectations {
  issuer: string;
  audience: string;
  appId: string;
  appVersionId: string;
  priorUnlinkVersions?: readonly string[];
  now: Date;
  publicKeys: Ed25519KeyRing | ReadonlyMap<string, string>;
}

export interface VerifiedAtumLifecycleEnvelope
  extends VerifiedLifecycleV2Envelope {
  event_id: string;
  key_id: string;
  payloadBytes: Uint8Array;
}

/**
 * Verifies an `atum.app-lifecycle/2` envelope via `@anka-ventures/expert-atum/lifecycle`
 * (Ed25519 verification before JSON parse, strict preserved JSON, and
 * `priorUnlinkVersions` exclusively for `link.unlinked` events).
 */
export function parseAtumLifecycleEnvelope(
  input: unknown,
  expected: AtumLifecycleExpectations,
): VerifiedAtumLifecycleEnvelope {
  if (
    !exactHttpsOrigin(expected.issuer) ||
    !exactHttpsOrigin(expected.audience)
  ) {
    throw new Error("lifecycle expectations require exact HTTPS origins");
  }

  const verified = verifyLifecycleV2Envelope(input, {
    issuer: expected.issuer,
    audience: expected.audience,
    appId: expected.appId,
    appVersionId: expected.appVersionId,
    priorUnlinkVersions: expected.priorUnlinkVersions,
    publicKeys: normalizeLifecycleKeyRing(expected.publicKeys),
    now: expected.now,
  });

  return {
    ...verified,
    event_id: verified.wire.event_id,
    key_id: verified.keyId,
    payloadBytes: new Uint8Array(Buffer.from(verified.payloadUtf8, "utf8")),
  };
}

export interface ProcessAtumLifecycleOptions {
  fetchImpl?: typeof fetch;
  env?: Partial<NodeJS.ProcessEnv>;
}

export async function processAtumLifecycleEvent(
  verified: VerifiedAtumLifecycleEnvelope,
  repo: NobitaxRepository = getRepository(),
  options?: ProcessAtumLifecycleOptions,
): Promise<ApplyLifecycleEventResult> {
  const { payload, payloadSha256 } = verified;
  const data = payload.event.data;
  const platformClaimId =
    payload.operation === "claim.redeemed" ? payload.event.data.claim_id : null;

  const applied = await applyAtumLifecycleEvent(
    {
      eventId: payload.event.event_id,
      eventType: payload.operation,
      payloadSha256,
      subjectId: data.pairwise_subject,
      installationId: data.installation_id,
      externalAccountRefHash: data.external_account_ref_hash,
      linkEpoch: data.link_epoch,
      platformClaimId,
    },
    repo,
  );

  // Best-effort Bot API 1.6 binding sync when lifecycle updates an account that
  // also holds a Bot API binding (so platform/local binding_revision stay synced).
  if (applied.outcome === "applied" && applied.accountId) {
    const botBinding = await repo
      .findBotBindingByAccount(applied.accountId)
      .catch(() => null);
    if (botBinding) {
      const targetState =
        payload.operation === "claim.redeemed" ? "linked" : "unlinked";
      // A claim identifies a specialist subject, never a numeric Bot API
      // person. Only explicit bot-link confirmation may restore bot access.
      if ((botBinding.status === "active") !== (targetState === "linked")) {
        return applied;
      }
      await syncAtumBotBindingWithPlatform({
        pairwiseUserId: botBinding.botPersonId,
        accountId: applied.accountId,
        state: targetState,
        bindingRevision: botBinding.bindingRevision,
        repo,
        env: options?.env,
        fetchImpl: options?.fetchImpl,
      }).catch(() => undefined);
    }
  }

  return applied;
}
