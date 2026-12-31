import assert from 'node:assert/strict';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { collectRoutes } from '@bonni/core-http';
import { runtimeLiveSchema, runtimeReadySchema, runtimeSlotResponseSchema, runtimeFallbackSchema } from '@bonni/core-contracts';
import { RuntimeStatusSource } from '../../apps/backend/dist/system/native/runtime-status.module.js';
import { getDatabaseContext } from '../../apps/backend/dist/core/database/database.js';

/** Runs inside the existing real Core/PostgreSQL integration for each listener. */
export async function assertNativeRuntimeStatusAcceptance(instance: NestFastifyApplication, surface: 'platform' | 'local', label: string) {
  const source = instance.get(RuntimeStatusSource);
  const original = { live: source.live, slot: source.slot, ready: source.ready, fallback: source.fallback };
  let observed: ReturnType<typeof getDatabaseContext> | undefined;
  const observe = () => { observed = getDatabaseContext(); };
  const observation = (): ReturnType<typeof getDatabaseContext> | undefined => observed;
  source.live = () => { observe(); return original.live.call(source); };
  source.slot = () => { observe(); return original.slot.call(source); };
  source.ready = async () => { observe(); return original.ready.call(source); };
  source.fallback = async () => { observe(); return original.fallback.call(source); };
  const routes = [
    ['/api/runtime', runtimeLiveSchema], ['/api/runtime/slot', runtimeSlotResponseSchema],
    ['/api/runtime/ready', runtimeReadySchema], ['/api/runtime/notlauf', runtimeFallbackSchema],
    ['/api/system/runtime', runtimeLiveSchema], ['/api/system/runtime/ready', runtimeReadySchema],
  ] as const;
  try {
    const generated = collectRoutes(instance.get('CORE_HTTP_SURFACE'));
    for (const [path, schema] of routes) {
      assert.equal(generated.some(route => route.path.replace(/\/$/, '').toLowerCase() === path), false, `${label}: old runtime handler remains for ${path}`);
      observed = undefined;
      const response = await instance.inject({ method: 'GET', url: path, headers: { 'Request-Id': 'caller-controlled' } });
      const body = schema.parse(response.json());
      assert.equal(response.statusCode, body.ok ? 200 : 503, `${label}/${path}: ${response.body}`);
      assert.equal(observation()?.surface, surface, `${label}/${path}: database context`);
      assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
      assert.notEqual(response.headers['request-id'], 'caller-controlled');
      assert.equal(response.headers['x-request-id'], response.headers['request-id']);
      const anonymous = await instance.inject({ method: 'GET', url: path, headers: { authorization: 'Bearer invalid-synthetic-token' } });
      assert.equal(anonymous.statusCode, response.statusCode, `${label}/${path}: old public auth behavior`);
      const foreign = await instance.inject({ method: 'GET', url: path, headers: { origin: 'https://foreign.invalid' } });
      assert.equal(foreign.statusCode, 403); assert.equal(foreign.json().code, 'BROWSER_ORIGIN_FORBIDDEN');
      const head = await instance.inject({ method: 'HEAD', url: path.toUpperCase() + '/?legacy-probe=1' });
      assert.equal(head.statusCode, response.statusCode); assert.equal(head.body, '');
    }
  } finally { Object.assign(source, original); }
}
