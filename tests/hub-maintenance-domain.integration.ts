import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
import {installMirrorJournal, assertMirrorJournal, drainMirrorJournal} from '../apps/backend/src/core/database/mirror-journal.ts';
const {provisionHubDomain} = await import(new URL('../apps/backend/scripts/apps/provision-hub-domain.mjs', import.meta.url).href);
const {prepareHubSchema} = await import(new URL('../apps/backend/scripts/apps/hub-addon-schema.mjs', import.meta.url).href);

test('actual six-model Hub schema stays isolated, mirrored and retry-safe on both databases', async () => {
  const seed = process.env.BONNI_MIRROR_TEST_DATABASE_URL;
  assert.ok(seed, 'Use the disposable PostgreSQL cluster from tools/test-mirror-journal.ts');
  const admin = new URL(seed), replica = new URL(seed);
  admin.pathname = '/hub_install_fixture'; replica.pathname = admin.pathname + '_redundant';
  const cluster = new pg.Client({connectionString: seed}); await cluster.connect();
  try {
    await cluster.query('CREATE DATABASE hub_install_fixture');
    await cluster.query('CREATE DATABASE hub_install_fixture_redundant');
  } finally {await cluster.end();}
  for (const url of [admin, replica]) {
    const client = new pg.Client({connectionString: url.href}); await client.connect();
    try {
      await client.query('CREATE SCHEMA core');
      await client.query('REVOKE ALL ON SCHEMA core FROM PUBLIC');
      await client.query('CREATE TABLE core.private_ledger_fixture (value text)');
    } finally {await client.end();}
  }
  const maintenanceDatabaseUrl = admin.href, targets = {normal: admin.href, redundant: replica.href};
  let connections: Record<string, {normal: string; redundant: string}> = {core: {...targets}};
  const sql = await readFile(new URL('./fixtures/hub-maintenance-install/install.sql', import.meta.url), 'utf8');
  const models = await readFile(new URL('./fixtures/hub-maintenance-install/models.prisma', import.meta.url));
  const data = {appId: 'HUB', domain: 'hub', modelsSha256: createHash('sha256').update(models).digest('hex'), sql};
  const prepare = () => provisionHubDomain({maintenanceDatabaseUrl, targets, connections,
    persistConnections: async (value: typeof connections) => {connections = value;},
    prepareSchema: (client: pg.Client) => prepareHubSchema({client, data}), installMirror: installMirrorJournal});
  await prepare();
  const saved = structuredClone(connections), normal = new pg.Pool({connectionString: connections.hub!.normal}), redundant = new pg.Pool({connectionString: connections.hub!.redundant});
  try {
    for (const runtime of [normal, redundant]) {
      assert.deepEqual((await runtime.query("SELECT has_schema_privilege(current_user,'hub','CREATE') AS ddl,has_schema_privilege(current_user,'core','USAGE') AS core,pg_has_role(current_user,'hub_owner','MEMBER') AS owner")).rows, [{ddl: false, core: false, owner: false}]);
      await assert.rejects(runtime.query('CREATE TABLE hub.denied (id integer)'), {code: '42501'});
      await assert.rejects(runtime.query('SET ROLE hub_owner'), {code: '42501'});
      await assert.rejects(runtime.query('SELECT * FROM core.private_ledger_fixture'), {code: '42501'});
      await assert.rejects(runtime.query('SELECT * FROM hub._bonni_app_schema'), {code: '42501'});
      await assert.rejects(runtime.query('INSERT INTO hub_mirror.change DEFAULT VALUES'), {code: '42501'});
      await assertMirrorJournal(runtime, 'hub');
      const tables = await runtime.query("SELECT tablename FROM pg_tables WHERE schemaname='hub' AND tablename<> '_bonni_app_schema' ORDER BY tablename");
      assert.deepEqual(tables.rows.map((row: {tablename: string}) => row.tablename), ['InventoryRecord','Mutation','Product','ProductComponent','StockItem','TreeRecord']);
    }
    const id = randomUUID();
    await normal.query('INSERT INTO hub."Product" (id,sku,name,kind,"baseUnitKey","updatedAt") VALUES ($1,$2,$3,$4,$5,CURRENT_TIMESTAMP)', [id, 'FIXTURE-HUB-1', 'preserved Hub product', 'food', 'unit']);
    await normal.query('UPDATE hub."Product" SET name=$1 WHERE id=$2', ['updated Hub product', id]);
    const copied = await drainMirrorJournal(normal, redundant, 'hub');
    assert.equal(copied.error, null);
    assert.deepEqual((await redundant.query('SELECT name FROM hub."Product" WHERE id=$1', [id])).rows, [{name: 'updated Hub product'}]);
    await prepare();
    assert.deepEqual(connections, saved);
    for (const runtime of [normal, redundant]) assert.deepEqual((await runtime.query('SELECT name FROM hub."Product" WHERE id=$1', [id])).rows, [{name: 'updated Hub product'}]);
    const operator = new pg.Client({connectionString: admin.href}); await operator.connect();
    try {
      await operator.query('GRANT hub_owner TO hub_user');
      await assert.rejects(prepare(), {code: 'APP_DATABASE_HUB_ROLE_MISMATCH'});
      assert.deepEqual(connections, saved);
      assert.equal((await normal.query('SELECT count(*)::int AS n FROM hub."Product"')).rows[0].n, 1);
      await operator.query('REVOKE hub_owner FROM hub_user');
    } finally {await operator.end();}
    data.modelsSha256 = 'f'.repeat(64);
    await assert.rejects(prepare(), {code: 'APP_DATABASE_MIGRATION_REQUIRED'});
    assert.deepEqual(connections, saved);
    assert.equal((await normal.query('SELECT count(*)::int AS n FROM hub."Product"')).rows[0].n, 1);
  } finally {await normal.end(); await redundant.end();}
});
