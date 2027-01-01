import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
type Migration = { name: string; sha256: string; sql: string; sourceSql: string };
const { applyOpsMigrationsToTarget, loadOpsMigrations } = await import(new URL('../apps/backend/scripts/database/run-ops-migrations.mjs', import.meta.url).href) as {
  loadOpsMigrations(directory: string): Promise<Migration[]>;
  applyOpsMigrationsToTarget(input: { target: { database: string; connectionString: string; role: string }; migrations: Migration[]; logger: object }): Promise<{ applied: number; skipped: number }>;
};
const { applyDomainPrismaUpgrades } = await import(new URL('../apps/backend/scripts/database/domain-prisma-schema.mjs', import.meta.url).href) as {
  applyDomainPrismaUpgrades(root: string, domain: string, client: Client): Promise<void>;
};
const { prepareAppSchema } = await import(new URL('../apps/backend/scripts/apps/app-database.mjs', import.meta.url).href) as {
  prepareAppSchema(input: { client: Client; data: { domain: string; modelsSha256: string; sql: string } }): Promise<{ initialized: boolean }>;
};

test('Core and domain migration runners abort held DDL locks within one second and remain retryable', { timeout: 45_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-migration-budget-'));
  const port = await new Promise<number>(resolve => {
    const server = createServer(); server.listen(0, '127.0.0.1', () => {
      const value = (server.address() as { port: number }).port; server.close(() => resolve(value));
    });
  });
  const password = randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'migration_budget_test', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog() {}, onError() {} });
  const clients: Client[] = [];
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase('budget');
    const connectionString = `postgresql://migration_budget_test:${password}@127.0.0.1:${port}/budget`;
    const connect = async () => { const client = new Client({ connectionString }); clients.push(client); await client.connect(); return client; };
    const db = await connect(), blocker = await connect();
    await db.query('CREATE SCHEMA core; CREATE SCHEMA people; CREATE TABLE core.budget(id integer PRIMARY KEY); INSERT INTO core.budget VALUES(1); CREATE TABLE people.budget(id integer PRIMARY KEY); INSERT INTO people.budget VALUES(2)');
    const ops = path.join(directory, 'ops'); await mkdir(ops);
    await writeFile(path.join(ops, '20261224-lock-budget-test.sql'), 'ALTER TABLE core.budget ADD COLUMN extra text;');
    const migrations = await loadOpsMigrations(ops), target = { database: 'budget', connectionString, role: 'primary' };
    await blocker.query('BEGIN; LOCK TABLE core.budget IN ACCESS EXCLUSIVE MODE');
    const started = Date.now();
    await assert.rejects(applyOpsMigrationsToTarget({ target, migrations, logger: {} }), (error: unknown) => (error as { code?: string }).code === '55P03');
    assert.ok(Date.now() - started < 5_000, 'Core migration retained the former ten-second lock wait');
    await blocker.query('ROLLBACK');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM bonni_ops."_BonniOpsMigration"')).rows[0].n, 0);
    assert.deepEqual((await db.query('SELECT * FROM core.budget')).rows, [{ id: 1 }]);
    assert.deepEqual(await applyOpsMigrationsToTarget({ target, migrations, logger: {} }), { applied: 1, skipped: 0 });
    assert.deepEqual(await applyOpsMigrationsToTarget({ target, migrations, logger: {} }), { applied: 0, skipped: 1 });
    assert.deepEqual((await db.query('SELECT * FROM core.budget')).rows, [{ id: 1, extra: null }]);
    const upgrade = path.join(directory, 'prisma/domains/people/upgrades'); await mkdir(upgrade, { recursive: true });
    await writeFile(path.join(upgrade, '001-lock-budget.sql'), 'ALTER TABLE people.budget ADD COLUMN extra text;');
    await blocker.query('BEGIN; LOCK TABLE people.budget IN ACCESS EXCLUSIVE MODE');
    const domainStarted = Date.now();
    await assert.rejects(applyDomainPrismaUpgrades(directory, 'people', db), (error: unknown) => (error as { code?: string }).code === '55P03');
    assert.ok(Date.now() - domainStarted < 5_000, 'domain upgrade retained the former ten-second lock wait');
    assert.equal((await db.query('SHOW lock_timeout')).rows[0].lock_timeout, '0', 'failed upgrade leaked its local setting');
    await blocker.query('ROLLBACK');
    assert.deepEqual((await db.query('SELECT * FROM people.budget')).rows, [{ id: 2 }]);
    await applyDomainPrismaUpgrades(directory, 'people', db);
    assert.deepEqual((await db.query('SELECT * FROM people.budget')).rows, [{ id: 2, extra: null }]);
    assert.equal((await db.query('SHOW lock_timeout')).rows[0].lock_timeout, '0');
    await blocker.query('BEGIN; SELECT pg_advisory_xact_lock(1729616701)');
    const appStarted = Date.now();
    const appData = { domain: 'budget_app', modelsSha256: 'a'.repeat(64), sql: 'CREATE TABLE example(id integer PRIMARY KEY);' };
    await assert.rejects(prepareAppSchema({ client: db, data: appData }), (error: unknown) => (error as { code?: string }).code === '55P03');
    assert.ok(Date.now() - appStarted < 5_000, 'app initializer retained the former ten-second lock wait');
    await blocker.query('ROLLBACK');
    assert.equal((await db.query("SELECT to_regnamespace('budget_app') AS name")).rows[0].name, null);
    assert.deepEqual(await prepareAppSchema({ client: db, data: appData }), { initialized: true });
    assert.deepEqual(await prepareAppSchema({ client: db, data: appData }), { initialized: false });
  } finally {
    await Promise.allSettled(clients.map(client => client.end()));
    await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true });
  }
});
