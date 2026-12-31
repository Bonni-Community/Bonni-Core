import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import ts from 'typescript';
import http from '@bonni/core-http';
import { Controller, Get, Module, Req, type DynamicModule } from '@nestjs/common';
import { createStagedNativeModuleRuntime } from '../apps/backend/src/platform/module-manager/loader/native-module-runtime.ts';
import { createDynamicModuleRuntime, normalizeRuntimeModuleCleanup } from '../apps/backend/dist/platform/module-manager/loader/dynamic-module-runtime.js';
import { getModuleFrontendState, publishModuleFrontendState } from '../apps/backend/dist/platform/module-manager/external-runtime/frontend-state.js';
import { getAuthorizedModuleFrontend } from '../apps/backend/dist/platform/module-manager/frontend/external-frontend-policy.js';
import type { InstalledModuleSummary, ModuleManifestSummary } from '../apps/backend/dist/platform/module-manager/types.js';
const source = await readFile(new URL('../apps/backend/src/platform/module-manager/loader/module-runtime.service.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('loader.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const functions = ['firstPartyCleanup', 'loadModule'].map(name => { const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name); assert.ok(node); return node.getText(tree).replace(/^export\s+/, ''); });
const compiled = ts.transpileModule(functions.join('\n'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).outputText;
function deferred() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
type Failure = 'hub' | 'database' | 'recheck' | 'register' | 'activation' | 'publish' | 'discovery' | 'register-close' | 'external-close';
/** Real loader and publication code, with explicitly synthetic provenance/DB ports. */
async function fixture(options: { failure?: Failure; gated?: boolean; frontendOnly?: boolean; nativeModule?: boolean; cleanupFailure?: { source: 'module' | 'port'; value: unknown } } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-first-party-frontend-'));
  const key = 'app.frontend-' + randomUUID().slice(0, 8), globalKey = '__frontend_' + randomUUID().replaceAll('-', '');
  const prepareEntered = deferred(), prepareContinue = deferred(), registerEntered = deferred(), registerContinue = deferred();
  const state = { imports: 0, publications: 0, current: true, approvals: 0, grants: 0, registerEntered, registerContinue, cleanupFailure: options.cleanupFailure,
    nativeDefinition: undefined as DynamicModule | undefined };
  const nativeHostSurface = options.nativeModule ? http() : undefined;
  if (nativeHostSurface) {
    nativeHostSurface.locals.nativeIngress = http.Router();nativeHostSurface.locals.nativeModules = [];
    class ProbeController { read(request: any) { return { actor: request.user?.accountId, native: true }; } }
    Controller('/api/apps/' + key.slice(4) + '/purchases')(ProbeController);
    Get()(ProbeController.prototype, 'read', Object.getOwnPropertyDescriptor(ProbeController.prototype, 'read')!);
    Req()(ProbeController.prototype, 'read', 0);
    class ProbeModule {}Module({ controllers: [ProbeController] })(ProbeModule);state.nativeDefinition = { module: ProbeModule };
  }
  (globalThis as Record<string, unknown>)[globalKey] = state;
  const entryPath = path.join(root, 'entry.mjs');
  await writeFile(entryPath, `const s=globalThis[${JSON.stringify(globalKey)}];s.imports++;export async function registerModule(context){s.registerEntered.release();${options.gated ? 'await s.registerContinue.promise;' : ''}${options.failure === 'register' ? "throw Error('SYNTHETIC_REGISTER_FAILURE');" : ''}${options.failure === 'register-close' ? "throw Object.assign(new Error('MODULE_RUNTIME_CLEANUP_UNCONFIRMED'),{code:'MODULE_RUNTIME_CLEANUP_UNCONFIRMED'});" : ''}if(s.nativeDefinition)context.services.nativeModules.register({module:s.nativeDefinition,admission:(_req,_res,next)=>next()});return async()=>{if(s.cleanupFailure?.source==='module')throw s.cleanupFailure.value;}}`);
  const manifest: ModuleManifestSummary = { key, kind: 'app', name: 'Frontend', version: '1', sourcePath: 'APPS/' + key.slice(4),
    ...(options.frontendOnly ? {} : { backend: { entry: 'entry.mjs' } }), frontend: { integration: 'iframe', runtimeEntry: '/feature-modules/fixture/index.html' }, dependsOn: [], metadata: { database: { mode: 'none' } } };
  const module: InstalledModuleSummary = { ...manifest, label: manifest.name, enabled: true, installed: true, status: 'enabled', installPath: manifest.sourcePath!, backendEntry: options.frontendOnly ? null : 'entry.mjs' };
  const frontendRevocations = new Map<string, () => void>();
  const publish = (input: Parameters<typeof publishModuleFrontendState>[0]) => { state.publications++; return publishModuleFrontendState(input); };
  const dynamic = createDynamicModuleRuntime(async () => [key]);
  const runtime = (name: string) => ({ runtime: {}, activate() { if (name === 'network' && options.failure === 'activation') throw Error('SYNTHETIC_ACTIVATION_FAILURE'); }, async dispose() { if (name === 'network' && options.cleanupFailure?.source === 'port') throw options.cleanupFailure.value; } });
  const approval = async () => { state.approvals++; if (state.approvals > 1 && options.failure === 'recheck') throw Error('SYNTHETIC_RECHECK_FAILURE'); return { execution: options.failure === 'external-close' ? 'external-isolated' : 'first-party', treeSha256: 'synthetic-unit-boundary-only', packageRoot: root, files: [], moduleKey: key, version: manifest.version, sourcePath: manifest.sourcePath }; };
  const image = { packageRoot: root, root, moduleKey: key, version: manifest.version, sourcePath: manifest.sourcePath, treeSha256: 'synthetic-unit-boundary-only', entryPath, resolveFile: () => entryPath, resolveEntry: () => entryPath };
  const bindings = { firstPartyCleanupFailures: new Set<string>(), frontendRevocations, publishModuleFrontendState: publish, assertRestoreBootAllowedSync() {}, randomUUID, createHash, readFile, path, pathToFileURL,
    nativeHostSurface, createStagedNativeModuleRuntime,
    currentUserMiddleware: (req: any, _res: unknown, next: () => void) => { if (req.get('authorization') === 'Bearer synthetic') req.user = { accountId: 'loader-verified-fixture' };next(); },
    requireAuth: (req: any, res: any, next: () => void) => req.user ? next() : res.status(401).json({ code: 'AUTH_REQUIRED' }),
    recordModuleDiagnostic() {}, logRuntimeError() {}, findModuleManifest: async () => { if (options.failure === 'discovery') throw Error('SYNTHETIC_DISCOVERY_FAILURE'); return manifest; },
    authorizeModuleInstallation: approval, authorizeModuleExecution: approval, prepareFirstPartyExecutionImage: async () => image, resolveBonniProjectRoot: () => root,
    resolveRuntimeModuleEntry: () => ({ entryPath, installPath: manifest.sourcePath!, backendEntry: 'entry.mjs' }), runtimeModuleIdentity: () => manifest,
    assertExternalAddonDeclaration() {}, stageIsolatedAddonRuntime: async () => { throw Object.assign(new Error('MODULE_RUNTIME_CLEANUP_UNCONFIRMED'), { code: 'MODULE_RUNTIME_CLEANUP_UNCONFIRMED' }); },
    isolatedRuntimeKeys: new Set<string>(), usesHubProducts: () => options.failure === 'hub', listInstalledModulesStrict: async () => [], listModuleManifests: async () => [],
    hubInstallationPolicy: () => ({ required: true, enabled: false, appKeys: [] }), isCaptureNativeBridge: () => false,
    ensureAppDatabaseRuntime: async () => { prepareEntered.release(); if (options.gated) await prepareContinue.promise; if (options.failure === 'database') throw Error('SYNTHETIC_DATABASE_FAILURE'); },
    getPrismaClient: () => ({}), syncInventoryProfileGrants: async () => { state.grants++; },
    hubProductsRegistry: { stage: () => runtime('hub') }, hubTreeRegistry: { stage: () => runtime('tree') }, hubInventoryRegistry: { stage: () => runtime('inventory') },
    createStagedModuleNetworkRequestRuntime: () => runtime('network'), createModuleNetworkPolicyAuthorizer: () => ({}), createStagedModuleTwoFactorProviderRuntime: () => runtime('two-factor'),
    normalizeRuntimeModuleCleanup, moduleDatabaseDomain: () => null, createModuleDatabaseRuntime: () => ({ client: {} }),
    guardModuleWrite() {}, withErasureWriteLock: (work: () => unknown) => work(), coreEventBus: {}, createModuleDataAdapterRuntime: () => ({}),
    createModuleServiceAccountRuntime: () => ({}), guardErasurePort: (value: unknown) => value, Router: http.Router, coreLogger: { info() {}, log() {} },
    dynamicRuntime: { publish: (key: string, router: ReturnType<typeof http.Router>, cleanup: (() => Promise<void>) | undefined, current: () => boolean, beforeCommit: () => void) =>
      dynamic.publish(key, router, cleanup, current, () => { beforeCommit(); if (options.failure === 'publish') throw Error('SYNTHETIC_PUBLISH_FAILURE'); }) },
    cancelledModuleLoad: () => ({ status: 'skipped', error: 'MODULE_RUNTIME_LOAD_CANCELLED' }),
  };
  const load = new Function(...Object.keys(bindings), `${compiled}\nreturn loadModule;`)(...Object.values(bindings)) as (module: InstalledModuleSummary, current: () => boolean) => Promise<{ status: string; error?: string }>;
  let inFlight: Promise<{ status: string; error?: string }> | undefined;
  return { state, manifest, nativeHostSurface, frontendRevocations, firstPartyCleanupFailures: bindings.firstPartyCleanupFailures, prepareEntered, prepareContinue, registerEntered, registerContinue,
    grantOld() { frontendRevocations.set(key, publish({ key, version: manifest.version, sourcePath: manifest.sourcePath!, execution: 'first-party' })); },
    load: () => inFlight = load(module, () => state.current), deactivate: () => dynamic.deactivate(key), async close() {
      state.current = false; prepareContinue.release(); registerContinue.release();
      await inFlight?.catch(() => undefined);
      try { await dynamic.deactivate(key); }
      finally {
        frontendRevocations.get(key)?.(); frontendRevocations.delete(key);
        delete (globalThis as Record<string, unknown>)[globalKey]; await rm(root, { recursive: true, force: true });
      }
    } };
}
async function waitForGate(gate: Promise<void>, load: Promise<{ status: string; error?: string }>) {
  await Promise.race([gate, load.then(result => { throw Error(`Loader settled before gate: ${result.error || result.status}`); })]);
}
test('FirstParty frontend commits with routes after authorization, preparation and registration', async () => {
  const f = await fixture({ gated: true });
  try {
    f.grantOld(); const load = f.load(); assert.equal(getModuleFrontendState(f.manifest.key), null);
    await waitForGate(f.prepareEntered.promise, load); assert.equal(getAuthorizedModuleFrontend(f.manifest), null); f.prepareContinue.release();
    await waitForGate(f.registerEntered.promise, load); assert.equal(getModuleFrontendState(f.manifest.key), null); f.registerContinue.release();
    assert.equal((await load).status, 'loaded'); assert.ok(getAuthorizedModuleFrontend(f.manifest));
    await f.deactivate(); assert.equal(getModuleFrontendState(f.manifest.key), null);
  } finally { await f.close(); }
});
for (const failure of ['hub', 'database', 'recheck', 'register', 'activation', 'publish'] as const) test(`FirstParty ${failure} failure leaves no previous or new frontend grant`, async () => {
  const f = await fixture({ failure });
  try { f.grantOld(); assert.equal((await f.load()).status, 'error'); assert.equal(getAuthorizedModuleFrontend(f.manifest), null); assert.equal(f.frontendRevocations.has(f.manifest.key), false); }
  finally { await f.close(); }
});
test('discovery failure revokes an old grant before manifest IO', async () => {
  const f = await fixture({ failure: 'discovery' });
  try { f.grantOld(); await assert.rejects(f.load(), /SYNTHETIC_DISCOVERY_FAILURE/); assert.equal(getModuleFrontendState(f.manifest.key), null); }
  finally { await f.close(); }
});
test('late cancellation never renews the previous live-file grant', async () => {
  const f = await fixture({ gated: true });
  try {
    f.grantOld(); const load = f.load(); await waitForGate(f.prepareEntered.promise, load); f.prepareContinue.release(); await waitForGate(f.registerEntered.promise, load);
    f.state.current = false; f.registerContinue.release(); assert.equal((await load).error, 'MODULE_RUNTIME_LOAD_CANCELLED');
    assert.equal(getModuleFrontendState(f.manifest.key), null); assert.equal(f.state.publications, 1); assert.equal(f.state.grants, 1, 'Canceled registration cannot start its second DB grant synchronization');
  } finally { await f.close(); }
});
test('frontend-only FirstParty packages publish after successful authorization', async () => {
  const f = await fixture({ frontendOnly: true });
  try { assert.equal((await f.load()).status, 'skipped'); assert.ok(getAuthorizedModuleFrontend(f.manifest)); assert.equal(f.state.imports, 0); }
  finally { await f.close(); }
});
test('old runtime cleanup cannot revoke a newer separately published frontend generation', async () => {
  const f = await fixture(); let revokeNew: (() => void) | undefined;
  try {
    assert.equal((await f.load()).status, 'loaded');
    revokeNew = publishModuleFrontendState({ key: f.manifest.key, version: '2', sourcePath: f.manifest.sourcePath!, execution: 'first-party' });
    f.frontendRevocations.set(f.manifest.key, revokeNew); await f.deactivate();
    assert.equal(getModuleFrontendState(f.manifest.key)?.version, '2'); assert.equal(f.frontendRevocations.get(f.manifest.key), revokeNew);
  } finally { revokeNew?.(); await f.close(); }
});

test('cancellation during database preparation stops reauthorization, import and registration', async () => {
  const f = await fixture({ gated: true });
  try {
    const load = f.load(); await waitForGate(f.prepareEntered.promise, load);
    f.state.current = false; f.prepareContinue.release();
    assert.equal((await load).error, 'MODULE_RUNTIME_LOAD_CANCELLED');
    assert.equal(f.state.approvals, 1); assert.equal(f.state.imports, 0); assert.equal(f.state.grants, 0);
    assert.equal(getModuleFrontendState(f.manifest.key), null);
  } finally { await f.close(); }
});

for (const source of ['module', 'port'] as const) for (const value of [undefined, null, false]) {
  test(`FirstParty ${source} cleanup rejects with ${String(value)} and retains the restart fence`, async () => {
    const f = await fixture({ cleanupFailure: { source, value } });
    try {
      assert.equal((await f.load()).status, 'loaded');
      const [result] = await Promise.allSettled([f.deactivate()]);
      assert.equal(result?.status, 'rejected');
      if (result?.status === 'rejected') assert.equal(result.reason, value);
      assert.equal(f.firstPartyCleanupFailures.has(f.manifest.key), true);
      assert.equal(getModuleFrontendState(f.manifest.key), null);
    } finally {
      const [result] = await Promise.allSettled([f.close()]);
      assert.equal(result?.status, 'rejected', 'The same failed cleanup remains an unresolved drain');
      if (result?.status === 'rejected') assert.equal(result.reason, value);
    }
  });
}

for (const failure of ['register-close', 'register', 'external-close'] as const) test(`registration cleanup marker is fenced only for authenticated FirstParty: ${failure}`, async () => {
  const f = await fixture({ failure });
  try {
    assert.equal((await f.load()).status, 'error');
    assert.equal(f.firstPartyCleanupFailures.has(f.manifest.key), failure === 'register-close');
    assert.equal(getModuleFrontendState(f.manifest.key), null);
    if (failure === 'external-close') assert.equal(f.state.imports, 0);
  } finally { await f.close(); }
});

test('real loader publishes native controllers on the existing Host and revokes them with the App lifecycle', async () => {
  const f = await fixture({ nativeModule: true });let host: Awaited<ReturnType<ReturnType<typeof http>['createNestApplication']>> | undefined;
  try {
    assert.equal((await f.load()).status, 'loaded');assert.equal(f.nativeHostSurface!.locals.nativeModules.length, 1);
    host = await f.nativeHostSurface!.createNestApplication();const url = '/api/apps/' + f.manifest.key.slice(4) + '/purchases';
    assert.equal((await host.inject({ method: 'GET', url })).statusCode, 401);
    const accepted = await host.inject({ method: 'GET', url, headers: { authorization: 'Bearer synthetic' } });
    assert.equal(accepted.statusCode, 200);assert.deepEqual(accepted.json(), { actor: 'loader-verified-fixture', native: true });
    await f.deactivate();assert.equal((await host.inject({ method: 'GET', url, headers: { authorization: 'Bearer synthetic' } })).statusCode, 503);
    assert.equal(getModuleFrontendState(f.manifest.key), null);
  } finally { await host?.close();await f.close(); }
});

test('failed native loader publication removes its uninitialised contribution and leaves no frontend grant', async () => {
  const f = await fixture({ nativeModule: true, failure: 'publish' });
  try { assert.equal((await f.load()).status, 'error');assert.equal(f.nativeHostSurface!.locals.nativeModules.length, 0);assert.equal(getModuleFrontendState(f.manifest.key), null); }
  finally { await f.close(); }
});

test('external isolated execution receives no native contribution capability and never imports the in-process entry', async () => {
  const f = await fixture({ nativeModule: true, failure: 'external-close' });
  try { assert.equal((await f.load()).status, 'error');assert.equal(f.state.imports, 0);assert.equal(f.nativeHostSurface!.locals.nativeModules.length, 0); }
  finally { await f.close(); }
});
