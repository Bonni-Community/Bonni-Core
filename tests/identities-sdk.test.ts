import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBonniClient, identitiesApiContracts, createOpenApiDocument } from '../packages/sdk/dist/index.js';

const identityId = 'identity-public-person', codeId = 'medium-public-code';
const operationId = 'f77b3f05-4d0c-4aeb-8e17-d3dab733e964';
const person = { identityId, personId: identityId, displayName: 'Ada', memberId: null, memberStatus: null };
const credential = { id: codeId, personId: identityId, label: 'Ausweis', createdAt: '2026-12-24T12:00:00.000Z', expiresAt: null, revokedAt: null, lastUsedAt: null };
const display = { credential, code: 'BONNI:IDENTITY:v1:' + 'A'.repeat(43), qrCodeDataUrl: 'data:image/png;base64,AA==' };
const base = '/api/system/user/identities';
type Client = ReturnType<typeof createBonniClient>;
type Case = { operation: keyof typeof identitiesApiContracts; call(client: Client, signal?: AbortSignal): Promise<unknown>; path: string; body?: unknown; result: unknown; key?: string };
const cases: Case[] = [
  { operation: 'identitiesList', call: (c, s) => c.identities.list({ q: 'Ada & Grace', after: identityId }, s), path: `${base}?q=Ada+%26+Grace&after=${identityId}`, result: { identities: [person], nextCursor: null } },
  { operation: 'identitiesCreate', call: (c, s) => c.identities.create({ displayName: ' Ada ' }, operationId, s), path: base, body: { displayName: 'Ada' }, key: operationId, result: person },
  { operation: 'identitiesIdentify', call: (c, s) => c.identities.identify({ code: display.code }, s), path: base + '/identify', body: { code: display.code }, result: { ...person, medium: 'QR', identificationOnly: true } },
  { operation: 'identitiesRead', call: (c, s) => c.identities.read(identityId, s), path: `${base}/${identityId}`, result: person },
  { operation: 'identitiesCodes', call: (c, s) => c.identities.codes(identityId, s), path: `${base}/${identityId}/codes`, result: [credential] },
  { operation: 'identitiesIssueCode', call: (c, s) => c.identities.issueCode(identityId, { label: ' Ausweis ', expiresAt: null }, s), path: `${base}/${identityId}/codes`, body: { label: 'Ausweis', expiresAt: null }, result: display },
  { operation: 'identitiesDisplayCode', call: (c, s) => c.identities.displayCode(identityId, codeId, s), path: `${base}/${identityId}/codes/${codeId}/display`, body: {}, result: display },
  { operation: 'identitiesRevokeCode', call: (c, s) => c.identities.revokeCode(identityId, codeId, s), path: `${base}/${identityId}/codes/${codeId}/revoke`, body: {}, result: { revoked: true } },
];

test('all eight identity SDK methods retain URLs, verbs, idempotency header, public DTOs and AbortSignal', async () => {
  assert.deepEqual(new Set(cases.map(value => value.operation)), new Set(Object.keys(identitiesApiContracts)));
  for (const item of cases) {
    let calls = 0;
    const signal = new AbortController().signal;
    const client = createBonniClient('https://core.test/ignored-base/', async (target, options) => {
      calls++;
      assert.equal(String(target), 'https://core.test' + item.path);
      assert.equal(options?.method, identitiesApiContracts[item.operation].method);
      const headers = new Headers(options?.headers);
      assert.equal(headers.get('authorization'), 'Bearer synthetic-identity-token');
      assert.equal(headers.get('idempotency-key'), item.key ?? null);
      assert.equal(headers.get('content-type'), item.body === undefined ? null : 'application/json');
      assert.equal(options?.signal, signal);
      assert.deepEqual(options?.body === undefined ? undefined : JSON.parse(String(options.body)), item.body);
      return Response.json(item.result);
    }, () => 'synthetic-identity-token');
    assert.deepEqual(await item.call(client, signal), item.result);
    assert.equal(calls, 1, item.operation);
  }
});

