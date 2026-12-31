import assert from 'node:assert/strict';
import test from 'node:test';
import http from '@bonni/core-http';
import { randomUUID } from 'node:crypto';
import type { RequestIdentity } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

process.env.MASTER_KEY ??= 'synthetic-client-diagnostics-test';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/client_diagnostics_unit';
const {
  ClientDiagnosticsModule, LocalClientDiagnosticsModule, ClientDiagnosticsSource,
  ClientLogService, OperationDiagnosticsService, ClientLogInputPipe, ClientLogInputDto,
} = await import('../apps/backend/dist/system/native/client-diagnostics.module.js');
const { runWithVerifiedRequestIdentity } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
const { errorHandler } = await import('../apps/backend/dist/core/http/middleware/errorHandler.js');
const { operationDiagnosticInputSchema } = await import('@bonni/core-contracts');

const member: RequestIdentity = { accountId: 'native-diagnostic-member', loginName: 'member', type: 'MEMBER', roles: [], permissions: [],
  allowedApps: ['app.stueberlapp'], personId: null, memberId: null, credentialRevision: 1 };
const admin: RequestIdentity = { ...member, accountId: 'native-diagnostic-admin', loginName: 'admin', type: 'ADMIN', allowedApps: [] };
const event = () => ({ moduleId: 'app.stueberlapp', operationId: randomUUID(), phase: 'request-succeeded', workflow: 'app-request' });

async function fixture(local = false) {
  const surface = http(), ingress = http.Router();
  ingress.use((req, res, next) => {
    if (req.get('origin') === 'https://foreign.test') { res.status(403).json({ error: 'ORIGIN_FORBIDDEN' }); return; }
    res.setHeader('X-Test-Ingress', 'passed'); next();
  });
  ingress.use(http.json({ limit: '2kb', inflate: false }));
  ingress.use((req, _res, next) => {
    const token = req.get('authorization');
    const actor = token === 'Bearer member' || token === 'Bearer identity-only' ? member : token === 'Bearer admin' ? admin : null;
    (req as typeof req & { bonniIdentityVerified: boolean }).bonniIdentityVerified = Boolean(actor && token !== 'Bearer identity-only');
    runWithVerifiedRequestIdentity(actor, next);
  });
  surface.locals.nativeIngress = ingress;
  surface.locals.nativeErrorHandler = errorHandler;
  surface.locals.nativeModules = [local ? LocalClientDiagnosticsModule : ClientDiagnosticsModule];
  const app = await surface.createNestApplication();
  const source = app.get(ClientDiagnosticsSource), clients: unknown[] = [], operations: Array<{ level: string; data: Record<string, unknown> }> = [], failures: string[] = [];
  let time = 0;
  source.client = input => { clients.push(input); };
  source.operation = (level, data) => { operations.push({ level, data }); };
  source.failed = request => { failures.push(request.method); };
  source.now = () => time;
  return { app, source, clients, operations, failures, setTime(value: number) { time = value; }, close: () => app.close() };
}

test('native client-log preserves anonymous defaults, unknown-field stripping, body types and route aliases', async () => {
  const f = await fixture();
  try {
    const empty = await f.app.inject({ method: 'POST', url: '/api/debug/client-log' });
    assert.equal(empty.statusCode, 202); assert.deepEqual(empty.json(), { ok: true });
    assert.deepEqual(f.clients[0], { side: 'frontend', module: 'frontend', level: 'info', label: 'CLIENT_LOG', data: null });
    for (const url of ['/api/debug/client-log/', '/API/DEBUG/CLIENT-LOG']) {
      const response = await f.app.inject({ method: 'POST', url, payload: { level: 'warn', side: 'other', module: 'legacy-module', label: 'SAMPLE', data: [1, { value: true }], discarded: 'not-retained' } });
      assert.equal(response.statusCode, 202); assert.deepEqual(response.json(), { ok: true });
      assert.equal(response.headers['x-test-ingress'], 'passed');
      assert.deepEqual(f.clients.at(-1), { level: 'warn', side: 'other', module: 'legacy-module', label: 'SAMPLE', data: [1, { value: true }] });
    }
    const pipe = new ClientLogInputPipe();
    assert.deepEqual(pipe.transform(null, { type: 'body', metatype: ClientLogInputDto }), f.clients[0]);
  } finally { await f.close(); }
});

test('native client-log preserves its old redacted 500 validation/error contract and validates replies', async () => {
  const f = await fixture();
  try {
    for (const payload of [{ level: 'invalid-private-value' }, { module: 12 }, { label: null }, ['wrong-shape']]) {
      const response = await f.app.inject({ method: 'POST', url: '/api/debug/client-log', payload });
      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.json(), { error: 'INTERNAL_SERVER_ERROR', message: 'Unexpected server error' });
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.body.includes('invalid-private-value'), false);
    }
    assert.equal(f.clients.length, 0);
    f.source.client = () => { throw Error('private token and document contents'); };
    const failed = await f.app.inject({ method: 'POST', url: '/api/debug/client-log', payload: {} });
    assert.equal(failed.statusCode, 500); assert.equal(failed.body.includes('private token'), false);
    const service = f.app.get(ClientLogService);
    service.report = () => ({ ok: false, private: 'do-not-reflect' }) as never;
    const invalidReply = await f.app.inject({ method: 'POST', url: '/api/debug/client-log', payload: {} });
    assert.equal(invalidReply.statusCode, 500); assert.equal(invalidReply.body.includes('do-not-reflect'), false);
    assert.equal(f.failures.length, 6);
  } finally { await f.close(); }
});

