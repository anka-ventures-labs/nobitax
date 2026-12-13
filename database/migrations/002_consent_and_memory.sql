-- 002_consent_and_memory.sql
-- Consent receipts (notice 2026-12-v4), scoped grants, intents, separate terms acceptance,
-- and DB-level memory write consent fence (MP001).

CREATE TABLE IF NOT EXISTS consent_notices (
  id TEXT PRIMARY KEY,
  registry_kind TEXT NOT NULL CHECK (registry_kind IN ('baseline', 'scoped_document')),
  notice_version TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('vi', 'en')),
  digest TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (registry_kind, notice_version, locale, digest)
);

CREATE TABLE IF NOT EXISTS consent_receipts (
  ledger_seq BIGSERIAL PRIMARY KEY,
  id TEXT NOT NULL,
  app_id TEXT NOT NULL DEFAULT 'nobitax',
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  registry_kind TEXT NOT NULL CHECK (registry_kind IN ('baseline', 'scoped_document')),
  purpose TEXT NOT NULL
    CHECK (purpose IN ('core', 'adult', 'sensitive_doc_processing', 'memory', 'deadline_alerts')),
  action TEXT NOT NULL CHECK (action IN ('grant', 'withdraw')),
  notice_version TEXT NOT NULL,
  notice_digest TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('vi', 'en')),
  surface TEXT NOT NULL,
  evidence_kind TEXT NOT NULL DEFAULT 'explicit_action',
  evidence_reference TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (app_id, account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_consent_receipts_account_purpose
  ON consent_receipts(account_id, purpose, ledger_seq DESC);

CREATE TABLE IF NOT EXISTS consent_epochs (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL
    CHECK (purpose IN ('core', 'adult', 'sensitive_doc_processing', 'memory', 'deadline_alerts')),
  epoch INTEGER NOT NULL DEFAULT 0,
  current_action TEXT NOT NULL CHECK (current_action IN ('grant', 'withdraw')),
  current_receipt_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, purpose)
);

CREATE TABLE IF NOT EXISTS consent_intents (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  receipt_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('stop_memory', 'cancel_queued_work')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'applied')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_consent_intents_account ON consent_intents(account_id, status);

-- Terms acceptance recorded strictly separate from consent purpose receipts (I1.4-1)
CREATE TABLE IF NOT EXISTS terms_acceptances (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  terms_version TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('vi', 'en')),
  surface TEXT NOT NULL,
  evidence_reference TEXT NOT NULL,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terms_acceptances_account ON terms_acceptances(account_id, accepted_at DESC);

CREATE TABLE IF NOT EXISTS export_confirmations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  modal_digest TEXT NOT NULL,
  as_of_date DATE NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Optional memory (3 allowlisted slots only) + DB-level write consent fence (MP001)
CREATE TABLE IF NOT EXISTS memory_notes (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK (slot IN ('taxpayer_type', 'tax_years', 'software_stack')),
  content TEXT NOT NULL,
  provenance_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  invalid_at TIMESTAMPTZ,
  replaced_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_memory_notes_account_slot ON memory_notes(account_id, slot);

CREATE TABLE IF NOT EXISTS memory_exchange_fence (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  fenced_before_commit_order BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION enforce_memory_consent_fence()
RETURNS TRIGGER AS $$
DECLARE
  has_core BOOLEAN;
  has_adult BOOLEAN;
  has_memory BOOLEAN;
BEGIN
  SELECT EXISTS(
    SELECT 1 FROM consent_epochs
    WHERE account_id = NEW.account_id AND purpose = 'core' AND current_action = 'grant'
  ) INTO has_core;

  SELECT EXISTS(
    SELECT 1 FROM consent_epochs
    WHERE account_id = NEW.account_id AND purpose = 'adult' AND current_action = 'grant'
  ) INTO has_adult;

  SELECT EXISTS(
    SELECT 1 FROM consent_epochs
    WHERE account_id = NEW.account_id AND purpose = 'memory' AND current_action = 'grant'
  ) INTO has_memory;

  IF NOT (has_core AND has_adult AND has_memory) THEN
    RAISE EXCEPTION 'Memory write blocked by consent fence (MP001)'
      USING ERRCODE = 'MP001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_memory_notes_consent_fence ON memory_notes;
CREATE TRIGGER trg_memory_notes_consent_fence
  BEFORE INSERT ON memory_notes
  FOR EACH ROW
  EXECUTE FUNCTION enforce_memory_consent_fence();
