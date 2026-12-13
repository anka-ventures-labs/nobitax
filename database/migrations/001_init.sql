-- 001_init.sql
-- Core identity, sessions, and Moon-exact Atum account link tables (I1.1-1..4)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL DEFAULT '',
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'erased')),
  erased_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  surface TEXT NOT NULL DEFAULT 'web' CHECK (surface IN ('web', 'atum_panel', 'atum_reader')),
  commerce_free BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id);

-- Pairwise Atum account links with monotonic link_epoch & binding_revision (I1.1-2, I1.1-4)
CREATE TABLE IF NOT EXISTS atum_account_links (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  atum_member_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'withdrawn')),
  link_epoch INTEGER NOT NULL DEFAULT 1,
  binding_revision INTEGER NOT NULL DEFAULT 1,
  acknowledged_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_atum_active_link_member
  ON atum_account_links(atum_member_id)
  WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS idx_atum_active_link_account
  ON atum_account_links(account_id)
  WHERE status = 'active';

-- Explicit link claims: match NEVER creates a link; claim must be confirmed + redeemed + acknowledged
CREATE TABLE IF NOT EXISTS atum_link_claims (
  id TEXT PRIMARY KEY,
  claim_token TEXT NOT NULL UNIQUE,
  atum_member_id TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  local_account_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  lifecycle_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'issued'
    CHECK (status IN ('issued', 'authorized', 'redeemed', 'cancelled', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  redeemed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_atum_link_claims_member ON atum_link_claims(atum_member_id);

-- Append-only replay & audit ledger for Atum account link lifecycle events
CREATE TABLE IF NOT EXISTS atum_link_events (
  seq BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  atum_member_id TEXT NOT NULL,
  account_id TEXT,
  event_type TEXT NOT NULL,
  link_epoch INTEGER NOT NULL DEFAULT 0,
  binding_revision INTEGER NOT NULL DEFAULT 0,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Separate surface bindings (I1.1-3: Bot person id, specialist subject, Nobitax account are distinct keys)
CREATE TABLE IF NOT EXISTS atum_bot_bindings (
  bot_person_id BIGINT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  binding_revision INTEGER NOT NULL DEFAULT 1,
  chip_revision INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS atum_specialist_subjects (
  specialist_subject TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  link_epoch INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
