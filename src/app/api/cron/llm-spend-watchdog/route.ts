import { NextResponse } from "next/server";
import { listLlmUsageEventsSince } from "@/lib/console/usage-store";
import { verifyCronRequest } from "@/lib/cron/auth";
import { getRepository } from "@/lib/db";

const DEFAULT_DAILY_LLM_BUDGET_USD = 5.0;
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

function resolveDailyBudgetUsd(): number {
  const raw = process.env.NOBITAX_DAILY_LLM_BUDGET_USD?.trim();
  if (!raw) return DEFAULT_DAILY_LLM_BUDGET_USD;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_DAILY_LLM_BUDGET_USD;
  }
  return parsed;
}

async function handleLlmSpendWatchdog(request: Request) {
  const auth = verifyCronRequest(request);
  if (!auth.ok) {
    return auth.response;
  }

  const now = new Date();
  const sinceIso = new Date(now.getTime() - WINDOW_24H_MS).toISOString();
  const budgetUsd = resolveDailyBudgetUsd();

  const events = await listLlmUsageEventsSince(sinceIso);
  let totalUsd = 0;
  let totalVnd = 0;

  for (const ev of events) {
    if (Number.isFinite(ev.costUsd) && ev.costUsd > 0) {
      totalUsd += ev.costUsd;
    }
    if (Number.isFinite(ev.costVnd) && ev.costVnd > 0) {
      totalVnd += Math.round(ev.costVnd);
    }
  }

  const last24hUsd = Number(totalUsd.toFixed(6));
  const callsLast24h = events.length;
  const alertTriggered = last24hUsd >= budgetUsd;
  const checkedAt = now.toISOString();

  if (alertTriggered) {
    try {
      const repo = getRepository();
      await repo.appendAuditLog({
        accountId: null,
        eventType: "llm_spend_budget_exceeded",
        detail: {
          last24hUsd,
          last24hVnd: totalVnd,
          budgetUsd,
          callsLast24h,
          checkedAt,
        },
      });
    } catch {
      // Non-blocking audit telemetry
    }
  }

  return NextResponse.json(
    {
      ok: true,
      last24hUsd,
      last24hVnd: totalVnd,
      budgetUsd,
      alertTriggered,
      callsLast24h,
      checkedAt,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  return handleLlmSpendWatchdog(request);
}

export async function POST(request: Request) {
  return handleLlmSpendWatchdog(request);
}
