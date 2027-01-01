import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function functions(file: string, names: string[]) {
  const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return ts.transpileModule(names.map(name => {
    const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node, `Production function ${name}`);
    return node.getText(tree).replace(/^export\s+/, '');
  }).join('\n'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).outputText;
}
function deferred() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const loaderFile = 'apps/backend/src/platform/module-manager/loader/module-runtime.service.ts';
const generationSource = await functions('apps/backend/src/platform/module-manager/loader/module-load-generation.ts', ['createModuleLoadGenerations']);
const queueSource = await functions('apps/backend/src/core/hub/hub-installation-policy.ts', ['createModuleLifecycleQueue']);
const cleanupSource = await functions('apps/backend/src/platform/module-manager/loader/dynamic-module-runtime.ts', ['onceRuntimeModuleCleanup', 'normalizeRuntimeModuleCleanup']);
const loaderSource = await functions(loaderFile, ['firstPartyCleanup', 'runtimeDrainUnconfirmed', 'cleanupFencedModule', 'cancelledModuleLoad', 'moduleConfiguration', 'recordRuntimeModule', 'ensureModuleLoaded', 'deactivateRuntimeModule', 'stopRuntimeModuleLoads']);
const module = { key: 'addon.synthetic', kind: 'addon', name: 'Synthetic', version: '1', enabled: true, backendEntry: 'entry.js' };

function runtimeFixture(options: { cleanupFailure?: boolean; cleanupValue?: { value: unknown }; load?: (current: () => boolean) => Promise<Record<string, unknown>> } = {}) {
  const loadingModules = new Map(), deactivationBarriers = new Map(), moduleAttempts = new Map();
  const firstPartyCleanupFailures = new Set<string>(), managedRuntimeKeys = new Set<string>(), isolatedRuntimeKeys = new Set<string>();
  const frontendRevocations = new Map<string, () => void>();
  const diagnostics: Record<string, unknown>[] = [];
  const state = { routes: false, loads: 0, deactivated: 0, externalDrains: 0 };
  const bindings = { loadingModules, deactivationBarriers, moduleAttempts, firstPartyCleanupFailures, managedRuntimeKeys, isolatedRuntimeKeys, frontendRevocations,
    hasDisposedBundle: () => false, isRuntimeBundleRestartRequired: () => false,
    LOAD_CANCELLED: 'MODULE_RUNTIME_LOAD_CANCELLED',
    dynamicRuntime: { hasRoute: () => state.routes, activate() {}, async deactivate() { state.deactivated++; state.routes = false; if (options.cleanupValue) throw options.cleanupValue.value; if (options.cleanupFailure) throw Error('CLEANUP_FAILED'); } },
    async disposeExternalAddonModule() { state.externalDrains++; },
    recordModuleDiagnostic(_key: string, value: Record<string, unknown>) { diagnostics.push(value); },
    async loadModule(_module: unknown, current: () => boolean) { state.loads++; return options.load ? options.load(current) : { ...module, status: 'loaded' }; },
  };
  const runtime = new Function(...Object.keys(bindings), `${generationSource}\n${cleanupSource}\nlet moduleRuntimeStopping=false;let runtimeDrain;let lastLoadedModules=[];const loadGenerations=createModuleLoadGenerations();\n${loaderSource}\nreturn {ensureModuleLoaded,deactivateRuntimeModule,stopRuntimeModuleLoads,firstPartyCleanup};`)(...Object.values(bindings));
  return { runtime, state, diagnostics, loadingModules, deactivationBarriers, firstPartyCleanupFailures, frontendRevocations };
}

test('lifecycle seal closes admission synchronously and drains previously queued operations after rejection', async () => {
  const queue = new Function(`${queueSource}\nreturn createModuleLifecycleQueue();`)();
  const gate = deferred(), order: string[] = [];
  const first = queue(async () => { order.push('first'); await gate.promise; throw Error('FIRST_FAILED'); });
  const rejected = assert.rejects(first, /FIRST_FAILED/);
  const second = queue(async () => { order.push('second'); return 2; });
  let drained = false;
  const drain = queue.seal().then(() => { drained = true; });
  await assert.rejects(queue(async () => { order.push('late'); }), { code: 'MODULE_LIFECYCLE_STOPPING' });
  assert.equal(drained, false); gate.release(); await rejected; assert.equal(await second, 2); await drain;
  assert.deepEqual(order, ['first', 'second']);
});

test('once cleanup revokes synchronously, shares the barrier under reentrancy, and retains rejection', async () => {
  const normalize = new Function(`${cleanupSource}\nreturn normalizeRuntimeModuleCleanup;`)();
  const gate = deferred(); let revoked = false, calls = 0, reentrant: unknown;
  const cleanup = normalize(() => { revoked = true; calls++; reentrant = cleanup(); return gate.promise.then(() => { throw Error('DISPOSAL_FAILED'); }); });
  const first = cleanup(); assert.equal(revoked, true); assert.equal(reentrant, first); assert.equal(cleanup(), first);
  gate.release(); await assert.rejects(first, /DISPOSAL_FAILED/); await assert.rejects(cleanup(), /DISPOSAL_FAILED/); assert.equal(calls, 1);
});