test('operation reports keep verified identity, input/access error order, fractional bounds and safe code projection', async () => {
  const f = await fixture();
  const post = (payload: unknown, token = 'member') => f.app.inject({ method: 'POST', url: '/api/debug/operations', headers: { authorization: 'Bearer ' + token }, payload: payload as never });
  try {
    for (const token of ['absent', 'identity-only']) {
      const response = await post({ bonniIdentityVerified: true, accountId: member.accountId }, token);
      assert.equal(response.statusCode, 401); assert.deepEqual(response.json(), { code: 'DIAGNOSTIC_ACCESS_DENIED' });
    }
    for (const payload of [{ ...event(), extra: true }, { ...event(), operationId: 'not-an-id' }, { ...event(), phase: 'not-a-stage' }, { ...event(), workflow: 'not-a-workflow' }]) {
      const response = await post(payload); assert.equal(response.statusCode, 400); assert.deepEqual(response.json(), { code: 'DIAGNOSTIC_EVENT_INVALID' });
    }
    const foreign = { ...event(), moduleId: 'app.kontorapp', statusCode: -1 };
    const denied = await post(foreign); assert.equal(denied.statusCode, 403); assert.deepEqual(denied.json(), { code: 'DIAGNOSTIC_ACCESS_DENIED' });
    const deniedInvalidEnvelope = await post({ ...foreign, extra: true }); assert.equal(deniedInvalidEnvelope.statusCode, 400);
    const allowed = await post({ ...event(), statusCode: 0.5, durationMs: 1.25, fileSize: 0.125, code: { private: 'ignored' },
      appVersion: [1], expectedVersion: null, browser: { name: 'other' }, userGesture: 'legacy-value' });
    assert.equal(allowed.statusCode, 202); assert.deepEqual(allowed.json(), { ok: true });
    assert.equal(f.operations.at(-1)?.data.code, 'DIAGNOSTIC_UNKNOWN_ERROR');
    assert.equal(f.operations.at(-1)?.data.source, 'browser');
    assert.equal(f.operations.at(-1)?.data.durationMs, 1.25);
    const failed = await post({ ...event(), phase: 'request-failed' }); assert.equal(failed.statusCode, 202);
    assert.equal(f.operations.at(-1)?.level, 'error'); assert.equal(f.operations.at(-1)?.data.code, 'DIAGNOSTIC_UNKNOWN_ERROR');
    const coercedCatalog = await post({ ...event(), phase: ['request-succeeded'], workflow: [['app-request']] });
    assert.equal(coercedCatalog.statusCode, 202);
    const administrator = await post({ ...event(), moduleId: 'addon.other-module' }, 'admin'); assert.equal(administrator.statusCode, 202);
    for (const payload of [{ ...event(), statusCode: 599.01 }, { ...event(), durationMs: 86_400_001 }, { ...event(), fileSize: 104_857_601 }, { ...event(), statusCode: null }]) {
      const response = await post(payload); assert.equal(response.statusCode, 400); assert.deepEqual(response.json(), { code: 'DIAGNOSTIC_EVENT_INVALID' });
    }
    assert.equal(operationDiagnosticInputSchema.safeParse({ ...event(), fileSize: 104_857_600, durationMs: 86_400_000, statusCode: 599 }).success, true);
  } finally { await f.close(); }
});

test('operation rate limits retain 600/minute and 2000-account bounds with exact reset', async () => {
  const f = await fixture();
  try {
    const service = f.app.get(OperationDiagnosticsService), valid = event();
    for (let count = 0; count < 600; count++) assert.deepEqual(service.report(valid, member), { ok: true });
    const limited = await f.app.inject({ method: 'POST', url: '/API/DEBUG/OPERATIONS/', headers: { authorization: 'Bearer member' }, payload: valid });
    assert.equal(limited.statusCode, 429); assert.deepEqual(limited.json(), { code: 'DIAGNOSTIC_RATE_LIMITED' });
    f.setTime(60_000);
    const reset = await f.app.inject({ method: 'POST', url: '/api/debug/operations', headers: { authorization: 'Bearer member' }, payload: valid });
    assert.equal(reset.statusCode, 202);
    const bounded = new OperationDiagnosticsService(f.source);
    for (let index = 0; index < 2_000; index++) bounded.report(valid, { ...member, accountId: 'bounded-' + index });
    assert.throws(() => bounded.report(valid, { ...member, accountId: 'bounded-overflow' }), { code: 'DIAGNOSTIC_RATE_LIMITED', statusCode: 429 });
    assert.deepEqual(bounded.report(valid, { ...member, accountId: 'bounded-0' }), { ok: true });
    f.setTime(120_000); assert.deepEqual(bounded.report(valid, { ...member, accountId: 'bounded-overflow' }), { ok: true });
  } finally { await f.close(); }
});

test('local exposes only client-log and shared ingress rejects foreign Origin/oversized bodies before services', async () => {
  const f = await fixture(true);
  try {
    const client = await f.app.inject({ method: 'POST', url: '/api/debug/client-log', payload: {} }); assert.equal(client.statusCode, 202);
    const absent = await f.app.inject({ method: 'POST', url: '/api/debug/operations', payload: event() }); assert.equal(absent.statusCode, 404);
    const origin = await f.app.inject({ method: 'POST', url: '/api/debug/client-log', headers: { origin: 'https://foreign.test' }, payload: {} }); assert.equal(origin.statusCode, 403);
    const oversized = await f.app.inject({ method: 'POST', url: '/api/debug/client-log', payload: { data: 'x'.repeat(2_100) } }); assert.equal(oversized.statusCode, 413);
    assert.equal(f.clients.length, 1); assert.equal(f.operations.length, 0);
  } finally { await f.close(); }
});
