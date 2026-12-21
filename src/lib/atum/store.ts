import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  getRepository,
  resolvePgExecutor,
  type NobitaxRepository,
} from "@/lib/db";

export type AtumClaimRequestStatus =
  | "pending"
  | "issued"
  | "redeemed"
  | "failed"
  | "expired";

export type AtumIdentityLinkStatus = "active" | "unlinked";
export type AtumLifecycleOutcome = "applied" | "replayed" | "conflict";

export interface AtumClaimRequestRecord {
  id: string;
  accountId: string;
  idempotencyKey: string;
  attempt: string | null;
  claimProfile: string;
  externalAccountRefHash: string;
  platformClaimId: string | null;
  status: AtumClaimRequestStatus;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface AtumIdentityLinkRecord {
  id: string;
  accountId: string;
  subjectId: string;
  installationId: string;
  externalAccountRefHash: string;
  status: AtumIdentityLinkStatus;
  linkEpoch: number;
  platformClaimId: string | null;
  createdAt: string;
  updatedAt: string;
  unlinkedAt: string | null;
}

export interface AtumLifecycleEventRecord {
  eventId: string;
  eventType: string;
  payloadSha256: string;
  subjectId: string;
  installationId: string;
  externalAccountRefHash: string | null;
  linkEpoch: number;
  platformClaimId: string | null;
  accountId: string | null;
  outcome: AtumLifecycleOutcome;
  createdAt: string;
}

export interface AtumLaunchRedemptionRecord {
  launchId: string;
  launchMode: "app" | "panel";
  accountId: string;
  subjectId: string;
  installationId: string | null;
  botRegistrationId: string | null;
  routeId: string;
  linkEpoch: number;
  status: "reserved" | "active" | "failed" | "revoked";
  failureClass: string | null;
  sessionId: string | null;
  /** Memory-mode session lookup handle so launch sessions can be revoked without touching standalone sessions. */
  sessionTokenHash?: string | null;
  reservedAt: string;
  activatedAt: string | null;
  revokedAt: string | null;
  expiresAt: string;
}

export type BeginClaimRequestResult =
  | {
      state: "pending";
      request: AtumClaimRequestRecord;
      externalAccountRefHash: string;
    }
  | { state: "already_linked" }
  | { state: "restart_required"; request: AtumClaimRequestRecord }
  | { state: "conflict"; reason: string };

export type ApplyLifecycleEventInput = {
  eventId: string;
  eventType: "claim.redeemed" | "link.unlinked";
  payloadSha256: string;
  subjectId: string;
  installationId: string;
  externalAccountRefHash: string;
  linkEpoch: number;
  platformClaimId: string | null;
};

export type ApplyLifecycleEventResult =
  | { outcome: "applied" | "replayed"; accountId: string | null }
  | { outcome: "conflict"; error: string };

interface AtumMemoryStore {
  groupReplyCache: Map<string, import("./session-mint").AtumGroupReplyCacheRow>;
  sessionTokenHashes: Map<string, string>;
  externalRefByAccount: Map<string, string>;
  accountByExternalRef: Map<string, string>;
  claimRequestsById: Map<string, AtumClaimRequestRecord>;
  claimRequestIdByAccountIdem: Map<string, string>;
  identityLinksByPair: Map<string, AtumIdentityLinkRecord>;
  lifecycleEventsById: Map<string, AtumLifecycleEventRecord>;
  launchRedemptionsById: Map<string, AtumLaunchRedemptionRecord>;
}

// Next may bundle route handlers separately. Share the same state per repository.
declare global {
  var __nobitaxAtumStores: WeakMap<NobitaxRepository, AtumMemoryStore> | undefined;
}
const memoryStores = globalThis.__nobitaxAtumStores ??= new WeakMap<NobitaxRepository, AtumMemoryStore>();

export function getMemoryStore(repo: NobitaxRepository): AtumMemoryStore {
  let store = memoryStores.get(repo);
  if (!store) {
    store = {
      groupReplyCache: new Map(),
      sessionTokenHashes: new Map(),
      externalRefByAccount: new Map(),
      accountByExternalRef: new Map(),
      claimRequestsById: new Map(),
      claimRequestIdByAccountIdem: new Map(),
      identityLinksByPair: new Map(),
      lifecycleEventsById: new Map(),
      launchRedemptionsById: new Map(),
    };
    memoryStores.set(repo, store);
  }
  return store;
}

export function resetAtumStoreForTest(
  repo: NobitaxRepository = getRepository(),
): void {
  memoryStores.delete(repo);
}

export function pairKey(subjectId: string, installationId: string): string {
  return `${subjectId}\0${installationId}`;
}

function accountIdemKey(accountId: string, idempotencyKey: string): string {
  return `${accountId}\0${idempotencyKey}`;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return new Date().toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function advisoryLockKey(label: string): string {
  return createHash("sha256").update(label, "utf8").digest().readBigInt64BE(0).toString();
}

function mapClaimRequestRow(r: Record<string, unknown>): AtumClaimRequestRecord {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    idempotencyKey: String(r.idempotency_key),
    attempt: r.attempt ? String(r.attempt) : null,
    claimProfile: String(r.claim_profile),
    externalAccountRefHash: String(r.external_account_ref_hash),
    platformClaimId: r.platform_claim_id ? String(r.platform_claim_id) : null,
    status: String(r.status) as AtumClaimRequestStatus,
    expiresAt: toIso(r.expires_at),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapIdentityLinkRow(r: Record<string, unknown>): AtumIdentityLinkRecord {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    subjectId: String(r.subject_id),
    installationId: String(r.installation_id),
    externalAccountRefHash: String(r.external_account_ref_hash),
    status: String(r.status) as AtumIdentityLinkStatus,
    linkEpoch: Number(r.link_epoch),
    platformClaimId: r.platform_claim_id ? String(r.platform_claim_id) : null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    unlinkedAt: toNullableIso(r.unlinked_at),
  };
}

/**
 * Generates or returns the stable random 32-byte base64url (43-char)
 * `external_account_ref_hash` for an account. NEVER derived from email or accountId.
 */
export async function ensureExternalAccountRefHash(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<string> {
  const candidate = randomBytes(32).toString("base64url");
  const pg = resolvePgExecutor(repo);
  if (pg) {
    await pg.query(
      `INSERT INTO atum_account_external_refs (account_id, external_account_ref_hash)
       VALUES ($1, $2)
       ON CONFLICT (account_id) DO NOTHING`,
      [accountId, candidate],
    );
    const res = await pg.query(
      `SELECT external_account_ref_hash FROM atum_account_external_refs WHERE account_id = $1`,
      [accountId],
    );
    const existing = res.rows[0]?.external_account_ref_hash;
    if (typeof existing !== "string" || !existing) {
      throw new Error("Failed to resolve external_account_ref_hash");
    }
    return existing;
  }

  const mem = getMemoryStore(repo);
  const existing = mem.externalRefByAccount.get(accountId);
  if (existing) return existing;
  mem.externalRefByAccount.set(accountId, candidate);
  mem.accountByExternalRef.set(candidate, accountId);
  return candidate;
}

export async function findAccountIdByExternalRefHash(
  externalAccountRefHash: string,
  repo: NobitaxRepository = getRepository(),
): Promise<string | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT account_id FROM atum_account_external_refs WHERE external_account_ref_hash = $1 LIMIT 1`,
      [externalAccountRefHash],
    );
    return res.rows[0]?.account_id ? String(res.rows[0].account_id) : null;
  }

  const mem = getMemoryStore(repo);
  return mem.accountByExternalRef.get(externalAccountRefHash) ?? null;
}

export async function findActiveIdentityLinkForAccount(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumIdentityLinkRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT * FROM atum_identity_links
       WHERE account_id = $1 AND status = 'active'
       ORDER BY updated_at DESC LIMIT 1`,
      [accountId],
    );
    return res.rows[0] ? mapIdentityLinkRow(res.rows[0]) : null;
  }

