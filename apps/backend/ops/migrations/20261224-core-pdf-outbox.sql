BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Expand only: the owning Core transaction records task and transport intent.
-- Existing app financial outboxes, data and runtime roles remain untouched.
CREATE TABLE IF NOT EXISTS "core"."outbox_events" (
  "eventId" TEXT PRIMARY KEY,
  "sourceModule" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "contractVersion" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "contentHash" TEXT NOT NULL,
  "recordId" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "aggregateId" TEXT,
  "streamId" TEXT,
  "revision" BIGINT,
  "originRequestId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "leaseToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deliveredAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  CONSTRAINT "core_outbox_task_fk" FOREIGN KEY ("recordId")
    REFERENCES "core"."BackgroundPdfTask"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "core_outbox_request_key"
  ON "core"."outbox_events"("sourceModule", "channel", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "core_outbox_pending_idx"
  ON "core"."outbox_events"("status", "nextAttemptAt", "createdAt");
CREATE INDEX IF NOT EXISTS "core_outbox_destination_idx"
  ON "core"."outbox_events"("channel", "target", "status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "core_outbox_task_idx"
  ON "core"."outbox_events"("recordId");
ALTER TABLE "core"."outbox_events" OWNER TO "core_owner";
REVOKE ALL ON "core"."outbox_events" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "core"."outbox_events" TO "core_user";

COMMIT;
