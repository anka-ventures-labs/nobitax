-- 003_entity_vault.sql
-- Self-only entity vault (I1.1-5..8), per-entity conversation scope keys,
-- vault documents, evidence checklist items, and retention settings.

CREATE TABLE IF NOT EXISTS tax_persons (
  taxpayer_key TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL DEFAULT 'self' CHECK (relationship = 'self'),
  display_label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, relationship)
);

CREATE TABLE IF NOT EXISTS tax_entities (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  taxpayer_key TEXT NOT NULL REFERENCES tax_persons(taxpayer_key) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('salaried', 'freelancer', 'hkd', 'rental', 'sme')),
  custom_name TEXT NOT NULL,
  software_stack TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  urgent_goal TEXT,
  tax_year INTEGER NOT NULL DEFAULT 2026,
  entity_revision INTEGER NOT NULL DEFAULT 1,
  evidence_revision INTEGER NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tax_entities_account ON tax_entities(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_entities_single_active
  ON tax_entities(account_id)
  WHERE is_active = TRUE;

-- 5-part scope key: (account_id, taxpayer_key, entity_id, tax_period, revision)
CREATE TABLE IF NOT EXISTS conversation_contexts (
  scope_key TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  taxpayer_key TEXT NOT NULL REFERENCES tax_persons(taxpayer_key) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES tax_entities(id) ON DELETE CASCADE,
  tax_period TEXT NOT NULL,
  revision INTEGER NOT NULL,
  context_epoch INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversation_contexts_entity
  ON conversation_contexts(account_id, entity_id, status);

CREATE TABLE IF NOT EXISTS vault_documents (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  taxpayer_key TEXT NOT NULL REFERENCES tax_persons(taxpayer_key) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES tax_entities(id) ON DELETE CASCADE,
  tax_period TEXT NOT NULL,
  evidence_revision INTEGER NOT NULL DEFAULT 1,
  storage_key TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
  sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'pending_upload'
    CHECK (status IN ('pending_upload', 'uploaded', 'parsing', 'parsed', 'refused', 'purged')),
  consent_receipt_id TEXT NOT NULL,
  extracted_text_present BOOLEAN NOT NULL DEFAULT FALSE,
  frozen_in_report BOOLEAN NOT NULL DEFAULT FALSE,
  purge_after TIMESTAMPTZ,
  purged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vault_documents_scope
  ON vault_documents(account_id, entity_id, tax_period);

CREATE TABLE IF NOT EXISTS evidence_checklist_items (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  taxpayer_key TEXT NOT NULL REFERENCES tax_persons(taxpayer_key) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES tax_entities(id) ON DELETE CASCADE,
  tax_period TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT 'risk_audit',
  obligation TEXT NOT NULL,
  source_key TEXT NOT NULL,
  period_key TEXT NOT NULL,
  state TEXT NOT NULL
    CHECK (state IN ('matched', 'missing_period', 'unmatched_source', 'needs_confirmation', 'zero_declared')),
  zero_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  detail TEXT NOT NULL,
  guide_id TEXT,
  evidence_revision INTEGER NOT NULL DEFAULT 1,
  confirmed_value_json JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, entity_id, tax_period, sku, obligation, source_key, period_key)
);

CREATE TABLE IF NOT EXISTS vault_retention_settings (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  retention_policy TEXT NOT NULL DEFAULT '30_days'
    CHECK (retention_policy IN ('after_download', '30_days', '90_days')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
