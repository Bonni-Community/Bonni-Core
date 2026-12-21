import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {installMirrorJournal, assertMirrorJournal} from '../apps/backend/src/core/database/mirror-journal.ts';
const {provisionStueberlDomain} = await import(new URL('../apps/backend/scripts/apps/provision-stueberl-domain.mjs', import.meta.url).href);
const {prepareStueberlSchema} = await import(new URL('../apps/backend/scripts/apps/stueberl-app-schema.mjs', import.meta.url).href);

test('Stüberl maintenance creates isolated DML access and preserves rows and credentials on retry', async () => {
  const seed = process.env.BONNI_MIRROR_TEST_DATABASE_URL;
  assert.ok(seed, 'Use the disposable PostgreSQL cluster from tools/test-mirror-journal.ts');
  const admin = new URL(seed), replica = new URL(seed);
  admin.pathname = '/stueberl_install_fixture'; replica.pathname = admin.pathname + '_redundant';
  const cluster = new pg.Client({connectionString: seed}); await cluster.connect();
  try {
    await cluster.query('CREATE DATABASE stueberl_install_fixture');
    await cluster.query('CREATE DATABASE stueberl_install_fixture_redundant');
  } finally {await cluster.end();}
  for (const url of [admin, replica]) {
    const client = new pg.Client({connectionString: url.href}); await client.connect();
    try {
      await client.query('CREATE SCHEMA core');
      await client.query('REVOKE ALL ON SCHEMA core FROM PUBLIC');
      await client.query('CREATE TABLE core.private_fixture (value text)');
    } finally {await client.end();}
  }
  const maintenanceDatabaseUrl = admin.href, targets = {normal: admin.href, redundant: replica.href};
  let connections: Record<string, {normal: string, redundant: string}> = {core: {...targets}};
  const sql = '-- CreateEnum\nCREATE TYPE "StueberlFixtureState" AS ENUM (\'OPEN\', \'DONE\');\n'
    + '-- CreateTable\nCREATE TABLE "StueberlInstallFixture" ("id" TEXT NOT NULL, "value" TEXT NOT NULL, "state" "StueberlFixtureState" NOT NULL, CONSTRAINT "StueberlInstallFixture_pkey" PRIMARY KEY ("id"));\n';
  const data = {appId: 'STUEBERLAPP', domain: 'stueberl', modelsSha256: createHash('sha256').update('synthetic-stueberl-models').digest('hex'), sql};
  const prepare = () => provisionStueberlDomain({maintenanceDatabaseUrl, targets, connections,
    persistConnections: async (value: typeof connections) => {connections = value;},
    prepareSchema: (client: pg.Client) => prepareStueberlSchema({client, data, tables: ['StueberlInstallFixture'], enums: ['StueberlFixtureState']}), installMirror: installMirrorJournal});
  await prepare();
  const saved = structuredClone(connections), runtime = new pg.Pool({connectionString: connections.stueberl!.normal});
  try {
    assert.deepEqual((await runtime.query("SELECT has_schema_privilege(current_user,'stueberl','CREATE') AS ddl,has_schema_privilege(current_user,'core','USAGE') AS core")).rows, [{ddl: false, core: false}]);
    await assert.rejects(runtime.query('CREATE TABLE stueberl.denied (id integer)'), {code: '42501'});
    await assert.rejects(runtime.query('SET ROLE stueberl_owner'), {code: '42501'});
    await assert.rejects(runtime.query('SELECT * FROM core.private_fixture'), {code: '42501'});
    await assert.rejects(runtime.query('SELECT * FROM stueberl._bonni_app_schema'), {code: '42501'});
    await runtime.query('INSERT INTO stueberl."StueberlInstallFixture" (id,value,state) VALUES ($1,$2,$3)', ['fixture', 'preserved', 'OPEN']);
    await assertMirrorJournal(runtime, 'stueberl');
    await prepare();
    assert.deepEqual(connections, saved);
    assert.deepEqual((await runtime.query('SELECT value,state FROM stueberl."StueberlInstallFixture" WHERE id=$1', ['fixture'])).rows, [{value: 'preserved', state: 'OPEN'}]);
    data.modelsSha256 = 'f'.repeat(64);
    await assert.rejects(prepare(), {code: 'APP_DATABASE_MIGRATION_REQUIRED'});
    assert.deepEqual(connections, saved);
    assert.equal((await runtime.query('SELECT count(*)::int AS n FROM stueberl."StueberlInstallFixture"')).rows[0].n, 1);
  } finally {await runtime.end();}
});
