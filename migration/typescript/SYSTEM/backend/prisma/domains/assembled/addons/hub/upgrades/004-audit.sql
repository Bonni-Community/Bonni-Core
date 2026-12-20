-- Additive DEV.04 change. Existing operations keep their IDs, hashes and recorded replies.
-- Core runs this with the isolated Hub schema as search_path; legacy rows stay LEGACY.
ALTER TABLE IF EXISTS "Mutation"
  ADD COLUMN IF NOT EXISTS "sourceInstanceId" uuid,
  ADD COLUMN IF NOT EXISTS "record" jsonb,
  ADD COLUMN IF NOT EXISTS "transactionRef" jsonb,
  ADD COLUMN IF NOT EXISTS "auditVersion" varchar(32),
  ADD COLUMN IF NOT EXISTS "changes" jsonb;
