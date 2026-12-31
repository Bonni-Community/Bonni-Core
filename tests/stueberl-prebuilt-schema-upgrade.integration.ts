import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import test from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.resolve(process.env.BONNI_STUEBERL_REALTIME_APP_ROOT || path.join(root, '../stueberlapp/apps/app/stueberlapp'));
const schema = await import(new URL('../apps/backend/scripts/apps/app-schema-contract.mjs', import.meta.url).href);
const { upgradeAppSchema } = await import(new URL('../apps/backend/scripts/apps/app-schema-upgrade.mjs', import.meta.url).href);
const { default: manifest } = await import(pathToFileURL(path.join(app, 'manifest.ts')).href);
test('declared-plan connection runner upgrades a real occupied Stueberl schema and retains its ledger and business rows', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stueberl-prebuilt-upgrade-'));
  const port = await new Promise<number>(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
  const password = randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(dir, 'pg'), user: 'upgrade_admin', password, port, persistent: false,
    autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog() {}, onError() {} });
  const url = `postgresql://upgrade_admin:${password}@127.0.0.1:${port}/app_upgrade?schema=stueberl`;
  let client: Client | undefined;
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase('app_upgrade');
    client = new Client({ connectionString: url }); await client.connect();
    await client.query('CREATE ROLE stueberl_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE; CREATE ROLE stueberl_user NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE');
    const current = await schema.readAppSchemaUpgrade(app, manifest.key, manifest.metadata.database);
    const previousBytes = await readFile(path.resolve(app, '../../..', 'tests/fixtures/open-tabs-pre-restore-plan.json'));
    const previousPlan = JSON.parse(previousBytes.toString()), previousContract = structuredClone(current.contract);
    previousContract.tables = previousContract.tables.filter((row: any) => row.name !== 'StueberlRealtimeRestoreReceipt');
    previousContract.indexes = previousContract.indexes.filter((row: any) => row.name !== 'StueberlRtRestore_target_stream_key');
    assert.equal(createHash('sha256').update(JSON.stringify(previousContract, null, 2) + '\n').digest('hex'), previousPlan.contract.sha256);
    await upgradeAppSchema(client, { id: previousPlan.id, sha256: createHash('sha256').update(previousBytes).digest('hex'), plan: previousPlan, contract: previousContract });
    await client.query('INSERT INTO stueberl."TabGroup"(id,"createdAt") VALUES($1,$2)', ['synthetic-business-row', new Date()]);
    const ledger = (await client.query('SELECT id,sha256,"appliedAt"::text FROM stueberl."_BonniRuntimeMigration" ORDER BY id')).rows;
    process.env.MASTER_KEY ??= 'synthetic-prebuilt-upgrade'; process.env.DATABASE_URL ??= 'postgresql://unused@127.0.0.1:1/unused';
    const actual = await import('../apps/backend/dist/platform/module-manager/distribution/app-schema-runtime-upgrade.js');
    const checked = await actual.readDeclaredAppUpgrade(app, manifest.key, manifest.metadata.database); assert.ok(checked);
    assert.equal((await actual.applyDeclaredAppUpgrade({ migration: checked, moduleKey: manifest.key, domain: 'stueberl', runtimeUrls: [url, url], maintenanceUrl: url }))[0]?.applied, true);
    assert.equal((await actual.applyDeclaredAppUpgrade({ migration: checked, moduleKey: manifest.key, domain: 'stueberl', runtimeUrls: [url], maintenanceUrl: url }))[0]?.applied, false);
    assert.equal((await client.query('SELECT count(*)::int AS count FROM stueberl."TabGroup" WHERE id=$1', ['synthetic-business-row'])).rows[0].count, 1);
    assert.equal((await client.query('SELECT to_regclass(\'stueberl."StueberlRealtimeRestoreReceipt"\') AS name')).rows[0].name, 'stueberl."StueberlRealtimeRestoreReceipt"');
    assert.deepEqual((await client.query('SELECT id,sha256,"appliedAt"::text FROM stueberl."_BonniRuntimeMigration" WHERE id=$1', [previousPlan.id])).rows, ledger);
  } finally { await client?.end(); await postgres.stop().catch(() => undefined); await rm(dir, { recursive: true, force: true }); }
});
