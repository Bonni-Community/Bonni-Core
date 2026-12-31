import assert from 'node:assert/strict';
import test from 'node:test';
import { createBonniClient, nfcApiContracts, presenceApiContracts, createOpenApiDocument } from '../packages/sdk/dist/index.js';

const memberId = 'member.reference:legacy', tagId = 'medium.reference:legacy', bridgeId = 'bridge.reference:legacy';
const now = '2026-12-25T10:00:00.000Z', bridgeToken = 'bonni-presence-' + 'A'.repeat(43);
const tag = { id: tagId, memberId, loginAccountId: null, label: 'Ausweis', kind: 'NFC', createdAt: now, revokedAt: null, lastUsedAt: null };
const state = { memberId, status: 'UNKNOWN', present: null, changedAt: null, version: 0, lastSeenAt: null, secondsSinceLastSeen: null, presentUntil: null };
const counts = { asOf: now, timeoutMinutes: 60, memberCount: 1, presentCount: 0, absentCount: 0, expiredCount: 0, unknownCount: 1 };
const bridge = { id: bridgeId, label: 'Anzeige', scope: 'MEMBERS', createdAt: now, expiresAt: '2027-01-25T10:00:00.000Z', revokedAt: null };
const base = '/api/system/user', nfc = base + '/members/' + encodeURIComponent(memberId) + '/nfc', presence = base + '/presence';
type Client = ReturnType<typeof createBonniClient>;
type Operation = keyof typeof nfcApiContracts | keyof typeof presenceApiContracts;
type Case = { operation: Operation; method: 'GET' | 'POST'; path: string; body?: unknown; result: unknown;
  bridge?: true; call(client: Client, signal?: AbortSignal): Promise<unknown> };
const cases: Case[] = [
  { operation: 'nfcList', method: 'GET', path: nfc, result: [tag], call: (c, s) => c.nfc.list(memberId, s) },
  { operation: 'nfcRegister', method: 'POST', path: nfc, body: { code: '00112233', label: 'Ausweis' }, result: tag, call: (c, s) => c.nfc.register(memberId, { code: '00112233', label: ' Ausweis ' }, s) },
  { operation: 'nfcRevoke', method: 'POST', path: nfc + '/' + encodeURIComponent(tagId) + '/revoke', result: { ok: true }, call: (c, s) => c.nfc.revoke(memberId, tagId, s) },
  { operation: 'presenceOverview', method: 'GET', path: presence, result: { ...counts, truncated: false, members: [{ ...state, displayName: 'Ada' }] }, call: (c, s) => c.presence.overview(s) },
  { operation: 'presenceMark', method: 'POST', path: presence, body: { memberId, status: 'IN', expectedVersion: 0 }, result: state, call: (c, s) => c.presence.mark({ memberId, status: 'IN', expectedVersion: 0 }, s) },
  { operation: 'presenceSettings', method: 'POST', path: presence + '/settings', body: { timeoutMinutes: 60 }, result: { timeoutMinutes: 60 }, call: (c, s) => c.presence.settings({ timeoutMinutes: 60 }, s) },
  { operation: 'presenceBridges', method: 'GET', path: presence + '/bridges', result: [bridge], call: (c, s) => c.presence.bridges(s) },
  { operation: 'presenceBridgeCreate', method: 'POST', path: presence + '/bridges', body: { label: 'Anzeige', scope: 'MEMBERS' }, result: { ...bridge, token: bridgeToken }, call: (c, s) => c.presence.createBridge({ label: ' Anzeige ', scope: 'MEMBERS' }, s) },
  { operation: 'presenceBridgeRevoke', method: 'POST', path: presence + '/bridges/' + encodeURIComponent(bridgeId) + '/revoke', result: { ok: true }, call: (c, s) => c.presence.revokeBridge(bridgeId, s) },
  { operation: 'presenceBridgeRead', method: 'GET', path: '/api/bridge/presence', result: counts, bridge: true, call: (c, s) => c.presenceBridge.read(bridgeToken, s) },
  { operation: 'presenceBridgeMemberRead', method: 'GET', path: '/api/bridge/presence/members/' + encodeURIComponent(memberId), result: { ...state, asOf: now, timeoutMinutes: 60 }, bridge: true,
    call: (c, s) => c.presenceBridge.member(memberId, bridgeToken, s) },
];

