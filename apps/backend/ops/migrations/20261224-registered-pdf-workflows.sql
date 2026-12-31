BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
ALTER TABLE "core"."BackgroundPdfTask"
  ADD COLUMN IF NOT EXISTS "processorKey" TEXT,
  ADD COLUMN IF NOT EXISTS "descriptorCiphertext" TEXT,
  ADD COLUMN IF NOT EXISTS "descriptorHash" TEXT,
  ADD COLUMN IF NOT EXISTS "authorizationCiphertext" TEXT,
  ADD COLUMN IF NOT EXISTS "authorizationRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastErrorStatus" INTEGER;
COMMIT;
