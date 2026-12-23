import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {maintenancePackageProfile} from '../apps/backend/src/platform/module-manager/distribution/maintenance-package-profile.ts';
import {HUB_DATABASE_DELEGATES, isHubDatabase} from '../apps/backend/src/platform/module-manager/compatibility/hub-database.ts';
import type {ModuleManifestSummary} from '../apps/backend/src/platform/module-manager/types.ts';
const {hubDomainPlan, provisionHubDomain} = await import(new URL('../apps/backend/scripts/apps/provision-hub-domain.mjs', import.meta.url).href);
const {readHubAddonDatabase, assertHubAddonModels, HUB_DATABASE_TABLES} = await import(new URL('../apps/backend/scripts/apps/hub-addon-database.mjs', import.meta.url).href);
const {prepareHubSchema, isHubInstallSql} = await import(new URL('../apps/backend/scripts/apps/hub-addon-schema.mjs', import.meta.url).href);

const maintenanceDatabaseUrl = 'postgresql://setup:synthetic-admin@database:5432/bonni_core';
const targets = {normal: 'postgresql://core_user:synthetic-core@database:5432/bonni_core?schema=core', redundant: 'postgresql://core_user:synthetic-core@database:5432/bonni_core_redundant?schema=core'};
const connections = {core: {...targets}, stueberl: {normal: 'retained-stueberl-normal', redundant: 'retained-stueberl-redundant'}};
const sql = await readFile(new URL('./fixtures/hub-maintenance-install/install.sql', import.meta.url), 'utf8');
const models = await readFile(new URL('./fixtures/hub-maintenance-install/models.prisma', import.meta.url));
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const data = {schema: 'bonni.app-database/v1', appId: 'HUB', domain: 'hub', prismaVersion: '6.19.3', client: 'database/client/index.js', sqlSha256: hash(sql), modelsSha256: hash(models)};
// Published DEV10 consumer declaration, independent of the current Core policy.
const delegates = ['product', 'productComponent', 'stockItem', 'mutation', 'treeRecord', 'inventoryRecord'];
const manifest: ModuleManifestSummary = {key: 'addon.hub', kind: 'addon', name: 'Hub', version: '0.0.1', metadata: {database: {mode: 'scoped-v1', domain: 'hub', delegates: [...delegates]}}};

test('maintenance selects only the existing app profiles or the separately certified Hub add-on', () => {
  assert.equal(maintenancePackageProfile('app', 'KONTORAPP')?.domain, 'kontor');
  assert.equal(maintenancePackageProfile('app', 'STUEBERLAPP')?.domain, 'stueberl');
  assert.equal(maintenancePackageProfile('addon', 'HUB')?.domain, 'hub');
  for (const [kind, id] of [['app', 'HUB'], ['addon', 'STUEBERLAPP'], ['addon', 'DOCKER'], ['addon', 'hub'], ['app', '__proto__'], ['bridge', 'HUB']]) {
    assert.equal(maintenancePackageProfile(kind, id), null);
  }
});

test('Hub database declarations preserve the exact six delegates and module identity', () => {
  assert.equal(isHubDatabase(manifest), true);
  assert.deepEqual([...HUB_DATABASE_DELEGATES], [...delegates].sort());
  assert.equal(isHubDatabase({...manifest, metadata: {database: {mode: 'scoped-v1', domain: 'hub', delegates: [...HUB_DATABASE_DELEGATES].reverse()}}}), true);
  for (const altered of [
    {...manifest, key: 'app.hub'}, {...manifest, kind: 'app' as const},
    {...manifest, metadata: {database: {mode: 'scoped-v1' as const, domain: 'core' as 'hub', delegates: [...HUB_DATABASE_DELEGATES]}}},
    {...manifest, metadata: {database: {mode: 'scoped-v1' as const, domain: 'hub' as const, delegates: [...HUB_DATABASE_DELEGATES, 'user']}}},
    {...manifest, metadata: {database: {mode: 'scoped-v1' as const, domain: 'hub' as const, delegates: HUB_DATABASE_DELEGATES.slice(1)}}},
    {...manifest, metadata: {database: {mode: 'scoped-v1' as const, domain: 'hub' as const, delegates: [...HUB_DATABASE_DELEGATES], coreDelegates: ['account']}}},
    {...manifest, metadata: {database: {mode: 'scoped-v1' as const, domain: 'hub' as const, delegates: [...HUB_DATABASE_DELEGATES], appDelegates: ['tab']}}},
  ]) assert.equal(isHubDatabase(altered), false);
});