test('runtime stop immediately invalidates admitted loads and waits for unpublished cleanup', async () => {
  const entered = deferred(), release = deferred(), cleanupEntered = deferred(), cleanupRelease = deferred();
  const f = runtimeFixture({ load: async current => { entered.release(); await release.promise; assert.equal(current(), false); cleanupEntered.release(); await cleanupRelease.promise; return { ...module, status: 'skipped', error: 'MODULE_RUNTIME_LOAD_CANCELLED' }; } });
  let revoked = false; f.frontendRevocations.set(module.key, () => { revoked = true; });
  const loading = f.runtime.ensureModuleLoaded(module); await entered.promise;
  let drained = false; const drain = f.runtime.stopRuntimeModuleLoads().then(() => { drained = true; });
  assert.equal(revoked, true); assert.equal(f.frontendRevocations.size, 0);
  assert.equal((await f.runtime.ensureModuleLoaded(module)).error, 'MODULE_RUNTIME_LOAD_CANCELLED'); assert.equal(f.state.loads, 1);
  release.release(); await Promise.race([cleanupEntered.promise, loading.then(() => { throw Error('Load settled before cleanup gate'); })]);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(drained, false);
  cleanupRelease.release(); await loading; await drain; assert.equal(f.loadingModules.size, 0); assert.equal(f.deactivationBarriers.size, 0);
});

test('failed drain reports error and never records unloaded', async () => {
  const f = runtimeFixture({ cleanupFailure: true });
  await assert.rejects(f.runtime.deactivateRuntimeModule(module.key), { code: 'MODULE_RUNTIME_DRAIN_UNCONFIRMED' });
  assert.ok(f.state.externalDrains > 0, 'A failed route cleanup must still drain isolated processes');
  assert.equal(f.diagnostics.some(row => row.status === 'unloaded'), false);
  assert.deepEqual(f.diagnostics.at(-1), { status: 'error', phase: 'deactivate', errorCode: 'MODULE_RUNTIME_DRAIN_UNCONFIRMED' });
});

test('failed FirstParty cleanup fences retry before and after a deactivation barrier', async () => {
  const f = runtimeFixture(), gate = deferred();
  f.deactivationBarriers.set(module.key, gate.promise);
  const waiting = f.runtime.ensureModuleLoaded(module);
  const cleanup = f.runtime.firstPartyCleanup(module.key, () => { throw Error('PACKAGE_CLEANUP_FAILED'); });
  await assert.rejects(cleanup(), /PACKAGE_CLEANUP_FAILED/); gate.release();
  assert.equal((await waiting).error, 'MODULE_RUNTIME_DRAIN_UNCONFIRMED'); assert.equal(f.state.loads, 0);
  f.deactivationBarriers.clear(); assert.equal((await f.runtime.ensureModuleLoaded(module, true)).error, 'MODULE_RUNTIME_DRAIN_UNCONFIRMED');
  await assert.rejects(f.runtime.stopRuntimeModuleLoads(), { code: 'MODULE_RUNTIME_DRAIN_UNCONFIRMED' });
  assert.equal(f.diagnostics.some(row => row.status === 'unloaded'), false);
});

const shutdownSource = await functions('apps/backend/src/system/server/run-server.ts', ['shutdown']);
const supervisorSource = await functions('apps/backend/src/system/server/local-supervisor-shutdown.ts', ['completeLocalSupervisorShutdown']);
function shutdownFixture(failDrain = false) {
  const runtimeGate = deferred(), prismaGate = deferred(), stoppingGate = deferred();
  const order: string[] = [], messages: string[] = [];
  const bindings = {
    runtime: { slotName: 'synthetic', slotRole: 'active', version: 'test' }, servers: [], startupWork: Promise.resolve(), startupListenerDrainFailed: false,
    stopModuleLifecycle() { order.push('seal-lifecycle'); return Promise.resolve(); },
    stopRuntimeModuleLoads() { order.push('seal-loads'); return runtimeGate.promise.then(() => { if (failDrain) throw Error('UNCONFIRMED'); }); },
    sealModuleImagePreparation() { order.push('seal-images'); return Promise.resolve(); },
    stopSystemResourceHistory() { order.push('stop-history'); }, stopAppUpdateChecker() { return stoppingGate.promise; },
    barRealtime: { dispose() {} }, barRealtimeProvider: { async dispose() {} }, async stopWebBridgeWorker() {},
    logger: { info() {} }, requiresLocalProcessTreeShutdown: () => true,
    async beginBoundedServerDrain() { order.push('listeners'); return []; },
    async stopEmergencyBackend() { order.push('emergency'); return { health: { reachable: false }, stopped: true }; },
    async disposeExternalAddonRuntimes() { order.push('external'); },
    async disconnectPrismaClients() { order.push('prisma'); await prismaGate.promise; },
    async disposeFirstPartyExecutionImages() { order.push('images'); }, async disposeModuleImageLifetime() { order.push('lifetime'); },
    async sendSupervisorShutdownMessage(message: string) { messages.push(message); }, process: { exit() { order.push('exit'); } },
  };
  const shutdown = new Function(...Object.keys(bindings), `${supervisorSource}\nlet shuttingDown=false;\n${shutdownSource}\nreturn shutdown;`)(...Object.values(bindings));
  return { shutdown, runtimeGate, prismaGate, stoppingGate, order, messages };
}

