/**
 * Atum Bot API DM Queue Cron Worker (`GET` & `POST /api/cron/atum-bot-worker`).
 *
 * Guarded by constant-time `verifyCronRequest` (`CRON_SECRET`).
 * Runs `processAtumBotQueue()` + `pruneAtumBotData()` on every authorized tick.
 */

import { NextResponse } from "next/server";
import {
  isAtumBotEnabled,
  processAtumBotQueue,
  pruneAtumBotData,
} from "@/lib/atum-bot";
import { verifyCronRequest } from "@/lib/cron/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

async function handleAtumBotWorkerCron(request: Request) {
  const auth = verifyCronRequest(request);
  if (!auth.ok) {
    return auth.response;
  }

  if (!isAtumBotEnabled()) {
    const pruned = await pruneAtumBotData();
    return NextResponse.json(
      {
        ok: true,
        enabled: false,
        processed: 0,
        sent: 0,
        welded: 0,
        welcomed: 0,
        pruned: pruned.totalPruned,
        failed: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await processAtumBotQueue();
    return NextResponse.json(
      {
        ok: true,
        processed: result.processed,
        sent: result.sent,
        welded: result.welcomed,
        welcomed: result.welcomed,
        skipped: result.skipped,
        pruned: result.pruned,
        failed: result.failed,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "atum_bot_worker_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function GET(request: Request) {
  return handleAtumBotWorkerCron(request);
}

export async function POST(request: Request) {
  return handleAtumBotWorkerCron(request);
}
