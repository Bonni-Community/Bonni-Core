import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sha256} from '../scripts/apps/app-package.mjs';
import {readAppDatabase} from '../scripts/apps/app-database.mjs';
import {assertHubAddonModels, loadHubAddonClient} from '../scripts/apps/hub-addon-database.mjs';
import {isHubDatabase} from '../dist/platform/module-manager/compatibility/hub-database.js';

const tables = ['InventoryRecord', 'Mutation', 'Product', 'ProductComponent', 'StockItem', 'TreeRecord'];
const models = tables.map(name => ({name, dbName: null}));
const delegates = tables.map(name => name[0].toLowerCase() + name.slice(1));
const manifest = {key: 'addon.hub', kind: 'addon', metadata: {database: {mode: 'scoped-v1', domain: 'hub', delegates}}};

test('the Hub database declaration grants exactly the owning six delegates', () => {
  assert.equal(isHubDatabase(manifest), true);
  for (const invalid of [
    {...manifest, key: 'addon.other'}, {...manifest, kind: 'app'},
    {...manifest, metadata: {database: {...manifest.metadata.database, domain: 'core'}}},
    {...manifest, metadata: {database: {...manifest.metadata.database, delegates: [...delegates, 'account']}}},
    {...manifest, metadata: {database: {...manifest.metadata.database, coreDelegates: ['account']}}},
    {...manifest, metadata: {database: {...manifest.metadata.database, appDelegates: ['stueberlProduct']}}},
  ]) assert.equal(isHubDatabase(invalid), false);
});

test('the portable Hub model check rejects missing, additional, duplicate or remapped models', () => {
  assertHubAddonModels(models);
  for (const invalid of [models.slice(1), [...models, {name: 'Account'}],
    [...models.slice(0, -1), models[0]],
    models.map(model => model.name === 'Product' ? {...model, schema: 'core'} : model),
    models.map(model => model.name === 'Product' ? {...model, dbName: 'Account'} : model),
  ]) assert.throws(() => assertHubAddonModels(invalid), /APP_DATABASE_DELEGATES_INVALID/);
});

test('the existing database reader recognises only the genuine fixed Hub identity and hashes', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-fixed-hub-reader-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(path.join(root, 'database/client'), {recursive: true});
  const source = 'controlled Hub schema fixture', sql = '-- controlled fixture';
  const metadata = {schema: 'bonni.app-database/v1', appId: 'HUB', domain: 'hub',
    prismaVersion: '6.19.3', modelsSha256: sha256(source), sqlSha256: sha256(sql), client: 'database/client/index.js'};
  await writeFile(path.join(root, 'APP-DATABASE.json'), JSON.stringify(metadata));
  await writeFile(path.join(root, 'database/models.prisma'), source);
  await writeFile(path.join(root, 'database/install.sql'), sql);
  const data = await readAppDatabase(root, 'HUB');
  assert.equal(data.appId, 'HUB');
  await writeFile(path.join(root, 'database/client/index.js'), `
    exports.PrismaClient = class {constructor() {throw Error('unexpected database connection')}};
    exports.Prisma = {prismaVersion:{client:'6.19.3'}, DbNull:{}, JsonNull:{}, dmmf:{datamodel:{models:${JSON.stringify(models)}}}};
  `);
  assert.equal(typeof (await loadHubAddonClient(root, data)).PrismaClient, 'function');
  await writeFile(path.join(root, 'APP-DATABASE.json'), JSON.stringify({...metadata, appId: 'STUEBERLAPP'}));
  await assert.rejects(readAppDatabase(root, 'HUB'), /APP_DATABASE_PACKAGE_INVALID/);
  await writeFile(path.join(root, 'APP-DATABASE.json'), JSON.stringify(metadata));
  await writeFile(path.join(root, 'database/install.sql'), sql + ' changed');
  await assert.rejects(readAppDatabase(root, 'HUB'), /APP_DATABASE_PACKAGE_CHANGED/);
});

test('Hub client registration validates the same model set before replacing an active capability', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-hub-client-registration-'));
  const env = {MASTER_KEY: randomUUID(), DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:1/fixture',
    BONNI_RUNTIME_STATE_ROOT: path.join(root, 'state')};
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]]);
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of previous) {if (value === undefined) delete process.env[key]; else process.env[key] = value;}
    await rm(root, {recursive: true, force: true});
  });
  const {registerAppDatabaseClient, getDataDomainJsonNulls, getServerPrismaClient} = await import('../dist/core/database/prisma.js');
  const original = getDataDomainJsonNulls('hub');
  const namespace = {DbNull: {}, JsonNull: {}};
  await registerAppDatabaseClient('hub', class {}, models, namespace);
  t.after(() => registerAppDatabaseClient('hub', null, []));
  const registered = getDataDomainJsonNulls('hub');
  assert.notEqual(registered, original);
  for (const delegate of delegates) assert.equal(typeof getServerPrismaClient('hub')[delegate].findUnique, 'function');
  for (const invalid of [models.slice(1), [...models, {name: 'Account'}],
    models.map(model => model.name === 'Product' ? {...model, schema: 'core'} : model),
  ]) {
    await assert.rejects(registerAppDatabaseClient('hub', class {}, invalid, namespace), /APP_DATABASE_DELEGATES_INVALID/);
    assert.equal(getDataDomainJsonNulls('hub'), registered);
  }
  await assert.rejects(registerAppDatabaseClient('core', null, []), /APP_DATABASE_DOMAIN_DENIED/);
  await registerAppDatabaseClient('hub', null, []);
  assert.equal(getDataDomainJsonNulls('hub'), original);
});