test('portable Hub clients contain only the fixed local Hub models', () => {
  const valid = HUB_DATABASE_TABLES.map((name: string) => ({name}));
  assert.doesNotThrow(() => assertHubAddonModels(valid));
  assert.doesNotThrow(() => assertHubAddonModels(valid.map((model: {name: string}) => ({...model, dbName: model.name, schema: 'hub'}))));
  for (const changed of [valid.slice(1), [...valid, {name: 'CoreAccount'}], valid.map((model: {name: string}, index: number) => index ? model : {...model, dbName: 'CoreAccount'}), valid.map((model: {name: string}, index: number) => index ? model : {...model, schema: 'core'})]) {
    assert.throws(() => assertHubAddonModels(changed), {code: 'APP_DATABASE_DELEGATES_INVALID'});
  }
});

test('Hub planning preserves existing credentials and unrelated application routes', () => {
  const saved = {...connections, hub: {normal: 'postgresql://hub_user:keep-this@database:5432/bonni_core?schema=hub', redundant: 'postgresql://hub_user:keep-this@database:5432/bonni_core_redundant?schema=hub'}};
  const before = structuredClone(saved), plan = hubDomainPlan({maintenanceDatabaseUrl, targets, connections: saved});
  assert.equal(plan.existing, true); assert.deepEqual(plan.routes, saved.hub); assert.deepEqual(saved, before);
  const fresh = hubDomainPlan({maintenanceDatabaseUrl, targets, connections});
  assert.equal(new URL(fresh.routes.normal).username, 'hub_user');
  assert.equal(new URL(fresh.routes.normal).searchParams.get('schema'), 'hub');
  assert.ok(new URL(fresh.routes.normal).password.length >= 48);
  assert.equal(new URL(fresh.routes.normal).password, new URL(fresh.routes.redundant).password);
  assert.deepEqual(connections.stueberl, before.stueberl);
});

test('Hub planning rejects foreign targets, cross-domain roles and incomplete stored routes', () => {
  for (const override of [
    {targets: {...targets, normal: targets.normal.replace('database:', 'foreign:')}},
    {targets: {...targets, redundant: targets.normal}},
    {connections: {...connections, hub: {...targets}}},
    {connections: {...connections, hub: {normal: 'postgresql://hub_user:x@database/bonni_core?schema=hub'}}},
    {connections: {...connections, hub: {normal: 'postgresql://hub_user:x@database/bonni_core?schema=hub', redundant: 'postgresql://hub_user:y@database/bonni_core_redundant?schema=hub'}}},
    {connections: {...connections, hub: {normal: 'postgresql://hub_owner:x@database/bonni_core?schema=hub', redundant: 'postgresql://hub_owner:x@database/bonni_core_redundant?schema=hub'}}},
  ]) assert.throws(() => hubDomainPlan({maintenanceDatabaseUrl, targets, connections, ...override}));
});

test('real Hub DDL provenance is fixed and declarations fail before a SQL transaction', async () => {
  const source = JSON.parse(await readFile(new URL('./fixtures/hub-maintenance-install/source.json', import.meta.url), 'utf8')) as {sqlSha256: string; modelsSha256: string; tables: string[]; enums: string[]};
  assert.equal(hash(sql), source.sqlSha256); assert.equal(hash(models), source.modelsSha256);
  assert.deepEqual([...source.tables].sort(), HUB_DATABASE_TABLES); assert.deepEqual(source.enums, []);
  assert.equal(isHubInstallSql(sql), true);
  const product = sql.match(/-- CreateTable\nCREATE TABLE "Product" \([\s\S]+?\n\);\n\n/u)?.[0];
  assert.ok(product);
  const withoutInventory = sql.replace(/-- CreateTable\nCREATE TABLE "InventoryRecord" \([\s\S]+?\n\);\n\n/u, '');
  assert.notEqual(withoutInventory, sql);
  assert.equal(isHubInstallSql(withoutInventory), false);
  assert.equal(isHubInstallSql(sql + product), false);
  for (const changed of [
    {...data, appId: 'STUEBERLAPP', sql}, {...data, domain: 'core', sql},
    {...data, sql: sql.replace('CREATE TABLE "Product"', 'CREATE TABLE "core"."Product"')},
    {...data, sql: sql.replace('REFERENCES "Product"', 'REFERENCES "CoreAccount"')},
    {...data, sql: sql + 'DROP SCHEMA core CASCADE;'},
  ]) {
    let queries = 0;
    await assert.rejects(prepareHubSchema({client: {query: async () => {queries++;}}, data: changed}));
    assert.equal(queries, 0);
  }
});

