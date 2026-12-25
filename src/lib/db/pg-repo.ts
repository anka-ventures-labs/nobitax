import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { Pool, type PoolClient, type QueryResult } from "pg";
import type { WithdrawalEffect } from "@anka-ventures/expert-consent";
import { ConsentFenceError } from "./memory-repo";
import { PgPendingActions } from "./pending-actions";
import {
  formatScopeKey,
  type AccountRecord,
  type ActiveVersionRecord,
  type AnyConsentPurpose,
  type AtumAccountLinkRecord,
  type AtumBotBindingRecord,
  type AtumLinkClaimRecord,
  type AtumLinkEventRecord,
  type AtumSpecialistSubjectRecord,
  type AuditLogRecord,
  type ChecklistItemRecord,
  type ConsentEpochRecord,
  type ConsentIntentRecord,
  type ConversationContextRecord,
  type DeclaredFactWrite,
  type EntityScopeKeyParts,
  type ErasureTombstoneRecord,
  type MemoryNoteRecord,
  type NobitaxRepository,
  type OutboxDeliveryRecord,
  type PrivacyRequestRecord,
  type RetentionPolicy,
  type SessionRecord,
  type StarterReservationRecord,
  type StoredConsentNotice,
  type StoredConsentReceipt,
  type TaxEntityRecord,
  type TaxPersonRecord,
  type TermsAcceptanceRecord,
  type TurnMessageRecord,
  type TurnRecord,
  type TurnSurface,
  type VaultDocumentRecord,
} from "./types";

export function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(val)) return val;
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : val;
  }
  return String(val);
}

export function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

