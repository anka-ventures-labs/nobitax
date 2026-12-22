/**
 * Atum Bot API DM webhook (`POST /api/atum-bot/webhook`).
 *
 * - Fails closed 404 when `NOBITAX_ATUM_BOT_ENABLED !== "true"` without touching DB.
 * - Constant-time verifies `X-Telegram-Bot-Api-Secret-Token` against `ATUM_WEBHOOK_SECRET` (401 on mismatch).
 * - Handles `readAtumChipDismiss` via `@anka-ventures/expert-atum/bot-api`.
 * - Ignores group chats and unsupported update kinds with `200 { ok: true }`.
 * - Durably inserts `(bot_id, update_id)` into `atum_bot_queue` (idempotent on duplicate `23505`).
 * - Triggers targeted worker best-effort without failing the `200 { ok: true }` ack.
 */

import { readAtumChipDismiss } from "@anka-ventures/expert-atum/bot-api";
import { after, NextResponse } from "next/server";
import {
  enqueueAtumBotUpdate,
  getAtumBotConfig,
  isAtumBotEnabled,
  isGroupChatUpdate,
  parseAtumBotUpdate,
  processAtumBotQueue,
  verifyAtumWebhookSecret,
} from "@/lib/atum-bot";
import { getRepository, resolvePgExecutor } from "@/lib/db";

export const runtime = "nodejs";
export const maxDuration = 60;

function scheduleTargetedWorker(botId: string, updateId: number): void {
  if (process.env.NOBITAX_ATUM_BOT_INLINE_WORKER === "false") {
    return;
  }
  try {
    after(async () => {
      await processAtumBotQueue({ botId, updateId }).catch(() => undefined);
    });
  } catch {
    // Outside Next.js request scope (e.g., direct handler invocation in unit tests).
    // Row is already durably queued; run inline only if explicitly requested.
    if (process.env.NOBITAX_ATUM_BOT_INLINE_WORKER === "true") {
      void processAtumBotQueue({ botId, updateId }).catch(() => undefined);
    }
  }
}

export async function POST(request: Request) {
  // 1. Dormant fail-closed gate (zero DB reads/writes when disabled)
  if (!isAtumBotEnabled()) {
    return NextResponse.json(
      { ok: false, error: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  // 2. Constant-time webhook secret verification
  if (!verifyAtumWebhookSecret(request)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  // 3. Parse JSON payload
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // 4. Ignore group/supergroup/channel messages immediately
  if (isGroupChatUpdate(raw)) {
    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  // 5. Handle chat chip dismissal via @anka-ventures/expert-atum/bot-api
  const dismiss = readAtumChipDismiss(raw);
  if (dismiss) {
    try {
      const repo = getRepository();
      const pg = resolvePgExecutor(repo);
      // Only advance chip state. Rewriting a stale binding can undo an unlink.
      let accountId: string | undefined;
      if (pg) {
        const result = await pg.query(
          `UPDATE atum_bot_bindings SET chip_revision = $2, updated_at = NOW()
           WHERE bot_person_id = $1 AND status = 'active' AND chip_revision < $2
           RETURNING account_id`,
          [dismiss.chatId, dismiss.revision],
        );
        accountId = result.rows[0]?.account_id;
      } else {
        const existing = await repo.findBotBinding(dismiss.chatId);
        if (existing?.status === "active" && dismiss.revision > existing.chipRevision) {
          await repo.upsertBotBinding({
            ...existing,
            chipRevision: dismiss.revision,
            updatedAt: new Date().toISOString(),
          });
          accountId = existing.accountId;
        }
      }
      if (accountId) {
        await repo.appendAuditLog({
          accountId,
          eventType: "atum_bot_chip_dismissed",
          detail: {
            chatId: dismiss.chatId,
            chipId: dismiss.chipId,
            instanceId: dismiss.instanceId,
            revision: dismiss.revision,
          },
        });
      }
      return NextResponse.json(
        { ok: true },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    } catch {
      return NextResponse.json(
        { ok: false, error: "chip_dismiss_unavailable" },
        {
          status: 503,
          headers: { "Cache-Control": "no-store", "Retry-After": "1" },
        },
      );
    }
  }

  // 6. Parse private DM text/photo update; ignore unsupported kinds/bots
  const update = parseAtumBotUpdate(raw);
  if (!update) {
    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  // 7. Validate required bot configuration
  let botId: string;
  try {
    botId = getAtumBotConfig().botId;
  } catch {
    return NextResponse.json(
      { ok: false, error: "atum_bot_unconfigured" },
      {
        status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "30" },
      },
    );
  }

  // 8. Durably enqueue `(bot_id, update_id)` idempotently
  let enqueueRes: { inserted: boolean; duplicate: boolean };
  try {
    enqueueRes = await enqueueAtumBotUpdate({
      botId,
      updateId: update.updateId,
      pairwiseUserId: update.pairwiseUserId,
      chatId: update.chatId,
      messageId: update.messageId,
      messageText: update.text,
      photoFileId: update.photoFileId ?? null,
      firstName: update.firstName,
      panelContext: update.panelContext ?? null,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "atum_bot_queue_unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "1" },
      },
    );
  }

  // 9. Trigger targeted worker best-effort without affecting the 200 ack
  if (enqueueRes.inserted) {
    scheduleTargetedWorker(botId, update.updateId);
  }

  return NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
