import { randomBytes, randomUUID } from "node:crypto";
import { buildSessionCookieHeader as buildSdkSessionCookieHeader } from "@anka-ventures/expert-runtime/proxy";
import { getMemoryStore, pairKey } from "./store";
import { hashSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import {
  getRepository,
  resolvePgExecutor,
  type NobitaxRepository,
  type SessionRecord,
} from "@/lib/db";

export const ATUM_EMBEDDED_COOKIE_NAME = "nobitax_atum_embedded";
export const ATUM_LAUNCH_DEFAULT_TTL_SECONDS = 3_600;
export const ATUM_LAUNCH_MIN_TTL_SECONDS = 60;
export const ATUM_LAUNCH_MAX_TTL_SECONDS = 3_600;
export const ATUM_LAUNCH_STALE_RESERVED_MS = 5 * 60 * 1000;
export const ATUM_GROUP_REPLY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export type AtumLaunchMode = "app" | "panel";
export type AtumLaunchSurface = "atum_panel" | "atum_reader";
export type AtumLaunchRedemptionStatus =
  | "reserved"
  | "active"
  | "failed"
  | "revoked";

export type AtumLaunchRedemptionRecord = import("./store").AtumLaunchRedemptionRecord;
export type AtumIdentityLinkRow = import("./store").AtumIdentityLinkRecord;

export interface AtumGroupReplyCacheRow {
  turnId: string;
  installationId: string;
  roomId: string;
  replyJson: {
    messageId: string;
    text: string;
    requestSha256: string;
  };
  expiresAt: string;
  createdAt: string;
}

interface MemorySessionRepoView {
  readonly sessions?: Map<string, SessionRecord>;
}

export function resetAtumLaunchStores(repo = getRepository()): void {
  const mem = getMemoryStore(repo);
  mem.launchRedemptionsById.clear();
  mem.sessionTokenHashes.clear();
  mem.groupReplyCache.clear();
  mem.identityLinksByPair.clear();
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function mapRedemptionRow(
  r: Record<string, unknown>,
): AtumLaunchRedemptionRecord {
  return {
    launchId: String(r.launch_id),
    launchMode: String(r.launch_mode) as AtumLaunchMode,
    accountId: String(r.account_id),
    subjectId: String(r.subject_id),
    installationId:
      r.installation_id !== null && r.installation_id !== undefined
        ? String(r.installation_id)
        : null,
    botRegistrationId:
      r.bot_registration_id !== null && r.bot_registration_id !== undefined
        ? String(r.bot_registration_id)
        : null,
    routeId: String(r.route_id),
    linkEpoch: Number(r.link_epoch ?? 0),
    status: String(r.status) as AtumLaunchRedemptionStatus,
    failureClass:
      r.failure_class !== null && r.failure_class !== undefined
        ? String(r.failure_class)
        : null,
    sessionId:
      r.session_id !== null && r.session_id !== undefined
        ? String(r.session_id)
        : null,
    reservedAt: toIso(r.reserved_at),
    activatedAt: toNullableIso(r.activated_at),
    revokedAt: toNullableIso(r.revoked_at),
    expiresAt: toIso(r.expires_at),
  };
}

function mapIdentityLinkRow(r: Record<string, unknown>): AtumIdentityLinkRow {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    subjectId: String(r.subject_id),
    installationId: String(r.installation_id),
    externalAccountRefHash: String(r.external_account_ref_hash),
    status: String(r.status) as "active" | "unlinked",
    linkEpoch: Number(r.link_epoch ?? 1),
    platformClaimId:
      r.platform_claim_id !== null && r.platform_claim_id !== undefined
        ? String(r.platform_claim_id)
        : null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    unlinkedAt: toNullableIso(r.unlinked_at),
  };
}

export function resolveLaunchTtlSeconds(
  overrideSeconds?: number,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): number {
  const rawEnv = env.ATUM_LAUNCH_OTP_LIFETIME_SECONDS?.trim();
  const configured =
    overrideSeconds !== undefined
      ? overrideSeconds
      : rawEnv
        ? Number(rawEnv)
        : ATUM_LAUNCH_DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(configured) || configured < ATUM_LAUNCH_MIN_TTL_SECONDS) {
    return ATUM_LAUNCH_DEFAULT_TTL_SECONDS;
  }
  return Math.min(Math.floor(configured), ATUM_LAUNCH_MAX_TTL_SECONDS);
}

