import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import * as mirror from '../apps/backend/src/core/database/mirror-journal.ts';
import { upgradeFinanceDatabase } from '../apps/backend/scripts/setup/finance-upgrade-database.mjs';
import { financeMigrationCandidate } from './fixtures/finance-upgrade-candidate.ts';

const runner = await import(new URL('../apps/backend/scripts/database/run-ops-migrations.mjs', import.meta.url).href);
const migrations = (await runner.loadOpsMigrations()).filter((migration: { name: string }) => migration.name === '20261224-core-finance-outbox.sql');
const password = randomBytes(24).toString('hex');
let root: string, port: number, postgres: EmbeddedPostgres, sequence = 0;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'finance-upgrade-pg-'));
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port; await new Promise<void>(resolve => server.close(() => resolve()));
  postgres = new EmbeddedPostgres({ databaseDir: path.join(root, 'pg'), user: 'upgrade_admin', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('upgrade_control');
  const db = await connect('upgrade_control');
  try { await db.query('CREATE ROLE core_owner NOLOGIN; CREATE ROLE core_user NOLOGIN'); } finally { await db.end(); }
});
after(async () => { await postgres?.stop().catch(() => undefined); if (root) await rm(root, { recursive: true, force: true }); });
const url = (database: string) => `postgresql://upgrade_admin:${password}@127.0.0.1:${port}/${database}`;
async function connect(database: string) { const client = new pg.Client({ connectionString: url(database) }); await client.connect(); return client; }
async function pair() {
  const names = ['upgrade_source_' + ++sequence, 'upgrade_reserve_' + sequence];
  for (const name of names) {
    await postgres.createDatabase(name); const client = await connect(name);
    try {
      await client.query(`CREATE SCHEMA core AUTHORIZATION core_owner; GRANT USAGE ON SCHEMA core TO core_user;
        CREATE TYPE core."DomainMessageStatus" AS ENUM ('PENDING','DELIVERING','DELIVERED','REJECTED','FAILED','EXPIRED');
        CREATE TABLE core."DomainMessage" (id TEXT PRIMARY KEY,"correlationId" TEXT NOT NULL,"idempotencyKey" TEXT UNIQUE NOT NULL,
          protocol TEXT NOT NULL,"sourceDomain" TEXT NOT NULL,"targetDomain" TEXT NOT NULL,"sourceRecordId" TEXT,"targetRecordId" TEXT,
          "payloadCiphertext" TEXT,"payloadHash" TEXT NOT NULL,status core."DomainMessageStatus" NOT NULL DEFAULT 'PENDING',
          "initiatedByAccountId" TEXT,"expiresAt" TIMESTAMP(3) NOT NULL,"deliveredAt" TIMESTAMP(3),"rejectedAt" TIMESTAMP(3),
          "failedAt" TIMESTAMP(3),"lastErrorCode" TEXT,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE core."DomainMessageAttempt" (id TEXT PRIMARY KEY,"messageId" TEXT NOT NULL REFERENCES core."DomainMessage"(id) ON DELETE CASCADE,
          "attemptNumber" INTEGER NOT NULL,decision TEXT NOT NULL,"resultCode" TEXT,"resultHash" TEXT,"remoteIdentity" TEXT,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE("messageId","attemptNumber"));
        CREATE TABLE core."BackgroundPdfTask" (id TEXT PRIMARY KEY);
        CREATE TABLE core.outbox_events ("eventId" TEXT PRIMARY KEY,"recordId" TEXT NOT NULL REFERENCES core."BackgroundPdfTask"(id));
        ALTER TABLE core."DomainMessage" OWNER TO core_owner; ALTER TABLE core."DomainMessageAttempt" OWNER TO core_owner;
        ALTER TABLE core."BackgroundPdfTask" OWNER TO core_owner; ALTER TABLE core.outbox_events OWNER TO core_owner;
        GRANT SELECT,INSERT,UPDATE,DELETE ON core."DomainMessage",core."DomainMessageAttempt" TO core_user;`);
      await mirror.installMirrorJournal(client, 'core', 'core_owner', 'core_user');
    } finally { await client.end(); }
  }
  const options = { backendRoot: '', routing: { databaseUrl: url(names[0]!), redundantDatabaseUrl: url(names[1]!) },
    migrations, assertStopped: async () => {}, scope: 'local-single-core' as const, runner, mirror, pg, logger: { info() {} } };
  return { names, options };
}
async function inspect(name: string) {
  const client = await connect(name);
  try { return (await client.query(`SELECT to_regclass('core.finance_outbox_events') IS NOT NULL AS expanded,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='core' AND table_name='DomainMessage' AND column_name='originRequestId') AS origin`)).rows[0]; }
  finally { await client.end(); }
}
async function publish(client: pg.Client, id: string) {
  await client.query(`INSERT INTO core."DomainMessage"(id,"correlationId","idempotencyKey",protocol,"sourceDomain","targetDomain","sourceRecordId","payloadCiphertext","payloadHash","expiresAt")
    VALUES($1,$1,$1,'bonni.finance.kontor.receivable.requested/v2','stueberl','kontor',$1,'opaque-synthetic-ciphertext',$2,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+interval '1 day')`, [id, 'a'.repeat(64)]);
}

