import assert from 'node:assert/strict';
import test from 'node:test';
const {stueberlDomainPlan, provisionStueberlDomain} = await import(new URL('../apps/backend/scripts/apps/provision-stueberl-domain.mjs', import.meta.url).href);
const {isStueberlInstallSql, prepareStueberlSchema} = await import(new URL('../apps/backend/scripts/apps/stueberl-app-schema.mjs', import.meta.url).href);

const maintenanceDatabaseUrl = 'postgresql://setup:synthetic-admin@database:5432/bonni_core';
const targets = {normal: 'postgresql://core_user:synthetic-core@database:5432/bonni_core?schema=core', redundant: 'postgresql://core_user:synthetic-core@database:5432/bonni_core_redundant?schema=core'};
const connections = {core: {...targets}, kontor: {normal: 'retained-kontor-normal', redundant: 'retained-kontor-redundant'}};
const tables = ['StueberlInstallFixture', 'StueberlItemFixture'];
const enums = ['StueberlFixtureState'];
const sql = '-- CreateEnum\nCREATE TYPE "StueberlFixtureState" AS ENUM (\'OPEN\', \'DONE\');\n'
  + '-- CreateTable\nCREATE TABLE "StueberlInstallFixture" ("id" TEXT NOT NULL, "value" TEXT NOT NULL, "state" "StueberlFixtureState" NOT NULL, CONSTRAINT "StueberlInstallFixture_pkey" PRIMARY KEY ("id"));\n'
  + '-- CreateTable\nCREATE TABLE "StueberlItemFixture" ("id" TEXT NOT NULL, "parentId" TEXT NOT NULL, CONSTRAINT "StueberlItemFixture_pkey" PRIMARY KEY ("id"));\n'
  + '-- CreateIndex\nCREATE UNIQUE INDEX "StueberlItemFixture_parentId_key" ON "StueberlItemFixture"("parentId");\n'
  + '-- AddForeignKey\nALTER TABLE "StueberlItemFixture" ADD CONSTRAINT "StueberlItemFixture_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "StueberlInstallFixture"("id") ON DELETE RESTRICT ON UPDATE CASCADE;\n';

test('Stüberl maintenance planning preserves its existing credential and unrelated routes', () => {
  const saved = {...connections, stueberl: {normal: 'postgresql://stueberl_user:keep-this@database:5432/bonni_core?schema=stueberl', redundant: 'postgresql://stueberl_user:keep-this@database:5432/bonni_core_redundant?schema=stueberl'}};
  const before = structuredClone(saved), plan = stueberlDomainPlan({maintenanceDatabaseUrl, targets, connections: saved});
  assert.equal(plan.existing, true);
  assert.deepEqual(plan.routes, saved.stueberl);
  assert.deepEqual(saved, before);
  const fresh = stueberlDomainPlan({maintenanceDatabaseUrl, targets, connections});
  assert.equal(new URL(fresh.routes.normal).username, 'stueberl_user');
  assert.equal(new URL(fresh.routes.normal).searchParams.get('schema'), 'stueberl');
  assert.equal(new URL(fresh.routes.normal).password, new URL(fresh.routes.redundant).password);
  assert.ok(new URL(fresh.routes.normal).password.length >= 48);
});

test('Stüberl refuses foreign clusters, wrong roles, missing routes and mixed credentials', () => {
  for (const override of [
    {targets: {...targets, normal: targets.normal.replace('database:', 'foreign:')}},
    {targets: {...targets, redundant: targets.normal}},
    {connections: {...connections, stueberl: {...targets}}},
    {connections: {...connections, stueberl: {normal: 'postgresql://stueberl_user:x@database/bonni_core?schema=stueberl'}}},
    {connections: {...connections, stueberl: {normal: 'postgresql://stueberl_user:x@database/bonni_core?schema=stueberl', redundant: 'postgresql://stueberl_user:y@database/bonni_core_redundant?schema=stueberl'}}},
  ]) assert.throws(() => stueberlDomainPlan({maintenanceDatabaseUrl, targets, connections, ...override}));
});

