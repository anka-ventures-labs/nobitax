import { randomUUID } from "node:crypto";
import { resolvePgExecutor, type NobitaxRepository } from "@/lib/db";

export type ErrorLogSeverity = "info" | "warning" | "error" | "critical";
export type ErrorLogStatus = "open" | "resolved" | "dismissed";

export interface ErrorLogRecord {
  id: string;
  category: string;
  severity: ErrorLogSeverity;
  status: ErrorLogStatus;
  route: string | null;
  message: string;
  accountId: string | null;
  purchaseId: string | null;
  contextJson: Record<string, unknown>;
  createdAt: string;
  resolvedAt: string | null;
}

export interface RecordErrorLogInput {
  category: string;
  severity: ErrorLogSeverity;
  route?: string | null;
  message: string;
  accountId?: string | null;
  purchaseId?: string | null;
  contextJson?: Record<string, unknown>;
}

declare global {
  var __nobitaxErrorLogs: ErrorLogRecord[] | undefined;
}

function getMemoryErrorLogs(): ErrorLogRecord[] {
  if (!globalThis.__nobitaxErrorLogs) {
    globalThis.__nobitaxErrorLogs = [];
  }
  return globalThis.__nobitaxErrorLogs;
}

export function resetErrorLogsStore(): void {
  globalThis.__nobitaxErrorLogs = [];
}

export function listAllErrorLogs(): ErrorLogRecord[] {
  return [...getMemoryErrorLogs()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapErrorLogRow(r: any): ErrorLogRecord {
  return {
    id: String(r.id),
    category: String(r.category),
    severity: r.severity as ErrorLogSeverity,
    status: r.status as ErrorLogStatus,
    route: r.route ? String(r.route) : null,
    message: String(r.message),
    accountId: r.account_id ? String(r.account_id) : null,
    purchaseId: r.purchase_id ? String(r.purchase_id) : null,
    contextJson:
      r.context_json && typeof r.context_json === "object"
        ? (r.context_json as Record<string, unknown>)
        : {},
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : String(r.created_at),
    resolvedAt: r.resolved_at
      ? r.resolved_at instanceof Date
        ? r.resolved_at.toISOString()
        : String(r.resolved_at)
      : null,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Record an operational/payment incident into `error_logs` (Andy parity).
 * Non-throwing on DB failure so logging never blocks payment delivery.
 */
export async function recordErrorLog(
  input: RecordErrorLogInput,
  repo?: NobitaxRepository,
): Promise<ErrorLogRecord> {
  const record: ErrorLogRecord = {
    id: `err_${randomUUID()}`,
    category: input.category,
    severity: input.severity,
    status: "open",
    route: input.route ?? null,
    message: input.message,
    accountId: input.accountId ?? null,
    purchaseId: input.purchaseId ?? null,
    contextJson: input.contextJson ?? {},
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  };

  const pg = resolvePgExecutor(repo);
  if (!pg) {
    getMemoryErrorLogs().push(record);
    return record;
  }

  try {
    await pg.query(
      `INSERT INTO error_logs
         (id, category, severity, status, route, message, account_id, purchase_id, context_json, created_at)
       VALUES ($1, $2, $3, 'open', $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        record.id,
        record.category,
        record.severity,
        record.route,
        record.message,
        record.accountId,
        record.purchaseId,
        JSON.stringify(record.contextJson),
        record.createdAt,
      ],
    );
  } catch {
    // Non-blocking incident log — never interrupt payment delivery.
    getMemoryErrorLogs().push(record);
  }

  return record;
}

export async function listOpenErrorLogs(
  options: {
    sinceIso?: string;
    limit?: number;
    category?: string;
  } = {},
  repo?: NobitaxRepository,
): Promise<ErrorLogRecord[]> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const sinceIso =
    options.sinceIso ?? new Date(Date.now() - 7 * 86_400_000).toISOString();

  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const sinceMs = Date.parse(sinceIso);
    return getMemoryErrorLogs()
      .filter((log) => {
        if (log.status !== "open") return false;
        if (options.category && log.category !== options.category) return false;
        if (Number.isFinite(sinceMs) && Date.parse(log.createdAt) < sinceMs) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  try {
    const res = options.category
      ? await pg.query(
          `SELECT * FROM error_logs
           WHERE status = 'open' AND category = $1 AND created_at >= $2
           ORDER BY created_at DESC
           LIMIT $3`,
          [options.category, sinceIso, limit],
        )
      : await pg.query(
          `SELECT * FROM error_logs
           WHERE status = 'open' AND created_at >= $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [sinceIso, limit],
        );
    return res.rows.map(mapErrorLogRow);
  } catch (err: unknown) {
    // Gracefully handle rolling deploy before migration 010 runs (42P01 = undefined_table).
    const code = (err as { code?: string } | null)?.code;
    if (code === "42P01") {
      return [];
    }
    return [];
  }
}

export async function resolveErrorLog(
  id: string,
  status: "resolved" | "dismissed" = "resolved",
  repo?: NobitaxRepository,
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const pg = resolvePgExecutor(repo);
  if (!pg) {
    const found = getMemoryErrorLogs().find((item) => item.id === id);
    if (!found) return false;
    found.status = status;
    found.resolvedAt = nowIso;
    return true;
  }

  const res = await pg.query(
    `UPDATE error_logs
     SET status = $2, resolved_at = $3
     WHERE id = $1
     RETURNING id`,
    [id, status, nowIso],
  );
  return (res.rowCount ?? res.rows.length) > 0;
}
