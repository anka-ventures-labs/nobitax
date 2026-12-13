-- 005_commerce_and_rights.sql
-- Commerce catalog (tax_rescue sellable=false), purchases, entitlements, message ledger,
-- deliverable runs, and Law 91/2025/QH15 + Decree 356/2025/ND-CP privacy rights tables.

CREATE TABLE IF NOT EXISTS products (
  sku TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_vnd INTEGER NOT NULL CHECK (price_vnd >= 0),
  bonus_messages INTEGER NOT NULL DEFAULT 0 CHECK (bonus_messages >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('anchor', 'pack', 'pass')),
  sellable BOOLEAN NOT NULL DEFAULT FALSE,
  rollout_stage TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

INSERT INTO products (sku, name, price_vnd, bonus_messages, kind, sellable, rollout_stage, metadata_json)
VALUES
  ('risk_audit', 'Kiểm Tra Rủi Ro Thuế Toàn Diện', 190000, 20, 'anchor', TRUE, 'stage_1', '{"compact_price":"190k"}'::jsonb),
  ('filing_pack', 'Bộ Hồ Sơ Khai & Quyết Toán Thuế', 390000, 30, 'anchor', FALSE, 'stage_2', '{"compact_price":"390k"}'::jsonb),
  ('tax_rescue', 'Hồ Sơ Gỡ Rối & Giải Trình Thuế', 590000, 50, 'anchor', FALSE, 'phase_9_gated', '{"compact_price":"590k"}'::jsonb),
  ('msg_pack_unlock_mini', 'Gói mở khóa 20 tin nhắn', 70000, 20, 'pack', TRUE, 'stage_1', '{"unlock_gate_only":true}'::jsonb),
  ('msg_pack_s', 'Gói 40 tin nhắn', 150000, 40, 'pack', TRUE, 'stage_1', '{"first_time_price_vnd":70000}'::jsonb),
  ('monthly_pass', 'Nobi Đồng Hành 30 Ngày (200 tin nhắn)', 350000, 200, 'pass', TRUE, 'stage_1', '{"duration_days":30}'::jsonb)
ON CONFLICT (sku) DO NOTHING;

CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  entity_id TEXT,
  tax_year INTEGER,
  sku TEXT NOT NULL REFERENCES products(sku),
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'refunded')),
  evidence_revision INTEGER,
  payos_order_code TEXT UNIQUE,
  receipt_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_purchases_account ON purchases(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS entitlements (
  id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL UNIQUE REFERENCES purchases(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  tax_year INTEGER NOT NULL,
  sku TEXT NOT NULL REFERENCES products(sku),
  status TEXT NOT NULL DEFAULT 'paid'
    CHECK (status IN ('paid', 'held_for_evidence', 'admitted', 'published')),
  hold_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS message_ledger (
  seq BIGSERIAL PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  source_kind TEXT NOT NULL
    CHECK (source_kind IN ('starter', 'pack', 'pass', 'bonus', 'turn_debit', 'turn_refund')),
  source_ref TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_message_ledger_account ON message_ledger(account_id, seq DESC);

CREATE TABLE IF NOT EXISTS deliverable_runs (
  id TEXT PRIMARY KEY,
  entitlement_id TEXT NOT NULL REFERENCES entitlements(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  tax_year INTEGER NOT NULL,
  sku TEXT NOT NULL REFERENCES products(sku),
  version_set_id TEXT NOT NULL,
  evidence_snapshot_hash TEXT NOT NULL,
  consent_checkpoint_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'retrying', 'held_for_evidence', 'ready', 'failed', 'cancelled')),
  current_stage TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Privacy rights requests (all 5 Moon/Decree 356 statuses + deadline clocks)
CREATE TABLE IF NOT EXISTS privacy_requests (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('export', 'erasure', 'access', 'correction')),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'verified', 'processing', 'completed', 'exception')),
  surface TEXT NOT NULL DEFAULT 'web',
  verified_session_ref TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  respond_due_at TIMESTAMPTZ NOT NULL,
  complete_due_at TIMESTAMPTZ NOT NULL,
  requires_third_party_sweep BOOLEAN NOT NULL DEFAULT FALSE,
  extension_reason TEXT,
  exception_reason TEXT,
  completion_proof_json JSONB,
  storage_sweep_remaining INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_privacy_requests_account
  ON privacy_requests(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS erasure_tombstones (
  account_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES privacy_requests(id),
  erased_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  consent_existence_digest TEXT NOT NULL,
  completion_proof_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS residual_inventory (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES privacy_requests(id),
  account_id TEXT NOT NULL,
  store_name TEXT NOT NULL,
  remaining_count INTEGER NOT NULL DEFAULT 0,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unlinked minimal payment receipts surviving full erasure per accounting rules
CREATE TABLE IF NOT EXISTS payment_receipt_archive (
  receipt_id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL UNIQUE,
  sku TEXT NOT NULL,
  amount_vnd INTEGER NOT NULL,
  paid_at TIMESTAMPTZ NOT NULL,
  retained_until TIMESTAMPTZ NOT NULL,
  unlinked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
