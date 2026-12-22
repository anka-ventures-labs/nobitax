import type {
  ActionBinding,
  ActionExecutionReceipt,
  ActionRef,
  PendingActionRecord,
  PendingActionState,
  PendingActionStore,
} from "@anka-ventures/expert-runtime/actions";
import type { QueryResult } from "pg";

/** Five wrong codes from distinct updates cancel the live proposal. */
export const PENDING_ACTION_MAX_MISSES = 5;
/** After this a decision that never settled is treated as interrupted. */
export const PENDING_ACTION_STALE_EXECUTING_MS = 2 * 60_000;
/** Codes and inputs outlive the decision only for the transport replay window. */
export const PENDING_ACTION_REDACT_AFTER_MS = 24 * 60 * 60_000;
export const PENDING_ACTION_RETENTION_MS = 30 * 24 * 60 * 60_000;

/** Only private bot channels keep one binding per chat; web keeps one per session. */
const RELINKED_CHANNELS = new Set(["atum_bot", "telegram", "zalo"]);

export type SettledPendingActionState = "executed" | "failed" | "uncertain" | "cancelled";

/**
 * The SDK's pending store plus the host reads around it. Every method is
 * serialized per account, which contains every binding of that account.
 */
export interface PendingActionRepository extends PendingActionStore {
  find(accountId: string, id: string): Promise<PendingActionRecord | null>;
  findByTurn(binding: ActionBinding, turnId: string): Promise<PendingActionRecord | null>;
  /**
   * The row that blocks new proposals because its result is unknown: `uncertain`,
   * or `executing` for longer than any handler can run.
   */
  findInterrupted(binding: ActionBinding): Promise<PendingActionRecord | null>;
  /** Compare-and-set of an interrupted row once the host has looked at its own data. */
  resolveInterrupted(
    accountId: string,
    id: string,
    state: "executed" | "failed",
    receipt: ActionExecutionReceipt,
  ): Promise<boolean>;
  prune(nowMs?: number): Promise<{ redacted: number; deleted: number }>;
}

export function pendingActionBindingKey(binding: ActionBinding): string {
  const { scope } = binding;
  return JSON.stringify([
    scope.appId,
    scope.accountId,
    scope.conversationId,
    binding.channel,
    binding.bindingRevision,
  ]);
}

interface ActionTurnReader {
  findTurnById(id: string): Promise<{ requestKey: string; createdAt: string } | null>;
}

// A targeted bot worker can finish a newer update before a delayed older one.
// Use the original update number, not the time the model finished preparing it.
async function isOlderProposal(
  host: ActionTurnReader,
  incoming: PendingActionRecord,
  pending: PendingActionRecord,
): Promise<boolean> {
  const next = await host.findTurnById(incoming.turnId);
  const previous = await host.findTurnById(pending.turnId);
  if (!next || !previous) return false;
  if (incoming.channel === "atum_bot") {
    const update = (key: string) => Number(key.split(":").at(-1));
    const a = update(next.requestKey);
    const b = update(previous.requestKey);
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) return a < b;
  }
  return Date.parse(next.createdAt) < Date.parse(previous.createdAt);
}

