import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as ed25519Sign,
  type KeyObject,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { lifecycleV2SigningInput } from "@atum/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig, { ATUM_EMBEDDED_FRAME_ANCESTORS_CSP } from "../next.config";
import { POST as purgeOriginals } from "@/app/api/privacy/purge-originals/route";
import { POLICY_PAGES } from "@/components/policies";
import { resolveSessionByRawToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { ATUM_LAUNCH_ROUTES } from "@/lib/atum/app-launch";
import {
  APP_LIFECYCLE_V2_PROFILE,
  parseAtumLifecycleEnvelope,
  processAtumLifecycleEvent,
} from "@/lib/atum/lifecycle";
import {
  handlePanelLaunchRequest,
  PANEL_LAUNCH_PROFILE,
  panelLaunchSigningInput,
} from "@/lib/atum/panel-launch";
import {
  ATUM_EMBEDDED_COOKIE_NAME,
  buildAtumPanelCookieHeaders,
  buildClearAtumEmbeddedCookieHeader,
  findLaunchRedemption,
  isEmbeddedPanelCookieHttps,
  mintAtumLaunchSession,
  reserveLaunchRedemption,
  resetAtumLaunchStores,
} from "@/lib/atum/session-mint";
import {
  beginAtumClaimRequest,
  markAtumClaimRequestIssued,
  resetAtumStoreForTest,
} from "@/lib/atum/store";
import { syncAtumBotBindingWithPlatform } from "@/lib/atum-bot";
import { recordBaselineConsent } from "@/lib/consent/service";
import { FORBIDDEN_GUARANTEE_PATTERNS } from "@/lib/copy/nobi-copy";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";

const REPO_ROOT = process.cwd();
const APP_ID = "55555555-5555-4555-8555-555555555555";
const APP_VERSION_ID = "66666666-6666-4666-8666-666666666666";
const BOT_REGISTRATION_ID = "77777777-7777-4777-8777-777777777777";
const INSTALLATION_ID = "88888888-8888-4888-8888-888888888888";
const SUBJECT_ID = "ps_d8m1jfV8olDP7hdz4vw6Kn5Ts0wTfC7zE3o9J0p2QwE";
const ISSUER = "https://api.atumplatform.com";
const AUDIENCE = "https://nobitax.atumplatform.com";
const BOT_TOKEN = "123456789:ABCDEF_nobitax_bot_token_test";

// Curated APP_PANEL_GLYPHS from @atum-platform/app-protocol
const APP_PANEL_GLYPHS = new Set(
  `app-window archive arrow-bend-up-left arrow-circle-down arrow-clockwise
arrow-counter-clockwise arrow-down arrow-left arrow-right arrow-square-out arrow-square-right arrow-u-up-left
arrow-up arrow-up-right arrows-clockwise arrows-in arrows-in-line-vertical arrows-in-simple arrows-left-right
arrows-out arrows-out-simple article asterisk at barbell bell bell-slash binoculars book book-open book-open-text
bookmark-simple books bowl-food box-arrow-up brackets-curly brain briefcase broadcast broom bug buildings
calendar-blank calendar-check camera cards caret-down caret-left caret-right caret-up caret-up-down
chalkboard-teacher chart-bar chart-line chart-line-up chat-circle chat-circle-dots chat-text chats-circle check
check-circle circle clipboard clock clock-counter-clockwise cloud cloud-arrow-down cloud-check cloud-slash code
code-block coins columns command compass cooking-pot copy cpu credit-card cube database desktop device-mobile
diamond dot-outline dots-six-vertical dots-three dots-three-vertical download-simple egg envelope-simple
envelope-simple-open eye eye-slash file file-audio file-code file-csv file-dashed file-doc file-pdf file-ppt
file-text file-xls file-zip files film-slate film-strip fire flag flask floppy-disk folder-open folder-simple
folder-simple-plus folder-simple-user folders game-controller gear gear-six gift git-branch git-diff git-fork
git-pull-request globe globe-simple google-logo graduation-cap graph grid-four hard-drives hash headphones heart
heartbeat house image info intersect key keyboard layout leaf lightbulb lightning link list list-checks
list-numbers lock-simple magnifying-glass magnifying-glass-minus magnifying-glass-plus map-pin map-trifold
markdown-logo megaphone microphone microphone-slash minus minus-square money monitor moon note-pencil notebook
package paint-brush palette paper-plane-right paperclip pause paw-print pen-nib pencil-simple pencil-simple-line
person-simple-run play plug plus plus-square presentation prohibit pulse push-pin push-pin-slash puzzle-piece
question quotes receipt robot rocket rows seal-check share-network shield shield-check shopping-bag
shopping-cart sidebar-simple sign-in sign-out sliders-horizontal smiley sparkle speaker-simple-high
speaker-simple-low speaker-simple-slash square squares-four stack star steering-wheel stop storefront sun table
tag target terminal terminal-window text-aa text-b text-h text-italic text-strikethrough thumbs-down thumbs-up
ticket trash tray tray-arrow-down tree-structure trend-up upload-simple user user-circle user-sound users
warning warning-circle wave-sine wifi-slash wrench x x-circle yin-yang`.split(/\s+/u),
);

const APP_REVIEW_EXCLUDED_GLYPHS = new Set(["gift"]);
const IOS_COMMERCE_ROUTE_IDS = new Set([
  "top-up",
  "topup",
  "purchase",
  "purchases",
  "buy",
  "pricing",
  "plans",
  "upgrade",
  "checkout",
  "billing",
  "payment",
  "payments",
  "subscribe",
  "subscription",
  "wallet",
]);

function isIosCommerceRoute(value: string): boolean {
  return IOS_COMMERCE_ROUTE_IDS.has(value.toLowerCase().replaceAll("_", "-"));
}

// Exact WCAG 2.1 contrast helpers mirroring atum-platform:packages/app-protocol/src/look-pack.ts
function hexChannel(hex: string, offset: number): number {
  return Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
}
function linearize(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}
function relativeLuminance(hex: string): number {
  return (
    0.2126 * linearize(hexChannel(hex, 1)) +
    0.7152 * linearize(hexChannel(hex, 3)) +
    0.0722 * linearize(hexChannel(hex, 5))
  );
}
function contrastRatio(left: string, right: string): number {
  const [bright, dark] = [
    relativeLuminance(left),
    relativeLuminance(right),
  ].sort((a, b) => b - a);
  return (bright! + 0.05) / (dark! + 0.05);
}
function blendHex(fg: string, bg: string, alpha: number): string {
  const parts = [1, 3, 5].map((o) =>
    Math.round(
      Number.parseInt(fg.slice(o, o + 2), 16) * alpha +
        Number.parseInt(bg.slice(o, o + 2), 16) * (1 - alpha),
    ),
  );
  return `#${parts.map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc ^= bytes[i]!;
    for (let k = 0; k < 8; k += 1) {
      crc = (crc & 1) !== 0 ? (0xedb88320 ^ (crc >>> 1)) >>> 0 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface TestKeypair {
  keyId: string;
  privateKey: KeyObject;
  publicKeyB64Url: string;
}

function createEd25519Keypair(keyId: string): TestKeypair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  return {
    keyId,
    privateKey,
    publicKeyB64Url: spki.subarray(spki.length - 32).toString("base64url"),
  };
}

function signPanelLaunchV2(params: {
  keypair: TestKeypair;
  launchId?: string;
  routeId?: string;
  botUserId: number;
  bindingRevision: number;
}) {
  const now = new Date();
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
      route_id: params.routeId ?? "vault",
    },
    surface: "panel" as const,
    embed: { profile: "atum.panel/1" as const, chrome: "host" as const },
    subject: {
      kind: "bot_api" as const,
      bot_id: BOT_REGISTRATION_ID,
      user_id: params.botUserId,
      binding_revision: params.bindingRevision,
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

describe("Atum Integration Readiness — Look Pack, Panel Launch v2, Cookies/CSP & Submission v2 Bundle", () => {
  let repo: MemoryNobitaxRepository;
  let launchKey: TestKeypair;
  let lifecycleKey: TestKeypair;

  function panelEnv(
    overrides: Partial<NodeJS.ProcessEnv> = {},
  ): Partial<NodeJS.ProcessEnv> {
    return {
      NODE_ENV: "production",
      NOBITAX_APP_URL: AUDIENCE,
      NOBITAX_ATUM_PANEL_ENABLED: "true",
      ATUM_PLATFORM_ISSUER: ISSUER,
      ATUM_LAUNCH_AUDIENCE: AUDIENCE,
      ATUM_PLATFORM_APP_ID: APP_ID,
      ATUM_APP_VERSION_ID: APP_VERSION_ID,
      ATUM_LAUNCH_KEY_ID_CURRENT: launchKey.keyId,
      ATUM_LAUNCH_PUBLIC_KEY_CURRENT: launchKey.publicKeyB64Url,
      ATUM_LAUNCH_OTP_LIFETIME_SECONDS: "3600",
      ATUM_BOT_TOKEN: BOT_TOKEN,
      ATUM_BOT_REGISTRATION_ID: BOT_REGISTRATION_ID,
      ATUM_BOT_API_BASE_URL: ISSUER,
      ...overrides,
    };
  }

  async function seedAccount(accountId: string) {
    const account = await repo.createAccount({
      id: accountId,
      email: `${accountId}@nobitax.test`,
      displayName: "Minh Nobitax",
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
        customName: "HKD Minh",
      },
      repo,
    );
    return account;
  }

  beforeEach(() => {
    repo = resetRepository();
    resetAtumLaunchStores(repo);
    resetAtumStoreForTest(repo);
    launchKey = createEd25519Keypair("panel-launch-key-1");
    lifecycleKey = createEd25519Keypair("lifecycle-key-1");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetAtumLaunchStores(repo);
    resetAtumStoreForTest(repo);
  });

  // -------------------------------------------------------------------------
  // 1. Look Pack Contrast, Schema & SVG Canonicalization
  // -------------------------------------------------------------------------
  describe("Look Pack contrast (>= 3.0:1 accent, >= 4.5:1 ink), schema & canonical SVG", () => {
    const lookDir = path.join(REPO_ROOT, "docs/atum-look-pack");
    const pack = JSON.parse(
      readFileSync(path.join(lookDir, "nobitax.submission.json"), "utf8"),
    );
    const svgBytes = readFileSync(
      path.join(lookDir, "nobitax-glasses-lattice-atum.svg"),
    );
    const svgText = svgBytes.toString("utf8");

    it("passes Atum look-pack/1 schema and accent contrast >= 3.0:1 in light and dark modes", () => {
      expect(pack.profile).toBe("atum.look-pack/1");
      expect(Object.keys(pack).sort()).toEqual([
        "accent",
        "chat",
        "name",
        "panel",
        "profile",
        "regions",
        "start_card",
      ]);
      expect(pack.regions).toEqual({});
      expect(pack.accent.light).toMatch(/^#[0-9A-F]{6}$/u);
      expect(pack.accent.dark).toMatch(/^#[0-9A-F]{6}$/u);

      // Light accent vs light chat base AND Atum default light base (#F4F5F7)
      const lightOnChat = contrastRatio(
        pack.accent.light,
        pack.chat.background.light.base,
      );
      const lightOnAtumDefault = contrastRatio(pack.accent.light, "#F4F5F7");
      expect(lightOnChat).toBeGreaterThanOrEqual(3.0);
      expect(lightOnAtumDefault).toBeGreaterThanOrEqual(3.0);

      // Dark accent vs dark chat base
      const darkOnChat = contrastRatio(
        pack.accent.dark,
        pack.chat.background.dark.base,
      );
      expect(darkOnChat).toBeGreaterThanOrEqual(3.0);
    });

    it("passes >= 4.5:1 ink contrast on all chat tokens, start_card, panel.background, panel.chrome, and panel.page_base", () => {
      const { colors, composer, fonts, radii } = pack.chat.tokens;
      expect(contrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.bubble_foreground, colors.owner_bubble)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.bubble_foreground, colors.app_bubble)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(composer.ink, composer.fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(composer.action_ink, composer.action)).toBeGreaterThanOrEqual(4.5);

      const allowedFonts = new Set([
        "system-sans",
        "system-serif",
        "be-vietnam-pro",
        "literata",
      ]);
      expect(allowedFonts.has(fonts.ui)).toBe(true);
      expect(allowedFonts.has(fonts.body)).toBe(true);
      expect(radii).toEqual({
        owner_bubble: "xl-tail-end",
        app_bubble: "xl-tail-start",
        composer: "pill",
      });

      // Tone agreement and worst-pixel blended contrast on every ground
      const grounds: Array<{ name: string; ground: { tone: "light" | "dark"; base: string; layers: Array<{ opacity: number; fit: string; tile_px: number | null }> } }> = [
        { name: "chat.background.light", ground: pack.chat.background.light },
        { name: "chat.background.dark", ground: pack.chat.background.dark },
        { name: "start_card.band", ground: pack.start_card.band },
        { name: "panel.background.light", ground: pack.panel.background.light },
        { name: "panel.chrome.light", ground: pack.panel.chrome.light },
      ];
      for (const { ground } of grounds) {
        const ink = ground.tone === "dark" ? "#FFFFFF" : "#151515";
        expect(contrastRatio(ink, ground.base)).toBeGreaterThanOrEqual(4.5);
        for (const layer of ground.layers) {
          expect(layer.opacity).toBeGreaterThanOrEqual(0.05);
          expect(layer.opacity).toBeLessThanOrEqual(1);
          expect(layer.fit === "tile").toBe(layer.tile_px !== null);
          const blendedWorst = blendHex("#FFFDF7", ground.base, layer.opacity);
          expect(contrastRatio(ink, blendedWorst)).toBeGreaterThanOrEqual(4.5);
        }
      }

      expect(pack.panel.background.dark).toBeNull();
      expect(pack.panel.chrome.light.layers.length).toBeLessThanOrEqual(1);
      expect(pack.panel.chrome.dark).toBeNull();
      expect(pack.panel.page_base).toEqual({ light: "#FBF8F0", dark: null });
    });

    it("stores nobitax-glasses-lattice-atum.svg in Atum's canonical sanitized SVG form", () => {
      // Single-line canonical serialization (no inter-tag newlines/indentation)
      expect(svgText).not.toContain("\n");
      expect(svgText).not.toContain("\r");
      expect(svgText.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svgText.endsWith("</svg>")).toBe(true);
      expect(svgBytes.byteLength).toBeLessThanOrEqual(192 * 1024);
      expect(gzipSync(svgBytes).byteLength).toBeLessThanOrEqual(64 * 1024);
      // No unsafe elements, event handlers, or >1-decimal coordinate precision
      expect(svgText).not.toMatch(/<script|foreignObject|<!DOCTYPE|<!ENTITY|\bhref=|xlink:href|\bon[a-z]+\s*=/iu);
      expect(svgText).not.toMatch(/\d+\.\d{2,}/u);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Panel Launch authorizeLaunch Allow/Deny/Rollback & binding_revision Sync
  // -------------------------------------------------------------------------
  describe("Panel Launch v2 authorizeLaunch & binding_revision sync", () => {
    it("revokes provisional session and emits zero cookies when authorizeLaunch returns false", async () => {
      const account = await seedAccount("acc_panel_deny");
      const botUserId = 910001;
      await repo.upsertBotBinding({
        botPersonId: botUserId,
        accountId: account.id,
        bindingRevision: 2,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });

      const signed = signPanelLaunchV2({
        keypair: launchKey,
        routeId: "vault",
        botUserId,
        bindingRevision: 2,
      });

      let mintedSessionId = "";
      const events: string[] = [];
      const fetchImpl: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/redeemLaunch")) {
          events.push("redeemLaunch");
          return Response.json({
            ok: true,
            result: { outcome: "redeemed", wire: signed.wire },
          });
        }
        if (url.endsWith("/authorizeLaunch")) {
          events.push("authorizeLaunch");
          return Response.json({ ok: true, result: false });
        }
        throw new Error(`Unexpected URL ${url}`);
      };

      const res = await handlePanelLaunchRequest(
        new Request(
          `${AUDIENCE}/atum/launch/panel?code=${randomBytes(32).toString("base64url")}`,
        ),
        {
          repo,
          env: panelEnv(),
          fetchImpl,
          onBeforeActivate: ({ sessionId }) => {
            events.push("provisionalSessionMinted");
            mintedSessionId = sessionId;
          },
        },
      );

      expect(events).toEqual([
        "redeemLaunch",
        "provisionalSessionMinted",
        "authorizeLaunch",
      ]);
      expect(res.status).toBe(409);
      expect(res.headers.get("atum-launch-error")).toBe("unlinked");
      expect(res.headers.getSetCookie()).toHaveLength(0);

      const redemption = await findLaunchRedemption(signed.launchId, repo);
      expect(redemption?.status).toBe("failed");
      expect(redemption?.failureClass).toBe("authorize_refused");

      // Provisional session MUST be revoked
      const sessions = (
        repo as unknown as {
          sessions: Map<string, { id: string; revokedAt: string | null }>;
        }
      ).sessions;
      const session = [...sessions.values()].find((s) => s.id === mintedSessionId);
      expect(session?.revokedAt).not.toBeNull();
    });

    it("revokes provisional session and returns 503 when authorizeLaunch fails or returns 401", async () => {
      const account = await seedAccount("acc_panel_err");
      const botUserId = 910002;
      await repo.upsertBotBinding({
        botPersonId: botUserId,
        accountId: account.id,
        bindingRevision: 1,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });

      for (const mode of ["network_error", "status_401"] as const) {
        const signed = signPanelLaunchV2({
          keypair: launchKey,
          routeId: "account",
          botUserId,
          bindingRevision: 1,
        });
        let mintedSessionId = "";
        const fetchImpl: typeof fetch = async (input) => {
          if (String(input).endsWith("/redeemLaunch")) {
            return Response.json({
              ok: true,
              result: { outcome: "redeemed", wire: signed.wire },
            });
          }
          if (mode === "network_error") {
            throw new Error("socket hang up");
          }
          return new Response("unauthorized", { status: 401 });
        };

        const res = await handlePanelLaunchRequest(
          new Request(
            `${AUDIENCE}/atum/launch/panel?code=${randomBytes(32).toString("base64url")}`,
          ),
          {
            repo,
            env: panelEnv(),
            fetchImpl,
            onBeforeActivate: ({ sessionId }) => {
              mintedSessionId = sessionId;
            },
          },
        );

        expect(res.status).toBe(503);
        expect(res.headers.get("atum-launch-error")).toBe(
          mode === "status_401"
            ? "app_credential_invalid"
            : "temporarily_unavailable",
        );
        expect(res.headers.getSetCookie()).toHaveLength(0);

        const sessions = (
          repo as unknown as {
            sessions: Map<string, { id: string; revokedAt: string | null }>;
          }
        ).sessions;
        const found = [...sessions.values()].find((s) => s.id === mintedSessionId);
        expect(found?.revokedAt).not.toBeNull();
      }
    });

    it("accepts subject.binding_revision === 0 for an active local binding, rejects missing/withdrawn bindings, and rejects non-zero revision mismatch", async () => {
      const account = await seedAccount("acc_panel_rev0");
      const botUserId = 910003;
      await repo.upsertBotBinding({
        botPersonId: botUserId,
        accountId: account.id,
        bindingRevision: 3,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });

      // 1. binding_revision === 0 with active local binding (rev 3) -> succeeds!
      const signedRev0 = signPanelLaunchV2({
        keypair: launchKey,
        routeId: "settings",
        botUserId,
        bindingRevision: 0,
      });
      const url = `${AUDIENCE}/atum/launch/panel?code=${randomBytes(32).toString("base64url")}`;
      const frame = (referer: string) => new Request(url, {
        headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe", referer },
      });
      const blocked = vi.fn();
      const refused = await handlePanelLaunchRequest(
        frame("https://other.atumplatform.com/"), { repo, env: panelEnv(), fetchImpl: blocked },
      );
      expect(refused.status).toBe(400);
      expect(blocked).not.toHaveBeenCalled();
      const resRev0 = await handlePanelLaunchRequest(
        frame("https://account.atumplatform.com/"),
        {
          repo,
          env: panelEnv(),
          fetchImpl: async (input) => {
            if (String(input).endsWith("/redeemLaunch")) {
              return Response.json({
                ok: true,
                result: { outcome: "redeemed", wire: signedRev0.wire },
              });
            }
            return Response.json({ ok: true, result: true });
          },
        },
      );
      expect(resRev0.status).toBe(303);
      expect(resRev0.headers.get("location")).toBe(`${AUDIENCE}/profile/privacy`);
      const setCookies = resRev0.headers.getSetCookie();
      expect(setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))).toContain(
        "SameSite=None; Secure",
      );
      expect(setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))).toContain(
        "HttpOnly",
      );
      expect(setCookies.find((c) => c.startsWith(`${ATUM_EMBEDDED_COOKIE_NAME}=`))).toContain(
        "SameSite=None; Secure",
      );

      // 2. binding_revision === 0 with NO local binding -> 409 not_linked (never shadow account)
      const signedMissing = signPanelLaunchV2({
        keypair: launchKey,
        routeId: "chat",
        botUserId: 919999,
        bindingRevision: 0,
      });
      const resMissing = await handlePanelLaunchRequest(
        new Request(
          `${AUDIENCE}/atum/launch/panel?code=${randomBytes(32).toString("base64url")}`,
        ),
        {
          repo,
          env: panelEnv(),
          fetchImpl: async () =>
            Response.json({
              ok: true,
              result: { outcome: "redeemed", wire: signedMissing.wire },
            }),
        },
      );
      expect(resMissing.status).toBe(409);
      expect(resMissing.headers.get("atum-launch-error")).toBe("not_linked");

      // 3. Non-zero binding_revision mismatch (envelope 2 vs local 3) -> 409 unlinked
      const signedMismatch = signPanelLaunchV2({
        keypair: launchKey,
        routeId: "risk",
        botUserId,
        bindingRevision: 2,
      });
      const resMismatch = await handlePanelLaunchRequest(
        new Request(
          `${AUDIENCE}/atum/launch/panel?code=${randomBytes(32).toString("base64url")}`,
        ),
        {
          repo,
          env: panelEnv(),
          fetchImpl: async () =>
            Response.json({
              ok: true,
              result: { outcome: "redeemed", wire: signedMismatch.wire },
            }),
        },
      );
      expect(resMismatch.status).toBe(409);
      expect(resMismatch.headers.get("atum-launch-error")).toBe("unlinked");
    });

    it.each(["active", "withdrawn"] as const)("syncs only authorized bot identities on claim.redeemed (%s)", async (status) => {
      const account = await seedAccount("acc_sync_1");
      const botUserId = 920001;
      await repo.upsertBotBinding({
        botPersonId: botUserId,
        accountId: account.id,
        bindingRevision: 1,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });

      const attemptId = randomUUID();
      const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        const method = new URL(String(input)).pathname.split("/").pop() ?? "";
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        calls.push({ method, body });
        if (method === "getLinkAttempt") {
          return Response.json({
            ok: true,
            result: {
              attempt_id: attemptId,
              app_version_id: APP_VERSION_ID,
              user_id: botUserId,
              expected_revision: 0,
            },
          });
        }
        if (method === "completeLink") {
          return Response.json({
            ok: true,
            result: {
              profile: "atum.bot-link-completion/1",
              attempt_id: attemptId,
              app_version_id: APP_VERSION_ID,
              user_id: botUserId,
              expected_revision: 0,
              state: "linked",
              bot_id: BOT_REGISTRATION_ID,
              binding_revision: 5,
            },
          });
        }
        if (method === "reportBinding") {
          return Response.json({
            ok: true,
            result: {
              applied: true,
              stale: false,
              duplicate: false,
              binding_revision: 5,
              linked: true,
              link_confirmed: true,
            },
          });
        }
        return new Response("not found", { status: 404 });
      };

      const synced = await syncAtumBotBindingWithPlatform({
        pairwiseUserId: botUserId,
        accountId: account.id,
        state: "linked",
        bindingRevision: 1,
        repo,
        env: panelEnv(),
        fetchImpl,
      });

      expect(synced).toEqual({
        attempted: true,
        completedLink: true,
        reportedBinding: true,
        platformBindingRevision: 5,
      });
      expect(calls.map((c) => c.method)).toEqual([
        "getLinkAttempt",
        "completeLink",
        "reportBinding",
      ]);
      expect(await repo.findBotBinding(botUserId)).toMatchObject({
        bindingRevision: 1, platformBindingRevision: 5,
      });
      if (status === "withdrawn") await repo.withdrawAtumLink(account.id);

      // Lifecycle claim.redeemed also triggers best-effort reportBinding sync
      const begun = await beginAtumClaimRequest(
        {
          accountId: account.id,
          idempotencyKey: randomUUID(),
          attempt: null,
          claimProfile: "atum.claims/1",
          ttlSeconds: 600,
        },
        repo,
      );
      if (begun.state !== "pending") throw new Error("expected pending claim");
      const claimId = randomUUID();
      await markAtumClaimRequestIssued(
        {
          accountId: account.id,
          requestId: begun.request.id,
          platformClaimId: claimId,
          expiresAt: begun.request.expiresAt,
        },
        repo,
      );

      const now = new Date();
      const eventPayload = {
        profile: APP_LIFECYCLE_V2_PROFILE,
        issuer: ISSUER,
        audience: AUDIENCE,
        purpose: "app_lifecycle" as const,
        operation: "claim.redeemed" as const,
        app_id: APP_ID,
        app_version_id: APP_VERSION_ID,
        protocol_version: 0 as const,
        key_id: lifecycleKey.keyId,
        issued_at: now.toISOString(),
        expires_at: new Date(now.getTime() + 60_000).toISOString(),
        event: {
          profile: "atum.claims/1" as const,
          event_id: randomUUID(),
          type: "claim.redeemed" as const,
          occurred_at: now.toISOString(),
          app_id: APP_ID,
          app_version_id: APP_VERSION_ID,
          data: {
            pairwise_subject: SUBJECT_ID,
            installation_id: INSTALLATION_ID,
            external_account_ref_hash: begun.externalAccountRefHash,
            link_epoch: 1,
            claim_id: claimId,
          },
        },
      };
      const payloadBytes = Buffer.from(JSON.stringify(eventPayload), "utf8");
      const sig = ed25519Sign(
        null,
        Buffer.from(lifecycleV2SigningInput(payloadBytes)),
        lifecycleKey.privateKey,
      ).toString("base64url");
      const verified = parseAtumLifecycleEnvelope(
        {
          profile: APP_LIFECYCLE_V2_PROFILE,
          event_id: eventPayload.event.event_id,
          key_id: lifecycleKey.keyId,
          signature: sig,
          payload_base64url: payloadBytes.toString("base64url"),
        },
        {
          issuer: ISSUER,
          audience: AUDIENCE,
          appId: APP_ID,
          appVersionId: APP_VERSION_ID,
          now,
          publicKeys: new Map([[lifecycleKey.keyId, lifecycleKey.publicKeyB64Url]]),
        },
      );

      const lifecycleSyncMethods: string[] = [];
      const lifecycleResult = await processAtumLifecycleEvent(verified, repo, {
        env: panelEnv(),
        fetchImpl: async (input) => {
          const method = new URL(String(input)).pathname.split("/").pop() ?? "";
          lifecycleSyncMethods.push(method);
          if (method === "getLinkAttempt") {
            return Response.json({ ok: true, result: null });
          }
          return Response.json({
            ok: true,
            result: {
              applied: true,
              stale: false,
              duplicate: false,
              binding_revision: 6,
              linked: true,
              link_confirmed: true,
            },
          });
        },
      });
      expect(lifecycleResult).toMatchObject({ outcome: "applied", accountId: account.id });
      if (status === "withdrawn") {
        expect(lifecycleSyncMethods).toEqual([]);
        expect(await repo.findBotBinding(botUserId)).toMatchObject({ status, bindingRevision: 2 });
        return;
      }
      expect(lifecycleSyncMethods).toEqual(["getLinkAttempt", "reportBinding"]);
      expect(await repo.findBotBinding(botUserId)).toMatchObject({
        bindingRevision: 1, platformBindingRevision: 6,
      });

      for (const revision of [0, 1, 6]) {
        const signed = signPanelLaunchV2({
          keypair: launchKey, routeId: "vault", botUserId, bindingRevision: revision,
        });
        const result = await handlePanelLaunchRequest(
          new Request(`${AUDIENCE}/atum/launch/panel?code=${randomBytes(32).toString("base64url")}`),
          {
            repo, env: panelEnv(),
            fetchImpl: async (input) => Response.json({
              ok: true,
              result: String(input).endsWith("/redeemLaunch")
                ? { outcome: "redeemed", wire: signed.wire } : true,
            }),
          },
        );
        expect(result.status).toBe(revision === 6 ? 303 : 409);
      }
    });
  });

  // -------------------------------------------------------------------------
  // 3. Embedded Panel Cookies, CSP frame-ancestors, Cache-Control & Issuer
  // -------------------------------------------------------------------------
  describe("Embedded Panel cookies, CSP frame-ancestors, Cache-Control & ATUM_PLATFORM_ISSUER", () => {
    it("emits SameSite=None; Secure; HttpOnly for HTTPS embedded sessions and SameSite=Lax for local HTTP dev", async () => {
      const httpsEnv = {
        NODE_ENV: "production" as const,
        NOBITAX_APP_URL: "https://nobitax.atumplatform.com",
      };
      expect(isEmbeddedPanelCookieHttps(httpsEnv)).toBe(true);
      const httpsHeaders = buildAtumPanelCookieHeaders("tok_https", 3600, httpsEnv);
      expect(httpsHeaders.cookieHeader).toContain("HttpOnly");
      expect(httpsHeaders.cookieHeader).toContain("SameSite=None; Secure");
      expect(httpsHeaders.embeddedCookieHeader).toContain("SameSite=None; Secure");
      expect(buildClearAtumEmbeddedCookieHeader(httpsEnv)).toContain(
        "SameSite=None; Secure; Max-Age=0",
      );

      const httpDevEnv = {
        NODE_ENV: "development" as const,
        NOBITAX_ENV: "development",
        NOBITAX_APP_URL: "http://localhost:3100",
      };
      expect(isEmbeddedPanelCookieHttps(httpDevEnv)).toBe(false);
      const httpHeaders = buildAtumPanelCookieHeaders("tok_http", 3600, httpDevEnv);
      expect(httpHeaders.cookieHeader).toContain("HttpOnly");
      expect(httpHeaders.cookieHeader).toContain("SameSite=Lax");
      expect(httpHeaders.cookieHeader).not.toContain("Secure");
      expect(httpHeaders.embeddedCookieHeader).toContain("SameSite=Lax");
      expect(httpHeaders.embeddedCookieHeader).not.toContain("Secure");
      expect(buildClearAtumEmbeddedCookieHeader(httpDevEnv)).toContain(
        "SameSite=Lax; Max-Age=0",
      );

      // End-to-end via mintAtumLaunchSession
      const account = await seedAccount("acc_cookie_check");
      const launchId = randomUUID();
      await reserveLaunchRedemption(
        {
          launchId,
          launchMode: "panel",
          accountId: account.id,
          subjectId: "bot_user:123",
          routeId: "vault",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
        repo,
      );
      const minted = await mintAtumLaunchSession({
        accountId: account.id,
        surface: "atum_panel",
        launchId,
        repo,
        env: httpsEnv,
      });
      expect(minted.cookieHeader).toContain("HttpOnly; SameSite=None; Secure");
      expect(minted.embeddedCookieHeader).toContain("SameSite=None; Secure");
      expect(await resolveSessionByRawToken(minted.rawToken, repo)).not.toBeNull();

      const purge = (origin?: string) => purgeOriginals(new Request(
        `${AUDIENCE}/api/privacy/purge-originals`,
        { method: "POST", headers: {
          cookie: `${SESSION_COOKIE_NAME}=${minted.rawToken}`,
          ...(origin ? { origin } : {}),
        } },
      ));
      expect((await purge("https://other.atumplatform.com")).status).toBe(401);
      expect((await purge()).status).toBe(401);
      expect((await purge(AUDIENCE)).status).toBe(200);
    });

    it("configures frame-ancestors CSP on embedded panel routes and Cache-Control: private, no-store on /atum/*", async () => {
      expect(typeof nextConfig.headers).toBe("function");
      const rules = await nextConfig.headers!();
      const bySource = new Map(rules.map((r) => [r.source, r.headers]));

      for (const route of [
        "/chat",
        "/kho-ho-so",
        "/rui-ro",
        "/profile",
        "/atum/launch/panel",
      ]) {
        const headers = bySource.get(route);
        expect(headers, `missing header rule for ${route}`).toBeDefined();
        const csp = headers!.find((h) => h.key === "Content-Security-Policy");
        expect(csp?.value).toBe(ATUM_EMBEDDED_FRAME_ANCESTORS_CSP);
        expect(csp?.value).toBe(
          "frame-ancestors 'self' https://atumplatform.com https://account.atumplatform.com https://api.atumplatform.com",
        );
      }

      const atumHeaders = bySource.get("/atum/:path*")!;
      expect(atumHeaders.find((h) => h.key === "Content-Security-Policy")?.value)
        .toBe("frame-ancestors 'none'");
      const cacheControl = atumHeaders.find((h) => h.key === "Cache-Control");
      expect(cacheControl?.value).toBe("private, no-store");
    });

    it("pins ATUM_PLATFORM_ISSUER to https://api.atumplatform.com in .env.example", () => {
      const envExample = readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
      expect(envExample).toContain(
        "ATUM_PLATFORM_ISSUER=https://api.atumplatform.com",
      );
      expect(envExample).toContain("ATUM_APP_LAUNCH_ISSUER_ORIGIN");
    });
  });

  // -------------------------------------------------------------------------
  // 4. Full deploy/atum-submission/ (`atum.app-submission/2`) Bundle Validation
  // -------------------------------------------------------------------------
  describe("deploy/atum-submission/ (`atum.app-submission/2`) bundle", () => {
    const bundleDir = path.join(REPO_ROOT, "deploy/atum-submission");
    const ORIGIN = "https://nobitax.atumplatform.com";
    const JSON_FILES = [
      "app.json",
      "about.json",
      "surface.json",
      "launch.json",
      "panel.json",
      "manage.json",
    ] as const;

    const readJson = (name: string) =>
      JSON.parse(readFileSync(path.join(bundleDir, name), "utf8"));

    it("contains all required bundle files with valid JSON, trailing newlines, and zero placeholders", () => {
      for (const file of [...JSON_FILES, "inventory.md", "icon.png"]) {
        expect(existsSync(path.join(bundleDir, file)), `missing ${file}`).toBe(
          true,
        );
      }
      for (const file of JSON_FILES) {
        const raw = readFileSync(path.join(bundleDir, file), "utf8");
        expect(raw.endsWith("\n")).toBe(true);
        expect(() => JSON.parse(raw)).not.toThrow();
        expect(raw).not.toMatch(/\{\{[A-Z_]+\}\}/u);
        for (const forbidden of FORBIDDEN_GUARANTEE_PATTERNS) {
          expect(raw).not.toMatch(forbidden);
        }
      }
    });

    it("validates app.json and about.json against atum.app-submission/2 and live policy routes", () => {
      const app = readJson("app.json");
      const about = readJson("about.json");
      const look = JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, "docs/atum-look-pack/nobitax.submission.json"),
          "utf8",
        ),
      );

      expect(Object.keys(app).sort()).toEqual([
        "declared_origin",
        "endpoints",
        "identity",
        "legal",
        "profile",
        "requests",
        "transport",
      ]);
      expect(app.profile).toBe("atum.app-submission/2");
      expect(app.declared_origin).toBe(ORIGIN);
      expect(app.transport).toBe("bot_api");

      expect(app.identity.requested_slug).toMatch(/^[a-z][a-z0-9]{1,31}$/u);
      expect(app.identity.requested_slug).toBe("nobitax");
      expect(app.identity.name).toBe("Nobitax");
      expect(app.identity.name_i18n).toEqual({ vi: "Nobitax", en: "Nobitax" });
      expect(app.identity.accent).toBe(look.accent.light);
      expect(app.identity.icon).toEqual({ file: "icon.png" });

      for (const copy of [
        app.identity.subtitle.vi,
        app.identity.subtitle.en,
        app.identity.description.vi,
        app.identity.description.en,
      ]) {
        expect(copy.length).toBeGreaterThan(0);
        expect(copy.length).toBeLessThanOrEqual(1000);
        expect(copy).toBe(copy.trim().normalize("NFC"));
      }

      // Account-linking endpoints shape
      const endpointPaths = [
        app.endpoints.authorize_path,
        app.endpoints.lifecycle_path,
        app.endpoints.launch_path,
        ...app.endpoints.return_paths,
      ];
      for (const p of endpointPaths) {
        expect(p).toMatch(/^\/[A-Za-z0-9._~/-]{0,254}$/u);
        expect(new URL(p, ORIGIN).href).toBe(`${ORIGIN}${p}`);
      }
      expect(app.endpoints.return_paths.length).toBeGreaterThanOrEqual(1);
      expect(new Set(app.endpoints.return_paths).size).toBe(
        app.endpoints.return_paths.length,
      );

      // Legal URLs exist in POLICY_PAGES and match about.json
      const policySlugs = new Set<string>(POLICY_PAGES.map((p) => p.slug));
      expect(about.website_url).toBe(`${ORIGIN}/`);
      for (const field of ["terms_url", "privacy_url", "support_url"] as const) {
        const url = new URL(app.legal[field]);
        expect(url.origin).toBe(ORIGIN);
        expect(url.href).toBe(app.legal[field]);
        expect(about[field]).toBe(app.legal[field]);
        const slug = url.pathname.replace(/^\/chinh-sach\//u, "");
        expect(policySlugs.has(slug), `unknown policy slug ${slug}`).toBe(true);
      }
    });

    it("validates surface.json, launch.json, panel.json, manage.json, curated glyphs, and inventory.md alignment", () => {
      const app = readJson("app.json");
      const surface = readJson("surface.json");
      const launch = readJson("launch.json");
      const panel = readJson("panel.json");
      const manage = readJson("manage.json");
      const inventory = readFileSync(
        path.join(bundleDir, "inventory.md"),
        "utf8",
      );

      expect(surface).not.toHaveProperty("declared_origin");
      const menuById = new Map<string, { id: string; icon: string; path: string }>(
        surface.panel_menu.map((r: { id: string; icon: string; path: string }) => [r.id, r]),
      );
      const allRoutes = [...surface.panel_menu, ...surface.composer_actions];
      const allRouteIds = new Set(allRoutes.map((r: { id: string }) => r.id));

      // AppLocalPathSchema: clean paths with NO query string, NO fragment, NO dot segments
      const localPathRegex =
        /^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@-]+)*\/?)?$/u;
      for (const route of allRoutes) {
        expect(route.id).toMatch(/^[a-z][a-z0-9_-]{0,63}$/u);
        expect(route.path).toMatch(localPathRegex);
        expect(route.path).not.toContain("?");
        expect(isIosCommerceRoute(route.id)).toBe(false);
        for (const seg of route.path.split("/").filter(Boolean)) {
          expect(isIosCommerceRoute(seg)).toBe(false);
        }
      }

      // Composer actions match panel_menu definitions
      for (const action of surface.composer_actions) {
        expect(action).toEqual(menuById.get(action.id));
      }

      // iOS non-commerce routes cover all declared routes
      expect([...surface.ios_non_commerce_route_ids].sort()).toEqual(
        [...allRouteIds].sort(),
      );

      // Starter chips
      expect(surface.starter_chips.length).toBeGreaterThanOrEqual(1);
      expect(surface.starter_chips.length).toBeLessThanOrEqual(4);
      for (const chip of surface.starter_chips) {
        expect(chip.label.vi.length).toBeLessThanOrEqual(40);
        expect(chip.label.en.length).toBeLessThanOrEqual(40);
        if (chip.action.kind === "route") {
          expect(surface.ios_non_commerce_route_ids).toContain(
            chip.action.route_id,
          );
        } else {
          expect(chip.action.kind).toBe("reply");
          expect(chip.action.text.vi.length).toBeLessThanOrEqual(256);
          expect(chip.action.text.en.length).toBeLessThanOrEqual(256);
        }
      }

      // Curated glyphs & zero App-Review-excluded glyphs
      const glyphs: string[] = [
        ...surface.panel_menu.map((r: { icon: string }) => r.icon),
        ...surface.composer_actions.map((r: { icon: string }) => r.icon),
        ...surface.starter_chips
          .map((c: { icon?: string }) => c.icon)
          .filter((v: string | undefined): v is string => Boolean(v)),
        ...panel.pages.map((p: { glyph: string }) => p.glyph),
      ];
      for (const g of glyphs) {
        expect(APP_PANEL_GLYPHS.has(g), `uncurated glyph ${g}`).toBe(true);
        expect(APP_REVIEW_EXCLUDED_GLYPHS.has(g), `excluded glyph ${g}`).toBe(
          false,
        );
      }

      // launch.json aligns with app.json, surface.json, and runtime ATUM_LAUNCH_ROUTES
      expect(launch.profile).toBe("atum.app-launch/2");
      expect(launch.path).toBe(app.endpoints.launch_path);
      expect(new Set(launch.session_route_ids).size).toBe(
        launch.session_route_ids.length,
      );
      for (const id of launch.session_route_ids) {
        expect(allRouteIds.has(id), `undeclared launch route ${id}`).toBe(true);
        expect(
          Object.hasOwn(ATUM_LAUNCH_ROUTES, id),
          `ATUM_LAUNCH_ROUTES missing ${id}`,
        ).toBe(true);
        expect(ATUM_LAUNCH_ROUTES[id]).toBe(menuById.get(id)?.path);
      }

      // panel.json
      expect(panel.profile).toBe("atum.app-panel/1");
      expect(panel.default_page).not.toBe("chat");
      expect(
        panel.pages.some(
          (p: { route_id: string }) => p.route_id === panel.default_page,
        ),
      ).toBe(true);
      for (const page of panel.pages) {
        const item = menuById.get(page.route_id);
        expect(item).toBeDefined();
        expect(page.glyph).toBe(item!.icon);
        if (page.tag) {
          expect([...page.tag.vi].length).toBeLessThanOrEqual(10);
          expect([...page.tag.en].length).toBeLessThanOrEqual(10);
        }
      }

      // manage.json mirrors surface.manage & requires session-protected menu routes
      expect(manage).toEqual({
        profile: "atum.app-manage/1",
        ...surface.manage,
      });
      expect(manage.account_route_id).not.toBe(manage.settings_route_id);
      for (const roleRouteId of [
        manage.account_route_id,
        manage.settings_route_id,
      ]) {
        expect(menuById.has(roleRouteId)).toBe(true);
        expect(launch.session_route_ids).toContain(roleRouteId);
        expect(roleRouteId).not.toBe("chat");
      }

      // inventory.md covers every declared route and lists held-back commerce routes
      expect(inventory).toContain(
        "| Route ID | Source file | Label | Icon | Path | Required account state | Side effects | Commerce exposure | Atum placement | Verification step |",
      );
      const rows = new Map(
        inventory
          .split("\n")
          .filter((l) => l.startsWith("| `"))
          .map((l) =>
            l
              .slice(1, -1)
              .split("|")
              .map((c) => c.trim().replace(/^`|`$/gu, "")),
          )
          .filter((cells) => cells.length === 10)
          .map((cells) => [cells[0]!, cells]),
      );
      expect([...rows.keys()].sort()).toEqual([...allRouteIds].sort());
      for (const [id, cells] of rows) {
        expect(cells[3]).toBe(menuById.get(id)!.icon);
        expect(cells[4]).toBe(menuById.get(id)!.path);
        expect(cells[5]).toMatch(/linked session/iu);
      }
      expect(inventory).toMatch(/^## Held back and omitted destinations$/mu);
      expect(inventory).toContain("/nap-tin-nhan");
      expect(inventory).toContain("/goi-ho-so");
    });

    it("verifies deploy/atum-submission/icon.png is a valid 512x512 single-frame PNG matching assets/nobitax-logo-squircle.png", () => {
      const iconBytes = readFileSync(path.join(bundleDir, "icon.png"));
      const sourceBytes = readFileSync(
        path.join(REPO_ROOT, "assets/nobitax-logo-squircle.png"),
      );
      expect(iconBytes.equals(sourceBytes)).toBe(true);
      expect(iconBytes.byteLength).toBeLessThanOrEqual(131_072);

      // PNG signature + CRC-32 + IHDR 512x512 + non-animated + IEND at EOF
      expect([...iconBytes.subarray(0, 8)]).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const chunks: Array<{ type: string; data: Buffer }> = [];
      let offset = 8;
      while (offset < iconBytes.byteLength) {
        const len = iconBytes.readUInt32BE(offset);
        const type = iconBytes.toString("ascii", offset + 4, offset + 8);
        const data = iconBytes.subarray(offset + 8, offset + 8 + len);
        const expectedCrc = iconBytes.readUInt32BE(offset + 8 + len);
        expect(
          computeCrc32(iconBytes.subarray(offset + 4, offset + 8 + len)),
        ).toBe(expectedCrc);
        chunks.push({ type, data });
        offset += 12 + len;
      }
      expect(offset).toBe(iconBytes.byteLength);
      expect(chunks[0]!.type).toBe("IHDR");
      expect(chunks[0]!.data.readUInt32BE(0)).toBe(512);
      expect(chunks[0]!.data.readUInt32BE(4)).toBe(512);
      expect(chunks[0]!.data[12]).toBe(0); // non-interlaced
      expect(chunks.some((c) => c.type === "acTL")).toBe(false);
      expect(chunks.some((c) => c.type === "IDAT")).toBe(true);
      expect(chunks.at(-1)!.type).toBe("IEND");
    });
  });
});
