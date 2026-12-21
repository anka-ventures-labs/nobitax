import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_LIFECYCLE_V2_PROFILE,
  lifecycleV2SigningInput,
} from "@atum/protocol";
import { POST as postAccountAtumLink, DELETE as deleteAccountAtumLink } from "@/app/api/account/atum/link/route";
import { GET as getAccountAtumStatus } from "@/app/api/account/atum/status/route";
import { POST as postLinkEvents } from "@/app/api/atum/link-events/route";
import { POST as postLinkAuthorize } from "@/app/api/atum/link/authorize/route";
import { POST as postLinkCancel } from "@/app/api/atum/link/cancel/route";
import { GET as getLinkConsent } from "@/app/api/atum/link/consent/route";
import { POST as postLinkSwitchAccount } from "@/app/api/atum/link/switch-account/route";
import {
  devLoginWithEmail,
  resolveSessionByRawToken,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/session";
import { matchAtumMember } from "@/lib/atum/account-link";
import { issueAtumAccountClaim } from "@/lib/atum/claims";
import {
  mintNativeLinkConsent,
  verifyNativeLinkConsent,
} from "@/lib/atum/native-consent";
import {
  ensureExternalAccountRefHash,
  findActiveIdentityLinkForAccount,
  listAtumLaunchRedemptionsForAccount,
  recordAtumLaunchRedemption,
  resetAtumStoreForTest,
} from "@/lib/atum/store";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";

const TEST_ISSUER = "https://atum.example.test";
const TEST_AUDIENCE = "https://nobitax.example.test";
const TEST_APP_ORIGIN = "https://nobitax.example.test";
const TEST_APP_ID = "11111111-1111-4111-8111-111111111111";
const TEST_APP_VERSION_ID = "22222222-2222-4222-8222-222222222222";
const TEST_PRIOR_APP_VERSION_ID = "33333333-3333-4333-8333-333333333333";
const TEST_LIFECYCLE_BEARER_CURRENT = "atum_lifecycle_bearer_current_secret_32chars";
const TEST_LIFECYCLE_BEARER_PREVIOUS = "atum_lifecycle_bearer_previous_secret_32char";
const TEST_CLAIM_CREDENTIAL = "atum_outbound_claim_create_credential_32chars";
const TEST_CONSENT_SECRET = "nobitax_native_consent_only_secret_at_least_32_chars";

const ENV_KEYS = [
  "NOBITAX_ATUM_CLAIMS_ENABLED",
  "NOBITAX_ATUM_CLAIM_ISSUANCE_PAUSED",
  "NOBITAX_ATUM_CONSENT_SECRET",
  "NOBITAX_ATUM_CLAIM_RETURN_URI",
  "NOBITAX_ATUM_LIFECYCLE_PRIOR_APP_VERSION_IDS",
  "NOBITAX_APP_URL",
  "ATUM_PLATFORM_ISSUER",
  "ATUM_LIFECYCLE_AUDIENCE",
  "ATUM_APP_ID",
  "ATUM_APP_VERSION_ID",
  "ATUM_CLAIM_CREATE_CREDENTIAL",
  "ATUM_LIFECYCLE_TOKEN_CURRENT",
  "ATUM_LIFECYCLE_TOKEN_PREVIOUS",
  "ATUM_LIFECYCLE_KEY_ID_CURRENT",
  "ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT",
  "ATUM_LIFECYCLE_KEY_ID_PREVIOUS",
  "ATUM_LIFECYCLE_PUBLIC_KEY_PREVIOUS",
] as const;

function generateEd25519Keypair(): {
  privateKey: KeyObject;
  rawPublicKeyBase64Url: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  // Ed25519 SPKI DER is 44 bytes: 12-byte ASN.1 header + 32-byte raw public key
  const rawPublicKeyBase64Url = Buffer.from(spki.subarray(-32)).toString(
    "base64url",
  );
  return { privateKey, rawPublicKeyBase64Url };
}

function buildSignedLifecycleEnvelope(params: {
  privateKey: KeyObject;
  keyId: string;
  eventId?: string;
  operation: "claim.redeemed" | "link.unlinked";
  subjectId: string;
  installationId: string;
  externalAccountRefHash: string;
  linkEpoch: number;
  claimId?: string;
  appVersionId?: string;
  audience?: string;
  issuedAtOffsetMs?: number;
  ttlMs?: number;
  tamperSignature?: boolean;
}) {
  const nowMs = Date.now();
  const issuedAt = new Date(nowMs + (params.issuedAtOffsetMs ?? -5_000)).toISOString();
  const expiresAt = new Date(
    Date.parse(issuedAt) + (params.ttlMs ?? 300_000),
  ).toISOString();
  const eventId = params.eventId ?? randomUUID();
  const appVersionId = params.appVersionId ?? TEST_APP_VERSION_ID;

  const event =
    params.operation === "claim.redeemed"
      ? {
          profile: "atum.claims/1" as const,
          event_id: eventId,
          type: "claim.redeemed" as const,
          occurred_at: issuedAt,
          app_id: TEST_APP_ID,
          app_version_id: appVersionId,
          data: {
            claim_id: params.claimId ?? randomUUID(),
            installation_id: params.installationId,
            pairwise_subject: params.subjectId,
            external_account_ref_hash: params.externalAccountRefHash,
            link_epoch: params.linkEpoch,
          },
        }
      : {
          profile: "atum.link/1" as const,
          event_id: eventId,
          type: "link.unlinked" as const,
          occurred_at: issuedAt,
          app_id: TEST_APP_ID,
          app_version_id: appVersionId,
          data: {
            installation_id: params.installationId,
            pairwise_subject: params.subjectId,
            external_account_ref_hash: params.externalAccountRefHash,
            link_epoch: params.linkEpoch,
            reason: "member_disconnected" as const,
            assertions_revoked_at: issuedAt,
            data_disposition: "app_retains" as const,
          },
        };

  const payloadObj = {
    profile: APP_LIFECYCLE_V2_PROFILE,
    issuer: TEST_ISSUER,
    audience: params.audience ?? TEST_AUDIENCE,
    purpose: "app_lifecycle" as const,
    operation: params.operation,
    app_id: TEST_APP_ID,
    app_version_id: appVersionId,
    protocol_version: 0 as const,
    key_id: params.keyId,
    issued_at: issuedAt,
    expires_at: expiresAt,
    event,
  };

  const payloadBytes = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const sigBytes = sign(
    null,
    lifecycleV2SigningInput(payloadBytes),
    params.privateKey,
  );
  if (params.tamperSignature) {
    sigBytes[0] = sigBytes[0] ^ 0xff;
  }

  return {
    profile: APP_LIFECYCLE_V2_PROFILE,
    event_id: eventId,
    key_id: params.keyId,
    signature: sigBytes.toString("base64url"),
    payload_base64url: payloadBytes.toString("base64url"),
  };
}

function makeLifecycleRequest(
  body: string | object,
  options?: {
    bearer?: string | null;
    protocolVersion?: string | null;
  },
): Request {
  const headers = new Headers({ "content-type": "application/json" });
  const bearer =
    options && "bearer" in options
      ? options.bearer
      : TEST_LIFECYCLE_BEARER_CURRENT;
  if (bearer) {
    headers.set("authorization", `Bearer ${bearer}`);
  }
  const version =
    options && "protocolVersion" in options ? options.protocolVersion : "0";
  if (version !== null && version !== undefined) {
    headers.set("atum-protocol-version", version);
  }
  return new Request(`${TEST_APP_ORIGIN}/api/atum/link-events`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("Slice A2 — Atum Claims v2, Ed25519 Lifecycle Receiver, and Account Endpoints", () => {
  let repo: MemoryNobitaxRepository;
  let savedEnv: Record<string, string | undefined>;
  let keyCurrent: ReturnType<typeof generateEd25519Keypair>;
  let keyPrevious: ReturnType<typeof generateEd25519Keypair>;

  beforeEach(() => {
    repo = resetRepository();
    resetAtumStoreForTest(repo);
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }

    keyCurrent = generateEd25519Keypair();
    keyPrevious = generateEd25519Keypair();

    process.env.NOBITAX_ATUM_CLAIMS_ENABLED = "true";
    process.env.NOBITAX_ATUM_CONSENT_SECRET = TEST_CONSENT_SECRET;
    process.env.NOBITAX_APP_URL = TEST_APP_ORIGIN;
    process.env.NOBITAX_ATUM_CLAIM_RETURN_URI = `${TEST_APP_ORIGIN}/atum/lien-ket/hoan-tat`;
    process.env.NOBITAX_ATUM_LIFECYCLE_PRIOR_APP_VERSION_IDS = TEST_PRIOR_APP_VERSION_ID;
    process.env.ATUM_PLATFORM_ISSUER = TEST_ISSUER;
    process.env.ATUM_LIFECYCLE_AUDIENCE = TEST_AUDIENCE;
    process.env.ATUM_APP_ID = TEST_APP_ID;
    process.env.ATUM_APP_VERSION_ID = TEST_APP_VERSION_ID;
    process.env.ATUM_CLAIM_CREATE_CREDENTIAL = TEST_CLAIM_CREDENTIAL;
    process.env.ATUM_LIFECYCLE_TOKEN_CURRENT = TEST_LIFECYCLE_BEARER_CURRENT;
    process.env.ATUM_LIFECYCLE_TOKEN_PREVIOUS = TEST_LIFECYCLE_BEARER_PREVIOUS;
    process.env.ATUM_LIFECYCLE_KEY_ID_CURRENT = "kid_current_1";
    process.env.ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT =
      keyCurrent.rawPublicKeyBase64Url;
    process.env.ATUM_LIFECYCLE_KEY_ID_PREVIOUS = "kid_previous_1";
    process.env.ATUM_LIFECYCLE_PUBLIC_KEY_PREVIOUS =
      keyPrevious.rawPublicKeyBase64Url;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
  });

  describe("POST /api/atum/link-events (Ed25519 atum.app-lifecycle/2)", () => {
    it("enforces fail-closed gate order: 404 disabled -> 401 bearer -> 426 protocol -> 400 body/size -> 503 config -> 401 bad signature", async () => {
      const subjectId = `ps_${randomBytes(32).toString("base64url")}`;
      const installationId = randomUUID();
      const refHash = randomBytes(32).toString("base64url");
      const validEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyCurrent.privateKey,
        keyId: "kid_current_1",
        operation: "claim.redeemed",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 1,
      });

      // 1. Disabled -> 404 (dormant by default)
      delete process.env.NOBITAX_ATUM_CLAIMS_ENABLED;
      const resDisabled = await postLinkEvents(
        makeLifecycleRequest(validEnvelope, { bearer: null, protocolVersion: null }),
      );
      expect(resDisabled.status).toBe(404);
      process.env.NOBITAX_ATUM_CLAIMS_ENABLED = "true";

      // 2. Bad/missing bearer -> 401
      const resNoBearer = await postLinkEvents(
        makeLifecycleRequest(validEnvelope, { bearer: null }),
      );
      expect(resNoBearer.status).toBe(401);
      const resWrongBearer = await postLinkEvents(
        makeLifecycleRequest(validEnvelope, { bearer: "wrong-bearer-token" }),
      );
      expect(resWrongBearer.status).toBe(401);

      // 3. Missing/wrong protocol version -> 426
      const resBadProto = await postLinkEvents(
        makeLifecycleRequest(validEnvelope, { protocolVersion: "1" }),
      );
      expect(resBadProto.status).toBe(426);
      const resMissingProto = await postLinkEvents(
        makeLifecycleRequest(validEnvelope, { protocolVersion: null }),
      );
      expect(resMissingProto.status).toBe(426);

      // 4. Oversized (>32 KiB) and malformed/duplicate-key JSON -> 400
      const oversized = JSON.stringify({ pad: "a".repeat(33_000) });
      const resOversized = await postLinkEvents(makeLifecycleRequest(oversized));
      expect(resOversized.status).toBe(400);

      const dupKeys = '{"a":1,"a":2}';
      const resDupKeys = await postLinkEvents(makeLifecycleRequest(dupKeys));
      expect(resDupKeys.status).toBe(400);

      // 5. Missing receiver config -> 503
      const savedPub = process.env.ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT;
      delete process.env.ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT;
      const resUnconfigured = await postLinkEvents(
        makeLifecycleRequest(validEnvelope),
      );
      expect(resUnconfigured.status).toBe(503);
      process.env.ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT = savedPub;

      // 6. Tampered Ed25519 signature -> 401
      const tamperedEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyCurrent.privateKey,
        keyId: "kid_current_1",
        operation: "claim.redeemed",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 1,
        tamperSignature: true,
      });
      const resTampered = await postLinkEvents(
        makeLifecycleRequest(tamperedEnvelope),
      );
      expect(resTampered.status).toBe(401);

      // Wrong audience -> 401
      const wrongAudEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyCurrent.privateKey,
        keyId: "kid_current_1",
        operation: "claim.redeemed",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 1,
        audience: "https://other.example.test",
      });
      const resWrongAud = await postLinkEvents(
        makeLifecycleRequest(wrongAudEnvelope),
      );
      expect(resWrongAud.status).toBe(401);
    });

    it("applies claim.redeemed, replays identical duplicate, rejects 409 event_id collision, handles link.unlinked with launch-only session revocation and full data retention, and ignores stale epoch", async () => {
      const { account, rawToken: standaloneToken } = await devLoginWithEmail(
        { email: "minh.owner@example.vn", displayName: "Minh" },
        repo,
      );
      const { entity } = await createSelfTaxEntity(
        {
          accountId: account.id,
          entityType: "hkd",
          customName: "HKD Cà Phê Sáng",
          taxYear: 2026,
        },
        repo,
      );

      // Mint a separate Atum launch session & link it in atum_launch_redemptions
      const { rawToken: launchToken, session: launchSession } =
        await devLoginWithEmail(
          { email: "minh.owner@example.vn", surface: "atum_panel" },
          repo,
        );
      const subjectId = `ps_${randomBytes(32).toString("base64url")}`;
      const installationId = randomUUID();
      await recordAtumLaunchRedemption(
        {
          launchId: `lnch_${randomUUID()}`,
          launchMode: "app",
          accountId: account.id,
          subjectId,
          installationId,
          botRegistrationId: null,
          routeId: "chat",
          linkEpoch: 1,
          status: "active",
          failureClass: null,
          sessionId: launchSession.id,
          sessionTokenHash: launchSession.tokenHash,
          reservedAt: new Date().toISOString(),
          activatedAt: new Date().toISOString(),
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
        repo,
      );

      const refHash = await ensureExternalAccountRefHash(account.id, repo);
      expect(refHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(refHash).not.toContain(account.id);
      expect(refHash).not.toContain("minh.owner");

      const redeemEventId = randomUUID();
      const claimId = randomUUID();
      const redeemEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyCurrent.privateKey,
        keyId: "kid_current_1",
        eventId: redeemEventId,
        operation: "claim.redeemed",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 1,
        claimId,
      });

      // 1. Apply claim.redeemed -> 200 applied
      const resApplied = await postLinkEvents(
        makeLifecycleRequest(redeemEnvelope),
      );
      expect(resApplied.status).toBe(200);
      expect(await resApplied.json()).toEqual({
        event_id: redeemEventId,
        outcome: "applied",
      });

      // Verify both v2 identity link AND legacy tables agree
      const activeV2 = await findActiveIdentityLinkForAccount(account.id, repo);
      expect(activeV2?.status).toBe("active");
      expect(activeV2?.linkEpoch).toBe(1);
      const legacyLink = await repo.findActiveAtumLinkByAccount(account.id);
      expect(legacyLink?.atumMemberId).toBe(subjectId);
      const legacySpecialist = await repo.findSpecialistSubject(subjectId);
      expect(legacySpecialist?.accountId).toBe(account.id);
      expect(legacySpecialist?.status).toBe("active");

      // 2. Identical duplicate event -> 200 replayed
      const resReplayed = await postLinkEvents(
        makeLifecycleRequest(redeemEnvelope),
      );
      expect(resReplayed.status).toBe(200);
      expect(await resReplayed.json()).toEqual({
        event_id: redeemEventId,
        outcome: "replayed",
      });

      // 3. Same event_id with different payload bytes -> 409 collision
      const collidingEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyCurrent.privateKey,
        keyId: "kid_current_1",
        eventId: redeemEventId,
        operation: "claim.redeemed",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 2,
        claimId: randomUUID(),
      });
      const resCollision = await postLinkEvents(
        makeLifecycleRequest(collidingEnvelope),
      );
      expect(resCollision.status).toBe(409);
      expect(await resCollision.json()).toEqual({ error: "event_id_collision" });

      // 4. link.unlinked at newer epoch (epoch 2) using prior app version + previous bearer/key rotation -> 200 applied
      const unlinkEventId = randomUUID();
      const unlinkEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyPrevious.privateKey,
        keyId: "kid_previous_1",
        eventId: unlinkEventId,
        operation: "link.unlinked",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 2,
        appVersionId: TEST_PRIOR_APP_VERSION_ID,
      });
      const resUnlinked = await postLinkEvents(
        makeLifecycleRequest(unlinkEnvelope, {
          bearer: TEST_LIFECYCLE_BEARER_PREVIOUS,
        }),
      );
      expect(resUnlinked.status).toBe(200);
      expect(await resUnlinked.json()).toEqual({
        event_id: unlinkEventId,
        outcome: "applied",
      });

      // Link marked unlinked & legacy tables withdrawn
      expect(await findActiveIdentityLinkForAccount(account.id, repo)).toBeNull();
      expect(await repo.findActiveAtumLinkByAccount(account.id)).toBeNull();
      expect((await repo.findSpecialistSubject(subjectId))?.status).toBe(
        "withdrawn",
      );

      // Launch-minted session is REVOKED, standalone web session is UNTOUCHED!
      expect(await resolveSessionByRawToken(launchToken, repo)).toBeNull();
      const standaloneAuth = await resolveSessionByRawToken(
        standaloneToken,
        repo,
      );
      expect(standaloneAuth?.account.id).toBe(account.id);

      const redemptions = await listAtumLaunchRedemptionsForAccount(
        account.id,
        repo,
      );
      expect(redemptions[0]?.status).toBe("revoked");

      // ALL Nobitax user data retained
      const retainedAccount = await repo.findAccountById(account.id);
      expect(retainedAccount?.status).toBe("active");
      const retainedEntities = await repo.listTaxEntities(account.id);
      expect(retainedEntities).toHaveLength(1);
      expect(retainedEntities[0]?.id).toBe(entity.id);

      // 5. Stale epoch (epoch 1 claim.redeemed with brand new event_id) -> 200 replayed without reactivating link!
      const staleEventId = randomUUID();
      const staleEnvelope = buildSignedLifecycleEnvelope({
        privateKey: keyCurrent.privateKey,
        keyId: "kid_current_1",
        eventId: staleEventId,
        operation: "claim.redeemed",
        subjectId,
        installationId,
        externalAccountRefHash: refHash,
        linkEpoch: 1,
      });
      const resStale = await postLinkEvents(
        makeLifecycleRequest(staleEnvelope),
      );
      expect(resStale.status).toBe(200);
      expect(await resStale.json()).toEqual({
        event_id: staleEventId,
        outcome: "replayed",
      });
      expect(await findActiveIdentityLinkForAccount(account.id, repo)).toBeNull();
    });
  });

  describe("GET /api/atum/link/consent & native form POST /api/atum/link/{authorize,switch-account,cancel}", () => {
    it("mints HMAC consent, redirects 303 with fragment URL on valid authorize, rejects tampered/wrong-account consent, and uses stable random ref hash", async () => {
      const { account: alice, rawToken: aliceToken } = await devLoginWithEmail(
        { email: "alice@example.vn", displayName: "Alice" },
        repo,
      );
      const { rawToken: bobToken } = await devLoginWithEmail(
        { email: "bob@example.vn", displayName: "Bob" },
        repo,
      );
      const attempt = randomBytes(32).toString("base64url");

      // Anon -> 401
      const anonConsent = await getLinkConsent(
        new Request(
          `${TEST_APP_ORIGIN}/api/atum/link/consent?attempt=${attempt}&claim_profile=atum.claims/2`,
        ),
      );
      expect(anonConsent.status).toBe(401);

      // Authenticated -> returns server-minted consent
      const consentRes = await getLinkConsent(
        new Request(
          `${TEST_APP_ORIGIN}/api/atum/link/consent?attempt=${attempt}&claim_profile=atum.claims/2`,
          {
            headers: {
              cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(aliceToken)}`,
            },
          },
        ),
      );
      expect(consentRes.status).toBe(200);
      const consentJson = (await consentRes.json()) as {
        ok: boolean;
        claimsEnabled: boolean;
        issuancePaused: boolean;
        alreadyLinked: boolean;
        consent: string | null;
        attemptValid: boolean;
      };
      expect(consentJson.ok).toBe(true);
      expect(consentJson.claimsEnabled).toBe(true);
      expect(consentJson.issuancePaused).toBe(false);
      expect(consentJson.alreadyLinked).toBe(false);
      expect(consentJson.attemptValid).toBe(true);
      expect(consentJson.consent).toBeTruthy();

      // Mock outbound Atum claim create
      const capturedBodies: Record<string, unknown>[] = [];
      const mockClaimToken = randomBytes(32).toString("base64url");
      const mockClaimId = randomUUID();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string | URL, init?: RequestInit) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >;
          capturedBodies.push(parsed);
          return new Response(
            JSON.stringify({
              profile: parsed.profile,
              claim_id: mockClaimId,
              claim_token: mockClaimToken,
              status: "pending",
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              redemption_uri: `${TEST_ISSUER}/link/redeem`,
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          );
        }),
      );

      // Tampered consent rejected (303 back with loi=phien-khong-hop-le, never calls Atum)
      const tamperedBody = new URLSearchParams({
        attempt,
        claim_profile: "atum.claims/2",
        consent: `${consentJson.consent!.slice(0, -2)}AA`,
      });
      const tamperedRes = await postLinkAuthorize(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/authorize`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: TEST_APP_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(aliceToken)}`,
          },
          body: tamperedBody.toString(),
        }),
      );
      expect(tamperedRes.status).toBe(303);
      expect(tamperedRes.headers.get("location")).toContain(
        "loi=phien-khong-hop-le",
      );
      expect(capturedBodies).toHaveLength(0);

      // Wrong account (Bob trying to submit Alice's consent) rejected!
      const wrongAccountBody = new URLSearchParams({
        attempt,
        claim_profile: "atum.claims/2",
        consent: consentJson.consent!,
      });
      const wrongAccountRes = await postLinkAuthorize(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/authorize`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: TEST_APP_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(bobToken)}`,
          },
          body: wrongAccountBody.toString(),
        }),
      );
      expect(wrongAccountRes.status).toBe(303);
      expect(wrongAccountRes.headers.get("location")).toContain(
        "loi=phien-khong-hop-le",
      );
      expect(capturedBodies).toHaveLength(0);

      // Valid Alice form POST -> 303 See Other to fragment URL + sets inflight HttpOnly cookie
      const validBody = new URLSearchParams({
        attempt,
        claim_profile: "atum.claims/2",
        consent: consentJson.consent!,
      });
      const okRes = await postLinkAuthorize(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/authorize`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: TEST_APP_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(aliceToken)}`,
          },
          body: validBody.toString(),
        }),
      );
      expect(okRes.status).toBe(303);
      expect(okRes.headers.get("location")).toBe(
        `${TEST_ISSUER}/link/redeem#${mockClaimToken}`,
      );
      expect(okRes.headers.get("set-cookie")).toContain(
        "nobitax_atum_link_inflight=1",
      );
      expect(okRes.headers.get("set-cookie")).toContain("HttpOnly");
      expect(okRes.headers.get("referrer-policy")).toBe("no-referrer");

      // Outbound body used stable random external_account_ref_hash (never email or accountId)
      expect(capturedBodies).toHaveLength(1);
      const outbound = capturedBodies[0];
      expect(outbound.profile).toBe("atum.claims/2");
      expect(outbound.link_attempt).toBe(attempt);
      expect(outbound.external_account_ref_hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(JSON.stringify(outbound)).not.toContain("alice@example.vn");
      expect(JSON.stringify(outbound)).not.toContain(alice.id);

      const stableRef = await ensureExternalAccountRefHash(alice.id, repo);
      expect(outbound.external_account_ref_hash).toBe(stableRef);

      // Form POST switch-account -> clears session & 303s to /login?next=/atum/lien-ket?...
      const switchRes = await postLinkSwitchAccount(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/switch-account`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: TEST_APP_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(aliceToken)}`,
          },
          body: new URLSearchParams({
            attempt,
            claim_profile: "atum.claims/2",
          }).toString(),
        }),
      );
      expect(switchRes.status).toBe(303);
      const switchLoc = new URL(switchRes.headers.get("location")!);
      expect(switchLoc.pathname).toBe("/login");
      expect(switchLoc.searchParams.get("next")).toBe(
        `/atum/lien-ket?attempt=${attempt}&claim_profile=atum.claims%2F2`,
      );
      expect(await resolveSessionByRawToken(aliceToken, repo)).toBeNull();

      // Form POST cancel -> clears in-flight cookie & 303s to /chat
      const cancelRes = await postLinkCancel(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/cancel`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: TEST_APP_ORIGIN,
          },
          body: new URLSearchParams({ attempt }).toString(),
        }),
      );
      expect(cancelRes.status).toBe(303);
      expect(new URL(cancelRes.headers.get("location")!).pathname).toBe("/chat");
      expect(cancelRes.headers.get("set-cookie")).toContain(
        "nobitax_atum_link_inflight=",
      );
      expect(cancelRes.headers.get("set-cookie")).toContain("Max-Age=0");
    });

    it("enforces consent secret isolation (no fallback to outbound credentials) and rejects bad platform expiry/origin", async () => {
      delete process.env.NOBITAX_ATUM_CONSENT_SECRET;
      const attempt = randomBytes(32).toString("base64url");
      const minted = mintNativeLinkConsent({
        accountId: "acc_test",
        attempt,
        claimProfile: "atum.claims/2",
        idempotencyKey: randomUUID(),
      });
      expect(minted).toBeNull();
      expect(
        verifyNativeLinkConsent("1700000000000.abc.def", {
          accountId: "acc_test",
          attempt,
          claimProfile: "atum.claims/2",
        }),
      ).toBe(false);

      const { account } = await devLoginWithEmail(
        { email: "bounds@example.vn" },
        repo,
      );

      // Platform expiry > 15m + 30s skew -> rejected (409)
      const badExpiryRes = await issueAtumAccountClaim({
        accountId: account.id,
        idempotencyKey: randomUUID(),
        repo,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              profile: "atum.claims/1",
              claim_id: randomUUID(),
              claim_token: randomBytes(32).toString("base64url"),
              status: "pending",
              expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
              redemption_uri: `${TEST_ISSUER}/redeem`,
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
      });
      expect(badExpiryRes.ok).toBe(false);
      if (!badExpiryRes.ok) {
        expect(badExpiryRes.status).toBe(409);
      }

      // Platform redemption_uri on wrong origin -> rejected (409)
      const badOriginRes = await issueAtumAccountClaim({
        accountId: account.id,
        idempotencyKey: randomUUID(),
        repo,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              profile: "atum.claims/1",
              claim_id: randomUUID(),
              claim_token: randomBytes(32).toString("base64url"),
              status: "pending",
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              redemption_uri: "https://evil.example.test/redeem",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
      });
      expect(badOriginRes.ok).toBe(false);
      if (!badOriginRes.ok) {
        expect(badOriginRes.status).toBe(409);
      }
    });
  });

  describe("GET /api/account/atum/status & POST/DELETE /api/account/atum/link", () => {
    it("supports full status -> claim issue -> lifecycle redeem -> DELETE disconnect lifecycle", async () => {
      // Unauthenticated -> 401
      expect(
        (await getAccountAtumStatus(new Request(`${TEST_APP_ORIGIN}/api/account/atum/status`))).status,
      ).toBe(401);
      expect(
        (await deleteAccountAtumLink(new Request(`${TEST_APP_ORIGIN}/api/account/atum/link`, { method: "DELETE" }))).status,
      ).toBe(401);

      const { account, rawToken } = await devLoginWithEmail(
        { email: "status.user@example.vn", displayName: "Lan" },
        repo,
      );
      const authCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`;

      // Disabled POST -> 404 fail closed
      process.env.NOBITAX_ATUM_CLAIMS_ENABLED = "false";
      const disabledPost = await postAccountAtumLink(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/link`, {
          method: "POST",
          headers: {
            cookie: authCookie,
            "idempotency-key": randomUUID(),
          },
        }),
      );
      expect(disabledPost.status).toBe(404);
      process.env.NOBITAX_ATUM_CLAIMS_ENABLED = "true";

      // Initial status -> unlinked
      const status1 = await getAccountAtumStatus(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/status`, {
          headers: { cookie: authCookie },
        }),
      );
      expect(status1.status).toBe(200);
      expect(status1.headers.get("cache-control")).toBe("private, no-store");
      expect(await status1.json()).toEqual({
        ok: true,
        claimsEnabled: true,
        linked: false,
        latestClaimState: null,
        linkEpoch: 0,
        linkedAt: null,
      });

      // POST without Idempotency-Key -> 400
      const noIdem = await postAccountAtumLink(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/link`, {
          method: "POST",
          headers: { cookie: authCookie },
        }),
      );
      expect(noIdem.status).toBe(400);

      // POST with Idempotency-Key -> 200 { ok: true, redirectUrl } + inflight cookie
      const claimId = randomUUID();
      const claimToken = randomBytes(32).toString("base64url");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              profile: "atum.claims/1",
              claim_id: claimId,
              claim_token: claimToken,
              status: "pending",
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              redemption_uri: `${TEST_ISSUER}/redeem`,
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        ),
      );

      const postRes = await postAccountAtumLink(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/link`, {
          method: "POST",
          headers: {
            cookie: authCookie,
            "idempotency-key": randomUUID(),
          },
        }),
      );
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get("set-cookie")).toContain(
        "nobitax_atum_link_inflight=1",
      );
      const postJson = (await postRes.json()) as {
        ok: boolean;
        redirectUrl: string;
      };
      expect(postJson.ok).toBe(true);
      expect(postJson.redirectUrl).toBe(`${TEST_ISSUER}/redeem#${claimToken}`);

      // Status shows latestClaimState === "issued"
      const status2 = await getAccountAtumStatus(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/status`, {
          headers: { cookie: authCookie },
        }),
      );
      const status2Json = (await status2.json()) as {
        linked: boolean;
        latestClaimState: string | null;
      };
      expect(status2Json.linked).toBe(false);
      expect(status2Json.latestClaimState).toBe("issued");

      // Redeem via signed lifecycle event
      const refHash = await ensureExternalAccountRefHash(account.id, repo);
      const subjectId = `ps_${randomBytes(32).toString("base64url")}`;
      const installationId = randomUUID();
      const redeemRes = await postLinkEvents(
        makeLifecycleRequest(
          buildSignedLifecycleEnvelope({
            privateKey: keyCurrent.privateKey,
            keyId: "kid_current_1",
            operation: "claim.redeemed",
            subjectId,
            installationId,
            externalAccountRefHash: refHash,
            linkEpoch: 1,
            claimId,
          }),
        ),
      );
      expect(redeemRes.status).toBe(200);

      // Status shows linked: true, latestClaimState: "redeemed", linkEpoch: 1
      const status3 = await getAccountAtumStatus(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/status`, {
          headers: { cookie: authCookie },
        }),
      );
      const status3Json = (await status3.json()) as {
        linked: boolean;
        latestClaimState: string | null;
        linkEpoch: number;
        linkedAt: string | null;
      };
      expect(status3Json.linked).toBe(true);
      expect(status3Json.latestClaimState).toBe("redeemed");
      expect(status3Json.linkEpoch).toBe(1);
      expect(status3Json.linkedAt).toBeTruthy();

      // DELETE disconnects active link, revokes launch session, retains standalone session
      const { rawToken: launchToken, session: launchSession } =
        await devLoginWithEmail(
          { email: "status.user@example.vn", surface: "atum_panel" },
          repo,
        );
      await recordAtumLaunchRedemption(
        {
          launchId: `lnch_${randomUUID()}`,
          launchMode: "panel",
          accountId: account.id,
          subjectId,
          installationId,
          botRegistrationId: null,
          routeId: "panel",
          linkEpoch: 1,
          status: "active",
          failureClass: null,
          sessionId: launchSession.id,
          sessionTokenHash: launchSession.tokenHash,
          reservedAt: new Date().toISOString(),
          activatedAt: new Date().toISOString(),
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
        repo,
      );

      const delRes = await deleteAccountAtumLink(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/link`, {
          method: "DELETE",
          headers: { cookie: authCookie },
        }),
      );
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toEqual({ ok: true, unlinked: true });
      expect(await resolveSessionByRawToken(launchToken, repo)).toBeNull();
      expect(await resolveSessionByRawToken(rawToken, repo)).not.toBeNull();

      // Status now reflects unlinked
      const status4 = await getAccountAtumStatus(
        new Request(`${TEST_APP_ORIGIN}/api/account/atum/status`, {
          headers: { cookie: authCookie },
        }),
      );
      const status4Json = (await status4.json()) as { linked: boolean };
      expect(status4Json.linked).toBe(false);
    });
  });

  describe("Legacy JSON backward compatibility on /api/atum/link/*", () => {
    it("preserves existing JSON authorize, cancel, and switch-account responses unchanged", async () => {
      const { rawToken } = await devLoginWithEmail(
        { email: "legacy@example.vn", displayName: "Legacy" },
        repo,
      );
      const authCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`;

      const match1 = await matchAtumMember(
        { atumMemberId: "legacy_member_1" },
        repo,
      );
      const authRes = await postLinkAuthorize(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/authorize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: authCookie,
          },
          body: JSON.stringify({
            claimToken: match1.claimToken,
            confirmLocalAccount: true,
          }),
        }),
      );
      expect(authRes.status).toBe(200);
      expect(await authRes.json()).toEqual({
        ok: true,
        claimToken: match1.claimToken,
        status: "authorized",
        localAccountConfirmed: true,
      });

      const match2 = await matchAtumMember(
        { atumMemberId: "legacy_member_2" },
        repo,
      );
      const cancelRes = await postLinkCancel(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/cancel`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: authCookie,
          },
          body: JSON.stringify({ claimToken: match2.claimToken }),
        }),
      );
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({ ok: true, status: "cancelled" });

      const switchRes = await postLinkSwitchAccount(
        new Request(`${TEST_APP_ORIGIN}/api/atum/link/switch-account`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: authCookie,
          },
          body: JSON.stringify({}),
        }),
      );
      expect(switchRes.status).toBe(200);
      expect(await switchRes.json()).toEqual({
        ok: true,
        switched: true,
        nextAction: "sign_in_other_account",
      });
    });
  });
});
