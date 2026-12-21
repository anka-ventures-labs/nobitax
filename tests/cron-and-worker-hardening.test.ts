import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as atumOutboxGet,
  POST as atumOutboxPost,
} from "@/app/api/cron/atum-outbox/route";
import {
  GET as llmWatchdogGet,
  POST as llmWatchdogPost,
} from "@/app/api/cron/llm-spend-watchdog/route";
import {
  GET as privacyRetentionGet,
  POST as privacyRetentionPost,
} from "@/app/api/cron/privacy-retention/route";
import {
  authorizeAtumLink,
  matchAtumMember,
  redeemAtumLinkClaim,
  withdrawAtumAccountLink,
} from "@/lib/atum/account-link";
import { recordBaselineConsent } from "@/lib/consent/service";
import { recordLlmUsageEvent } from "@/lib/console/usage-store";
import { verifyCronRequest } from "@/lib/cron/auth";
import {
  MemoryNobitaxRepository,
  resetRepository,
  type OutboxDeliveryRecord,
  type PrivacyRequestRecord,
} from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import {
  LocalFsStorageAdapter,
  resetStorageAdapter,
  setStorageAdapter,
} from "@/lib/storage";

const REPO_ROOT = process.cwd();
const TEST_CRON_SECRET = "cron-test-secret-0123456789abcdef0123456789abcdef";