function mapAccountRow(r: Record<string, unknown>): AccountRecord {
  const rawProviders = r.auth_providers;
  const authProviders = Array.isArray(rawProviders)
    ? rawProviders.map((item) => String(item))
    : [];
  return {
    id: String(r.id),
    email: r.email === null || r.email === undefined ? null : String(r.email),
    displayName: String(r.display_name),
    status: r.status as AccountRecord["status"],
    erasedAt: toNullableIso(r.erased_at),
    authUserId:
      r.auth_user_id === null || r.auth_user_id === undefined
        ? null
        : String(r.auth_user_id),
    emailVerifiedAt: toNullableIso(r.email_verified_at),
    authProviders,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function accountLockKey(accountId: string): bigint {
  const hash = createHash("sha256").update(accountId).digest();
  return hash.readBigInt64BE(0);
}

interface PgTxContext {
  accountId?: string;
  client: PoolClient;
}

export interface PgQueryExecutor {
  query(text: string, params?: unknown[]): Promise<QueryResult>;
}

const sharedPgTxStorage = new AsyncLocalStorage<PgTxContext>();

export function getActivePgTxClient(): PoolClient | null {
  return sharedPgTxStorage.getStore()?.client ?? null;
}

export class PgNobitaxRepository implements NobitaxRepository {
  readonly backend = "postgres" as const;
  readonly pendingActions = new PgPendingActions(this);
  private readonly pool: Pool;
  private readonly localLocks = new Map<string, Promise<unknown>>();
  private readonly txStorage = sharedPgTxStorage;

  constructor(databaseUrlOrPool: string | Pool) {
    if (typeof databaseUrlOrPool === "string") {
      this.pool = new Pool({
        connectionString: databaseUrlOrPool,
        max: 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
      });
      this.pool.on("error", () => {
        // Prevent unhandled idle-client errors from terminating the process.
      });
    } else {
      this.pool = databaseUrlOrPool;
    }
  }

  private get executor(): Pool | PoolClient {
    return this.txStorage.getStore()?.client ?? this.pool;
  }

  getPool(): Pool {
    return this.pool;
  }

  query(text: string, params?: unknown[]): Promise<QueryResult> {
    return this.executor.query(text, params);
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const existing = this.txStorage.getStore();
    if (existing) {
      return await fn(existing.client);
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await this.txStorage.run({ client }, () => fn(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async ping(): Promise<boolean> {
    const res = await this.executor.query("SELECT 1 AS ok");
    return res.rows[0]?.ok === 1;
  }

  async withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const currentCtx = this.txStorage.getStore();
    if (currentCtx && currentCtx.accountId === accountId) {
      return await fn();
    }

    const previous = this.localLocks.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => next);
    this.localLocks.set(accountId, tail);

    await previous.catch(() => undefined);
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const lockId = accountLockKey(accountId);
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
          lockId.toString(),
        ]);
        const result = await this.txStorage.run({ accountId, client }, fn);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    } finally {
      client?.release();
      release();
      if (this.localLocks.get(accountId) === tail) {
        this.localLocks.delete(accountId);
      }
    }
  }

  async findAccountById(id: string): Promise<AccountRecord | null> {
    const res = await this.executor.query(
      "SELECT id, email, display_name, status, erased_at, auth_user_id, email_verified_at, auth_providers, created_at, updated_at FROM accounts WHERE id = $1",
      [id],
    );
    const r = res.rows[0];
    if (!r) return null;
    return mapAccountRow(r);
  }

  async findAccountByEmail(email: string): Promise<AccountRecord | null> {
    const res = await this.executor.query(
      "SELECT id, email, display_name, status, erased_at, auth_user_id, email_verified_at, auth_providers, created_at, updated_at FROM accounts WHERE lower(email) = lower($1)",
      [email.trim()],
    );
    const r = res.rows[0];
    if (!r) return null;
    return mapAccountRow(r);
  }

  async findAccountByAuthUserId(
    authUserId: string,
  ): Promise<AccountRecord | null> {
    const res = await this.executor.query(
      "SELECT id, email, display_name, status, erased_at, auth_user_id, email_verified_at, auth_providers, created_at, updated_at FROM accounts WHERE auth_user_id = $1",
      [authUserId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return mapAccountRow(r);
  }

  async createAccount(input: {
    id: string;
    email: string | null;
    displayName: string;
    authUserId?: string | null;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord> {
    const tomb = await this.executor.query(
      "SELECT account_id FROM erasure_tombstones WHERE account_id = $1",
      [input.id],
    );
    if (tomb.rowCount && tomb.rowCount > 0) {
      throw new Error("Account id is tombstoned after erasure");
    }
    const res = await this.executor.query(
      `INSERT INTO accounts (id, email, display_name, auth_user_id, email_verified_at, auth_providers)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, email, display_name, status, erased_at, auth_user_id, email_verified_at, auth_providers, created_at, updated_at`,
      [
        input.id,
        input.email?.trim().toLowerCase() ?? null,
        input.displayName,
        input.authUserId ?? null,
        input.emailVerifiedAt ?? null,
        JSON.stringify(input.authProviders ?? []),
      ],
    );
    return mapAccountRow(res.rows[0]);
  }

  async bindAuthUserToAccount(input: {
    accountId: string;
    authUserId: string;
    displayName?: string;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord | null> {
    const providers = [...new Set(input.authProviders ?? [])].sort();
    const res = await this.executor.query(
      `UPDATE accounts
       SET auth_user_id = $2,
           email_verified_at = COALESCE(email_verified_at, $3),
           auth_providers = (
             SELECT COALESCE(jsonb_agg(DISTINCT elem ORDER BY elem), '[]'::jsonb)
             FROM (
               SELECT jsonb_array_elements_text(COALESCE(accounts.auth_providers, '[]'::jsonb)) AS elem
               UNION
               SELECT jsonb_array_elements_text($4::jsonb) AS elem
             ) combined
           ),
           updated_at = NOW()
       WHERE id = $1
         AND status = 'active'
         AND (auth_user_id IS NULL OR auth_user_id = $2)
       RETURNING id, email, display_name, status, erased_at, auth_user_id, email_verified_at, auth_providers, created_at, updated_at`,
      [
        input.accountId,
        input.authUserId,
        input.emailVerifiedAt ?? null,
        JSON.stringify(providers),
      ],
    );
    const r = res.rows[0];
    return r ? mapAccountRow(r) : null;
  }

  async updateAccountAuthMetadata(input: {
    accountId: string;
    displayName?: string;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord | null> {
    const providers =
      input.authProviders !== undefined
        ? [...new Set(input.authProviders)].sort()
        : null;
    const res = await this.executor.query(
      `UPDATE accounts
       SET display_name = COALESCE(NULLIF($2, ''), display_name),
           email_verified_at = COALESCE(email_verified_at, $3),
           auth_providers = CASE
             WHEN $4::jsonb IS NULL THEN auth_providers
             ELSE (
               SELECT COALESCE(jsonb_agg(DISTINCT elem ORDER BY elem), '[]'::jsonb)
               FROM (
                 SELECT jsonb_array_elements_text(COALESCE(accounts.auth_providers, '[]'::jsonb)) AS elem
                 UNION
                 SELECT jsonb_array_elements_text($4::jsonb) AS elem
               ) combined
             )
           END,
           updated_at = NOW()
       WHERE id = $1 AND status = 'active'
       RETURNING id, email, display_name, status, erased_at, auth_user_id, email_verified_at, auth_providers, created_at, updated_at`,
      [
        input.accountId,
        input.displayName?.trim() ?? null,
        input.emailVerifiedAt ?? null,
        providers ? JSON.stringify(providers) : null,
      ],
    );
    const r = res.rows[0];
    return r ? mapAccountRow(r) : null;
  }

  async createSession(session: SessionRecord): Promise<SessionRecord> {
    await this.executor.query(
      `INSERT INTO sessions (id, token_hash, account_id, surface, commerce_free, expires_at, revoked_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        session.id,
        session.tokenHash,
        session.accountId,
        session.surface,
        session.commerceFree,
        session.expiresAt,
        session.revokedAt,
        session.createdAt,
      ],
    );
    return { ...session };
  }

  async findSessionByTokenHash(
    tokenHash: string,
  ): Promise<SessionRecord | null> {
    const res = await this.executor.query(
      `SELECT id, token_hash, account_id, surface, commerce_free, expires_at, revoked_at, created_at
       FROM sessions WHERE token_hash = $1`,
      [tokenHash],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      tokenHash: r.token_hash,
      accountId: r.account_id,
      surface: r.surface,
      commerceFree: r.commerce_free,
      expiresAt: toIso(r.expires_at),
      revokedAt: toNullableIso(r.revoked_at),
      createdAt: toIso(r.created_at),
    };
  }

  async findActiveSessionWithAccount(
    tokenHash: string,
  ): Promise<{ session: SessionRecord; account: AccountRecord } | null> {
    const res = await this.executor.query(
      `SELECT
         s.id AS s_id, s.token_hash AS s_token_hash, s.account_id AS s_account_id,
         s.surface AS s_surface, s.commerce_free AS s_commerce_free,
         s.expires_at AS s_expires_at, s.revoked_at AS s_revoked_at, s.created_at AS s_created_at,
         a.id, a.email, a.display_name, a.status, a.erased_at, a.auth_user_id,
         a.email_verified_at, a.auth_providers, a.created_at, a.updated_at
       FROM sessions s
       INNER JOIN accounts a ON a.id = s.account_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND a.status = 'active'
       LIMIT 1`,
      [tokenHash],
    );
    const r = res.rows[0];
    // Session TTLs are issued on the application clock, including inside a transaction.
    if (!r || !(Date.parse(toIso(r.s_expires_at)) > Date.now())) return null;
    return {
      session: {
        id: r.s_id,
        tokenHash: r.s_token_hash,
        accountId: r.s_account_id,
        surface: r.s_surface,
        commerceFree: r.s_commerce_free,
        expiresAt: toIso(r.s_expires_at),
        revokedAt: toNullableIso(r.s_revoked_at),
        createdAt: toIso(r.s_created_at),
      },
      account: mapAccountRow(r),
    };
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.executor.query(
      "UPDATE sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
      [tokenHash],
    );
  }

  async revokeAllAccountSessions(accountId: string): Promise<void> {
    await this.executor.query(
      "UPDATE sessions SET revoked_at = NOW() WHERE account_id = $1 AND revoked_at IS NULL",
      [accountId],
    );
  }

  async findActiveAtumLinkByMember(
    atumMemberId: string,
  ): Promise<AtumAccountLinkRecord | null> {
    const res = await this.executor.query(
      `SELECT * FROM atum_account_links WHERE atum_member_id = $1 AND status = 'active' LIMIT 1`,
      [atumMemberId],
    );
    const r = res.rows[0];
    return r ? mapAtumLink(r) : null;
  }

  async findActiveAtumLinkByAccount(
    accountId: string,
  ): Promise<AtumAccountLinkRecord | null> {
    const res = await this.executor.query(
      `SELECT * FROM atum_account_links WHERE account_id = $1 AND status = 'active' LIMIT 1`,
      [accountId],
    );
    const r = res.rows[0];
    return r ? mapAtumLink(r) : null;
  }

  async getLatestAtumLinkEpoch(accountId: string): Promise<{
    linkEpoch: number;
    bindingRevision: number;
  }> {
    const res = await this.executor.query(
      `SELECT COALESCE(MAX(link_epoch), 0) AS link_epoch, COALESCE(MAX(binding_revision), 0) AS binding_revision
       FROM atum_account_links WHERE account_id = $1`,
      [accountId],
    );
    return {
      linkEpoch: Number(res.rows[0]?.link_epoch ?? 0),
      bindingRevision: Number(res.rows[0]?.binding_revision ?? 0),
    };
  }

  async upsertAtumLink(
    link: AtumAccountLinkRecord,
  ): Promise<AtumAccountLinkRecord> {
    if (link.status === "active") {
      await this.executor.query(
        `UPDATE atum_account_links
         SET status = 'withdrawn', withdrawn_at = NOW(), updated_at = NOW()
         WHERE status = 'active' AND id <> $1 AND (atum_member_id = $2 OR account_id = $3)`,
        [link.id, link.atumMemberId, link.accountId],
      );
    }
    const res = await this.executor.query(
      `INSERT INTO atum_account_links
        (id, account_id, atum_member_id, status, link_epoch, binding_revision, acknowledged_at, withdrawn_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         link_epoch = EXCLUDED.link_epoch,
         binding_revision = EXCLUDED.binding_revision,
         acknowledged_at = EXCLUDED.acknowledged_at,
         withdrawn_at = EXCLUDED.withdrawn_at,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        link.id,
        link.accountId,
        link.atumMemberId,
        link.status,
        link.linkEpoch,
        link.bindingRevision,
        link.acknowledgedAt,
        link.withdrawnAt,
        link.createdAt,
        link.updatedAt,
      ],
    );
    return mapAtumLink(res.rows[0]);
  }

  async withdrawAtumLink(
    accountId: string,
    atumMemberId?: string,
  ): Promise<AtumAccountLinkRecord | null> {
    const res = await this.executor.query(
      `WITH
         u_bot AS (
           UPDATE atum_bot_bindings
           SET status = 'withdrawn', binding_revision = binding_revision + 1, updated_at = NOW()
           WHERE account_id = $1 AND status = 'active'
         ),
         u_spec AS (
           UPDATE atum_specialist_subjects
           SET status = 'withdrawn', link_epoch = link_epoch + 1, updated_at = NOW()
           WHERE account_id = $1 AND status = 'active'
         )
       UPDATE atum_account_links
       SET status = 'withdrawn',
           link_epoch = link_epoch + 1,
           binding_revision = binding_revision + 1,
           withdrawn_at = NOW(),
           updated_at = NOW()
       WHERE account_id = $1 AND status = 'active' AND ($2::text IS NULL OR atum_member_id = $2)
       RETURNING *`,
      [accountId, atumMemberId ?? null],
    );
    return res.rows[0] ? mapAtumLink(res.rows[0]) : null;
  }

  async createAtumLinkClaim(
    claim: AtumLinkClaimRecord,
  ): Promise<AtumLinkClaimRecord> {
    await this.executor.query(
      `INSERT INTO atum_link_claims
        (id, claim_token, atum_member_id, account_id, local_account_confirmed, lifecycle_acknowledged, status, expires_at, redeemed_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        claim.id,
        claim.claimToken,
        claim.atumMemberId,
        claim.accountId,
        claim.localAccountConfirmed,
        claim.lifecycleAcknowledged,
        claim.status,
        claim.expiresAt,
        claim.redeemedAt,
        claim.createdAt,
        claim.updatedAt,
      ],
    );
    return { ...claim };
  }

  async findAtumLinkClaimByToken(
    claimToken: string,
  ): Promise<AtumLinkClaimRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM atum_link_claims WHERE claim_token = $1",
      [claimToken],
    );
    return res.rows[0] ? mapAtumClaim(res.rows[0]) : null;
  }

  async updateAtumLinkClaim(
    claim: AtumLinkClaimRecord,
  ): Promise<AtumLinkClaimRecord> {
    await this.executor.query(
      `UPDATE atum_link_claims
       SET account_id = $2,
           local_account_confirmed = $3,
           lifecycle_acknowledged = $4,
           status = $5,
           redeemed_at = $6,
           updated_at = $7
       WHERE claim_token = $1`,
      [
        claim.claimToken,
        claim.accountId,
        claim.localAccountConfirmed,
        claim.lifecycleAcknowledged,
        claim.status,
        claim.redeemedAt,
        claim.updatedAt,
      ],
    );
    return { ...claim };
  }

  async appendAtumLinkEvent(
    event: Omit<AtumLinkEventRecord, "seq">,
  ): Promise<AtumLinkEventRecord> {
    const res = await this.claimAtumLinkEvent(event);
    return res.event;
  }

  async claimAtumLinkEvent(
    event: Omit<AtumLinkEventRecord, "seq">,
  ): Promise<{ claimed: boolean; event: AtumLinkEventRecord }> {
    const res = await this.executor.query(
      `INSERT INTO atum_link_events
        (event_id, atum_member_id, account_id, event_type, link_epoch, binding_revision, payload_json, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING *`,
      [
        event.eventId,
        event.atumMemberId,
        event.accountId,
        event.eventType,
        event.linkEpoch,
        event.bindingRevision,
        JSON.stringify(event.payload),
        event.createdAt,
      ],
    );
    const inserted = res.rows[0];
    if (inserted) {
      return {
        claimed: true,
        event: {
          seq: Number(inserted.seq),
          eventId: inserted.event_id,
          atumMemberId: inserted.atum_member_id,
          accountId: inserted.account_id,
          eventType: inserted.event_type,
          linkEpoch: Number(inserted.link_epoch),
          bindingRevision: Number(inserted.binding_revision),
          payload: inserted.payload_json ?? {},
          createdAt: toIso(inserted.created_at),
        },
      };
    }
    const existing = await this.findAtumLinkEventByEventId(event.eventId);
    if (existing) {
      return { claimed: false, event: existing };
    }
    return {
      claimed: false,
      event: {
        seq: 0,
        ...event,
      },
    };
  }

  async findAtumLinkEventByEventId(
    eventId: string,
  ): Promise<AtumLinkEventRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM atum_link_events WHERE event_id = $1 LIMIT 1",
      [eventId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      seq: Number(r.seq),
      eventId: r.event_id,
      atumMemberId: r.atum_member_id,
      accountId: r.account_id,
      eventType: r.event_type,
      linkEpoch: Number(r.link_epoch),
      bindingRevision: Number(r.binding_revision),
      payload: r.payload_json ?? {},
      createdAt: toIso(r.created_at),
    };
  }

  async listAtumLinkEvents(
    atumMemberId: string,
  ): Promise<AtumLinkEventRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM atum_link_events WHERE atum_member_id = $1 ORDER BY seq ASC",
      [atumMemberId],
    );
    return res.rows.map((r) => ({
      seq: Number(r.seq),
      eventId: r.event_id,
      atumMemberId: r.atum_member_id,
      accountId: r.account_id,
      eventType: r.event_type,
      linkEpoch: Number(r.link_epoch),
      bindingRevision: Number(r.binding_revision),
      payload: r.payload_json ?? {},
      createdAt: toIso(r.created_at),
    }));
  }

  async upsertBotBinding(
    binding: AtumBotBindingRecord,
  ): Promise<AtumBotBindingRecord> {
    await this.executor.query(
      `INSERT INTO atum_bot_bindings (bot_person_id, account_id, binding_revision, chip_revision, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (bot_person_id) DO UPDATE SET
         account_id = EXCLUDED.account_id,
         binding_revision = EXCLUDED.binding_revision,
         platform_binding_revision = NULL,
         chip_revision = EXCLUDED.chip_revision,
         status = EXCLUDED.status,
         updated_at = EXCLUDED.updated_at`,
      [
        binding.botPersonId,
        binding.accountId,
        binding.bindingRevision,
        binding.chipRevision,
        binding.status,
        binding.updatedAt,
      ],
    );
    return { ...binding };
  }

  async findBotBinding(
    botPersonId: number,
  ): Promise<AtumBotBindingRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM atum_bot_bindings WHERE bot_person_id = $1",
      [botPersonId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      botPersonId: Number(r.bot_person_id),
      accountId: r.account_id,
      bindingRevision: Number(r.binding_revision),
      platformBindingRevision: r.platform_binding_revision == null
        ? undefined : Number(r.platform_binding_revision),
      chipRevision: Number(r.chip_revision),
      status: r.status,
      updatedAt: toIso(r.updated_at),
    };
  }

  async findBotBindingByAccount(
    accountId: string,
  ): Promise<AtumBotBindingRecord | null> {
    const res = await this.executor.query(
      `SELECT * FROM atum_bot_bindings
       WHERE account_id = $1
       ORDER BY binding_revision DESC, updated_at DESC
       LIMIT 1`,
      [accountId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      botPersonId: Number(r.bot_person_id),
      accountId: r.account_id,
      bindingRevision: Number(r.binding_revision),
      platformBindingRevision: r.platform_binding_revision == null
        ? undefined : Number(r.platform_binding_revision),
      chipRevision: Number(r.chip_revision),
      status: r.status,
      updatedAt: toIso(r.updated_at),
    };
  }

  async upsertSpecialistSubject(
    subject: AtumSpecialistSubjectRecord,
  ): Promise<AtumSpecialistSubjectRecord> {
    await this.executor.query(
      `INSERT INTO atum_specialist_subjects (specialist_subject, account_id, link_epoch, status, updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (specialist_subject) DO UPDATE SET
         account_id = EXCLUDED.account_id,
         link_epoch = EXCLUDED.link_epoch,
         status = EXCLUDED.status,
         updated_at = EXCLUDED.updated_at`,
      [
        subject.specialistSubject,
        subject.accountId,
        subject.linkEpoch,
        subject.status,
        subject.updatedAt,
      ],
    );
    return { ...subject };
  }

  async findSpecialistSubject(
    specialistSubject: string,
  ): Promise<AtumSpecialistSubjectRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM atum_specialist_subjects WHERE specialist_subject = $1",
      [specialistSubject],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      specialistSubject: r.specialist_subject,
      accountId: r.account_id,
      linkEpoch: Number(r.link_epoch),
      status: r.status,
      updatedAt: toIso(r.updated_at),
    };
  }

  async saveConsentNotice(
    notice: StoredConsentNotice,
  ): Promise<StoredConsentNotice> {
    await this.executor.query(
      `INSERT INTO consent_notices (id, registry_kind, notice_version, locale, digest, payload_json, created_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
       ON CONFLICT (registry_kind, notice_version, locale, digest) DO NOTHING`,
      [
        notice.id,
        notice.registryKind,
        notice.noticeVersion,
        notice.locale,
        notice.digest,
        notice.payloadJson,
        notice.createdAt,
      ],
    );
    return { ...notice };
  }

  async findConsentReceiptById(
    appId: string,
    accountId: string,
    id: string,
  ): Promise<StoredConsentReceipt | null> {
    const res = await this.executor.query(
      `SELECT * FROM consent_receipts WHERE app_id = $1 AND account_id = $2 AND id = $3`,
      [appId, accountId, id],
    );
    return res.rows[0] ? mapConsentReceipt(res.rows[0]) : null;
  }

  async listLatestConsentReceipts(
    appId: string,
    accountId: string,
    purposes: readonly AnyConsentPurpose[],
  ): Promise<Map<AnyConsentPurpose, StoredConsentReceipt>> {
    const res = await this.executor.query(
      `SELECT DISTINCT ON (purpose) *
       FROM consent_receipts
       WHERE app_id = $1 AND account_id = $2 AND purpose = ANY($3::text[])
       ORDER BY purpose, ledger_seq DESC`,
      [appId, accountId, purposes],
    );
    const map = new Map<AnyConsentPurpose, StoredConsentReceipt>();
    for (const row of res.rows) {
      const mapped = mapConsentReceipt(row);
      map.set(mapped.purpose, mapped);
    }
    return map;
  }

  async listAllConsentReceipts(
    accountId: string,
  ): Promise<StoredConsentReceipt[]> {
    const res = await this.executor.query(
      "SELECT * FROM consent_receipts WHERE account_id = $1 ORDER BY ledger_seq ASC",
      [accountId],
    );
    return res.rows.map(mapConsentReceipt);
  }

  async appendConsentReceipt(input: {
    receipt: Omit<StoredConsentReceipt, "ledgerSeq">;
    effects: readonly WithdrawalEffect[];
  }): Promise<{
    receipt: StoredConsentReceipt;
    epoch: ConsentEpochRecord;
    intents: ConsentIntentRecord[];
  }> {
    return this.withTransaction(async (client) => {
      const r = input.receipt;
      const inserted = await client.query(
        `INSERT INTO consent_receipts
          (id, app_id, account_id, registry_kind, purpose, action, notice_version, notice_digest, locale, surface, evidence_kind, evidence_reference, recorded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          r.id,
          r.scope.appId,
          r.scope.accountId,
          r.registryKind,
          r.purpose,
          r.action,
          r.notice.version,
          r.notice.digest,
          r.locale,
          r.surface,
          r.evidence.kind,
          r.evidence.reference,
          r.recordedAt,
        ],
      );
      const receipt = mapConsentReceipt(inserted.rows[0]);

      const epochRes = await client.query(
        `INSERT INTO consent_epochs (account_id, purpose, epoch, current_action, current_receipt_id, updated_at)
         VALUES ($1, $2, 1, $3, $4, $5)
         ON CONFLICT (account_id, purpose) DO UPDATE SET
           epoch = consent_epochs.epoch + 1,
           current_action = EXCLUDED.current_action,
           current_receipt_id = EXCLUDED.current_receipt_id,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          r.scope.accountId,
          r.purpose,
          r.action,
          r.id,
          r.recordedAt,
        ],
      );
      const ep = epochRes.rows[0];
      const epoch: ConsentEpochRecord = {
        accountId: ep.account_id,
        purpose: ep.purpose,
        epoch: Number(ep.epoch),
        currentAction: ep.current_action,
        currentReceiptId: ep.current_receipt_id,
        updatedAt: toIso(ep.updated_at),
      };

      const intents: ConsentIntentRecord[] = [];
      for (const effect of input.effects) {
        const intentId = `ci_${randomUUID()}`;
        await client.query(
          `INSERT INTO consent_intents (id, account_id, receipt_id, purpose, effect, status, created_at)
           VALUES ($1,$2,$3,$4,$5,'queued',$6)`,
          [intentId, r.scope.accountId, r.id, r.purpose, effect, r.recordedAt],
        );
        intents.push({
          id: intentId,
          accountId: r.scope.accountId,
          receiptId: r.id,
          purpose: r.purpose,
          effect,
          status: "queued",
          createdAt: r.recordedAt,
          appliedAt: null,
        });
      }

      return { receipt, epoch, intents };
    });
  }

  async getConsentEpoch(
    accountId: string,
    purpose: AnyConsentPurpose,
  ): Promise<ConsentEpochRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM consent_epochs WHERE account_id = $1 AND purpose = $2",
      [accountId, purpose],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      accountId: r.account_id,
      purpose: r.purpose,
      epoch: Number(r.epoch),
      currentAction: r.current_action,
      currentReceiptId: r.current_receipt_id,
      updatedAt: toIso(r.updated_at),
    };
  }

  async listConsentIntents(accountId: string): Promise<ConsentIntentRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM consent_intents WHERE account_id = $1 ORDER BY created_at ASC",
      [accountId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      receiptId: r.receipt_id,
      purpose: r.purpose,
      effect: r.effect,
      status: r.status,
      createdAt: toIso(r.created_at),
      appliedAt: toNullableIso(r.applied_at),
    }));
  }

  async recordTermsAcceptance(
    record: TermsAcceptanceRecord,
  ): Promise<TermsAcceptanceRecord> {
    await this.executor.query(
      `INSERT INTO terms_acceptances (id, account_id, terms_version, locale, surface, evidence_reference, accepted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        record.id,
        record.accountId,
        record.termsVersion,
        record.locale,
        record.surface,
        record.evidenceReference,
        record.acceptedAt,
      ],
    );
    return { ...record };
  }

  async listTermsAcceptances(
    accountId: string,
  ): Promise<TermsAcceptanceRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM terms_acceptances WHERE account_id = $1 ORDER BY accepted_at DESC",
      [accountId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      termsVersion: r.terms_version,
      locale: r.locale,
      surface: r.surface,
      evidenceReference: r.evidence_reference,
      acceptedAt: toIso(r.accepted_at),
    }));
  }

  async insertMemoryNote(
    note: MemoryNoteRecord,
    options?: {
      expectedCoreReceiptId?: string;
      expectedAdultReceiptId?: string;
      expectedMemoryReceiptId?: string;
    },
  ): Promise<MemoryNoteRecord> {
    return this.withAccountLock(note.accountId, async () => {
      const core = await this.getConsentEpoch(note.accountId, "core");
      const adult = await this.getConsentEpoch(note.accountId, "adult");
      const memory = await this.getConsentEpoch(note.accountId, "memory");
      if (
        core?.currentAction !== "grant" ||
        adult?.currentAction !== "grant" ||
        memory?.currentAction !== "grant"
      ) {
        throw new ConsentFenceError();
      }
      if (
        (options?.expectedCoreReceiptId &&
          core.currentReceiptId !== options.expectedCoreReceiptId) ||
        (options?.expectedAdultReceiptId &&
          adult.currentReceiptId !== options.expectedAdultReceiptId) ||
        (options?.expectedMemoryReceiptId &&
          memory.currentReceiptId !== options.expectedMemoryReceiptId)
      ) {
        throw new ConsentFenceError(
          "Memory write blocked by stale consent checkpoint (MP001)",
        );
      }

      await this.executor.query(
        `INSERT INTO memory_notes (id, account_id, slot, content, provenance_json, invalid_at, replaced_by, created_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,
        [
          note.id,
          note.accountId,
          note.slot,
          note.content,
          JSON.stringify(note.provenance),
          note.invalidAt,
          note.replacedBy,
          note.createdAt,
        ],
      );
      return { ...note };
    });
  }

  async listMemoryNotes(accountId: string): Promise<MemoryNoteRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM memory_notes WHERE account_id = $1 ORDER BY created_at ASC",
      [accountId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      slot: r.slot,
      content: r.content,
      provenance: r.provenance_json ?? {},
      invalidAt: toNullableIso(r.invalid_at),
      replacedBy: r.replaced_by,
      createdAt: toIso(r.created_at),
    }));
  }

  async ensureSelfTaxPerson(
    accountId: string,
    displayLabel: string,
  ): Promise<TaxPersonRecord> {
    const taxpayerKey = `tp_${accountId}_self`;
    const res = await this.executor.query(
      `INSERT INTO tax_persons (taxpayer_key, account_id, relationship, display_label)
       VALUES ($1, $2, 'self', $3)
       ON CONFLICT (account_id, relationship) DO UPDATE SET display_label = tax_persons.display_label
       RETURNING *`,
      [taxpayerKey, accountId, displayLabel],
    );
    const r = res.rows[0];
    return {
      taxpayerKey: r.taxpayer_key,
      accountId: r.account_id,
      relationship: "self",
      displayLabel: r.display_label,
      createdAt: toIso(r.created_at),
    };
  }

  async createTaxPersonRaw(input: {
    taxpayerKey: string;
    accountId: string;
    relationship: string;
    displayLabel: string;
  }): Promise<TaxPersonRecord> {
    const res = await this.executor.query(
      `INSERT INTO tax_persons (taxpayer_key, account_id, relationship, display_label)
       VALUES ($1,$2,$3,$4)
       RETURNING *`,
      [input.taxpayerKey, input.accountId, input.relationship, input.displayLabel],
    );
    const r = res.rows[0];
    return {
      taxpayerKey: r.taxpayer_key,
      accountId: r.account_id,
      relationship: "self",
      displayLabel: r.display_label,
      createdAt: toIso(r.created_at),
    };
  }

  async listTaxPersons(accountId: string): Promise<TaxPersonRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM tax_persons WHERE account_id = $1",
      [accountId],
    );
    return res.rows.map((r) => ({
      taxpayerKey: r.taxpayer_key,
      accountId: r.account_id,
      relationship: "self",
      displayLabel: r.display_label,
      createdAt: toIso(r.created_at),
    }));
  }

  async createTaxEntity(entity: TaxEntityRecord): Promise<TaxEntityRecord> {
    if (entity.isActive) {
      await this.executor.query(
        "UPDATE tax_entities SET is_active = FALSE WHERE account_id = $1 AND is_active = TRUE",
        [entity.accountId],
      );
    }
    const res = await this.executor.query(
      `INSERT INTO tax_entities
        (id, account_id, taxpayer_key, entity_type, custom_name, software_stack, urgent_goal, tax_year, entity_revision, evidence_revision, is_active, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        entity.id,
        entity.accountId,
        entity.taxpayerKey,
        entity.entityType,
        entity.customName,
        entity.softwareStack,
        entity.urgentGoal,
        entity.taxYear,
        entity.entityRevision,
        entity.evidenceRevision,
        entity.isActive,
        entity.createdAt,
        entity.updatedAt,
      ],
    );
    return mapTaxEntity(res.rows[0]);
  }

  async listTaxEntities(accountId: string): Promise<TaxEntityRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM tax_entities WHERE account_id = $1 ORDER BY created_at ASC",
      [accountId],
    );
    return res.rows.map(mapTaxEntity);
  }

  async findTaxEntityById(
    accountId: string,
    entityId: string,
  ): Promise<TaxEntityRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM tax_entities WHERE account_id = $1 AND id = $2",
      [accountId, entityId],
    );
    return res.rows[0] ? mapTaxEntity(res.rows[0]) : null;
  }

  async getActiveTaxEntity(accountId: string): Promise<TaxEntityRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM tax_entities WHERE account_id = $1 AND is_active = TRUE LIMIT 1",
      [accountId],
    );
    return res.rows[0] ? mapTaxEntity(res.rows[0]) : null;
  }

  async activateTaxEntity(
    accountId: string,
    entityId: string,
  ): Promise<{ entity: TaxEntityRecord; context: ConversationContextRecord }> {
    await this.executor.query(
      "UPDATE tax_entities SET is_active = FALSE WHERE account_id = $1 AND is_active = TRUE",
      [accountId],
    );
    const res = await this.executor.query(
      `UPDATE tax_entities
       SET is_active = TRUE, entity_revision = entity_revision + 1, updated_at = NOW()
       WHERE account_id = $1 AND id = $2
       RETURNING *`,
      [accountId, entityId],
    );
    if (!res.rows[0]) throw new Error("Entity not found");
    const entity = mapTaxEntity(res.rows[0]);

    await this.executor.query(
      `UPDATE conversation_contexts SET status = 'archived', updated_at = NOW()
       WHERE account_id = $1 AND status = 'active'`,
      [accountId],
    );
    const context = await this.getOrCreateActiveContext(entity);
    return { entity, context };
  }

  async bumpEntityEvidenceRevision(
    accountId: string,
    entityId: string,
  ): Promise<TaxEntityRecord> {
    const res = await this.executor.query(
      `UPDATE tax_entities SET evidence_revision = evidence_revision + 1, updated_at = NOW()
       WHERE account_id = $1 AND id = $2 RETURNING *`,
      [accountId, entityId],
    );
    if (!res.rows[0]) throw new Error("Entity not found");
    return mapTaxEntity(res.rows[0]);
  }

  async getDeclaredFacts(
    accountId: string,
    entityId: string,
  ): Promise<Record<string, unknown> | null> {
    const res = await this.executor.query(
      "SELECT declared_facts_json FROM tax_entities WHERE account_id = $1 AND id = $2",
      [accountId, entityId],
    );
    return res.rows[0] ? (res.rows[0].declared_facts_json ?? {}) : null;
  }

  async compareAndSetDeclaredFact(input: DeclaredFactWrite): Promise<boolean> {
    const { expected } = input;
    const res = await this.executor.query(
      `UPDATE tax_entities
       SET declared_facts_json = jsonb_set(declared_facts_json, ARRAY[$3::text], $4::jsonb, TRUE),
           updated_at = NOW()
       WHERE account_id = $1 AND id = $2
         AND ($5::boolean IS FALSE OR (
           is_active = TRUE
           AND entity_revision = $6::int
           AND evidence_revision = $7::int
           AND tax_year = $8::int
           AND (declared_facts_json -> $3::text) IS NOT DISTINCT FROM $9::jsonb
         ))`,
      [
        input.accountId,
        input.entityId,
        input.fact,
        JSON.stringify(input.next),
        expected !== undefined,
        expected?.entityRevision ?? null,
        expected?.evidenceRevision ?? null,
        expected?.taxYear ?? null,
        expected?.prior ? JSON.stringify(expected.prior) : null,
      ],
    );
    return res.rowCount === 1;
  }

  async getOrCreateActiveContext(
    entity: TaxEntityRecord,
  ): Promise<ConversationContextRecord> {
    const taxPeriod = String(entity.taxYear);
    const scopeKey = formatScopeKey({
      accountId: entity.accountId,
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      taxPeriod,
      revision: entity.entityRevision,
    });
    const res = await this.executor.query(
      `INSERT INTO conversation_contexts
        (scope_key, account_id, taxpayer_key, entity_id, tax_period, revision, context_epoch, status)
       VALUES ($1,$2,$3,$4,$5,$6,$6,'active')
       ON CONFLICT (scope_key) DO UPDATE SET status = 'active', updated_at = NOW()
       RETURNING *`,
      [
        scopeKey,
        entity.accountId,
        entity.taxpayerKey,
        entity.id,
        taxPeriod,
        entity.entityRevision,
      ],
    );
    const r = res.rows[0];
    return {
      scopeKey: r.scope_key,
      accountId: r.account_id,
      taxpayerKey: r.taxpayer_key,
      entityId: r.entity_id,
      taxPeriod: r.tax_period,
      revision: Number(r.revision),
      contextEpoch: Number(r.context_epoch),
      status: r.status,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    };
  }

  async createVaultDocument(
    doc: VaultDocumentRecord,
  ): Promise<VaultDocumentRecord> {
    const res = await this.executor.query(
      `INSERT INTO vault_documents
        (id, account_id, taxpayer_key, entity_id, tax_period, evidence_revision, storage_key, original_filename, mime_type, size_bytes, sha256, status, consent_receipt_id, extracted_text_present, frozen_in_report, purge_after, purged_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING *`,
      [
        doc.id,
        doc.accountId,
        doc.taxpayerKey,
        doc.entityId,
        doc.taxPeriod,
        doc.evidenceRevision,
        doc.storageKey,
        doc.originalFilename,
        doc.mimeType,
        doc.sizeBytes,
        doc.sha256,
        doc.status,
        doc.consentReceiptId,
        doc.extractedTextPresent,
        doc.frozenInReport,
        doc.purgeAfter,
        doc.purgedAt,
        doc.createdAt,
        doc.updatedAt,
      ],
    );
    return mapVaultDocument(res.rows[0]);
  }

  async findVaultDocumentInScope(
    scope: EntityScopeKeyParts,
    documentId: string,
  ): Promise<VaultDocumentRecord | null> {
    const res = await this.executor.query(
      `SELECT * FROM vault_documents
       WHERE id = $1 AND account_id = $2 AND taxpayer_key = $3 AND entity_id = $4 AND tax_period = $5`,
      [
        documentId,
        scope.accountId,
        scope.taxpayerKey,
        scope.entityId,
        scope.taxPeriod,
      ],
    );
    return res.rows[0] ? mapVaultDocument(res.rows[0]) : null;
  }

  async listVaultDocuments(
    accountId: string,
    entityId?: string,
  ): Promise<VaultDocumentRecord[]> {
    const res = await this.executor.query(
      `SELECT * FROM vault_documents
       WHERE account_id = $1 AND ($2::text IS NULL OR entity_id = $2)
       ORDER BY created_at DESC`,
      [accountId, entityId ?? null],
    );
    return res.rows.map(mapVaultDocument);
  }

  async updateVaultDocument(
    doc: VaultDocumentRecord,
  ): Promise<VaultDocumentRecord> {
    const res = await this.executor.query(
      `UPDATE vault_documents
       SET sha256 = $2, status = $3, extracted_text_present = $4, frozen_in_report = $5,
           purge_after = $6, purged_at = $7, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        doc.id,
        doc.sha256,
        doc.status,
        doc.extractedTextPresent,
        doc.frozenInReport,
        doc.purgeAfter,
        doc.purgedAt,
      ],
    );
    return mapVaultDocument(res.rows[0]);
  }

  async upsertChecklistItem(
    item: ChecklistItemRecord,
  ): Promise<ChecklistItemRecord> {
    await this.executor.query(
      `INSERT INTO evidence_checklist_items
        (id, account_id, taxpayer_key, entity_id, tax_period, sku, obligation, source_key, period_key, state, zero_eligible, detail, guide_id, evidence_revision, confirmed_value_json, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
       ON CONFLICT (id) DO UPDATE SET
         state = EXCLUDED.state,
         zero_eligible = EXCLUDED.zero_eligible,
         detail = EXCLUDED.detail,
         evidence_revision = EXCLUDED.evidence_revision,
         confirmed_value_json = EXCLUDED.confirmed_value_json,
         updated_at = EXCLUDED.updated_at`,
      [
        item.id,
        item.accountId,
        item.taxpayerKey,
        item.entityId,
        item.taxPeriod,
        item.sku,
        item.obligation,
        item.sourceKey,
        item.periodKey,
        item.state,
        item.zeroEligible,
        item.detail,
        item.guideId,
        item.evidenceRevision,
        item.confirmedValue ? JSON.stringify(item.confirmedValue) : null,
        item.updatedAt,
      ],
    );
    return { ...item };
  }

  async findChecklistItemInScope(
    scope: EntityScopeKeyParts,
    itemId: string,
  ): Promise<ChecklistItemRecord | null> {
    const res = await this.executor.query(
      `SELECT * FROM evidence_checklist_items
       WHERE id = $1 AND account_id = $2 AND taxpayer_key = $3 AND entity_id = $4 AND tax_period = $5`,
      [itemId, scope.accountId, scope.taxpayerKey, scope.entityId, scope.taxPeriod],
    );
    return res.rows[0] ? mapChecklistItem(res.rows[0]) : null;
  }

  async listChecklistItems(
    accountId: string,
    entityId: string,
  ): Promise<ChecklistItemRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM evidence_checklist_items WHERE account_id = $1 AND entity_id = $2 ORDER BY period_key ASC",
      [accountId, entityId],
    );
    return res.rows.map(mapChecklistItem);
  }

  async getRetentionPolicy(accountId: string): Promise<RetentionPolicy> {
    const res = await this.executor.query(
      "SELECT retention_policy FROM vault_retention_settings WHERE account_id = $1",
      [accountId],
    );
    return (res.rows[0]?.retention_policy as RetentionPolicy) ?? "30_days";
  }

  async setRetentionPolicy(
    accountId: string,
    policy: RetentionPolicy,
  ): Promise<RetentionPolicy> {
    await this.executor.query(
      `INSERT INTO vault_retention_settings (account_id, retention_policy, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (account_id) DO UPDATE SET retention_policy = EXCLUDED.retention_policy, updated_at = NOW()`,
      [accountId, policy],
    );
    return policy;
  }

  async getActiveVersion(): Promise<ActiveVersionRecord> {
    const res = await this.executor.query(
      "SELECT * FROM active_versions WHERE singleton_id = TRUE",
    );
    const r = res.rows[0];
    return {
      versionSetId: r.version_set_id,
      riskCatalogVersion: r.risk_catalog_version,
      copyPackSha256: r.copy_pack_sha256,
      legalDataAsOf:
        r.legal_data_as_of instanceof Date
          ? r.legal_data_as_of.toISOString().slice(0, 10)
          : String(r.legal_data_as_of),
      promotedAt: toIso(r.promoted_at),
    };
  }

  async findTurnByRequestKey(
    accountId: string,
    surface: TurnSurface,
    requestKey: string,
  ): Promise<TurnRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM turns WHERE account_id = $1 AND surface = $2 AND request_key = $3",
      [accountId, surface, requestKey],
    );
    return res.rows[0] ? mapTurn(res.rows[0]) : null;
  }

  async findTurnById(turnId: string): Promise<TurnRecord | null> {
    const res = await this.executor.query("SELECT * FROM turns WHERE id = $1", [
      turnId,
    ]);
    return res.rows[0] ? mapTurn(res.rows[0]) : null;
  }

  async createTurn(turn: TurnRecord): Promise<TurnRecord> {
    const res = await this.executor.query(
      `INSERT INTO turns
        (id, request_key, account_id, surface, scope_key, taxpayer_key, entity_id, tax_period, entity_revision, input_fingerprint, status, outcome, canonical_message_id, canonical_reply_text, canonical_cards_json, version_set_id, link_epoch, binding_revision, consent_epoch, adult_consent_epoch, debit_id, receipt_completed, created_at, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       RETURNING *`,
      [
        turn.id,
        turn.requestKey,
        turn.accountId,
        turn.surface,
        turn.scopeKey,
        turn.taxpayerKey,
        turn.entityId,
        turn.taxPeriod,
        turn.entityRevision,
        turn.inputFingerprint,
        turn.status,
        turn.outcome,
        turn.canonicalMessageId,
        turn.canonicalReplyText,
        JSON.stringify(turn.canonicalCards),
        turn.versionSetId,
        turn.linkEpoch,
        turn.bindingRevision,
        turn.consentEpoch,
        turn.adultConsentEpoch ?? 0,
        turn.debitId,
        turn.receiptCompleted,
        turn.createdAt,
        turn.completedAt,
      ],
    );
    return mapTurn(res.rows[0]);
  }

  async updateTurn(turn: TurnRecord): Promise<TurnRecord> {
    const res = await this.executor.query(
      `UPDATE turns
       SET status = $2, outcome = $3, canonical_message_id = $4, canonical_reply_text = $5,
           canonical_cards_json = $6::jsonb, debit_id = $7, receipt_completed = $8, completed_at = $9,
           scope_key = $10, entity_id = $11, entity_revision = $12, input_fingerprint = $13,
           link_epoch = $14, binding_revision = $15, consent_epoch = $16, adult_consent_epoch = $17, created_at = $18
       WHERE id = $1 RETURNING *`,
      [
        turn.id,
        turn.status,
        turn.outcome,
        turn.canonicalMessageId,
        turn.canonicalReplyText,
        JSON.stringify(turn.canonicalCards),
        turn.debitId,
        turn.receiptCompleted,
        turn.completedAt,
        turn.scopeKey,
        turn.entityId,
        turn.entityRevision,
        turn.inputFingerprint,
        turn.linkEpoch,
        turn.bindingRevision,
        turn.consentEpoch,
        turn.adultConsentEpoch ?? 0,
        turn.createdAt,
      ],
    );
    return mapTurn(res.rows[0]);
  }

  async appendTurnMessage(msg: TurnMessageRecord): Promise<TurnMessageRecord> {
    await this.executor.query(
      `INSERT INTO turn_messages (id, turn_id, scope_key, account_id, entity_id, role, content, locale, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        msg.id,
        msg.turnId,
        msg.scopeKey,
        msg.accountId,
        msg.entityId,
        msg.role,
        msg.content,
        msg.locale,
        msg.createdAt,
      ],
    );
    return { ...msg };
  }

  async listTurnMessagesByScope(scopeKey: string): Promise<TurnMessageRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM turn_messages WHERE scope_key = $1 ORDER BY created_at ASC",
      [scopeKey],
    );
    return res.rows.map(mapTurnMessage);
  }

  async listTurnsByIds(
    accountId: string,
    turnIds: readonly string[],
  ): Promise<TurnRecord[]> {
    if (turnIds.length === 0) return [];
    const res = await this.executor.query(
      "SELECT * FROM turns WHERE account_id = $1 AND id = ANY($2::text[])",
      [accountId, [...turnIds]],
    );
    return res.rows.map(mapTurn);
  }

  async listAllAccountTurnMessages(
    accountId: string,
  ): Promise<TurnMessageRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM turn_messages WHERE account_id = $1 ORDER BY created_at ASC",
      [accountId],
    );
    return res.rows.map(mapTurnMessage);
  }

  async countActiveStarterReservations(accountId: string): Promise<number> {
    const res = await this.executor.query(
      `SELECT COUNT(*)::int AS cnt FROM starter_message_reservations
       WHERE account_id = $1 AND status IN ('reserved', 'committed')`,
      [accountId],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async reserveStarterTurn(input: {
    id: string;
    accountId: string;
    surface: TurnSurface;
    turnId: string;
    requestKey: string;
    maxStarterMessages: number;
  }): Promise<
    | { ok: true; reservation: StarterReservationRecord; usedCount: number }
    | { ok: false; reason: "starter_exhausted"; usedCount: number }
  > {
    const existingRes = await this.executor.query(
      "SELECT * FROM starter_message_reservations WHERE account_id = $1 AND surface = $2 AND request_key = $3",
      [input.accountId, input.surface, input.requestKey],
    );
    const used = await this.countActiveStarterReservations(input.accountId);
    if (existingRes.rows[0] && existingRes.rows[0].status !== "released") {
      return {
        ok: true,
        reservation: mapStarterReservation(existingRes.rows[0]),
        usedCount: used,
      };
    }
    if (used >= input.maxStarterMessages) {
      return { ok: false, reason: "starter_exhausted", usedCount: used };
    }
    if (existingRes.rows[0] && existingRes.rows[0].status === "released") {
      const updated = await this.executor.query(
        `UPDATE starter_message_reservations
         SET status = 'reserved', turn_id = $4, settled_at = NULL
         WHERE account_id = $1 AND surface = $2 AND request_key = $3
         RETURNING *`,
        [input.accountId, input.surface, input.requestKey, input.turnId],
      );
      return {
        ok: true,
        reservation: mapStarterReservation(updated.rows[0]),
        usedCount: used + 1,
      };
    }
    const inserted = await this.executor.query(
      `INSERT INTO starter_message_reservations (id, account_id, surface, turn_id, request_key, status)
       VALUES ($1,$2,$3,$4,$5,'reserved') RETURNING *`,
      [input.id, input.accountId, input.surface, input.turnId, input.requestKey],
    );
    return {
      ok: true,
      reservation: mapStarterReservation(inserted.rows[0]),
      usedCount: used + 1,
    };
  }

  async settleStarterReservation(
    accountId: string,
    surface: TurnSurface,
    requestKey: string,
    status: "committed" | "released",
  ): Promise<StarterReservationRecord | null> {
    const res = await this.executor.query(
      `UPDATE starter_message_reservations
       SET status = $4, settled_at = NOW()
       WHERE account_id = $1 AND surface = $2 AND request_key = $3 AND status = 'reserved'
       RETURNING *`,
      [accountId, surface, requestKey, status],
    );
    if (res.rows[0]) return mapStarterReservation(res.rows[0]);
    const existing = await this.executor.query(
      "SELECT * FROM starter_message_reservations WHERE account_id = $1 AND surface = $2 AND request_key = $3",
      [accountId, surface, requestKey],
    );
    return existing.rows[0] ? mapStarterReservation(existing.rows[0]) : null;
  }

  async listStarterReservations(
    accountId: string,
  ): Promise<StarterReservationRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM starter_message_reservations WHERE account_id = $1 ORDER BY created_at ASC",
      [accountId],
    );
    return res.rows.map(mapStarterReservation);
  }

  async enqueueOutboxDelivery(
    delivery: OutboxDeliveryRecord,
  ): Promise<OutboxDeliveryRecord> {
    const updatedAt = delivery.updatedAt ?? delivery.createdAt;
    await this.executor.query(
      `INSERT INTO outbox_deliveries
        (id, turn_id, account_id, surface, target_chat_id, link_epoch, binding_revision, consent_epoch, adult_consent_epoch, payload_json, status, attempts, created_at, updated_at, delivered_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15)`,
      [
        delivery.id,
        delivery.turnId,
        delivery.accountId,
        delivery.surface,
        delivery.targetChatId,
        delivery.linkEpoch,
        delivery.bindingRevision,
        delivery.consentEpoch,
        delivery.adultConsentEpoch ?? 0,
        JSON.stringify(delivery.payload),
        delivery.status,
        delivery.attempts,
        delivery.createdAt,
        updatedAt,
        delivery.deliveredAt,
      ],
    );
    return { ...delivery, updatedAt };
  }

  async updateOutboxDelivery(
    delivery: OutboxDeliveryRecord,
  ): Promise<OutboxDeliveryRecord> {
    const updatedAt = new Date().toISOString();
    await this.executor.query(
      `UPDATE outbox_deliveries
       SET status = $2, attempts = $3, delivered_at = $4, updated_at = $5
       WHERE id = $1`,
      [delivery.id, delivery.status, delivery.attempts, delivery.deliveredAt, updatedAt],
    );
    return { ...delivery, updatedAt };
  }

  async findOutboxDeliveryByTurnId(
    turnId: string,
  ): Promise<OutboxDeliveryRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM outbox_deliveries WHERE turn_id = $1 ORDER BY created_at DESC LIMIT 1",
      [turnId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      turnId: r.turn_id,
      accountId: r.account_id,
      surface: r.surface,
      targetChatId: r.target_chat_id ? Number(r.target_chat_id) : null,
      linkEpoch: Number(r.link_epoch),
      bindingRevision: Number(r.binding_revision),
      consentEpoch: Number(r.consent_epoch),
      adultConsentEpoch: Number(r.adult_consent_epoch ?? 0),
      payload: r.payload_json ?? {},
      status: r.status,
      attempts: Number(r.attempts),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at ?? r.created_at),
      deliveredAt: toNullableIso(r.delivered_at),
    };
  }

  async listOutboxDeliveries(
    accountId: string,
  ): Promise<OutboxDeliveryRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM outbox_deliveries WHERE account_id = $1 ORDER BY created_at ASC",
      [accountId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      turnId: r.turn_id,
      accountId: r.account_id,
      surface: r.surface,
      targetChatId: r.target_chat_id ? Number(r.target_chat_id) : null,
      linkEpoch: Number(r.link_epoch),
      bindingRevision: Number(r.binding_revision),
      consentEpoch: Number(r.consent_epoch),
      adultConsentEpoch: Number(r.adult_consent_epoch ?? 0),
      payload: r.payload_json ?? {},
      status: r.status,
      attempts: Number(r.attempts),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at ?? r.created_at),
      deliveredAt: toNullableIso(r.delivered_at),
    }));
  }

  async recordPreconsentDedup(
    dedupKey: string,
    surface: string,
    externalActorId: string,
  ): Promise<boolean> {
    const res = await this.executor.query(
      `INSERT INTO preconsent_dedup (dedup_key, surface, external_actor_id)
       VALUES ($1,$2,$3) ON CONFLICT (dedup_key) DO NOTHING`,
      [dedupKey, surface, externalActorId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async createPrivacyRequest(
    req: PrivacyRequestRecord,
  ): Promise<PrivacyRequestRecord> {
    const res = await this.executor.query(
      `INSERT INTO privacy_requests
        (id, account_id, request_type, status, surface, verified_session_ref, received_at, respond_due_at, complete_due_at, requires_third_party_sweep, extension_reason, exception_reason, completion_proof_json, storage_sweep_remaining, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)
       RETURNING *`,
      [
        req.id,
        req.accountId,
        req.requestType,
        req.status,
        req.surface,
        req.verifiedSessionRef,
        req.receivedAt,
        req.respondDueAt,
        req.completeDueAt,
        req.requiresThirdPartySweep,
        req.extensionReason,
        req.exceptionReason,
        req.completionProof ? JSON.stringify(req.completionProof) : null,
        req.storageSweepRemaining,
        req.createdAt,
        req.updatedAt,
      ],
    );
    return mapPrivacyRequest(res.rows[0]);
  }

  async findPrivacyRequestById(
    accountId: string,
    requestId: string,
  ): Promise<PrivacyRequestRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM privacy_requests WHERE account_id = $1 AND id = $2",
      [accountId, requestId],
    );
    return res.rows[0] ? mapPrivacyRequest(res.rows[0]) : null;
  }

  async findPrivacyRequestByIdOnly(
    requestId: string,
  ): Promise<PrivacyRequestRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM privacy_requests WHERE id = $1 LIMIT 1",
      [requestId],
    );
    return res.rows[0] ? mapPrivacyRequest(res.rows[0]) : null;
  }

  async listPrivacyRequests(
    accountId: string,
  ): Promise<PrivacyRequestRecord[]> {
    const res = await this.executor.query(
      "SELECT * FROM privacy_requests WHERE account_id = $1 ORDER BY created_at DESC",
      [accountId],
    );
    return res.rows.map(mapPrivacyRequest);
  }

  async updatePrivacyRequest(
    req: PrivacyRequestRecord,
  ): Promise<PrivacyRequestRecord> {
    const res = await this.executor.query(
      `UPDATE privacy_requests
       SET status = $2, extension_reason = $3, exception_reason = $4,
           completion_proof_json = $5::jsonb, storage_sweep_remaining = $6, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        req.id,
        req.status,
        req.extensionReason,
        req.exceptionReason,
        req.completionProof ? JSON.stringify(req.completionProof) : null,
        req.storageSweepRemaining,
      ],
    );
    return mapPrivacyRequest(res.rows[0]);
  }

  async purgeRawVaultDocuments(accountId: string): Promise<{
    purgedDocumentIds: string[];
    purgedStorageKeys: string[];
    retainedFrozenCount: number;
  }> {
    const res = await this.executor.query(
      `UPDATE vault_documents
       SET status = 'purged', extracted_text_present = FALSE, purged_at = NOW(), updated_at = NOW()
       WHERE account_id = $1 AND status <> 'purged'
       RETURNING id, storage_key`,
      [accountId],
    );
    const frozenRes = await this.executor.query(
      "SELECT COUNT(*)::int AS cnt FROM vault_documents WHERE account_id = $1 AND frozen_in_report = TRUE",
      [accountId],
    );
    return {
      purgedDocumentIds: res.rows.map((r) => r.id),
      purgedStorageKeys: res.rows.map((r) => r.storage_key),
      retainedFrozenCount: Number(frozenRes.rows[0]?.cnt ?? 0),
    };
  }

  async recordErasureTombstone(
    tombstone: ErasureTombstoneRecord,
  ): Promise<ErasureTombstoneRecord> {
    await this.executor.query(
      `INSERT INTO erasure_tombstones (account_id, request_id, erased_at, consent_existence_digest, completion_proof_json)
       VALUES ($1,$2,$3,$4,$5::jsonb)
       ON CONFLICT (account_id) DO UPDATE SET
         request_id = EXCLUDED.request_id,
         erased_at = EXCLUDED.erased_at,
         completion_proof_json = EXCLUDED.completion_proof_json`,
      [
        tombstone.accountId,
        tombstone.requestId,
        tombstone.erasedAt,
        tombstone.consentExistenceDigest,
        JSON.stringify(tombstone.completionProof),
      ],
    );
    return { ...tombstone };
  }

  async findErasureTombstone(
    accountId: string,
  ): Promise<ErasureTombstoneRecord | null> {
    const res = await this.executor.query(
      "SELECT * FROM erasure_tombstones WHERE account_id = $1 LIMIT 1",
      [accountId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      accountId: r.account_id,
      requestId: r.request_id,
      erasedAt: toIso(r.erased_at),
      consentExistenceDigest: r.consent_existence_digest,
      completionProof: r.completion_proof_json ?? {},
    };
  }

  async listErasureTombstones(): Promise<ErasureTombstoneRecord[]> {
    const res = await this.executor.query("SELECT * FROM erasure_tombstones");
    return res.rows.map((r) => ({
      accountId: r.account_id,
      requestId: r.request_id,
      erasedAt: toIso(r.erased_at),
      consentExistenceDigest: r.consent_existence_digest,
      completionProof: r.completion_proof_json ?? {},
    }));
  }

  async eraseAccountData(accountId: string): Promise<{
    purgedStorageKeys: string[];
  }> {
    const docsRes = await this.executor.query(
      "SELECT storage_key FROM vault_documents WHERE account_id = $1",
      [accountId],
    );
    const purgedStorageKeys = docsRes.rows.map((r) => String(r.storage_key));

    // Also collect rendered deliverable artifact storage keys before deleting deliverable_runs
    const runsRes = await this.executor.query(
      "SELECT id, artifacts_json FROM deliverable_runs WHERE account_id = $1",
      [accountId],
    );
    for (const row of runsRes.rows) {
      const arts = Array.isArray(row.artifacts_json) ? row.artifacts_json : [];
      for (const art of arts) {
        if (art && typeof art === "object" && typeof art.storageKey === "string") {
          purgedStorageKeys.push(art.storageKey);
        }
      }
    }

    // Archive unlinked minimal payment receipts before cascading delete
    await this.executor.query(
      `INSERT INTO payment_receipt_archive (receipt_id, purchase_id, sku, amount_vnd, paid_at, retained_until)
       SELECT 'rcpt_' || id, id, sku, amount_vnd, COALESCE(paid_at, created_at), NOW() + INTERVAL '10 years'
       FROM purchases
       WHERE account_id = $1 AND status = 'paid'
       ON CONFLICT (purchase_id) DO NOTHING`,
      [accountId],
    );

    // Belt-and-suspenders: explicitly purge dependent workflow & commerce claim rows
    // (in addition to ON DELETE CASCADE FKs in migration 006) so zero personal data survives erasure.
    await this.executor.query(
      "DELETE FROM deliverable_workflow_leases WHERE run_id IN (SELECT id FROM deliverable_runs WHERE account_id = $1)",
      [accountId],
    );
    await this.executor.query(
      "DELETE FROM deliverable_workflow_checkpoints WHERE run_id IN (SELECT id FROM deliverable_runs WHERE account_id = $1)",
      [accountId],
    );
    await this.executor.query(
      "DELETE FROM deliverable_workflow_publications WHERE run_id IN (SELECT id FROM deliverable_runs WHERE account_id = $1)",
      [accountId],
    );
    await this.executor.query(
      "DELETE FROM deliverable_workflow_holds WHERE run_id IN (SELECT id FROM deliverable_runs WHERE account_id = $1)",
      [accountId],
    );
    await this.executor.query(
      "DELETE FROM deliverable_external_call_intents WHERE run_id IN (SELECT id FROM deliverable_runs WHERE account_id = $1)",
      [accountId],
    );
    await this.executor.query(
      "DELETE FROM commerce_operation_claims WHERE account_id = $1",
      [accountId],
    );

    // Purge Better Auth tables (ba_session, ba_account, ba_verification, ba_user)
    // before deleting the Nobitax account row so erased users cannot log back in
    // or retain auth PII.
    const accRes = await this.executor.query(
      "SELECT auth_user_id, email FROM accounts WHERE id = $1",
      [accountId],
    );
    const authUserId: string | null = accRes.rows[0]?.auth_user_id ?? null;
    const accountEmail: string | null = accRes.rows[0]?.email ?? null;

    if (authUserId) {
      await this.executor.query("DELETE FROM ba_session WHERE user_id = $1", [
        authUserId,
      ]);
      await this.executor.query("DELETE FROM ba_account WHERE user_id = $1", [
        authUserId,
      ]);
      await this.executor.query(
        "DELETE FROM ba_verification WHERE value = $1",
        [authUserId],
      );
      await this.executor.query("DELETE FROM ba_user WHERE id = $1", [
        authUserId,
      ]);
    }
    if (accountEmail) {
      await this.executor.query(
        "DELETE FROM ba_verification WHERE lower(identifier) = lower($1) OR value IN (SELECT id FROM ba_user WHERE lower(email) = lower($1))",
        [accountEmail],
      );
      await this.executor.query(
        "DELETE FROM ba_session WHERE user_id IN (SELECT id FROM ba_user WHERE lower(email) = lower($1))",
        [accountEmail],
      );
      await this.executor.query(
        "DELETE FROM ba_account WHERE user_id IN (SELECT id FROM ba_user WHERE lower(email) = lower($1))",
        [accountEmail],
      );
      await this.executor.query(
        "DELETE FROM ba_user WHERE lower(email) = lower($1)",
        [accountEmail],
      );
    }

    await this.executor.query("DELETE FROM accounts WHERE id = $1", [accountId]);
    return { purgedStorageKeys };
  }

  async replayErasureTombstones(): Promise<{ replayedAccountIds: string[] }> {
    const res = await this.executor.query(
      `SELECT t.account_id FROM erasure_tombstones t
       INNER JOIN accounts a ON a.id = t.account_id`,
    );
    const replayedAccountIds: string[] = [];
    for (const row of res.rows) {
      await this.eraseAccountData(row.account_id);
      replayedAccountIds.push(row.account_id);
    }
    return { replayedAccountIds };
  }

  async appendAuditLog(
    entry: Omit<AuditLogRecord, "id" | "createdAt">,
  ): Promise<AuditLogRecord> {
    return {
      id: `aud_${randomUUID()}`,
      accountId: entry.accountId,
      eventType: entry.eventType,
      detail: { ...entry.detail },
      createdAt: new Date().toISOString(),
    };
  }

  async listAuditLogs(): Promise<AuditLogRecord[]> {
    return [];
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapAtumLink(r: any): AtumAccountLinkRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    atumMemberId: r.atum_member_id,
    status: r.status,
    linkEpoch: Number(r.link_epoch),
    bindingRevision: Number(r.binding_revision),
    acknowledgedAt: toNullableIso(r.acknowledged_at),
    withdrawnAt: toNullableIso(r.withdrawn_at),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapAtumClaim(r: any): AtumLinkClaimRecord {
  return {
    id: r.id,
    claimToken: r.claim_token,
    atumMemberId: r.atum_member_id,
    accountId: r.account_id,
    localAccountConfirmed: Boolean(r.local_account_confirmed),
    lifecycleAcknowledged: Boolean(r.lifecycle_acknowledged),
    status: r.status,
    expiresAt: toIso(r.expires_at),
    redeemedAt: toNullableIso(r.redeemed_at),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapConsentReceipt(r: any): StoredConsentReceipt {
  return {
    ledgerSeq: Number(r.ledger_seq),
    id: r.id,
    registryKind: r.registry_kind,
    locale: r.locale,
    purpose: r.purpose,
    action: r.action,
    surface: r.surface,
    scope: { appId: r.app_id, accountId: r.account_id },
    evidence: {
      kind: "explicit_action",
      reference: r.evidence_reference,
    },
    notice: {
      version: r.notice_version,
      digest: r.notice_digest,
    },
    recordedAt: toIso(r.recorded_at),
  };
}

function mapTaxEntity(r: any): TaxEntityRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    taxpayerKey: r.taxpayer_key,
    entityType: r.entity_type,
    customName: r.custom_name,
    softwareStack: Array.isArray(r.software_stack) ? r.software_stack : [],
    urgentGoal: r.urgent_goal,
    taxYear: Number(r.tax_year),
    entityRevision: Number(r.entity_revision),
    evidenceRevision: Number(r.evidence_revision),
    isActive: Boolean(r.is_active),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapVaultDocument(r: any): VaultDocumentRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    taxpayerKey: r.taxpayer_key,
    entityId: r.entity_id,
    taxPeriod: r.tax_period,
    evidenceRevision: Number(r.evidence_revision),
    storageKey: r.storage_key,
    originalFilename: r.original_filename,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    sha256: r.sha256,
    status: r.status,
    consentReceiptId: r.consent_receipt_id,
    extractedTextPresent: Boolean(r.extracted_text_present),
    frozenInReport: Boolean(r.frozen_in_report),
    purgeAfter: toNullableIso(r.purge_after),
    purgedAt: toNullableIso(r.purged_at),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapChecklistItem(r: any): ChecklistItemRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    taxpayerKey: r.taxpayer_key,
    entityId: r.entity_id,
    taxPeriod: r.tax_period,
    sku: r.sku,
    obligation: r.obligation,
    sourceKey: r.source_key,
    periodKey: r.period_key,
    state: r.state,
    zeroEligible: Boolean(r.zero_eligible),
    detail: r.detail,
    guideId: r.guide_id,
    evidenceRevision: Number(r.evidence_revision),
    confirmedValue: r.confirmed_value_json ?? null,
    updatedAt: toIso(r.updated_at),
  };
}

function mapTurn(r: any): TurnRecord {
  return {
    id: r.id,
    requestKey: r.request_key,
    accountId: r.account_id,
    surface: r.surface,
    scopeKey: r.scope_key,
    taxpayerKey: r.taxpayer_key,
    entityId: r.entity_id,
    taxPeriod: r.tax_period,
    entityRevision: Number(r.entity_revision),
    inputFingerprint: r.input_fingerprint,
    status: r.status,
    outcome: r.outcome,
    canonicalMessageId: r.canonical_message_id,
    canonicalReplyText: r.canonical_reply_text,
    canonicalCards: Array.isArray(r.canonical_cards_json)
      ? r.canonical_cards_json
      : [],
    versionSetId: r.version_set_id,
    linkEpoch: Number(r.link_epoch),
    bindingRevision: Number(r.binding_revision),
    consentEpoch: Number(r.consent_epoch),
    adultConsentEpoch:
      r.adult_consent_epoch !== undefined
        ? Number(r.adult_consent_epoch)
        : 0,
    debitId: r.debit_id,
    receiptCompleted: Boolean(r.receipt_completed),
    createdAt: toIso(r.created_at),
    completedAt: toNullableIso(r.completed_at),
  };
}

function mapTurnMessage(r: any): TurnMessageRecord {
  return {
    id: r.id,
    turnId: r.turn_id,
    scopeKey: r.scope_key,
    accountId: r.account_id,
    entityId: r.entity_id,
    role: r.role,
    content: r.content,
    locale: r.locale,
    createdAt: toIso(r.created_at),
  };
}

function mapStarterReservation(r: any): StarterReservationRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    surface: (r.surface as TurnSurface) ?? "web",
    turnId: r.turn_id,
    requestKey: r.request_key,
    status: r.status,
    createdAt: toIso(r.created_at),
    settledAt: toNullableIso(r.settled_at),
  };
}

function mapPrivacyRequest(r: any): PrivacyRequestRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    requestType: r.request_type,
    status: r.status,
    surface: r.surface,
    verifiedSessionRef: r.verified_session_ref,
    receivedAt: toIso(r.received_at),
    respondDueAt: toIso(r.respond_due_at),
    completeDueAt: toIso(r.complete_due_at),
    requiresThirdPartySweep: Boolean(r.requires_third_party_sweep),
    extensionReason: r.extension_reason,
    exceptionReason: r.exception_reason,
    completionProof: r.completion_proof_json ?? null,
    storageSweepRemaining: Number(r.storage_sweep_remaining ?? 0),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
