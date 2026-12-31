import assert from 'node:assert/strict';
import test from 'node:test';
import http from '@bonni/core-http';
import { runtimeLiveSchema } from '@bonni/core-contracts';
// Synthetic unit configuration; the signed test-runtime harness still enforces integrity.
process.env.MASTER_KEY ??= 'synthetic-runtime-health-unit-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/runtime_health_unit';
const { RuntimeHealthModule, RuntimeHealthService } = await import('../apps/backend/dist/system/native/runtime-health.module.js');

test('native liveness preserves aliases, shared ingress and rejects invalid service output', async () => {
  const surface = http(), ingress = http.Router();
  ingress.use((req, res, next) => {
    if (req.get('origin') === 'https://foreign.test') { res.status(403).json({ error: 'ORIGIN_FORBIDDEN' }); return; }
    res.setHeader('X-Test-Ingress', 'passed'); next();
  });
  surface.locals.nativeIngress = ingress;
  surface.locals.nativeModules = [RuntimeHealthModule];
  const app = await surface.createNestApplication();
  try {
    for (const url of ['/api/health', '/api/health/', '/api/health/live', '/API/HEALTH/LIVE/']) {
      const response = await app.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['x-test-ingress'], 'passed');
      assert.equal(runtimeLiveSchema.parse(response.json()).state, 'live');
      assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
    }
    const denied = await app.inject({ method: 'GET', url: '/api/health/live', headers: { origin: 'https://foreign.test' } });
    assert.equal(denied.statusCode, 403);
    const service = app.get(RuntimeHealthService);
    const original = service.live;
    service.live = () => ({ ...original(), state: 'bad', secret: 'must-not-leak' }) as never;
    const invalid = await app.inject({ method: 'GET', url: '/api/health/live' });
    assert.equal(invalid.statusCode, 500); assert.equal(invalid.body.includes('must-not-leak'), false);
  } finally { await app.close(); }
});
