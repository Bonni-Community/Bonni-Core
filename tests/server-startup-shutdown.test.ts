import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { beginBoundedServerDrain, completeLocalSupervisorShutdown } from '../apps/backend/src/system/server/local-supervisor-shutdown.ts';
import { createModuleLifecycleQueue } from '../apps/backend/src/core/hub/hub-installation-policy.ts';
import { provisionMessenger } from '../apps/backend/dist/platform/module-manager/install/bundled-messenger.js';

const source = await readFile(new URL('../apps/backend/src/system/server/run-server.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('run-server.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const functions = ['errorDetails', 'registerServer', 'registerStartupServer', 'shutdown', 'startServer'].map(name => {
  const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node, `Production ${name}`); return node.getText(tree);
}).join('\n');
const compiled = ts.transpileModule(functions, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).outputText;
function deferred() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const tick = () => new Promise(resolve => setImmediate(resolve));
type Phase = 'seed' | 'provision' | 'platform' | 'local';

/** Execute the actual startup/listener/shutdown source functions and the real
 * lifecycle queue and supervisor drain. Only external I/O boundaries are
 * controlled; there are no real databases, signals, sockets, or OS probes. */
function fixture(options: { phase?: Phase; pendingPlatformListener?: boolean; rejectLocalStartup?: boolean; rejectLateClose?: boolean } = {}) {
  const gate = deferred(), entered = deferred(), listenerGate = deferred(), listenerEntered = deferred();
  const order: string[] = [], messages: string[] = [], servers: NativeServer[] = [];
  const lifecycle = createModuleLifecycleQueue();
  class NativeServer extends EventEmitter {
    listening = false;
    closes = 0;
    constructor(readonly surface: string) { super(); }
    close(callback: (error?: Error) => void) {
      this.closes++; order.push(`close:${this.surface}:${this.listening ? 'open' : 'pending'}`);
      if (!this.listening) callback(Object.assign(new Error('not running'), { code: 'ERR_SERVER_NOT_RUNNING' }));
      else if (this.surface === 'platform' && options.rejectLateClose) callback(Error('SYNTHETIC_LATE_CLOSE_FAILED'));
      else { this.listening = false; callback(); }
      return this;
    }
    closeIdleConnections() {}
    closeAllConnections() { this.listening = false; }
  }
  function app(surface: string) {
    return { listen(_port: number, hostOrReady: string | (() => void), ready?: () => void) {
      const callback = typeof hostOrReady === 'function' ? hostOrReady : ready;
      assert.ok(callback); order.push(`listen:${surface}`);
      const server = new NativeServer(surface); servers.push(server);
      const opening = surface === 'platform' && options.pendingPlatformListener ? listenerGate.promise : Promise.resolve();
      if (surface === 'platform') listenerEntered.release();
      void opening.then(() => { server.listening = true; order.push(`native-open:${surface}`); callback(); });
      return server;
    } };
  }
  const bindings = {
    servers, runtime: { slotRole: 'active', slotName: 'synthetic', version: 'test' },
    env: { LOCAL_AUTH_PORT: 4311, LOCAL_AUTH_BIND: '127.0.0.1', PORT: 4310, SYSTEM_SERVER_BIND: '127.0.0.1', AUTH_MODE: 'local', OIDC_ENABLED: false },
    logger: { info() {}, error() {}, warn() {} }, applyHttpServerPolicy() {}, assertRestoreBootAllowedSync() {},
    async initializeDatabaseRouting() { order.push('routing'); }, async recoverFinanceReceiverUpgrade() { order.push('recover'); },
    async createLocalSystemApp() {
      if (options.phase === 'local') { entered.release(); await gate.promise; }
      if (options.rejectLocalStartup) throw Error('SYNTHETIC_LOCAL_START_FAILED');
      return app('local');
    },
    async seedSystemDatabase() {
      order.push('seed-enter');
      if (options.phase === 'seed') { entered.release(); await gate.promise; }
      order.push('seed-db-finished');
    },
    async createPlatformApp() {
      order.push('platform-enter');
      if (options.phase === 'platform') { entered.release(); await gate.promise; }
      if (options.phase === 'provision') {
        // The real provisioner has a settings write outside moduleLifecycle.
        // Startup must wait even when its read finishes after queue sealing.
        await provisionMessenger({ active: true,
          findManifest: async () => ({ kind: 'addon', installation: { autoInstall: true } }),
          findInstalled: async () => ({ installed: true, enabled: true }),
          async readState() { entered.release(); await gate.promise; return null; },
          async writeState() { order.push('provision-db-write'); },
          install: async () => { throw Error('UNEXPECTED_INSTALL'); }, activate: async () => { throw Error('UNEXPECTED_ACTIVATE'); },
        });
      }
      order.push('platform-preparation-finished'); return app('platform');
    },
    preloadPersonalDataMasterKeyIfConfigured: () => ({ loaded: false }), getDatabaseOperationStatus: () => ({}),
    startSystemResourceHistory() { order.push('background:history'); }, stopSystemResourceHistory() { order.push('stop-history'); },
    startLoginDiagnosticsCleanup() { order.push('background:login'); }, startErasureCycleWorker() { order.push('background:erasure'); },
    startWebBridgeWorker() { order.push('background:web-bridge'); }, async stopWebBridgeWorker() {},
    async startAppUpdateChecker() { order.push('background:updates'); }, async stopAppUpdateChecker() {},
    startCoreUpdateScheduler() { order.push('background:scheduler'); return {}; },
    async scheduleEmergencyAutoStart() { order.push('background:emergency'); return { scheduled: false, reason: 'EMERGENCY_DISABLED' }; },
    barRealtime: { attach() {}, dispose() {} }, barRealtimeProvider: { attach() {}, async dispose() {} },
    stopModuleLifecycle() { order.push('seal-lifecycle'); return lifecycle.seal(); },
    stopRuntimeModuleLoads() { order.push('seal-loads'); return Promise.resolve(); },
    sealModuleImagePreparation() { order.push('seal-images'); return Promise.resolve(); },
    beginBoundedServerDrain, completeLocalSupervisorShutdown, requiresLocalProcessTreeShutdown: () => true,
    async stopEmergencyBackend() { return { health: { reachable: false }, stopped: true }; },
    async disposeExternalAddonRuntimes() { order.push('external-drain'); },
    async disconnectPrismaClients() { order.push('prisma-disconnect'); },
    async disposeFirstPartyExecutionImages() { order.push('images-dispose'); }, async disposeModuleImageLifetime() { order.push('lifetime-dispose'); },
    async sendSupervisorShutdownMessage(type: string) { order.push(type); messages.push(type); },
    process: { connected: true, send(message: { type: string }) { order.push(message.type); messages.push(message.type); }, exit() { order.push('exit'); } },
  };
  const api = new Function(...Object.keys(bindings), `let shuttingDown=false;let startupWork=Promise.resolve();const startupListeners=[];let startupListenerDrainFailed=false;\n${compiled}\nreturn {shutdown, begin(){startupWork=startServer();void startupWork.catch(()=>undefined);return startupWork;}};`)(...Object.values(bindings)) as {
    shutdown(signal: string, requestId: string): Promise<void>; begin(): Promise<void>;
  };
  return { ...api, gate, entered, listenerGate, listenerEntered, order, messages, servers, lifecycle };
}

for (const phase of ['seed', 'provision', 'platform'] as const) test(`shutdown waits admitted ${phase} work before Prisma/images/ACK and never starts a later listener`, { timeout: 5000 }, async () => {
  const f = fixture({ phase }), startup = f.begin(); await f.entered.promise;
  const stopping = f.shutdown('SUPERVISOR_UPDATE', 'synthetic');
  const shutdownIndex = f.order.indexOf('seal-lifecycle');
  assert.ok(shutdownIndex >= 0); assert.ok(f.order.includes('seal-loads')); assert.ok(f.order.includes('seal-images'));
  await assert.rejects(f.lifecycle(async () => { throw Error('LATE_OPERATION'); }), { code: 'MODULE_LIFECYCLE_STOPPING' });
  await tick(); assert.equal(f.order.includes('prisma-disconnect'), false); assert.equal(f.messages.length, 0);
  f.gate.release(); await startup; await stopping;
  const lateWork = phase === 'seed' ? 'seed-db-finished' : phase === 'provision' ? 'provision-db-write' : 'platform-preparation-finished';
  assert.ok(f.order.indexOf(lateWork) < f.order.indexOf('prisma-disconnect'));
  assert.equal(f.order.includes('listen:platform'), false);
  assert.equal(f.order.slice(shutdownIndex).some(value => value.startsWith('background:')), false);
  assert.equal(f.messages.includes('BONNI_BACKEND_READY'), false);
  assert.deepEqual(f.messages, ['BONNI_BACKEND_SHUTDOWN_ACCEPTED', 'BONNI_BACKEND_SHUTDOWN_COMPLETE']);
  assert.ok(f.order.indexOf('lifetime-dispose') < f.order.indexOf('BONNI_BACKEND_SHUTDOWN_ACCEPTED'));
  assert.ok(f.servers.every(server => !server.listening));
});
test('native listener startup already in flight is closed after its real ready callback and before enddrain/ACK', { timeout: 5000 }, async () => {
  const f = fixture({ pendingPlatformListener: true }), startup = f.begin(); await f.listenerEntered.promise;
  const stopping = f.shutdown('SUPERVISOR_UPDATE', 'synthetic');
  await tick(); assert.equal(f.order.includes('prisma-disconnect'), false); assert.equal(f.messages.length, 0);
  const shutdownIndex = f.order.indexOf('seal-lifecycle');
  f.listenerGate.release(); await startup; await stopping;
  const platform = f.servers.find(server => server.surface === 'platform')!;
  assert.ok(platform.closes >= 2, 'The early ERR_SERVER_NOT_RUNNING cannot acknowledge later native startup');
  assert.equal(platform.listening, false);
  assert.equal(f.order.slice(shutdownIndex).some(value => value.startsWith('background:')), false);
  assert.equal(f.messages.includes('BONNI_BACKEND_READY'), false);
  assert.ok(f.order.indexOf('native-open:platform') < f.order.indexOf('prisma-disconnect'));
  assert.deepEqual(f.messages, ['BONNI_BACKEND_SHUTDOWN_ACCEPTED', 'BONNI_BACKEND_SHUTDOWN_COMPLETE']);
});
test('shutdown before local startup rejects cannot wait on itself or publish a local/platform listener', { timeout: 5000 }, async () => {
  const f = fixture({ phase: 'local', rejectLocalStartup: true }), startup = f.begin();
  const rejected = assert.rejects(startup, /SYNTHETIC_LOCAL_START_FAILED/); await f.entered.promise;
  const stopping = f.shutdown('SUPERVISOR_UPDATE', 'synthetic');
  await tick(); assert.equal(f.order.includes('prisma-disconnect'), false);
  f.gate.release(); await rejected; await stopping;
  assert.equal(f.servers.length, 0); assert.equal(f.messages.includes('BONNI_BACKEND_READY'), false);
  assert.deepEqual(f.messages, ['BONNI_BACKEND_SHUTDOWN_ACCEPTED', 'BONNI_BACKEND_SHUTDOWN_COMPLETE']);
});

test('an unconfirmed close after late native startup blocks Prisma/images and every supervisor acknowledgement', { timeout: 5000 }, async () => {
  const f = fixture({ pendingPlatformListener: true, rejectLateClose: true }), startup = f.begin();
  const rejectedStartup = assert.rejects(startup, /SYNTHETIC_LATE_CLOSE_FAILED/);
  await f.listenerEntered.promise;
  const stopping = f.shutdown('SUPERVISOR_UPDATE', 'synthetic');
  const rejectedShutdown = assert.rejects(stopping, /SERVER_STARTUP_DRAIN_UNCONFIRMED/);
  await tick(); assert.equal(f.order.includes('prisma-disconnect'), false); assert.equal(f.messages.length, 0);
  f.listenerGate.release(); await rejectedStartup; await rejectedShutdown;
  assert.equal(f.order.includes('prisma-disconnect'), false); assert.equal(f.order.includes('images-dispose'), false);
  assert.equal(f.order.includes('exit'), false); assert.equal(f.messages.length, 0);
});
