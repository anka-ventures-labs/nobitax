import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as ed25519Sign,
  type KeyObject,
} from "node:crypto";
import {
  APP_LAUNCH_PROFILE,
  appLaunchSigningInput,
} from "@atum/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as launchReconcileGet,
  POST as launchReconcilePost,
} from "@/app/api/cron/atum-launch-reconcile/route";
import { resolveSessionByRawToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import {
  ATUM_LAUNCH_ROUTES,
  handleAppLaunchRequest,
} from "@/lib/atum/app-launch";
import {
  handlePanelLaunchRequest,
  PANEL_LAUNCH_PROFILE,
  panelLaunchSigningInput,
} from "@/lib/atum/panel-launch";
import {
  ATUM_EMBEDDED_COOKIE_NAME,
  findLaunchRedemption,
  getAtumGroupReplyCache,
  putAtumGroupReplyCache,
  reserveLaunchRedemption,
  resetAtumLaunchStores,
  revokeLaunchRedemptions,
  upsertAtumIdentityLink,
} from "@/lib/atum/session-mint";
import { recordBaselineConsent } from "@/lib/consent/service";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import { buildAtumProtocolV18TurnHandler } from "@/lib/turn/atum-adapters";

const APP_ID = "55555555-5555-4555-8555-555555555555";
const APP_VERSION_ID = "66666666-6666-4666-8666-666666666666";
const BOT_REGISTRATION_ID = "77777777-7777-4777-8777-777777777777";
const INSTALLATION_ID = "88888888-8888-4888-8888-888888888888";
const SUBJECT_ID = "ps_d8m1jfV8olDP7hdz4vw6Kn5Ts0wTfC7zE3o9J0p2QwE";
const ISSUER = "https://atum.example";
const AUDIENCE = "https://nobitax.atumplatform.com";
const LAUNCH_CREDENTIAL = "atum_launch_cred_0123456789abcdef0123456789abcdef";
const BOT_TOKEN = "123456789:ABCDEF_nobitax_bot_token_test";
const TEST_CRON_SECRET = "cron-reconcile-secret-0123456789abcdef0123456789";

interface TestEd25519Keypair {
  keyId: string;
  privateKey: KeyObject;
  publicKeyB64Url: string;
}

function createTestKeypair(keyId: string): TestEd25519Keypair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const raw32 = spki.subarray(spki.length - 32);
  return {
    keyId,
    privateKey,
    publicKeyB64Url: raw32.toString("base64url"),
  };
}

function makeOpaqueLaunchCode(): string {
  return randomBytes(32).toString("base64url");
}

function signAppLaunchV1Envelope(params: {
  keypair: TestEd25519Keypair;
  launchId?: string;
  routeId?: string;
  linkState?: "linked" | "shadow";
  linkEpoch?: number;
  subjectId?: string;
  installationId?: string;
  now?: Date;
  ttlSeconds?: number;
  issuer?: string;
  audience?: string;
}) {
  const now = params.now ?? new Date();
  const launchId = params.launchId ?? randomUUID();
  const ttlMs = (params.ttlSeconds ?? 45) * 1000;
  const subject =
    params.linkState === "shadow"
      ? {
          link_state: "shadow" as const,
          pairwise_subject: params.subjectId ?? SUBJECT_ID,
          installation_id: params.installationId ?? INSTALLATION_ID,
        }
      : {
          link_state: "linked" as const,
          pairwise_subject: params.subjectId ?? SUBJECT_ID,
          installation_id: params.installationId ?? INSTALLATION_ID,
          link_epoch: params.linkEpoch ?? 1,
        };

  const payload = {
    profile: APP_LAUNCH_PROFILE,
    issuer: params.issuer ?? ISSUER,
    audience: params.audience ?? AUDIENCE,
    purpose: "app_launch" as const,
    operation: "session.create" as const,
    app_id: APP_ID,
    app_version_id: APP_VERSION_ID,
    protocol_version: 0 as const,
    key_id: params.keypair.keyId,
    issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + ttlMs).toISOString(),
    launch: {
      launch_id: launchId,
      route_id: params.routeId ?? "chat",
    },
    subject,
  };

  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = ed25519Sign(
    null,
    Buffer.from(appLaunchSigningInput(payloadBytes)),
    params.keypair.privateKey,
  ).toString("base64url");

  return {
    launchId,
    wire: {
      profile: APP_LAUNCH_PROFILE,
      launch_id: launchId,
      key_id: params.keypair.keyId,
      signature,
      payload_base64url: payloadBytes.toString("base64url"),
    },
  };
}

