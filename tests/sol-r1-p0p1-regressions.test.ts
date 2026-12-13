import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool, PoolClient, QueryResult } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as atumBotWebhookPost } from "@/app/api/atum/bot/webhook/route";
import { POST as atumClaimsRedeemedPost } from "@/app/api/atum/claims/redeemed/route";
import { POST as atumMatchPost } from "@/app/api/atum/match/route";
import { POST as devLoginPost } from "@/app/api/auth/dev-login/route";
import { POST as chatPost } from "@/app/api/chat/route";
import { POST as processPrivacyRequestPost } from "@/app/api/privacy/requests/[id]/process/route";
import { PUT as directUploadPut } from "@/app/api/vault/uploads/direct/route";
import { POST as uploadSlotPost } from "@/app/api/vault/uploads/route";
import {
  authorizeAtumLink,
  matchAtumMember,
  redeemAtumLinkClaim,
  withdrawAtumAccountLink,
} from "@/lib/atum/account-link";
import { devLoginWithEmail } from "@/lib/auth/session";
import { computeHmacSha256Hex } from "@/lib/auth/verify";
import { resetCommerceStore, resetMessageLedger } from "@/lib/commerce";
import {
  recordBaselineConsent,
  recordScopedDocumentConsent,
  recordSingleBaselinePurposeChange,
} from "@/lib/consent/service";
import {
  ConsentFenceError,
  MemoryNobitaxRepository,
  PgNobitaxRepository,
  resetRepository,
  UniqueConstraintError,
} from "@/lib/db";
import { resetDeliverablesStore } from "@/lib/deliverables";
import { createSelfTaxEntity, switchActiveEntity } from "@/lib/entities/vault";
import { resetNobiState } from "@/lib/nobi";
import {
  executeFullErasureSweep,
  openPrivacyRequest,
  purgeOriginalVaultFiles,
} from "@/lib/privacy/rights";
import {
  LocalFsStorageAdapter,
  resetStorageAdapter,
  resolveStorageSigningKey,
  setStorageAdapter,
  type VaultStorageAdapter,
} from "@/lib/storage";
import {
  buildAtumSpecialistTurnHandler,
  handleAtumBotUpdate,
} from "@/lib/turn/atum-adapters";
import {
  executePrivateVerifiedTurn,
  type WriterContextPayload,
} from "@/lib/turn/executor";
import { verifyDraftPrivately } from "@/lib/turn/gate";

const REPO_ROOT = process.cwd();