test('identity SDK validates reference IDs, create operation, bodies and queries before token lookup or network', async () => {
  let requests = 0, tokens = 0;
  const c = createBonniClient('https://core.test', async () => { requests++; throw Error('unexpected network'); }, () => { tokens++; return 'synthetic'; });
  for (const invalid of [
    () => c.identities.read('../private'), () => c.identities.codes('person?other=private'),
    () => c.identities.displayCode(identityId, 'code/other'), () => c.identities.revokeCode('', codeId),
    () => c.identities.create({ displayName: 'Ada' }, 'not-a-uuid'),
    () => c.identities.create({ displayName: 'Ada', roles: ['ADMIN'] } as never, operationId),
    () => c.identities.create({ displayName: ' ' }, operationId),
    () => c.identities.identify({ code: display.code, accountId: 'private' } as never),
    () => c.identities.identify({ code: '' }),
    () => c.identities.issueCode(identityId, { label: 'Ausweis', codeHash: 'private' } as never),
    () => c.identities.issueCode(identityId, { label: '', expiresAt: null }),
    () => c.identities.list({ q: 'x'.repeat(161) }), () => c.identities.list({ after: '../private' }),
  ]) await assert.rejects(invalid);
  assert.equal(requests, 0); assert.equal(tokens, 0);
});

test('identity SDK keeps ignored query fields and empty legacy filters compatible', async () => {
  const c = createBonniClient('https://core.test', async target => {
    assert.equal(String(target), 'https://core.test' + base + '?q=&after=');
    return Response.json({ identities: [], nextCursor: null });
  }, () => 'synthetic');
  assert.deepEqual(await c.identities.list({ q: '', after: '', unused: 'ignored' } as never), { identities: [], nextCursor: null });
});

test('identity SDK requires authentication and retains refusal status without exposing response payloads', async () => {
  let requests = 0;
  const anonymous = createBonniClient('https://core.test', async () => { requests++; return Response.json(person); });
  await assert.rejects(() => anonymous.identities.read(identityId), { message: 'SDK_AUTH_REQUIRED' });
  assert.equal(requests, 0);
  for (const status of [401, 403, 404, 409, 423, 429, 503]) {
    const c = createBonniClient('https://core.test', async () => Response.json({ code: 'PRIVATE_ERROR_DETAIL', sql: 'private' }, { status }), () => 'synthetic');
    await assert.rejects(() => c.identities.read(identityId), error => {
      assert.ok(error instanceof Error); assert.equal(error.message, 'SDK_HTTP_ERROR');
      assert.equal(Reflect.get(error, 'status'), status); assert.equal(String(error).includes('private'), false); return true;
    });
  }
});

test('identity SDK rejects unexpected private fields, malformed dates and invalid code projections', async () => {
  for (const result of [{ ...person, codeHash: 'private' }, { ...person, memberId: 7 }, { ...person, identityId: '' }]) {
    const c = createBonniClient('https://core.test', async () => Response.json(result), () => 'synthetic');
    await assert.rejects(() => c.identities.read(identityId));
  }
  for (const result of [{ ...display, credential: { ...credential, createdAt: 'invalid' } }, { ...display, credential: { ...credential, codeHash: 'private' } }, { ...display, code: 'invalid' }]) {
    const c = createBonniClient('https://core.test', async () => Response.json(result), () => 'synthetic');
    await assert.rejects(() => c.identities.displayCode(identityId, codeId));
  }
});

test('identity SDK leaves cancellation failures intact', async () => {
  const failure = new DOMException('Synthetic cancellation', 'AbortError');
  const controller = new AbortController(); controller.abort();
  const c = createBonniClient('https://core.test', async (_target, options) => { assert.equal(options?.signal, controller.signal); throw failure; }, () => 'synthetic');
  await assert.rejects(() => c.identities.codes(identityId, controller.signal), error => error === failure);
});

test('OpenAPI merges identity methods and documents required UUID header and reference path IDs', () => {
  const document = createOpenApiDocument('test');
  const paths = document.paths as Record<string, Record<string, { operationId: string; parameters: Array<{ name: string; in: string; required: boolean; schema: { format?: string } }> }>>;
  assert.equal(paths[base]?.get?.operationId, 'identitiesList'); assert.equal(paths[base]?.post?.operationId, 'identitiesCreate');
  const key = paths[base]?.post?.parameters.find(value => value.name === 'Idempotency-Key');
  assert.equal(key?.in, 'header'); assert.equal(key?.required, true); assert.equal(key?.schema.format, 'uuid');
  assert.equal(paths[base + '/{identityId}/codes']?.get?.operationId, 'identitiesCodes');
  assert.equal(paths[base + '/{identityId}/codes']?.post?.operationId, 'identitiesIssueCode');
  const param = paths[base + '/{identityId}']?.get?.parameters.find(value => value.name === 'identityId');
  assert.equal(param?.in, 'path'); assert.equal(param?.required, true); assert.notEqual(param?.schema.format, 'uuid');
});
