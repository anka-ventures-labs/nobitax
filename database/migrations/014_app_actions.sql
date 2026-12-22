-- 014_app_actions.sql
-- Host-owned storage for in-chat app actions (`@anka-ventures/expert-runtime/actions`):
--   1. `app_pending_actions`: single-use proposals of `confirm_first` actions. Server-owned:
--      no client payload may set any column. Only the app's server role reads or writes it.
--   2. `app_pending_action_misses`: one row per bot update that sent an unknown code, so a
--      transport retry never counts twice towards the five-miss cancellation.
--   3. `tax_entities.declared_facts_json`: durable declared facts. They used to live in a
--      process-local map, so a confirmed fact was lost on restart.
-- Additive and replayable.

CREATE TABLE IF NOT EXISTS app_pending_actions (
  id TEXT PRIMARY KEY,
  code TEXT,
  app_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  channel TEXT NOT NULL
    CHECK (channel IN ('web', 'atum_bot', 'atum_panel', 'telegram', 'zalo')),
  binding_revision TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  input JSONB NOT NULL,
  input_hash TEXT NOT NULL,
  contract_hash TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('vi', 'en')),
  summary JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'executing', 'executed', 'failed', 'uncertain', 'cancelled', 'expired', 'superseded')),
  misses INTEGER NOT NULL DEFAULT 0 CHECK (misses BETWEEN 0 AND 5),
  receipt JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  settled_at TIMESTAMPTZ,
  CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '1 hour')
);

-- One actionable proposal per binding. `executing` and `uncertain` must be resolved first.
CREATE UNIQUE INDEX IF NOT EXISTS app_pending_actions_one_live
  ON app_pending_actions (app_id, account_id, conversation_id, channel, binding_revision)
  WHERE state IN ('pending', 'executing', 'uncertain');

-- A retried turn finds its own proposal again instead of making a second one.
CREATE UNIQUE INDEX IF NOT EXISTS app_pending_actions_turn
  ON app_pending_actions (app_id, account_id, conversation_id, channel, binding_revision, turn_id);

-- Codes stay unique across retained rows. They and the input are redacted a day after the
-- proposal is resolved, once no transport retry can still replay the decision.
CREATE UNIQUE INDEX IF NOT EXISTS app_pending_actions_code
  ON app_pending_actions (app_id, account_id, conversation_id, channel, binding_revision, code)
  WHERE code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_app_pending_actions_account
  ON app_pending_actions (account_id);

CREATE INDEX IF NOT EXISTS idx_app_pending_actions_prune
  ON app_pending_actions (created_at);

CREATE TABLE IF NOT EXISTS app_pending_action_misses (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  binding_key TEXT NOT NULL,
  decision_turn_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, binding_key, decision_turn_id)
);

CREATE INDEX IF NOT EXISTS idx_app_pending_action_misses_prune
  ON app_pending_action_misses (created_at);

REVOKE ALL ON app_pending_actions, app_pending_action_misses FROM PUBLIC;

ALTER TABLE tax_entities
  ADD COLUMN IF NOT EXISTS declared_facts_json JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tax_entities_declared_facts_object'
      AND conrelid = 'tax_entities'::regclass
  ) THEN
    ALTER TABLE tax_entities
      ADD CONSTRAINT tax_entities_declared_facts_object
      CHECK (jsonb_typeof(declared_facts_json) = 'object');
  END IF;
END
$$;