interface PgPendingActionHost extends ActionTurnReader {
  query(text: string, params?: unknown[]): Promise<QueryResult>;
  withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T>;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function mapPendingAction(r: Record<string, unknown>): PendingActionRecord {
  return Object.freeze({
    id: String(r.id),
    ...(typeof r.code === "string" ? { code: r.code } : {}),
    bindingRevision: String(r.binding_revision),
    turnId: String(r.turn_id),
    scope: Object.freeze({
      kind: "ordinary-private" as const,
      appId: String(r.app_id),
      accountId: String(r.account_id),
      conversationId: String(r.conversation_id),
    }),
    actionId: String(r.action_id),
    input: r.input as PendingActionRecord["input"],
    inputHash: String(r.input_hash),
    contractHash: String(r.contract_hash),
    fingerprint: String(r.fingerprint),
    channel: r.channel as PendingActionRecord["channel"],
    locale: r.locale as PendingActionRecord["locale"],
    state: r.state as PendingActionState,
    summary: r.summary as PendingActionRecord["summary"],
    createdAt: iso(r.created_at),
    expiresAt: iso(r.expires_at),
    ...(r.receipt ? { receipt: r.receipt as ActionExecutionReceipt } : {}),
  });
}

const BINDING_SQL =
  "app_id = $1 AND account_id = $2 AND conversation_id = $3 AND channel = $4 AND binding_revision = $5";

function bindingParams(binding: ActionBinding): unknown[] {
  return [
    binding.scope.appId,
    binding.scope.accountId,
    binding.scope.conversationId,
    binding.channel,
    binding.bindingRevision,
  ];
}

export class PgPendingActions implements PendingActionRepository {
  constructor(private readonly host: PgPendingActionHost) {}

  private async expire(binding: ActionBinding): Promise<void> {
    await this.host.query(
      `UPDATE app_pending_actions SET state = 'expired', settled_at = NOW()
       WHERE ${BINDING_SQL} AND state = 'pending' AND expires_at <= NOW()`,
      bindingParams(binding),
    );
  }

  propose(record: PendingActionRecord): Promise<PendingActionRecord> {
    return this.host.withAccountLock(record.scope.accountId, async () => {
      const params = bindingParams(record);
      await this.expire(record);
      const existing = await this.host.query(
        `SELECT * FROM app_pending_actions
         WHERE ${BINDING_SQL} AND (turn_id = $6 OR state IN ('pending', 'executing', 'uncertain'))
         ORDER BY (turn_id = $6) DESC LIMIT 1`,
        [...params, record.turnId],
      );
      if (existing.rows[0]) {
        const row = mapPendingAction(existing.rows[0]);
        if (row.turnId === record.turnId || row.state !== "pending" ||
            await isOlderProposal(this.host, record, row)) return row;
      }
      await this.host.query(
        `UPDATE app_pending_actions SET state = 'superseded', settled_at = NOW()
         WHERE app_id = $1 AND account_id = $2 AND conversation_id = $3 AND channel = $4
           AND state = 'pending' AND (binding_revision = $5 OR $6::boolean)`,
        [...params, RELINKED_CHANNELS.has(record.channel)],
      );
      const inserted = await this.host.query(
        `INSERT INTO app_pending_actions
           (app_id, account_id, conversation_id, channel, binding_revision,
            id, code, turn_id, action_id, input, input_hash, contract_hash, fingerprint,
            locale, summary, state, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15::jsonb,
                 'pending', $16, $17)
         RETURNING *`,
        [
          ...params,
          record.id,
          record.code ?? null,
          record.turnId,
          record.actionId,
          JSON.stringify(record.input),
          record.inputHash,
          record.contractHash,
          record.fingerprint,
          record.locale,
          JSON.stringify(record.summary),
          record.createdAt,
          record.expiresAt,
        ],
      );
      return mapPendingAction(inserted.rows[0]);
    });
  }

  decide(
    binding: ActionBinding,
    ref: ActionRef,
    decision: "confirm" | "cancel",
  ): Promise<{ row: PendingActionRecord; won: boolean } | null> {
    return this.host.withAccountLock(binding.scope.accountId, async () => {
      const params = bindingParams(binding);
      await this.expire(binding);
      const byId = "id" in ref;
      const found = await this.host.query(
        `SELECT * FROM app_pending_actions
         WHERE ${BINDING_SQL} AND ${byId ? "id" : "code"} = $6 FOR UPDATE`,
        [...params, byId ? ref.id : ref.code],
      );
      const current = found.rows[0];
      if (!current) {
        if (!byId) await this.countMiss(binding);
        return null;
      }
      if (current.state !== "pending") return { row: mapPendingAction(current), won: false };
      const moved = await this.host.query(
        `UPDATE app_pending_actions
         SET state = $2, decided_at = NOW(),
             settled_at = CASE WHEN $2 = 'cancelled' THEN NOW() ELSE NULL END
         WHERE id = $1 AND state = 'pending'
         RETURNING *`,
        [current.id, decision === "confirm" ? "executing" : "cancelled"],
      );
      return { row: mapPendingAction(moved.rows[0]), won: true };
    });
  }