describe("Slice L3 — Production Crons, Auth & Asus Hardening", () => {
  let repo: MemoryNobitaxRepository;
  let tempDir: string;
  let storage: LocalFsStorageAdapter;

  const savedEnv = {
    CRON_SECRET: process.env.CRON_SECRET,
    ATUM_BOT_TOKEN: process.env.ATUM_BOT_TOKEN,
    NOBITAX_BOT_SKIP_REMOTE_SEND: process.env.NOBITAX_BOT_SKIP_REMOTE_SEND,
    NOBITAX_DAILY_LLM_BUDGET_USD: process.env.NOBITAX_DAILY_LLM_BUDGET_USD,
  };

  beforeEach(() => {
    repo = resetRepository();
    tempDir = mkdtempSync(path.join(os.tmpdir(), "nobitax-l3-test-"));
    storage = new LocalFsStorageAdapter({
      rootDir: path.join(tempDir, "vault"),
      hmacSecret: "test-l3-storage-signing-key",
    });
    setStorageAdapter(storage);
    globalThis.__nobitaxLlmUsageEvents = [];
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    delete process.env.ATUM_BOT_TOKEN;
    delete process.env.NOBITAX_BOT_SKIP_REMOTE_SEND;
    delete process.env.NOBITAX_DAILY_LLM_BUDGET_USD;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetStorageAdapter();
    globalThis.__nobitaxLlmUsageEvents = [];
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("verifyCronRequest (constant-time fail-closed auth)", () => {
    it("fails closed with 503 cron_unconfigured when CRON_SECRET is unset or blank", async () => {
      delete process.env.CRON_SECRET;
      const r1 = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/llm-spend-watchdog", {
          method: "POST",
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(r1.ok).toBe(false);
      if (!r1.ok) {
        expect(r1.status).toBe(503);
        expect(r1.code).toBe("cron_unconfigured");
        expect(r1.response.status).toBe(503);
        expect(await r1.response.json()).toMatchObject({
          ok: false,
          error: "cron_unconfigured",
        });
      }

      process.env.CRON_SECRET = "   ";
      const r2 = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/llm-spend-watchdog", {
          headers: { "X-Cron-Secret": TEST_CRON_SECRET },
        }),
      );
      expect(r2.ok).toBe(false);
      if (!r2.ok) {
        expect(r2.status).toBe(503);
        expect(r2.code).toBe("cron_unconfigured");
      }
    });

    it("returns 401 unauthorized for missing or mismatched Bearer / X-Cron-Secret", async () => {
      const missing = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/privacy-retention"),
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.status).toBe(401);
        expect(missing.code).toBe("unauthorized");
      }

      const wrongBearer = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/privacy-retention", {
          headers: { Authorization: "Bearer wrong-secret" },
        }),
      );
      expect(wrongBearer.ok).toBe(false);
      if (!wrongBearer.ok) expect(wrongBearer.status).toBe(401);

      const wrongHeader = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/privacy-retention", {
          headers: { "X-Cron-Secret": "wrong-secret" },
        }),
      );
      expect(wrongHeader.ok).toBe(false);
      if (!wrongHeader.ok) expect(wrongHeader.status).toBe(401);
    });

    it("accepts valid Authorization: Bearer and X-Cron-Secret headers", () => {
      const bearer = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/atum-outbox", {
          method: "POST",
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(bearer).toEqual({ ok: true });

      const header = verifyCronRequest(
        new Request("http://127.0.0.1:3100/api/cron/atum-outbox", {
          method: "GET",
          headers: { "X-Cron-Secret": TEST_CRON_SECRET },
        }),
      );
      expect(header).toEqual({ ok: true });
    });
  });

  describe("/api/cron/privacy-retention", () => {
    it("purges expired raw vault files past purge_after and reports due-soon/overdue rights requests", async () => {
      const account = await repo.createAccount({
        id: "acc_ret_1",
        email: "ret@example.com",
        displayName: "Retention User",
      });
      const { entity } = await createSelfTaxEntity(
        {
          accountId: account.id,
          entityType: "hkd",
          customName: "HKD Test",
        },
        repo,
      );

      const now = Date.now();
      const expiredKey = `vault/${account.id}/${entity.id}/doc_expired`;
      const activeKey = `vault/${account.id}/${entity.id}/doc_active`;
      await storage.putObject(expiredKey, new TextEncoder().encode("expired-raw-bytes"));
      await storage.putObject(activeKey, new TextEncoder().encode("active-raw-bytes"));

      await repo.createVaultDocument({
        id: "doc_expired",
        accountId: account.id,
        taxpayerKey: entity.taxpayerKey,
        entityId: entity.id,
        taxPeriod: "2026",
        evidenceRevision: 1,
        storageKey: expiredKey,
        originalFilename: "old-statement.pdf",
        mimeType: "application/pdf",
        sizeBytes: 17,
        sha256: "abc",
        status: "parsed",
        consentReceiptId: "rcpt_1",
        extractedTextPresent: true,
        frozenInReport: true,
        purgeAfter: new Date(now - 60_000).toISOString(),
        purgedAt: null,
        createdAt: new Date(now - 31 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 31 * 86_400_000).toISOString(),
      });

      await repo.createVaultDocument({
        id: "doc_active",
        accountId: account.id,
        taxpayerKey: entity.taxpayerKey,
        entityId: entity.id,
        taxPeriod: "2026",
        evidenceRevision: 1,
        storageKey: activeKey,
        originalFilename: "fresh-statement.pdf",
        mimeType: "application/pdf",
        sizeBytes: 16,
        sha256: "def",
        status: "parsed",
        consentReceiptId: "rcpt_1",
        extractedTextPresent: true,
        frozenInReport: false,
        purgeAfter: new Date(now + 10 * 86_400_000).toISOString(),
        purgedAt: null,
        createdAt: new Date(now - 86_400_000).toISOString(),
        updatedAt: new Date(now - 86_400_000).toISOString(),
      });

      // 1) Healthy request (plenty of time left)
      const healthyReq: PrivacyRequestRecord = {
        id: "prq_healthy",
        accountId: account.id,
        requestType: "export",
        status: "verified",
        surface: "web",
        verifiedSessionRef: null,
        receivedAt: new Date(now - 2 * 86_400_000).toISOString(),
        respondDueAt: new Date(now + 2 * 86_400_000).toISOString(),
        completeDueAt: new Date(now + 18 * 86_400_000).toISOString(),
        requiresThirdPartySweep: false,
        extensionReason: null,
        exceptionReason: null,
        completionProof: null,
        storageSweepRemaining: 0,
        createdAt: new Date(now - 2 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 2 * 86_400_000).toISOString(),
      };
      // 2) Due-soon request (<= 25% of 20-day completion window remaining, not overdue)
      const dueSoonReq: PrivacyRequestRecord = {
        ...healthyReq,
        id: "prq_due_soon",
        status: "processing",
        receivedAt: new Date(now - 17 * 86_400_000).toISOString(),
        respondDueAt: new Date(now - 15 * 86_400_000).toISOString(),
        completeDueAt: new Date(now + 3 * 86_400_000).toISOString(),
      };
      // 3) Overdue request (past completeDueAt)
      const overdueReq: PrivacyRequestRecord = {
        ...healthyReq,
        id: "prq_overdue",
        status: "processing",
        receivedAt: new Date(now - 25 * 86_400_000).toISOString(),
        respondDueAt: new Date(now - 23 * 86_400_000).toISOString(),
        completeDueAt: new Date(now - 5 * 86_400_000).toISOString(),
      };
      // 4) Completed request (terminal — must NOT count even with past dates)
      const completedReq: PrivacyRequestRecord = {
        ...overdueReq,
        id: "prq_completed",
        status: "completed",
      };

      await Promise.all([
        repo.createPrivacyRequest(healthyReq),
        repo.createPrivacyRequest(dueSoonReq),
        repo.createPrivacyRequest(overdueReq),
        repo.createPrivacyRequest(completedReq),
      ]);

      const unauth = await privacyRetentionGet(
        new Request("http://127.0.0.1:3100/api/cron/privacy-retention"),
      );
      expect(unauth.status).toBe(401);

      const res = await privacyRetentionPost(
        new Request("http://127.0.0.1:3100/api/cron/privacy-retention", {
          method: "POST",
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        ok: true,
        purgedFiles: 1,
        dueSoonRightsRequests: 1,
        overdueRightsRequests: 1,
      });
      expect(typeof body.checkedAt).toBe("string");

      // Storage object for expired doc is deleted; active doc stays intact
      expect(await storage.objectExists(expiredKey)).toBe(false);
      expect(await storage.objectExists(activeKey)).toBe(true);

      const docs = await repo.listVaultDocuments(account.id, entity.id);
      const expiredDoc = docs.find((d) => d.id === "doc_expired");
      const activeDoc = docs.find((d) => d.id === "doc_active");
      expect(expiredDoc?.status).toBe("purged");
      expect(expiredDoc?.extractedTextPresent).toBe(false);
      expect(expiredDoc?.purgedAt).not.toBeNull();
      expect(activeDoc?.status).toBe("parsed");
    });
  });

  describe("/api/cron/atum-outbox", () => {
    async function seedLinkedAccountWithConsent(accountId: string, memberId: string, botPersonId: number) {
      await repo.createAccount({
        id: accountId,
        email: `${accountId}@example.com`,
        displayName: "Atum User",
      });
      await recordBaselineConsent(
        {
          accountId,
          locale: "vi",
          surface: "web",
          coreAccepted: true,
          adultAccepted: true,
          termsAccepted: true,
        },
        repo,
      );
      const match = await matchAtumMember({ atumMemberId: memberId }, repo);
      await authorizeAtumLink(
        {
          claimToken: match.claimToken,
          accountId,
          confirmLocalAccount: true,
        },
        repo,
      );
      const redeemed = await redeemAtumLinkClaim(
        {
          claimToken: match.claimToken,
          eventId: `evt_${accountId}_1`,
          lifecycleAcknowledged: true,
          botPersonId,
        },
        repo,
      );
      if (!redeemed.ok) {
        throw new Error(`Failed to seed Atum link: ${redeemed.code}`);
      }
      const [coreEpoch, adultEpoch] = await Promise.all([
        repo.getConsentEpoch(accountId, "core"),
        repo.getConsentEpoch(accountId, "adult"),
      ]);
      return {
        link: redeemed.link,
        coreEpoch: coreEpoch!.epoch,
        adultEpoch: adultEpoch!.epoch,
      };
    }

    it("drains pending + stale sending (>=30s) deliveries and skips fresh sending (<30s)", async () => {
      process.env.ATUM_BOT_TOKEN = "test_atum_bot_token_123";
      const seeded = await seedLinkedAccountWithConsent("acc_obx_1", "mem_1", 9001);

      const now = Date.now();
      const staleUpdatedAt = new Date(now - 45_000).toISOString();
      const freshUpdatedAt = new Date(now - 5_000).toISOString();

      const pendingRow: OutboxDeliveryRecord = {
        id: "obx_pending",
        turnId: "turn_pending",
        accountId: "acc_obx_1",
        surface: "atum_bot",
        targetChatId: 777001,
        linkEpoch: seeded.link.linkEpoch,
        bindingRevision: seeded.link.bindingRevision,
        consentEpoch: seeded.coreEpoch,
        adultConsentEpoch: seeded.adultEpoch,
        payload: { messageId: "msg_1", text: "Xin chào từ pending" },
        status: "pending",
        attempts: 0,
        createdAt: new Date(now - 60_000).toISOString(),
        updatedAt: new Date(now - 60_000).toISOString(),
        deliveredAt: null,
      };
      const staleSendingRow: OutboxDeliveryRecord = {
        ...pendingRow,
        id: "obx_stale",
        turnId: "turn_stale",
        payload: { messageId: "msg_2", text: "Khôi phục từ stale sending" },
        status: "sending",
        createdAt: staleUpdatedAt,
        updatedAt: staleUpdatedAt,
      };
      const freshSendingRow: OutboxDeliveryRecord = {
        ...pendingRow,
        id: "obx_fresh",
        turnId: "turn_fresh",
        payload: { messageId: "msg_3", text: "Đang gửi" },
        status: "sending",
        createdAt: freshUpdatedAt,
        updatedAt: freshUpdatedAt,
      };

      await Promise.all([
        repo.enqueueOutboxDelivery(pendingRow),
        repo.enqueueOutboxDelivery(staleSendingRow),
        repo.enqueueOutboxDelivery(freshSendingRow),
      ]);

      const sentRequests: Array<{ url: string; idempotencyKey: string | null }> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const headers = new Headers(init?.headers);
        const parsedBody =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as { chat_id?: number })
            : {};
        sentRequests.push({
          url: String(input),
          idempotencyKey: headers.get("x-atum-idempotency-key"),
        });
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              message_id: 42,
              chat: { id: parsedBody.chat_id ?? 777001, type: "private" },
              from: { id: 1, is_bot: true },
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      });

      const res = await atumOutboxPost(
        new Request("http://127.0.0.1:3100/api/cron/atum-outbox", {
          method: "POST",
          headers: { "X-Cron-Secret": TEST_CRON_SECRET },
        }),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({
        ok: true,
        processed: 2,
        sent: 2,
        skipped: 0,
        failed: 0,
      });
      expect(sentRequests).toHaveLength(2);
      expect(sentRequests.map((r) => r.idempotencyKey).sort()).toEqual([
        "nobitax:turn_pending",
        "nobitax:turn_stale",
      ]);

      const updatedPending = await repo.findOutboxDeliveryByTurnId("turn_pending");
      const updatedStale = await repo.findOutboxDeliveryByTurnId("turn_stale");
      const untouchedFresh = await repo.findOutboxDeliveryByTurnId("turn_fresh");
      expect(updatedPending?.status).toBe("delivered");
      expect(updatedStale?.status).toBe("delivered");
      expect(untouchedFresh?.status).toBe("sending");
    });

    it("blocks delivery with blocked_stale_epoch without sending when link was withdrawn", async () => {
      process.env.ATUM_BOT_TOKEN = "test_atum_bot_token_123";
      const seeded = await seedLinkedAccountWithConsent("acc_obx_2", "mem_2", 9002);

      await repo.enqueueOutboxDelivery({
        id: "obx_withdrawn",
        turnId: "turn_withdrawn",
        accountId: "acc_obx_2",
        surface: "atum_bot",
        targetChatId: 777002,
        linkEpoch: seeded.link.linkEpoch,
        bindingRevision: seeded.link.bindingRevision,
        consentEpoch: seeded.coreEpoch,
        adultConsentEpoch: seeded.adultEpoch,
        payload: { messageId: "msg_w", text: "Should not be sent" },
        status: "pending",
        attempts: 0,
        createdAt: new Date(Date.now() - 10_000).toISOString(),
        updatedAt: new Date(Date.now() - 10_000).toISOString(),
        deliveredAt: null,
      });

      await withdrawAtumAccountLink({ accountId: "acc_obx_2" }, repo);

      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const res = await atumOutboxGet(
        new Request("http://127.0.0.1:3100/api/cron/atum-outbox", {
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        processed: 1,
        sent: 0,
        skipped: 1,
        failed: 0,
      });
      expect(fetchSpy).not.toHaveBeenCalled();

      const row = await repo.findOutboxDeliveryByTurnId("turn_withdrawn");
      expect(row?.status).toBe("blocked_stale_epoch");
    });
  });

  describe("/api/cron/llm-spend-watchdog", () => {
    it("computes 24h LLM spend vs NOBITAX_DAILY_LLM_BUDGET_USD and triggers alert when exceeded", async () => {
      process.env.NOBITAX_DAILY_LLM_BUDGET_USD = "2.5";

      // Seed an older event (>24h ago) that must NOT be counted
      globalThis.__nobitaxLlmUsageEvents = [
        {
          id: "llm_old",
          accountId: null,
          turnId: null,
          model: "test-model",
          purpose: "chat_writer",
          promptTokens: 1000,
          completionTokens: 500,
          cachedTokens: 0,
          reasoningTokens: 0,
          costUsd: 9.99,
          costVnd: 250000,
          createdAt: new Date(Date.now() - 30 * 3600 * 1000).toISOString(),
        },
      ];

      await recordLlmUsageEvent({
        model: "google/gemini-2.5-flash",
        purpose: "chat_writer",
        promptTokens: 1200,
        completionTokens: 400,
        cachedTokens: 0,
        reasoningTokens: 0,
        costUsd: 1.25,
        costVnd: 32000,
      });

      const r1 = await llmWatchdogGet(
        new Request("http://127.0.0.1:3100/api/cron/llm-spend-watchdog", {
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(r1.status).toBe(200);
      const b1 = await r1.json();
      expect(b1).toMatchObject({
        ok: true,
        last24hUsd: 1.25,
        budgetUsd: 2.5,
        alertTriggered: false,
        callsLast24h: 1,
      });

      await recordLlmUsageEvent({
        model: "google/gemini-2.5-flash",
        purpose: "chat_writer",
        promptTokens: 2000,
        completionTokens: 800,
        cachedTokens: 0,
        reasoningTokens: 0,
        costUsd: 1.5,
        costVnd: 38000,
      });

      const r2 = await llmWatchdogPost(
        new Request("http://127.0.0.1:3100/api/cron/llm-spend-watchdog", {
          method: "POST",
          headers: { "X-Cron-Secret": TEST_CRON_SECRET },
        }),
      );
      expect(r2.status).toBe(200);
      const b2 = await r2.json();
      expect(b2).toMatchObject({
        ok: true,
        last24hUsd: 2.75,
        budgetUsd: 2.5,
        alertTriggered: true,
        callsLast24h: 2,
      });

      const logs = await repo.listAuditLogs();
      expect(logs.some((l) => l.eventType === "llm_spend_budget_exceeded")).toBe(true);
    });
  });

  describe("Asus production hardening scripts & Cloudflare docs guards", () => {
    it("deploy-prod.sh refuses unsafe .env.prod (dev auth, PayOS mock, dev-* secrets)", () => {
      const fakeHome = path.join(tempDir, "fake-nobitax-home");
      const envProdPath = path.join(tempDir, ".env.prod");
      writeFileSync(
        envProdPath,
        [
          "NOBITAX_ENV=production",
          "NOBITAX_DEV_AUTH=1",
          "NOBITAX_DEV_PAYOS_MOCK=1",
          "DATABASE_URL=postgresql://nobitax:pass@127.0.0.1:55433/nobitax",
          "NOBITAX_SESSION_SECRET=dev-session-secret-change-me",
          "NOBITAX_STORAGE_SIGNING_KEY=dev-storage-secret-change-me",
          "NOBITAX_WORKER_HMAC_SECRET=dev-worker-secret-change-me",
          "CRON_SECRET=short",
        ].join("\n"),
        "utf8",
      );
      chmodSync(envProdPath, 0o600);

      const proc = spawnSync(
        "bash",
        [path.join(REPO_ROOT, "infra/asus/deploy-prod.sh"), "--remote-phase"],
        {
          env: {
            ...process.env,
            NOBITAX_HOME: fakeHome,
            ENV_FILE: envProdPath,
          },
          encoding: "utf8",
        },
      );

      expect(proc.status).not.toBe(0);
      expect(proc.stderr).toContain("NOBITAX_DEV_AUTH must be '0'");
      expect(proc.stderr).toContain("NOBITAX_DEV_PAYOS_MOCK must be '0'");
      expect(proc.stderr).toContain("NOBITAX_SESSION_SECRET");
      expect(proc.stderr).toContain("CRON_SECRET");
    });

    it("bootstrap-pg17.sh, cloudflare docs, and .env.example contain required production settings", () => {
      const bootstrap = readFileSync(
        path.join(REPO_ROOT, "infra/asus/bootstrap-pg17.sh"),
        "utf8",
      );
      expect(bootstrap).toContain("PG_MAX_CONNECTIONS:-50");
      expect(bootstrap).toContain("shared_buffers = 128MB");

      const ingress = readFileSync(
        path.join(REPO_ROOT, "infra/asus/cloudflared-nobitax-ingress.yml.example"),
        "utf8",
      );
      expect(ingress).toContain("nobitax.atumplatform.com");
      expect(ingress).toContain("http://127.0.0.1:3100");
      expect(ingress).toContain("connectTimeout: 30s");
      expect(ingress).toContain("noTLSVerify: false");

      const tunnelDoc = readFileSync(
        path.join(REPO_ROOT, "infra/asus/cloudflare-tunnel.md"),
        "utf8",
      );
      for (const required of [
        "/api/*",
        "/auth/*",
        "/chat",
        "/kho-ho-so",
        "/profile*",
        "/goi-ho-so",
        "/ho-so/*",
        "/admin",
        "/_next/static/*",
        "/samples/*",
        "https://nobitax.atumplatform.com/api/auth/callback/google",
        "https://nobitax.atumplatform.com/api/commerce/payos-webhook",
      ]) {
        expect(tunnelDoc).toContain(required);
      }

      const envExample = readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
      for (const key of [
        "NOBITAX_ENV=production",
        "NOBITAX_DEV_AUTH=0",
        "NOBITAX_DEV_PAYOS_MOCK=0",
        "NOBITAX_ENABLE_TAX_RESCUE=0",
        "NOBITAX_AUTH_SECRET=",
        "GOOGLE_CLIENT_ID=",
        "GOOGLE_CLIENT_SECRET=",
        "RESEND_API_KEY=",
        "NOBITAX_EMAIL_FROM=",
        "NEXT_PUBLIC_APP_URL=https://nobitax.atumplatform.com",
        "PAYOS_CLIENT_ID=",
        "PAYOS_API_KEY=",
        "PAYOS_CHECKSUM_KEY=",
        "CRON_SECRET=",
        "NOBITAX_DAILY_LLM_BUDGET_USD=",
        "NOBITAX_WORKER_URL=",
        "NOBITAX_WORKER_HMAC_SECRET=",
        "WORKER_MAX_CONCURRENCY=1",
        "NOBITAX_ADMIN_EMAILS=",
      ]) {
        expect(envExample).toContain(key);
      }
    });
  });
});
