-- 006_sol_r2_hardening.sql
-- Sol R2 pre-deploy hardening:
-- 1. Drop any legacy global UNIQUE(request_key) on turns; ensure UNIQUE(account_id, surface, request_key)
--    and track adult_consent_epoch alongside core consent_epoch (P0.1).
-- 2. Scope starter_message_reservations and paid_message_reservations to (account_id, surface, request_key) (P1.5).
-- 3. Allow 'sending' status on outbox_deliveries for atomic claim-before-send (P1.6).
-- 4. PG-backed monotonic PayOS order_code sequence, purchases/entitlements/claims/webhook dedup,
--    message_ledger grant-once constraint, and durable deliverable_runs + workflow tables.

-- 1. Turns: drop any legacy single-column UNIQUE(request_key) and enforce scoped uniqueness + adult_consent_epoch
DO $$
DECLARE
  con_rec RECORD;
  idx_rec RECORD;
BEGIN
  FOR con_rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'turns'
      AND c.contype = 'u'
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
      ) = ARRAY['request_key']
  LOOP
    EXECUTE format('ALTER TABLE turns DROP CONSTRAINT IF EXISTS %I', con_rec.conname);
  END LOOP;

  FOR idx_rec IN
    SELECT i.relname AS index_name
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_class i ON i.oid = ix.indexrelid
    LEFT JOIN pg_constraint c ON c.conindid = i.oid
    WHERE t.relname = 'turns'
      AND ix.indisunique
      AND c.oid IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(ix.indkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
      ) = ARRAY['request_key']
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', idx_rec.index_name);
  END LOOP;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_turns_account_surface_request_key
  ON turns(account_id, surface, request_key);

ALTER TABLE turns
  ADD COLUMN IF NOT EXISTS adult_consent_epoch INTEGER NOT NULL DEFAULT 0;

-- 2. Starter reservations: scope to (account_id, surface, request_key) (P1.5)
ALTER TABLE starter_message_reservations
  ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT 'web';

-- Backfill migrated reservations from their parent turn's actual surface so Atum rows are never mislabeled 'web'
UPDATE starter_message_reservations r
SET surface = t.surface
FROM turns t
WHERE r.turn_id = t.id
  AND r.surface <> t.surface;

DO $$
DECLARE
  con_rec RECORD;
  idx_rec RECORD;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'starter_message_reservations'
      AND c.conname = 'chk_starter_reservations_surface'
  ) THEN
    ALTER TABLE starter_message_reservations
      ADD CONSTRAINT chk_starter_reservations_surface
      CHECK (surface IN ('web', 'atum_specialist', 'atum_bot'));
  END IF;

  -- Drop legacy UNIQUE(account_id, request_key) constraint/index if present
  FOR con_rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'starter_message_reservations'
      AND c.contype = 'u'
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
      ) = ARRAY['account_id', 'request_key']
  LOOP
    EXECUTE format('ALTER TABLE starter_message_reservations DROP CONSTRAINT IF EXISTS %I', con_rec.conname);
  END LOOP;

  FOR idx_rec IN
    SELECT i.relname AS index_name
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_class i ON i.oid = ix.indexrelid
    LEFT JOIN pg_constraint c ON c.conindid = i.oid
    WHERE t.relname = 'starter_message_reservations'
      AND ix.indisunique
      AND c.oid IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(ix.indkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
      ) = ARRAY['account_id', 'request_key']
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', idx_rec.index_name);
  END LOOP;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_starter_reservations_account_surface_request_key
  ON starter_message_reservations(account_id, surface, request_key);

-- 3. Outbox deliveries: allow 'sending' status for atomic claim-under-lock (P1.6)
DO $$
DECLARE
  con_rec RECORD;
BEGIN
  FOR con_rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'outbox_deliveries'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE outbox_deliveries DROP CONSTRAINT IF EXISTS %I', con_rec.conname);
  END LOOP;

  ALTER TABLE outbox_deliveries
    ADD CONSTRAINT chk_outbox_deliveries_status
    CHECK (status IN ('pending', 'sending', 'delivered', 'blocked_stale_epoch', 'cancelled'));
END
$$;

ALTER TABLE outbox_deliveries
  ADD COLUMN IF NOT EXISTS adult_consent_epoch INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 4. Monotonic PayOS order_code sequence (survives process restarts)
CREATE SEQUENCE IF NOT EXISTS payos_order_code_seq
  START WITH 100001
  INCREMENT BY 1;

-- 5. Purchases & Entitlements full persistence columns
ALTER TABLE purchases
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS first_time_discount_applied BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS evidence_snapshot_hash TEXT,
  ADD COLUMN IF NOT EXISTS payos_qr_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS payos_transfer_note TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_account_idempotency
  ON purchases(account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE entitlements
  ADD COLUMN IF NOT EXISTS hold_message TEXT,
  ADD COLUMN IF NOT EXISTS deliverable_run_id TEXT;

CREATE TABLE IF NOT EXISTS commerce_operation_claims (
  operation_key TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('claimed', 'settled', 'compensated')),
  output_json JSONB,
  receipt_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payos_webhook_events (
  receipt_hash TEXT PRIMARY KEY,
  purchase_id TEXT,
  payos_order_code TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Paid message ledger grant-once enforcement + surface-scoped paid_message_reservations (P1.5)
CREATE UNIQUE INDEX IF NOT EXISTS idx_message_ledger_grant_once
  ON message_ledger(account_id, source_kind, source_ref)
  WHERE source_kind IN ('pack', 'pass', 'bonus');

CREATE TABLE IF NOT EXISTS paid_message_reservations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  surface TEXT NOT NULL DEFAULT 'web' CHECK (surface IN ('web', 'atum_specialist', 'atum_bot')),
  request_key TEXT NOT NULL,
  bucket_kind TEXT NOT NULL CHECK (bucket_kind IN ('pass', 'pack_or_bonus')),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'released')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  UNIQUE (account_id, surface, request_key)
);

