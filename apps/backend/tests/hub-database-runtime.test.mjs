import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sha256} from '../scripts/apps/app-package.mjs';

test('portable Hub runtime registers only its six models without opening a connection', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-hub-runtime-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  Object.assign(process.env, {MASTER_KEY: randomUUID(), DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
    BONNI_RUNTIME_STATE_ROOT: path.join(root, 'state'), BONNI_LOG_ROOT: path.join(root, 'logs')});
  const {ensureAppDatabaseRuntime: load, forgetAppDatabaseRuntime: stop, prepareInstalledAppDatabase: install} =
    await import('../dist/platform/module-manager/distribution/app-database-runtime.js');
  const {getDataDomainJsonNulls: getNulls, getServerPrismaClient, registerAppDatabaseClient} =
    await import('../dist/core/database/prisma.js');
  const tables = ['InventoryRecord', 'Mutation', 'Product', 'ProductComponent', 'StockItem', 'TreeRecord'];
  const delegates = tables.map(name => name[0].toLowerCase() + name.slice(1));
  const key = 'addon.hub', manifest = {key, kind: 'addon', metadata: {database: {mode: 'scoped-v1', domain: 'hub', delegates}}};
  const source = 'Hub portable client fixture', sql = '-- fixture';
  const client = path.join(root, 'database/client');
  await mkdir(client, {recursive: true});
  await writeFile(path.join(root, 'APP-DATABASE.json'), JSON.stringify({schema: 'bonni.app-database/v1',
    appId: 'HUB', domain: 'hub', prismaVersion: '6.19.3', modelsSha256: sha256(source), sqlSha256: sha256(sql), client: 'database/client/index.js'}));
  await writeFile(path.join(root, 'database/models.prisma'), source);
  await writeFile(path.join(root, 'database/install.sql'), sql);
  async function provide(models) {
    await writeFile(path.join(client, 'index.js'), `
      exports.PrismaClient = class {constructor() {throw Error('unexpected database connection')}};
      exports.Prisma = {prismaVersion:{client:'6.19.3'}, DbNull:{}, JsonNull:{},
        dmmf:{datamodel:{models:${JSON.stringify(models)}}}};
    `);
  }
  const models = tables.map(name => ({name, dbName: null}));
  const original = getNulls('hub');
  await provide(models);
  await load(root, key, manifest);
  t.after(() => stop(key));
  const registered = getNulls('hub');
  assert.notEqual(registered, original);
  for (const delegate of delegates) assert.equal(typeof getServerPrismaClient('hub')[delegate].findUnique, 'function');
  await assert.rejects(install(root, 'HUB', delegates, manifest), /APP_DATABASE_PREPARATION_REQUIRED/);
  for (const invalid of [models.slice(1), [...models, {name: 'Account'}],
    models.map(model => model.name === 'Product' ? {...model, schema: 'core'} : model),
    models.map(model => model.name === 'Product' ? {...model, dbName: 'Account'} : model)]) {
    await provide(invalid);
    await assert.rejects(load(root, key, manifest, true), /APP_DATABASE_DELEGATES_INVALID/);
    await assert.rejects(registerAppDatabaseClient('hub', class {}, invalid, {DbNull: {}, JsonNull: {}}), /APP_DATABASE_DELEGATES_INVALID/);
    assert.equal(getNulls('hub'), registered);
  }
  await assert.rejects(load(root, key, {...manifest, metadata: {database: {...manifest.metadata.database,
    delegates: [...delegates, 'account']}}}, true), /APP_DATABASE_DECLARATION_INVALID/);
  await assert.rejects(registerAppDatabaseClient('core', null, []), /APP_DATABASE_DOMAIN_DENIED/);
  await stop(key);
  assert.equal(getNulls('hub'), original);
});