test('all eleven NFC/presence SDK operations preserve wire URLs, methods, normalized bodies, tokens and cancellation', async () => {
  assert.deepEqual(new Set(cases.map(item => item.operation)), new Set(Object.keys({ ...nfcApiContracts, ...presenceApiContracts })));
  for (const item of cases) {
    let tokens = 0, requests = 0; const signal = new AbortController().signal;
    const client = createBonniClient('https://core.test/ignored-base/', async (target, options) => {
      requests++; assert.equal(String(target), 'https://core.test' + item.path);
      assert.equal(options?.method, item.method); assert.equal(options?.signal, signal);
      const headers = new Headers(options?.headers);
      assert.equal(headers.get('authorization'), 'Bearer ' + (item.bridge ? bridgeToken : 'core-session-token'));
      assert.equal(headers.get('content-type'), item.body === undefined ? null : 'application/json');
      assert.deepEqual(options?.body === undefined ? undefined : JSON.parse(String(options.body)), item.body);
      return Response.json(item.result, { status: 200 });
    }, () => { tokens++; return 'core-session-token'; });
    assert.deepEqual(await item.call(client, signal), item.result, item.operation);
    assert.equal(requests, 1); assert.equal(tokens, item.bridge ? 0 : 1, item.operation);
  }
});

test('invalid management input is rejected before Core token lookup or network access', async () => {
  let tokens = 0, requests = 0;
  const c = createBonniClient('https://core.test', async () => { requests++; throw Error('unexpected network'); }, () => { tokens++; return 'core'; });
  for (const invalid of [
    () => c.nfc.list(''), () => c.nfc.register(memberId, { code: '', label: 'Ausweis' }),
    () => c.nfc.register(memberId, { code: '00112233', label: 'Ausweis', accountId: 'forged' } as never),
    () => c.nfc.register(memberId, { code: '00112233', label: ' ' }),
    () => c.presence.mark({ status: 'IN' }),
    () => c.presence.mark({ memberId, code: '00112233', status: 'IN' }),
    () => c.presence.mark({ memberId, status: 'IN', expectedVersion: -1 }),
    () => c.presence.mark({ memberId, status: 'IN', expectedVersion: '1' } as never),
    () => c.presence.mark({ memberId, status: 'IN', accountId: 'forged' } as never),
    () => c.presence.settings({ timeoutMinutes: 4 }), () => c.presence.settings({ timeoutMinutes: 1441 }),
    () => c.presence.settings({ timeoutMinutes: 60.5 }),
    () => c.presence.createBridge({ label: ' ', scope: 'COUNT' }),
    () => c.presence.createBridge({ label: 'Anzeige', scope: 'ADMIN' } as never),
  ]) await assert.rejects(invalid);
  assert.equal(tokens, 0); assert.equal(requests, 0);
});

test('bridge calls require their explicit token and cannot fall back to a Core session', async () => {
  let tokens = 0, requests = 0;
  const c = createBonniClient('https://core.test', async () => { requests++; throw Error('unexpected network'); }, () => { tokens++; return 'privileged-core-token'; });
  for (const invalid of [() => c.presenceBridge.read(''), () => c.presenceBridge.read(undefined as never),
    () => c.presenceBridge.member(memberId, ''), () => c.presenceBridge.member(memberId, undefined as never)]) {
    await assert.rejects(invalid, { message: 'SDK_AUTH_REQUIRED' });
  }
  assert.equal(tokens, 0); assert.equal(requests, 0);
});

