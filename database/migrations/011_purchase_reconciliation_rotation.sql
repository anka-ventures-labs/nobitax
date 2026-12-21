-- Rotate the bounded PayOS poll even when older expired or unreachable orders remain.
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS last_reconciled_at TIMESTAMPTZ;