  const mem = getMemoryStore(repo);
  let latest: AtumIdentityLinkRecord | null = null;
  for (const link of mem.identityLinksByPair.values()) {
    if (link.accountId === accountId && link.status === "active") {
      if (!latest || link.updatedAt > latest.updatedAt) {
        latest = { ...link };
      }
    }
  }
  return latest;
}

export async function findLatestIdentityLinkForAccount(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumIdentityLinkRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT * FROM atum_identity_links
       WHERE account_id = $1
       ORDER BY link_epoch DESC, updated_at DESC LIMIT 1`,
      [accountId],
    );
    return res.rows[0] ? mapIdentityLinkRow(res.rows[0]) : null;
  }

  const mem = getMemoryStore(repo);
  let latest: AtumIdentityLinkRecord | null = null;
  for (const link of mem.identityLinksByPair.values()) {
    if (link.accountId === accountId) {
      if (
        !latest ||
        link.linkEpoch > latest.linkEpoch ||
        (link.linkEpoch === latest.linkEpoch && link.updatedAt > latest.updatedAt)
      ) {
        latest = { ...link };
      }
    }
  }
  return latest;
}

export async function findLatestClaimRequestForAccount(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumClaimRequestRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT * FROM atum_claim_requests
       WHERE account_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [accountId],
    );
    return res.rows[0] ? mapClaimRequestRow(res.rows[0]) : null;
  }

  const mem = getMemoryStore(repo);
  let latest: AtumClaimRequestRecord | null = null;
  for (const req of mem.claimRequestsById.values()) {
    if (req.accountId === accountId) {
      if (!latest || req.createdAt >= latest.createdAt) {
        latest = { ...req };
      }
    }
  }
  return latest;
}

export async function beginAtumClaimRequest(
  input: {
    accountId: string;
    idempotencyKey: string;
    attempt: string | null;
    claimProfile: string;
    ttlSeconds: number;
    now?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<BeginClaimRequestResult> {
  const nowMs = input.now ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + input.ttlSeconds * 1_000).toISOString();

  return repo.withAccountLock(input.accountId, async () => {
    const externalAccountRefHash = await ensureExternalAccountRefHash(
      input.accountId,
      repo,
    );

    const activeLink = await findActiveIdentityLinkForAccount(
      input.accountId,
      repo,
    );
    if (activeLink) {
      return { state: "already_linked" };
    }

    const pg = resolvePgExecutor(repo);
    if (pg) {
      await pg.query(
        `UPDATE atum_claim_requests
         SET status = 'expired', updated_at = $2
         WHERE account_id = $1
           AND status IN ('pending', 'issued')
           AND expires_at <= $2`,
        [input.accountId, nowIso],
      );

      const existingRes = await pg.query(
        `SELECT * FROM atum_claim_requests
         WHERE account_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [input.accountId, input.idempotencyKey],
      );
      if (existingRes.rows[0]) {
        const existing = mapClaimRequestRow(existingRes.rows[0]);
        if (
          existing.claimProfile !== input.claimProfile ||
          existing.attempt !== input.attempt
        ) {
          return { state: "conflict", reason: "idempotency_mismatch" };
        }
        if (existing.status === "pending") {
          return {
            state: "pending",
            request: existing,
            externalAccountRefHash: existing.externalAccountRefHash,
          };
        }
        if (existing.status === "issued" || existing.status === "redeemed") {
          return { state: "restart_required", request: existing };
        }
        return { state: "conflict", reason: "claim_terminal" };
      }

      const liveRes = await pg.query(
        `SELECT id FROM atum_claim_requests
         WHERE account_id = $1
           AND status IN ('pending', 'issued')
           AND expires_at > $2
         LIMIT 1`,
        [input.accountId, nowIso],
      );
      if (liveRes.rows[0]) {
        return { state: "conflict", reason: "live_claim_exists" };
      }

      const id = `acr_${randomUUID()}`;
      const inserted = await pg.query(
        `INSERT INTO atum_claim_requests
          (id, account_id, idempotency_key, attempt, claim_profile, external_account_ref_hash, status, expires_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $8)
         RETURNING *`,
        [
          id,
          input.accountId,
          input.idempotencyKey,
          input.attempt,
          input.claimProfile,
          externalAccountRefHash,
          expiresIso,
          nowIso,
        ],
      );
      return {
        state: "pending",
        request: mapClaimRequestRow(inserted.rows[0]),
        externalAccountRefHash,
      };
    }

    const mem = getMemoryStore(repo);
    for (const req of mem.claimRequestsById.values()) {
      if (
        req.accountId === input.accountId &&
        (req.status === "pending" || req.status === "issued") &&
        Date.parse(req.expiresAt) <= nowMs
      ) {
        req.status = "expired";
        req.updatedAt = nowIso;
      }
    }

    const existingId = mem.claimRequestIdByAccountIdem.get(
      accountIdemKey(input.accountId, input.idempotencyKey),
    );
    if (existingId) {
      const existing = mem.claimRequestsById.get(existingId);
      if (existing) {
        if (
          existing.claimProfile !== input.claimProfile ||
          existing.attempt !== input.attempt
        ) {
          return { state: "conflict", reason: "idempotency_mismatch" };
        }
        if (existing.status === "pending") {
          return {
            state: "pending",
            request: { ...existing },
            externalAccountRefHash: existing.externalAccountRefHash,
          };
        }
        if (existing.status === "issued" || existing.status === "redeemed") {
          return { state: "restart_required", request: { ...existing } };
        }
        return { state: "conflict", reason: "claim_terminal" };
      }
    }

    for (const req of mem.claimRequestsById.values()) {
      if (
        req.accountId === input.accountId &&
        (req.status === "pending" || req.status === "issued") &&
        Date.parse(req.expiresAt) > nowMs
      ) {
        return { state: "conflict", reason: "live_claim_exists" };
      }
    }

    const created: AtumClaimRequestRecord = {
      id: `acr_${randomUUID()}`,
      accountId: input.accountId,
      idempotencyKey: input.idempotencyKey,
      attempt: input.attempt,
      claimProfile: input.claimProfile,
      externalAccountRefHash,
      platformClaimId: null,
      status: "pending",
      expiresAt: expiresIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    mem.claimRequestsById.set(created.id, created);
    mem.claimRequestIdByAccountIdem.set(
      accountIdemKey(input.accountId, input.idempotencyKey),
      created.id,
    );
    return {
      state: "pending",
      request: { ...created },
      externalAccountRefHash,
    };
  });
}

