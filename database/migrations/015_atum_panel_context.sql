-- 015_atum_panel_context.sql
-- Nullable hint about what the user has open in the Atum side panel, stored with the
-- queued direct message so it survives a worker restart or retry.
-- It comes from the user's own device: it never proves identity or ownership. The worker
-- resolves it again under the linked account before each use. It is cleared when the
-- update is finished. Additive and replayable.

ALTER TABLE atum_bot_queue
  ADD COLUMN IF NOT EXISTS panel_context JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'atum_bot_queue_panel_context_bounded'
      AND conrelid = 'atum_bot_queue'::regclass
  ) THEN
    ALTER TABLE atum_bot_queue
      ADD CONSTRAINT atum_bot_queue_panel_context_bounded
      CHECK (
        panel_context IS NULL
        OR (jsonb_typeof(panel_context) = 'object' AND octet_length(panel_context::text) <= 2048)
      );
  END IF;
END
$$;
