-- 007_console_llm_usage_and_referrals.sql
-- Bounded numeric LLM accounting for Mission Control P&L + durable referral attribution.

CREATE TABLE IF NOT EXISTS llm_usage_events (
  id                TEXT PRIMARY KEY,
  account_id        TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  turn_id           TEXT,
  model             TEXT NOT NULL,
  purpose           TEXT NOT NULL DEFAULT 'chat_writer',
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens     INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd          DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost_vnd          INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_llm_usage_events_created_at
  ON llm_usage_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_llm_usage_events_model
  ON llm_usage_events (model, created_at DESC);

CREATE TABLE IF NOT EXISTS referral_codes (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  code       TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referral_attributions (
  referee_account_id   TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  referrer_account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  referee_display_name TEXT NOT NULL DEFAULT '',
  code                 TEXT NOT NULL,
  rewarded             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_referral_attributions_referrer
  ON referral_attributions (referrer_account_id, created_at DESC);
