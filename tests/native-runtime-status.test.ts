import assert from 'node:assert/strict';
import test from 'node:test';
import http from '@bonni/core-http';
import { createHash } from 'node:crypto';
import { createOpenApiDocument, runtimeLiveSchema, runtimeReadySchema, runtimeSlotResponseSchema, runtimeFallbackSchema } from '@bonni/core-contracts';
import { createBonniClient } from '../packages/sdk/dist/index.js';
process.env.MASTER_KEY ??= 'synthetic-runtime-status-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/runtime_status_unit';
const { RuntimeStatusModule, RuntimeStatusSource } = await import('../apps/backend/dist/system/native/runtime-status.module.js');
const { createDatabaseContextMiddleware, getDatabaseContext, getDatabaseOperationStatus } = await import('../apps/backend/dist/core/database/database-context.js');
const { createBrowserOriginGuard } = await import('../apps/backend/dist/core/http/browser-origin.js');
const { createCurrentUserMiddleware } = await import('../apps/backend/dist/platform/auth/middleware/current-user.middleware.js');
const { errorHandler } = await import('../apps/backend/dist/core/http/middleware/errorHandler.js');
const { emergencyReadOnlyMethodGuard } = await import('../apps/backend/scripts/runtime/emergency-read-only-guard.mjs');

function stateFixture(state: 'ready' | 'degraded' | 'unready' = 'ready') {
  const live = runtimeLiveSchema.parse(new RuntimeStatusSource().live());
  const active = state === 'degraded';
  const restrictions = { writes: active ? 'limited-json-queue' : 'database-required', allowed: ['read status'], blocked: active ? ['book invoice'] : [] };
  const ready = runtimeReadySchema.parse({
    ...live, ok: state !== 'unready', state,
    database: { ...getDatabaseOperationStatus(), ready: state === 'ready', message: state === 'ready' ? 'Database connection is ready.' : 'Synthetic unavailable' },
    runtimeFallback: {
      ok: state !== 'unready', mode: 'auto', slot: 'active', active, state: state === 'ready' ? 'database' : active ? 'notlauf' : 'unavailable',
      reason: active ? 'DATABASE_UNAVAILABLE_USING_RUNTIME_JSON' : null, runtimeSource: active ? 'json' : 'database', fallbackSource: 'json',
      database: { ok: state === 'ready', required: false, checkedAt: live.checkedAt, error: state === 'ready' ? null : 'Synthetic unavailable' },
      json: { ok: active, slot: 'active', runtimePath: '/synthetic/runtime.json', installedRuntimePath: '/synthetic/installed-runtime.json', runtimeAvailable: active, installedRuntimeAvailable: active }, restrictions,
    },
    notlauf: { active, source: active ? 'json' : 'database', reason: active ? 'DATABASE_UNAVAILABLE_USING_RUNTIME_JSON' : null, restrictions },
  });
  const { uptimeSeconds: _, ...config } = live.runtime;
  return { live, ready, fallback: ready.runtimeFallback, slot: { ...config, startedAt: new Date(config.startedAt) } };
}
const paths = ['/api/runtime', '/api/runtime/slot', '/api/runtime/ready', '/api/runtime/notlauf', '/api/system/runtime', '/api/system/runtime/ready'];
function sources(control: { state: ReturnType<typeof stateFixture>; error?: Error }) {
  return {
    live: () => structuredClone(control.state.live),
    slot: () => structuredClone(control.state.slot),
    ready: async () => { if (control.error) throw control.error; return structuredClone(control.state.ready); },
    fallback: async () => { if (control.error) throw control.error; return structuredClone(control.state.fallback); },
  };
}
async function application(native: boolean, source: ReturnType<typeof sources>, surface: 'platform' | 'local' = 'platform', emergency = false) {
  const app = http(), ingress = http.Router();
  ingress.use(createBrowserOriginGuard('')); ingress.use(createDatabaseContextMiddleware(surface));
  if (emergency) ingress.use(emergencyReadOnlyMethodGuard);
  ingress.use(createCurrentUserMiddleware({
    verifyToken(token) { if (token !== 'synthetic-valid') throw Error('Invalid synthetic token'); return { accountId: 'actor', sessionId: 'session', credentialRevision: 0 }; },
    async findAccount() { return { id: 'actor', loginName: 'actor', type: 'MEMBER', isActive: true, credentialRevision: 0, passwordRecoveryLockedAt: null, personId: null, person: null, roles: [] }; },
    async findSession() { return { id: 'session', accountId: 'actor', tokenHash: createHash('sha256').update('synthetic-valid').digest('hex'), credentialRevision: 0, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, endedAt: null }; }, warn() {},
  }));
  if (native) { app.use(ingress); app.locals.nativeIngress = ingress; app.locals.nativeErrorHandler = errorHandler; app.locals.nativeModules = [RuntimeStatusModule]; }
  else {
    // Captured a9cd85f runtime.routes.ts + public system runtime aliases.
    // This reference exists only in tests; production has one implementation.
    app.use(ingress);
    app.get('/api/runtime', (_req, res) => res.json(source.live()));
    app.get('/api/runtime/slot', (_req, res) => res.json({ ok: true, runtime: source.slot() }));
    for (const path of ['/api/runtime/ready', '/api/system/runtime/ready']) app.get(path, async (_req, res, next) => {
      try { const state = await source.ready(); res.status(state.ok ? 200 : 503).json(state); } catch (error) { next(error); }
    });
    app.get('/api/runtime/notlauf', async (_req, res, next) => { try { const state = await source.fallback(); res.status(state.ok ? 200 : 503).json(state); } catch (error) { next(error); } });
    app.get('/api/system/runtime', (_req, res) => res.json(source.live())); app.use(errorHandler);
  }
  const instance = await app.createNestApplication();
  if (native) Object.assign(instance.get(RuntimeStatusSource), source);
  return instance;
}