test('Stüberl schema accepts only its generated tables, enums and local foreign keys', () => {
  assert.equal(isStueberlInstallSql(sql, tables, enums), true);
  for (const malicious of [
    sql.replace('CREATE TABLE "StueberlInstallFixture"', 'CREATE TABLE "core"."StueberlInstallFixture"'),
    sql.replace('CREATE TABLE "StueberlInstallFixture"', 'CREATE TABLE "CoreAccount"'),
    sql.replace('REFERENCES "StueberlInstallFixture"', 'REFERENCES "CoreAccount"'),
    sql.replace('CREATE TYPE "StueberlFixtureState"', 'CREATE TYPE "UnknownState"'),
    sql + 'GRANT ALL ON SCHEMA core TO stueberl_user;',
    sql + 'DROP SCHEMA core CASCADE;',
    sql.replace('"value" TEXT NOT NULL', '"value" TEXT NOT NULL); SELECT current_user; CREATE TABLE "extra" ("id" TEXT'),
    sql.replace('ON DELETE RESTRICT', 'ON DELETE RESTRICT /* unexpected comment */'),
  ]) assert.equal(isStueberlInstallSql(malicious, tables, enums), false);
});

test('Stüberl foreign-key validation handles whitespace and keyword case without treating quoted text as SQL', () => {
  const reference = 'REFERENCES "StueberlInstallFixture"("id")';
  for (const value of [
    'REFERENCES "StueberlInstallFixture" ("id")',
    'references\n "StueberlInstallFixture"\n("id")',
    'ReFeReNcEs\t"StueberlInstallFixture"\t("id")',
  ]) assert.equal(isStueberlInstallSql(sql.replace(reference, value), tables, enums), true, value);
  assert.equal(isStueberlInstallSql(sql.replace('"value" TEXT', '"REFERENCES" TEXT'), tables, enums), true);
  assert.equal(isStueberlInstallSql(sql.replace("'OPEN'", "'REFERENCES \"CoreAccount\"('"), tables, enums), true);
});

test('every Stüberl reference target must be an unqualified quoted allowed table before any transaction', async () => {
  const reference = 'REFERENCES "StueberlInstallFixture"("id")';
  const rejected = [
    'REFERENCES "CoreAccount"("id")',
    'REFERENCES "CoreAccount" ("id")',
    'references\n"CoreAccount"\n("id")',
    'ReFeReNcEs\t"CoreAccount"\t("id")',
    'REFERENCES CoreAccount("id")',
    'references CoreAccount ("id")',
    'REFERENCES StueberlInstallFixture("id")',
    'REFERENCES "stueberlinstallfixture"("id")',
    'REFERENCES "core"."CoreAccount"("id")',
    'REFERENCES "core" . "CoreAccount" ("id")',
    'REFERENCES core."CoreAccount"("id")',
    'REFERENCES core.CoreAccount("id")',
    'REFERENCES "StueberlInstallFixture"."CoreAccount"("id")',
    'REFERENCES\n"StueberlInstallFixture"\n.\n"CoreAccount"("id")',
    'REFERENCES ONLY "StueberlInstallFixture"("id")',
  ];
  for (const value of rejected) {
    const changed = sql.replace(reference, value);
    assert.notEqual(changed, sql);
    assert.equal(isStueberlInstallSql(changed, tables, enums), false, value);
    let queries = 0;
    await assert.rejects(prepareStueberlSchema({client: {query: async () => {queries++;}},
      data: {appId: 'STUEBERLAPP', domain: 'stueberl', modelsSha256: 'a'.repeat(64), sql: changed}, tables, enums}),
    {code: 'APP_DATABASE_SQL_NOT_ISOLATED'});
    assert.equal(queries, 0, value);
  }
});

test('malformed Stüberl DDL is rejected before opening a schema transaction', async () => {
  let queries = 0;
  await assert.rejects(prepareStueberlSchema({client: {query: async () => {queries++;}}, data: {appId: 'STUEBERLAPP', domain: 'stueberl', modelsSha256: 'a'.repeat(64), sql: 'DROP SCHEMA core CASCADE;'}, tables, enums}), {code: 'APP_DATABASE_SQL_NOT_ISOLATED'});
  assert.equal(queries, 0);
});

test('unmanaged Stüberl roles stop before routing is saved or app SQL runs', async () => {
  let mutations = 0;
  const roles = [{rolname: 'stueberl_user', rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false}];
  const createClient = () => ({connect: async () => {}, end: async () => {}, query: async (sql: string) => {
    if (sql.startsWith('SELECT rolname,')) return {rows: roles};
    if (/^(CREATE|GRANT|ALTER)/u.test(sql)) mutations++;
    return {rows: []};
  }});
  await assert.rejects(provisionStueberlDomain({maintenanceDatabaseUrl, targets, connections,
    persistConnections: async () => {mutations++;}, prepareSchema: async () => {mutations++;}, installMirror: async () => {mutations++;}, createClient}), {code: 'APP_DATABASE_ROUTING_MIGRATION_REQUIRED'});
  assert.equal(mutations, 0);
});
