BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
-- Additive queue metadata; never grants an app access to another data domain.
CREATE TABLE IF NOT EXISTS "core"."BackgroundPdfTask" (
  "id" TEXT PRIMARY KEY,
  "requestedBy" TEXT NOT NULL REFERENCES "core"."Account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "documentId" TEXT NOT NULL,
  "sourceVersion" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "leaseToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "resultRef" TEXT,
  "lastErrorCode" TEXT,
  "originRequestId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "BackgroundPdfTask_status_leaseUntil_createdAt_idx"
  ON "core"."BackgroundPdfTask"("status", "leaseUntil", "createdAt");
CREATE INDEX IF NOT EXISTS "BackgroundPdfTask_requestedBy_createdAt_idx"
  ON "core"."BackgroundPdfTask"("requestedBy", "createdAt");
ALTER TABLE "core"."BackgroundPdfTask" OWNER TO "core_owner";
REVOKE ALL ON "core"."BackgroundPdfTask" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "core"."BackgroundPdfTask" TO "core_user";

COMMIT;