/**
 * Determines whether Atum embedded panel/reader cookies must be emitted with
 * `SameSite=None; Secure` (required for cross-site HTTPS iframe/webview embeds
 * inside Atum) or `SameSite=Lax` (for local HTTP development only).
 */
export function isEmbeddedPanelCookieHttps(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  const configuredOrigin = (
    env.NOBITAX_APP_URL ??
    env.NEXT_PUBLIC_APP_URL ??
    env.ATUM_LAUNCH_AUDIENCE ??
    ""
  )
    .trim()
    .toLowerCase();
  if (env.NOBITAX_ENV === "development" && configuredOrigin.startsWith("http://")) {
    return false;
  }
  return env.NODE_ENV === "production" || env.NOBITAX_ENV === "production" ||
    configuredOrigin.startsWith("https://");
}

export function buildAtumPanelCookieHeaders(
  rawToken: string,
  ttlSeconds: number,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): { cookieHeader: string; embeddedCookieHeader: string } {
  const https = isEmbeddedPanelCookieHttps(env);
  const sameSite = https ? "None" : "Lax";
  const cookieHeader = buildSdkSessionCookieHeader({
    name: SESSION_COOKIE_NAME,
    value: rawToken,
    path: "/",
    httpOnly: true,
    sameSite,
    secure: https,
    maxAgeSeconds: ttlSeconds,
  });
  const embeddedCookieHeader = buildSdkSessionCookieHeader({
    name: ATUM_EMBEDDED_COOKIE_NAME,
    value: "1",
    path: "/",
    httpOnly: false,
    sameSite,
    secure: https,
    maxAgeSeconds: ttlSeconds,
  });
  return { cookieHeader, embeddedCookieHeader };
}

export function buildClearAtumEmbeddedCookieHeader(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): string {
  const https = isEmbeddedPanelCookieHttps(env);
  const base = buildSdkSessionCookieHeader({
    name: ATUM_EMBEDDED_COOKIE_NAME,
    value: "",
    path: "/",
    httpOnly: false,
    sameSite: https ? "None" : "Lax",
    secure: https,
  });
  return `${base}; Max-Age=0`;
}

// ---------------------------------------------------------------------------
// Unified Pairwise Identity Link Lookup (`atum_identity_links`)
// ---------------------------------------------------------------------------

export async function findAtumIdentityLink(
  subjectId: string,
  installationId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumIdentityLinkRow | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT id, account_id, subject_id, installation_id, external_account_ref_hash,
              status, link_epoch, platform_claim_id, created_at, updated_at, unlinked_at
       FROM atum_identity_links
       WHERE subject_id = $1 AND installation_id = $2
       LIMIT 1`,
      [subjectId, installationId],
    );
    const row = res.rows[0];
    return row ? mapIdentityLinkRow(row) : null;
  }

  const found = getMemoryStore(repo).identityLinksByPair.get(
    pairKey(subjectId, installationId),
  );
  return found ? { ...found } : null;
}

export async function upsertAtumIdentityLink(
  input: {
    id?: string;
    accountId: string;
    subjectId: string;
    installationId: string;
    externalAccountRefHash: string;
    status: "active" | "unlinked";
    linkEpoch: number;
    platformClaimId?: string | null;
    unlinkedAt?: string | null;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumIdentityLinkRow> {
  const now = new Date().toISOString();
  const id = input.id ?? `ail_${randomUUID()}`;
  const unlinkedAt =
    input.status === "unlinked" ? (input.unlinkedAt ?? now) : null;

  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `INSERT INTO atum_identity_links
         (id, account_id, subject_id, installation_id, external_account_ref_hash,
          status, link_epoch, platform_claim_id, created_at, updated_at, unlinked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10)
       ON CONFLICT (subject_id, installation_id) DO UPDATE SET
         account_id = EXCLUDED.account_id,
         external_account_ref_hash = EXCLUDED.external_account_ref_hash,
         status = EXCLUDED.status,
         link_epoch = EXCLUDED.link_epoch,
         platform_claim_id = COALESCE(EXCLUDED.platform_claim_id, atum_identity_links.platform_claim_id),
         updated_at = EXCLUDED.updated_at,
         unlinked_at = EXCLUDED.unlinked_at
       RETURNING id, account_id, subject_id, installation_id, external_account_ref_hash,
                 status, link_epoch, platform_claim_id, created_at, updated_at, unlinked_at`,
      [
        id,
        input.accountId,
        input.subjectId,
        input.installationId,
        input.externalAccountRefHash,
        input.status,
        input.linkEpoch,
        input.platformClaimId ?? null,
        now,
        unlinkedAt,
      ],
    );
    return mapIdentityLinkRow(res.rows[0]);
  }

  const key = pairKey(input.subjectId, input.installationId);
  const existing = getMemoryStore(repo).identityLinksByPair.get(key);
  const row: AtumIdentityLinkRow = {
    id: existing?.id ?? id,
    accountId: input.accountId,
    subjectId: input.subjectId,
    installationId: input.installationId,
    externalAccountRefHash: input.externalAccountRefHash,
    status: input.status,
    linkEpoch: input.linkEpoch,
    platformClaimId: input.platformClaimId ?? existing?.platformClaimId ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    unlinkedAt,
  };
  getMemoryStore(repo).identityLinksByPair.set(key, row);
  return { ...row };
}

// ---------------------------------------------------------------------------
// Launch Redemption Ledger (`atum_launch_redemptions`)
// ---------------------------------------------------------------------------

export async function findLaunchRedemption(
  launchId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AtumLaunchRedemptionRecord | null> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT launch_id, launch_mode, account_id, subject_id, installation_id,
              bot_registration_id, route_id, link_epoch, status, failure_class,
              session_id, reserved_at, activated_at, revoked_at, expires_at
       FROM atum_launch_redemptions
       WHERE launch_id = $1`,
      [launchId],
    );
    const row = res.rows[0];
    return row ? mapRedemptionRow(row) : null;
  }

  const found = getMemoryStore(repo).launchRedemptionsById.get(launchId);
  return found ? { ...found } : null;
}

