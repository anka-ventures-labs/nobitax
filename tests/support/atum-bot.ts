import { POST as webhookPost } from "@/app/api/atum-bot/webhook/route";
import { processAtumBotQueue, resetAtumBotMemoryStore } from "@/lib/atum-bot";
import type { NobitaxRepository } from "@/lib/db";
import { ORIGIN } from "./app-actions";

export const BOT_ID = "nobitax_test_bot";
const SECRET = "webhook-secret-token-for-nobitax-atum-bot";
const ENV = {
  NOBITAX_ATUM_BOT_ENABLED: "true",
  NOBITAX_ATUM_BOT_INLINE_WORKER: "false",
  ATUM_BOT_TOKEN: "123456_test-atum-bot-token-secret",
  ATUM_BOT_ID: BOT_ID,
  ATUM_WEBHOOK_SECRET: SECRET,
  ATUM_LOGIN_LINK_SECRET: "0123456789abcdef0123456789abcdef0123456789abcdef",
  ATUM_BOT_API_BASE_URL: "https://api.atumplatform.com",
  ATUM_BOT_FILE_BASE_URL: "https://api.atumplatform.com",
  NOBITAX_APP_URL: ORIGIN,
} as const;

export interface BotCall {
  method: string;
  body: Record<string, unknown>;
}

/** Drives the real webhook and queue worker against an in-memory Atum Bot API. */
export function createAtumBotQueueHarness(repo: NobitaxRepository) {
  const saved = Object.keys(ENV).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, ENV);
  resetAtumBotMemoryStore(repo);
  const calls: BotCall[] = [];
  let failNextSend = false;
  // Unique per run, because a shared test database keeps earlier updates.
  let updateId = Date.now();
  // The worker spaces retries and chats out, so each run happens a little later.
  let nowMs = Date.now();

  const fetchImpl: typeof fetch = async (input, init) => {
    const method = new URL(String(input instanceof Request ? input.url : input)).pathname
      .split("/")
      .pop()!;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ method, body });
    if (method === "sendMessage" && failNextSend) {
      failNextSend = false;
      return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 1 } }, { status: 429 });
    }
    return Response.json({
      ok: true,
      result:
        method === "sendMessage"
          ? {
              message_id: 9000 + calls.length,
              chat: { id: body.chat_id, type: "private" },
              from: { id: 1, is_bot: true },
            }
          : true,
    });
  };

  const receive = async (
    userId: number,
    text: string,
    extra: Record<string, unknown> = {},
  ): Promise<number> => {
    updateId += 1;
    const response = await webhookPost(
      new Request(`${ORIGIN}/api/atum-bot/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": SECRET,
        },
        body: JSON.stringify({
          update_id: updateId,
          message: {
            message_id: updateId,
            date: 1_797_850_000,
            chat: { id: userId, type: "private" },
            from: { id: userId, is_bot: false, first_name: "Minh" },
            text,
            ...extra,
          },
        }),
      }),
    );
    if (response.status !== 200) throw new Error(`webhook ${response.status}`);
    return updateId;
  };

  const work = (stepMs = 1000, targetUpdateId?: number) => {
    nowMs = Math.max(nowMs, Date.now()) + stepMs;
    return processAtumBotQueue({ botId: BOT_ID, repo, fetchImpl, nowMs, updateId: targetUpdateId });
  };

  return {
    receive,
    work,
    rejectNextDelivery: () => { failNextSend = true; },
    send: async (userId: number, text: string, extra?: Record<string, unknown>) => {
      const id = await receive(userId, text, extra);
      await work();
      return id;
    },
    link: async (userId: number, accountId: string, bindingRevision = 1) => {
      await repo.upsertBotBinding({
        botPersonId: userId,
        accountId,
        bindingRevision,
        chipRevision: 0,
        status: "active",
        updatedAt: new Date().toISOString(),
      });
    },
    messages: () => calls.filter(({ method }) => method === "sendMessage"),
    restore: () => {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

export type AtumBotQueueHarness = ReturnType<typeof createAtumBotQueueHarness>;