test('real candidate probe applies only declared Finance SQL although its full package contains incompatible undeclared app bridges', async () => {
  const f = await pair(), packaged = await financeMigrationCandidate(root);
  const bridge = packaged.allMigrations.find(migration => migration.name === '20260901-hocket-kontor-settlement-bridge.sql');
  assert.ok(bridge);
  const databaseUrl = url(f.names[0]!), target = { database: f.names[0], connectionString: databaseUrl, role: 'primary' };
  // The actual isolated base intentionally has no Hocket/Kontor schemas or
  // roles. Applying the unchanged bridge is correctly forbidden by its SQL.
  await assert.rejects(runner.applyOpsMigrationsToTarget({ target, migrations: [bridge], logger: {} }), /BONNI_OPS_HOCKET_KONTOR_BRIDGE_BASE_CONTRACT_INVALID/);
  const selected = await packaged.supervisor.loadVerifiedCandidateOpsMigrationSet(packaged.candidate, packaged.compatibility);
  assert.deepEqual(selected.map((migration: { name: string }) => migration.name), ['20261224-core-finance-outbox.sql']);
  const clone = { candidateDatabaseUrl: databaseUrl, candidateEnvironment: { DATABASE_URL: databaseUrl } };
  const result = await packaged.supervisor.migrateLocalRunCandidateDatabase({}, packaged.candidate, clone, packaged.compatibility);
  assert.equal(result[0].applied, 1);
  const client = await connect(f.names[0]!);
  try {
    assert.deepEqual((await client.query('SELECT name FROM bonni_ops."_BonniOpsMigration" ORDER BY name')).rows, [{ name: '20261224-core-finance-outbox.sql' }]);
    assert.equal((await client.query("SELECT to_regnamespace('hocket') IS NULL AND to_regnamespace('kontor') IS NULL AS isolated")).rows[0].isolated, true);
  } finally { await client.end(); }
});

