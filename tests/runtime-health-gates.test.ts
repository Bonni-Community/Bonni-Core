import assert from 'node:assert/strict';
import test from 'node:test';
import http, { collectRoutes } from '@bonni/core-http';
import { createOpenApiDocument, runtimeReadySchema, runtimeModuleSummarySchema, runtimeLocalUpdateReadySchema, runtimeUpdateProbeSchema } from '@bonni/core-contracts';
import { createBonniClient } from '../packages/sdk/dist/index.js';

process.env.MASTER_KEY ??= 'synthetic-runtime-health-unit-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/runtime_health_unit';
const { RuntimeHealthModule, RuntimeHealthSource } = await import('../apps/backend/dist/system/native/runtime-health.module.js');
const { getDatabaseOperationStatus } = await import('../apps/backend/dist/core/database/database-context.js');
const { healthRouter } = await import('../apps/backend/dist/system/routes/health.routes.js');
const { createBrowserOriginGuard } = await import('../apps/backend/dist/core/http/browser-origin.js');

function fixture(state: 'ready' | 'degraded' | 'unready' = 'ready') {
  const live = new RuntimeHealthSource().live();
  const active = state === 'degraded';
  const restrictions = { writes: active ? 'limited-json-queue' : 'database-required', allowed: ['read status'], blocked: active ? ['book invoice'] : [] };
  return runtimeReadySchema.parse({
    ...live, ok: state !== 'unready', state,
    database: { ...getDatabaseOperationStatus(), ready: state === 'ready', message: state === 'ready' ? 'Database connection is ready.' : 'Synthetic unavailable' },
    runtimeFallback: {
      ok: state !== 'unready', mode: 'auto', slot: 'active', active, state: state === 'ready' ? 'database' : active ? 'notlauf' : 'unavailable',
      reason: active ? 'DATABASE_UNAVAILABLE_USING_RUNTIME_JSON' : null, runtimeSource: active ? 'json' : 'database', fallbackSource: 'json',
      database: { ok: state === 'ready', required: false, checkedAt: live.checkedAt, error: state === 'ready' ? null : 'Synthetic unavailable' },
      json: { ok: active, slot: 'active', runtimePath: '/synthetic/active/runtime.json', installedRuntimePath: '/synthetic/active/installed-runtime.json', runtimeAvailable: active, installedRuntimeAvailable: active },
      restrictions,
    },
    notlauf: { active, source: active ? 'json' : 'database', reason: active ? 'DATABASE_UNAVAILABLE_USING_RUNTIME_JSON' : null, restrictions },
  });
}
function moduleFixture(error = false, skipped = false) {
  return runtimeModuleSummarySchema.parse({
    ok: true,
    modules: [{ key: 'addon.synthetic', kind: 'custom-addon', name: '', version: '', status: error ? 'error' : skipped ? 'skipped' : 'loaded', route: '/synthetic', ...(error ? { error: 'SYNTHETIC_MODULE_UNAVAILABLE' } : {}) }],
    counts: { total: 1, loaded: error || skipped ? 0 : 1, skipped: skipped ? 1 : 0, error: error ? 1 : 0 },
  });
}

test('native readiness preserves healthy, JSON fallback and strict promotion gates', async () => {
  const surface = http(), ingress = http.Router();
  ingress.use(createBrowserOriginGuard(''));
  surface.locals.nativeIngress = ingress;
  surface.locals.nativeModules = [RuntimeHealthModule];
  const app = await surface.createNestApplication();
  const source = app.get(RuntimeHealthSource);
  const cases = [
    { name: 'active', state: 'ready', role: 'active', probe: false, image: null, error: false, skipped: false, codes: [200, 200, 503] },
    { name: 'candidate', state: 'ready', role: 'candidate', probe: true, image: null, error: false, skipped: false, codes: [200, 200, 200] },
    { name: 'candidate-with-matching-image', state: 'ready', role: 'candidate', probe: true, image: 'current', error: false, skipped: false, codes: [200, 200, 200] },
    { name: 'candidate-without-probe-mode', state: 'ready', role: 'candidate', probe: false, image: null, error: false, skipped: false, codes: [200, 200, 503] },
    { name: 'candidate-image-mismatch', state: 'ready', role: 'candidate', probe: true, image: 'other', error: false, skipped: false, codes: [200, 200, 503] },
    { name: 'JSON-fallback', state: 'degraded', role: 'candidate', probe: true, image: null, error: false, skipped: false, codes: [200, 503, 503] },
    { name: 'unavailable', state: 'unready', role: 'candidate', probe: true, image: null, error: false, skipped: false, codes: [503, 503, 503] },
    { name: 'module-error', state: 'ready', role: 'candidate', probe: true, image: null, error: true, skipped: false, codes: [200, 503, 503] },
    { name: 'skipped-module', state: 'ready', role: 'candidate', probe: true, image: null, error: false, skipped: true, codes: [200, 200, 200] },
  ] as const;
  const endpoints = [
    { path: 'ready', schema: runtimeReadySchema },
    { path: 'local-update-ready', schema: runtimeLocalUpdateReadySchema },
    { path: 'update-probe', schema: runtimeUpdateProbeSchema },
  ];
  try {
    for (const entry of cases) {
      const state = fixture(entry.state), modules = moduleFixture(entry.error, entry.skipped);
      state.runtime.slotRole = entry.role;
      state.runtime.updateProbeMode = entry.probe;
      state.runtime.imageVersion = entry.image === 'current' ? state.runtime.version : entry.image;
      source.ready = async () => structuredClone(state) as never;
      source.modules = async () => structuredClone(modules) as never;
      for (const [index, endpoint] of endpoints.entries()) {
        // Existing router accepted case variants, trailing slashes and unused query strings.
        const response = await app.inject({ method: 'GET', url: `/API/HEALTH/${endpoint.path.toUpperCase()}/?legacy-probe=1`, headers: { 'request-id': 'caller-controlled' } });
        assert.equal(response.statusCode, entry.codes[index], `${entry.name}/${endpoint.path}: ${response.body}`);
        const body = endpoint.schema.parse(response.json());
        assert.equal(body.ok, response.statusCode === 200);
        assert.deepEqual(body.database, state.database);
        assert.deepEqual(body.runtimeFallback, state.runtimeFallback);
        assert.deepEqual(body.notlauf, state.notlauf);
        assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
        assert.notEqual(response.headers['request-id'], 'caller-controlled');
        const head = await app.inject({ method: 'HEAD', url: `/api/health/${endpoint.path}` });
        assert.equal(head.statusCode, response.statusCode);
        assert.equal(head.body, '');
        const denied = await app.inject({ method: 'GET', url: `/api/health/${endpoint.path}`, headers: { origin: 'https://foreign.invalid' } });
        assert.equal(denied.statusCode, 403);
        assert.equal(denied.json().code, 'BROWSER_ORIGIN_FORBIDDEN');
      }
    }
    // A misleading 'ready' label alone is insufficient for either update gate.
    const disconnected = fixture(); disconnected.database.ready = false;
    source.ready = async () => disconnected as never;
    source.modules = async () => moduleFixture() as never;
    for (const endpoint of ['local-update-ready', 'update-probe']) {
      assert.equal((await app.inject({ method: 'GET', url: `/api/health/${endpoint}` })).statusCode, 503);
    }
  } finally { await app.close(); }
});

