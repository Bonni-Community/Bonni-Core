import path from 'node:path';
import { pathToFileURL } from 'node:url';

const q = name => '"' + name.replaceAll('"', '""') + '"';
function fail(code) { throw Object.assign(new Error(code), { code }); }

/** Supported boundary: one stopped, lease-managed local Core. Unknown database
 * sessions and unknown process/IPC versions are not treated as quiescent.
 * Existing application roles receive no extra privilege through this port. */
export async function upgradeFinanceDatabase({ backendRoot, routing, migrations, historyInventory, applyMigrations, assertStopped, scope,
  runner: suppliedRunner, mirror: suppliedMirror, pg: suppliedPg, logger = console }) {
  if (scope !== 'local-single-core' || typeof assertStopped !== 'function') fail('FINANCE_UPGRADE_LOCAL_SINGLE_CORE_REQUIRED');
  await assertStopped();
  const runner = suppliedRunner || await import(pathToFileURL(path.join(backendRoot, 'scripts/database/run-ops-migrations.mjs')).href);
  const mirror = suppliedMirror || await import(pathToFileURL(path.join(backendRoot, 'dist/core/database/mirror-journal.js')).href);
  const pg = suppliedPg || (await import('pg')).default;
  for (const name of ['planOpsMigrationTargets', 'preflightOpsMigrationsTarget', 'applyOpsMigrationsInTransaction', 'databaseExists']) {
    if (typeof runner[name] !== 'function') fail('FINANCE_UPGRADE_RUNNER_UNSUPPORTED');
  }
  if (runner.OPS_MIGRATION_PLAN_VERSION !== 'bonni.ops-migration-plan/v1' || typeof runner.snapshotOpsMigrationPlan !== 'function') {
    fail('FINANCE_UPGRADE_RUNNER_UNSUPPORTED');
  }
  const plan = runner.snapshotOpsMigrationPlan({ migrations, historyInventory, applyMigrations });
  for (const name of ['installMirrorJournal', 'assertMirrorJournalSignatures', 'drainMirrorJournal']) {
    if (typeof mirror[name] !== 'function') fail('FINANCE_UPGRADE_MIRROR_UNSUPPORTED');
  }
  let effective = { ...routing };
  if (effective.verifyRedundantDatabaseFromStoredSetting) {
    const [primary] = runner.planOpsMigrationTargets(effective);
    effective.redundantDatabaseUrl = await runner.resolveStoredRedundantDatabaseUrl({
      primaryConnectionString: primary.connectionString, candidateRedundantDatabaseUrl: effective.redundantDatabaseUrl,
    });
    effective.includeCanonicalRedundantIfExists = !effective.redundantDatabaseUrl;
  }
  const planned = runner.planOpsMigrationTargets(effective);
  const targets = [planned[0]];
  if (planned[1]?.required || (planned[1] && await runner.databaseExists({
    connectionString: planned[0].connectionString, database: planned[1].database,
  }))) targets.push(planned[1]);
  // Both historical chains are checked before either database is changed.
  for (const target of targets) await runner.preflightOpsMigrationsTarget({ target, ...plan });
  const clients = [];
  const open = new Set();
  const committed = new Set();
  async function noOtherSessions() {
    for (let index = 0; index < clients.length; index++) {
      const result = await clients[index].query(`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()`);
      if (result.rows[0]?.count !== 0) fail('FINANCE_UPGRADE_UNKNOWN_DATABASE_SESSION');
    }
  }
  async function pending(client) {
    const exists = await client.query("SELECT to_regclass('core_mirror.batch') IS NOT NULL AS present");
    if (!exists.rows[0]?.present) return null;
    const result = await client.query('SELECT count(*)::int AS count FROM core_mirror.batch');
    return result.rows[0]?.count;
  }
  try {
    for (const target of targets) {
      const client = new pg.Client({ connectionString: target.connectionString, connectionTimeoutMillis: 5_000 });
      clients.push(client); await client.connect();
    }
    await noOtherSessions();
    if (clients.length === 2) {
      const counts = await Promise.all(clients.map(pending));
      if (counts.some(count => count === null) && !counts.every(count => count === null)) fail('FINANCE_UPGRADE_MIRROR_SETUP_INCOMPLETE');
      if (counts.every(count => count > 0)) fail('DATABASE_MIRROR_DIVERGENT_WRITERS');
      const sourceIndex = counts[1] > 0 ? 1 : 0;
      if (counts[sourceIndex] > 0) {
        // The two maintenance sessions already belong to this stopped upgrade.
        // Reuse them through the mirror's lease interface; ending extra pools
        // does not prove that their PostgreSQL backends have already exited.
        const connections = clients.map(client => {
          let leased = false;
          return { async connect() {
            if (leased) fail('FINANCE_UPGRADE_MIRROR_CONNECTION_BUSY');
            leased = true;
            return { query: (...args) => client.query(...args), release() { leased = false; } };
          } };
        });
        const result = await mirror.drainMirrorJournal(connections[sourceIndex], connections[1 - sourceIndex], 'core', 1_000);
        if (result.error || result.pending !== 0) fail('FINANCE_UPGRADE_MIRROR_DRAIN_INCOMPLETE');
      }
    } else if ((await pending(clients[0])) > 0) fail('FINANCE_UPGRADE_MIRROR_TARGET_REQUIRED');
    await assertStopped();
    await noOtherSessions();
    for (const client of clients) {
      await client.query('BEGIN'); open.add(client);
      await client.query("SET LOCAL lock_timeout='1s'");
      await client.query("SET LOCAL statement_timeout='120s'");
      const tables = await client.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='core' AND c.relkind IN ('r','p') ORDER BY c.relname`);
      if (!tables.rows.length) fail('FINANCE_UPGRADE_CORE_SCHEMA_MISSING');
      await client.query('LOCK TABLE ' + tables.rows.map(row => 'core.' + q(row.name)).join(',') + ' IN ACCESS EXCLUSIVE MODE');
    }
    // Recheck the drain after every old business transaction is excluded. A
    // race never causes old-signature row images to cross the schema window.
    await noOtherSessions();
    for (const client of clients) if ((await pending(client)) > 0) fail('FINANCE_UPGRADE_MIRROR_DRAIN_RACED');
    const results = [], signatures = [];
    for (let index = 0; index < clients.length; index++) {
      const client = clients[index];
      results.push({ role: targets[index].role, ...await runner.applyOpsMigrationsInTransaction({ client, target: targets[index], ...plan, logger }) });
      await mirror.installMirrorJournal(client, 'core', 'core_owner', 'core_user', { transaction: 'existing' });
      signatures.push(await mirror.assertMirrorJournalSignatures(client, 'core'));
      await client.query('RESET ROLE');
    }
    if (signatures.length === 2 && signatures[0] !== signatures[1]) fail('FINANCE_UPGRADE_MIRROR_SCHEMA_MISMATCH');
    // Reserve commits first, matching the ordinary expand migration runner.
    for (const client of [...clients].reverse()) {
      await client.query('COMMIT'); open.delete(client); committed.add(client);
    }
    for (let index = 0; index < clients.length; index++) {
      if (await mirror.assertMirrorJournalSignatures(clients[index], 'core') !== signatures[index]) fail('FINANCE_UPGRADE_CAPTURE_CHANGED');
    }
    // Session visibility is a conservative probe, not a CONNECT privilege fence.
    // This supported local mode relies on the existing single-Core process
    // lease; any observed outside participant keeps the durable module gate shut.
    await noOtherSessions();
    for (const client of clients) if ((await pending(client)) !== 0) fail('FINANCE_UPGRADE_POSTCOMMIT_WRITER_DETECTED');
    return { schema: 'bonni.finance-database-upgrade/v1', scope, captureReady: true, targets: results };
  } catch (error) {
    // A lost COMMIT response is deliberately ambiguous. The durable receiver
    // gate remains closed; retry rechecks the exact ledger and capture state.
    for (const client of open) await client.query('ROLLBACK').catch(() => undefined);
    if (committed.size) throw Object.assign(new Error('FINANCE_UPGRADE_PARTIAL_COMMIT'), { code: 'FINANCE_UPGRADE_PARTIAL_COMMIT', cause: error });
    throw error;
  } finally { await Promise.all(clients.map(client => client.end().catch(() => undefined))); }
}
