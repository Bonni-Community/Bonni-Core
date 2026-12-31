import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenApiDocument } from '@bonni/core-contracts';
import { createBonniClient } from '../packages/sdk/dist/index.js';

const operation = { moduleId: 'app.stueberlapp', operationId: 'a'.repeat(8) + '-aaaa-aaaa-aaaa-' + 'a'.repeat(12),
  phase: 'request-succeeded', workflow: 'app-request', durationMs: 0.5 };

test('diagnostic SDK uses JSON bodies and documented 202 responses without changing the existing ticket call', async () => {
  const calls: Array<{ url: URL; init: RequestInit | undefined }> = [];
  const client = createBonniClient('https://bonni.test', async (input, init) => {
    const url = new URL(String(input)); calls.push({ url, init });
    if (url.pathname.endsWith('/ticket')) return Response.json({ ticket: 'a'.repeat(43), path: '/api/realtime/stueberl', leaseMs: 30_000 });
    return Response.json({ ok: true }, { status: 202 });
  }, () => 'synthetic-token');
  assert.deepEqual(await client.reportClientLog({ discarded: 'must-not-be-sent' }), { ok: true });
  assert.equal(calls[0]!.url.pathname, '/api/debug/client-log'); assert.equal(calls[0]!.url.search, '');
  assert.deepEqual(JSON.parse(String(calls[0]!.init!.body)), { side: 'frontend', module: 'frontend', level: 'info', label: 'CLIENT_LOG', data: null });
  assert.equal(new Headers(calls[0]!.init!.headers).get('content-type'), 'application/json');
  assert.deepEqual(await client.reportOperationDiagnostic(operation), { ok: true });
  assert.equal(calls[1]!.url.pathname, '/api/debug/operations');
  assert.deepEqual(JSON.parse(String(calls[1]!.init!.body)), operation);
  assert.equal(new Headers(calls[1]!.init!.headers).get('authorization'), 'Bearer synthetic-token');
  await client.issueBarTicket();
  assert.equal(calls[2]!.init!.body, undefined);
  assert.equal(new Headers(calls[2]!.init!.headers).has('content-type'), false);
});

test('diagnostic SDK rejects invalid input, missing authorization and malformed responses', async () => {
  let requests = 0;
  const client = createBonniClient('https://bonni.test', async () => { requests++; return Response.json({ ok: false }, { status: 202 }); });
  await assert.rejects(client.reportClientLog({ level: 'invalid' }));
  await assert.rejects(client.reportOperationDiagnostic(operation), /SDK_AUTH_REQUIRED/);
  assert.equal(requests, 0);
  await assert.rejects(client.reportClientLog({})); assert.equal(requests, 1);
  const denied = createBonniClient('https://bonni.test', async () => Response.json({ code: 'DIAGNOSTIC_ACCESS_DENIED' }, { status: 403 }), () => 'synthetic');
  await assert.rejects(denied.reportOperationDiagnostic(operation), { message: 'SDK_HTTP_ERROR', status: 403 });
});

test('diagnostic OpenAPI derives JSON input, 202 output and authorization from shared schemas', () => {
  const paths = createOpenApiDocument('test').paths as Record<string, any>;
  for (const name of ['client-log', 'operations']) {
    const contract = paths['/api/debug/' + name].post;
    assert.ok(contract.requestBody.content['application/json'].schema);
    assert.deepEqual(contract.responses['202'].content['application/json'].schema.properties.ok.enum, [true]);
    assert.equal(contract.responses['200'], undefined);
  }
  assert.deepEqual(paths['/api/debug/client-log'].post.security, []);
  assert.deepEqual(paths['/api/debug/operations'].post.security, [{ bearerAuth: [] }]);
  assert.ok(paths['/api/debug/operations'].post.responses['429'].content['application/json'].schema);
  assert.equal(paths['/api/realtime/stueberl/ticket'].post.requestBody, undefined);
});
