import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import ts from 'typescript';
import { AddonSandboxUnavailable, type SpawnedSandbox } from '../apps/backend/src/platform/module-manager/external-runtime/linux-sandbox.ts';

const source = await readFile(new URL('../apps/backend/src/platform/module-manager/external-runtime/linux-sandbox.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('linux-sandbox.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = ['drainUnconfirmed', 'namespaceProcessIdentity', 'namespaceEnded', 'reserveSandbox', 'releaseClosedSandbox', 'drainTrackedSandboxes', 'drainAddonSandboxRoot', 'drainAllAddonSandboxes',
  'getAddonSandboxActivity', 'spawned', 'preflight', 'launchAddonSandbox'];
const compiled = ts.transpileModule(names.map(name => {
  const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node); return node.getText(tree).replace(/^export\s+/, '');
}).join('\n'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).outputText;
type Mode = 'valid' | 'bad-info' | 'preflight' | 'monitor-only-close';
type FakeChild = EventEmitter & {
  pid: number; namespacePid: number; namespaceAlive: boolean; namespaceIdentity: string; closed: boolean; allowKill: boolean;
  stdout: EventEmitter; stderr: EventEmitter; info: EventEmitter & { readable: boolean }; stdin: { end(): void };
  stdio: unknown[]; kill(signal: NodeJS.Signals): boolean; close(keepNamespace?: boolean): void;
};
type Harness = {
  spawned(executable: string, args: string[], wallTimeMs: number, root: string, observe?: (child: FakeChild) => void): Promise<SpawnedSandbox>;
  launchAddonSandbox(options: { snapshotRoot: string; entry: string; bootstrapFile: string }): Promise<SpawnedSandbox>;
  drainAddonSandboxRoot(root: string): Promise<void>; drainAllAddonSandboxes(): Promise<void>;
  getAddonSandboxActivity(root: string): { reserved: number; active: number; unconfirmed: number };
};
/** Execute real launcher/control-flow functions; replace only OS primitives.
 * This proves bookkeeping/error handling, not the existing Linux OS boundary. */
function fixture(options: { canKill?: boolean; descriptorFailure?: boolean; filterGate?: Promise<void>; reapDelay?: number; zombie?: boolean } = {}) {
  const children: FakeChild[] = [], modes: Mode[] = [];
  const tracked = new Map(), signals: Array<{ pid: number; signal: unknown }> = [];
  const spawn = () => {
    const mode = modes.shift() ?? 'valid', child = new EventEmitter() as FakeChild;
    child.pid = 1000 + children.length; child.namespacePid = 2000 + children.length;
    child.namespaceIdentity = String(3000 + children.length);
    child.namespaceAlive = true; child.closed = false; child.allowKill = options.canKill ?? true;
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.info = Object.assign(new EventEmitter(), { readable: true });
    child.close = (keepNamespace = false) => {
      if (!keepNamespace) { if (options.reapDelay) setTimeout(() => { child.namespaceAlive = false; }, options.reapDelay); else child.namespaceAlive = false; }
      if (child.closed) return; child.closed = true; child.emit('close', 0, null);
    };
    child.kill = () => { if (child.allowKill) setImmediate(() => child.close()); return true; };
    child.stdin = { end() { if (mode === 'preflight') { child.stdout.emit('data', Buffer.from('{"net":2}')); child.close(); } } };
    child.stdio = [child.stdin, child.stdout, child.stderr, {}, child.info]; children.push(child);
    setImmediate(() => {
      child.emit('spawn');
      child.info.emit('data', Buffer.from(mode === 'bad-info' ? '{}' : JSON.stringify({ 'child-pid': child.namespacePid })));
      child.info.emit('end'); if (mode === 'monitor-only-close') child.close(true);
    });
    return child;
  };
  const processBoundary = { kill(pid: number, signal: unknown) {
    signals.push({ pid, signal });
    const child = children.find(value => value.namespacePid === pid || -value.pid === pid);
    if (!child || signal === 0 && !child.namespaceAlive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    if (signal !== 0 && child.allowKill) { if (!options.reapDelay) child.namespaceAlive = false; setImmediate(() => child.close()); }
    return true;
  } };
  const bindings = { path, trackedAddonSandboxes: tracked, MAX_ACTIVE_ADDON_SANDBOXES: 2, AddonSandboxUnavailable,
    filterDescriptor: async () => { await options.filterGate; return { fd: 3, async close() { if (options.descriptorFailure) throw Error('SYNTHETIC_DESCRIPTOR_CLOSE_FAILURE'); } }; },
    spawn, process: processBoundary,
    readFileSync: (file: string) => {
      const pid = Number(file.split('/')[2]), child = children.find(value => value.namespacePid === pid);
      if (!child?.namespaceAlive) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      return `${pid} (namespace (init)) ` + [options.zombie ? 'Z' : 'S', ...Array.from({ length: 18 }, () => '0'), child.namespaceIdentity, '0'].join(' ');
    },
    setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay === 3000 ? 40 : delay === 100 ? 1 : delay), clearTimeout,
    stat: async () => ({ ino: 1 }), command: () => [], preflightCode: '', emptyEnvironment: '',
    limitsFor: () => ({ wallTimeMs: 60_000 }), inputs: async (input: { snapshotRoot: string }) => ({ root: input.snapshotRoot, relative: 'index.mjs' }),
    runtime: Promise.resolve({ prlimit: '/trusted/test-prlimit' }), discoverRuntime: async () => ({ prlimit: '/trusted/test-prlimit' }),
    assertAddonParentPolicy: async () => 'native',
    unavailable() { throw new AddonSandboxUnavailable(); },
  };
  const api = new Function(...Object.keys(bindings), `${compiled}\nreturn {${['spawned', 'launchAddonSandbox', 'drainAddonSandboxRoot', 'drainAllAddonSandboxes', 'getAddonSandboxActivity'].join(',')}};`)(...Object.values(bindings)) as Harness;
  return { ...api, children, modes, signals, async close() { for (const child of children) { child.allowKill = true; child.close(); } try { await api.drainAllAddonSandboxes(); } finally { tracked.clear(); } } };
}
test('missing namespace metadata retains the hidden child/root and refuses even a closed monitor as proof', async () => {
  const f = fixture({ canKill: false, descriptorFailure: true }); f.modes.push('bad-info');
  try {
    await assert.rejects(f.launchAddonSandbox({ snapshotRoot: '/snapshot/a', entry: 'index.mjs', bootstrapFile: '/trusted/bootstrap' }), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
    assert.deepEqual(f.getAddonSandboxActivity('/snapshot/a'), { reserved: 0, active: 1, unconfirmed: 1 });
    f.children[0]!.close(true);
    await assert.rejects(f.drainAddonSandboxRoot('/snapshot/a'), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
    assert.equal(f.children[0]?.namespaceAlive, true);
    assert.equal(f.getAddonSandboxActivity('/snapshot/a').unconfirmed, 1);
  } finally { await assert.rejects(f.close(), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' }); }
});
test('global capacity includes unconfirmed children across roots and is released only after closed proof', async () => {
  const f = fixture({ canKill: false });
  try {
    await f.spawned('/trusted', [], 60_000, '/snapshot/a'); await f.spawned('/trusted', [], 60_000, '/snapshot/b');
    await assert.rejects(f.spawned('/trusted', [], 60_000, '/snapshot/c'), { code: 'MODULE_SANDBOX_CAPACITY', statusCode: 429 });
    assert.equal(f.children.length, 2);
    await assert.rejects(f.drainAddonSandboxRoot('/snapshot/a'), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
    await assert.rejects(f.spawned('/trusted', [], 60_000, '/snapshot/c'), { code: 'MODULE_SANDBOX_CAPACITY' });
    f.children[0]!.allowKill = true; await f.drainAddonSandboxRoot('/snapshot/a');
    const third = await f.spawned('/trusted', [], 60_000, '/snapshot/c'); assert.ok(third);
    await assert.rejects(f.drainAllAddonSandboxes(), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
    f.children[1]!.allowKill = true; f.children[2]!.allowKill = true; await f.drainAllAddonSandboxes();
    assert.ok(f.children.every(child => child.closed));
  } finally { await f.close(); }
});
test('reservations are atomic before descriptor awaits and a drain cancels a late spawn', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture({ filterGate: gate });
  try {
    const a = f.spawned('/trusted', [], 60_000, '/snapshot/a'), b = f.spawned('/trusted', [], 60_000, '/snapshot/b');
    const aRejected = assert.rejects(a, { code: 'MODULE_SANDBOX_UNAVAILABLE' });
    assert.deepEqual(f.getAddonSandboxActivity('/snapshot/a'), { reserved: 1, active: 0, unconfirmed: 0 });
    await assert.rejects(f.spawned('/trusted', [], 60_000, '/snapshot/c'), { code: 'MODULE_SANDBOX_CAPACITY' });
    assert.equal(f.children.length, 0);
    const drain = f.drainAddonSandboxRoot('/snapshot/a'); release(); await drain; await aRejected; await b;
    assert.equal(f.children.length, 1); assert.equal(f.getAddonSandboxActivity('/snapshot/a').active, 0);
  } finally { release(); await f.close(); }
});
test('monitor close alone cannot free a live PID namespace and a retry still targets namespace PID1', async () => {
  const f = fixture({ canKill: false }); f.modes.push('monitor-only-close');
  try {
    const handle = await f.spawned('/trusted', [], 60_000, '/snapshot/a'); await handle.closed;
    assert.equal(f.getAddonSandboxActivity('/snapshot/a').unconfirmed, 1);
    await assert.rejects(f.drainAddonSandboxRoot('/snapshot/a'), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
    f.children[0]!.allowKill = true; await f.drainAddonSandboxRoot('/snapshot/a');
    assert.ok(f.signals.some(signal => signal.pid === f.children[0]!.namespacePid && signal.signal === 'SIGKILL'));
    assert.equal(f.children[0]?.namespaceAlive, false);
  } finally { await f.close(); }
});
test('successful preflight yields its global slot before the actual worker reserves one', async () => {
  const f = fixture(); f.modes.push('preflight', 'valid');
  try {
    const handle = await f.launchAddonSandbox({ snapshotRoot: '/snapshot/a', entry: 'index.mjs', bootstrapFile: '/trusted/bootstrap' });
    assert.equal(f.children.length, 2); assert.equal(f.children[0]?.closed, true);
    assert.deepEqual(f.getAddonSandboxActivity('/snapshot/a'), { reserved: 0, active: 1, unconfirmed: 0 });
    await handle.killTree(); await f.drainAllAddonSandboxes();
  } finally { await f.close(); }
});
test('a recycled PID is never signalled by a later drain of the original closed sandbox', async () => {
  const f = fixture({ canKill: false }); f.modes.push('monitor-only-close');
  try {
    const handle = await f.spawned('/trusted', [], 60_000, '/snapshot/a'); await handle.closed;
    f.children[0]!.namespaceIdentity = '999999';
    const signalsBefore = f.signals.filter(signal => signal.signal === 'SIGKILL').length;
    await f.drainAddonSandboxRoot('/snapshot/a');
    assert.equal(f.signals.filter(signal => signal.signal === 'SIGKILL').length, signalsBefore);
    assert.equal(f.getAddonSandboxActivity('/snapshot/a').unconfirmed, 0);
    assert.equal(f.children[0]?.namespaceAlive, true, 'unrelated reused process is untouched');
  } finally { await f.close(); }
});

test('monitor close waits for the actual delayed PID/starttime reap before releasing its lease', async () => {
  const f = fixture({ reapDelay: 18 });
  try {
    const handle = await f.spawned('/trusted', [], 60_000, '/snapshot/a');
    const started = Date.now(); await handle.killTree();
    assert.ok(Date.now() - started >= 15); assert.equal(f.children[0]?.namespaceAlive, false);
    assert.deepEqual(f.getAddonSandboxActivity('/snapshot/a'), { reserved: 0, active: 0, unconfirmed: 0 });
  } finally { await f.close(); }
});
test('a zombie with the original starttime is still an unconfirmed namespace lease', async () => {
  const f = fixture({ canKill: false, zombie: true }); f.modes.push('monitor-only-close');
  try {
    const handle = await f.spawned('/trusted', [], 60_000, '/snapshot/a'); await handle.closed;
    await assert.rejects(handle.killTree(), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
    assert.equal(f.getAddonSandboxActivity('/snapshot/a').unconfirmed, 1);
  } finally { await f.close(); }
});
test('preflight confirms delayed namespace reap before it permits a real worker reservation', async () => {
  const f = fixture({ reapDelay: 18 }); f.modes.push('preflight', 'valid');
  try {
    const handle = await f.launchAddonSandbox({ snapshotRoot: '/snapshot/a', entry: 'index.mjs', bootstrapFile: '/trusted/bootstrap' });
    assert.equal(f.children[0]?.namespaceAlive, false); assert.equal(f.children.length, 2);
    await handle.killTree();
  } finally { await f.close(); }
});
