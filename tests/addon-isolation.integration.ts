import assert from 'node:assert/strict';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { ExternalAddonIntegrationFixtures } from '../tools/fixtures/external-addons-integration.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = JSON.parse(process.env.BONNI_TEST_EXTERNAL_ADDONS_FIXTURE || 'null') as ExternalAddonIntegrationFixtures | null;
assert.ok(fixture && /^[a-f0-9]{20}$/u.test(fixture.nonce), 'official isolated fixture descriptor required');
assert.equal(fixture.coreRoot, root); assert.equal(fixture.moduleRoot, process.env.BONNI_MODULE_PACKAGE_ROOT);
assert.notEqual(fixture.moduleRoot, root); assert.match(path.basename(path.dirname(root)), /^bonni-core-integrity-suite-/u);
assert.deepEqual(fixture.external, { key: `addon.fixture-external-${fixture.nonce}`, sourcePath: `addons/fixture-external-${fixture.nonce}` });
assert.deepEqual(fixture.firstParty, { key: `addon.fixture-first-party-${fixture.nonce}`, sourcePath: `addons/fixture-first-party-${fixture.nonce}` });
assert.deepEqual(fixture.unapproved, { key: `app.unapproved-${fixture.nonce}`, sourcePath: `app/unapproved-${fixture.nonce}` });
assert.equal(fixture.dependencyFile, path.join(fixture.moduleRoot, fixture.external.sourcePath, 'backend/dependency.mjs'));
assert.equal(new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL!).hostname, '127.0.0.1');
assert.equal(new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL!).pathname, '/core_x_test');
const fixtures = fixture;
process.chdir(path.join(root, 'apps/backend'));
const database = await import('../apps/backend/dist/core/database/database.js');
await database.initializeDatabaseRouting();
const { seedSystemDatabase } = await import('../apps/backend/dist/system/database/seed-system.js');
await seedSystemDatabase();
const db = database.getServerPrismaClient('core');
const registry = await import('../apps/backend/dist/platform/module-manager/registry/index.js');
const manifests = await import('../apps/backend/dist/platform/module-manager/manifests/index.js');
const loader = await import('../apps/backend/dist/platform/module-manager/loader/module-runtime.service.js');
const frontend = await import('../apps/backend/dist/platform/module-manager/external-runtime/frontend-state.js');
const sandbox = await import('../apps/backend/dist/platform/module-manager/external-runtime/linux-sandbox.js');
const { getDiagnosticRuntime } = await import('../apps/backend/dist/core/logger/diagnostic-context.js');
const keys = [fixtures.external.key, fixtures.firstParty.key, fixtures.unapproved.key];
const completed: string[] = [], snapshots = new Set<string>();
let app: NestFastifyApplication | undefined, origin = '', token = '', memberToken = '', memberAccountId: string | undefined, memberPersonId: string | undefined;
type Json = Record<string, unknown>;
function record(value: unknown): Json { assert.ok(value && typeof value === 'object' && !Array.isArray(value)); return value as Json; }
function sentinelsRemainClosed() {
  assert.equal(Reflect.get(globalThis, fixtures.markers.externalGlobal), undefined, 'external top-level code must never enter Core');
  assert.equal(Reflect.get(globalThis, fixtures.markers.unapprovedGlobal), undefined, 'unapproved main import must never run');
  assert.equal(Reflect.get(globalThis, fixtures.markers.unapprovedDbGlobal), undefined, 'unapproved database client must never run');
}
async function request(name: string, method: string, route: string, expected = 200, body?: unknown, accessToken = token, extra: Record<string, string> = {}) {
  const response = await fetch(origin + route, { method, headers: { ...(accessToken ? { authorization: 'Bearer ' + accessToken } : {}),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text(), data: unknown = text ? JSON.parse(text) : null;
  const code = data && typeof data === 'object' && !Array.isArray(data) ? Reflect.get(data, 'error') : undefined;
  assert.equal(response.status, expected, `${name}: unexpected status; code=${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'UNSPECIFIED'}`);
  assert.match(response.headers.get('request-id') || '', /^[a-f0-9-]{36}$/u);
  assert.equal(response.headers.get('x-request-id'), response.headers.get('request-id'));
  completed.push(name); sentinelsRemainClosed(); return { response, data };
}
async function healthy(name: string) { await request(name + '-core-health', 'GET', '/api/health', 200, undefined, ''); }
async function until(test: () => boolean, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (!test()) { assert.ok(Date.now() < deadline, 'bounded worker-state condition was not reached'); await new Promise(resolve => setTimeout(resolve, 10)); }
}
try {
  for (const module of [fixtures.external, fixtures.firstParty, fixtures.unapproved]) {
    const manifest = await manifests.findModuleManifest(module.key); assert.ok(manifest); assert.equal(manifest.sourcePath, module.sourcePath);
    await registry.upsertInstalledModuleFromManifest(manifest, manifest.sourcePath); await registry.updateInstalledModuleStatus(module.key, 'enabled');
  }
  const { createPlatformApp } = await import('../apps/backend/dist/system/routes/create-system-app.js');
  const group = await createPlatformApp(); app = await group.createNestApplication(); await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  const login = record((await request('real-admin-login', 'POST', '/api/auth/login', 200,
    { login: 'admin', password: process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD }, '')).data);
  assert.equal(typeof login.accessToken, 'string'); token = login.accessToken as string;
  const provider = await db.authProvider.findUniqueOrThrow({ where: { key: 'local' } });
  const { hashExactLocalPassword } = await import('../apps/backend/dist/core/modules/identity/local-password-policy.js');
  const password = 'Synthetic!AddonIsolation2026';
  const person = await db.person.create({ data: { displayName: `Synthetic isolated add-on member ${fixtures.nonce}` } }); memberPersonId = person.id;
  const account = await db.account.create({ data: { loginName: `addon-member-${fixtures.nonce}`, type: 'MEMBER', personId: person.id,
    authProviderId: provider.id, passwordHash: await hashExactLocalPassword(password, 4) } }); memberAccountId = account.id;
  memberToken = record((await request('real-member-login', 'POST', '/api/auth/login', 200, { login: account.loginName, password }, '')).data).accessToken as string;
  assert.equal(typeof memberToken, 'string');
  sentinelsRemainClosed(); assert.equal(Reflect.get(globalThis, fixtures.markers.firstPartyGlobal), 1);
  const runtime = await loader.listRegisteredModules();
  const runtimeResult = JSON.stringify(runtime.filter(item => keys.includes(item.key)).map(item => ({ key: item.key, status: item.status, error: item.error ?? null })));
  assert.equal(runtime.find(item => item.key === fixtures.external.key)?.status, 'loaded', runtimeResult);
  assert.equal(runtime.find(item => item.key === fixtures.firstParty.key)?.status, 'loaded', runtimeResult);
  const denied = runtime.find(item => item.key === fixtures.unapproved.key);
  assert.equal(denied?.status, 'error'); assert.equal(denied?.error, 'MODULE_PROVENANCE_REQUIRED');
  const deniedDiagnostic = getDiagnosticRuntime().modules.find(item => item.moduleId === fixtures.unapproved.key);
  // Public diagnostics allow only known production module identities. The
  // private nonce fixture must not widen that privacy policy to expose a phase.
  // The actual loader refusal code plus untouched main/client sentinels prove
  // the package gate; its internal phase is deliberately absent here.
  assert.equal(deniedDiagnostic, undefined);
  completed.push('unapproved-name-and-self-trust-refused-before-database-preparation-and-main-import');
  const base = '/api/addons/' + fixtures.external.key.slice('addon.'.length);
  const legacy = '/api/addons/' + fixtures.firstParty.key.slice('addon.'.length) + '/legacy';
  assert.deepEqual((await request('first-party-legacy-contract', 'GET', legacy + '?legacy=preserved')).data,
    { legacy: true, nonce: fixtures.nonce, query: { legacy: 'preserved' } });
  await request('external-anonymous-auth-before-payload', 'POST', base + '/echo/id', 401, {}, '');
  await request('external-member-denied-before-payload', 'POST', base + '/echo/id', 403, {}, memberToken);
  await request('external-status-anonymous', 'GET', base + '/status', 401, undefined, '');
  await request('external-status-member', 'GET', base + '/status', 403, undefined, memberToken);
  const status = record((await request('external-real-os-boundary', 'GET', base + '/status')).data);
  assert.equal(status.nonce, fixtures.nonce); assert.equal(status.pid, 2); assert.deepEqual(status.envKeys, []);
  assert.equal(status.foreignFile, 'ENOENT'); assert.equal(status.rootWrite, 'EROFS'); assert.equal(status.network, 'EPERM');
  assert.equal(status.deniedCapability, true);
  assert.deepEqual((status.requestKeys as string[]).sort(), ['kind', 'method', 'params', 'path', 'query']);
  assert.deepEqual((status.capabilityKeys as string[]).sort(), ['call', 'contractVersion']);
  const echo = record((await request('external-method-path-params-query-json-contract', 'POST', base + '/echo/opaque.id-42?q=synthetic', 200,
    { message: 'synthetic', nested: { safe: true } }, token, { 'x-fixture-private': 'SYNTHETIC_HEADER_NOT_FOR_WORKER', cookie: 'fixture=SYNTHETIC_COOKIE_NOT_FOR_WORKER' })).data);
  assert.equal(echo.id, 'opaque.id-42'); assert.deepEqual(echo.query, { q: 'synthetic' });
  assert.deepEqual(echo.body, { message: 'synthetic', nested: { safe: true } });
  assert.deepEqual((echo.requestKeys as string[]).sort(), ['body', 'contentType', 'kind', 'method', 'params', 'path', 'query']);
  for (const secret of [token, 'SYNTHETIC_HEADER_NOT_FOR_WORKER', 'SYNTHETIC_COOKIE_NOT_FOR_WORKER']) assert.equal(JSON.stringify(echo).includes(secret), false);
  assert.deepEqual((await request('external-undeclared-body-rejected', 'POST', base + '/undeclared-body', 400, { notDeclared: true })).data,
    { error: 'EXTERNAL_ADDON_BODY_FORBIDDEN' });
  await request('external-undeclared-source-route', 'GET', base + '/source', 404);
  const publicMount = '/feature-modules/addon-' + fixtures.external.key.slice('addon.'.length);
  const source = await fetch(origin + publicMount + '/backend/entry.mjs'); assert.equal(source.status, 404); await source.arrayBuffer();
  completed.push('external-source-not-exposed-from-frontend-root');
  for (const [route, field] of [['packages', 'packages'], ['installed', 'modules'], ['manifests', 'manifests']] as const) {
    const catalog = record((await request('catalog-' + route, 'GET', '/api/system/modules/' + route)).data);
    assert.ok(Array.isArray(catalog[field])); const entries = (catalog[field] as unknown[]).map(record);
    const blocked = entries.find(item => item.key === fixtures.unapproved.key); assert.ok(blocked);
    if (route === 'installed') {
      assert.equal(blocked.frontendEntry, null); assert.equal(record(blocked.manifestJson).frontend, null);
    } else assert.equal(blocked.frontend, null);
    const approved = entries.find(item => item.key === fixtures.firstParty.key); assert.ok(approved);
    const firstFrontend = record(route === 'installed' ? record(approved.manifestJson).frontend : approved.frontend);
    assert.equal(firstFrontend.integration, 'iframe'); assert.equal(Object.hasOwn(firstFrontend, 'transport'), false);
    const isolated = entries.find(item => item.key === fixtures.external.key); assert.ok(isolated);
    const isolatedFrontend = record(route === 'installed' ? record(isolated.manifestJson).frontend : isolated.frontend);
    assert.equal(isolatedFrontend.integration, 'iframe'); assert.equal(isolatedFrontend.transport, 'opaque-rpc-v1');
    assert.equal(isolatedFrontend.runtimeEntry, publicMount + '/index.html');
  }
  const initialState = frontend.getModuleFrontendState(fixtures.external.key); assert.equal(initialState?.execution, 'external-isolated');
  assert.ok(initialState?.snapshotRoot); snapshots.add(initialState.snapshotRoot);
  for (const name of ['crash', 'memory', 'spin']) {
    const pending = request('external-' + name + '-contained', 'GET', base + '/' + name, 503);
    void pending.catch(() => undefined); // Later awaited; retain cleanup on an early assertion failure.
    if (name === 'spin') await until(() => sandbox.getAddonSandboxActivity(initialState.snapshotRoot!).active > 0);
    await healthy(name + '-while-worker-running'); await pending; await healthy(name + '-after-worker-failure');
    assert.deepEqual(sandbox.getAddonSandboxActivity(initialState.snapshotRoot), { reserved: 0, active: 0, unconfirmed: 0 });
  }
  assert.deepEqual((await request('first-party-after-isolated-failures', 'GET', legacy)).data, { legacy: true, nonce: fixtures.nonce, query: {} });
  const activeSpin = request('inflight-spin-cancelled-by-real-deactivation', 'GET', base + '/spin', 503);
  void activeSpin.catch(() => undefined);
  await until(() => sandbox.getAddonSandboxActivity(initialState.snapshotRoot!).active > 0);
  assert.equal(record((await request('real-http-deactivation', 'POST', '/api/system/modules/packages/' + fixtures.external.key + '/deactivate')).data).ok, true);
  await activeSpin;
  assert.deepEqual(sandbox.getAddonSandboxActivity(initialState.snapshotRoot), { reserved: 0, active: 0, unconfirmed: 0 });
  await sandbox.drainAddonSandboxRoot(initialState.snapshotRoot);
  await assert.rejects(stat(initialState.snapshotRoot), { code: 'ENOENT' });
  assert.equal(frontend.getModuleFrontendState(fixtures.external.key), null);
  await request('deactivated-business-route-404', 'GET', base + '/status', 404);
  const staleFrontend = await fetch(origin + publicMount + '/index.html'); assert.equal(staleFrontend.status, 404); await staleFrontend.arrayBuffer();
  completed.push('deactivation-revokes-frontend-and-verifies-entire-worker-drain-before-snapshot-delete');
  const corePid = process.pid;
  const reactivated = record((await request('same-version-reactivation-without-core-restart', 'POST', '/api/system/modules/packages/' + fixtures.external.key + '/activate')).data);
  assert.equal(reactivated.ok, true); assert.equal(process.pid, corePid);
  const freshState = frontend.getModuleFrontendState(fixtures.external.key); assert.ok(freshState?.snapshotRoot);
  snapshots.add(freshState.snapshotRoot); assert.notEqual(freshState.snapshotRoot, initialState.snapshotRoot);
  assert.equal(record((await request('fresh-isolated-generation-after-reactivation', 'GET', base + '/status')).data).nonce, fixtures.nonce);
  assert.equal(record((await request('second-deactivation-before-source-tamper', 'POST', '/api/system/modules/packages/' + fixtures.external.key + '/deactivate')).data).ok, true);
  await writeFile(fixtures.dependencyFile, (await readFile(fixtures.dependencyFile, 'utf8')) + '\nexport const changedAfterApproval=true;\n');
  const changed = record((await request('whole-bundle-dependency-tamper-refuses-activation', 'POST', '/api/system/modules/packages/' + fixtures.external.key + '/activate')).data);
  assert.equal(changed.ok, false); assert.equal(changed.error, 'MODULE_PROVENANCE_PAYLOAD_CHANGED');
  assert.equal(frontend.getModuleFrontendState(fixtures.external.key), null);
  await request('tampered-module-remains-unreachable', 'GET', base + '/status', 404); await healthy('after-tamper-refusal');
  const firstPartyMount = '/feature-modules/addon-' + fixtures.firstParty.key.slice('addon.'.length);
  const firstPartyAsset = path.join(fixtures.moduleRoot, fixtures.firstParty.sourcePath, 'frontend/dist/assets/chunk-abcd1234.js');
  const approvedAsset = await readFile(firstPartyAsset, 'utf8');
  const activeHtml = await fetch(origin + firstPartyMount + '/index.html'); assert.equal(activeHtml.status, 200);
  assert.ok((await activeHtml.text()).includes('Synthetic verified first-party add-on'));
  const activeAsset = await fetch(origin + firstPartyMount + '/assets/chunk-abcd1234.js'); assert.equal(activeAsset.status, 200);
  assert.equal(await activeAsset.text(), approvedAsset); completed.push('first-party-approved-html-and-hashasset-before-deactivation');
  assert.equal(record((await request('first-party-real-http-deactivation', 'POST', '/api/system/modules/packages/' + fixtures.firstParty.key + '/deactivate')).data).ok, true);
  await request('first-party-deactivated-business-route-404', 'GET', legacy, 404);
  const inactiveHtml = await fetch(origin + firstPartyMount + '/index.html'); assert.equal(inactiveHtml.status, 404); await inactiveHtml.arrayBuffer();
  completed.push('first-party-deactivation-closes-html-entry');
  try {
    await writeFile(firstPartyAsset, 'export const rejectedSourceMutation=true;\n');
    const retainedAsset = await fetch(origin + firstPartyMount + '/assets/chunk-abcd1234.js');
    assert.equal(retainedAsset.status, 200); assert.equal(await retainedAsset.text(), approvedAsset);
    completed.push('first-party-hashasset-retained-from-approved-snapshot-despite-original-source-mutation');
  } finally { await writeFile(firstPartyAsset, approvedAsset); }
  assert.equal(record((await request('first-party-http-reactivation-after-source-restoration', 'POST', '/api/system/modules/packages/' + fixtures.firstParty.key + '/activate')).data).ok, true);
  assert.deepEqual((await request('first-party-legacy-contract-after-reactivation', 'GET', legacy + '?legacy=preserved')).data,
    { legacy: true, nonce: fixtures.nonce, query: { legacy: 'preserved' } });
  const restoredHtml = await fetch(origin + firstPartyMount + '/index.html'); assert.equal(restoredHtml.status, 200); await restoredHtml.arrayBuffer();
  completed.push('first-party-html-entry-restored-without-core-restart');
  sentinelsRemainClosed();
} finally {
  const errors: unknown[] = [];
  for (const key of keys) {
    try { await db.installedModule.updateMany({ where: { key }, data: { status: 'DISABLED' } }); await loader.deactivateRuntimeModule(key); }
    catch (error) { errors.push(error); }
  }
  for (const snapshot of snapshots) { try { await sandbox.drainAddonSandboxRoot(snapshot); } catch (error) { errors.push(error); } }
  try { await sandbox.drainAllAddonSandboxes(); } catch (error) { errors.push(error); }
  try { await app?.close(); } catch (error) { errors.push(error); }
  try {
    await db.installedModule.deleteMany({ where: { key: { in: keys } } });
    if (memberAccountId) {
      await db.session.deleteMany({ where: { accountId: memberAccountId } });
      await db.refreshToken.deleteMany({ where: { accountId: memberAccountId } });
      await db.auditLog.deleteMany({ where: { accountId: memberAccountId } });
      await db.account.delete({ where: { id: memberAccountId } });
    }
    if (memberPersonId) await db.person.delete({ where: { id: memberPersonId } });
    assert.equal(await db.installedModule.count({ where: { key: { in: keys } } }), 0);
  } catch (error) { errors.push(error); }
  if (!errors.length) {
    for (const module of [fixtures.external, fixtures.firstParty, fixtures.unapproved]) await rm(path.join(fixtures.moduleRoot, module.sourcePath), { recursive: true, force: true });
    await rm(fixtures.descriptorFile, { force: true });
  }
  // The Core sentinel belongs to the sealed disposable Core and is deliberately
  // retained until the official harness destroys that distribution.
  try { await database.disconnectPrismaClients(); } catch (error) { errors.push(error); }
  if (errors.length) throw new AggregateError(errors, 'EXTERNAL_ADDON_INTEGRATION_CLEANUP_UNVERIFIED');
}
await writeFile(path.join(root, 'docs/verification/addon-isolation-result.json'), JSON.stringify({
  database: 'disposable-local-postgresql', fixtureAuthority: 'exact-whole-bundle-pins-in-private-sealed-test-distribution',
  firstPartyContractPreserved: true, externalNeverImportedInCore: true, unapprovedMainAndDatabaseClientNeverImported: true,
  firstPartyFrontendRevocation: true, firstPartyHashAssetsPreservedFromApprovedSnapshot: true,
  sameVersionReactivation: true, tamperedDependencyRefused: true, fixtureRowsAndModulePackagesRemoved: true,
  productionDataAccessed: false, completed,
}, null, 2) + '\n');
console.info(`External add-on isolation integration: ${completed.length} checks passed.`);
