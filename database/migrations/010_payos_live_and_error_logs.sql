-- 010_payos_live_and_error_logs.sql
-- Real PayOS live payment link fields on purchases + Andy-parity error_logs incident table.
-- Fully idempotent for safe re-runs across dev, staging, and production.

ALTER TABLE purchases
  ADD COLUMN IF NOT EXISTS payos_payment_link_id TEXT,
  ADD COLUMN IF NOT EXISTS payos_checkout_url TEXT,
  ADD COLUMN IF NOT EXISTS payos_qr_code TEXT,
  ADD COLUMN IF NOT EXISTS payos_account_number TEXT,
  ADD COLUMN IF NOT EXISTS payos_account_name TEXT,
  ADD COLUMN IF NOT EXISTS payos_bin TEXT,
  ADD COLUMN IF NOT EXISTS paid_amount_vnd BIGINT,
  ADD COLUMN IF NOT EXISTS grant_evidence JSONB;

CREATE INDEX IF NOT EXISTS idx_purchases_status_created
  ON purchases(status, created_at ASC);

CREATE TABLE IF NOT EXISTS error_logs (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  route TEXT,
  message TEXT NOT NULL,
  account_id TEXT,
  purchase_id TEXT,
  context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_error_logs_status_created
  ON error_logs(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_error_logs_category_created
  ON error_logs(category, created_at DESC);
