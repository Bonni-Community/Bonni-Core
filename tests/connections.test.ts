import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeRequest, normalizeBaseUrl, requestSignature, responseSignature, receiveOrderBatch } from '../apps/backend/src/core/web-bridge/protocol.js';
import { MATRIX_MANAGER_PROTOCOL, managerRequest, requestSignature as managerSignature, responseSignature as managerResponseSignature, requiredGrant } from '../apps/backend/src/core/matrix-manager/protocol.js';

const connection = { provider: 'drupal' as const, baseUrl: 'https://cms.example.invalid/site', siteId: 'review-site', secret: '0123456789abcdef'.repeat(4) };
const signedResponse = (status: number, raw: string, url: URL, init: RequestInit) => {
  const headers = new Headers(init.headers);
  const signature = responseSignature(connection.secret, connection.siteId, status, url.pathname,
    headers.get('x-bonni-timestamp')!, headers.get('x-bonni-nonce')!, raw);
  return new Response(raw, { status, headers: { 'content-type': 'application/json', 'x-bonni-signature': signature } });
};
const transport = (work: (url: URL, init: RequestInit) => Response) => (async (input, init) => work(new URL(String(input)), init!)) as typeof fetch;

test('Web bridge signs the exact destination, method, site, nonce and request body', async () => {
  const response = await bridgeRequest(connection, 'health', { probe: true }, transport((url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(url.href, connection.baseUrl + '/bonni/bridge/v1/health');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.method, 'POST');
    assert.equal(headers.get('x-bonni-signature'), requestSignature(connection.secret, connection.siteId, 'POST', url.pathname,
      headers.get('x-bonni-timestamp')!, headers.get('x-bonni-nonce')!, String(init.body)));
    return signedResponse(200, '{"ok":true}', url, init);
  }));
  assert.deepEqual(response, { ok: true });
});

test('Web bridge rejects forged or replayed response signatures', async () => {
  await assert.rejects(bridgeRequest(connection, 'health', {}, transport(() => new Response('{"ok":true}', {
    headers: { 'content-type': 'application/json', 'x-bonni-signature': '0'.repeat(64) },
  }))), { code: 'WEB_BRIDGE_RESPONSE_SIGNATURE_INVALID' });
  let first: Response | undefined;
  const fetcher = transport((url, init) => {
    if (!first) first = signedResponse(200, '{"ok":true}', url, init);
    return first.clone();
  });
  await bridgeRequest(connection, 'health', {}, fetcher);
  await assert.rejects(bridgeRequest(connection, 'health', {}, fetcher), { code: 'WEB_BRIDGE_RESPONSE_SIGNATURE_INVALID' });
});

test('Web bridge rejects redirects and non-JSON responses without following destinations', async () => {
  for (const [response, code] of [
    [new Response('', { status: 302, headers: { location: 'https://other.invalid' } }), 'WEB_BRIDGE_REDIRECT_REJECTED'],
    [new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }), 'WEB_BRIDGE_JSON_REQUIRED'],
  ] as const) await assert.rejects(bridgeRequest(connection, 'health', {}, transport(() => response)), { code });
});

test('Web bridge rejects oversized and malformed signed responses', async () => {
  await assert.rejects(bridgeRequest(connection, 'health', {}, transport((url, init) => signedResponse(200, 'x'.repeat(1_048_577), url, init))), { code: 'WEB_BRIDGE_RESPONSE_TOO_LARGE' });
  await assert.rejects(bridgeRequest(connection, 'health', {}, transport((url, init) => signedResponse(200, '[]', url, init))), { code: 'WEB_BRIDGE_RESPONSE_INVALID' });
});

test('Web bridge accepts HTTPS configuration and rejects credentials, queries and loopback', () => {
  assert.equal(normalizeBaseUrl(connection.baseUrl + '/'), connection.baseUrl);
  for (const url of ['http://cms.example.invalid', 'https://user:secret@cms.example.invalid', 'https://cms.example.invalid/?token=x', 'https://127.0.0.1', 'https://[::1]']) assert.throws(() => normalizeBaseUrl(url));
});

