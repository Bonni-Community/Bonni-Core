import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../apps/backend/src/platform/module-manager/distribution/app-database-runtime.ts', import.meta.url), 'utf8');
function productionFunction(name: string, dependencies: Record<string, unknown>) {
  const tree = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const node = tree.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === name);
  assert.ok(node); const text = node.getText(tree).replace(/^export\s+/, '');
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  return new Function(...Object.keys(dependencies), js + '\nreturn ' + name)(...Object.values(dependencies));
}
function runtimeFixture() {
  const log: string[] = [], migration = { id: 'checked-plan' }, generated = { PrismaClient: class {}, Prisma: { dmmf: { datamodel: { models: [{ name: 'StueberlProduct' }] } } } };
  const data = { domain: 'stueberl', prismaVersion: '6.19.3', modelsSha256: 'models' };
  const deps: Record<string, any> = {
    assertFirstPartyExecutionImage() { log.push('image'); }, moduleDatabaseDomain: () => 'stueberl', dataDomainForModule: () => 'stueberl',
    helper: async () => ({ readAppDatabase: async () => data, loadAppClient: async () => { log.push('client'); return generated; }, prepareAppSchema: async () => { throw Error('LEGACY_EMPTY_ONLY_PATH'); } }),
    Prisma: { prismaVersion: { client: '6.19.3' } }, readDeclaredAppUpgrade: async () => { log.push('validate-plan'); return migration; },
    applyDeclaredAppUpgrade: async (input: any) => { assert.equal(input.migration, migration); log.push('upgrade'); },
    connections: () => ['postgresql://unused@127.0.0.1:1/test?schema=stueberl'], env: { DATABASE_URL: 'postgresql://unused@127.0.0.1:1/test' },
    existsSync: () => true, path, loaded: new Map(), registerAppDatabaseClient: async () => { log.push('register'); },
  };
  const image = { packageRoot: '/verified/stueberl', moduleKey: 'app.stueberlapp', version: 'test', treeSha256: 'tree' };
  const mod = { key: image.moduleKey, version: image.version, metadata: { database: { mode: 'scoped-v1', domain: 'stueberl', schemaUpgrade: {} } } };
  return { log, deps, data, image, mod };
}
test('prebuilt Stueberl installation applies its validated plan instead of the legacy empty-schema installer', async () => {
  const f = runtimeFixture();
  await productionFunction('prepareInstalledAppDatabase', f.deps)(f.image, 'STUEBERLAPP', ['stueberlProduct'], f.mod);
  assert.deepEqual(f.log, ['image', 'validate-plan', 'client', 'upgrade']);
});
test('prebuilt runtime validates and upgrades before client registration and before a cached return', async () => {
  const f = runtimeFixture(); const ensure = productionFunction('ensureAppDatabaseRuntime', f.deps);
  await ensure(f.image, f.mod.key, f.mod); assert.deepEqual(f.log, ['image', 'validate-plan', 'upgrade', 'client', 'register']);
  f.log.length = 0; await ensure(f.image, f.mod.key, f.mod); assert.deepEqual(f.log, ['image', 'validate-plan', 'upgrade']);
});
test('bad declared plans stop installation and loading before generated client execution or database writes', async () => {
  for (const name of ['prepareInstalledAppDatabase', 'ensureAppDatabaseRuntime']) {
    const f = runtimeFixture(); f.deps.readDeclaredAppUpgrade = async () => { throw Error('APP_SCHEMA_PACKAGE_CHANGED'); };
    const fn = productionFunction(name, f.deps);
    await assert.rejects(name === 'prepareInstalledAppDatabase' ? fn(f.image, 'STUEBERLAPP', ['stueberlProduct'], f.mod) : fn(f.image, f.mod.key, f.mod), /APP_SCHEMA_PACKAGE_CHANGED/);
    assert.deepEqual(f.log, ['image']);
  }
});