test('real Hub SQL preserves local foreign keys with spaced targets and mixed-case keywords', () => {
  const spaced = sql.replace(/(\bREFERENCES "[A-Za-z][A-Za-z0-9_]*")\(/gu, '$1 \n(');
  const mixed = spaced.replace(/\bREFERENCES\b/gu, 'rEfErEnCeS\n\t');
  assert.notEqual(spaced, sql);
  assert.notEqual(mixed, spaced);
  assert.equal(isHubInstallSql(spaced), true);
  assert.equal(isHubInstallSql(mixed), true);
});

test('Hub rejects every foreign or unquoted or qualified reference before opening a transaction', async () => {
  const reference = 'REFERENCES "Product"("id")';
  for (const value of [
    'REFERENCES "CoreAccount"("id")',
    'REFERENCES "CoreAccount" ("id")',
    'references\n"CoreAccount"\n("id")',
    'ReFeReNcEs\t"CoreAccount"\t("id")',
    'REFERENCES CoreAccount("id")',
    'references CoreAccount ("id")',
    'REFERENCES Product("id")',
    'REFERENCES "product"("id")',
    'REFERENCES "core"."CoreAccount"("id")',
    'REFERENCES "hub" . "Product" ("id")',
    'REFERENCES hub."Product"("id")',
    'REFERENCES hub.Product("id")',
    'REFERENCES "Product"."CoreAccount"("id")',
    'REFERENCES\n"Product"\n.\n"CoreAccount"("id")',
    'REFERENCES ONLY "Product"("id")',
  ]) {
    const changed = sql.replace(reference, value);
    assert.notEqual(changed, sql);
    assert.equal(isHubInstallSql(changed), false, value);
    let queries = 0;
    await assert.rejects(prepareHubSchema({client: {query: async () => {queries++;}}, data: {...data, sql: changed}}),
      {code: 'APP_DATABASE_SQL_NOT_ISOLATED'});
    assert.equal(queries, 0, value);
  }
});

test('Hub database-kit metadata and content hashes are checked without evaluating a generated client', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-hub-database-kit-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(path.join(root, 'database/client'), {recursive: true});
  await writeFile(path.join(root, 'database/install.sql'), sql);
  await writeFile(path.join(root, 'database/models.prisma'), models);
  await writeFile(path.join(root, 'database/client/index.js'), 'throw new Error("must not execute during metadata validation");\n');
  const metadata = path.join(root, 'APP-DATABASE.json');
  await writeFile(metadata, JSON.stringify(data));
  assert.equal((await readHubAddonDatabase(root)).sql, sql);
  for (const override of [{appId: 'STUEBERLAPP'}, {domain: 'core'}, {client: '../../outside.js'}, {prismaVersion: '7.0.0'}, {sqlSha256: ''}]) {
    await writeFile(metadata, JSON.stringify({...data, ...override}));
    await assert.rejects(readHubAddonDatabase(root), {code: 'APP_DATABASE_PACKAGE_INVALID'});
  }
  await writeFile(metadata, JSON.stringify(data));
  await writeFile(path.join(root, 'database/install.sql'), sql + '\n');
  await assert.rejects(readHubAddonDatabase(root), {code: 'APP_DATABASE_PACKAGE_CHANGED'});
  await writeFile(path.join(root, 'database/install.sql'), sql);
  await writeFile(path.join(root, 'database/models.prisma'), Buffer.concat([models, Buffer.from('\n')]));
  await assert.rejects(readHubAddonDatabase(root), {code: 'APP_DATABASE_PACKAGE_CHANGED'});
});

test('unmanaged Hub roles stop before routing is saved or schema callbacks run', async () => {
  let mutations = 0;
  const roles = [{rolname: 'hub_user', rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false}];
  const createClient = () => ({connect: async () => {}, end: async () => {}, query: async (query: string) => {
    if (query.startsWith('SELECT rolname,')) return {rows: roles};
    if (/^(CREATE|GRANT|ALTER)/u.test(query)) mutations++;
    return {rows: []};
  }});
  await assert.rejects(provisionHubDomain({maintenanceDatabaseUrl, targets, connections,
    persistConnections: async () => {mutations++;}, prepareSchema: async () => {mutations++;}, installMirror: async () => {mutations++;}, createClient}), {code: 'APP_DATABASE_ROUTING_MIGRATION_REQUIRED'});
  assert.equal(mutations, 0);
});

test('a stored Hub credential with unexpected role membership stops before any mutation', async () => {
  let mutations = 0;
  const saved = {...connections, hub: {normal: 'postgresql://hub_user:keep-this@database:5432/bonni_core?schema=hub', redundant: 'postgresql://hub_user:keep-this@database:5432/bonni_core_redundant?schema=hub'}};
  const roles = ['hub_user', 'hub_owner'].map(rolname => ({rolname, rolcanlogin: rolname === 'hub_user', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false}));
  const createClient = () => ({connect: async () => {}, end: async () => {}, query: async (query: string) => {
    if (query.startsWith('SELECT rolname,')) return {rows: roles};
    if (query.includes('FROM pg_auth_members')) return {rows: [{present: 1}]};
    if (/^(CREATE|GRANT|ALTER)/u.test(query)) mutations++;
    return {rows: []};
  }});
  await assert.rejects(provisionHubDomain({maintenanceDatabaseUrl, targets, connections: saved,
    persistConnections: async () => {mutations++;}, prepareSchema: async () => {mutations++;}, installMirror: async () => {mutations++;}, createClient}), {code: 'APP_DATABASE_HUB_ROLE_MISMATCH'});
  assert.equal(mutations, 0);
});
