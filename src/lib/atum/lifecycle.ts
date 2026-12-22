import { createHash, createPublicKey, verify } from "node:crypto";
import {
  APP_LIFECYCLE_V2_PROFILE,
  APP_LIFECYCLE_V2_SIGNING_DOMAIN,
  LifecycleEnvelopeV2PayloadSchema,
  LifecycleEnvelopeV2WireSchema,
  lifecycleV2SigningInput,
  parseLifecycleV2Envelope,
  type ParsedLifecycleV2Envelope,
} from "@atum/protocol";
import { syncAtumBotBindingWithPlatform } from "@/lib/atum-bot/protocol";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import { exactHttpsOrigin } from "./auth";
import {
  applyAtumLifecycleEvent,
  type ApplyLifecycleEventResult,
} from "./store";

export { APP_LIFECYCLE_V2_PROFILE, APP_LIFECYCLE_V2_SIGNING_DOMAIN };

export const MAX_LIFECYCLE_BODY_BYTES = 32_768;

const KEY_ID_PATTERN = /^[!-~]{1,128}$/u;
const RAW_ED25519_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/u;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

class StrictJsonFrameScanner {
  private offset = 0;

  constructor(private readonly text: string) {}

  scan(): void {
    this.value();
    this.space();
    if (this.offset !== this.text.length) {
      throw new SyntaxError("trailing JSON data");
    }
  }

  private space(): void {
    while (/[\t\n\r ]/u.test(this.text[this.offset] ?? "")) {
      this.offset += 1;
    }
  }

  private value(): void {
    this.space();
    const next = this.text[this.offset];
    if (next === "{") return this.object();
    if (next === "[") return this.array();
    if (next === '"') {
      this.string();
      return;
    }
    const literal = /^(?:true|false|null)/u.exec(this.text.slice(this.offset));
    if (literal) {
      this.offset += literal[0].length;
      return;
    }
    const number = /^-?(?:0|[1-9]\d*)/u.exec(this.text.slice(this.offset));
    if (number) {
      this.offset += number[0].length;
      if (/[.eE\d]/u.test(this.text[this.offset] ?? "")) {
        throw new SyntaxError("noncanonical JSON number");
      }
      if (!Number.isSafeInteger(Number(number[0]))) {
        throw new SyntaxError("unsafe JSON integer");
      }
      return;
    }
    throw new SyntaxError("invalid JSON value");
  }

  private object(): void {
    this.offset += 1;
    this.space();
    const keys = new Set<string>();
    if (this.text[this.offset] === "}") {
      this.offset += 1;
      return;
    }
    while (true) {
      this.space();
      const key = this.string();
      if (keys.has(key)) {
        throw new SyntaxError("duplicate JSON object key");
      }
      keys.add(key);
      this.space();
      if (this.text[this.offset] !== ":") {
        throw new SyntaxError("missing colon in JSON object");
      }
      this.offset += 1;
      this.value();
      this.space();
      if (this.text[this.offset] === "}") {
        this.offset += 1;
        return;
      }
      if (this.text[this.offset] !== ",") {
        throw new SyntaxError("missing comma in JSON object");
      }
      this.offset += 1;
    }
  }

  private array(): void {
    this.offset += 1;
    this.space();
    if (this.text[this.offset] === "]") {
      this.offset += 1;
      return;
    }
    while (true) {
      this.value();
      this.space();
      if (this.text[this.offset] === "]") {
        this.offset += 1;
        return;
      }
      if (this.text[this.offset] !== ",") {
        throw new SyntaxError("missing comma in JSON array");
      }
      this.offset += 1;
    }
  }

  private string(): string {
    const start = this.offset;
    if (this.text[this.offset] !== '"') {
      throw new SyntaxError("expected JSON string");
    }
    this.offset += 1;
    while (this.offset < this.text.length) {
      const ch = this.text[this.offset];
      if (ch === '"') {
        this.offset += 1;
        return JSON.parse(this.text.slice(start, this.offset)) as string;
      }
      if (ch === "\\") {
        this.offset += 1;
        if (this.text[this.offset] === "u") {
          this.offset += 4;
        }
      }
      this.offset += 1;
    }
    throw new SyntaxError("unterminated JSON string");
  }
}

/**
 * Strictly parses UTF-8 JSON bytes bounded to `MAX_LIFECYCLE_BODY_BYTES` (32 KiB).
 * Rejects BOM, invalid UTF-8, duplicate object keys, non-canonical/unsafe numbers,
 * and trailing data.
 */
export function parseStrictJsonBytes(
  bytes: Uint8Array,
  maxBytes = MAX_LIFECYCLE_BODY_BYTES,
): unknown {
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new RangeError("JSON payload size out of bounds");
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    throw new SyntaxError("UTF-8 BOM is forbidden");
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  new StrictJsonFrameScanner(text).scan();
  return JSON.parse(text);
}

/**
 * Reads `ATUM_LIFECYCLE_KEY_ID_{CURRENT,PREVIOUS}` and
 * `ATUM_LIFECYCLE_PUBLIC_KEY_{CURRENT,PREVIOUS}`. Throws if any slot is
 * half-configured, malformed, or uses a duplicate key id.
 */