test('genuine old Core history is verified while candidate and production apply only the signed Finance delta', async () => {
  const f = await pair(), packaged = await financeMigrationCandidate(root);
  const old = packaged.allMigrations.find(migration => migration.name === '20260729-generic-extension-keys.sql');
  assert.ok(old);
  const databaseUrl = url(f.names[0]!);
  // This is a genuine old runner application and ledger entry, not an inserted
  // success receipt. The original Core migration is safe on the isolated base.
  for (const name of f.names) assert.equal((await runner.applyOpsMigrationsToTarget({ target: { database: name, connectionString: url(name!), role: 'primary' }, migrations: [old], logger: {} })).applied, 1);
  const ledger = async (name: string) => {
    const client = await connect(name);
    try { return (await client.query('SELECT name,sha256,"appliedAt" FROM bonni_ops."_BonniOpsMigration" ORDER BY name')).rows; }
    finally { await client.end(); }
  };
  const oldLedger = await ledger(f.names[0]!);
  const clone = { candidateDatabaseUrl: databaseUrl, candidateEnvironment: { DATABASE_URL: databaseUrl } };
  assert.equal((await packaged.supervisor.migrateLocalRunCandidateDatabase({}, packaged.candidate, clone, packaged.compatibility))[0].applied, 1);
  assert.equal((await packaged.supervisor.migrateLocalRunCandidateDatabase({}, packaged.candidate, clone, packaged.compatibility))[0].applied, 0, 'a retried delta accepts its genuine noncontiguous historical inventory');
  const plan = await packaged.supervisor.loadVerifiedCandidateOpsMigrationPlan(packaged.candidate, packaged.compatibility);
  const options = { ...f.options, migrations: undefined, ...plan };
  assert.equal((await upgradeFinanceDatabase(options)).captureReady, true);
  assert.equal((await upgradeFinanceDatabase(options)).targets.every(target => target.applied === 0), true);
  for (const name of f.names) {
    assert.deepEqual(await inspect(name), { expanded: true, origin: true });
    const rows = await ledger(name!);
    assert.deepEqual(rows.map(row => row.name), [old.name, packaged.finance.name]);
    assert.equal(rows[0].sha256, old.sha256);
  }
  assert.deepEqual((await ledger(f.names[0]!))[0], oldLedger[0], 'the old genuine receipt is never rewritten or fabricated');
});

test('missing or changed genuine historical inventory blocks both delta ports before Finance mutation', async () => {
  const f = await pair(), packaged = await financeMigrationCandidate(root);
  const old = packaged.allMigrations.find(migration => migration.name === '20260729-generic-extension-keys.sql')!;
  for (const name of f.names) await runner.applyOpsMigrationsToTarget({ target: { database: name, connectionString: url(name!) }, migrations: [old], logger: {} });
  const sourceSql = old.sourceSql + '\n-- changed historical bytes\n';
  const changed = { ...old, sourceSql, sql: runner.normalizeMigrationSql(sourceSql), sha256: createHash('sha256').update(sourceSql).digest('hex') };
  for (const [historyInventory, code] of [
    [packaged.allMigrations.filter(migration => migration.name !== old.name), 'OPS_MIGRATION_FILE_MISSING'],
    [packaged.allMigrations.map(migration => migration.name === old.name ? changed : migration), 'OPS_MIGRATION_HASH_DRIFT'],
  ] as const) {
    const plan = { historyInventory, applyMigrations: [packaged.finance] };
    await assert.rejects(runner.runOpsMigrations({ databaseUrl: url(f.names[0]!), ...plan, logger: {} }), new RegExp(code));
    await assert.rejects(upgradeFinanceDatabase({ ...f.options, migrations: undefined, ...plan }), new RegExp(code));
    for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: false, origin: false });
  }
});

test('delta descriptors outside or unequal to the verified inventory fail before any connection or write', async () => {
  const f = await pair(), packaged = await financeMigrationCandidate(root);
  const sourceSql = packaged.finance.sourceSql + '\n-- changed apply bytes\n';
  const changed = { ...packaged.finance, sourceSql, sql: runner.normalizeMigrationSql(sourceSql), sha256: createHash('sha256').update(sourceSql).digest('hex') };
  for (const [historyInventory, applyMigrations, code] of [
    [packaged.allMigrations.filter(migration => migration.name !== packaged.finance.name), [packaged.finance], 'OPS_MIGRATION_APPLY_NOT_IN_INVENTORY'],
    [packaged.allMigrations, [changed], 'OPS_MIGRATION_APPLY_INVENTORY_MISMATCH'],
  ] as const) {
    let connected = false;
    await assert.rejects(runner.runOpsMigrations({ databaseUrl: url(f.names[0]!), historyInventory, applyMigrations, clientFactory: async () => { connected = true; throw Error('MUST_NOT_CONNECT'); } }), new RegExp(code));
    assert.equal(connected, false);
    await assert.rejects(upgradeFinanceDatabase({ ...f.options, migrations: undefined, historyInventory, applyMigrations }), new RegExp(code));
    for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: false, origin: false });
  }
});