export async function reserveLaunchRedemption(
  input: {
    launchId: string;
    launchMode: AtumLaunchMode;
    accountId: string;
    subjectId: string;
    installationId?: string | null;
    botRegistrationId?: string | null;
    routeId: string;
    linkEpoch?: number;
    expiresAt: string;
    reservedAt?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { outcome: "reserved"; record: AtumLaunchRedemptionRecord }
  | { outcome: "replayed"; existing: AtumLaunchRedemptionRecord }
> {
  const reservedAt = input.reservedAt ?? new Date().toISOString();
  const linkEpoch = input.linkEpoch ?? 0;

  const pg = resolvePgExecutor(repo);
  if (pg) {
    const inserted = await pg.query(
      `INSERT INTO atum_launch_redemptions
         (launch_id, launch_mode, account_id, subject_id, installation_id,
          bot_registration_id, route_id, link_epoch, status, reserved_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'reserved', $9, $10)
       ON CONFLICT (launch_id) DO NOTHING
       RETURNING launch_id, launch_mode, account_id, subject_id, installation_id,
                 bot_registration_id, route_id, link_epoch, status, failure_class,
                 session_id, reserved_at, activated_at, revoked_at, expires_at`,
      [
        input.launchId,
        input.launchMode,
        input.accountId,
        input.subjectId,
        input.installationId ?? null,
        input.botRegistrationId ?? null,
        input.routeId,
        linkEpoch,
        reservedAt,
        input.expiresAt,
      ],
    );
    if (inserted.rows[0]) {
      return {
        outcome: "reserved",
        record: mapRedemptionRow(inserted.rows[0]),
      };
    }
    const existing = await findLaunchRedemption(input.launchId, repo);
    return {
      outcome: "replayed",
      existing: existing ?? {
        launchId: input.launchId,
        launchMode: input.launchMode,
        accountId: input.accountId,
        subjectId: input.subjectId,
        installationId: input.installationId ?? null,
        botRegistrationId: input.botRegistrationId ?? null,
        routeId: input.routeId,
        linkEpoch,
        status: "reserved",
        failureClass: null,
        sessionId: null,
        reservedAt,
        activatedAt: null,
        revokedAt: null,
        expiresAt: input.expiresAt,
      },
    };
  }

  const mem = getMemoryStore(repo).launchRedemptionsById;
  const existing = mem.get(input.launchId);
  if (existing) {
    return { outcome: "replayed", existing: { ...existing } };
  }

  const record: AtumLaunchRedemptionRecord = {
    launchId: input.launchId,
    launchMode: input.launchMode,
    accountId: input.accountId,
    subjectId: input.subjectId,
    installationId: input.installationId ?? null,
    botRegistrationId: input.botRegistrationId ?? null,
    routeId: input.routeId,
    linkEpoch,
    status: "reserved",
    failureClass: null,
    sessionId: null,
    reservedAt,
    activatedAt: null,
    revokedAt: null,
    expiresAt: input.expiresAt,
  };
  mem.set(input.launchId, record);
  return { outcome: "reserved", record: { ...record } };
}

export async function activateLaunchRedemption(
  input: {
    launchId: string;
    accountId: string;
    sessionId: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  const now = new Date().toISOString();
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `UPDATE atum_launch_redemptions
       SET status = 'active',
           session_id = $3,
           activated_at = $4
       WHERE launch_id = $1
         AND account_id = $2
         AND status = 'reserved' AND session_id = $3
       RETURNING launch_id`,
      [input.launchId, input.accountId, input.sessionId, now],
    );
    return (res.rowCount ?? res.rows.length) > 0;
  }

  const mem = getMemoryStore(repo).launchRedemptionsById;
  const row = mem.get(input.launchId);
  if (!row || row.accountId !== input.accountId || row.status !== "reserved" || row.sessionId !== input.sessionId) {
    return false;
  }
  row.status = "active";
  row.sessionId = input.sessionId;
  row.activatedAt = now;
  return true;
}

export async function failLaunchRedemption(
  launchId: string,
  failureClass: string,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  const sanitized = failureClass.replace(/[^a-z0-9_]/giu, "_").slice(0, 64);
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `UPDATE atum_launch_redemptions
       SET status = 'failed',
           failure_class = $2
       WHERE launch_id = $1
         AND status = 'reserved'
       RETURNING launch_id`,
      [launchId, sanitized],
    );
    return (res.rowCount ?? res.rows.length) > 0;
  }

  const mem = getMemoryStore(repo).launchRedemptionsById;
  const row = mem.get(launchId);
  if (!row || row.status !== "reserved") {
    return false;
  }
  row.status = "failed";
  row.failureClass = sanitized;
  return true;
}

