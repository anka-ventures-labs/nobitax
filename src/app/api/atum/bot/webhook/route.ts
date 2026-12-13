import { NextResponse } from "next/server";
import { verifyHeaderSecret } from "@/lib/auth/verify";
import {
  handleAtumBotUpdate,
  type BotWebhookUpdate,
} from "@/lib/turn/atum-adapters";

/**
 * P0.2 + P1.6: Fail closed (401) unless ATUM_BOT_WEBHOOK_SECRET (or ATUM_BOT_TOKEN) is configured
 * AND matches `x-atum-bot-api-secret-token` header via timing-safe comparison.
 * Production webhook sends replies via Atum Bot API using global fetch (unless explicitly opted out).
 */
export async function POST(request: Request) {
  const expectedSecret =
    process.env.ATUM_BOT_WEBHOOK_SECRET || process.env.ATUM_BOT_TOKEN;
  if (
    !verifyHeaderSecret(
      request,
      "x-atum-bot-api-secret-token",
      expectedSecret,
    )
  ) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const result = await handleAtumBotUpdate(body as BotWebhookUpdate, {
    skipRemoteSend: process.env.NOBITAX_BOT_SKIP_REMOTE_SEND === "1",
    signal: request.signal,
  });
  if (!result.ok || result.action === "delivery_failed") {
    return NextResponse.json(result, { status: 503 });
  }
  return NextResponse.json(result);
}