test('opaque references remain single encoded URL segments while exact dot segments cannot redirect endpoints', async () => {
  const reference = 'legacy member/with?punctuation#and%percent'; let requests = 0, tokens = 0;
  const c = createBonniClient('https://core.test', async target => {
    requests++; assert.equal(String(target), 'https://core.test/api/system/user/members/' + encodeURIComponent(reference) + '/nfc');
    return Response.json([]);
  }, () => { tokens++; return 'core'; });
  assert.deepEqual(await c.nfc.list(reference), []); assert.equal(requests, 1); assert.equal(tokens, 1);
  for (const dot of ['.', '..']) for (const invalid of [() => c.nfc.list(dot), () => c.nfc.revoke(memberId, dot),
    () => c.presence.revokeBridge(dot), () => c.presenceBridge.member(dot, bridgeToken)]) {
    await assert.rejects(invalid, { message: 'SDK_PATH_PARAMETER_INVALID' });
  }
  assert.equal(requests, 1); assert.equal(tokens, 1);
});

test('each SDK operation rejects private response additions and invalid date projections', async () => {
  for (const item of cases) {
    const privateResult = Array.isArray(item.result) ? item.result.map(value => ({ ...value, tokenHash: 'secret-token-hash' }))
      : { ...item.result as object, privateData: 'secret-private-data' };
    const c = createBonniClient('https://core.test', async () => Response.json(privateResult), () => 'core');
    await assert.rejects(() => item.call(c), { name: 'ZodError' }, item.operation);
  }
  const c = createBonniClient('https://core.test', async () => Response.json([{ ...tag, createdAt: 'invalid-date' }]), () => 'core');
  await assert.rejects(() => c.nfc.list(memberId));
  const p = createBonniClient('https://core.test', async () => Response.json({ ...counts, asOf: 'invalid-date' }), () => { throw Error('Core getter must not run'); });
  await assert.rejects(() => p.presenceBridge.read(bridgeToken));
});

test('HTTP errors preserve status without copying private bodies and AbortError identity stays intact', async () => {
  for (const item of cases) for (const status of [401, 403, 409, 429, 503]) {
    const c = createBonniClient('https://core.test', async () => Response.json({ token: 'private-response-token', message: 'private DSN' }, { status }), () => 'core');
    await assert.rejects(() => item.call(c), (error: unknown) => {
      assert.equal(error instanceof Error && error.message, 'SDK_HTTP_ERROR');
      assert.equal(Reflect.get(error as object, 'status'), status);
      assert.equal(JSON.stringify(error).includes('private'), false); return true;
    });
  }
  const failure = new DOMException('Synthetic cancellation', 'AbortError'), controller = new AbortController(); controller.abort();
  const c = createBonniClient('https://core.test', async (_target, options) => { assert.equal(options?.signal, controller.signal); throw failure; }, () => 'core');
  await assert.rejects(() => c.presence.overview(controller.signal), error => error === failure);
});

test('OpenAPI contains every native operation, opaque parameters and a separate bridge security scheme', () => {
  const document = createOpenApiDocument('test');
  type Entry = { operationId: string; security: Array<Record<string, unknown>>; requestBody?: unknown; parameters: Array<{ name: string; in: string; required: boolean; schema: { format?: string } }>; responses: Record<string, unknown> };
  const paths = document.paths as Record<string, Record<string, Entry>>;
  const contracts = { ...nfcApiContracts, ...presenceApiContracts };
  for (const item of cases) {
    const contract = contracts[item.operation], entry = paths[contract.path]?.[item.method.toLowerCase()]; assert.ok(entry, item.operation);
    assert.equal(entry.operationId, item.operation); assert.deepEqual(entry.security, [{ [item.bridge ? 'presenceBridgeAuth' : 'bearerAuth']: [] }]);
    assert.ok(entry.responses['200']);
    for (const parameter of entry.parameters.filter(value => value.in === 'path')) { assert.equal(parameter.required, true); assert.notEqual(parameter.schema.format, 'uuid'); }
  }
  assert.equal(paths['/api/system/user/members/{memberId}/nfc/{tagId}/revoke']?.post?.requestBody, undefined);
  assert.ok(document.components.securitySchemes.presenceBridgeAuth);
  assert.equal(paths['/api/bridge/presence']?.post, undefined);
});
