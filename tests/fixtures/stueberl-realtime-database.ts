import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type AppDatabase = Record<string, any> & { $disconnect(): Promise<void>; $connect(): Promise<void> };
export async function stueberlRealtimeFixture() {
  const appRoot = process.env.BONNI_STUEBERL_REALTIME_APP_ROOT, generatedRoot = process.env.BONNI_STUEBERL_REALTIME_FIXTURE;
  assert.ok(appRoot && generatedRoot && path.isAbsolute(appRoot) && path.isAbsolute(generatedRoot), 'Run tools/test-stueberl-realtime.ts.');
  const source = JSON.parse(await readFile(path.join(generatedRoot, 'source.json'), 'utf8'));
  assert.equal(source.schema, 'bonni.stueberl-realtime-test/v1'); assert.equal(source.appRoot, appRoot);
  for (const product of source.products) assert.equal(createHash('sha256').update(await readFile(path.join(appRoot, 'backend/src/system/realtime', product.name))).digest('hex'), product.sha256);
  const { default: manifest } = await import(pathToFileURL(path.join(appRoot, 'manifest.ts')).href);
  const contract = await import(new URL('../../apps/backend/scripts/apps/app-schema-contract.mjs', import.meta.url).href);
  const migration = await contract.readAppSchemaUpgrade(appRoot, 'app.stueberlapp', manifest.metadata.database);
  assert.equal(migration.sha256, source.installationSha256); assert.equal(migration.plan.source.sha256, source.sourceSha256);
  const namespace = createRequire(path.join(generatedRoot, 'client/index.js'))('./index.js');
  const runtime = await import(pathToFileURL(path.join(appRoot, 'backend/src/system/realtime/open-tabs-database.ts')).href);
  const provider = await import(pathToFileURL(path.join(appRoot, 'backend/src/system/realtime/open-tabs-provider.ts')).href);
  const projection = await import(pathToFileURL(path.join(generatedRoot, 'projection.mjs')).href);
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-stueberl-realtime-pg-'));
  const port = await new Promise<number>(resolve => { const socket = createServer(); socket.listen(0, '127.0.0.1', () => {
    const value = (socket.address() as { port: number }).port; socket.close(() => resolve(value));
  }); });
  const adminPassword = randomBytes(24).toString('hex'), appPassword = randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'realtime_admin', password: adminPassword, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog() {}, onError() {} });
  const url = (user: string, password: string, database = 'stueberl_realtime') => `postgresql://${user}:${password}@127.0.0.1:${port}/${database}?schema=stueberl`;
  const appUrl = url('stueberl_user', appPassword), adminUrl = url('realtime_admin', adminPassword);
  const clients = new Set<AppDatabase>();
  async function admin<T>(work: (client: Client) => Promise<T>) { const client = new Client({ connectionString: adminUrl }); await client.connect(); try { return await work(client); } finally { await client.end(); } }
  async function open() { const client = new namespace.PrismaClient({ datasources: { db: { url: appUrl } } }) as AppDatabase; clients.add(client); await client.$connect(); return client; }
  async function close() { await Promise.allSettled([...clients].map(client => client.$disconnect())); await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true }); }
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase('stueberl_realtime'); await postgres.createDatabase('foreign_core');
    await admin(async client => {
      await client.query('CREATE ROLE stueberl_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT');
      await client.query(`CREATE ROLE stueberl_user LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      await client.query('REVOKE ALL ON DATABASE stueberl_realtime,foreign_core FROM PUBLIC; GRANT CONNECT ON DATABASE stueberl_realtime TO stueberl_user; REVOKE ALL ON SCHEMA public FROM PUBLIC');
      await client.query('CREATE SCHEMA core; CREATE SCHEMA hub; CREATE TABLE core.private_probe(id integer); CREATE TABLE hub.private_probe(id integer); REVOKE ALL ON SCHEMA core,hub FROM PUBLIC');
      const { upgradeAppSchema } = await import(new URL('../../apps/backend/scripts/apps/app-schema-upgrade.mjs', import.meta.url).href);
      assert.equal((await upgradeAppSchema(client, migration)).applied, true);
      assert.equal((await upgradeAppSchema(client, migration)).applied, false);
    });
    return { appRoot, generatedRoot, runtime, provider, projection, namespace, appUrl, foreignCoreUrl: url('stueberl_user', appPassword, 'foreign_core'), admin, open, close,
      async reset() { await admin(client => client.query('TRUNCATE stueberl."StueberlRealtimeState",stueberl."StueberlRealtimeChange",stueberl."StueberlRealtimeOutboxEvent",stueberl."TabSession",stueberl."TabGroup" CASCADE')); } };
  } catch (error) { await close(); throw error; }
}