const event = { id: 'review-order', type: 'order.placed', occurredAt: '2026-12-11T12:00:00Z', order: {
  id: 'order-1', number: '1', status: 'new', currency: 'EUR', total: '12.30', paidTotal: '0', items: [],
} };
test('Orders are acknowledged after durable storage; duplicates remain idempotent', async () => {
  const ids = new Set<string>(); const sequence: string[] = [];
  const result = await receiveOrderBatch({ events: [event, event, { ...event, personId: 'private' }],
    persist: async item => { sequence.push('persist'); const exists = ids.has(item.id); ids.add(item.id); return !exists; },
    acknowledge: async delivered => { sequence.push('ack'); return delivered; },
  });
  assert.deepEqual(result, { imported: 1, duplicates: 1, rejected: 1, delivered: [event.id] });
  assert.deepEqual(sequence, ['persist', 'persist', 'ack']);
});

test('Orders are never acknowledged on local storage failure', async () => {
  let acknowledged = false;
  await assert.rejects(receiveOrderBatch({ events: [event], persist: async () => { throw new Error('fixture-storage-failed'); },
    acknowledge: async ids => { acknowledged = true; return ids; } }), /fixture-storage-failed/);
  assert.equal(acknowledged, false);
});

test('Orders reject acknowledgements for another event', async () => {
  await assert.rejects(receiveOrderBatch({ events: [event], persist: async () => true, acknowledge: async () => ['other-order'] }), { code: 'WEB_BRIDGE_ACK_MISMATCH' });
});

const matrix = { controllerUrl: 'http://127.0.0.1:18090', installationId: 'synthetic-matrix', secret: 'Synthetic!Manager-Key-For-Test-Only-2026' };
test('Matrix manager signs requests and verifies signed responses for its installation', async () => {
  const result = await managerRequest(matrix, 'status', {}, transport((url, init) => {
    assert.equal(url.href, matrix.controllerUrl + '/v1/command');
    assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).get('x-bonni-signature'), managerSignature(matrix.secret, String(init.body)));
    const request = JSON.parse(String(init.body)) as { requestId: string };
    const raw = JSON.stringify({ protocol: MATRIX_MANAGER_PROTOCOL, installationId: matrix.installationId, requestId: request.requestId, result: { running: true } });
    return new Response(raw, { headers: { 'x-bonni-signature': managerResponseSignature(matrix.secret, request.requestId, 200, raw) } });
  }));
  assert.deepEqual(result, { running: true });
});

test('Matrix manager rejects forged responses and signed responses for a different installation', async () => {
  await assert.rejects(managerRequest(matrix, 'status', {}, transport(() => new Response('{}'))), /MATRIX_MANAGER_RESPONSE_SIGNATURE_INVALID/);
  await assert.rejects(managerRequest(matrix, 'status', {}, transport((_url, init) => {
    const request = JSON.parse(String(init.body)) as { requestId: string };
    const raw = JSON.stringify({ protocol: MATRIX_MANAGER_PROTOCOL, installationId: 'wrong-installation', requestId: request.requestId, result: {} });
    return new Response(raw, { headers: { 'x-bonni-signature': managerResponseSignature(matrix.secret, request.requestId, 200, raw) } });
  })), /MATRIX_MANAGER_REMOTE_IDENTITY_MISMATCH/);
});

test('Matrix manager keeps status, lifecycle, configuration and update grants separate', () => {
  for (const [action, grant] of [['status', 'status'], ['configuration', 'status'], ['start', 'lifecycle'], ['stop', 'lifecycle'],
    ['restart', 'lifecycle'], ['install', 'configure'], ['configure', 'configure'], ['update', 'update'], ['check-update', 'update']] as const) assert.equal(requiredGrant(action), grant);
});