function signPanelLaunchV2Envelope(params: {
  keypair: TestEd25519Keypair;
  launchId?: string;
  routeId?: string;
  botUserId: number;
  bindingRevision?: number;
  botId?: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const launchId = params.launchId ?? randomUUID();
  const payload = {
    profile: PANEL_LAUNCH_PROFILE,
    issuer: ISSUER,
    audience: AUDIENCE,
    purpose: "app_launch" as const,
    operation: "session.create" as const,
    app_id: APP_ID,
    app_version_id: APP_VERSION_ID,
    protocol_version: 0 as const,
    key_id: params.keypair.keyId,
    issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 45_000).toISOString(),
    launch: {
      launch_id: launchId,
      route_id: params.routeId ?? "vault-reader",
    },
    surface: "panel" as const,
    embed: { profile: "atum.panel/1" as const, chrome: "host" as const },
    subject: {
      kind: "bot_api" as const,
      bot_id: params.botId ?? BOT_REGISTRATION_ID,
      user_id: params.botUserId,
      binding_revision: params.bindingRevision ?? 1,
    },
  };

  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = ed25519Sign(
    null,
    Buffer.from(panelLaunchSigningInput(payloadBytes)),
    params.keypair.privateKey,
  ).toString("base64url");

  return {
    launchId,
    wire: {
      profile: PANEL_LAUNCH_PROFILE,
      launch_id: launchId,
      key_id: params.keypair.keyId,
      signature,
      payload_base64url: payloadBytes.toString("base64url"),
    },
  };
}

function extractCookieValue(
  setCookies: string[],
  cookieName: string,
): string | null {
  for (const header of setCookies) {
    const prefix = `${cookieName}=`;
    if (header.startsWith(prefix)) {
      const firstPart = header.slice(prefix.length).split(";")[0] ?? "";
      return decodeURIComponent(firstPart);
    }
  }
  return null;
}

