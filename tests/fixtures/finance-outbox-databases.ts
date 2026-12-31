import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type DynamicDatabase = Record<string, any> & { $disconnect(): Promise<void> };
export async function financeDatabaseFixture() {
  const kontorRoot = process.env.BONNI_FINANCE_TEST_KONTOR_ROOT, generatedRoot = process.env.BONNI_FINANCE_TEST_KONTOR_FIXTURE;
  assert.ok(kontorRoot && path.isAbsolute(kontorRoot), 'Run with tools/test-finance-outbox.ts: isolated Kontor source is required.');
  assert.ok(generatedRoot && path.isAbsolute(generatedRoot), 'The runner must supply its disposable generated Kontor client.');
  const source = JSON.parse(await readFile(path.join(generatedRoot, 'source.json'), 'utf8'));
  const models = await readFile(path.join(kontorRoot, 'prisma/domains/kontorapp/kontorapp.prisma'), 'utf8');
  assert.equal(source.schema, 'bonni.finance-test-kontor/v1'); assert.equal(source.kontorRoot, kontorRoot);
  assert.equal(source.modelsSha256, createHash('sha256').update(models).digest('hex'));
  const requireClient = createRequire(path.join(generatedRoot, 'client/index.js'));
  const namespace = requireClient('./index.js');
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-finance-pg-'));
  const port = await new Promise<number>((resolve, reject) => {
    const listener = createServer(); listener.once('error', reject); listener.listen(0, '127.0.0.1', () => {
      const selected = (listener.address() as { port: number }).port; listener.close(error => error ? reject(error) : resolve(selected));
    });
  });
  const adminPassword = randomBytes(24).toString('hex'), corePassword = randomBytes(24).toString('hex'), kontorPassword = randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'finance_test_admin', password: adminPassword, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  const url = (user: string, password: string, database: string, schema?: string) => `postgresql://${user}:${password}@127.0.0.1:${port}/${database}` + (schema ? '?schema=' + schema : '');
  const coreAdminUrl = url('finance_test_admin', adminPassword, 'finance_core', 'core'), kontorAdminUrl = url('finance_test_admin', adminPassword, 'finance_kontor');
  const coreUrl = url('core_user', corePassword, 'finance_core', 'core'), kontorUrl = url('kontor_user', kontorPassword, 'finance_kontor', 'kontor');
  let core: PrismaClient | undefined, kontor: DynamicDatabase | undefined;
  async function admin(database: 'core' | 'kontor', work: (client: Client) => Promise<void>) {
    const client = new Client({ connectionString: database === 'core' ? coreAdminUrl : kontorAdminUrl }); await client.connect();
    try { await work(client); } finally { await client.end(); }
  }
  async function close() {
    await Promise.allSettled([core?.$disconnect(), kontor?.$disconnect()]);
    await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true });
  }
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase('finance_core'); await postgres.createDatabase('finance_kontor');
    await admin('core', async client => {
      await client.query('CREATE ROLE core_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT');
      await client.query('CREATE ROLE kontor_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT');
      await client.query(`CREATE ROLE core_user LOGIN PASSWORD '${corePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      await client.query(`CREATE ROLE kontor_user LOGIN PASSWORD '${kontorPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      for (const database of ['finance_core', 'finance_kontor']) await client.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
      await client.query('GRANT CONNECT ON DATABASE finance_core TO core_user'); await client.query('GRANT CONNECT ON DATABASE finance_kontor TO kontor_user');
    });
    const bootstrap = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], {
        cwd: path.resolve('apps/backend'), env: { ...process.env, DATABASE_URL: coreAdminUrl, SERVER_DATABASE_URL: coreAdminUrl, LOCAL_DATABASE_URL: coreAdminUrl }, stdio: ['ignore', 'ignore', 'pipe'],
      }); let detail = ''; child.stderr.on('data', chunk => { detail += String(chunk); });
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('close', code => { clearTimeout(timer); if (code !== 0) reject(Error('FINANCE_CORE_SCHEMA_BOOTSTRAP_FAILED\n' + detail)); else resolve(code); });
    });
    assert.equal(bootstrap, 0);
    await admin('core', async client => {
      await client.query('ALTER SCHEMA core OWNER TO core_owner'); await client.query('REVOKE ALL ON SCHEMA core, public FROM PUBLIC');
      await client.query(`DO $fixture$ DECLARE item RECORD; BEGIN FOR item IN SELECT tablename FROM pg_tables WHERE schemaname='core'
        LOOP EXECUTE format('ALTER TABLE core.%I OWNER TO core_owner',item.tablename); END LOOP; END $fixture$`);
      await client.query('GRANT USAGE ON SCHEMA core TO core_user'); await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core TO core_user');
      await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core TO core_user');
      await client.query(await readFile(path.resolve('apps/backend/ops/migrations/20261224-core-finance-outbox.sql'), 'utf8'));
    });
    const { prepareKontorSchema } = await import(new URL('../../apps/backend/scripts/apps/app-database.mjs', import.meta.url).href);
    await admin('kontor', async client => {
      await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
      await prepareKontorSchema({ client, data: { appId: 'KONTORAPP', domain: 'kontor', modelsSha256: source.modelsSha256,
        sql: await readFile(path.join(generatedRoot, 'install.sql'), 'utf8') }, tables: namespace.Prisma.dmmf.datamodel.models.map((model: { name: string }) => model.name) });
    });
    core = new PrismaClient({ datasources: { db: { url: coreUrl } } });
    kontor = new namespace.PrismaClient({ datasources: { db: { url: kontorUrl } } }) as DynamicDatabase;
    await Promise.all([core.$connect(), kontor.$connect()]);
    const { createModuleDatabaseRuntime } = await import('../../apps/backend/dist/platform/module-manager/loader/module-database-runtime.js');
    const { default: manifest } = await import(pathToFileURL(path.join(kontorRoot, 'manifest.ts')).href);
    const contracts = await import(pathToFileURL(path.join(kontorRoot, 'backend/src/database-contract.ts')).href);
    const scope = createModuleDatabaseRuntime('app.kontorapp', kontor, manifest, () => ({ database: namespace.Prisma.DbNull, json: namespace.Prisma.JsonNull }));
    if (scope.mode !== 'scoped-v1') throw Error('FINANCE_KONTOR_SCOPED_DATABASE_REQUIRED');
    const scopedKontor = contracts.bindDatabaseClient(scope.client, scope.jsonNulls);
    const hocket = await import(pathToFileURL(path.join(kontorRoot, 'backend/src/modules/hocket-settlement-service.ts')).href);
    return { core, kontor, scopedKontor, scope, hocket, coreUrl, kontorUrl, coreAdminUrl, kontorAdminUrl, admin, close, directory,
      instanceIdentity: { async get() { return { organizationId: 'finance-creditor', tenantId: 'finance-creditor' }; } } };
  } catch (error) { await close(); throw error; }
}
