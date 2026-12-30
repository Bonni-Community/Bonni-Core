BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Expand only. App-owned financial outboxes/inboxes and the PDF transport's
-- existing table/FK remain in their original schemas and connections.
ALTER TABLE "core"."DomainMessage" ADD COLUMN IF NOT EXISTS "originRequestId" TEXT;

CREATE TABLE IF NOT EXISTS "core"."finance_outbox_events" (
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
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
  "deliveredAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  CONSTRAINT "core_finance_outbox_message_fk" FOREIGN KEY ("recordId")
    REFERENCES "core"."DomainMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "core_finance_outbox_message_key" ON "core"."finance_outbox_events"("recordId");
CREATE UNIQUE INDEX IF NOT EXISTS "core_finance_outbox_request_key" ON "core"."finance_outbox_events"("sourceModule", "channel", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "core_finance_outbox_pending_idx" ON "core"."finance_outbox_events"("status", "nextAttemptAt", "createdAt");
CREATE INDEX IF NOT EXISTS "core_finance_outbox_destination_idx" ON "core"."finance_outbox_events"("channel", "target", "status", "nextAttemptAt");

CREATE TABLE IF NOT EXISTS "core"."finance_outbox_attempts" (
  "id" UUID PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  "leaseToken" TEXT NOT NULL,
  "attemptNumber" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'CLAIMED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
  "finishedAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "messageAttemptId" TEXT,
  CONSTRAINT "core_finance_outbox_attempt_event_fk" FOREIGN KEY ("eventId")
    REFERENCES "core"."finance_outbox_events"("eventId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "core_finance_outbox_message_attempt_fk" FOREIGN KEY ("messageAttemptId")
    REFERENCES "core"."DomainMessageAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "core_finance_outbox_attempt_identity_check" CHECK ("id"::text <> "leaseToken"),
  CONSTRAINT "core_finance_outbox_attempt_number_check" CHECK ("attemptNumber" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "core_finance_outbox_attempt_lease_key" ON "core"."finance_outbox_attempts"("leaseToken");
CREATE UNIQUE INDEX IF NOT EXISTS "core_finance_outbox_attempt_number_key" ON "core"."finance_outbox_attempts"("eventId", "attemptNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "core_finance_outbox_message_attempt_key" ON "core"."finance_outbox_attempts"("messageAttemptId");
CREATE INDEX IF NOT EXISTS "core_finance_outbox_attempt_status_idx" ON "core"."finance_outbox_attempts"("status", "createdAt");
-- Prisma DateTime is TIMESTAMP WITHOUT TIME ZONE and carries UTC components.
-- Repair future defaults even after PrismaPush, without shifting old rows.
ALTER TABLE "core"."DomainMessage"
  ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
  ALTER COLUMN "updatedAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
ALTER TABLE "core"."DomainMessageAttempt"
  ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
ALTER TABLE "core"."finance_outbox_events"
  ALTER COLUMN "nextAttemptAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
  ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
ALTER TABLE "core"."finance_outbox_attempts"
  ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');

-- Prisma may have expanded the tables before the SQL bridge is installed.
-- Add SQL-only checks without scanning or rewriting historical attempts.
DO $checks$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='core.finance_outbox_attempts'::regclass AND conname='core_finance_outbox_attempt_identity_check') THEN
    ALTER TABLE "core"."finance_outbox_attempts" ADD CONSTRAINT "core_finance_outbox_attempt_identity_check" CHECK ("id"::text<>"leaseToken") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='core.finance_outbox_attempts'::regclass AND conname='core_finance_outbox_attempt_number_check') THEN
    ALTER TABLE "core"."finance_outbox_attempts" ADD CONSTRAINT "core_finance_outbox_attempt_number_check" CHECK ("attemptNumber">0) NOT VALID;
  END IF;
END;
$checks$;

-- Exact existing protocol ownership. POS and Jeld are different module IDs
-- sharing the pos data domain; no authority is inferred from a name prefix.
CREATE OR REPLACE FUNCTION "core".finance_outbox_policy(protocol TEXT)
RETURNS TABLE ("sourceModule" TEXT, "sourceDomain" TEXT, "targetDomain" TEXT, durable BOOLEAN)
LANGUAGE SQL IMMUTABLE SET search_path = pg_catalog AS $fn$
  SELECT p.source_module,p.source_domain,p.target_domain,p.durable FROM (VALUES
    ('bonni.finance.kontor.hocket-hospitality.reported/v1','app.hocketapp','hocket','kontor',true),
    ('bonni.finance.hocket.hospitality.received/v1','app.kontorapp','kontor','hocket',true),
    ('bonni.finance.kontor.account-operation.requested/v1','app.stueberlapp','stueberl','kontor',true),
    ('bonni.finance.stueberl.account-operation.updated/v1','app.kontorapp','kontor','stueberl',true),
    ('bonni.finance.stueberl.settlement.updated/v2','app.kontorapp','kontor','stueberl',true),
    ('bonni.finance.stueberl.history.requested/v1','app.kontorapp','kontor','stueberl',false),
    ('bonni.finance.kontor.history.page/v1','app.stueberlapp','stueberl','kontor',false),
    ('bonni.finance.kontor.receivable.requested/v2','app.stueberlapp','stueberl','kontor',true),
    ('bonni.finance.pos.cash-transfer.requested/v1','app.stueberlapp','stueberl','pos',true),
    ('bonni.finance.stueberl.cash-transfer.completed/v1','app.posapp','pos','stueberl',true),
    ('bonni.finance.stueberl.accounting.completed/v1','app.posapp','pos','stueberl',true),
    ('bonni.finance.kontor.invoice.requested/v1','app.posapp','pos','kontor',true),
    ('bonni.finance.pos.invoice.completed/v1','app.kontorapp','kontor','pos',true),
    ('bonni.finance.kontor.subledger.reported/v1','app.posapp','pos','kontor',true),
    ('bonni.finance.kontor.receivable.requested/v1','app.stueberlapp','stueberl','kontor',true),
    ('bonni.finance.kontor.cash-payment.reported/v1','app.stueberlapp','stueberl','kontor',true),
    ('bonni.finance.kontor.card-payment.reported/v1','app.jeldapp','pos','kontor',true),
    ('bonni.finance.stueberl.settlement.updated/v1','app.kontorapp','kontor','stueberl',true),
    ('bonni.finance.kontor.hocket-settlement.released/v1','app.hocketapp','hocket','kontor',true),
    ('bonni.finance.hocket.settlement.updated/v1','app.kontorapp','kontor','hocket',true)
  ) AS p(protocol,source_module,source_domain,target_domain,durable) WHERE p.protocol=$1;
$fn$;

CREATE OR REPLACE FUNCTION "core".ensure_finance_outbox_message(message_id TEXT, rearm BOOLEAN DEFAULT false)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE m "core"."DomainMessage"%ROWTYPE; p RECORD; inserted INTEGER;
BEGIN
  SELECT * INTO m FROM "core"."DomainMessage" WHERE id=message_id;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO p FROM "core".finance_outbox_policy(m.protocol);
  IF NOT FOUND OR p."sourceDomain"<>m."sourceDomain" OR p."targetDomain"<>m."targetDomain"
    OR m.status::text NOT IN ('PENDING','FAILED','DELIVERING') OR m."payloadCiphertext" IS NULL
    OR (NOT p.durable AND m."expiresAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
    OR (NOT p.durable AND m.status::text='FAILED' AND m."lastErrorCode"='DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED')
  THEN RETURN false; END IF;
  INSERT INTO "core"."finance_outbox_events" ("eventId","sourceModule",channel,target,"contractVersion",
    "idempotencyKey","contentHash","recordId",domain,"aggregateId","originRequestId",status,"nextAttemptAt","createdAt")
  VALUES (m.id,p."sourceModule",'FINANCE_SYNC',m.protocol,'bonni.domain-messages/v1',m."idempotencyKey",
    m."payloadHash",m.id,'core',m."sourceRecordId",m."originRequestId",
    CASE WHEN m.status::text IN ('FAILED','DELIVERING') THEN 'RETRY' ELSE 'PENDING' END,
    CASE WHEN m.status::text='DELIVERING' THEN GREATEST((CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),m."updatedAt"+INTERVAL '5 minutes')
      WHEN m.status::text='FAILED' THEN GREATEST((CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),COALESCE(m."failedAt",m."updatedAt")+INTERVAL '30 seconds')
      ELSE (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') END,m."createdAt") ON CONFLICT ("recordId") DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  IF EXISTS (SELECT 1 FROM "core"."finance_outbox_events" e WHERE e."recordId"=m.id AND
    (e."eventId"<>m.id OR e."sourceModule"<>p."sourceModule" OR e.channel<>'FINANCE_SYNC' OR e.target<>m.protocol
      OR e."contractVersion"<>'bonni.domain-messages/v1' OR e."idempotencyKey"<>m."idempotencyKey"
      OR e."contentHash"<>m."payloadHash" OR e.domain<>'core' OR e."aggregateId" IS DISTINCT FROM m."sourceRecordId"))
  THEN RAISE EXCEPTION 'FINANCE_OUTBOX_IDEMPOTENCY_CONFLICT' USING ERRCODE='23505'; END IF;
  IF rearm AND m.status::text='PENDING' THEN
    UPDATE "core"."finance_outbox_events" SET status='PENDING',"nextAttemptAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
      "deliveredAt"=NULL,"lastErrorCode"=NULL,"leaseToken"=NULL,"leaseUntil"=NULL
    WHERE "recordId"=m.id AND status IN ('DELIVERED','REJECTED');
  END IF;
  RETURN inserted=1;
END;
$fn$;

CREATE OR REPLACE FUNCTION "core".capture_finance_outbox_message()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  -- The source journal already contains the transport row. Deriving it again
  -- on mirror replay could change timestamps and create a second writer.
  IF current_setting('bonni.mirror_apply',true)='on' THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN PERFORM "core".ensure_finance_outbox_message(NEW.id,false);
  ELSIF NEW.status::text='PENDING' AND OLD.status::text IN ('FAILED','EXPIRED') AND EXISTS (
    SELECT 1 FROM "core".finance_outbox_policy(NEW.protocol) p WHERE p.durable
      OR (OLD.status::text='FAILED' AND OLD."lastErrorCode" IS DISTINCT FROM 'DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED')) THEN
    PERFORM "core".ensure_finance_outbox_message(NEW.id,true);
  END IF;
  RETURN NEW;
END;
$fn$;
-- Run after zz_bonni_mirror_capture so the parent message precedes its FK
-- child in the same journal batch. Names order PostgreSQL row triggers.
DROP TRIGGER IF EXISTS zzz_bonni_finance_outbox ON "core"."DomainMessage";
CREATE TRIGGER zzz_bonni_finance_outbox AFTER INSERT OR UPDATE OF status ON "core"."DomainMessage"
  FOR EACH ROW EXECUTE FUNCTION "core".capture_finance_outbox_message();

-- No historical scan runs as DDL. Each caller supplies a separate transaction
-- with SET LOCAL statement_timeout='1s' and lock_timeout='1s' BEFORE this call.
CREATE OR REPLACE FUNCTION "core".backfill_finance_outbox_events(batch_size INTEGER DEFAULT 1000)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE candidate RECORD; inserted INTEGER:=0;
BEGIN
  FOR candidate IN SELECT m.id FROM "core"."DomainMessage" m
    JOIN LATERAL "core".finance_outbox_policy(m.protocol) p ON p."sourceDomain"=m."sourceDomain" AND p."targetDomain"=m."targetDomain"
    WHERE m.status::text IN ('PENDING','FAILED','DELIVERING') AND m."payloadCiphertext" IS NOT NULL
      AND (p.durable OR m."expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
      AND (p.durable OR m.status::text<>'FAILED' OR m."lastErrorCode" IS DISTINCT FROM 'DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED')
      AND NOT EXISTS (SELECT 1 FROM "core"."finance_outbox_events" e WHERE e."recordId"=m.id)
    ORDER BY m.id LIMIT GREATEST(1,LEAST(COALESCE(batch_size,1000),1000)) FOR UPDATE OF m SKIP LOCKED
  LOOP
    IF "core".ensure_finance_outbox_message(candidate.id,false) THEN inserted:=inserted+1; END IF;
  END LOOP;
  RETURN inserted;
END;
$fn$;

ALTER TABLE "core"."finance_outbox_events" OWNER TO "core_owner";
ALTER TABLE "core"."finance_outbox_attempts" OWNER TO "core_owner";
ALTER FUNCTION "core".finance_outbox_policy(TEXT) OWNER TO "core_owner";
ALTER FUNCTION "core".ensure_finance_outbox_message(TEXT,BOOLEAN) OWNER TO "core_owner";
ALTER FUNCTION "core".capture_finance_outbox_message() OWNER TO "core_owner";
ALTER FUNCTION "core".backfill_finance_outbox_events(INTEGER) OWNER TO "core_owner";
REVOKE ALL ON "core"."finance_outbox_events", "core"."finance_outbox_attempts" FROM PUBLIC;
REVOKE ALL ON FUNCTION "core".finance_outbox_policy(TEXT), "core".ensure_finance_outbox_message(TEXT,BOOLEAN),
  "core".capture_finance_outbox_message(), "core".backfill_finance_outbox_events(INTEGER) FROM PUBLIC;
-- Installer default privileges must not leak these private journals/functions
-- to an app role. Only the owning Core runtime gets explicit permissions.
DO $acl$
DECLARE item RECORD;
BEGIN
  FOR item IN SELECT c.relname,r.rolname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
    JOIN pg_roles r ON r.oid=a.grantee WHERE n.nspname='core'
      AND c.relname IN ('finance_outbox_events','finance_outbox_attempts')
      AND a.grantee<>c.relowner AND r.rolname<>'core_user'
  LOOP EXECUTE format('REVOKE ALL ON TABLE core.%I FROM %I',item.relname,item.rolname); END LOOP;
  FOR item IN SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS args,r.rolname
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
    JOIN pg_roles r ON r.oid=a.grantee WHERE n.nspname='core'
      AND p.proname IN ('finance_outbox_policy','ensure_finance_outbox_message','capture_finance_outbox_message','backfill_finance_outbox_events')
      AND a.grantee<>p.proowner AND r.rolname<>'core_user'
  LOOP EXECUTE format('REVOKE ALL ON FUNCTION core.%I(%s) FROM %I',item.proname,item.args,item.rolname); END LOOP;
END;
$acl$;
GRANT SELECT,INSERT,UPDATE,DELETE ON "core"."finance_outbox_events", "core"."finance_outbox_attempts" TO "core_user";
GRANT EXECUTE ON FUNCTION "core".finance_outbox_policy(TEXT), "core".ensure_finance_outbox_message(TEXT,BOOLEAN),
  "core".backfill_finance_outbox_events(INTEGER) TO "core_user";

COMMIT;