test('health response validation fails closed and retains existing error status and body', async () => {
  const surface = http();
  surface.locals.nativeIngress = http.Router();
  surface.locals.nativeModules = [RuntimeHealthModule];
  const app = await surface.createNestApplication();
  const source = app.get(RuntimeHealthSource);
  try {
    source.ready = async () => ({ ...fixture(), state: 'invalid', secret: 'must-not-leak' }) as never;
    const invalid = await app.inject({ method: 'GET', url: '/api/health/ready' });
    assert.equal(invalid.statusCode, 500);
    assert.deepEqual(invalid.json(), { error: 'INTERNAL_SERVER_ERROR', message: 'Unexpected server error' });
    assert.equal(invalid.body.includes('must-not-leak'), false);
    assert.equal(invalid.headers['cache-control'], 'no-store');
    source.ready = async () => { throw Object.assign(new Error('Synthetic gate locked'), { statusCode: 423, code: 'SYNTHETIC_GATE_LOCKED', details: { retryable: true } }); };
    const locked = await app.inject({ method: 'GET', url: '/api/health/local-update-ready' });
    assert.equal(locked.statusCode, 423);
    assert.deepEqual(locked.json(), { error: 'SYNTHETIC_GATE_LOCKED', message: 'Synthetic gate locked', details: { retryable: true } });
  } finally { await app.close(); }
});

test('health contract preserves persisted routing metadata and removes generated health handlers', () => {
  const state = fixture();
  state.database.routing.lastFullSync = { source: 'normal', target: 'redundant', completedAt: 'historical timestamp', additionalMetadata: { verification: 'preserved' } };
  assert.deepEqual(runtimeReadySchema.parse(state), state);
  assert.deepEqual(collectRoutes(healthRouter), []);
  const spec = createOpenApiDocument('test');
  assert.equal(spec.info.title, 'Bonni Core API');
  for (const path of ['ready', 'local-update-ready', 'update-probe']) {
    const operation = (spec.paths[`/api/health/${path}`] as { get: { security: unknown; responses: Record<string, unknown> } }).get;
    assert.deepEqual(operation.security, []);
    assert.ok(operation.responses['200']); assert.ok(operation.responses['503']);
  }
});

test('SDK reads documented unhealthy gate responses and still rejects broken or unrelated errors', async () => {
  const state = fixture('unready'), modules = moduleFixture();
  const client = createBonniClient('https://example.test', async url => {
    const path = new URL(String(url)).pathname;
    const body = path.endsWith('local-update-ready') ? { ...state, modules } : path.endsWith('update-probe') ? {
      ...state, probe: { enabled: false, expectedRole: 'candidate', roleMatches: false, imageVersion: null, imageVersionMatches: true, databaseRequired: true, modules },
    } : state;
    return new Response(JSON.stringify(body), { status: 503 });
  });
  assert.deepEqual(await client.healthReady(), state);
  assert.deepEqual((await client.healthLocalUpdateReady()).modules, modules);
  assert.equal((await client.healthUpdateProbe()).probe.databaseRequired, true);
  await assert.rejects(client.healthLive(), { message: 'SDK_HTTP_ERROR', status: 503 });
  const broken = createBonniClient('https://example.test', async () => new Response('{"ok":false}', { status: 503 }));
  await assert.rejects(broken.healthReady());
});