describe("Codex Sol R1 — All 9 P0/P1 Blocker Regressions", () => {
  let repo: MemoryNobitaxRepository;
  let tempVaultDir: string;
  let storage: LocalFsStorageAdapter;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined) {
    if (!(key in savedEnv)) {
      savedEnv[key] = process.env[key];
    }
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  beforeEach(() => {
    repo = resetRepository();
    resetNobiState();
    resetCommerceStore();
    resetMessageLedger();
    resetDeliverablesStore();
    setEnv("NOBITAX_OFFLINE_MODE", "1");
    setEnv("OPENROUTER_API_KEY", undefined);

    tempVaultDir = mkdtempSync(path.join(os.tmpdir(), "nobitax-sol-r1-"));
    storage = new LocalFsStorageAdapter({
      rootDir: tempVaultDir,
      hmacSecret: "sol-r1-test-signing-key",
    });
    setStorageAdapter(storage);
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    for (const key of Object.keys(savedEnv)) {
      delete savedEnv[key];
    }
    resetStorageAdapter();
    try {
      chmodSync(tempVaultDir, 0o700);
    } catch {
      // ignore
    }
    rmSync(tempVaultDir, { recursive: true, force: true });
  });

  async function setupAccountWithConsentAndEntity(
    email: string,
    entityName = "HKD Test",
  ) {
    const login = await devLoginWithEmail(
      { email, displayName: email.split("@")[0] },
      repo,
    );
    await recordBaselineConsent(
      {
        accountId: login.account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    const { entity } = await createSelfTaxEntity(
      {
        accountId: login.account.id,
        entityType: "hkd",
        customName: entityName,
        taxYear: 2026,
        activate: true,
      },
      repo,
    );
    return { ...login, entity };
  }

  // -------------------------------------------------------------------------
  // P0.1 — Replay crosses privacy boundaries
  // -------------------------------------------------------------------------
  it("P0.1: scopes turn replay to (account_id, surface, request_key), rejects fingerprint/entity/consent mismatches with 409/403, and omits text on blocked HTTP delivery", async () => {
    const mig004 = readFileSync(
      path.join(REPO_ROOT, "database/migrations/004_turns_and_legal.sql"),
      "utf8",
    );
    expect(mig004).toContain("UNIQUE (account_id, surface, request_key)");
    expect(mig004).toContain("UNIQUE (account_id, request_key)");

    const userA = await setupAccountWithConsentAndEntity(
      "userA@nobitax.test",
      "HKD User A",
    );
    const userB = await setupAccountWithConsentAndEntity(
      "userB@nobitax.test",
      "HKD User B",
    );

    const sharedKey = "req_shared_idempotency_key";

    // Account A runs turn with sharedKey
    const resA = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userA.rawToken}`,
        },
        body: JSON.stringify({
          message: "So sánh thuế TNCN lương 40 triệu năm 2025 và 2026",
          requestKey: sharedKey,
        }),
      }),
    );
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as { turnId: string; text: string; replayed: boolean };
    expect(bodyA.replayed).toBe(false);

    // Account B uses the EXACT SAME requestKey -> MUST NOT receive Account A's reply!
    const resB = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userB.rawToken}`,
        },
        body: JSON.stringify({
          message: "Nộp trễ tờ khai Q3 12 ngày, tiền thuế 10 triệu thì bị phạt bao nhiêu?",
          requestKey: sharedKey,
        }),
      }),
    );
    expect(resB.status).toBe(200);
    const bodyB = (await resB.json()) as { turnId: string; text: string; replayed: boolean };
    expect(bodyB.replayed).toBe(false);
    expect(bodyB.turnId).not.toBe(bodyA.turnId);
    expect(bodyB.text).not.toBe(bodyA.text);

    // Same account A reusing sharedKey with DIFFERENT message -> 409 input_fingerprint_mismatch!
    const mismatchRes = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userA.rawToken}`,
        },
        body: JSON.stringify({
          message: "Câu hỏi hoàn toàn khác với cùng requestKey",
          requestKey: sharedKey,
        }),
      }),
    );
    expect(mismatchRes.status).toBe(409);
    const mismatchJson = (await mismatchRes.json()) as { error: string; text?: string };
    expect(mismatchJson.error).toBe("input_fingerprint_mismatch");
    expect(mismatchJson.text).toBeUndefined();

    // Switching entity bumps entity_revision -> replaying sharedKey fails 409 input_fingerprint_mismatch!
    const { entity: entityA2 } = await createSelfTaxEntity(
      {
        accountId: userA.account.id,
        entityType: "salaried",
        customName: "Lương User A",
        taxYear: 2026,
        activate: false,
      },
      repo,
    );
    await switchActiveEntity(userA.account.id, entityA2.id, repo);

    const switchedReplay = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userA.rawToken}`,
        },
        body: JSON.stringify({
          message: "So sánh thuế TNCN lương 40 triệu năm 2025 và 2026",
          requestKey: sharedKey,
        }),
      }),
    );
    expect(switchedReplay.status).toBe(409);
    const switchedJson = (await switchedReplay.json()) as { error: string; text?: string };
    expect(switchedJson.error).toBe("input_fingerprint_mismatch");
    expect(switchedJson.text).toBeUndefined();

    // Withdrawing baseline consent on Account B blocks replay with 403 consent_required!
    await recordSingleBaselinePurposeChange(
      {
        accountId: userB.account.id,
        purpose: "adult",
        action: "withdraw",
        locale: "vi",
        surface: "web",
      },
      repo,
    );
    const consentBlockedReplay = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userB.rawToken}`,
        },
        body: JSON.stringify({
          message: "Nộp trễ tờ khai Q3 12 ngày, tiền thuế 10 triệu thì bị phạt bao nhiêu?",
          requestKey: sharedKey,
        }),
      }),
    );
    expect(consentBlockedReplay.status).toBe(403);
    const consentBlockedJson = (await consentBlockedReplay.json()) as {
      error: string;
      text?: string;
    };
    expect(consentBlockedJson.error).toBe("consent_required");
    expect(consentBlockedJson.text).toBeUndefined();

    // Mid-turn consent withdrawal through live POST /api/chat -> HTTP 403 blocked:true with `text` OMITTED completely!
    const userC = await setupAccountWithConsentAndEntity(
      "userC@nobitax.test",
      "HKD User C",
    );
    const origListMsgs = repo.listTurnMessagesByScope.bind(repo);
    let withdrewOnce = false;
    repo.listTurnMessagesByScope = async (scopeKey: string) => {
      const msgs = await origListMsgs(scopeKey);
      if (!withdrewOnce) {
        withdrewOnce = true;
        // Deterministically withdraw consent after admission captured checkpoints, before commit recheck
        await recordSingleBaselinePurposeChange(
          {
            accountId: userC.account.id,
            purpose: "core",
            action: "withdraw",
            locale: "vi",
            surface: "web",
          },
          repo,
        );
      }
      return msgs;
    };

    const blockedChatRes = await chatPost(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userC.rawToken}`,
        },
        body: JSON.stringify({
          message: "Hỏi quy định kê khai thuế hộ kinh doanh 2026",
          requestKey: "req_blocked_http_omit_text",
        }),
      }),
    );
    repo.listTurnMessagesByScope = origListMsgs;
    expect(blockedChatRes.status).toBe(403);
    const blockedChatJson = (await blockedChatRes.json()) as Record<
      string,
      unknown
    >;
    expect(blockedChatJson.blocked).toBe(true);
    expect(blockedChatJson.deliveredToSurface).toBe(false);
    expect("text" in blockedChatJson).toBe(false);
  });

  // -------------------------------------------------------------------------
  // P0.2 — Identity endpoints fail closed
  // -------------------------------------------------------------------------
  it("P0.2: enforces fail-closed auth on dev-login, atum/match, atum/claims/redeemed, atum/turn, and atum/bot/webhook", async () => {
    // 1. /api/auth/dev-login fails closed when NOBITAX_DEV_AUTH=0
    setEnv("NOBITAX_DEV_AUTH", "0");
    const devDisabledRes = await devLoginPost(
      new Request("http://localhost:3000/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "ok@nobitax.test" }),
      }),
    );
    expect(devDisabledRes.status).toBe(403);

    // Enabled with NOBITAX_DEV_AUTH=1 -> rejects real email without NOBITAX_DEV_LOGIN_SECRET
    setEnv("NOBITAX_DEV_AUTH", "1");
    setEnv("NOBITAX_DEV_LOGIN_SECRET", undefined);
    const realEmailBlocked = await devLoginPost(
      new Request("http://localhost:3000/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "ceo@realcompany.vn" }),
      }),
    );
    expect(realEmailBlocked.status).toBe(403);

    // Allows isolated synthetic email (@nobitax.test, @example.com, +dev@)
    const syntheticOk = await devLoginPost(
      new Request("http://localhost:3000/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "builder@nobitax.test" }),
      }),
    );
    expect(syntheticOk.status).toBe(200);

    // Allows non-synthetic email ONLY when explicit configured secret matches
    setEnv("NOBITAX_DEV_LOGIN_SECRET", "super-dev-secret-123");
    const withSecretOk = await devLoginPost(
      new Request("http://localhost:3000/api/auth/dev-login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-nobitax-dev-login-secret": "super-dev-secret-123",
        },
        body: JSON.stringify({ email: "qa@realcompany.vn" }),
      }),
    );
    expect(withSecretOk.status).toBe(200);

    // 2. /api/atum/match fails closed when token unset or invalid
    setEnv("ATUM_MATCH_TOKEN", undefined);
    setEnv("ATUM_PLATFORM_TOKEN", undefined);
    const matchUnset = await atumMatchPost(
      new Request("http://localhost:3000/api/atum/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ atumMemberId: "mem_1" }),
      }),
    );
    expect(matchUnset.status).toBe(401);

    setEnv("ATUM_MATCH_TOKEN", "match-secret-token");
    const matchWrong = await atumMatchPost(
      new Request("http://localhost:3000/api/atum/match", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ atumMemberId: "mem_1" }),
      }),
    );
    expect(matchWrong.status).toBe(401);

    const matchOk = await atumMatchPost(
      new Request("http://localhost:3000/api/atum/match", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer match-secret-token",
        },
        body: JSON.stringify({ atumMemberId: "mem_1" }),
      }),
    );
    expect(matchOk.status).toBe(200);
    const matchJson = (await matchOk.json()) as { claimToken: string };

    // Authorize claim for a local account
    const { account } = await devLoginWithEmail(
      { email: "linkowner@nobitax.test" },
      repo,
    );
    await authorizeAtumLink(
      {
        claimToken: matchJson.claimToken,
        accountId: account.id,
        confirmLocalAccount: true,
      },
      repo,
    );

    // 3. /api/atum/claims/redeemed requires Bearer token + HMAC signature (never trusts raw lifecycleAcknowledged:true)
    setEnv("ATUM_LIFECYCLE_TOKEN", "lifecycle-bearer-token");
    setEnv("ATUM_LIFECYCLE_SIGNING_SECRET", "lifecycle-hmac-secret");

    const redeemPayload = JSON.stringify({
      claimToken: matchJson.claimToken,
      eventId: "evt_signed_001",
      lifecycleAcknowledged: true,
      botPersonId: 600001,
    });

    // Unauthenticated raw body -> 401
    const redeemNoAuth = await atumClaimsRedeemedPost(
      new Request("http://localhost:3000/api/atum/claims/redeemed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: redeemPayload,
      }),
    );
    expect(redeemNoAuth.status).toBe(401);

    // Bearer token present, but missing HMAC signature -> 401
    const redeemNoSig = await atumClaimsRedeemedPost(
      new Request("http://localhost:3000/api/atum/claims/redeemed", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer lifecycle-bearer-token",
        },
        body: redeemPayload,
      }),
    );
    expect(redeemNoSig.status).toBe(401);

    // Valid Bearer token + valid HMAC signature -> 200
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = computeHmacSha256Hex(
      "lifecycle-hmac-secret",
      `${ts}.${redeemPayload}`,
    );
    const redeemValid = await atumClaimsRedeemedPost(
      new Request("http://localhost:3000/api/atum/claims/redeemed", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer lifecycle-bearer-token",
          "x-atum-lifecycle-timestamp": ts,
          "x-atum-lifecycle-signature": `sha256=${sig}`,
        },
        body: redeemPayload,
      }),
    );
    expect(redeemValid.status).toBe(200);
    const redeemJson = (await redeemValid.json()) as {
      ok: boolean;
      replayed: boolean;
      link: { linkEpoch: number };
    };
    expect(redeemJson.ok).toBe(true);
    expect(redeemJson.replayed).toBe(false);
    expect(redeemJson.link.linkEpoch).toBe(1);

    // Replaying exact same eventId for same claim -> idempotent replay (replayed: true, same epoch)
    const redeemReplay = await atumClaimsRedeemedPost(
      new Request("http://localhost:3000/api/atum/claims/redeemed", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer lifecycle-bearer-token",
          "x-atum-lifecycle-timestamp": ts,
          "x-atum-lifecycle-signature": `sha256=${sig}`,
        },
        body: redeemPayload,
      }),
    );
    expect(redeemReplay.status).toBe(200);
    const replayJson = (await redeemReplay.json()) as {
      replayed: boolean;
      link: { linkEpoch: number };
    };
    expect(replayJson.replayed).toBe(true);
    expect(replayJson.link.linkEpoch).toBe(1);

    // Reusing the SAME eventId for a DIFFERENT claim -> 409 duplicate_event_id!
    const match2 = await matchAtumMember({ atumMemberId: "mem_2" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match2.claimToken,
        accountId: account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    const dupEventPayload = JSON.stringify({
      claimToken: match2.claimToken,
      eventId: "evt_signed_001",
      lifecycleAcknowledged: true,
    });
    const dupSig = computeHmacSha256Hex(
      "lifecycle-hmac-secret",
      `${ts}.${dupEventPayload}`,
    );
    const dupRes = await atumClaimsRedeemedPost(
      new Request("http://localhost:3000/api/atum/claims/redeemed", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer lifecycle-bearer-token",
          "x-atum-lifecycle-timestamp": ts,
          "x-atum-lifecycle-signature": `sha256=${dupSig}`,
        },
        body: dupEventPayload,
      }),
    );
    expect(dupRes.status).toBe(409);

    // 4. /api/atum/turn fails closed when ATUM_SPECIALIST_BEARER_TOKEN is unset!
    setEnv("ATUM_SPECIALIST_BEARER_TOKEN", undefined);
    setEnv("ATUM_PLATFORM_TOKEN", undefined);
    const specHandler = buildAtumSpecialistTurnHandler({ repo });
    const specUnauth = await specHandler(
      new Request("http://localhost:3000/api/atum/turn", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Atum-Protocol-Version": "0",
        },
        body: "{}",
      }),
    );
    expect(specUnauth.status).toBe(401);

    // 5. /api/atum/bot/webhook fails closed when secret unset OR header missing!
    setEnv("ATUM_BOT_WEBHOOK_SECRET", undefined);
    setEnv("ATUM_BOT_TOKEN", undefined);
    const botUnset = await atumBotWebhookPost(
      new Request("http://localhost:3000/api/atum/bot/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(botUnset.status).toBe(401);

    setEnv("ATUM_BOT_WEBHOOK_SECRET", "bot-webhook-secret");
    const botMissingHeader = await atumBotWebhookPost(
      new Request("http://localhost:3000/api/atum/bot/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(botMissingHeader.status).toBe(401);
  });

  // -------------------------------------------------------------------------
  // P1.3 — Portable vendor SDK tarballs (zero Mac paths)
  // -------------------------------------------------------------------------
  it("P1.3: package.json uses portable vendor/sdk tarballs with valid SHA256SUMS and deploy-dev.sh syncs & verifies them", () => {
    const pkgRaw = readFileSync(path.join(REPO_ROOT, "package.json"), "utf8");
    expect(pkgRaw).not.toContain("/Users/");
    const pkg = JSON.parse(pkgRaw) as { dependencies: Record<string, string> };

    const sdkNames = [
      "@anka-ventures/expert-atum",
      "@anka-ventures/expert-commerce",
      "@anka-ventures/expert-consent",
      "@anka-ventures/expert-console",
      "@anka-ventures/expert-memory",
      "@anka-ventures/expert-react",
      "@anka-ventures/expert-runtime",
      "@anka-ventures/expert-workflows",
    ];
    for (const name of sdkNames) {
      expect(pkg.dependencies[name]).toMatch(
        /^file:\.\/vendor\/sdk\/anka-ventures-expert-[a-z]+-\d+\.\d+\.\d+\.tgz$/,
      );
      const relPath = pkg.dependencies[name].replace(/^file:\.\//, "");
      expect(existsSync(path.join(REPO_ROOT, relPath))).toBe(true);
    }

    // Verify SHA256SUMS matches actual tarballs
    const sumsPath = path.join(REPO_ROOT, "vendor/sdk/SHA256SUMS");
    const lines = readFileSync(sumsPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    expect(lines).toHaveLength(8);
    for (const line of lines) {
      const [expectedHash, filename] = line.trim().split(/\s+/);
      const data = readFileSync(path.join(REPO_ROOT, "vendor/sdk", filename!));
      const actualHash = createHash("sha256").update(data).digest("hex");
      expect(actualHash).toBe(expectedHash);
    }

    const deployScript = readFileSync(
      path.join(REPO_ROOT, "infra/asus/deploy-dev.sh"),
      "utf8",
    );
    expect(deployScript).toContain("vendor/sdk/SHA256SUMS");
    expect(deployScript).toContain("--include='/vendor/sdk/**'");
    expect(deployScript).toContain("--include='/packages/**'");
  });

  // -------------------------------------------------------------------------
  // P1.4 — Single unified migration runner, safe PID kill, strict healthcheck
  // -------------------------------------------------------------------------
  it("P1.4: unifies migrations on scripts/migrate.mjs with advisory lock + sha256, verifies PID cmdline before kill, and enforces strict HTTP 200 healthcheck", () => {
    const migrateScript = readFileSync(
      path.join(REPO_ROOT, "scripts/migrate.mjs"),
      "utf8",
    );
    expect(migrateScript).toContain("pg_advisory_lock");
    expect(migrateScript).toContain("sha256");
    expect(migrateScript).toContain("Migration checksum mismatch");
    expect(migrateScript).toContain('await client.query("BEGIN")');
    expect(migrateScript).toContain('await client.query("COMMIT")');

    const deployScript = readFileSync(
      path.join(REPO_ROOT, "infra/asus/deploy-dev.sh"),
      "utf8",
    );
    expect(deployScript).toContain("node scripts/migrate.mjs");
    expect(deployScript).not.toContain("public.schema_migrations");
    expect(deployScript).toContain("/proc/${pid}/cmdline");
    expect(deployScript).toContain("pid_belongs_to_nobitax");
    expect(deployScript).toContain("--strict");

    const healthcheckScript = readFileSync(
      path.join(REPO_ROOT, "infra/asus/healthcheck.sh"),
      "utf8",
    );
    expect(healthcheckScript).toContain('if [[ "$code" == "200" ]]');
    expect(healthcheckScript).toContain("expected 200");
  });

  // -------------------------------------------------------------------------
  // P1.5 — PG pool deadlock fix & stale claim recovery
  // -------------------------------------------------------------------------
  it("P1.5: PgNobitaxRepository reuses single locked PoolClient via AsyncLocalStorage without pool deadlock and recovers stale claimed turns", async () => {
    let checkedOut = 0;
    const executedSql: string[] = [];

    const mockClient = {
      async query(sql: string) {
        executedSql.push(sql.trim().split(/\s+/)[0] ?? sql);
        if (sql.includes("SELECT 1 AS ok")) {
          return { rows: [{ ok: 1 }], rowCount: 1 } as unknown as QueryResult;
        }
        return { rows: [], rowCount: 0 } as unknown as QueryResult;
      },
      release() {
        checkedOut -= 1;
      },
    } as unknown as PoolClient;

    const singleSlotPool = {
      async connect() {
        if (checkedOut >= 1) {
          throw new Error("PG_POOL_DEADLOCK: attempted to borrow 2nd client!");
        }
        checkedOut += 1;
        return mockClient;
      },
      async query() {
        throw new Error(
          "PG_POOL_BYPASS: query called pool.query instead of locked PoolClient!",
        );
      },
      async end() {
        return undefined;
      },
    } as unknown as Pool;

    const pgRepo = new PgNobitaxRepository(singleSlotPool);

    await pgRepo.withAccountLock("acc_pg_deadlock_test", async () => {
      // Nested repo queries + re-entrant withAccountLock MUST reuse the single locked PoolClient!
      await pgRepo.findAccountById("acc_pg_deadlock_test");
      await pgRepo.findTurnByRequestKey("acc_pg_deadlock_test", "web", "req_1");
      await pgRepo.withAccountLock("acc_pg_deadlock_test", async () => {
        await pgRepo.getConsentEpoch("acc_pg_deadlock_test", "core");
      });
    });

    expect(checkedOut).toBe(0);
    expect(executedSql[0]).toBe("BEGIN");
    expect(executedSql[executedSql.length - 1]).toBe("COMMIT");

    // Memory repo enforces unique (account_id, surface, request_key)
    const user = await setupAccountWithConsentAndEntity("claim@nobitax.test");
    const staleCreatedAt = new Date(Date.now() - 120_000).toISOString();
    const firstTurn = await repo.createTurn({
      id: "trn_stale_1",
      requestKey: "req_stale_claim",
      accountId: user.account.id,
      surface: "web",
      scopeKey: `${user.entity.accountId}:${user.entity.taxpayerKey}:${user.entity.id}:2026:r1`,
      taxpayerKey: user.entity.taxpayerKey,
      entityId: user.entity.id,
      taxPeriod: "2026",
      entityRevision: 1,
      inputFingerprint: createHash("sha256")
        .update(
          `${user.entity.accountId}:${user.entity.taxpayerKey}:${user.entity.id}:2026:r1|vi|Câu hỏi thuế hộ kinh doanh`,
        )
        .digest("hex"),
      status: "claimed",
      outcome: null,
      canonicalMessageId: null,
      canonicalReplyText: null,
      canonicalCards: [],
      versionSetId: "vset_2026_12_seed_01",
      linkEpoch: 0,
      bindingRevision: 0,
      consentEpoch: 1,
      debitId: null,
      receiptCompleted: false,
      createdAt: staleCreatedAt,
      completedAt: null,
    });

    // Duplicate createTurn with same (accountId, surface, requestKey) throws UniqueConstraintError
    await expect(
      repo.createTurn({ ...firstTurn, id: "trn_dup_2" }),
    ).rejects.toBeInstanceOf(UniqueConstraintError);

    // Active (non-expired) lease refuses with turn_in_progress
    const inFlight = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_stale_claim",
        userText: "Câu hỏi thuế hộ kinh doanh",
        surface: "web",
        claimLeaseMs: 600_000,
      },
      repo,
    );
    expect(inFlight.kind).toBe("refused");
    if (inFlight.kind === "refused") {
      expect(inFlight.code).toBe("turn_in_progress");
    }

    // Expired lease recovers cleanly and commits!
    const recovered = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_stale_claim",
        userText: "Câu hỏi thuế hộ kinh doanh",
        surface: "web",
        claimLeaseMs: 30_000,
      },
      repo,
    );
    expect(recovered.kind).toBe("completed");
  });

  // -------------------------------------------------------------------------
  // P1.6 — Live Bot delivery via global fetch + pending outbox + pre-send recheck
  // -------------------------------------------------------------------------
  it("P1.6: sends Bot replies via global fetch, keeps outbox pending until provider ack, and blocks sendMessage if binding/consent changes pre-send", async () => {
    const user = await setupAccountWithConsentAndEntity("bot@nobitax.test");
    const match = await matchAtumMember({ atumMemberId: "mem_bot_live" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: user.account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_bot_live",
        lifecycleAcknowledged: true,
        botPersonId: 912345,
      },
      repo,
    );

    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    let failSend = false;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/sendMessage") && failSend) {
        return new Response(JSON.stringify({ ok: false, error_code: 503 }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            message_id: 777,
            chat: { id: 912345, type: "private" },
            from: { id: 1, is_bot: true },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      // Case A: Provider rejects sendMessage (503) -> outbox MUST remain pending (NOT delivered!)
      failSend = true;
      const failedRes = await handleAtumBotUpdate(
        {
          update_id: 601,
          message: {
            message_id: 6001,
            from: { id: 912345, is_bot: false },
            chat: { id: 912345, type: "private" },
            text: "Hỏi hạn nộp tờ khai HKD",
          },
        },
        { repo, botToken: "live-bot-token" }, // NOTE: NO fetchImpl passed — uses globalThis.fetch!
      );
      expect(failedRes.ok).toBe(false);
      expect(failedRes.action).toBe("delivery_failed");
      expect(calls.some((u) => u.endsWith("/sendMessage"))).toBe(true);
      const outboxAfterFail = await repo.listOutboxDeliveries(user.account.id);
      expect(outboxAfterFail[0]?.status).toBe("pending");
      expect(outboxAfterFail[0]?.deliveredAt).toBeNull();

      // Case B: Provider accepts sendMessage (200) -> outbox transitions to delivered!
      failSend = false;
      const okRes = await handleAtumBotUpdate(
        {
          update_id: 602,
          message: {
            message_id: 6002,
            from: { id: 912345, is_bot: false },
            chat: { id: 912345, type: "private" },
            text: "Hỏi sổ doanh thu HKD",
          },
        },
        { repo, botToken: "live-bot-token" },
      );
      expect(okRes.ok).toBe(true);
      expect(okRes.action).toBe("replied");
      const outboxAfterOk = await repo.listOutboxDeliveries(user.account.id);
      const deliveredRow = outboxAfterOk.find((o) => o.status === "delivered");
      expect(deliveredRow).toBeDefined();
      expect(deliveredRow?.deliveredAt).not.toBeNull();

      // Case C: Link withdrawn AFTER turn commit and right BEFORE sendMessage -> sendMessage NOT called & text omitted!
      const sendCallsBefore = calls.filter((u) =>
        u.endsWith("/sendMessage"),
      ).length;
      const blockedRes = await handleAtumBotUpdate(
        {
          update_id: 603,
          message: {
            message_id: 6003,
            from: { id: 912345, is_bot: false },
            chat: { id: 912345, type: "private" },
            text: "Kiểm tra nghĩa vụ thuế quý",
          },
        },
        {
          repo,
          botToken: "live-bot-token",
          onBeforeSendMessage: async () => {
            await withdrawAtumAccountLink({ accountId: user.account.id }, repo);
          },
        },
      );
      expect(blockedRes.action).toBe("delivery_blocked_stale_epoch");
      expect(blockedRes.text).toBeUndefined();
      const sendCallsAfter = calls.filter((u) =>
        u.endsWith("/sendMessage"),
      ).length;
      expect(sendCallsAfter).toBe(sendCallsBefore);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // -------------------------------------------------------------------------
  // P1.7 — Mandatory signing key, upload/erasure consent fence, strict inventory, operator endpoint
  // -------------------------------------------------------------------------
  it("P1.7: requires NOBITAX_STORAGE_SIGNING_KEY outside tests, fences direct uploads on consent/liveness, never swallows storage errors on erasure, and gates operator endpoint", async () => {
    // 1. Mandatory signing key in non-test environment
    setEnv("NOBITAX_STORAGE_SIGNING_KEY", undefined);
    setEnv("NOBITAX_STORAGE_HMAC_SECRET", undefined);
    setEnv("NODE_ENV", "production");
    setEnv("VITEST", "");
    expect(() => resolveStorageSigningKey()).toThrow(
      /NOBITAX_STORAGE_SIGNING_KEY is required/,
    );
    setEnv("NODE_ENV", "test");
    setEnv("VITEST", "true");

    // 2. Upload slot bound to (documentId, accountId, consentCheckpointId); withdrawing consent blocks direct PUT!
    const user = await setupAccountWithConsentAndEntity("vault@nobitax.test");
    await recordScopedDocumentConsent(
      {
        accountId: user.account.id,
        locale: "vi",
        surface: "web",
        action: "grant",
      },
      repo,
    );

    const slotRes1 = await uploadSlotPost(
      new Request("http://localhost:3000/api/vault/uploads", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${user.rawToken}`,
        },
        body: JSON.stringify({
          filename: "saoke.csv",
          mimeType: "text/csv",
          sizeBytes: 128,
        }),
      }),
    );
    expect(slotRes1.status).toBe(201);
    const slot1 = (await slotRes1.json()) as {
      document: { id: string; storageKey: string };
      upload: { token: string };
    };
    const tokenPayload = storage.verifySignedToken(slot1.upload.token, "upload");
    expect(tokenPayload?.documentId).toBe(slot1.document.id);
    expect(tokenPayload?.consentCheckpointId).toBeTruthy();

    // Withdraw sensitive_doc_processing BEFORE direct upload PUT -> MUST be refused & write 0 bytes!
    await recordScopedDocumentConsent(
      {
        accountId: user.account.id,
        locale: "vi",
        surface: "web",
        action: "withdraw",
      },
      repo,
    );

    const blockedPut = await directUploadPut(
      new Request(
        `http://localhost:3000/api/vault/uploads/direct?token=${encodeURIComponent(slot1.upload.token)}`,
        {
          method: "PUT",
          body: new TextEncoder().encode("date,amount\n2026-01-01,1000"),
        },
      ),
    );
    expect(blockedPut.status).toBe(403);
    expect(await storage.objectExists(slot1.document.storageKey)).toBe(false);

    // Re-grant & create new slot, then purge document before direct PUT -> MUST be refused (409 document_not_live)
    await recordScopedDocumentConsent(
      {
        accountId: user.account.id,
        locale: "vi",
        surface: "web",
        action: "grant",
      },
      repo,
    );
    const slotRes2 = await uploadSlotPost(
      new Request("http://localhost:3000/api/vault/uploads", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${user.rawToken}`,
        },
        body: JSON.stringify({
          filename: "saoke2.csv",
          mimeType: "text/csv",
          sizeBytes: 128,
        }),
      }),
    );
    const slot2 = (await slotRes2.json()) as {
      document: { id: string; storageKey: string };
      upload: { token: string };
    };
    await purgeOriginalVaultFiles(user.account.id, repo, storage);
    const purgedPut = await directUploadPut(
      new Request(
        `http://localhost:3000/api/vault/uploads/direct?token=${encodeURIComponent(slot2.upload.token)}`,
        {
          method: "PUT",
          body: new TextEncoder().encode("date,amount\n2026-01-01,2000"),
        },
      ),
    );
    expect(purgedPut.status).toBe(409);
    expect(await storage.objectExists(slot2.document.storageKey)).toBe(false);

    // 3. Strict storage inventory: countPrefix MUST throw on non-ENOENT error (e.g. ENOTDIR when prefix is a file)
    const fileAsPrefix = `vault/${user.account.id}/not_a_dir`;
    await storage.putObject(fileAsPrefix, new TextEncoder().encode("data"));
    await expect(storage.countPrefix(fileAsPrefix)).rejects.toThrow();

    // Erasure stays in `exception` whenever storage sweep fails!
    const failingStorage: VaultStorageAdapter = {
      ...storage,
      kind: "local_fs",
      healthCheck: () => storage.healthCheck(),
      createSignedUploadUrl: (i) => storage.createSignedUploadUrl(i),
      createSignedDownloadUrl: (i) => storage.createSignedDownloadUrl(i),
      verifySignedToken: (t, a) => storage.verifySignedToken(t, a),
      putObject: (k, d) => storage.putObject(k, d),
      getObject: (k) => storage.getObject(k),
      objectExists: (k) => storage.objectExists(k),
      deleteObject: (k) => storage.deleteObject(k),
      deletePrefix: async () => {
        throw new Error("EACCES: permission denied sweeping vault");
      },
      countPrefix: async () => {
        throw new Error("EACCES: permission denied");
      },
    };
    const errErasureReq = await openPrivacyRequest(
      { accountId: user.account.id, requestType: "erasure" },
      repo,
    );
    const exceptionRes = await executeFullErasureSweep(
      user.account.id,
      errErasureReq.id,
      repo,
      failingStorage,
    );
    expect(exceptionRes.status).toBe("exception");
    expect(exceptionRes.exceptionReason).toContain("EACCES");
    expect(exceptionRes.storageSweepRemaining).toBeGreaterThan(0);

    // 4. Authenticated operator endpoint POST /api/privacy/requests/[id]/process
    const user2 = await setupAccountWithConsentAndEntity("eraseop@nobitax.test");
    const opReq = await openPrivacyRequest(
      { accountId: user2.account.id, requestType: "erasure" },
      repo,
    );

    setEnv("NOBITAX_OPERATOR_TOKEN", undefined);
    const unauthOp = await processPrivacyRequestPost(
      new Request(`http://localhost:3000/api/privacy/requests/${opReq.id}/process`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: opReq.id }) },
    );
    expect(unauthOp.status).toBe(401);

    setEnv("NOBITAX_OPERATOR_TOKEN", "operator-secret-xyz");
    const okOp = await processPrivacyRequestPost(
      new Request(`http://localhost:3000/api/privacy/requests/${opReq.id}/process`, {
        method: "POST",
        headers: { Authorization: "Bearer operator-secret-xyz" },
      }),
      { params: Promise.resolve({ id: opReq.id }) },
    );
    expect(okOp.status).toBe(200);
    const okOpJson = (await okOp.json()) as {
      ok: boolean;
      request: { status: string };
    };
    expect(okOpJson.ok).toBe(true);
    expect(okOpJson.request.status).toBe("completed");
    expect(await repo.findAccountById(user2.account.id)).toBeNull();
  });

  // -------------------------------------------------------------------------
  // P1.8 — Consent withdrawal race (core + adult, atomic PG tx, memory checkpoint fence)
  // -------------------------------------------------------------------------
  it("P1.8: blocks turn delivery if adult consent is withdrawn mid-turn, commits PG consent receipts+epochs+intents atomically, and blocks stale memory checkpoints", async () => {
    const user = await setupAccountWithConsentAndEntity("race@nobitax.test");

    // 1. Mid-turn `adult` consent withdrawal (even while `core` stays granted!) blocks delivery & releases reservation
    const turnRes = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_adult_race",
        userText: "Hướng dẫn lập sổ doanh thu HKD",
        surface: "web",
        hooks: {
          onBeforeDelivery: async () => {
            await recordSingleBaselinePurposeChange(
              {
                accountId: user.account.id,
                purpose: "adult",
                action: "withdraw",
                locale: "vi",
                surface: "web",
              },
              repo,
            );
          },
        },
      },
      repo,
    );
    expect(turnRes.kind).toBe("completed");
    if (turnRes.kind === "completed") {
      expect(turnRes.deliveredToSurface).toBe(false);
      expect(turnRes.deliveryBlockedReason).toBe("stale_consent_epoch");
      expect(turnRes.debited).toBe(false);
    }

    // 2. PG appendConsentReceipt executes receipt + epoch + intents in ONE atomic transaction
    const pgStatements: string[] = [];
    const mockClient = {
      async query(sql: string) {
        const trimmed = sql.trim();
        pgStatements.push(trimmed);
        if (trimmed.startsWith("INSERT INTO consent_receipts")) {
          return {
            rows: [
              {
                ledger_seq: 1,
                id: "rcpt_tx_1",
                app_id: "nobitax",
                account_id: "acc_tx",
                registry_kind: "baseline",
                purpose: "memory",
                action: "withdraw",
                notice_version: "2026-12-v4",
                notice_digest: "dig",
                locale: "vi",
                surface: "web",
                evidence_kind: "explicit_action",
                evidence_reference: "ref",
                recorded_at: new Date().toISOString(),
              },
            ],
            rowCount: 1,
          } as unknown as QueryResult;
        }
        if (trimmed.startsWith("INSERT INTO consent_epochs")) {
          return {
            rows: [
              {
                account_id: "acc_tx",
                purpose: "memory",
                epoch: 2,
                current_action: "withdraw",
                current_receipt_id: "rcpt_tx_1",
                updated_at: new Date().toISOString(),
              },
            ],
            rowCount: 1,
          } as unknown as QueryResult;
        }
        return { rows: [], rowCount: 1 } as unknown as QueryResult;
      },
      release() {
        return undefined;
      },
    } as unknown as PoolClient;

    const pgRepo = new PgNobitaxRepository({
      connect: async () => mockClient,
      query: async () => {
        throw new Error("Must run inside transaction client");
      },
      end: async () => undefined,
    } as unknown as Pool);

    await pgRepo.appendConsentReceipt({
      receipt: {
        id: "rcpt_tx_1",
        registryKind: "baseline",
        locale: "vi",
        purpose: "memory",
        action: "withdraw",
        surface: "web",
        scope: { appId: "nobitax", accountId: "acc_tx" },
        evidence: { kind: "explicit_action", reference: "ref" },
        notice: { version: "2026-12-v4", digest: "dig" },
        recordedAt: new Date().toISOString(),
      },
      effects: ["stop_memory", "cancel_queued_work"],
    });

    expect(pgStatements[0]).toBe("BEGIN");
    expect(pgStatements.some((s) => s.includes("INSERT INTO consent_receipts"))).toBe(true);
    expect(pgStatements.some((s) => s.includes("INSERT INTO consent_epochs"))).toBe(true);
    expect(pgStatements.filter((s) => s.includes("INSERT INTO consent_intents"))).toHaveLength(2);
    expect(pgStatements[pgStatements.length - 1]).toBe("COMMIT");

    // 3. Serialized memory write refuses stale originating checkpoint (even after withdraw + re-grant!)
    const userMem = await setupAccountWithConsentAndEntity("mem@nobitax.test");
    const grant1 = await recordSingleBaselinePurposeChange(
      {
        accountId: userMem.account.id,
        purpose: "memory",
        action: "grant",
        locale: "vi",
        surface: "web",
      },
      repo,
    );
    expect(grant1.kind).toBe("recorded");
    if (grant1.kind !== "recorded") {
      throw new Error("Expected recorded memory consent grant");
    }
    const grant1ReceiptId = grant1.receipt.id;
    await recordSingleBaselinePurposeChange(
      {
        accountId: userMem.account.id,
        purpose: "memory",
        action: "withdraw",
        locale: "vi",
        surface: "web",
      },
      repo,
    );
    await recordSingleBaselinePurposeChange(
      {
        accountId: userMem.account.id,
        purpose: "memory",
        action: "grant",
        locale: "vi",
        surface: "web",
      },
      repo,
    );

    await expect(
      repo.insertMemoryNote(
        {
          id: "mem_stale_cp",
          accountId: userMem.account.id,
          slot: "software_stack",
          content: "MISA",
          provenance: {},
          invalidAt: null,
          replacedBy: null,
          createdAt: new Date().toISOString(),
        },
        { expectedMemoryReceiptId: grant1ReceiptId },
      ),
    ).rejects.toBeInstanceOf(ConsentFenceError);
  });

  // -------------------------------------------------------------------------
  // P1.9 — Bot commerce regex + PII screen before persistence + AbortSignal propagation
  // -------------------------------------------------------------------------
  it("P1.9: catches all Vietnamese commerce formats on Bot, scrubs PII before persistence/egress while preserving tax amounts, and propagates AbortSignal", async () => {
    const botCtx = {
      locale: "vi" as const,
      surface: "atum_bot" as const,
      commerceFree: true,
      verifiedGreenRun: false,
      asOfDate: "2026-12-13",
      entityType: "hkd",
      taxYear: 2026,
    };

    // Every commerce leak variant MUST fail on commerce-free Bot surface
    const forbiddenSamples = [
      "Mở khóa chỉ 70.000đ hôm nay",
      "Gói kiểm tra rủi ro giá 190.000₫",
      "Đăng ký gói tháng 350.000 VND",
      "Nâng cấp gói 70k để tiếp tục",
      "Thanh toán nhanh qua PayOS",
      "Quét mã VietQR để hoàn tất",
      "Truy cập /buy để mua gói",
      "Mở trang /checkout ngay",
    ];
    for (const sample of forbiddenSamples) {
      const check = verifyDraftPrivately(sample, botCtx);
      expect(check.ok, `Expected commerce violation for: ${sample}`).toBe(false);
      expect(check.violations).toContain(
        "commerce_leak_on_commerce_free_surface",
      );
    }

    // Benign tax calculations on Bot MUST still pass!
    const benignCheck = verifyDraftPrivately(
      "Mức giảm trừ gia cảnh là 15.500.000đ và doanh thu năm 1.850.000.000đ.",
      botCtx,
    );
    expect(benignCheck.ok).toBe(true);

    // PII screen runs BEFORE persistence AND model egress while preserving benign tax figures!
    const user = await setupAccountWithConsentAndEntity("pii@nobitax.test");
    let capturedOutbound: WriterContextPayload | undefined;

    const piiTurn = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_pii_screen",
        userText:
          "CCCD 079095012345, SĐT 0912345678, STK: 19034567890123 — tính thuế TNCN lương 40 triệu năm 2026",
        surface: "web",
        hooks: {
          onOutboundPayload(payload) {
            capturedOutbound = payload;
          },
        },
      },
      repo,
    );
    expect(piiTurn.kind).toBe("completed");
    expect(capturedOutbound?.userText).not.toContain("079095012345");
    expect(capturedOutbound?.userText).not.toContain("0912345678");
    expect(capturedOutbound?.userText).not.toContain("19034567890123");
    expect(capturedOutbound?.userText).toContain("40 triệu");

    const persistedMessages = await repo.listAllAccountTurnMessages(
      user.account.id,
    );
    const savedUserMsg = persistedMessages.find((m) => m.role === "user");
    expect(savedUserMsg?.content).not.toContain("079095012345");
    expect(savedUserMsg?.content).not.toContain("0912345678");
    expect(savedUserMsg?.content).not.toContain("19034567890123");
    expect(savedUserMsg?.content).toContain("40 triệu");

    // AbortSignal propagation aborts writer promptly and releases starter reservation (0 debit)
    const abortCtrl = new AbortController();
    let writerSawAbort = false;

    const abortPromise = executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_abort_prop",
        userText: "Câu hỏi thuế bị hủy giữa chừng",
        surface: "web",
        signal: abortCtrl.signal,
        hooks: {
          writer: async (_ctx, signal) =>
            new Promise<string>((_resolve, reject) => {
              const t = setTimeout(() => reject(new Error("never")), 10_000);
              signal.addEventListener("abort", () => {
                writerSawAbort = true;
                clearTimeout(t);
                reject(new Error("aborted"));
              });
            }),
        },
      },
      repo,
    );

    setTimeout(() => abortCtrl.abort(new Error("client_disconnected")), 25);
    const abortedRes = await abortPromise;
    expect(writerSawAbort).toBe(true);
    expect(abortedRes.kind).toBe("refused");
    if (abortedRes.kind === "refused") {
      expect(abortedRes.code).toBe("aborted");
    }
    // Only the 1 completed PII turn above consumed a starter slot; aborted turn released cleanly!
    expect(await repo.countActiveStarterReservations(user.account.id)).toBe(1);
  });
});
