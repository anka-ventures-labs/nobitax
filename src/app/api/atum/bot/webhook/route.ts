import { NextResponse } from "next/server";
import {
  handleAtumBotUpdate,
  type BotWebhookUpdate,
} from "@/lib/turn/atum-adapters";

export async function POST(request: Request) {
  const expectedSecret = process.env.ATUM_BOT_WEBHOOK_SECRET;
  if (expectedSecret) {
    const provided = request.headers.get("x-atum-bot-api-secret-token");
    if (provided && provided !== expectedSecret) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const result = await handleAtumBotUpdate(body as BotWebhookUpdate, {
    skipRemoteSend: process.env.NOBITAX_WRITER_MODE === "synthetic",
  });
  return NextResponse.json(result);
}