export async function markAtumClaimRequestIssued(
  input: {
    accountId: string;
    requestId: string;
    platformClaimId: string;
    expiresAt: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(input.accountId, async () => {
    const nowIso = new Date().toISOString();
    const pg = resolvePgExecutor(repo);
    if (pg) {
      const res = await pg.query(
        `UPDATE atum_claim_requests
         SET status = 'issued',
             platform_claim_id = $2,
             expires_at = $3,
             updated_at = $4
         WHERE id = $1 AND account_id = $5 AND status = 'pending'
         RETURNING id`,
        [
          input.requestId,
          input.platformClaimId,
          input.expiresAt,
          nowIso,
          input.accountId,
        ],
      );
      return Boolean(res.rows[0]);
    }

    const mem = getMemoryStore(repo);
    const existing = mem.claimRequestsById.get(input.requestId);
    if (
      !existing ||
      existing.accountId !== input.accountId ||
      existing.status !== "pending"
    ) {
      return false;
    }
    existing.status = "issued";
    existing.platformClaimId = input.platformClaimId;
    existing.expiresAt = input.expiresAt;
    existing.updatedAt = nowIso;
    return true;
  });
}

export async function markAtumClaimRequestFailed(
  input: {
    accountId: string;
    requestId: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(input.accountId, async () => {
    const nowIso = new Date().toISOString();
    const pg = resolvePgExecutor(repo);
    if (pg) {
      const res = await pg.query(
        `UPDATE atum_claim_requests
         SET status = 'failed', updated_at = $2
         WHERE id = $1 AND account_id = $3 AND status = 'pending'
         RETURNING id`,
        [input.requestId, nowIso, input.accountId],
      );
      return Boolean(res.rows[0]);
    }

    const mem = getMemoryStore(repo);
    const existing = mem.claimRequestsById.get(input.requestId);
    if (
      !existing ||
      existing.accountId !== input.accountId ||
      existing.status !== "pending"
    ) {
      return false;
    }
    existing.status = "failed";
    existing.updatedAt = nowIso;
    return true;
  });
}

/**
 * Records a launch redemption row (used by launch flows and tests) so
 * `revokeLaunchSessionsForAccount` can revoke launch-minted sessions cleanly
 * without affecting standalone web/Better Auth sessions.
 */
export async function recordAtumLaunchRedemption(
  record: AtumLaunchRedemptionRecord,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumLaunchRedemptionRecord> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    await pg.query(
      `INSERT INTO atum_launch_redemptions
        (launch_id, launch_mode, account_id, subject_id, installation_id, bot_registration_id, route_id, link_epoch, status, failure_class, session_id, reserved_at, activated_at, revoked_at, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (launch_id) DO UPDATE SET
         status = EXCLUDED.status,
         failure_class = EXCLUDED.failure_class,
         session_id = EXCLUDED.session_id,
         activated_at = EXCLUDED.activated_at,
         revoked_at = EXCLUDED.revoked_at`,
      [
        record.launchId,
        record.launchMode,
        record.accountId,
        record.subjectId,
        record.installationId,
        record.botRegistrationId,
        record.routeId,
        record.linkEpoch,
        record.status,
        record.failureClass,
        record.sessionId,
        record.reservedAt,
        record.activatedAt,
        record.revokedAt,
        record.expiresAt,
      ],
    );
    return { ...record };
  }

  const mem = getMemoryStore(repo);
  mem.launchRedemptionsById.set(record.launchId, { ...record });
  return { ...record };
}

export async function listAtumLaunchRedemptionsForAccount(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumLaunchRedemptionRecord[]> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT * FROM atum_launch_redemptions WHERE account_id = $1 ORDER BY reserved_at DESC`,
      [accountId],
    );
    return res.rows.map((r) => ({
      launchId: String(r.launch_id),
      launchMode: String(r.launch_mode) as "app" | "panel",
      accountId: String(r.account_id),
      subjectId: String(r.subject_id),
      installationId: r.installation_id ? String(r.installation_id) : null,
      botRegistrationId: r.bot_registration_id
        ? String(r.bot_registration_id)
        : null,
      routeId: String(r.route_id),
      linkEpoch: Number(r.link_epoch),
      status: String(r.status) as AtumLaunchRedemptionRecord["status"],
      failureClass: r.failure_class ? String(r.failure_class) : null,
      sessionId: r.session_id ? String(r.session_id) : null,
      reservedAt: toIso(r.reserved_at),
      activatedAt: toNullableIso(r.activated_at),
      revokedAt: toNullableIso(r.revoked_at),
      expiresAt: toIso(r.expires_at),
    }));
  }

  const mem = getMemoryStore(repo);
  const out: AtumLaunchRedemptionRecord[] = [];
  for (const r of mem.launchRedemptionsById.values()) {
    if (r.accountId === accountId) {
      out.push({ ...r });
    }
  }
  return out;
}

/**
 * Revokes ONLY sessions minted via `atum_launch_redemptions` for the given account
 * (and optional installation) and marks those redemptions `revoked`.
 * Leaves standalone web/Better Auth sessions untouched!
 */
export async function revokeLaunchSessionsForAccount(
  input: { accountId: string; installationId?: string | null },
  repo: NobitaxRepository = getRepository(),
): Promise<number> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    // Lock the ledger first. A concurrent activation either loses its reservation
    // or supplies the session id to RETURNING, even if it committed mid-update.
    const updated = await pg.query(
      `UPDATE atum_launch_redemptions
       SET status = 'revoked', revoked_at = NOW()
       WHERE account_id = $1
         AND ($2::text IS NULL OR installation_id = $2 OR installation_id IS NULL)
         AND status IN ('reserved', 'active')
       RETURNING session_id`,
      [input.accountId, input.installationId ?? null],
    );
    const ids = updated.rows.map((r) => r.session_id).filter(Boolean);
    if (ids.length) {
      await pg.query(
        `UPDATE sessions SET revoked_at = NOW()
         WHERE account_id = $1 AND id = ANY($2::text[])
           AND surface IN ('atum_panel', 'atum_reader') AND revoked_at IS NULL`,
        [input.accountId, ids],
      );
    }
    return updated.rowCount ?? updated.rows.length;
  }

  const mem = getMemoryStore(repo);
  const nowIso = new Date().toISOString();
  let revokedCount = 0;
  for (const rec of mem.launchRedemptionsById.values()) {
    const matchesInstall =
      !input.installationId ||
      rec.installationId === input.installationId ||
      rec.installationId === null;
    if (
      rec.accountId === input.accountId &&
      matchesInstall &&
      (rec.status === "reserved" || rec.status === "active")
    ) {
      rec.status = "revoked";
      rec.revokedAt = nowIso;
      const hash = rec.sessionTokenHash ?? (rec.sessionId && mem.sessionTokenHashes.get(rec.sessionId));
      if (hash) {
        const session = await repo.findSessionByTokenHash(hash);
        if (session && session.id === rec.sessionId && session.accountId === rec.accountId &&
            (session.surface === "atum_panel" || session.surface === "atum_reader")) {
          await repo.revokeSession(hash);
          mem.sessionTokenHashes.delete(session.id);
        }
      }
      revokedCount += 1;
    }
  }
  return revokedCount;
}

async function syncLegacyLinkActive(
  input: {
    linkId: string;
    accountId: string;
    subjectId: string;
    linkEpoch: number;
    nowIso: string;
  },
  repo: NobitaxRepository,
): Promise<void> {
  const prev = await repo.getLatestAtumLinkEpoch(input.accountId);
  const nextBindingRevision = Math.max(prev.bindingRevision + 1, input.linkEpoch);
  await repo.upsertAtumLink({
    id: `lnk_v2_${input.linkId}_${input.accountId}`,
    accountId: input.accountId,
    atumMemberId: input.subjectId,
    status: "active",
    linkEpoch: input.linkEpoch,
    bindingRevision: nextBindingRevision,
    acknowledgedAt: input.nowIso,
    withdrawnAt: null,
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  });
  await repo.upsertSpecialistSubject({
    specialistSubject: input.subjectId,
    accountId: input.accountId,
    linkEpoch: input.linkEpoch,
    status: "active",
    updatedAt: input.nowIso,
  });
}

function isStaleLifecycleEvent(input: ApplyLifecycleEventInput, link: AtumIdentityLinkRecord) {
  // An unlink for the current epoch wins. A duplicate claim cannot reopen it.
  if (input.linkEpoch !== link.linkEpoch) return input.linkEpoch < link.linkEpoch;
  return input.eventType !== "link.unlinked" || link.status === "unlinked";
}

/**
 * Atomically applies a verified `atum.app-lifecycle/2` event (`claim.redeemed`
 * or `link.unlinked`) with:
 *   - `event_id` + `payload_sha256` deduplication & collision detection
 *   - monotonic `link_epoch` enforcement (stale epochs safely replay without mutation)
 *   - legacy `atum_account_links` + `atum_specialist_subjects` synchronization
 *   - launch-session-only revocation on `link.unlinked` (standalone sessions & user data retained)
 */
export async function applyAtumLifecycleEvent(
  input: ApplyLifecycleEventInput,
  repo: NobitaxRepository = getRepository(),
): Promise<ApplyLifecycleEventResult> {
  // Serialize claim, launch revocation and local disconnect on the same account.
  const lockScope = await findAccountIdByExternalRefHash(input.externalAccountRefHash, repo)
    ?? `atum:lifecycle:${input.subjectId}`;

  return repo.withAccountLock(lockScope, async () => {
    const nowIso = new Date().toISOString();
    const pg = resolvePgExecutor(repo);

    if (pg) {
      await pg.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        advisoryLockKey(`atum:event:${input.eventId}`),
      ]);

      const existingEventRes = await pg.query(
        `SELECT event_id, payload_sha256, account_id FROM atum_lifecycle_events WHERE event_id = $1 FOR UPDATE`,
        [input.eventId],
      );
      if (existingEventRes.rows[0]) {
        const existingSha = String(existingEventRes.rows[0].payload_sha256);
        if (existingSha !== input.payloadSha256) {
          return { outcome: "conflict", error: "event_id_collision" };
        }
        return {
          outcome: "replayed",
          accountId: existingEventRes.rows[0].account_id
            ? String(existingEventRes.rows[0].account_id)
            : null,
        };
      }

      // Also serialize first-time inserts for a pair claimed by different accounts.
      await pg.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        advisoryLockKey(`atum:subject:${input.subjectId}`),
      ]);
      const existingLinkRes = await pg.query(
        `SELECT * FROM atum_identity_links
         WHERE subject_id = $1 AND installation_id = $2 FOR UPDATE`,
        [input.subjectId, input.installationId],
      );
      const existingLink = existingLinkRes.rows[0]
        ? mapIdentityLinkRow(existingLinkRes.rows[0])
        : null;

      if (existingLink && isStaleLifecycleEvent(input, existingLink)) {
        await pg.query(
          `INSERT INTO atum_lifecycle_events
            (event_id, event_type, payload_sha256, subject_id, installation_id, external_account_ref_hash, link_epoch, platform_claim_id, account_id, outcome, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'replayed',$10)`,
          [
            input.eventId,
            input.eventType,
            input.payloadSha256,
            input.subjectId,
            input.installationId,
            input.externalAccountRefHash,
            input.linkEpoch,
            input.platformClaimId,
            existingLink.accountId,
            nowIso,
          ],
        );
        return { outcome: "replayed", accountId: existingLink.accountId };
      }

      if (input.eventType === "claim.redeemed") {
        let claimRow: AtumClaimRequestRecord | null = null;
        if (input.platformClaimId) {
          const claimRes = await pg.query(
            `SELECT * FROM atum_claim_requests
             WHERE platform_claim_id = $1 LIMIT 1 FOR UPDATE`,
            [input.platformClaimId],
          );
          if (claimRes.rows[0]) {
            claimRow = mapClaimRequestRow(claimRes.rows[0]);
            if (
              claimRow.externalAccountRefHash !== input.externalAccountRefHash
            ) {
              return { outcome: "conflict", error: "claim_ref_mismatch" };
            }
            if (
              claimRow.status === "failed" ||
              claimRow.status === "expired" ||
              (claimRow.status !== "redeemed" &&
                Date.parse(claimRow.expiresAt) <= Date.now())
            ) {
              return { outcome: "conflict", error: "claim_expired" };
            }
          }
        }

        const accountId =
          claimRow?.accountId ??
          (await findAccountIdByExternalRefHash(
            input.externalAccountRefHash,
            repo,
          ));
        if (!accountId) {
          return { outcome: "conflict", error: "claim_unknown" };
        }

        if (
          existingLink &&
          existingLink.accountId !== accountId &&
          existingLink.status === "active"
        ) {
          return { outcome: "conflict", error: "link_conflict" };
        }

        const otherActiveRes = await pg.query(
          `SELECT id FROM atum_identity_links
           WHERE account_id = $1
             AND status = 'active'
             AND NOT (subject_id = $2 AND installation_id = $3)
           LIMIT 1`,
          [accountId, input.subjectId, input.installationId],
        );
        if (otherActiveRes.rows[0]) {
          return { outcome: "conflict", error: "account_already_linked" };
        }

        const linkId = existingLink?.id ?? `ail_${randomUUID()}`;
        await pg.query(
          `INSERT INTO atum_identity_links
            (id, account_id, subject_id, installation_id, external_account_ref_hash, status, link_epoch, platform_claim_id, created_at, updated_at, unlinked_at)
           VALUES ($1,$2,$3,$4,$5,'active',$6,$7,$8,$8,NULL)
           ON CONFLICT (subject_id, installation_id) DO UPDATE SET
             account_id = EXCLUDED.account_id,
             external_account_ref_hash = EXCLUDED.external_account_ref_hash,
             status = 'active',
             link_epoch = EXCLUDED.link_epoch,
             platform_claim_id = EXCLUDED.platform_claim_id,
             unlinked_at = NULL,
             updated_at = EXCLUDED.updated_at`,
          [
            linkId,
            accountId,
            input.subjectId,
            input.installationId,
            input.externalAccountRefHash,
            input.linkEpoch,
            input.platformClaimId,
            nowIso,
          ],
        );

        if (claimRow) {
          await pg.query(
            `UPDATE atum_claim_requests
             SET status = 'redeemed', updated_at = $2
             WHERE id = $1`,
            [claimRow.id, nowIso],
          );
        }

        await syncLegacyLinkActive(
          {
            linkId,
            accountId,
            subjectId: input.subjectId,
            linkEpoch: input.linkEpoch,
            nowIso,
          },
          repo,
        );

        await pg.query(
          `INSERT INTO atum_lifecycle_events
            (event_id, event_type, payload_sha256, subject_id, installation_id, external_account_ref_hash, link_epoch, platform_claim_id, account_id, outcome, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'applied',$10)`,
          [
            input.eventId,
            input.eventType,
            input.payloadSha256,
            input.subjectId,
            input.installationId,
            input.externalAccountRefHash,
            input.linkEpoch,
            input.platformClaimId,
            accountId,
            nowIso,
          ],
        );

        return { outcome: "applied", accountId };
      }

      // link.unlinked
      if (!existingLink) {
        return { outcome: "conflict", error: "link_unknown" };
      }
      if (
        existingLink.externalAccountRefHash !== input.externalAccountRefHash
      ) {
        return { outcome: "conflict", error: "external_ref_mismatch" };
      }

      await pg.query(
        `UPDATE atum_identity_links
         SET status = 'unlinked',
             link_epoch = $3,
             unlinked_at = $4,
             updated_at = $4
         WHERE subject_id = $1 AND installation_id = $2`,
        [input.subjectId, input.installationId, input.linkEpoch, nowIso],
      );

      await revokeLaunchSessionsForAccount(
        {
          accountId: existingLink.accountId,
          installationId: input.installationId,
        },
        repo,
      );
      await repo.withdrawAtumLink(existingLink.accountId, existingLink.subjectId);

      await pg.query(
        `INSERT INTO atum_lifecycle_events
          (event_id, event_type, payload_sha256, subject_id, installation_id, external_account_ref_hash, link_epoch, platform_claim_id, account_id, outcome, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'applied',$10)`,
        [
          input.eventId,
          input.eventType,
          input.payloadSha256,
          input.subjectId,
          input.installationId,
          input.externalAccountRefHash,
          input.linkEpoch,
          null,
          existingLink.accountId,
          nowIso,
        ],
      );

      return { outcome: "applied", accountId: existingLink.accountId };
    }

    // Memory backend
    const mem = getMemoryStore(repo);
    const existingEvent = mem.lifecycleEventsById.get(input.eventId);
    if (existingEvent) {
      if (existingEvent.payloadSha256 !== input.payloadSha256) {
        return { outcome: "conflict", error: "event_id_collision" };
      }
      return { outcome: "replayed", accountId: existingEvent.accountId };
    }

    const key = pairKey(input.subjectId, input.installationId);
    const existingLink = mem.identityLinksByPair.get(key) ?? null;

    if (existingLink && isStaleLifecycleEvent(input, existingLink)) {
      mem.lifecycleEventsById.set(input.eventId, {
        eventId: input.eventId,
        eventType: input.eventType,
        payloadSha256: input.payloadSha256,
        subjectId: input.subjectId,
        installationId: input.installationId,
        externalAccountRefHash: input.externalAccountRefHash,
        linkEpoch: input.linkEpoch,
        platformClaimId: input.platformClaimId,
        accountId: existingLink.accountId,
        outcome: "replayed",
        createdAt: nowIso,
      });
      return { outcome: "replayed", accountId: existingLink.accountId };
    }

    if (input.eventType === "claim.redeemed") {
      let claimRow: AtumClaimRequestRecord | null = null;
      if (input.platformClaimId) {
        for (const req of mem.claimRequestsById.values()) {
          if (req.platformClaimId === input.platformClaimId) {
            claimRow = req;
            break;
          }
        }
        if (claimRow) {
          if (claimRow.externalAccountRefHash !== input.externalAccountRefHash) {
            return { outcome: "conflict", error: "claim_ref_mismatch" };
          }
          if (
            claimRow.status === "failed" ||
            claimRow.status === "expired" ||
            (claimRow.status !== "redeemed" &&
              Date.parse(claimRow.expiresAt) <= Date.now())
          ) {
            return { outcome: "conflict", error: "claim_expired" };
          }
        }
      }

      const accountId =
        claimRow?.accountId ??
        mem.accountByExternalRef.get(input.externalAccountRefHash) ??
        null;
      if (!accountId) {
        return { outcome: "conflict", error: "claim_unknown" };
      }

      if (
        existingLink &&
        existingLink.accountId !== accountId &&
        existingLink.status === "active"
      ) {
        return { outcome: "conflict", error: "link_conflict" };
      }

      for (const other of mem.identityLinksByPair.values()) {
        if (
          other.accountId === accountId &&
          other.status === "active" &&
          !(
            other.subjectId === input.subjectId &&
            other.installationId === input.installationId
          )
        ) {
          return { outcome: "conflict", error: "account_already_linked" };
        }
      }

      const linkId = existingLink?.id ?? `ail_${randomUUID()}`;
      const updatedLink: AtumIdentityLinkRecord = {
        id: linkId,
        accountId,
        subjectId: input.subjectId,
        installationId: input.installationId,
        externalAccountRefHash: input.externalAccountRefHash,
        status: "active",
        linkEpoch: input.linkEpoch,
        platformClaimId: input.platformClaimId,
        createdAt: existingLink?.createdAt ?? nowIso,
        updatedAt: nowIso,
        unlinkedAt: null,
      };
      mem.identityLinksByPair.set(key, updatedLink);

      if (claimRow) {
        claimRow.status = "redeemed";
        claimRow.updatedAt = nowIso;
      }

      await syncLegacyLinkActive(
        {
          linkId,
          accountId,
          subjectId: input.subjectId,
          linkEpoch: input.linkEpoch,
          nowIso,
        },
        repo,
      );

      mem.lifecycleEventsById.set(input.eventId, {
        eventId: input.eventId,
        eventType: input.eventType,
        payloadSha256: input.payloadSha256,
        subjectId: input.subjectId,
        installationId: input.installationId,
        externalAccountRefHash: input.externalAccountRefHash,
        linkEpoch: input.linkEpoch,
        platformClaimId: input.platformClaimId,
        accountId,
        outcome: "applied",
        createdAt: nowIso,
      });

      return { outcome: "applied", accountId };
    }

    // link.unlinked (memory)
    if (!existingLink) {
      return { outcome: "conflict", error: "link_unknown" };
    }
    if (existingLink.externalAccountRefHash !== input.externalAccountRefHash) {
      return { outcome: "conflict", error: "external_ref_mismatch" };
    }

    existingLink.status = "unlinked";
    existingLink.linkEpoch = input.linkEpoch;
    existingLink.unlinkedAt = nowIso;
    existingLink.updatedAt = nowIso;

    await revokeLaunchSessionsForAccount(
      {
        accountId: existingLink.accountId,
        installationId: input.installationId,
      },
      repo,
    );
    await repo.withdrawAtumLink(existingLink.accountId, existingLink.subjectId);

    mem.lifecycleEventsById.set(input.eventId, {
      eventId: input.eventId,
      eventType: input.eventType,
      payloadSha256: input.payloadSha256,
      subjectId: input.subjectId,
      installationId: input.installationId,
      externalAccountRefHash: input.externalAccountRefHash,
      linkEpoch: input.linkEpoch,
      platformClaimId: null,
      accountId: existingLink.accountId,
      outcome: "applied",
      createdAt: nowIso,
    });

    return { outcome: "applied", accountId: existingLink.accountId };
  });
}

/**
 * Account-initiated disconnect (`DELETE /api/account/atum/link`).
 * Marks active Atum identity link(s) unlinked, revokes launch-minted sessions
 * (leaving standalone sessions untouched), syncs legacy tables, and retains all Nobitax data.
 */
export async function disconnectAtumLinkForAccount(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<{ unlinked: boolean }> {
  return repo.withAccountLock(accountId, async () => {
    const nowIso = new Date().toISOString();
    let unlinked = false;
    const pg = resolvePgExecutor(repo);

    if (pg) {
      const updated = await pg.query(
        `UPDATE atum_identity_links
         SET status = 'unlinked',
             link_epoch = link_epoch + 1,
             unlinked_at = $2,
             updated_at = $2
         WHERE account_id = $1 AND status = 'active'
         RETURNING id`,
        [accountId, nowIso],
      );
      if ((updated.rowCount ?? updated.rows.length) > 0) {
        unlinked = true;
      }
      await pg.query(
        `UPDATE atum_claim_requests
         SET status = 'expired', updated_at = $2
         WHERE account_id = $1 AND status IN ('pending', 'issued')`,
        [accountId, nowIso],
      );
    } else {
      const mem = getMemoryStore(repo);
      for (const link of mem.identityLinksByPair.values()) {
        if (link.accountId === accountId && link.status === "active") {
          link.status = "unlinked";
          link.linkEpoch += 1;
          link.unlinkedAt = nowIso;
          link.updatedAt = nowIso;
          unlinked = true;
        }
      }
      for (const req of mem.claimRequestsById.values()) {
        if (
          req.accountId === accountId &&
          (req.status === "pending" || req.status === "issued")
        ) {
          req.status = "expired";
          req.updatedAt = nowIso;
        }
      }
    }

    await revokeLaunchSessionsForAccount({ accountId }, repo);
    const legacyWithdrawn = await repo.withdrawAtumLink(accountId);
    if (legacyWithdrawn) {
      unlinked = true;
    }

    return { unlinked };
  });
}