test('native runtime domain preserves the captured route contract, aliases, listener context and public authentication', async () => {
  for (const [surface, emergency] of [['platform', false], ['local', false], ['local', true]] as const) {
    const control = { state: stateFixture() }; const source = sources(control);
    let observed: ReturnType<typeof getDatabaseContext> | undefined;
    const ready = source.ready; source.ready = async () => { observed = getDatabaseContext(); return ready(); };
    const old = await application(false, source, surface, emergency), current = await application(true, source, surface, emergency);
    try {
      for (const state of ['ready', 'degraded', 'unready'] as const) {
        control.state = stateFixture(state);
        for (const canonical of paths) for (const path of [canonical, canonical.toUpperCase() + '/?legacy-probe=1']) {
          for (const token of ['', 'invalid-synthetic-token', 'synthetic-valid']) {
            const headers = token ? { authorization: 'Bearer ' + token } : {};
            const [before, after] = await Promise.all([old.inject({ method: 'GET', url: path, headers }), current.inject({ method: 'GET', url: path, headers })]);
            assert.equal(after.statusCode, before.statusCode, `${surface}/${state}/${path}`); assert.deepEqual(after.json(), before.json());
            assert.equal(after.headers['cache-control'], before.headers['cache-control']);
            assert.match(String(after.headers['request-id']), /^[a-f0-9-]{36}$/);
            if (canonical.endsWith('/ready')) assert.equal(observed?.surface, surface);
          }
          const before = await old.inject({ method: 'HEAD', url: path }), after = await current.inject({ method: 'HEAD', url: path });
          assert.equal(after.statusCode, before.statusCode); assert.equal(after.body, '');
        }
      }
      const slot = await current.inject({ method: 'GET', url: '/api/runtime/slot' });
      assert.equal(runtimeSlotResponseSchema.parse(slot.json()).runtime.startedAt, control.state.slot.startedAt.toISOString());
      for (const path of paths) {
        const before = await old.inject({ method: 'GET', url: path, headers: { origin: 'https://foreign.invalid' } });
        const after = await current.inject({ method: 'GET', url: path, headers: { origin: 'https://foreign.invalid' } });
        assert.equal(after.statusCode, 403); assert.deepEqual(after.json(), before.json()); assert.equal(after.headers['cache-control'], 'no-store');
        if (emergency) {
          const write = await current.inject({ method: 'POST', url: path });
          assert.equal(write.statusCode, 405); assert.equal(write.json().error, 'EMERGENCY_BACKEND_READ_ONLY');
        }
      }
    } finally { await Promise.all([old.close(), current.close()]); }
  }
});

