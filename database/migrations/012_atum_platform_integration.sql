-- 012_atum_platform_integration.sql
-- Full Moon/Andy-parity Atum Platform integration tables (dormant until feature flags enabled):
--   1. Atum Bot API DM channel queue, welcome throttle, and signed login-link nonces
--   2. Atum Account Claims (`atum.claims/2`), stable opaque external_account_ref_hash,
--      and Ed25519 lifecycle event ledger (`atum.app-lifecycle/2`)
--   3. Unified pairwise `(subject_id, installation_id)` identity link authority (`atum_identity_links`)
--   4. Atum App Launch v1 & Bot Panel Launch v2 redemption/revocation ledger (`atum_launch_redemptions`)
--   5. Shared group room reply cache (24h bounded TTL, purged by launch-reconcile cron)

-- ---------------------------------------------------------------------------
-- 1. Atum Bot API DM Channel (Telegram-shaped webhook + worker queue)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS atum_bot_queue (
  bot_id TEXT NOT NULL,
  update_id BIGINT NOT NULL,
  pairwise_user_id BIGINT NOT NULL,
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  message_text TEXT NOT NULL DEFAULT '',
  photo_file_id TEXT,
  first_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'done', 'skipped', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  frozen_reply_json JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (bot_id, update_id)
);

CREATE INDEX IF NOT EXISTS idx_atum_bot_queue_runnable
  ON atum_bot_queue(status, next_attempt_at, created_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_atum_bot_queue_prune
  ON atum_bot_queue(completed_at)
  WHERE status IN ('done', 'skipped');

CREATE TABLE IF NOT EXISTS atum_bot_welcome_throttle (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  pairwise_user_id BIGINT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_atum_bot_welcome_lookup
  ON atum_bot_welcome_throttle(bot_id, pairwise_user_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS atum_bot_login_nonces (
  nonce_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  pairwise_user_id BIGINT NOT NULL,
  chat_id BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  redeemed_at TIMESTAMPTZ,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_atum_bot_login_nonces_expires
  ON atum_bot_login_nonces(expires_at);

-- ---------------------------------------------------------------------------
-- 2. Account Claims (`atum.claims/2`) & Ed25519 Lifecycle (`atum.app-lifecycle/2`)
-- ---------------------------------------------------------------------------
-- Stable random opaque app-owned account reference hash (never email/UUID).
CREATE TABLE IF NOT EXISTS atum_account_external_refs (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  external_account_ref_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS atum_claim_requests (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  attempt TEXT,
  claim_profile TEXT NOT NULL DEFAULT 'atum.claims/2',
  external_account_ref_hash TEXT NOT NULL,
  platform_claim_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'issued', 'redeemed', 'failed', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_atum_claim_requests_account
  ON atum_claim_requests(account_id, created_at DESC);

-- Unified pairwise `(subject_id, installation_id)` authority table (Andy/Moon parity)
CREATE TABLE IF NOT EXISTS atum_identity_links (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  external_account_ref_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unlinked')),
  link_epoch INTEGER NOT NULL DEFAULT 1,
  platform_claim_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  unlinked_at TIMESTAMPTZ,
  UNIQUE (subject_id, installation_id)
);

CREATE INDEX IF NOT EXISTS idx_atum_identity_links_account
  ON atum_identity_links(account_id, status);

CREATE INDEX IF NOT EXISTS idx_atum_identity_links_extref
  ON atum_identity_links(external_account_ref_hash);

-- Immutable Ed25519 lifecycle event deduplication & collision detection ledger
CREATE TABLE IF NOT EXISTS atum_lifecycle_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  external_account_ref_hash TEXT,
  link_epoch INTEGER NOT NULL DEFAULT 0,
  platform_claim_id TEXT,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'replayed', 'conflict')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 3. App Launch v1 & Side Panel Launch v2 Redemption / Revocation Ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS atum_launch_redemptions (
  launch_id TEXT PRIMARY KEY,
  launch_mode TEXT NOT NULL CHECK (launch_mode IN ('app', 'panel')),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  installation_id TEXT,
  bot_registration_id TEXT,
  route_id TEXT NOT NULL,
  link_epoch INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'active', 'failed', 'revoked')),
  failure_class TEXT,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_atum_launch_redemptions_install
  ON atum_launch_redemptions(installation_id, status)
  WHERE status IN ('reserved', 'active');

CREATE INDEX IF NOT EXISTS idx_atum_launch_redemptions_account
  ON atum_launch_redemptions(account_id, status);

CREATE INDEX IF NOT EXISTS idx_atum_launch_redemptions_reserved
  ON atum_launch_redemptions(reserved_at)
  WHERE status = 'reserved';

-- ---------------------------------------------------------------------------
-- 4. Shared Group Room Reply Cache (24h bounded retention)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS atum_group_reply_cache (
  turn_id TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  reply_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_atum_group_reply_cache_expires
  ON atum_group_reply_cache(expires_at);
