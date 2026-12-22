import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as botLinkGet,
  POST as botLinkPost,
} from "@/app/api/atum-bot/link/route";
import { POST as botWebhookPost } from "@/app/api/atum-bot/webhook/route";
import {
  GET as botWorkerCronGet,
  POST as botWorkerCronPost,
} from "@/app/api/cron/atum-bot-worker/route";
import { devLoginWithEmail, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import {
  buildAtumBotLoginUrl,
  chunkAtumBotReply,
  completeAtumBotQueueItem,
  createAtumBotLoginNonce,
  enqueueAtumBotUpdate,
  failAtumBotQueueItem,
  getAtumBotQueueRow,
  freezeAtumBotQueueReply,
  listAtumBotQueueRows,
  listAtumBotWelcomes,
  MAX_ATUM_BOT_CHUNK_CHARS,
  parseAtumBotUpdate,
  processAtumBotQueue,
  pruneAtumBotData,
  reserveAtumBotWelcome,
  resetAtumBotMemoryStore,
  signAtumBotLoginToken,
  verifyAtumBotLoginToken,
} from "@/lib/atum-bot";
import { recordBaselineConsent } from "@/lib/consent/service";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";

const REPO_ROOT = process.cwd();
const TEST_BOT_ID = "nobitax_test_bot";
const TEST_BOT_TOKEN = "123456_test-atum-bot-token-secret";
const TEST_WEBHOOK_SECRET = "webhook-secret-token-for-nobitax-atum-bot";
const TEST_LOGIN_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_CRON_SECRET = "cron-secret-0123456789abcdef0123456789abcdef";

function sha256File(relPath: string): string {
  const bytes = readFileSync(path.join(REPO_ROOT, relPath));
  return createHash("sha256").update(bytes).digest("hex");
}

function makeWebhookRequest(
  body: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request("https://nobitax.atumplatform.com/api/atum-bot/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET,
      ...(headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

function makePrivateMessageUpdate(overrides?: {
  updateId?: number;
  userId?: number;
  messageId?: number;
  text?: string;
  firstName?: string;
  photo?: Array<{ file_id: string }>;
  caption?: string;
}) {
  const userId = overrides?.userId ?? 700101;
  return {
    update_id: overrides?.updateId ?? 1001,
    message: {
      message_id: overrides?.messageId ?? 501,
      date: 1797850000,
      chat: { id: userId, type: "private" },
      from: {
        id: userId,
        is_bot: false,
        first_name: overrides?.firstName ?? "Minh",
      },
      ...(overrides?.photo
        ? { photo: overrides.photo, ...(overrides.caption ? { caption: overrides.caption } : {}) }
        : { text: overrides?.text ?? "Xin chào Nobi, hạn nộp thuế TNCN khi nào?" }),
    },
  };
}

interface SentBotCall {
  method: string;
  idempotencyKey: string | null;
  body: Record<string, unknown>;
}

function createMockAtumFetch(options?: {
  onSendMessage?: (
    call: SentBotCall,
    attemptIndex: number,
  ) => Response | Promise<Response>;
  getFileResponse?: (fileId: string) => Response | Promise<Response>;
  fileDownloadResponse?: (filePath: string) => Response | Promise<Response>;
}) {
  const calls: SentBotCall[] = [];
  let sendCount = 0;

  const fetchImpl: typeof fetch = async (input, init) => {
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const url = new URL(urlStr);

    if (url.pathname.startsWith("/file/")) {
      const filePath = url.pathname.slice("/file/".length);
      if (options?.fileDownloadResponse) {
        return options.fileDownloadResponse(filePath);
      }
      return new Response("not found", { status: 404 });
    }

    const method = url.pathname.split("/").pop() ?? "";
    const parsedBody =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const headers = new Headers(init?.headers);
    const idempotencyKey = headers.get("x-atum-idempotency-key");

    const call: SentBotCall = { method, idempotencyKey, body: parsedBody };
    calls.push(call);

    if (method === "sendChatAction") {
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (method === "getFile") {
      if (options?.getFileResponse) {
        return options.getFileResponse(String(parsedBody.file_id ?? ""));
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: { file_path: "media/photo_ok.png", file_size: 16 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (method === "sendMessage") {
      sendCount += 1;
      if (options?.onSendMessage) {
        return options.onSendMessage(call, sendCount);
      }
      const chatId = Number(parsedBody.chat_id ?? 1);
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            message_id: 9000 + sendCount,
            chat: { id: chatId, type: "private" },
            from: { id: 1, is_bot: true },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ ok: false, error_code: 404, description: "Not Found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };

  return { fetchImpl, calls };
}

describe("Slice A1 — Atum Bot API DM Channel, Look Pack & Registration Manifests", () => {
  let repo: MemoryNobitaxRepository;

  const envKeys = [
    "NOBITAX_ATUM_BOT_ENABLED",
    "ATUM_BOT_TOKEN",
    "ATUM_BOT_ID",
    "ATUM_BOT_REGISTRATION_ID",
    "ATUM_WEBHOOK_SECRET",
    "ATUM_LOGIN_LINK_SECRET",
    "ATUM_BOT_API_BASE_URL",
    "ATUM_BOT_FILE_BASE_URL",
    "NOBITAX_APP_URL",
    "CRON_SECRET",
    "NOBITAX_ATUM_BOT_INLINE_WORKER",
  ] as const;

  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
    }
    repo = resetRepository();
    resetAtumBotMemoryStore(repo);

    process.env.NOBITAX_ATUM_BOT_ENABLED = "true";
    process.env.ATUM_BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.ATUM_BOT_ID = TEST_BOT_ID;
    process.env.ATUM_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    process.env.ATUM_LOGIN_LINK_SECRET = TEST_LOGIN_SECRET;
    process.env.ATUM_BOT_API_BASE_URL = "https://api.atumplatform.com";
    process.env.ATUM_BOT_FILE_BASE_URL = "https://api.atumplatform.com";
    process.env.NOBITAX_APP_URL = "https://nobitax.atumplatform.com";
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    process.env.NOBITAX_ATUM_BOT_INLINE_WORKER = "false";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  describe("Webhook admission, auth & idempotency", () => {
    it("fails closed 404 when NOBITAX_ATUM_BOT_ENABLED is not 'true' without touching DB", async () => {
      delete process.env.NOBITAX_ATUM_BOT_ENABLED;
      const findSpy = vi.spyOn(repo, "findBotBinding");
      const auditSpy = vi.spyOn(repo, "appendAuditLog");

      const res = await botWebhookPost(
        makeWebhookRequest(makePrivateMessageUpdate()),
      );
      expect(res.status).toBe(404);
      expect(findSpy).not.toHaveBeenCalled();
      expect(auditSpy).not.toHaveBeenCalled();
      expect(await listAtumBotQueueRows(TEST_BOT_ID, repo)).toHaveLength(0);
    });

    it("rejects missing or mismatched X-Telegram-Bot-Api-Secret-Token with 401", async () => {
      const badRes = await botWebhookPost(
        makeWebhookRequest(makePrivateMessageUpdate(), {
          "x-telegram-bot-api-secret-token": "wrong-secret",
        }),
      );
      expect(badRes.status).toBe(401);

      const missingRes = await botWebhookPost(
        new Request("https://nobitax.atumplatform.com/api/atum-bot/webhook", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(makePrivateMessageUpdate()),
        }),
      );
      expect(missingRes.status).toBe(401);

      delete process.env.ATUM_WEBHOOK_SECRET;
      const unconfiguredRes = await botWebhookPost(
        makeWebhookRequest(makePrivateMessageUpdate()),
      );
      expect(unconfiguredRes.status).toBe(401);
    });

    it("ignores group chats, bots, and unsupported update kinds with 200 { ok: true }", async () => {
      const groupRes = await botWebhookPost(
        makeWebhookRequest({
          update_id: 2001,
          message: {
            message_id: 10,
            date: 1797850000,
            chat: { id: -10099, type: "group" },
            from: { id: 700101, is_bot: false, first_name: "Lan" },
            text: "Hello group",
          },
        }),
      );
      expect(groupRes.status).toBe(200);
      expect(await groupRes.json()).toEqual({ ok: true });

      const botSenderRes = await botWebhookPost(
        makeWebhookRequest({
          update_id: 2002,
          message: {
            message_id: 11,
            date: 1797850000,
            chat: { id: 700102, type: "private" },
            from: { id: 700102, is_bot: true, first_name: "Bot" },
            text: "Loop message",
          },
        }),
      );
      expect(botSenderRes.status).toBe(200);

      const stickerRes = await botWebhookPost(
        makeWebhookRequest({
          update_id: 2003,
          message: {
            message_id: 12,
            date: 1797850000,
            chat: { id: 700103, type: "private" },
            from: { id: 700103, is_bot: false, first_name: "An" },
            sticker: { file_id: "stk_1" },
          },
        }),
      );
      expect(stickerRes.status).toBe(200);

      expect(await listAtumBotQueueRows(TEST_BOT_ID, repo)).toHaveLength(0);
      expect(parseAtumBotUpdate({ update_id: 1, message: { chat: { type: "group" } } })).toBeNull();
    });

    it("handles readAtumChipDismiss and updates bot binding chipRevision", async () => {
      const { account } = await devLoginWithEmail({ email: "chip@nobitax.test" }, repo);
      await repo.upsertBotBinding({
        botPersonId: 881001,
        accountId: account.id,
        bindingRevision: 1,
        chipRevision: 1,
        status: "active",
        updatedAt: new Date().toISOString(),
      });

      const res = await botWebhookPost(
        makeWebhookRequest({
          update_id: 3001,
          chip_dismiss: {
            chat: { id: 881001, type: "private" },
            from: { id: 881001, is_bot: false },
            date: 1797850100,
            chip_id: "starter_vault",
            instance_id: "chip_0123456789abcdef1234",
            revision: 4,
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });

      const updated = await repo.findBotBinding(881001);
      expect(updated?.chipRevision).toBe(4);
      const audits = await repo.listAuditLogs(account.id);
      expect(audits.some((a) => a.eventType === "atum_bot_chip_dismissed")).toBe(true);
      expect(await listAtumBotQueueRows(TEST_BOT_ID, repo)).toHaveLength(0);
    });

    it("deduplicates repeated (bot_id, update_id) deliveries idempotently", async () => {
      const payload = makePrivateMessageUpdate({ updateId: 4001, userId: 770001 });
      const first = await botWebhookPost(makeWebhookRequest(payload));
      expect(first.status).toBe(200);

      const second = await botWebhookPost(makeWebhookRequest(payload));
      expect(second.status).toBe(200);
      expect(await second.json()).toEqual({ ok: true });

      const rows = await listAtumBotQueueRows(TEST_BOT_ID, repo);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.updateId).toBe(4001);
      expect(rows[0]!.status).toBe("pending");
    });
  });

  describe("Unlinked welcome throttle & signed login-link roundtrip", () => {
    it("enforces 30s spacing and max 2 welcomes per 24h without creating synthetic accounts or calling LLM", async () => {
      const baseNow = Date.UTC(2026, 11, 21, 10, 0, 0);
      const userId = 900555;
      const { fetchImpl, calls } = createMockAtumFetch();
      const writerSpy = vi.fn(async () => "Should never run");

      // 1st message at t=0 -> welcome sent with native URL button (no raw URL in text)
      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 5001,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 1,
          messageText: "Xin chào",
          firstName: "Hùng",
          nowMs: baseNow,
        },
        repo,
      );
      const r1 = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl,
        repo,
        nowMs: baseNow,
        hooks: { writer: writerSpy },
      });
      expect(r1).toMatchObject({ ok: true, processed: 1, sent: 1, welcomed: 1, failed: 0 });
      expect(writerSpy).not.toHaveBeenCalled();

      const firstSend = calls.find((c) => c.method === "sendMessage");
      expect(firstSend).toBeDefined();
      expect(firstSend!.idempotencyKey).toBe(`${TEST_BOT_ID}:5001:0`);
      expect(firstSend!.body.text).toBe(
        "Chào bạn! Mình là Nobitax — trợ lý AI chuyên về thuế Việt Nam. Mình có thể giúp bạn tra cứu quy định thuế có trích dẫn điều khoản, tính thuế, rà soát rủi ro tuân thủ và chuẩn bị hồ sơ kê khai ngay trong cuộc trò chuyện này.\n\nBấm nút bên dưới để đăng nhập hoặc liên kết tài khoản Nobitax và bắt đầu nhé.",
      );
      const keyboard = (
        firstSend!.body.reply_markup as {
          inline_keyboard: Array<Array<{ text: string; url: string }>>;
        }
      ).inline_keyboard;
      expect(keyboard[0]![0]!.text).toBe("Đăng nhập Nobitax");
      expect(keyboard[0]![0]!.url).toMatch(
        /^https:\/\/nobitax\.atumplatform\.com\/api\/atum-bot\/link\?token=/,
      );

      // 2nd message at t+15s -> blocked by 30s minimum spacing
      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 5002,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 2,
          messageText: "Alo?",
          firstName: "Hùng",
          nowMs: baseNow + 15_000,
        },
        repo,
      );
      const r2 = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl,
        repo,
        nowMs: baseNow + 15_000,
        hooks: { writer: writerSpy },
      });
      expect(r2).toMatchObject({ ok: true, processed: 1, sent: 0, welcomed: 0, skipped: 1 });

      // 3rd message at t+40s -> 2nd welcome allowed within 24h
      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 5003,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 3,
          messageText: "Cho mình hỏi thuế",
          firstName: "Hùng",
          nowMs: baseNow + 40_000,
        },
        repo,
      );
      const r3 = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl,
        repo,
        nowMs: baseNow + 40_000,
        hooks: { writer: writerSpy },
      });
      expect(r3).toMatchObject({ ok: true, processed: 1, sent: 1, welcomed: 1, skipped: 0 });

      // 4th message at t+2h -> blocked by 2/24h cap
      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 5004,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 4,
          messageText: "Hỏi tiếp",
          firstName: "Hùng",
          nowMs: baseNow + 2 * 60 * 60 * 1000,
        },
        repo,
      );
      const r4 = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl,
        repo,
        nowMs: baseNow + 2 * 60 * 60 * 1000,
        hooks: { writer: writerSpy },
      });
      expect(r4).toMatchObject({ ok: true, processed: 1, sent: 0, welcomed: 0, skipped: 1 });
      expect(writerSpy).not.toHaveBeenCalled();
      expect(await repo.findBotBinding(userId)).toBeNull();
    });

    it("completes full /api/atum-bot/link roundtrip: logged-out cookie redirect -> logged-in binding -> replay rejected", async () => {
      const pairwiseUserId = 900777;
      const nowMs = Date.now();
      const nonce = await createAtumBotLoginNonce(
        {
          botId: TEST_BOT_ID,
          pairwiseUserId,
          chatId: pairwiseUserId,
          expiresAt: new Date(nowMs + 10 * 60 * 1000).toISOString(),
          nowMs,
        },
        repo,
      );
      const loginUrl = buildAtumBotLoginUrl({
        nonceId: nonce.nonceId,
        botId: TEST_BOT_ID,
        pairwiseUserId,
        chatId: pairwiseUserId,
        issuedAt: nowMs,
        expiresAt: nowMs + 10 * 60 * 1000,
      });

      const token = new URL(loginUrl).searchParams.get("token")!;
      const verified = verifyAtumBotLoginToken(token, {
        nowMs,
        expectedBotId: TEST_BOT_ID,
      });
      expect(verified.nonceId).toBe(nonce.nonceId);
      expect(verified.pairwiseUserId).toBe(pairwiseUserId);

      // Tampered token fails verification and returns 401
      const tamperedRes = await botLinkGet(
        new Request(
          `https://nobitax.atumplatform.com/api/atum-bot/link?token=${encodeURIComponent(token + "x")}`,
        ),
      );
      expect(tamperedRes.status).toBe(401);

      // Step 1: Logged-out visitor hits GET /api/atum-bot/link?token=... -> 303 to /login?next=... + HttpOnly path-scoped cookie
      const unauthRes = await botLinkGet(new Request(loginUrl));
      expect(unauthRes.status).toBe(303);
      expect(unauthRes.headers.get("location")).toBe(
        "https://nobitax.atumplatform.com/login?next=%2Fapi%2Fatum-bot%2Flink",
      );
      const setCookie = unauthRes.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("nobitax_atum_bot_link=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Path=/api/atum-bot/link");
      expect(setCookie).toMatch(/Max-Age=\d+/);

      const cookiePair = setCookie.split(";")[0]!;

      // Step 2: Visitor signs in and returns to GET /api/atum-bot/link with cookie -> 303 to /chat?atumLinked=1 + binding saved
      const { rawToken, account } = await devLoginWithEmail(
        { email: "linked-bot@nobitax.test" },
        repo,
      );
      const confirmRes = await botLinkGet(
        new Request("https://nobitax.atumplatform.com/api/atum-bot/link", {
          headers: {
            cookie: `${cookiePair}; ${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
          },
        }),
      );
      expect(confirmRes.status).toBe(200);
      expect(await confirmRes.text()).toContain(nonce.nonceId);
      expect(await repo.findBotBinding(pairwiseUserId)).toBeNull();
      const confirm = (origin: string) => botLinkPost(
        new Request("https://nobitax.atumplatform.com/api/atum-bot/link", {
          method: "POST",
          headers: { origin, cookie: `${cookiePair}; ${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}` },
          body: new URLSearchParams({ nonce: nonce.nonceId }),
        }),
      );
      expect((await confirm("https://other.example")).status).toBe(403);
      const syncCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        );
        const method = url.pathname.split("/").pop() ?? "";
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        syncCalls.push({ method, body });
        if (method === "getLinkAttempt") {
          return new Response(JSON.stringify({ ok: true, result: null }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (method === "reportBinding") {
          return new Response(
            JSON.stringify({
              ok: true,
              result: {
                applied: true,
                stale: false,
                duplicate: false,
                binding_revision: 1,
                linked: true,
                link_confirmed: true,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      });

      const authRes = await confirm("https://nobitax.atumplatform.com");
      expect(authRes.status).toBe(303);
      expect(authRes.headers.get("location")).toBe(
        "https://nobitax.atumplatform.com/chat?atumLinked=1",
      );
      expect(authRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
      expect(syncCalls.some((c) => c.method === "reportBinding")).toBe(true);

      const binding = await repo.findBotBinding(pairwiseUserId);
      expect(binding).not.toBeNull();
      expect(binding!.accountId).toBe(account.id);
      expect(binding!.status).toBe("active");
      expect(binding!.bindingRevision).toBe(1);
      expect(binding!.chipRevision).toBe(0);

      // Step 3: Replay of the exact same token via POST is rejected with 409
      const replayRes = await confirm("https://nobitax.atumplatform.com");
      expect(replayRes.status).toBe(409);
      expect(await replayRes.json()).toMatchObject({
        ok: false,
        error: "link_already_used",
      });

      // Expired token fails verification
      const expiredToken = signAtumBotLoginToken({
        nonceId: "nonce_expired_1234",
        botId: TEST_BOT_ID,
        pairwiseUserId,
        chatId: pairwiseUserId,
        issuedAt: nowMs - 20 * 60 * 1000,
        expiresAt: nowMs - 10 * 60 * 1000,
      });
      expect(() =>
        verifyAtumBotLoginToken(expiredToken, { nowMs }),
      ).toThrow();
    });
  });

  describe("Linked turn execution, chunking, 429 retry_after, photos & cron", () => {
    async function setupLinkedAccount(pairwiseUserId: number) {
      const { account } = await devLoginWithEmail(
        { email: `user-${pairwiseUserId}@nobitax.test`, displayName: "Thuế User" },
        repo,
      );
      await recordBaselineConsent(
        {
          accountId: account.id,
          locale: "vi",
          coreAccepted: true,
          adultAccepted: true,
          termsAccepted: true,
          memoryOptIn: false,
          deadlineAlertsOptIn: false,
          surface: "web",
        },
        repo,
      );
      await createSelfTaxEntity(
        {
          accountId: account.id,
          entityType: "salaried",
          customName: "Thu nhập lương 2026",
          taxYear: 2026,
        },
        repo,
      );
      await repo.upsertBotBinding({
        botPersonId: pairwiseUserId,
        accountId: account.id,
        bindingRevision: 1,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });
      return account;
    }

    it("discards frozen replies after a bot binding changes", async () => {
      const userId = 810009;
      const original = await setupLinkedAccount(userId);
      await enqueueAtumBotUpdate({
        botId: TEST_BOT_ID, updateId: 6111, pairwiseUserId: userId,
        chatId: userId, messageId: 71, messageText: "test",
      }, repo);
      await freezeAtumBotQueueReply({
        botId: TEST_BOT_ID, updateId: 6111,
        frozenReply: { kind: "reply", chunks: ["private"], accountId: original.id, bindingRevision: 1 },
      }, repo);
      const other = await setupLinkedAccount(userId + 1);
      await repo.upsertBotBinding({
        botPersonId: userId, accountId: other.id, bindingRevision: 2, chipRevision: 0,
        status: "active", updatedAt: new Date().toISOString(),
      });
      const mock = createMockAtumFetch();
      const result = await processAtumBotQueue({ repo, fetchImpl: mock.fetchImpl });
      expect(result.skipped).toBe(1);
      expect(mock.calls).toHaveLength(0);
    });

    it("executes commerceFree turn, chunks replies <= 3800 chars, handles 429 retry_after without re-running LLM", async () => {
      const userId = 810001;
      await setupLinkedAccount(userId);

      // Build a multi-paragraph reply > 4500 chars that requires 2 chunks (<= 3800 each)
      const para =
        "Theo Nghị định 126/2020/NĐ-CP và Luật Quản lý thuế 38/2019/QH14 (cập nhật 2026), cá nhân trực tiếp quyết toán thuế TNCN nộp hồ sơ chậm nhất ngày cuối cùng của tháng thứ 4 kể từ ngày kết thúc năm dương lịch. Bạn cần tự đối chiếu với văn bản pháp luật gốc trước khi kê khai.";
      const longReply = Array.from({ length: 20 }, (_, i) => `${i + 1}. ${para}`).join("\n\n");
      expect(longReply.length).toBeGreaterThan(MAX_ATUM_BOT_CHUNK_CHARS);
      const expectedChunks = chunkAtumBotReply(longReply, MAX_ATUM_BOT_CHUNK_CHARS);
      expect(expectedChunks.length).toBeGreaterThanOrEqual(2);
      for (const c of expectedChunks) {
        expect(c.length).toBeLessThanOrEqual(MAX_ATUM_BOT_CHUNK_CHARS);
      }

      const writerSpy = vi.fn(async () => longReply);
      const baseNow = Date.UTC(2026, 11, 21, 12, 0, 0);

      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 6001,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 61,
          messageText: "Khi nào phải quyết toán thuế TNCN?",
          firstName: "An",
          nowMs: baseNow,
        },
        repo,
      );

      // First worker tick: Atum returns 429 with retry_after: 15 on first sendMessage
      const firstMock = createMockAtumFetch({
        onSendMessage: () =>
          new Response(
            JSON.stringify({
              ok: false,
              error_code: 429,
              description: "Too Many Requests",
              parameters: { retry_after: 15 },
            }),
            { status: 429, headers: { "content-type": "application/json" } },
          ),
      });

      const tick1 = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl: firstMock.fetchImpl,
        repo,
        nowMs: baseNow,
        chunkRefillDelayMs: 0,
        hooks: { writer: writerSpy },
      });
      expect(tick1).toMatchObject({ ok: true, processed: 0, sent: 0, failed: 1 });
      expect(writerSpy).toHaveBeenCalledTimes(1);

      const failedRow = await getAtumBotQueueRow(TEST_BOT_ID, 6001, repo);
      expect(failedRow?.status).toBe("failed");
      expect(failedRow?.attempts).toBe(1);
      expect(Date.parse(failedRow!.nextAttemptAt)).toBe(baseNow + 15_000);
      expect(failedRow?.frozenReplyJson?.kind).toBe("reply");
      if (failedRow?.frozenReplyJson?.kind === "reply") {
        expect(await repo.findOutboxDeliveryByTurnId(failedRow.frozenReplyJson.turnId!)).toBeNull();
      }

      // Tick too early (t+5s): nothing runnable yet
      const earlyMock = createMockAtumFetch();
      const tickEarly = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl: earlyMock.fetchImpl,
        repo,
        nowMs: baseNow + 5_000,
        chunkRefillDelayMs: 0,
        hooks: { writer: writerSpy },
      });
      expect(tickEarly.processed).toBe(0);
      expect(earlyMock.calls).toHaveLength(0);

      // Retry tick at t+16s: delivers exact frozen chunks with deterministic idempotency keys, NEVER re-running LLM!
      const retryMock = createMockAtumFetch();
      const tick2 = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl: retryMock.fetchImpl,
        repo,
        nowMs: baseNow + 16_000,
        chunkRefillDelayMs: 0,
        hooks: { writer: writerSpy },
      });
      expect(tick2).toMatchObject({ ok: true, processed: 1, sent: 1, failed: 0 });
      expect(writerSpy).toHaveBeenCalledTimes(1); // Strictly NOT re-called!

      const sendCalls = retryMock.calls.filter((c) => c.method === "sendMessage");
      expect(sendCalls.length).toBe(expectedChunks.length);
      for (let i = 0; i < sendCalls.length; i += 1) {
        expect(sendCalls[i]!.idempotencyKey).toBe(`${TEST_BOT_ID}:6001:${i}`);
        expect(String(sendCalls[i]!.body.text).length).toBeLessThanOrEqual(
          MAX_ATUM_BOT_CHUNK_CHARS,
        );
      }
      const doneRow = await getAtumBotQueueRow(TEST_BOT_ID, 6001, repo);
      expect(doneRow?.status).toBe("done");
    });

    it("validates inbound photos (accepts valid PNG <= 4MB; rejects unsupported/oversized without logging file_id)", async () => {
      const userId = 810002;
      await setupLinkedAccount(userId);
      const baseNow = Date.UTC(2026, 11, 21, 13, 0, 0);

      const pngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]);

      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 6101,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 71,
          messageText: "Xem giúp hóa đơn này",
          photoFileId: "secret_file_id_valid_png",
          firstName: "Mai",
          nowMs: baseNow,
        },
        repo,
      );

      const writerSpy = vi.fn(
        async () =>
          "Mình đã nhận thông tin ảnh chứng từ của bạn. Bạn vui lòng tải chứng từ lên Kho hồ sơ để đối soát chi tiết theo quy định hiện hành.",
      );
      const validMock = createMockAtumFetch({
        getFileResponse: () =>
          new Response(
            JSON.stringify({
              ok: true,
              result: { file_path: "media/receipt_1.png", file_size: pngBytes.byteLength },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        fileDownloadResponse: () =>
          new Response(pngBytes, {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      });

      const okRes = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl: validMock.fetchImpl,
        repo,
        nowMs: baseNow,
        hooks: { writer: writerSpy },
      });
      expect(okRes).toMatchObject({ ok: true, processed: 1, sent: 1, failed: 0 });
      expect(writerSpy).toHaveBeenCalledTimes(1);

      // Oversized photo (> 4 MB) refused cleanly without calling LLM or leaking file_id
      await enqueueAtumBotUpdate(
        {
          botId: TEST_BOT_ID,
          updateId: 6102,
          pairwiseUserId: userId,
          chatId: userId,
          messageId: 72,
          messageText: "",
          photoFileId: "secret_file_id_too_big",
          firstName: "Mai",
          nowMs: baseNow + 1000,
        },
        repo,
      );
      const bigMock = createMockAtumFetch({
        getFileResponse: () =>
          new Response(
            JSON.stringify({
              ok: true,
              result: {
                file_path: "media/huge.jpg",
                file_size: 5 * 1024 * 1024,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      });
      const bigRes = await processAtumBotQueue({
        botId: TEST_BOT_ID,
        fetchImpl: bigMock.fetchImpl,
        repo,
        nowMs: baseNow + 1000,
        hooks: { writer: writerSpy },
      });
      expect(bigRes).toMatchObject({ ok: true, processed: 1, sent: 1, failed: 0 });
      expect(writerSpy).toHaveBeenCalledTimes(1); // Not called for oversized photo
      const refusalSend = bigMock.calls.find((c) => c.method === "sendMessage");
      expect(String(refusalSend?.body.text)).toContain("4 MB");
      expect(String(refusalSend?.body.text)).not.toContain("secret_file_id_too_big");
    });

    it("guards /api/cron/atum-bot-worker with CRON_SECRET and prunes 30-day done/skipped/welcome rows", async () => {
      // Unauthenticated cron request -> 401
      const unauth = await botWorkerCronPost(
        new Request("https://nobitax.atumplatform.com/api/cron/atum-bot-worker", {
          method: "POST",
        }),
      );
      expect(unauth.status).toBe(401);

      // Seed 35-day-old done, skipped, failed, welcome rows + 5-day-old done row
      const nowMs = Date.now();
      const oldMs = nowMs - 35 * 24 * 60 * 60 * 1000;
      const recentMs = nowMs - 5 * 24 * 60 * 60 * 1000;

      await enqueueAtumBotUpdate(
        { botId: TEST_BOT_ID, updateId: 7001, pairwiseUserId: 11, chatId: 11, messageId: 1, messageText: "old done", nowMs: oldMs },
        repo,
      );
      await completeAtumBotQueueItem({ botId: TEST_BOT_ID, updateId: 7001, status: "done", nowMs: oldMs }, repo);

      await enqueueAtumBotUpdate(
        { botId: TEST_BOT_ID, updateId: 7002, pairwiseUserId: 12, chatId: 12, messageId: 2, messageText: "old skipped", nowMs: oldMs },
        repo,
      );
      await completeAtumBotQueueItem({ botId: TEST_BOT_ID, updateId: 7002, status: "skipped", nowMs: oldMs }, repo);

      await enqueueAtumBotUpdate(
        { botId: TEST_BOT_ID, updateId: 7003, pairwiseUserId: 13, chatId: 13, messageId: 3, messageText: "old failed", nowMs: oldMs },
        repo,
      );
      await failAtumBotQueueItem(
        {
          botId: TEST_BOT_ID,
          updateId: 7003,
          attempts: 5,
          nextAttemptAt: new Date(oldMs).toISOString(),
          lastError: "terminal_test",
          nowMs: oldMs,
        },
        repo,
      );

      await enqueueAtumBotUpdate(
        { botId: TEST_BOT_ID, updateId: 7004, pairwiseUserId: 14, chatId: 14, messageId: 4, messageText: "recent done", nowMs: recentMs },
        repo,
      );
      await completeAtumBotQueueItem({ botId: TEST_BOT_ID, updateId: 7004, status: "done", nowMs: recentMs }, repo);

      await reserveAtumBotWelcome({ botId: TEST_BOT_ID, pairwiseUserId: 15, nowMs: oldMs }, repo);
      await reserveAtumBotWelcome({ botId: TEST_BOT_ID, pairwiseUserId: 16, nowMs: recentMs }, repo);

      // Authorized cron GET runs worker + 30-day prune
      const cronRes = await botWorkerCronGet(
        new Request("https://nobitax.atumplatform.com/api/cron/atum-bot-worker", {
          method: "GET",
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(cronRes.status).toBe(200);
      const cronJson = await cronRes.json();
      expect(cronJson).toMatchObject({
        ok: true,
        processed: 0,
        sent: 0,
        welded: 0,
        pruned: 3, // 2 old queue rows (done + skipped) + 1 old welcome row
        failed: 0,
      });

      // Verify old done/skipped pruned, old failed & recent done preserved
      expect(await getAtumBotQueueRow(TEST_BOT_ID, 7001, repo)).toBeNull();
      expect(await getAtumBotQueueRow(TEST_BOT_ID, 7002, repo)).toBeNull();
      expect((await getAtumBotQueueRow(TEST_BOT_ID, 7003, repo))?.status).toBe("failed");
      expect((await getAtumBotQueueRow(TEST_BOT_ID, 7004, repo))?.status).toBe("done");

      const remainingWelcomes = await listAtumBotWelcomes(TEST_BOT_ID, undefined, repo);
      expect(remainingWelcomes).toHaveLength(1);
      expect(remainingWelcomes[0]!.pairwiseUserId).toBe(16);

      // Direct pruneAtumBotData call returns 0 when already clean
      const secondPrune = await pruneAtumBotData({ nowMs }, repo);
      expect(secondPrune.totalPruned).toBe(0);
    });
  });

  describe("Look Pack & Deploy Registration Manifests verification", () => {
    it("validates docs/atum-look-pack/nobitax.submission.json and sanitized SVG asset", () => {
      const lookPack = JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, "docs/atum-look-pack/nobitax.submission.json"),
          "utf8",
        ),
      );
      expect(lookPack.profile).toBe("atum.look-pack/1");
      expect(lookPack.name).toEqual({ vi: "Nobitax", en: "Nobitax" });
      expect(lookPack.accent.light).toBe("#26386B");
      expect(lookPack.accent.dark).toBe("#FFD666");
      expect(lookPack.chat.background.light.base).toBe("#FBF8F0");
      expect(lookPack.chat.tokens.colors.owner_bubble).toBe("#FFF3C4");
      expect(lookPack.chat.tokens.colors.app_bubble).toBe("#FFFFFF");
      expect(lookPack.chat.tokens.composer.action).toBe("#26386B");
      expect(lookPack.chat.tokens.fonts).toEqual({
        ui: "be-vietnam-pro",
        body: "literata",
      });
      expect(lookPack.start_card.band.base).toBe("#26386B");
      expect(lookPack.panel.background.light.base).toBe("#26386B");
      expect(lookPack.regions).toEqual({});

      const svgPath = path.join(
        REPO_ROOT,
        "docs/atum-look-pack/nobitax-glasses-lattice-atum.svg",
      );
      const svg = readFileSync(svgPath, "utf8");
      expect(svg).toContain("<svg");
      expect(svg).toContain("viewBox=");
      expect(svg).toContain("<circle");
      expect(svg).toContain("<path");
      expect(svg.length).toBeLessThan(8_192);
      expect(svg).not.toMatch(/<script|foreignObject|xlink:href|\bhref=|javascript:|data:/i);
    });

    it("validates all deploy/atum-*.json manifests and SHA-256 pins against vendor/atum/SHA256SUMS", () => {
      const shaLines = readFileSync(
        path.join(REPO_ROOT, "vendor/atum/SHA256SUMS"),
        "utf8",
      )
        .trim()
        .split("\n")
        .map((line) => line.trim().split(/\s+/));
      const sums = new Map<string, string>(
        shaLines.map(([hash, file]) => [file!, hash!]),
      );

      const expectedProtocolSha = sums.get("atum-protocol-0.7.18.tgz");
      const expectedLaunchContractSha = sums.get("app-launch-contract.json");
      expect(expectedProtocolSha).toBe(
        sha256File("vendor/atum/atum-protocol-0.7.18.tgz"),
      );
      expect(expectedLaunchContractSha).toBe(
        sha256File("vendor/atum/app-launch-contract.json"),
      );

      const surface = JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, "deploy/atum-registration/surface.json"),
          "utf8",
        ),
      );
      expect(surface.web_origin).toBe("https://nobitax.atumplatform.com");
      expect(surface.panel_menu.map((m: { id: string }) => m.id)).toEqual([
        "chat",
        "vault",
        "risk",
      ]);
      expect(surface.composer_actions.map((m: { id: string }) => m.id)).toEqual([
        "vault",
        "risk",
      ]);
      expect(surface.ios_non_commerce_route_ids).toEqual([
        "chat-reader",
        "vault-reader",
        "risk-reader",
      ]);
      expect(surface.chat_chips).toBe(true);
      expect(surface.starter_chips).toHaveLength(2);

      const turnProvider = JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, "deploy/atum-turn-provider.json"),
          "utf8",
        ),
      );
      expect(turnProvider.schema).toBe("nobitax.atum-turn-provider/1");
      expect(turnProvider.enabled).toBe(false);
      expect(turnProvider.protocol_package).toEqual({
        name: "@atum/protocol",
        version: "0.7.18",
        sha256: expectedProtocolSha,
      });
      expect(turnProvider.supported_profiles).toEqual([
        "atum.turn-memory/1",
        "atum.turn-advisory/1",
        "atum.turn-room/1",
        "atum.turn-room/2",
      ]);

      const accountClaims = JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, "deploy/atum-account-claims.json"),
          "utf8",
        ),
      );
      expect(accountClaims.schema).toBe("nobitax.atum-account-claims/1");
      expect(accountClaims.enabled).toBe(false);
      expect(accountClaims.claim_profile).toBe("atum.claims/2");
      expect(accountClaims.lifecycle_profile).toBe("atum.app-lifecycle/2");
      expect(accountClaims.lifecycle_endpoint).toBe("/api/atum/link-events");
      expect(accountClaims.return_uri).toBe(
        "https://nobitax.atumplatform.com/atum/lien-ket/hoan-tat",
      );

      const appLaunch = JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, "deploy/atum-app-launch.json"),
          "utf8",
        ),
      );
      expect(appLaunch.schema).toBe("nobitax.atum-app-launch/1");
      expect(appLaunch.enabled).toBe(false);
      expect(appLaunch.launch_path).toBe("/atum/launch");
      expect(appLaunch.panel_launch_path).toBe("/atum/launch/panel");
      expect(appLaunch.contract).toEqual({
        path: "vendor/atum/app-launch-contract.json",
        sha256: expectedLaunchContractSha,
      });
      expect(appLaunch.session_routes).toEqual({
        chat: "/chat",
        "chat-reader": "/chat?embedded=1&commerceFree=1",
        vault: "/kho-ho-so",
        "vault-reader": "/kho-ho-so?embedded=1&commerceFree=1",
        risk: "/rui-ro",
        "risk-reader": "/rui-ro?embedded=1&commerceFree=1",
      });
    });
  });
});