test('native runtime error status, details and no-store response match the former handler', async () => {
  const control: { state: ReturnType<typeof stateFixture>; error?: Error } = { state: stateFixture() };
  const source = sources(control), old = await application(false, source), current = await application(true, source);
  try {
    for (const status of [401, 403, 409, 423, 503, 500]) {
      control.error = Object.assign(new Error('Synthetic runtime failure'), { statusCode: status, code: 'SYNTHETIC_RUNTIME_FAILURE', details: { retryable: true } });
      for (const path of ['/api/runtime/ready', '/api/runtime/notlauf', '/api/system/runtime/ready']) {
        const before = await old.inject({ method: 'GET', url: path }), after = await current.inject({ method: 'GET', url: path });
        assert.equal(after.statusCode, before.statusCode); assert.deepEqual(after.json(), before.json());
        assert.equal(after.headers['cache-control'], 'no-store');
      }
    }
    const native = current.get(RuntimeStatusSource);
    native.fallback = async () => ({ ...control.state.fallback, state: 'invalid', secret: 'must-not-leak' }) as never;
    const invalid = await current.inject({ method: 'GET', url: '/api/runtime/notlauf' });
    assert.equal(invalid.statusCode, 500); assert.deepEqual(invalid.json(), { error: 'INTERNAL_SERVER_ERROR', message: 'Unexpected server error' });
    assert.equal(invalid.body.includes('must-not-leak'), false);
  } finally { await Promise.all([old.close(), current.close()]); }
});

test('runtime contracts and SDK retain documented unhealthy responses and validate the slot JSON shape', async () => {
  const state = stateFixture('unready'), slot = { ok: true, runtime: { ...state.slot, startedAt: state.slot.startedAt.toISOString() } };
  const payloads = new Map<string, unknown>([
    ['/api/runtime', state.live], ['/api/runtime/slot', slot], ['/api/runtime/ready', state.ready], ['/api/runtime/notlauf', state.fallback],
    ['/api/system/runtime', state.live], ['/api/system/runtime/ready', state.ready],
  ]);
  let authReads = 0;
  const client = createBonniClient('https://example.test', async url => {
    const path = new URL(String(url)).pathname;
    return new Response(JSON.stringify(payloads.get(path)), { status: path.endsWith('ready') || path.endsWith('notlauf') ? 503 : 200 });
  }, () => { authReads++; return 'not-required'; });
  assert.deepEqual(await client.runtimeLive(), state.live); assert.deepEqual(await client.systemRuntimeLive(), state.live);
  assert.deepEqual(await client.runtimeSlot(), slot); assert.deepEqual(await client.runtimeReady(), state.ready);
  assert.deepEqual(await client.systemRuntimeReady(), state.ready); assert.deepEqual(await client.runtimeFallback(), state.fallback);
  assert.equal(authReads, 0, 'these pre-existing read-only runtime endpoints remain public');
  const invalid = createBonniClient('https://example.test', async () => new Response('{"ok":true,"runtime":{"startedAt":"not-a-date"}}'));
  await assert.rejects(invalid.runtimeSlot());
  const broken = createBonniClient('https://example.test', async () => new Response('{"ok":false}', { status: 503 }));
  await assert.rejects(broken.runtimeReady()); await assert.rejects(broken.runtimeFallback());
  const error = createBonniClient('https://example.test', async () => new Response('{}', { status: 423 }));
  await assert.rejects(error.runtimeReady(), { message: 'SDK_HTTP_ERROR', status: 423 });
  const spec = createOpenApiDocument('test');
  for (const path of paths) {
    const operation = (spec.paths[path] as { get: { security: unknown; responses: Record<string, unknown> } }).get;
    assert.deepEqual(operation.security, []); assert.ok(operation.responses['200']);
    assert.equal(Boolean(operation.responses['503']), path.endsWith('ready') || path.endsWith('notlauf'));
  }
  assert.equal(runtimeFallbackSchema.safeParse(state.fallback).success, true);
});