// ---------------------------------------------------------------------------
// Native Session Minting & Revocation (`sessions`)
// ---------------------------------------------------------------------------

export interface MintedAtumLaunchSession {
  sessionId: string;
  rawToken: string;
  session: SessionRecord;
  cookieHeader: string;
  embeddedCookieHeader: string;
  expiresAt: string;
}

export async function mintAtumLaunchSession(input: {
  accountId: string;
  surface: AtumLaunchSurface;
  launchId: string;
  repo?: NobitaxRepository;
  ttlSeconds?: number;
  env?: Partial<NodeJS.ProcessEnv>;
}): Promise<MintedAtumLaunchSession> {
  const repo = input.repo ?? getRepository();
  const env = input.env ?? process.env;
  const ttlSeconds = resolveLaunchTtlSeconds(input.ttlSeconds, env);
  const now = Date.now();
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(rawToken);
  const sessionId = `ses_atum_${randomUUID()}`;
  const expiresAt = new Date(now + ttlSeconds * 1000).toISOString();

  // Persist the session and attach it to the reservation in one transaction.
  // An interruption before activation is then recoverable by the reconcile cron.
  const session = await repo.withAccountLock(input.accountId, async () => {
    const pg = resolvePgExecutor(repo);
    const reservation = await findLaunchRedemption(input.launchId, repo);
    if (!reservation || reservation.accountId !== input.accountId ||
        reservation.status !== "reserved" || reservation.sessionId) {
      throw new Error("launch_reservation_unavailable");
    }
    const created = await repo.createSession({
      id: sessionId,
      tokenHash,
      accountId: input.accountId,
      surface: input.surface,
      commerceFree: true,
      expiresAt,
      revokedAt: null,
      createdAt: new Date(now).toISOString(),
    });
    if (pg) {
      const attached = await pg.query(
        `UPDATE atum_launch_redemptions SET session_id = $3
         WHERE launch_id = $1 AND account_id = $2 AND status = 'reserved'
           AND session_id IS NULL RETURNING launch_id`,
        [input.launchId, input.accountId, sessionId],
      );
      if (!attached.rows.length) throw new Error("launch_reservation_lost");
    } else {
      const mem = getMemoryStore(repo);
      const row = mem.launchRedemptionsById.get(input.launchId);
      if (!row || row.status !== "reserved" || row.sessionId) {
        await repo.revokeSession(tokenHash);
        throw new Error("launch_reservation_lost");
      }
      row.sessionId = sessionId;
      mem.sessionTokenHashes.set(sessionId, tokenHash);
    }
    return created;
  });

  const { cookieHeader, embeddedCookieHeader } = buildAtumPanelCookieHeaders(
    rawToken,
    ttlSeconds,
    env,
  );

  return {
    sessionId: session.id,
    rawToken,
    session,
    cookieHeader,
    embeddedCookieHeader,
    expiresAt,
  };
}

