BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Append-only expansion for the two purchasing protocols owned by the new
-- Stueberl/Kontor runtimes. Keep the twenty existing protocol policies exact,
-- including the two temporary history protocols. Do not rewrite an applied
-- migration, event, attempt, timestamp, trigger, or existing function ACL.
-- CREATE OR REPLACE preserves the existing function identity and permissions.
CREATE OR REPLACE FUNCTION "core".finance_outbox_policy(protocol TEXT)
RETURNS TABLE ("sourceModule" TEXT, "sourceDomain" TEXT, "targetDomain" TEXT, durable BOOLEAN)
LANGUAGE SQL IMMUTABLE SET search_path = pg_catalog AS $fn$
  SELECT p.source_module,p.source_domain,p.target_domain,p.durable FROM (VALUES
    ('bonni.finance.kontor.purchasing.requested/v1','app.stueberlapp','stueberl','kontor',true),
    ('bonni.finance.stueberl.purchasing.updated/v1','app.kontorapp','kontor','stueberl',true),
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

COMMIT;
