import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createExternalAddonHost, type ExternalAddonHostOptions } from '../apps/backend/src/platform/module-manager/external-runtime/host.ts';
import { boundedJson, externalAddonDeclarationSchema, externalAddonRequestSchema, externalAddonResponseSchema, moduleApiNamespace,
  type ExternalAddonRequest } from '../apps/backend/src/platform/module-manager/external-runtime/contracts.ts';
import type { SpawnedSandbox } from '../apps/backend/src/platform/module-manager/external-runtime/linux-sandbox.ts';

const request: ExternalAddonRequest = { kind: 'service', id: 'compute', version: 'example.compute/v1', operation: 'sum', input: { value: 7 } };
function fixture(mode: string, extra: Partial<ExternalAddonHostOptions> = {}, faults = { failedKills: 0, unverifiedKills: 0 }) {
  const children: ChildProcessWithoutNullStreams[] = [];
  const frames: unknown[] = [];
  const launch = async (): Promise<SpawnedSandbox> => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/external-addon-protocol-worker.mjs', import.meta.url)), mode], { env: {}, stdio: 'pipe' });
    children.push(child);
    const original = child.stdin.write.bind(child.stdin);
    child.stdin.write = ((chunk: string | Buffer, ...args: unknown[]) => {
      frames.push(JSON.parse(String(chunk)));
      return (original as (...arguments_: unknown[]) => boolean)(chunk, ...args);
    }) as typeof child.stdin.write;
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    const number = children.length;
    return { child, closed, async killTree() {
      if (number > 1 && faults.failedKills-- > 0) throw Error('SYNTHETIC_KILL_FAILURE');
      if (number > 1 && faults.unverifiedKills-- > 0) return;
      child.kill('SIGKILL'); await closed;
    } };
  };
  const host = createExternalAddonHost({ moduleKey: 'addon.synthetic', snapshotRoot: '/test-only', entry: 'index.mjs', launch, ...extra });
  return { host, children, frames, faults };
}
test('external declaration owns only relative module routes, exact profiles and JSON/text messages', () => {
  assert.equal(moduleApiNamespace('addon.synthetic'), '/api/addons/synthetic');
  assert.equal(moduleApiNamespace('plugin.synthetic'), '/api/plugins/synthetic');
  for (const path of ['/api/system/auth', '/../escape', '/x/*', '/x?token=1', '/x/:a/:a', '//other']) {
    assert.equal(externalAddonDeclarationSchema.safeParse({ contractVersion: 'bonni.external-addon/v1', routes: [{ method: 'GET', path }] }).success, false, path);
  }
  const declaration = externalAddonDeclarationSchema.parse({ contractVersion: 'bonni.external-addon/v1', routes: [{ method: 'GET', path: '/status/:id', profile: 'viewer' }] });
  assert.deepEqual(declaration.capabilities, []);
  assert.equal(declaration.routes[0]?.body, 'none');
  assert.equal(externalAddonDeclarationSchema.safeParse({ ...declaration, privileged: true }).success, false);
  assert.equal(externalAddonDeclarationSchema.safeParse({ ...declaration, routes: [{ method: 'GET', path: '/', body: 'json' }] }).success, false);
  assert.equal(externalAddonRequestSchema.safeParse({ ...request, actor: { accountId: 'admin' } }).success, false);
  assert.equal(externalAddonResponseSchema.safeParse({ kind: 'http', status: 200, contentType: 'application/json', body: {}, headers: { 'set-cookie': 'evil' } }).success, false);
});
test('JSON boundary rejects getters, cycles, dangerous keys, oversized and excessive depth', () => {
  let getterCalls = 0;
  const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { getterCalls++; return 'secret'; } });
  assert.throws(() => boundedJson(getter)); assert.equal(getterCalls, 0);
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  assert.throws(() => boundedJson(cyclic));
  assert.throws(() => boundedJson(JSON.parse('{"__proto__":{"admin":true}}')));
  assert.throws(() => boundedJson('x'.repeat(100), 10));
  let deep: unknown = {}; for (let index = 0; index < 30; index++) deep = { child: deep };
  assert.throws(() => boundedJson(deep));
});
test('readiness and every invocation use fresh workers, bound nonces and no caller secrets', async () => {
  const f = fixture('echo');
  try {
    await assert.rejects(f.host.invoke(request), { code: 'EXTERNAL_ADDON_NOT_READY' });
    await f.host.ready();
    assert.deepEqual(await f.host.invoke(request), { kind: 'service', output: { value: 7 } });
    assert.deepEqual(await f.host.invoke(request), { kind: 'service', output: { value: 7 } });
    assert.equal(f.children.length, 3);
    assert.ok(f.children.every(child => child.exitCode !== null || child.signalCode !== null));
    const jobs = f.frames as Array<Record<string, unknown>>;
    assert.equal(new Set(jobs.map(job => job.nonce)).size, 3);
    assert.equal(new Set(jobs.map(job => job.generation)).size, 1);
    assert.ok(jobs.every(job => !('actor' in job) && !('authorization' in job) && !('session' in job)));
    await f.host.dispose(); await assert.rejects(f.host.invoke(request), { code: 'EXTERNAL_ADDON_INACTIVE' });
  } finally { await f.host.dispose(); }
});
for (const [mode, code] of [['binding', 'EXTERNAL_ADDON_BINDING_INVALID'], ['extra', 'EXTERNAL_ADDON_PROTOCOL_INVALID'],
  ['output', 'EXTERNAL_ADDON_OUTPUT_LIMIT'], ['stderr', 'EXTERNAL_ADDON_STDERR_LIMIT'], ['exit', 'EXTERNAL_ADDON_WORKER_EXITED'],
  ['unapproved', 'EXTERNAL_ADDON_CAPABILITY_DENIED']] as const) test(`worker ${mode} is rejected and reaped`, async () => {
  const f = fixture(mode, { limits: { outputBytes: 32_768 } });
  try { await f.host.ready(); await assert.rejects(f.host.invoke(mode === 'extra' ? { kind: 'http', method: 'GET', path: '/', params: {}, query: {} } : request), { code }); }
  finally { await f.host.dispose(); assert.ok(f.children.every(child => child.exitCode !== null || child.signalCode !== null)); }
});
test('probe rejects self-made capability frames before any broker effect', async () => {
  let calls = 0;
  const f = fixture('probe-call', { broker: { approved: async () => { calls++; return {}; } } });
  try { await assert.rejects(f.host.ready(), { code: 'EXTERNAL_ADDON_CAPABILITY_DENIED' }); assert.equal(calls, 0); }
  finally { await f.host.dispose(); }
});
test('only an explicitly injected Core broker can receive a bounded capability call', async () => {
  let calls = 0;
  const f = fixture('call', { broker: { approved: async (input, context) => { context.assertActive(); calls++; assert.deepEqual(input, { value: 7 }); return { result: 14 }; } } });
  try { await f.host.ready(); assert.deepEqual(await f.host.invoke(request), { kind: 'service', output: { result: 14 } }); assert.equal(calls, 1); }
  finally { await f.host.dispose(); }
});
test('concurrency, abort, timeout and disposal revoke jobs and await worker termination', async () => {
  const f = fixture('hang', { limits: { deadlineMs: 2000 } });
  try {
    await f.host.ready();
    const controller = new AbortController();
    const first = f.host.invoke(request, { signal: controller.signal });
    await assert.rejects(f.host.invoke(request), { code: 'EXTERNAL_ADDON_CAPACITY' });
    controller.abort(); await assert.rejects(first, { code: 'EXTERNAL_ADDON_CALL_REVOKED' });
    const second = f.host.invoke(request); const rejection = assert.rejects(second, { code: 'EXTERNAL_ADDON_CALL_REVOKED' });
    await f.host.dispose(); await rejection;
    assert.ok(f.children.every(child => child.exitCode !== null || child.signalCode !== null));
  } finally { await f.host.dispose(); }
  // Includes fresh Node startup; retain a real, bounded timeout under CI load.
  const timeout = fixture('hang', { limits: { deadlineMs: 2000 } });
  try { await timeout.host.ready(); await assert.rejects(timeout.host.invoke(request), { code: 'EXTERNAL_ADDON_CALL_REVOKED' }); }
  finally { await timeout.host.dispose(); }
});
test('failed process termination stays tracked, refuses drain and retries without a false ACK', async () => {
  const f = fixture('echo', {}, { failedKills: 2, unverifiedKills: 0 });
  try {
    await f.host.ready();
    await assert.rejects(f.host.invoke(request), { code: 'EXTERNAL_ADDON_TERMINATION_UNVERIFIED' });
    assert.equal(f.children[1]?.exitCode, null); assert.equal(f.children[1]?.signalCode, null);
    await assert.rejects(f.host.invoke(request), { code: 'EXTERNAL_ADDON_CAPACITY' });
    await assert.rejects(f.host.dispose(), { code: 'EXTERNAL_ADDON_TERMINATION_UNVERIFIED' });
    assert.equal(f.children[1]?.signalCode, null);
    await f.host.dispose();
    assert.ok(f.children[1]?.exitCode !== null || f.children[1]?.signalCode !== null);
  } finally { f.faults.failedKills = 0; await f.host.dispose(); }
});
test('a successful kill RPC without a closed process cannot acknowledge termination', async () => {
  const f = fixture('echo', {}, { failedKills: 0, unverifiedKills: 1 });
  try {
    await f.host.ready();
    await assert.rejects(f.host.invoke(request), { code: 'EXTERNAL_ADDON_TERMINATION_UNVERIFIED' });
    assert.equal(f.children[1]?.signalCode, null);
    await f.host.dispose();
    assert.ok(f.children[1]?.exitCode !== null || f.children[1]?.signalCode !== null);
  } finally { f.faults.unverifiedKills = 0; await f.host.dispose(); }
});
test('disposal racing readiness never leaves a ready or reusable host', async () => {
  const f = fixture('echo');
  const preparation = f.host.ready();
  const rejected = assert.rejects(preparation, /EXTERNAL_ADDON_(?:CALL_REVOKED|NOT_READY)/);
  await f.host.dispose(); await rejected;
  await assert.rejects(f.host.ready(), { code: 'EXTERNAL_ADDON_INACTIVE' });
  assert.ok(f.children.every(child => child.exitCode !== null || child.signalCode !== null));
});
test('disposal revokes an admitted Core broker immediately and waits for its work to settle', async () => {
  let release!: () => void, entered!: () => void, effects = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const admission = new Promise<void>(resolve => { entered = resolve; });
  const f = fixture('call', { broker: { approved: async (_input, context) => {
    entered(); await gate; context.assertActive(); effects++; return {};
  } } });
  try {
    await f.host.ready();
    const invocation = f.host.invoke(request);
    const rejected = assert.rejects(invocation, { code: 'EXTERNAL_ADDON_CALL_REVOKED' });
    await admission;
    let drained = false;
    const disposal = f.host.dispose().then(() => { drained = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(drained, false);
    release(); await disposal; await rejected; assert.equal(effects, 0);
  } finally { release(); await f.host.dispose(); }
});