/**
 * Immediately revoke a launch-minted session by `sessionId` (used on activation refusal,
 * unlink revocation, or reconciliation). Works in both PostgreSQL and in-memory repo.
 */
export async function revokeAtumLaunchSession(
  sessionId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  if (!sessionId) return false;
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `UPDATE sessions
       SET revoked_at = COALESCE(revoked_at, NOW())
       WHERE id = $1 AND surface IN ('atum_panel', 'atum_reader')
       RETURNING id`,
      [sessionId],
    );
    return (res.rowCount ?? res.rows.length) > 0;
  }

  const mappedHash = getMemoryStore(repo).sessionTokenHashes.get(sessionId);
  if (mappedHash) {
    await repo.revokeSession(mappedHash);
    getMemoryStore(repo).sessionTokenHashes.delete(sessionId);
    return true;
  }

  const memRepo = repo as unknown as MemorySessionRepoView;
  if (memRepo.sessions) {
    for (const session of memRepo.sessions.values()) {
      if (session.id === sessionId && (session.surface === "atum_panel" || session.surface === "atum_reader")) {
        await repo.revokeSession(session.tokenHash);
        return true;
      }
    }
  }
  return false;
}

/**
 * Revoke every active or reserved Atum launch session for an `installation_id`
 * or `account_id` (invoked on `link.unlinked` or account unlink).
 */
export async function revokeLaunchRedemptions(
  filter: { installationId?: string; accountId?: string },
  repo: NobitaxRepository = getRepository(),
): Promise<{ revokedRedemptions: number; revokedSessions: number }> {
  if (!filter.installationId && !filter.accountId) {
    return { revokedRedemptions: 0, revokedSessions: 0 };
  }

  const now = new Date().toISOString();
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const conditions: string[] = ["status IN ('reserved', 'active')"];
    const params: unknown[] = [now];
    if (filter.installationId) {
      params.push(filter.installationId);
      conditions.push(`installation_id = $${params.length}`);
    }
    if (filter.accountId) {
      params.push(filter.accountId);
      conditions.push(`account_id = $${params.length}`);
    }

    const updated = await pg.query(
      `UPDATE atum_launch_redemptions
       SET status = 'revoked',
           revoked_at = $1
       WHERE ${conditions.join(" AND ")}
       RETURNING session_id`,
      params,
    );

    const sessionIds = updated.rows
      .map((r) => (r.session_id ? String(r.session_id) : null))
      .filter((id): id is string => Boolean(id));

    let revokedSessions = 0;
    for (const sid of sessionIds) {
      if (await revokeAtumLaunchSession(sid, repo)) {
        revokedSessions += 1;
      }
    }
    return {
      revokedRedemptions: updated.rows.length,
      revokedSessions,
    };
  }

  const mem = getMemoryStore(repo).launchRedemptionsById;
  let revokedRedemptions = 0;
  let revokedSessions = 0;
  for (const row of mem.values()) {
    if (row.status !== "reserved" && row.status !== "active") continue;
    if (filter.installationId && row.installationId !== filter.installationId) {
      continue;
    }
    if (filter.accountId && row.accountId !== filter.accountId) {
      continue;
    }
    row.status = "revoked";
    row.revokedAt = now;
    revokedRedemptions += 1;
    if (row.sessionId) {
      if (await revokeAtumLaunchSession(row.sessionId, repo)) {
        revokedSessions += 1;
      }
    }
  }
  return { revokedRedemptions, revokedSessions };
}

// ---------------------------------------------------------------------------
// Shared Group Room Reply Cache (`atum_group_reply_cache`, 24h bounded TTL)
// ---------------------------------------------------------------------------