CREATE INDEX IF NOT EXISTS idx_paid_reservations_account
  ON paid_message_reservations(account_id, status);

-- 7. Deliverable runs + durable workflow state tables
DO $$
DECLARE
  con_rec RECORD;
BEGIN
  FOR con_rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'deliverable_runs'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE deliverable_runs DROP CONSTRAINT IF EXISTS %I', con_rec.conname);
  END LOOP;

  ALTER TABLE deliverable_runs
    ADD CONSTRAINT chk_deliverable_runs_status
    CHECK (status IN ('queued', 'running', 'retrying', 'held_for_evidence', 'needs_operator', 'ready', 'failed', 'cancelled'));
END
$$;

ALTER TABLE deliverable_runs
  ALTER COLUMN consent_checkpoint_json DROP NOT NULL;

ALTER TABLE deliverable_runs
  ADD COLUMN IF NOT EXISTS as_of_date TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS evidence_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS stage_labels_completed_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS hold_reason TEXT,
  ADD COLUMN IF NOT EXISTS watermark TEXT,
  ADD COLUMN IF NOT EXISTS artifacts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS scorecard_json JSONB,
  ADD COLUMN IF NOT EXISTS pre_export_receipts_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_deliverable_runs_account_entity
  ON deliverable_runs(account_id, entity_id, created_at DESC);

CREATE TABLE IF NOT EXISTS deliverable_workflow_leases (
  run_id TEXT PRIMARY KEY REFERENCES deliverable_runs(id) ON DELETE CASCADE,
  lease_token TEXT NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deliverable_workflow_checkpoints (
  run_id TEXT NOT NULL REFERENCES deliverable_runs(id) ON DELETE CASCADE,
  stage_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('acquired', 'cached')),
  claim_token TEXT NOT NULL,
  output_json JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (run_id, stage_id)
);

CREATE TABLE IF NOT EXISTS deliverable_workflow_publications (
  run_id TEXT NOT NULL REFERENCES deliverable_runs(id) ON DELETE CASCADE,
  publication_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('acquired', 'cached')),
  claim_token TEXT NOT NULL,
  receipt_json JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (run_id, publication_key)
);

CREATE TABLE IF NOT EXISTS deliverable_workflow_holds (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES deliverable_runs(id) ON DELETE CASCADE,
  phase TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('acquired', 'uncertain')),
  reason TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deliverable_external_call_intents (
  idempotency_key TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES deliverable_runs(id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK (phase IN ('interpret', 'publish')),
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started', 'acknowledged', 'reconciled_not_happened', 'needs_operator')),
  stored_response_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure cascading FKs exist on hosts that ran an earlier revision of 006
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_commerce_claims_account'
  ) THEN
    DELETE FROM commerce_operation_claims
      WHERE account_id IS NOT NULL
        AND account_id NOT IN (SELECT id FROM accounts);
    ALTER TABLE commerce_operation_claims
      ADD CONSTRAINT fk_commerce_claims_account
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_dw_leases_run'
  ) THEN
    DELETE FROM deliverable_workflow_leases WHERE run_id NOT IN (SELECT id FROM deliverable_runs);
    ALTER TABLE deliverable_workflow_leases
      ADD CONSTRAINT fk_dw_leases_run
      FOREIGN KEY (run_id) REFERENCES deliverable_runs(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_dw_checkpoints_run'
  ) THEN
    DELETE FROM deliverable_workflow_checkpoints WHERE run_id NOT IN (SELECT id FROM deliverable_runs);
    ALTER TABLE deliverable_workflow_checkpoints
      ADD CONSTRAINT fk_dw_checkpoints_run
      FOREIGN KEY (run_id) REFERENCES deliverable_runs(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_dw_publications_run'
  ) THEN
    DELETE FROM deliverable_workflow_publications WHERE run_id NOT IN (SELECT id FROM deliverable_runs);
    ALTER TABLE deliverable_workflow_publications
      ADD CONSTRAINT fk_dw_publications_run
      FOREIGN KEY (run_id) REFERENCES deliverable_runs(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_dw_holds_run'
  ) THEN
    DELETE FROM deliverable_workflow_holds WHERE run_id NOT IN (SELECT id FROM deliverable_runs);
    ALTER TABLE deliverable_workflow_holds
      ADD CONSTRAINT fk_dw_holds_run
      FOREIGN KEY (run_id) REFERENCES deliverable_runs(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_dw_ext_intents_run'
  ) THEN
    DELETE FROM deliverable_external_call_intents WHERE run_id NOT IN (SELECT id FROM deliverable_runs);
    ALTER TABLE deliverable_external_call_intents
      ADD CONSTRAINT fk_dw_ext_intents_run
      FOREIGN KEY (run_id) REFERENCES deliverable_runs(id) ON DELETE CASCADE;
  END IF;
END
$$;
