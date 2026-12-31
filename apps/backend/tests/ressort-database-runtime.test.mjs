import {ressortClientEntry, ressortDatabaseManifest} from '../../../tests/fixtures/public-consumer-packages.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sha256} from '../scripts/apps/app-package.mjs';

test('Ressort can reactivate its private Prisma client without exposing other tables or running SQL', async t => {
  const productRoot = await mkdtemp(path.join(tmpdir(), 'bonni-ressort-'));
  const root = path.join(productRoot, 'app/ressortapp');
  t.after(() => rm(productRoot, {recursive:true, force:true}));
  Object.assign(process.env, {
    MASTER_KEY:randomUUID(), DATABASE_URL:'postgresql://test:test@127.0.0.1:1/test',
    BONNI_RUNTIME_STATE_ROOT:path.join(productRoot, 'state'), BONNI_LOG_ROOT:path.join(productRoot, 'logs'),
    BONNI_MODULE_PACKAGE_ROOT:productRoot, BONNI_PRODUCT_ROOT:productRoot,
  });
  const {ensureAppDatabaseRuntime:loadImage,forgetAppDatabaseRuntime:stop,prepareInstalledAppDatabase:installImage} =
    await import('../dist/platform/module-manager/distribution/app-database-runtime.js');
  const {getDataDomainJsonNulls:getNulls,getServerPrismaClient,registerAppDatabaseClient} =
    await import('../dist/core/database/prisma.js');
  const key = 'app.ressortapp', delegates = ['ressortRecord'];
  const manifest = ressortDatabaseManifest;
  const {authorizeModuleInstallation} = await import('../dist/platform/module-manager/security/module-execution-policy.js');
  const {prepareFirstPartyExecutionImage} = await import('../dist/platform/module-manager/security/first-party-execution-image.js');
  async function image(appRoot) {
    if (appRoot !== root) throw Error('RESSORT_FIXTURE_PACKAGE_ROOT_REQUIRED');
    return prepareFirstPartyExecutionImage(await authorizeModuleInstallation(manifest));
  }
  const load = async (appRoot, moduleKey, declaration, force = false) => loadImage(await image(appRoot),moduleKey,declaration,force);
  const install = async (appRoot, appId, allowed, declaration) => installImage(await image(appRoot),appId,allowed,declaration);
  const source = 'model RessortRecord { key String @id }', sql = '-- fixture';
  const client = path.join(root, 'database/client');
  await mkdir(client, {recursive:true});
  await writeFile(path.join(root, 'module.manifest.json'), JSON.stringify(manifest));
  await writeFile(path.join(root, 'APP-DATABASE.json'), JSON.stringify({
    schema:'bonni.app-database/v1', appId:'RESSORTAPP', domain:'ressort', prismaVersion:'6.19.3',
    modelsSha256:sha256(source), sqlSha256:sha256(sql), client:'database/client/index.js',
  }));
  await writeFile(path.join(root, 'database/models.prisma'), source);
  await writeFile(path.join(root, 'database/install.sql'), sql);
  async function provide(models) {
    await writeFile(path.join(client, 'index.js'), ressortClientEntry(models));
  }
  const original = getNulls('ressort');
  const owned = {name:'RessortRecord', dbName:null};
  await provide([owned]);
  await load(root, key, manifest);
  t.after(() => stop(key));
  const registered = getNulls('ressort');
  assert.notEqual(registered, original);
  assert.equal(typeof getServerPrismaClient('ressort').ressortRecord.findUnique, 'function');
  await assert.rejects(registerAppDatabaseClient('core',null,[]), /APP_DATABASE_DOMAIN_DENIED/);
  await assert.rejects(load(root,key,{...manifest, metadata:{database:{...manifest.metadata.database,
    delegates:['ressortRecord','account']}}}), /APP_DATABASE_DELEGATES_INVALID/);
  for (const invalid of [[owned,{name:'Account'}],[{...owned,schema:'core'}],[{...owned,dbName:'Account'}]]) {
    await provide(invalid);
    await assert.rejects(load(root,key,manifest,true), /APP_DATABASE_DELEGATES_INVALID/);
    await assert.rejects(install(root,'RESSORTAPP',delegates,manifest), /APP_DATABASE_DELEGATES_INVALID/);
    assert.equal(getNulls('ressort'),registered);
  }
  await stop(key);
  assert.equal(getNulls('ressort'),original);
  await provide([owned]);
  await load(root,key,manifest);
  assert.notEqual(getNulls('ressort'),registered);
});