test('a declared backdated gap still cannot be inserted before genuine already applied history', async () => {
  const f = await pair(), packaged = await financeMigrationCandidate(root);
  const old = packaged.allMigrations.find(migration => migration.name === '20260729-generic-extension-keys.sql')!;
  await runner.applyOpsMigrationsToTarget({ target: { database: f.names[0], connectionString: url(f.names[0]!) }, migrations: [old], logger: {} });
  const sourceSql = 'CREATE TABLE core.must_not_be_applied (id text);';
  const backdated = { name: '20260101-backdated-fixture.sql', sourceSql, sql: runner.normalizeMigrationSql(sourceSql), sha256: createHash('sha256').update(sourceSql).digest('hex') };
  await assert.rejects(runner.runOpsMigrations({ databaseUrl: url(f.names[0]!), historyInventory: [backdated, ...packaged.allMigrations], applyMigrations: [backdated], logger: {} }), /OPS_MIGRATION_LEDGER_NOT_PREFIX/);
  for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: false, origin: false });
});

test('legacy all-apply ports retain all-file execution, idempotency, exact hashes and strict prefix guards', async () => {
  const f = await pair();
  const descriptor = (name: string, sql: string) => ({ name, sql: runner.normalizeMigrationSql(sql), sourceSql: sql, sha256: createHash('sha256').update(sql).digest('hex') });
  const first = descriptor('20260101-first-fixture.sql', 'ALTER TABLE core."DomainMessage" ADD COLUMN "legacyFirst" text;');
  const second = descriptor('20260102-second-fixture.sql', 'ALTER TABLE core."DomainMessage" ADD COLUMN "legacySecond" text;');
  const all = [first, second];
  assert.equal((await runner.runOpsMigrations({ databaseUrl: url(f.names[0]!), migrations: all, logger: {} }))[0].applied, 2);
  assert.equal((await runner.runOpsMigrations({ databaseUrl: url(f.names[0]!), migrations: all, logger: {} }))[0].skipped, 2);
  await runner.applyOpsMigrationsToTarget({ target: { database: f.names[1], connectionString: url(f.names[1]!) }, migrations: [second], logger: {} });
  await assert.rejects(runner.runOpsMigrations({ databaseUrl: url(f.names[1]!), migrations: all, logger: {} }), /OPS_MIGRATION_LEDGER_NOT_PREFIX/);
  await assert.rejects(runner.runOpsMigrations({ databaseUrl: url(f.names[1]!), migrations: [first], logger: {} }), /OPS_MIGRATION_FILE_MISSING/);
  const drift = descriptor(second.name, second.sourceSql + '\n-- changed historical bytes\n');
  await assert.rejects(runner.runOpsMigrations({ databaseUrl: url(f.names[1]!), migrations: [first, drift], logger: {} }), /OPS_MIGRATION_HASH_DRIFT/);
  const client = await connect(f.names[1]!);
  try {
    assert.deepEqual((await client.query('SELECT name,sha256 FROM bonni_ops."_BonniOpsMigration" ORDER BY name')).rows, [{ name: second.name, sha256: second.sha256 }]);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema='core' AND table_name='DomainMessage' AND column_name='legacyFirst'")).rows[0].count, 0);
  } finally { await client.end(); }
});

