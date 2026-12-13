-- 008_filing_profile_and_rescue.sql
-- Store pre-filled taxpayer administrative filing details per entity (zero [CẦN BẠN ĐIỀN])
-- and enable filing_pack & tax_rescue in the products table.

ALTER TABLE tax_entities
  ADD COLUMN IF NOT EXISTS filing_profile_json JSONB;

UPDATE products
SET sellable = TRUE, rollout_stage = 'stage_2'
WHERE sku = 'filing_pack';

UPDATE products
SET sellable = TRUE, rollout_stage = 'stage_3'
WHERE sku = 'tax_rescue';
