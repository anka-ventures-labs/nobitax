-- 004_turns_and_legal.sql
-- Shared private-verified turns, starter message reservations (5 free per account),
-- outbox deliveries, legal corpus docs, lean validity projection, and atomic active_versions pointer.

CREATE TABLE IF NOT EXISTS active_versions (
  singleton_id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton_id = TRUE),
  version_set_id TEXT NOT NULL,
  risk_catalog_version TEXT NOT NULL,
  copy_pack_sha256 TEXT NOT NULL,
  legal_data_as_of DATE NOT NULL,
  promoted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO active_versions (
  singleton_id,
  version_set_id,
  risk_catalog_version,
  copy_pack_sha256,
  legal_data_as_of
)
VALUES (
  TRUE,
  'vset_2026_12_seed_01',
  '2026-12-v4',
  '9f9a55b602440725cdd6956217a49a31513aed411ec2802123fc064679b47b3b',
  DATE '2026-12-13'
)
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  surface TEXT NOT NULL CHECK (surface IN ('web', 'atum_specialist', 'atum_bot')),
  scope_key TEXT NOT NULL,
  taxpayer_key TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  tax_period TEXT NOT NULL,
  entity_revision INTEGER NOT NULL,
  input_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'completed', 'fallback', 'failed')),
  outcome TEXT CHECK (outcome IN ('pass', 'repaired', 'fallback')),
  canonical_message_id TEXT,
  canonical_reply_text TEXT,
  canonical_cards_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  version_set_id TEXT NOT NULL,
  link_epoch INTEGER NOT NULL DEFAULT 0,
  binding_revision INTEGER NOT NULL DEFAULT 0,
  consent_epoch INTEGER NOT NULL DEFAULT 0,
  debit_id TEXT,
  receipt_completed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (account_id, surface, request_key)
);

CREATE INDEX IF NOT EXISTS idx_turns_account_scope ON turns(account_id, scope_key, created_at DESC);

CREATE TABLE IF NOT EXISTS turn_messages (
  id TEXT PRIMARY KEY,
  turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'vi' CHECK (locale IN ('vi', 'en')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_turn_messages_scope ON turn_messages(scope_key, created_at ASC);

CREATE TABLE IF NOT EXISTS turn_claims (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (turn_id, claim_id)
);

-- Atomic 5 starter messages reservation per account (Moon welcome-ladder parity)
CREATE TABLE IF NOT EXISTS starter_message_reservations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL UNIQUE REFERENCES turns(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'released')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  UNIQUE (account_id, request_key)
);

CREATE INDEX IF NOT EXISTS idx_starter_reservations_account
  ON starter_message_reservations(account_id, status);

CREATE TABLE IF NOT EXISTS preconsent_dedup (
  dedup_key TEXT PRIMARY KEY,
  surface TEXT NOT NULL,
  external_actor_id TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS outbox_deliveries (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  surface TEXT NOT NULL CHECK (surface IN ('atum_bot', 'atum_specialist', 'web')),
  target_chat_id BIGINT,
  link_epoch INTEGER NOT NULL DEFAULT 0,
  binding_revision INTEGER NOT NULL DEFAULT 0,
  consent_epoch INTEGER NOT NULL DEFAULT 0,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivered', 'blocked_stale_epoch', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_deliveries(status, created_at ASC);

CREATE TABLE IF NOT EXISTS legal_corpus_docs (
  id TEXT PRIMARY KEY,
  version_set_id TEXT NOT NULL,
  act_id TEXT NOT NULL,
  doc_number TEXT NOT NULL,
  title TEXT NOT NULL,
  tier INTEGER NOT NULL CHECK (tier IN (1, 2, 3)),
  source_url TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  effective_from DATE,
  effective_to DATE,
  data_as_of DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_legal_corpus_version_act
  ON legal_corpus_docs(version_set_id, act_id);

CREATE TABLE IF NOT EXISTS legal_validity_projection (
  id TEXT PRIMARY KEY,
  version_set_id TEXT NOT NULL,
  act_id TEXT NOT NULL,
  article TEXT,
  clause TEXT,
  point TEXT,
  document_status TEXT NOT NULL,
  provision_status TEXT NOT NULL,
  authority TEXT NOT NULL CHECK (authority IN ('supports', 'held', 'historical_only')),
  effective_from DATE,
  effective_to DATE,
  applicability_from DATE,
  applicability_to DATE,
  data_as_of DATE NOT NULL,
  successor_act_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_legal_validity_lookup
  ON legal_validity_projection(version_set_id, act_id, article);
