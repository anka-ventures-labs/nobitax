-- A platform receipt can advance independently of the local generation used
-- for delivery fencing and report_seq. Existing bindings have no receipt.
ALTER TABLE atum_bot_bindings
  ADD COLUMN IF NOT EXISTS platform_binding_revision BIGINT
  CHECK (platform_binding_revision BETWEEN 1 AND 9007199254740991);