export async function getAtumGroupReplyCache(
  turnId: string,
  nowMs: number = Date.now(),
  repo: NobitaxRepository = getRepository(),
): Promise<AtumGroupReplyCacheRow | null> {
  const nowIso = new Date(nowMs).toISOString();
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT turn_id, installation_id, room_id, reply_json, expires_at, created_at
       FROM atum_group_reply_cache
       WHERE turn_id = $1 AND expires_at > $2`,
      [turnId, nowIso],
    );
    const r = res.rows[0];
    if (!r) return null;
    const rawReply =
      r.reply_json && typeof r.reply_json === "object"
        ? (r.reply_json as Record<string, unknown>)
        : {};
    return {
      turnId: String(r.turn_id),
      installationId: String(r.installation_id),
      roomId: String(r.room_id),
      replyJson: {
        messageId: String(rawReply.messageId ?? ""),
        text: String(rawReply.text ?? ""),
        requestSha256: String(rawReply.requestSha256 ?? ""),
      },
      expiresAt: toIso(r.expires_at),
      createdAt: toIso(r.created_at),
    };
  }

  const found = getMemoryStore(repo).groupReplyCache.get(turnId);
  if (!found) return null;
  if (Date.parse(found.expiresAt) <= nowMs) {
    return null;
  }
  return {
    ...found,
    replyJson: { ...found.replyJson },
  };
}

export async function putAtumGroupReplyCache(
  input: {
    turnId: string;
    installationId: string;
    roomId: string;
    messageId: string;
    text: string;
    requestSha256: string;
    ttlMs?: number;
    nowMs?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumGroupReplyCacheRow> {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = Math.min(
    Math.max(1_000, input.ttlMs ?? ATUM_GROUP_REPLY_CACHE_TTL_MS),
    ATUM_GROUP_REPLY_CACHE_TTL_MS,
  );
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const replyJson = {
    messageId: input.messageId,
    text: input.text,
    requestSha256: input.requestSha256,
  };

  const pg = resolvePgExecutor(repo);
  if (pg) {
    await pg.query(
      `INSERT INTO atum_group_reply_cache
         (turn_id, installation_id, room_id, reply_json, expires_at, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (turn_id) DO NOTHING`,
      [
        input.turnId,
        input.installationId,
        input.roomId,
        JSON.stringify(replyJson),
        expiresAt,
        createdAt,
      ],
    );
  } else {
    const mem = getMemoryStore(repo).groupReplyCache;
    if (!mem.has(input.turnId)) {
      mem.set(input.turnId, {
        turnId: input.turnId,
        installationId: input.installationId,
        roomId: input.roomId,
        replyJson,
        expiresAt,
        createdAt,
      });
    }
  }

  return {
    turnId: input.turnId,
    installationId: input.installationId,
    roomId: input.roomId,
    replyJson,
    expiresAt,
    createdAt,
  };
}

// ---------------------------------------------------------------------------
// Reconciliation & Expiry Purge (called by `/api/cron/atum-launch-reconcile`)
// ---------------------------------------------------------------------------

export async function reconcileAtumLaunchLedger(
  options?: {
    repo?: NobitaxRepository;
    nowMs?: number;
    staleReservedMs?: number;
  },
): Promise<{ expiredReserved: number; purgedGroupCache: number }> {
  const repo = options?.repo ?? getRepository();
  const nowMs = options?.nowMs ?? Date.now();
  const staleReservedMs =
    options?.staleReservedMs ?? ATUM_LAUNCH_STALE_RESERVED_MS;
  const staleBeforeIso = new Date(nowMs - staleReservedMs).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  const pg = resolvePgExecutor(repo);
  if (pg) {
    const expiredRes = await pg.query(
      `UPDATE atum_launch_redemptions
       SET status = 'failed',
           failure_class = 'reconcile_timeout'
       WHERE status = 'reserved'
         AND reserved_at < $1
       RETURNING launch_id, session_id`,
      [staleBeforeIso],
    );

    for (const row of expiredRes.rows) {
      if (row.session_id) {
        await revokeAtumLaunchSession(String(row.session_id), repo);
      }
    }

    const purgedRes = await pg.query(
      `DELETE FROM atum_group_reply_cache
       WHERE expires_at <= $1`,
      [nowIso],
    );

    return {
      expiredReserved: expiredRes.rowCount ?? expiredRes.rows.length,
      purgedGroupCache: purgedRes.rowCount ?? 0,
    };
  }

  let expiredReserved = 0;
  for (const row of getMemoryStore(repo).launchRedemptionsById.values()) {
    if (
      row.status === "reserved" &&
      Date.parse(row.reservedAt) < nowMs - staleReservedMs
    ) {
      row.status = "failed";
      row.failureClass = "reconcile_timeout";
      if (row.sessionId) {
        await revokeAtumLaunchSession(row.sessionId, repo);
      }
      expiredReserved += 1;
    }
  }

  let purgedGroupCache = 0;
  const cache = getMemoryStore(repo).groupReplyCache;
  for (const [turnId, entry] of cache.entries()) {
    if (Date.parse(entry.expiresAt) <= nowMs) {
      cache.delete(turnId);
      purgedGroupCache += 1;
    }
  }

  return { expiredReserved, purgedGroupCache };
}
