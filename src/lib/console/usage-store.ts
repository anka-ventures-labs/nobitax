import { randomUUID } from "node:crypto";
import { resolvePgExecutor } from "@/lib/db";

export interface LlmUsageEventRecord {
  readonly id: string;
  readonly accountId: string | null;
  readonly turnId: string | null;
  readonly model: string;
  readonly purpose: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number;
  readonly costVnd: number;
  readonly createdAt: string;
}

declare global {
  var __nobitaxLlmUsageEvents: LlmUsageEventRecord[] | undefined;
}

function getMemEvents(): LlmUsageEventRecord[] {
  if (!globalThis.__nobitaxLlmUsageEvents) {
    globalThis.__nobitaxLlmUsageEvents = [];
  }
  return globalThis.__nobitaxLlmUsageEvents;
}

/**
 * Records ONLY bounded numeric token & cost accounting (zero user text, prompts, or replies).
 */
export async function recordLlmUsageEvent(input: {
  accountId?: string | null;
  turnId?: string | null;
  model: string;
  purpose: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  costUsd: number;
  costVnd: number;
}): Promise<void> {
  const event: LlmUsageEventRecord = {
    id: `llm_${randomUUID()}`,
    accountId: input.accountId ?? null,
    turnId: input.turnId ?? null,
    model: input.model,
    purpose: input.purpose,
    promptTokens: Math.max(0, Math.round(input.promptTokens)),
    completionTokens: Math.max(0, Math.round(input.completionTokens)),
    cachedTokens: Math.max(0, Math.round(input.cachedTokens)),
    reasoningTokens: Math.max(0, Math.round(input.reasoningTokens)),
    costUsd: Number.isFinite(input.costUsd) && input.costUsd > 0 ? input.costUsd : 0,
    costVnd: Math.max(0, Math.round(input.costVnd)),
    createdAt: new Date().toISOString(),
  };

  const pg = resolvePgExecutor();
  if (!pg) {
    getMemEvents().push(event);
    return;
  }

  try {
    await pg.query(
      `INSERT INTO llm_usage_events
         (id, account_id, turn_id, model, purpose, prompt_tokens, completion_tokens, cached_tokens, reasoning_tokens, cost_usd, cost_vnd, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        event.id,
        event.accountId,
        event.turnId,
        event.model,
        event.purpose,
        event.promptTokens,
        event.completionTokens,
        event.cachedTokens,
        event.reasoningTokens,
        event.costUsd,
        event.costVnd,
        event.createdAt,
      ],
    );
  } catch {
    // Non-blocking accounting telemetry — never break a user turn if logging fails.
  }
}

export async function listLlmUsageEventsSince(
  sinceIso: string,
): Promise<LlmUsageEventRecord[]> {
  const pg = resolvePgExecutor();
  if (!pg) {
    const sinceMs = Date.parse(sinceIso);
    return getMemEvents().filter((e) => Date.parse(e.createdAt) >= sinceMs);
  }

  const res = await pg.query(
    `SELECT id, account_id, turn_id, model, purpose, prompt_tokens, completion_tokens,
            cached_tokens, reasoning_tokens, cost_usd, cost_vnd, created_at
     FROM llm_usage_events
     WHERE created_at >= $1
     ORDER BY created_at DESC`,
    [sinceIso],
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    accountId: r.account_id ? String(r.account_id) : null,
    turnId: r.turn_id ? String(r.turn_id) : null,
    model: String(r.model),
    purpose: String(r.purpose),
    promptTokens: Number(r.prompt_tokens ?? 0),
    completionTokens: Number(r.completion_tokens ?? 0),
    cachedTokens: Number(r.cached_tokens ?? 0),
    reasoningTokens: Number(r.reasoning_tokens ?? 0),
    costUsd: Number(r.cost_usd ?? 0),
    costVnd: Number(r.cost_vnd ?? 0),
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}