test('supervisor shutdown seals admission synchronously and retains images until runtime and Prisma drain', async () => {
  const f = shutdownFixture();
  const stopped = f.shutdown('SUPERVISOR_UPDATE', 'synthetic');
  assert.deepEqual(f.order, ['seal-lifecycle', 'seal-loads', 'seal-images', 'stop-history']);
  f.stoppingGate.release(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.order.includes('prisma'), false);
  f.runtimeGate.release(); await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.order.includes('prisma')); assert.equal(f.order.includes('images'), false); assert.deepEqual(f.messages, []);
  f.prismaGate.release(); await stopped;
  assert.deepEqual(f.order.slice(-5), ['external', 'prisma', 'images', 'lifetime', 'exit']);
  assert.deepEqual(f.messages, ['BONNI_BACKEND_SHUTDOWN_ACCEPTED', 'BONNI_BACKEND_SHUTDOWN_COMPLETE']);
});

test('unconfirmed runtime drain blocks Prisma, image deletion and supervisor acknowledgement', async () => {
  const f = shutdownFixture(true); const stopped = f.shutdown('SUPERVISOR_UPDATE', 'synthetic');
  f.runtimeGate.release(); f.stoppingGate.release(); f.prismaGate.release();
  await assert.rejects(stopped, /MODULE_RUNTIME_DRAIN_UNCONFIRMED/);
  assert.equal(f.order.includes('prisma'), false); assert.equal(f.order.includes('images'), false); assert.equal(f.order.includes('exit'), false);
  assert.deepEqual(f.messages, []);
});

const dynamicSource = await functions('apps/backend/src/platform/module-manager/loader/dynamic-module-runtime.ts', ['createDynamicModuleRuntime']);
test('route removal retains an unconfirmed cleanup and retries it before admitting replacement', async () => {
  const createRuntime = new Function('getDiagnosticRequest', 'isDiagnosticModuleKey', `${dynamicSource}\nreturn createDynamicModuleRuntime;`)(() => undefined, () => false);
  const runtime = createRuntime(async () => ['addon.synthetic']);
  let calls = 0;
  await runtime.publish(module.key, () => {}, () => { calls++; if (calls === 1) throw Error('TREE_STILL_PRESENT'); });
  const stopped = runtime.deactivate(module.key); assert.equal(runtime.hasRoute(module.key), false);
  await assert.rejects(stopped, /TREE_STILL_PRESENT/); assert.equal(calls, 1);
  await runtime.deactivate(module.key); assert.equal(calls, 2);
  assert.equal(await runtime.publish(module.key, () => {}), true);
});

test('failed unpublished cleanup remains fenced after an activation failure', async () => {
  const createRuntime = new Function('getDiagnosticRequest', 'isDiagnosticModuleKey', `${dynamicSource}\nreturn createDynamicModuleRuntime;`)(() => undefined, () => false);
  const runtime = createRuntime(async () => ['addon.synthetic']);
  let calls = 0;
  await assert.rejects(runtime.publish(module.key, () => {}, () => { calls++; throw Error('CLEANUP_UNCONFIRMED'); }, () => true,
    () => { throw Error('ACTIVATION_FAILED'); }), /ACTIVATION_FAILED/);
  assert.equal(runtime.hasRoute(module.key), false); assert.equal(calls, 1);
  await assert.rejects(runtime.publish(module.key, () => {}), /CLEANUP_UNCONFIRMED/);
  assert.equal(runtime.hasRoute(module.key), false); assert.equal(calls, 2);
});

for (const value of [undefined, null, false]) test(`deactivation rejects even a falsy cleanup reason ${String(value)}`, async () => {
  const f = runtimeFixture({ cleanupValue: { value } });
  await assert.rejects(f.runtime.deactivateRuntimeModule(module.key), { code: 'MODULE_RUNTIME_DRAIN_UNCONFIRMED' });
  assert.equal(f.diagnostics.some(row => row.status === 'unloaded'), false);
  assert.equal(f.diagnostics.at(-1)?.status, 'error');
});