test('real primary/reserve upgrade drains old signatures and captures old publishers atomically after both commits', async () => {
  const f = await pair();
  const source = await connect(f.names[0]!); await publish(source, 'before-upgrade'); await source.end();
  const result = await upgradeFinanceDatabase({ ...f.options, pg: { ...pg, Pool: class { constructor() { throw Error('UPGRADE_MUST_REUSE_OWN_MAINTENANCE_SESSIONS'); } } } });
  assert.equal(result.scope, 'local-single-core'); assert.equal(result.captureReady, true); assert.equal(result.targets.length, 2);
  for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: true, origin: true });
  const current = await connect(f.names[0]!);
  try {
    assert.equal((await current.query('SELECT count(*)::int AS n FROM core_mirror.batch')).rows[0].n, 0);
    await current.query('SET ROLE core_user'); await publish(current, 'after-upgrade');
    assert.equal((await current.query('SELECT count(*)::int AS n FROM core.finance_outbox_events')).rows[0].n, 1);
  } finally { await current.end(); }
  const pools = f.names.map(name => new pg.Pool({ connectionString: url(name) }));
  try { assert.deepEqual(await mirror.drainMirrorJournal(pools[0]!, pools[1]!, 'core'), { applied: 1, pending: 0, error: null }); }
  finally { await Promise.all(pools.map(pool => pool.end())); }
  const reserve = await connect(f.names[1]!);
  try { assert.equal((await reserve.query('SELECT count(*)::int AS n FROM core.finance_outbox_events')).rows[0].n, 1); assert.equal((await reserve.query('SELECT count(*)::int AS n FROM core."DomainMessage"')).rows[0].n, 2); }
  finally { await reserve.end(); }
  assert.equal((await upgradeFinanceDatabase(f.options)).targets.every(target => target.applied === 0), true);
});

test('unknown sessions, missing local scope and failed stop proof abort before the first schema mutation', async () => {
  const f = await pair(), unknown = await connect(f.names[0]!);
  try { await assert.rejects(upgradeFinanceDatabase(f.options), { code: 'FINANCE_UPGRADE_UNKNOWN_DATABASE_SESSION' }); }
  finally { await unknown.end(); }
  await assert.rejects(upgradeFinanceDatabase({ ...f.options, scope: 'remote' as 'local-single-core' }), { code: 'FINANCE_UPGRADE_LOCAL_SINGLE_CORE_REQUIRED' });
  await assert.rejects(upgradeFinanceDatabase({ ...f.options, assertStopped: async () => { throw Object.assign(new Error(), { code: 'STOP_UNCONFIRMED' }); } }), { code: 'STOP_UNCONFIRMED' });
  for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: false, origin: false });
});

test('a concurrent reader appearing at lock acquisition receives the unchanged one-second DDL lock budget', async () => {
  const f = await pair(); let blocker: pg.Client | undefined, injected = false;
  class Client extends pg.Client {
    query(...args: any[]): any { return (async () => {
      if (!injected && String(args[0]).startsWith('LOCK TABLE ')) {
        injected = true; blocker = await connect(f.names[0]!); await blocker.query('BEGIN; LOCK TABLE core."DomainMessage" IN ACCESS SHARE MODE');
      }
      return (pg.Client.prototype.query as any).apply(this, args);
    })(); }
  }
  const started = Date.now();
  try { await assert.rejects(upgradeFinanceDatabase({ ...f.options, pg: { ...pg, Client } }), (error: unknown) => (error as { code?: string }).code === '55P03'); }
  finally { await blocker?.query('ROLLBACK'); await blocker?.end(); }
  assert.ok(Date.now() - started < 5_000);
  for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: false, origin: false });
});

test('capture failure on the second protected target rolls both transactions back and retry is complete', async () => {
  const f = await pair(); let count = 0;
  await assert.rejects(upgradeFinanceDatabase({ ...f.options, mirror: { ...mirror, installMirrorJournal: async (...args: Parameters<typeof mirror.installMirrorJournal>) => {
    if (++count === 2) throw Object.assign(new Error(), { code: 'SYNTHETIC_CAPTURE_FAILURE' }); return mirror.installMirrorJournal(...args);
  } } }), { code: 'SYNTHETIC_CAPTURE_FAILURE' });
  for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: false, origin: false });
  assert.equal((await upgradeFinanceDatabase(f.options)).captureReady, true);
});