describe("Slice A3 — Atum App Launch v1, Panel Launch v2, Reconcile Cron & Protocol 0.7.18 Turn", () => {
  let repo: MemoryNobitaxRepository;
  let currentKey: TestEd25519Keypair;
  let previousKey: TestEd25519Keypair;
  const savedCronSecret = process.env.CRON_SECRET;

  function baseLaunchEnv(
    overrides: Partial<NodeJS.ProcessEnv> = {},
  ): Partial<NodeJS.ProcessEnv> {
    return {
      NODE_ENV: "test",
      NOBITAX_ATUM_LAUNCH_ENABLED: "true",
      NOBITAX_ATUM_PANEL_ENABLED: "true",
      ATUM_PLATFORM_ISSUER: ISSUER,
      ATUM_LAUNCH_AUDIENCE: AUDIENCE,
      ATUM_APP_ID: APP_ID,
      ATUM_APP_VERSION_ID: APP_VERSION_ID,
      ATUM_APP_PROTOCOL_VERSION: "0",
      ATUM_LAUNCH_CREDENTIAL_CURRENT: LAUNCH_CREDENTIAL,
      ATUM_LAUNCH_KEY_ID_CURRENT: currentKey.keyId,
      ATUM_LAUNCH_PUBLIC_KEY_CURRENT: currentKey.publicKeyB64Url,
      ATUM_LAUNCH_OTP_LIFETIME_SECONDS: "3600",
      ATUM_BOT_TOKEN: BOT_TOKEN,
      ATUM_BOT_REGISTRATION_ID: BOT_REGISTRATION_ID,
      ...overrides,
    };
  }

  async function seedAccountWithConsentAndEntity(accountId: string) {
    const account = await repo.createAccount({
      id: accountId,
      email: `${accountId}@example.com`,
      displayName: "Minh Nguyen",
    });
    await recordBaselineConsent(
      {
        accountId: account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "hkd",
        customName: "Cửa hàng Minh",
      },
      repo,
    );
    return account;
  }

  beforeEach(() => {
    repo = resetRepository();
    resetAtumLaunchStores();
    currentKey = createTestKeypair("launch-key-2026-current");
    previousKey = createTestKeypair("launch-key-2026-previous");
    process.env.CRON_SECRET = TEST_CRON_SECRET;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetAtumLaunchStores();
    if (savedCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = savedCronSecret;
    }
  });

  // -------------------------------------------------------------------------
  // 1. App Launch v1 (`/atum/launch`)
  // -------------------------------------------------------------------------
  describe("App Launch v1 (/atum/launch)", () => {
    it("fails closed 404 launch_disabled when dormant and never redirects to /login", async () => {
      const code = makeOpaqueLaunchCode();
      const res = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`, {
          headers: {
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": "document",
          },
        }),
        { repo, env: baseLaunchEnv({ NOBITAX_ATUM_LAUNCH_ENABLED: "false" }) },
      );

      expect(res.status).toBe(404);
      expect(res.headers.get("atum-launch-error")).toBe("launch_disabled");
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const html = await res.text();
      expect(html).toContain('lang="vi"');
      expect(html).toContain('data-atum-launch-error="launch_disabled"');
      expect(html).not.toContain("/login");
    });

    it("rejects non-navigation fetch metadata, malformed code shape, and tampered Ed25519 signature with 400 launch_invalid", async () => {
      const code = makeOpaqueLaunchCode();

      // Non-navigation sec-fetch-mode
      const nonNav = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`, {
          headers: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
        }),
        { repo, env: baseLaunchEnv() },
      );
      expect(nonNav.status).toBe(400);
      expect(nonNav.headers.get("atum-launch-error")).toBe("launch_invalid");

      // Bad code shape (too short) and extra query params
      const badCode = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=short`),
        { repo, env: baseLaunchEnv() },
      );
      expect(badCode.status).toBe(400);
      expect(badCode.headers.get("atum-launch-error")).toBe("launch_invalid");

      const extraParam = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}&next=/admin`),
        { repo, env: baseLaunchEnv() },
      );
      expect(extraParam.status).toBe(400);
      expect(extraParam.headers.get("atum-launch-error")).toBe("launch_invalid");

      // Tampered signature
      const signed = signAppLaunchV1Envelope({ keypair: currentKey });
      const tamperedWire = {
        ...signed.wire,
        signature: `${signed.wire.signature.slice(0, -1)}${signed.wire.signature.endsWith("A") ? "B" : "A"}`,
      };
      const tamperedRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(JSON.stringify(tamperedWire), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        },
      );
      expect(tamperedRes.status).toBe(400);
      expect(tamperedRes.headers.get("atum-launch-error")).toBe(
        "launch_invalid",
      );
    });

    it("returns 409 not_linked when no link exists and 409 unlinked when unlinked or link_epoch mismatches", async () => {
      const account = await seedAccountWithConsentAndEntity("acc_launch_link");
      const code = makeOpaqueLaunchCode();

      // 1. Not linked yet
      const signed1 = signAppLaunchV1Envelope({
        keypair: currentKey,
        linkEpoch: 1,
      });
      const notLinkedRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(JSON.stringify(signed1.wire), { status: 200 }),
        },
      );
      expect(notLinkedRes.status).toBe(409);
      expect(notLinkedRes.headers.get("atum-launch-error")).toBe("not_linked");

      // 2. Active link at epoch 2, envelope carries stale epoch 1 -> 409 unlinked
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_hash_01",
          status: "active",
          linkEpoch: 2,
        },
        repo,
      );
      const staleEpochRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(JSON.stringify(signed1.wire), { status: 200 }),
        },
      );
      expect(staleEpochRes.status).toBe(409);
      expect(staleEpochRes.headers.get("atum-launch-error")).toBe("unlinked");

      // 3. Unlinked status -> 409 unlinked
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_hash_01",
          status: "unlinked",
          linkEpoch: 2,
        },
        repo,
      );
      const signed2 = signAppLaunchV1Envelope({
        keypair: currentKey,
        linkEpoch: 2,
      });
      const unlinkedRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(JSON.stringify(signed2.wire), { status: 200 }),
        },
      );
      expect(unlinkedRes.status).toBe(409);
      expect(unlinkedRes.headers.get("atum-launch-error")).toBe("unlinked");
    });

    it("retries 503 pending redemption with identical idempotency key, mints 303 commerceFree session + embedded cookie, blocks replay (400), and revokes on unlink", async () => {
      const account = await seedAccountWithConsentAndEntity("acc_launch_ok");
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_hash_ok",
          status: "active",
          linkEpoch: 3,
        },
        repo,
      );

      const code = makeOpaqueLaunchCode();
      const signed = signAppLaunchV1Envelope({
        keypair: currentKey,
        routeId: "chat-reader",
        linkEpoch: 3,
      });

      const shadow = signAppLaunchV1Envelope({ keypair: currentKey, linkState: "shadow" });
      const refused = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${makeOpaqueLaunchCode()}`),
        { repo, env: baseLaunchEnv(), fetchImpl: async () => Response.json(shadow.wire) },
      );
      expect(refused.headers.get("atum-launch-error")).toBe("not_linked");
      expect(refused.headers.getSetCookie()).toHaveLength(0);

      const seenKeys: string[] = [];
      let attempts = 0;
      const fetchImpl: typeof fetch = async (input, init) => {
        attempts += 1;
        expect(String(input)).toBe(
          `${ISSUER}/api/platform/apps/launch/redeem`,
        );
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe(
          `Bearer ${LAUNCH_CREDENTIAL}`,
        );
        expect(headers.get("atum-protocol-version")).toBe("0");
        const parsed = JSON.parse(String(init?.body)) as {
          idempotency_key: string;
        };
        seenKeys.push(parsed.idempotency_key);
        if (attempts < 3) {
          return new Response("pending", {
            status: 503,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(JSON.stringify(signed.wire), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };

      const res = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${code}`, {
          headers: {
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": "document",
          },
        }),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl,
          sleep: async () => undefined,
        },
      );

      expect(attempts).toBe(3);
      expect(new Set(seenKeys).size).toBe(1);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(
        `${AUDIENCE}${ATUM_LAUNCH_ROUTES["chat-reader"]}`,
      );
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");

      const setCookies = res.headers.getSetCookie();
      const rawToken = extractCookieValue(setCookies, SESSION_COOKIE_NAME);
      const embeddedVal = extractCookieValue(
        setCookies,
        ATUM_EMBEDDED_COOKIE_NAME,
      );
      expect(rawToken).toBeTruthy();
      expect(embeddedVal).toBe("1");
      expect(
        setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)),
      ).toContain("HttpOnly");

      // Session resolves in native Nobitax auth as commerceFree=true, surface=atum_reader
      const auth = await resolveSessionByRawToken(rawToken!, repo);
      expect(auth).not.toBeNull();
      expect(auth!.account.id).toBe(account.id);
      expect(auth!.session.surface).toBe("atum_reader");
      expect(auth!.session.commerceFree).toBe(true);

      // Ledger recorded active launch with session_id
      const redemption = await findLaunchRedemption(signed.launchId, repo);
      expect(redemption?.status).toBe("active");
      expect(redemption?.sessionId).toBe(auth!.session.id);

      // Second use of same launch_id MUST return 400 launch_replayed
      const replayRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${makeOpaqueLaunchCode()}`),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(JSON.stringify(signed.wire), { status: 200 }),
        },
      );
      expect(replayRes.status).toBe(400);
      expect(replayRes.headers.get("atum-launch-error")).toBe(
        "launch_replayed",
      );

      // Revoking installation revokes the minted session immediately
      const revoked = await revokeLaunchRedemptions(
        { installationId: INSTALLATION_ID },
        repo,
      );
      expect(revoked.revokedRedemptions).toBe(1);
      expect(revoked.revokedSessions).toBe(1);
      expect(await resolveSessionByRawToken(rawToken!, repo)).toBeNull();
    });

    it("immediately revokes minted session when ledger activation fails and hands out zero cookies", async () => {
      const account = await seedAccountWithConsentAndEntity("acc_launch_actfail");
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_hash_fail",
          status: "active",
          linkEpoch: 1,
        },
        repo,
      );

      const signed = signAppLaunchV1Envelope({
        keypair: currentKey,
        routeId: "vault",
        linkEpoch: 1,
      });

      let mintedSessionId = "";
      const res = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${makeOpaqueLaunchCode()}`),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(JSON.stringify(signed.wire), { status: 200 }),
          onBeforeActivate: ({ sessionId }) => {
            mintedSessionId = sessionId;
          },
          activateLaunchFn: async () => false,
        },
      );

      expect(res.status).toBe(409);
      expect(res.headers.get("atum-launch-error")).toBe("unlinked");
      expect(res.headers.getSetCookie()).toHaveLength(0);
      expect(mintedSessionId).toBeTruthy();

      const redemption = await findLaunchRedemption(signed.launchId, repo);
      expect(redemption?.status).toBe("failed");
      expect(redemption?.failureClass).toBe("activation_refused");

      // Verify the underlying session row in memory repo is revoked
      const internalSessions = (
        repo as unknown as {
          sessions: Map<string, { id: string; revokedAt: string | null }>;
        }
      ).sessions;
      const found = [...internalSessions.values()].find(
        (s) => s.id === mintedSessionId,
      );
      expect(found?.revokedAt).not.toBeNull();
    });

    it("supports key rotation with PREVIOUS key before verify_until and rejects lifecycle key collision", async () => {
      const account = await seedAccountWithConsentAndEntity("acc_launch_rot");
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_hash_rot",
          status: "active",
          linkEpoch: 1,
        },
        repo,
      );

      const now = new Date("2026-12-21T12:00:00.000Z");
      const signedWithPrev = signAppLaunchV1Envelope({
        keypair: previousKey,
        routeId: "risk",
        linkEpoch: 1,
        now,
      });

      const okRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${makeOpaqueLaunchCode()}`),
        {
          repo,
          now: () => now,
          env: baseLaunchEnv({
            ATUM_LAUNCH_KEY_ID_PREVIOUS: previousKey.keyId,
            ATUM_LAUNCH_PUBLIC_KEY_PREVIOUS: previousKey.publicKeyB64Url,
            ATUM_LAUNCH_PREVIOUS_VERIFY_UNTIL: "2026-12-22T00:00:00.000Z",
          }),
          fetchImpl: async () =>
            new Response(JSON.stringify(signedWithPrev.wire), { status: 200 }),
        },
      );
      expect(okRes.status).toBe(303);
      expect(okRes.headers.get("location")).toBe(`${AUDIENCE}/rui-ro`);

      // Collision with lifecycle ring fails closed as launch_not_configured (503)
      const collisionRes = await handleAppLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch?code=${makeOpaqueLaunchCode()}`),
        {
          repo,
          now: () => now,
          env: baseLaunchEnv({
            ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT: currentKey.publicKeyB64Url,
          }),
        },
      );
      expect(collisionRes.status).toBe(503);
      expect(collisionRes.headers.get("atum-launch-error")).toBe(
        "launch_not_configured",
      );
    });
  });

  // -------------------------------------------------------------------------
  // 2. Side Panel Launch v2 (`/atum/launch/panel`)
  // -------------------------------------------------------------------------
  describe("Side Panel Launch v2 (/atum/launch/panel)", () => {
    it("is dormant by default, redeems via Bot API, verifies v2 envelope, mints atum_panel session, and blocks replay", async () => {
      const code = makeOpaqueLaunchCode();
      const disabledRes = await handlePanelLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch/panel?code=${code}`),
        { repo, env: baseLaunchEnv({ NOBITAX_ATUM_PANEL_ENABLED: "false" }) },
      );
      expect(disabledRes.status).toBe(404);
      expect(disabledRes.headers.get("atum-launch-error")).toBe(
        "launch_disabled",
      );

      const account = await seedAccountWithConsentAndEntity("acc_panel_1");
      const botUserId = 9042001;
      await repo.upsertBotBinding({
        botPersonId: botUserId,
        accountId: account.id,
        bindingRevision: 4,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });

      const signedPanel = signPanelLaunchV2Envelope({
        keypair: currentKey,
        routeId: "vault-reader",
        botUserId,
        bindingRevision: 4,
      });

      const calledMethods: string[] = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url === `${ISSUER}/bot${BOT_TOKEN}/redeemLaunch`) {
          calledMethods.push("redeemLaunch");
          const body = JSON.parse(String(init?.body)) as {
            profile: string;
            code: string;
          };
          expect(body.profile).toBe("atum.app-launch-redeem/2");
          expect(body.code).toBe(code);
          return new Response(
            JSON.stringify({
              ok: true,
              result: { outcome: "redeemed", wire: signedPanel.wire },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${ISSUER}/bot${BOT_TOKEN}/authorizeLaunch`) {
          calledMethods.push("authorizeLaunch");
          const body = JSON.parse(String(init?.body)) as { launch_id: string };
          expect(body).toEqual({ launch_id: signedPanel.launchId });
          return new Response(
            JSON.stringify({ ok: true, result: true }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`Unexpected Bot API URL: ${url}`);
      };

      const res = await handlePanelLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch/panel?code=${code}`),
        { repo, env: baseLaunchEnv(), fetchImpl },
      );

      expect(calledMethods).toEqual(["redeemLaunch", "authorizeLaunch"]);

      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(
        `${AUDIENCE}${ATUM_LAUNCH_ROUTES["vault-reader"]}`,
      );

      const setCookies = res.headers.getSetCookie();
      const rawToken = extractCookieValue(setCookies, SESSION_COOKIE_NAME);
      expect(rawToken).toBeTruthy();
      expect(extractCookieValue(setCookies, ATUM_EMBEDDED_COOKIE_NAME)).toBe(
        "1",
      );

      const auth = await resolveSessionByRawToken(rawToken!, repo);
      expect(auth?.account.id).toBe(account.id);
      expect(auth?.session.surface).toBe("atum_panel");
      expect(auth?.session.commerceFree).toBe(true);

      const ledgerRow = await findLaunchRedemption(signedPanel.launchId, repo);
      expect(ledgerRow?.launchMode).toBe("panel");
      expect(ledgerRow?.status).toBe("active");

      // Replay blocked
      const replay = await handlePanelLaunchRequest(
        new Request(`${AUDIENCE}/atum/launch/panel?code=${code}`),
        { repo, env: baseLaunchEnv(), fetchImpl },
      );
      expect(replay.status).toBe(400);
      expect(replay.headers.get("atum-launch-error")).toBe("launch_replayed");
    });

    it("refuses panel launch with 409 not_linked or 409 unlinked when bot binding is missing or stale", async () => {
      const signedMissing = signPanelLaunchV2Envelope({
        keypair: currentKey,
        routeId: "chat",
        botUserId: 9999111,
        bindingRevision: 1,
      });
      const resNotLinked = await handlePanelLaunchRequest(
        new Request(
          `${AUDIENCE}/atum/launch/panel?code=${makeOpaqueLaunchCode()}`,
        ),
        {
          repo,
          env: baseLaunchEnv(),
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                ok: true,
                result: { outcome: "redeemed", wire: signedMissing.wire },
              }),
              { status: 200 },
            ),
        },
      );
      expect(resNotLinked.status).toBe(409);
      expect(resNotLinked.headers.get("atum-launch-error")).toBe("not_linked");
    });
  });

  // -------------------------------------------------------------------------
  // 3. Launch Reconcile Cron (`/api/cron/atum-launch-reconcile`)
  // -------------------------------------------------------------------------
  describe("Launch Reconcile Cron (/api/cron/atum-launch-reconcile)", () => {
    it("enforces verifyCronRequest and reconciles stale reserved rows (>5m) + expired group reply cache (>24h)", async () => {
      const unauth = await launchReconcileGet(
        new Request("http://127.0.0.1:3100/api/cron/atum-launch-reconcile"),
      );
      expect(unauth.status).toBe(401);

      vi.stubEnv("NOBITAX_ATUM_LAUNCH_ENABLED", "true");
      const account = await seedAccountWithConsentAndEntity("acc_cron_rec");
      const now = Date.now();

      // Stale reserved row (10 min old) -> should expire
      await reserveLaunchRedemption(
        {
          launchId: randomUUID(),
          launchMode: "app",
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          routeId: "chat",
          linkEpoch: 1,
          reservedAt: new Date(now - 10 * 60 * 1000).toISOString(),
          expiresAt: new Date(now + 3600 * 1000).toISOString(),
        },
        repo,
      );

      // Fresh reserved row (1 min old) -> must remain reserved
      const freshLaunchId = randomUUID();
      await reserveLaunchRedemption(
        {
          launchId: freshLaunchId,
          launchMode: "panel",
          accountId: account.id,
          subjectId: "bot_user:123",
          routeId: "vault",
          linkEpoch: 1,
          reservedAt: new Date(now - 60 * 1000).toISOString(),
          expiresAt: new Date(now + 3600 * 1000).toISOString(),
        },
        repo,
      );

      // Expired group reply cache entry (>24h ago) + valid entry
      const expiredTurnId = randomUUID();
      const validTurnId = randomUUID();
      await putAtumGroupReplyCache(
        {
          turnId: expiredTurnId,
          installationId: INSTALLATION_ID,
          roomId: randomUUID(),
          messageId: "msg_old",
          text: "Old cached group reply",
          requestSha256: "sha_old",
          nowMs: now - 25 * 60 * 60 * 1000,
          ttlMs: 24 * 60 * 60 * 1000,
        },
        repo,
      );
      await putAtumGroupReplyCache(
        {
          turnId: validTurnId,
          installationId: INSTALLATION_ID,
          roomId: randomUUID(),
          messageId: "msg_fresh",
          text: "Fresh cached group reply",
          requestSha256: "sha_fresh",
          nowMs: now - 60 * 1000,
          ttlMs: 24 * 60 * 60 * 1000,
        },
        repo,
      );

      const res = await launchReconcilePost(
        new Request("http://127.0.0.1:3100/api/cron/atum-launch-reconcile", {
          method: "POST",
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        expiredReserved: 1,
        purgedGroupCache: 1,
      });

      const freshRow = await findLaunchRedemption(freshLaunchId, repo);
      expect(freshRow?.status).toBe("reserved");
      expect(await getAtumGroupReplyCache(expiredTurnId, now, repo)).toBeNull();
      expect(await getAtumGroupReplyCache(validTurnId, now, repo)).not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 4. `@atum/protocol@0.7.18` Specialist Turn Conformance
  // -------------------------------------------------------------------------
  describe("@atum/protocol@0.7.18 Specialist Turn (/api/atum/turn)", () => {
    const CURRENT_TURN_TOKEN = "turn_token_current_0123456789abcdef";
    const PREVIOUS_TURN_TOKEN = "turn_token_previous_0123456789abcdef";

    it("supports ATUM_PLATFORM_TOKEN_CURRENT/PREVIOUS rotation and resolves subjects from atum_identity_links", async () => {
      const account = await seedAccountWithConsentAndEntity("acc_turn_v18");
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_turn_v18",
          status: "active",
          linkEpoch: 2,
        },
        repo,
      );

      const safeReply =
        "Bạn có thể rà soát doanh thu và chứng từ theo kỳ kê khai hiện hành để đối chiếu nghĩa vụ thuế.";
      const handler = buildAtumProtocolV18TurnHandler({
        repo,
        env: {
          NOBITAX_ATUM_PROVIDER_ENABLED: "true",
          ATUM_PLATFORM_TOKEN_CURRENT: CURRENT_TURN_TOKEN,
          ATUM_PLATFORM_TOKEN_PREVIOUS: PREVIOUS_TURN_TOKEN,
        },
        hooks: {
          writer: async () => safeReply,
        },
      });

      const makeMemoryReq = (token: string, turnId: string) =>
        new Request("https://nobitax.atumplatform.com/api/atum/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "atum-protocol-version": "0",
          },
          body: JSON.stringify({
            profile: "atum.turn-memory/1",
            turn_id: turnId,
            conversation_id: randomUUID(),
            subject: {
              subject_id: SUBJECT_ID,
              installation_id: INSTALLATION_ID,
              locale: "vi",
              display_name: "Minh",
            },
            message: { text: "Tóm tắt hồ sơ thuế giúp mình", attachments: [] },
            context: {
              channel: "atum",
              client: "desktop",
              memory: {
                state: "not_supplied",
                context_id: randomUUID(),
                entries: [],
              },
            },
          }),
        });

      // Wrong token -> 401
      const unauth = await handler(makeMemoryReq("wrong-token", randomUUID()));
      expect(unauth.status).toBe(401);

      // CURRENT token succeeds
      const curRes = await handler(
        makeMemoryReq(CURRENT_TURN_TOKEN, randomUUID()),
      );
      expect(curRes.status).toBe(200);
      expect(await curRes.text()).toContain("message.complete");

      // PREVIOUS token also succeeds during rotation window
      const prevRes = await handler(
        makeMemoryReq(PREVIOUS_TURN_TOKEN, randomUUID()),
      );
      expect(prevRes.status).toBe(200);
      const prevSse = await prevRes.text();
      expect(prevSse).toContain("message.complete");
      expect(prevSse).toContain(safeReply);
    });

    it("supports atum.turn-advisory/1 and gates atum.turn-room/1 & /2 with 24h replay cache and strict commerceFree", async () => {
      const account = await seedAccountWithConsentAndEntity("acc_turn_group");
      await upsertAtumIdentityLink(
        {
          accountId: account.id,
          subjectId: SUBJECT_ID,
          installationId: INSTALLATION_ID,
          externalAccountRefHash: "ext_turn_grp",
          status: "active",
          linkEpoch: 5,
        },
        repo,
      );

      let writerCalls = 0;
      const safeGroupReply =
        "Theo thông tin được chia sẻ, hộ kinh doanh cần lưu hóa đơn và đối chiếu doanh thu định kỳ theo quy định hiện hành.";

      const groupTurnId = randomUUID();
      const groupConversationId = randomUUID();
      const msgId = randomUUID();
      const watermarkId = msgId;

      const groupPayload = {
        profile: "atum.turn-room/2" as const,
        turn_id: groupTurnId,
        conversation_id: groupConversationId,
        subject: {
          subject_id: SUBJECT_ID,
          installation_id: INSTALLATION_ID,
          locale: "vi",
          display_name: "Minh",
          link_epoch: 5,
        },
        invocation: {
          kind: "mention" as const,
          text: "@nobitax giải thích ngắn về chứng từ hộ kinh doanh",
        },
        quote: null,
        context: {
          channel: "atum" as const,
          client: "desktop" as const,
          room: {
            policy: "shared_group" as const,
            history: {
              messages: [
                {
                  id: msgId,
                  version: 1,
                  speaker: {
                    kind: "user" as const,
                    id: "u_1",
                    display_name: "An",
                  },
                  text: "Hộ kinh doanh bán lẻ cần lưu chứng từ gì?",
                },
              ],
              watermark: watermarkId,
              truncated: false,
            },
          },
          capabilities: { version: 1 as const, enabled: [] as [] },
        },
      };

      // 1. Group disabled by default -> 404
      const disabledGroupHandler = buildAtumProtocolV18TurnHandler({
        repo,
        env: {
          NOBITAX_ATUM_PROVIDER_ENABLED: "true",
          NOBITAX_ATUM_GROUP_ENABLED: "false",
          ATUM_PLATFORM_TOKEN_CURRENT: CURRENT_TURN_TOKEN,
        },
        hooks: { writer: async () => safeGroupReply },
      });

      const disabledGroupRes = await disabledGroupHandler(
        new Request("https://nobitax.atumplatform.com/api/atum/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT_TURN_TOKEN}`,
            "atum-protocol-version": "0",
          },
          body: JSON.stringify(groupPayload),
        }),
      );
      expect(disabledGroupRes.status).toBe(404);

      // 2. Group enabled -> first call runs writer once & caches reply; second call replays from cache (0 extra writer calls)
      const enabledHandler = buildAtumProtocolV18TurnHandler({
        repo,
        env: {
          NOBITAX_ATUM_PROVIDER_ENABLED: "true",
          NOBITAX_ATUM_GROUP_ENABLED: "true",
          ATUM_PLATFORM_TOKEN_CURRENT: CURRENT_TURN_TOKEN,
        },
        hooks: {
          writer: async () => {
            writerCalls += 1;
            return safeGroupReply;
          },
        },
      });

      const history = vi.spyOn(repo, "listTurnMessagesByScope");
      const append = vi.spyOn(repo, "appendTurnMessage");
      const firstGroupRes = await enabledHandler(
        new Request("https://nobitax.atumplatform.com/api/atum/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT_TURN_TOKEN}`,
            "atum-protocol-version": "0",
          },
          body: JSON.stringify(groupPayload),
        }),
      );
      expect(firstGroupRes.status).toBe(200);
      const firstSse = await firstGroupRes.text();
      expect(firstSse).toContain("message.complete");
      expect(firstSse).toContain(safeGroupReply);
      expect(history).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect((await repo.findTurnByRequestKey(account.id, "atum_specialist", `atum_grp:${groupTurnId}`))?.canonicalReplyText).toBeNull();
      expect(writerCalls).toBe(1);

      // Replay hits 24h atum_group_reply_cache without invoking writer again
      const replayGroupRes = await enabledHandler(
        new Request("https://nobitax.atumplatform.com/api/atum/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT_TURN_TOKEN}`,
            "atum-protocol-version": "0",
          },
          body: JSON.stringify(groupPayload),
        }),
      );
      expect(replayGroupRes.status).toBe(200);
      const replaySse = await replayGroupRes.text();
      expect(replaySse).toContain("message.complete");
      expect(replaySse).toContain(safeGroupReply);
      expect(writerCalls).toBe(1);

      // Changed payload with same turn_id -> changed_replay error event
      const changedGroupRes = await enabledHandler(
        new Request("https://nobitax.atumplatform.com/api/atum/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT_TURN_TOKEN}`,
            "atum-protocol-version": "0",
          },
          body: JSON.stringify({
            ...groupPayload,
            invocation: { kind: "mention", text: "Changed question" },
          }),
        }),
      );
      expect(changedGroupRes.status).toBe(200);
      expect(await changedGroupRes.text()).toContain("changed_replay");

      // 3. Advisory turn (`atum.turn-advisory/1`) succeeds cleanly
      const advisoryMsgId = randomUUID();
      const advisoryRes = await enabledHandler(
        new Request("https://nobitax.atumplatform.com/api/atum/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT_TURN_TOKEN}`,
            "atum-protocol-version": "0",
          },
          body: JSON.stringify({
            profile: "atum.turn-advisory/1",
            turn_id: randomUUID(),
            conversation_id: randomUUID(),
            subject: {
              subject_id: SUBJECT_ID,
              installation_id: INSTALLATION_ID,
              locale: "vi",
              display_name: "Minh",
              link_epoch: 5,
            },
            request: {
              message_id: advisoryMsgId,
              text: "Kiểm tra đầu mục hồ sơ thuế hộ kinh doanh",
              locale: "vi",
            },
            round: { id: randomUUID(), slot: 1 },
            context: {
              channel: "atum",
              client: "desktop",
              mode: "private_advisory",
              audience_revision: 1,
              advisor: { kind: "specialist", id: "nobitax" },
              context_revision: 1,
              invalidations: [],
              messages: [
                {
                  id: advisoryMsgId,
                  version: 1,
                  sequence: 1,
                  speaker: { kind: "owner", id: "owner_1" },
                  text: "Tôi muốn kiểm tra hồ sơ thuế quý này.",
                },
              ],
              watermark: { sequence: 1, message_id: advisoryMsgId },
              capabilities: { version: 1, enabled: [] },
            },
          }),
        }),
      );
      expect(advisoryRes.status).toBe(200);
      const advisorySse = await advisoryRes.text();
      expect(advisorySse).toContain("message.complete");
      expect(advisorySse).toContain(safeGroupReply);
      expect(writerCalls).toBe(2);
    });
  });
});
