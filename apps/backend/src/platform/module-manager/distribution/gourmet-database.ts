import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { env } from '../../../core/config/env.js';
import { getActiveDatabaseRole } from '../../../core/database/database-context.js';
import { getDatabaseRoutingStatus, getDatabaseTargetConnectionString, getDatabaseWriteOrder } from '../../../core/database/database-routing.js';
import { appendGourmetRouting, getDataDomainConnectionString, getDataDomainRoutingStatus } from '../../../core/database/data-domain-routing.js';
import { dataDomains } from '../../../core/database/data-domains.js';
import { identifier, installMirrorJournal } from '../../../core/database/mirror-journal.js';
import { normalizePrismaConnectionString } from '../../../core/database/prisma.js';

type Target = 'normal' | 'redundant' | 'local';
type Routes = Partial<Record<Target, string>>;

function targets(): Target[] {
  if (getActiveDatabaseRole() === 'local') return ['local'];
  getDatabaseWriteOrder(); // Honor maintenance locks before preparing either database.
  const status=getDatabaseRoutingStatus();
  return (['normal','redundant'] as const).filter(key => status.configured[key]);
}

function adminUrl(target: Target) {
  const local = target === 'local';
  const base = new URL(local ? env.LOCAL_DATABASE_URL || '' : env.DATABASE_URL);
  const targetUrl = new URL(local ? base : getDatabaseTargetConnectionString(target));
  const name = decodeURIComponent(targetUrl.pathname.slice(1));
  if (!['postgresql:', 'postgres:'].includes(base.protocol) ||
      !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name) ||
      targetUrl.hostname !== base.hostname || (targetUrl.port||'5432') !== (base.port||'5432') ||
      targetUrl.pathname !== base.pathname + (target === 'redundant' ? '_redundant' : '')) {
    throw new Error('GOURMET_ISOLATED_ROUTING_SETUP_REQUIRED');
  }
  base.pathname = targetUrl.pathname;
  base.searchParams.set('schema','gourmet');
  return base;
}

const connect = (url:URL) => new pg.Client({
  connectionString:normalizePrismaConnectionString(url.toString()),connectionTimeoutMillis:15000
});

// Only a verified first installation may create a missing isolated role.
// Existing accounts and settings are never adopted or rotated implicitly.
async function provision(targets: Target[], tables: string[]) {
  const urls = targets.map(adminUrl);
  const admin = connect(urls[0]);
  try {
    await admin.connect();
    await admin.query('BEGIN');
    await admin.query("SET LOCAL lock_timeout='10s'");
    await admin.query('SELECT pg_advisory_xact_lock($1)',[8_410_241_102]);
    const status = getDataDomainRoutingStatus();
    if (status.lastError || (['normal','redundant','local'] as const).some(role=>status.configured.gourmet[role]))
      throw new Error('GOURMET_ISOLATED_ROUTING_SETUP_REQUIRED');
    if ((await admin.query("SELECT 1 FROM pg_roles WHERE rolname IN ('gourmet_user','gourmet_owner')")).rowCount)
      throw new Error('GOURMET_EXISTING_ROLES_REQUIRE_ROUTING');
    for (const url of urls) {
      const probe = connect(url);
      try {
        await probe.connect();
        const occupied = await probe.query(`SELECT 1 FROM pg_namespace
          WHERE nspname IN ('gourmet','gourmet_mirror')
          UNION ALL SELECT 1 FROM pg_class WHERE relnamespace=to_regnamespace('public')
          AND relname=ANY($1::text[])`, [tables]);
        if (occupied.rowCount) throw new Error('GOURMET_EXISTING_SCHEMA_REQUIRES_ROUTING');
      } finally { await probe.end(); }
    }
    const password = randomBytes(36).toString('hex');
    await admin.query('CREATE ROLE gourmet_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT');
    await admin.query("CREATE ROLE gourmet_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '"+password+"'");
    await admin.query('GRANT gourmet_owner TO CURRENT_USER');
    const routes: Routes = {};
    for (const [i,url] of urls.entries()) {
      const db = identifier(decodeURIComponent(url.pathname.slice(1)));
      await admin.query('GRANT CONNECT ON DATABASE '+db+' TO gourmet_user');
      await admin.query('ALTER ROLE gourmet_user IN DATABASE '+db+' SET search_path TO gourmet');
      url.username = 'gourmet_user';
      url.password = password;
      routes[targets[i]] = url.toString();
    }
    await appendGourmetRouting(routes, async () => {await admin.query('COMMIT');});
  } catch (error) {
    await admin.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { await admin.end(); }
}

export async function migrateGourmetDatabase(migration: any, upgrade: any, install: boolean) {
  const selected = targets();
  const status = getDataDomainRoutingStatus();
  if (!selected.length || status.lastError) throw new Error('GOURMET_DATABASE_ROUTING_REQUIRED');
  const tables = migration.contract.tables.map((table:{name:string})=>table.name);
  if (!(['normal','redundant','local'] as const).some(role=>status.configured.gourmet[role]) && install)
    await provision(selected, tables);
  // Never run the module with admin credentials, even when routing is missing.
  const routes = selected.map(target => {
    const runtime = new URL(getDataDomainConnectionString('gourmet',target,''));
    const admin = adminUrl(target);
    if (runtime.username !== 'gourmet_user' || runtime.searchParams.get('schema') !== 'gourmet' ||
        runtime.hostname !== admin.hostname || (runtime.port||'5432') !== (admin.port||'5432') ||
        runtime.pathname !== admin.pathname) throw new Error('GOURMET_ISOLATED_ROUTING_SETUP_REQUIRED');
    return { runtime, admin };
  });
  for (const { runtime, admin } of routes.reverse()) {
    const client = connect(admin);
    try {
      await client.connect();
      const result = await upgrade.upgradeAppSchema(client,migration);
      if (routes.length > 1 && (result.applied || install))
        await installMirrorJournal(client,'gourmet','gourmet_owner','gourmet_user');
    } finally { await client.end(); }
    const probe = connect(runtime);
    try {
      await probe.connect();
      const access = await probe.query(`SELECT current_user='gourmet_user' AND current_schema()='gourmet'
        AND NOT has_schema_privilege('gourmet','CREATE')
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolcreaterole OR rolcreatedb))
        AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname=ANY($2::text[]) AND has_schema_privilege(oid,'USAGE'))
        AND (SELECT bool_and(has_table_privilege('gourmet.'||quote_ident(t), 'SELECT')
              AND has_table_privilege('gourmet.'||quote_ident(t), 'INSERT')
              AND has_table_privilege('gourmet.'||quote_ident(t), 'UPDATE')
              AND has_table_privilege('gourmet.'||quote_ident(t), 'DELETE'))
             FROM unnest($1::text[]) AS names(t)) AS ok`,
        [tables, dataDomains.filter(name=>name!=='gourmet')]);
      if (!access.rows[0]?.ok) throw new Error('GOURMET_DATABASE_ISOLATION_REQUIRED');
    } finally { await probe.end(); }
  }
}