test('lost Reserve COMMIT response remains gated and the next attempt reconciles the partial ledger and captures', async () => {
  const f = await pair(); let failed = false;
  class Client extends pg.Client {
    query(...args: any[]): any { return (async () => {
      const result = await (pg.Client.prototype.query as any).apply(this, args);
      if (args[0] === 'COMMIT' && !failed) { failed = true; throw Object.assign(new Error('synthetic response loss'), { code: 'ECONNRESET' }); }
      return result;
    })(); }
  }
  await assert.rejects(upgradeFinanceDatabase({ ...f.options, pg: { ...pg, Client } }));
  assert.deepEqual(await inspect(f.names[0]!), { expanded: false, origin: false });
  assert.deepEqual(await inspect(f.names[1]!), { expanded: true, origin: true });
  const retry = await upgradeFinanceDatabase(f.options);
  assert.equal(retry.captureReady, true); assert.equal(retry.targets.find(target => target.role === 'redundant')?.applied, 0);
  for (const name of f.names) assert.deepEqual(await inspect(name), { expanded: true, origin: true });
});

test('a writer after Reserve commit is detected before release and its durable intent survives a full retry', async () => {
  const f = await pair(); let injected = false;
  class Client extends pg.Client {
    query(...args: any[]): any { return (async () => {
      const result = await (pg.Client.prototype.query as any).apply(this, args);
      if (args[0] === 'COMMIT' && !injected) {
        injected = true; const writer = await connect(f.names[1]!);
        try { await writer.query('SET ROLE core_user'); await publish(writer, 'late-reserve-publish'); }
        finally { await writer.end(); }
      }
      return result;
    })(); }
  }
  await assert.rejects(upgradeFinanceDatabase({ ...f.options, pg: { ...pg, Client } }), { code: 'FINANCE_UPGRADE_PARTIAL_COMMIT' });
  assert.equal((await upgradeFinanceDatabase(f.options)).captureReady, true);
  for (const name of f.names) {
    const client = await connect(name);
    try { assert.equal((await client.query('SELECT count(*)::int AS n FROM core.finance_outbox_events WHERE "eventId"=$1', ['late-reserve-publish'])).rows[0].n, 1); }
    finally { await client.end(); }
  }
});

test('exact historical hashes, caller transaction and cross-target schema signatures remain mandatory', async () => {
  const f = await pair(); await upgradeFinanceDatabase(f.options);
  const changed = migrations.map((migration: { sourceSql: string; sql: string; sha256: string }) => {
    const sourceSql = migration.sourceSql + '\n-- changed bytes\n';
    return { ...migration, sourceSql, sql: runner.normalizeMigrationSql(sourceSql), sha256: createHash('sha256').update(sourceSql).digest('hex') };
  });
  await assert.rejects(upgradeFinanceDatabase({ ...f.options, migrations: changed }), /OPS_MIGRATION_HASH_DRIFT/);
  const client = await connect(f.names[0]!);
  try {
    await assert.rejects(runner.applyOpsMigrationsInTransaction({ client, target: { database: f.names[0] }, migrations }), (error: unknown) => (error as { code?: string }).code === '25P01');
    await client.query('ALTER TABLE core."DomainMessage" ADD COLUMN "unexpectedColumn" text');
    await assert.rejects(mirror.assertMirrorJournalSignatures(client, 'core'), { code: 'DATABASE_MIRROR_SCHEMA_MISMATCH' });
  } finally { await client.end(); }
  await assert.rejects(upgradeFinanceDatabase(f.options), { code: 'FINANCE_UPGRADE_MIRROR_SCHEMA_MISMATCH' });
});

test('a same-named capture trigger calling a foreign function is rejected explicitly', async () => {
  const f = await pair(), client = await connect(f.names[0]!);
  try {
    await client.query(`CREATE FUNCTION public.foreign_capture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      DROP TRIGGER zz_bonni_mirror_capture ON core."DomainMessage";
      CREATE TRIGGER zz_bonni_mirror_capture AFTER INSERT ON core."DomainMessage" FOR EACH ROW EXECUTE FUNCTION public.foreign_capture()`);
    await assert.rejects(mirror.assertMirrorJournalSignatures(client, 'core'), { code: 'DATABASE_MIRROR_SCHEMA_MISMATCH' });
  } finally { await client.end(); }
});