  private async countMiss(binding: ActionBinding): Promise<void> {
    if (binding.decisionTurnId !== undefined) {
      const first = await this.host.query(
        `INSERT INTO app_pending_action_misses (account_id, binding_key, decision_turn_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [binding.scope.accountId, pendingActionBindingKey(binding), binding.decisionTurnId],
      );
      if ((first.rowCount ?? 0) === 0) return;
    }
    await this.host.query(
      `UPDATE app_pending_actions
       SET misses = misses + 1,
           state = CASE WHEN misses + 1 >= $6 THEN 'cancelled' ELSE state END,
           settled_at = CASE WHEN misses + 1 >= $6 THEN NOW() ELSE settled_at END
       WHERE ${BINDING_SQL} AND state = 'pending'`,
      [...bindingParams(binding), PENDING_ACTION_MAX_MISSES],
    );
  }

  settle(
    binding: ActionBinding,
    id: string,
    state: SettledPendingActionState,
    receipt: ActionExecutionReceipt,
  ): Promise<void> {
    return this.host.withAccountLock(binding.scope.accountId, async () => {
      const res = await this.host.query(
        `UPDATE app_pending_actions SET state = $7, receipt = $8::jsonb, settled_at = NOW()
         WHERE ${BINDING_SQL} AND id = $6 AND state = 'executing'`,
        [...bindingParams(binding), id, state, JSON.stringify(receipt)],
      );
      if (res.rowCount !== 1) throw new Error("Pending action is not executing");
    });
  }

  async find(accountId: string, id: string): Promise<PendingActionRecord | null> {
    const res = await this.host.query(
      "SELECT * FROM app_pending_actions WHERE account_id = $1 AND id = $2",
      [accountId, id],
    );
    return res.rows[0] ? mapPendingAction(res.rows[0]) : null;
  }

  async findByTurn(binding: ActionBinding, turnId: string): Promise<PendingActionRecord | null> {
    const res = await this.host.query(
      `SELECT * FROM app_pending_actions WHERE ${BINDING_SQL} AND turn_id = $6`,
      [...bindingParams(binding), turnId],
    );
    return res.rows[0] ? mapPendingAction(res.rows[0]) : null;
  }

  async findInterrupted(binding: ActionBinding): Promise<PendingActionRecord | null> {
    const res = await this.host.query(
      `SELECT * FROM app_pending_actions
       WHERE ${BINDING_SQL}
         AND (state = 'uncertain'
              OR (state = 'executing' AND decided_at <= NOW() - ($6::int * INTERVAL '1 millisecond')))`,
      [...bindingParams(binding), PENDING_ACTION_STALE_EXECUTING_MS],
    );
    return res.rows[0] ? mapPendingAction(res.rows[0]) : null;
  }

  async resolveInterrupted(
    accountId: string,
    id: string,
    state: "executed" | "failed",
    receipt: ActionExecutionReceipt,
  ): Promise<boolean> {
    const res = await this.host.query(
      `UPDATE app_pending_actions SET state = $3, receipt = $4::jsonb, settled_at = NOW()
       WHERE account_id = $1 AND id = $2 AND state IN ('executing', 'uncertain')`,
      [accountId, id, state, JSON.stringify(receipt)],
    );
    return res.rowCount === 1;
  }

  async prune(nowMs: number = Date.now()): Promise<{ redacted: number; deleted: number }> {
    const redactBefore = new Date(nowMs - PENDING_ACTION_REDACT_AFTER_MS).toISOString();
    const deleteBefore = new Date(nowMs - PENDING_ACTION_RETENTION_MS).toISOString();
    const deleted = await this.host.query(
      "DELETE FROM app_pending_actions WHERE created_at < $1::timestamptz",
      [deleteBefore],
    );
    await this.host.query(
      "DELETE FROM app_pending_action_misses WHERE created_at < $1::timestamptz",
      [redactBefore],
    );
    await this.host.query(
      `UPDATE app_pending_actions SET state = 'expired', settled_at = expires_at
       WHERE state = 'pending' AND expires_at < $1::timestamptz`,
      [redactBefore],
    );
    const redacted = await this.host.query(
      `UPDATE app_pending_actions SET code = NULL, input = '{}'::jsonb, fingerprint = 'redacted'
       WHERE state NOT IN ('pending', 'executing', 'uncertain')
         AND created_at < $1::timestamptz
         AND fingerprint <> 'redacted'`,
      [redactBefore],
    );
    return { redacted: redacted.rowCount ?? 0, deleted: deleted.rowCount ?? 0 };
  }
}

interface MemoryEntry {
  row: PendingActionRecord;
  misses: number;
  decidedAtMs: number | null;
}

interface MemoryPendingActionHost extends ActionTurnReader {
  withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T>;
}

/** The same contract for the in-memory repository used by tests and local development. */
export class MemoryPendingActions implements PendingActionRepository {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly misses = new Map<string, { accountId: string; atMs: number }>();

  constructor(private readonly host: MemoryPendingActionHost) {}

  private of(binding: ActionBinding): MemoryEntry[] {
    const key = pendingActionBindingKey(binding);
    return [...this.entries.values()].filter((entry) => pendingActionBindingKey(entry.row) === key);
  }

  private move(entry: MemoryEntry, patch: Partial<PendingActionRecord>): void {
    entry.row = Object.freeze({ ...entry.row, ...patch });
  }

  private expire(binding: ActionBinding): void {
    for (const entry of this.of(binding)) {
      if (entry.row.state === "pending" && Date.parse(entry.row.expiresAt) <= Date.now()) {
        this.move(entry, { state: "expired" });
      }
    }
  }

  propose(record: PendingActionRecord): Promise<PendingActionRecord> {
    return this.host.withAccountLock(record.scope.accountId, async () => {
      this.expire(record);
      const own = this.of(record);
      const existing =
        own.find((entry) => entry.row.turnId === record.turnId) ??
        own.find((entry) => entry.row.state === "executing" || entry.row.state === "uncertain");
      if (existing) return existing.row;
      const live = own.find((entry) => entry.row.state === "pending");
      if (live && await isOlderProposal(this.host, record, live.row)) return live.row;
      if (
        this.entries.has(record.id) ||
        (record.code !== undefined && own.some((entry) => entry.row.code === record.code))
      ) {
        throw new Error("Pending action reference collision");
      }
      for (const entry of this.entries.values()) {
        const { row } = entry;
        if (
          row.state === "pending" &&
          row.channel === record.channel &&
          row.scope.appId === record.scope.appId &&
          row.scope.accountId === record.scope.accountId &&
          row.scope.conversationId === record.scope.conversationId &&
          (row.bindingRevision === record.bindingRevision || RELINKED_CHANNELS.has(record.channel))
        ) {
          this.move(entry, { state: "superseded" });
        }
      }
      const row = Object.freeze({ ...structuredClone(record), state: "pending" as const });
      this.entries.set(row.id, { row, misses: 0, decidedAtMs: null });
      return row;
    });
  }

  decide(
    binding: ActionBinding,
    ref: ActionRef,
    decision: "confirm" | "cancel",
  ): Promise<{ row: PendingActionRecord; won: boolean } | null> {
    return this.host.withAccountLock(binding.scope.accountId, async () => {
      this.expire(binding);
      const own = this.of(binding);
      const entry = own.find((candidate) =>
        "id" in ref ? candidate.row.id === ref.id : candidate.row.code === ref.code,
      );
      if (!entry) {
        if ("code" in ref) this.countMiss(binding, own);
        return null;
      }
      if (entry.row.state !== "pending") return { row: entry.row, won: false };
      this.move(entry, { state: decision === "confirm" ? "executing" : "cancelled" });
      entry.decidedAtMs = Date.now();
      return { row: entry.row, won: true };
    });
  }

  private countMiss(binding: ActionBinding, own: MemoryEntry[]): void {
    if (binding.decisionTurnId !== undefined) {
      const key = JSON.stringify([pendingActionBindingKey(binding), binding.decisionTurnId]);
      if (this.misses.has(key)) return;
      this.misses.set(key, { accountId: binding.scope.accountId, atMs: Date.now() });
    }
    const live = own.find((entry) => entry.row.state === "pending");
    if (!live) return;
    live.misses += 1;
    if (live.misses >= PENDING_ACTION_MAX_MISSES) this.move(live, { state: "cancelled" });
  }

  settle(
    binding: ActionBinding,
    id: string,
    state: SettledPendingActionState,
    receipt: ActionExecutionReceipt,
  ): Promise<void> {
    return this.host.withAccountLock(binding.scope.accountId, async () => {
      const entry = this.of(binding).find((candidate) => candidate.row.id === id);
      if (!entry || entry.row.state !== "executing") {
        throw new Error("Pending action is not executing");
      }
      this.move(entry, { state, receipt });
    });
  }

  async find(accountId: string, id: string): Promise<PendingActionRecord | null> {
    const row = this.entries.get(id)?.row;
    return row && row.scope.accountId === accountId ? row : null;
  }

  async findByTurn(binding: ActionBinding, turnId: string): Promise<PendingActionRecord | null> {
    return this.of(binding).find((entry) => entry.row.turnId === turnId)?.row ?? null;
  }

  async findInterrupted(binding: ActionBinding): Promise<PendingActionRecord | null> {
    const staleBefore = Date.now() - PENDING_ACTION_STALE_EXECUTING_MS;
    return (
      this.of(binding).find(
        (entry) =>
          entry.row.state === "uncertain" ||
          (entry.row.state === "executing" && (entry.decidedAtMs ?? 0) <= staleBefore),
      )?.row ?? null
    );
  }

  async resolveInterrupted(
    accountId: string,
    id: string,
    state: "executed" | "failed",
    receipt: ActionExecutionReceipt,
  ): Promise<boolean> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.row.scope.accountId !== accountId ||
      (entry.row.state !== "executing" && entry.row.state !== "uncertain")
    ) {
      return false;
    }
    this.move(entry, { state, receipt });
    return true;
  }

  async prune(nowMs: number = Date.now()): Promise<{ redacted: number; deleted: number }> {
    let redacted = 0;
    let deleted = 0;
    for (const [id, entry] of this.entries) {
      const ageMs = nowMs - Date.parse(entry.row.createdAt);
      if (ageMs > PENDING_ACTION_RETENTION_MS) {
        this.entries.delete(id);
        deleted += 1;
        continue;
      }
      if (ageMs <= PENDING_ACTION_REDACT_AFTER_MS) continue;
      if (entry.row.state === "pending") this.move(entry, { state: "expired" });
      if (
        entry.row.state !== "executing" &&
        entry.row.state !== "uncertain" &&
        entry.row.fingerprint !== "redacted"
      ) {
        this.move(entry, { code: undefined, input: {}, fingerprint: "redacted" });
        redacted += 1;
      }
    }
    for (const [key, miss] of this.misses) {
      if (nowMs - miss.atMs > PENDING_ACTION_REDACT_AFTER_MS) this.misses.delete(key);
    }
    return { redacted, deleted };
  }

  eraseAccount(accountId: string): void {
    for (const [id, entry] of this.entries) {
      if (entry.row.scope.accountId === accountId) this.entries.delete(id);
    }
    for (const [key, miss] of this.misses) {
      if (miss.accountId === accountId) this.misses.delete(key);
    }
  }
}