export function lifecyclePublicKeys(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  for (const slot of ["CURRENT", "PREVIOUS"] as const) {
    const id = env[`ATUM_LIFECYCLE_KEY_ID_${slot}`]?.trim();
    const key = env[`ATUM_LIFECYCLE_PUBLIC_KEY_${slot}`]?.trim();
    if (Boolean(id) !== Boolean(key)) {
      throw new Error(`incomplete lifecycle key slot ${slot}`);
    }
    if (id && key) {
      if (
        !KEY_ID_PATTERN.test(id) ||
        !RAW_ED25519_PUBLIC_KEY_PATTERN.test(key) ||
        Buffer.from(key, "base64url").toString("base64url") !== key ||
        [env.ATUM_LAUNCH_PUBLIC_KEY_CURRENT, env.ATUM_LAUNCH_PUBLIC_KEY_PREVIOUS]
          .some((launch) => launch?.trim() === key)
      ) {
        throw new Error(`invalid lifecycle key slot ${slot}`);
      }
      if (keys.has(id)) {
        throw new Error("duplicate lifecycle key id");
      }
      keys.set(id, key);
    }
  }
  return keys;
}

export function verifyEd25519Signature(
  signingInput: Uint8Array,
  signature: string,
  keyId: string,
  publicKeys: ReadonlyMap<string, string>,
): boolean {
  const raw = publicKeys.get(keyId);
  if (
    !raw ||
    !RAW_ED25519_PUBLIC_KEY_PATTERN.test(raw) ||
    !SIGNATURE_PATTERN.test(signature) ||
    Buffer.from(signature, "base64url").toString("base64url") !== signature
  ) {
    return false;
  }
  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw, "base64url")]),
      format: "der",
      type: "spki",
    });
    return verify(
      null,
      signingInput,
      publicKey,
      Buffer.from(signature, "base64url"),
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
  publicKeys: ReadonlyMap<string, string>;
}

export type VerifiedAtumLifecycleEnvelope = ParsedLifecycleV2Envelope & {
  payloadBytes: Uint8Array;
  payloadSha256: string;
};

function decodeCanonicalBase64url(value: string): Uint8Array {
  const bytes = Buffer.from(value, "base64url");
  if (
    bytes.byteLength < 1 ||
    bytes.byteLength > 16_384 ||
    bytes.toString("base64url") !== value
  ) {
    throw new Error("invalid lifecycle payload base64url");
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Verifies an `atum.app-lifecycle/2` envelope using `@atum/protocol` 0.7.18's
 * canonical wire/payload schemas and Ed25519 signing input, supporting
 * `priorUnlinkVersions` exclusively for `link.unlinked` events.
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

  // Validate wire structure and verify Ed25519 signature over frozen bytes first.
  const wire = LifecycleEnvelopeV2WireSchema.parse(input);
  const payloadBytes = decodeCanonicalBase64url(wire.payload_base64url);
  const verifyFn = (
    signingInput: Uint8Array,
    signature: string,
    keyId: string,
  ): boolean =>
    verifyEd25519Signature(signingInput, signature, keyId, expected.publicKeys);

  if (!verifyFn(lifecycleV2SigningInput(payloadBytes), wire.signature, wire.key_id)) {
    throw new Error("lifecycle v2 signature verification failed");
  }

  const payload = LifecycleEnvelopeV2PayloadSchema.parse(
    parseStrictJsonBytes(payloadBytes, 16_384),
  );

  let effectiveAppVersionId = expected.appVersionId;
  if (
    payload.operation === "link.unlinked" &&
    payload.app_version_id !== expected.appVersionId &&
    expected.priorUnlinkVersions?.includes(payload.app_version_id)
  ) {
    effectiveAppVersionId = payload.app_version_id;
  }

  const parsed = parseLifecycleV2Envelope(input, {
    issuer: expected.issuer,
    audience: expected.audience,
    appId: expected.appId,
    appVersionId: effectiveAppVersionId,
    now: expected.now,
    verify: verifyFn,
  });

  return {
    ...parsed,
    payloadBytes,
    payloadSha256: createHash("sha256").update(payloadBytes).digest("hex"),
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
      let effectiveRevision = botBinding.bindingRevision;
      if (
        payload.operation === "claim.redeemed" &&
        botBinding.status !== "active"
      ) {
        effectiveRevision = Math.max(botBinding.bindingRevision + 1, data.link_epoch);
        await repo
          .upsertBotBinding({
            ...botBinding,
            status: "active",
            bindingRevision: effectiveRevision,
            updatedAt: new Date().toISOString(),
          })
          .catch(() => undefined);
      }
      await syncAtumBotBindingWithPlatform({
        pairwiseUserId: botBinding.botPersonId,
        accountId: applied.accountId,
        state: targetState,
        bindingRevision: effectiveRevision,
        repo,
        env: options?.env,
        fetchImpl: options?.fetchImpl,
      }).catch(() => undefined);
    }
  }

  return applied;
}
