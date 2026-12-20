import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import http, { type RequestHandler } from '@bonni/core-http';
import { createTransferConnectionsRouter } from '../apps/backend/dist/system/routes/explorer/transfer/transfer.routes.js';
import { TransferClientError } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-contracts.js';

const BASE = '/fixture/transfer';
const ID = 'd92e1430-6588-455b-9361-93ef8e80ab5e';
const ANNA = 'member-anna';
const BERT = 'member-bert';
const VALID_FINGERPRINT = `SHA256:${Buffer.alloc(32, 0x33).toString('base64').replace(/=+$/g, '')}`;
const CHECKED_AT = '2026-12-19T12:00:00.000Z';
const CONFIG = { name: 'Teamablage', server: 'transfer.example.invalid', protocol: 'ftps', username: 'anna', password: 'synthetic-fixture-password', mode: 'auto', folder: '/', readOnly: false, allowInsecure: false };
const CONNECTION = { id: ID, name: CONFIG.name, revision: 3, readOnly: false };
type ServiceCall = { method: string; args: unknown[] };

/** Real native Nest/Fastify routing, body parsers and responses. The service and
 * verified-session middleware are local fixtures; no Transfer client, NAS or DB runs. */
async function fixture(t: TestContext) {
  const calls: ServiceCall[] = [];
  let accountId: string | undefined = ANNA;
  let failure: unknown;
  const record = (method: string, args: unknown[]) => {
    calls.push({ method, args });
    if (failure) throw failure;
  };
  const service = {
    async list(actor: string) { record('list', [actor]); return { connections: [CONNECTION], capabilities: { available: true, client: 'ftp-ftps-sftp', version: null } }; },
    async test(actor: string, input: unknown) { record('test', [actor, input]); return { ok: true, checkedAt: CHECKED_AT }; },
    async create(actor: string, input: unknown) { record('create', [actor, input]); return { connection: CONNECTION }; },
    async update(actor: string, id: string, input: unknown, revision: number) { record('update', [actor, id, input, revision]); return { connection: { ...CONNECTION, revision: revision + 1 } }; },
    async testSaved(actor: string, id: string) { record('testSaved', [actor, id]); return { ok: true, checkedAt: CHECKED_AT }; },
    async disconnect(actor: string, id: string, revision: number) { record('disconnect', [actor, id, revision]); return { ok: true }; },
    async listEntries(actor: string, id: string, path: string) { record('listEntries', [actor, id, path]); return { connection: CONNECTION, path, entries: [{ name: 'bericht.txt', kind: 'file', size: 5 }] }; },
    async download(actor: string, id: string, path: string) { record('download', [actor, id, path]); return { bytes: Buffer.from([0, 255, 13, 10, 128]), fileName: 'bericht.txt', contentType: 'application/octet-stream' as const }; },
    async upload(actor: string, id: string, path: string, bytes: Buffer) { record('upload', [actor, id, path, bytes]); return { ok: true }; },
    async mkdir(actor: string, id: string, path: string) { record('mkdir', [actor, id, path]); return { ok: true }; },
    async rename(actor: string, id: string, from: string, to: string) { record('rename', [actor, id, from, to]); return { ok: true }; },
    async remove(actor: string, id: string, path: string, kind: string) { record('remove', [actor, id, path, kind]); return { ok: true }; },
  };
  const authenticate: RequestHandler = (req, _res, next) => {
    if (accountId !== undefined) req.auth = { accountId };
    // A legacy user object must never become the Transfer owner or an auth fallback.
    req.user = { accountId: BERT, id: BERT };
    next();
  };
  const group = http();
  group.use(BASE, createTransferConnectionsRouter(service as unknown as Parameters<typeof createTransferConnectionsRouter>[0], { authenticate }));
  const app = await group.createNestApplication();
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}${BASE}`;

  return {
    calls,
    identity(value: string | undefined) { accountId = value; },
    fail(error: unknown) { failure = error; },
    request(path = '/', options: RequestInit = {}) { return fetch(origin + path, options); },
    json(path: string, method: string, body: unknown, headers: Record<string, string> = {}) {
      return fetch(origin + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    },
  };
}

test('Transfer routes require req.auth.accountId before parsing or calling any service, with no req.user fallback', async (t) => {
  const f = await fixture(t);
  f.identity(undefined);
  const requests = [
    ['GET', '/'], ['POST', '/test'], ['POST', '/'], ['PATCH', `/${ID}`], ['POST', `/${ID}/test`], ['DELETE', `/${ID}`],
    ['GET', `/${ID}/entries?path=`], ['GET', `/${ID}/download?path=file.txt`], ['POST', `/${ID}/upload?path=file.txt`],
    ['POST', `/${ID}/folders`], ['POST', `/${ID}/rename`], ['DELETE', `/${ID}/entry?path=file.txt&kind=file`],
  ] as const;
  for (const [method, path] of requests) {
    const response = await f.request(path!, { method, headers: { 'content-type': 'application/json' }, ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{malformed' }) });
    assert.equal(response.status, 401, `${method} ${path} must not authenticate a legacy req.user object`);
    await response.arrayBuffer();
  }
  assert.deepEqual(f.calls, []);
});

test('Transfer connection routes forward only the authenticated actor and explicit revision', async (t) => {
  const f = await fixture(t);
  const listing = await f.request();
  assert.equal(listing.status, 200);
  assert.deepEqual(await listing.json(), { connections: [CONNECTION], capabilities: { available: true, client: 'ftp-ftps-sftp', version: null } });
  const transient = await f.json('/test', 'POST', CONFIG);
  assert.equal(transient.status, 200);
  assert.deepEqual(await transient.json(), { ok: true, checkedAt: CHECKED_AT });
  const manual = { ...CONFIG, protocol: 'sftp', mode: 'manual', port: 22, hostFingerprint: VALID_FINGERPRINT };
  const manualTest = await f.json('/test', 'POST', manual);
  assert.equal(manualTest.status, 200);
  assert.deepEqual(await manualTest.json(), { ok: true, checkedAt: CHECKED_AT });
  const created = await f.json('/', 'POST', CONFIG, { 'x-owner-id': BERT });
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(), { connection: CONNECTION });
  const updated = await f.json(`/${ID}`, 'PATCH', { name: 'Umbenannt' }, { 'if-match': '"3"' });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { connection: { ...CONNECTION, revision: 4 } });
  const checked = await f.json(`/${ID}/test`, 'POST', {});
  assert.equal(checked.status, 200);
  assert.deepEqual(await checked.json(), { ok: true, checkedAt: CHECKED_AT });
  f.identity(BERT);
  const disconnected = await f.request(`/${ID}`, { method: 'DELETE', headers: { 'if-match': '4' } });
  assert.equal(disconnected.status, 200);
  assert.deepEqual(await disconnected.json(), { ok: true });
  assert.deepEqual(f.calls, [
    { method: 'list', args: [ANNA] }, { method: 'test', args: [ANNA, CONFIG] }, { method: 'test', args: [ANNA, manual] }, { method: 'create', args: [ANNA, CONFIG] },
    { method: 'update', args: [ANNA, ID, { name: 'Umbenannt' }, 3] }, { method: 'testSaved', args: [ANNA, ID] },
    { method: 'disconnect', args: [BERT, ID, 4] },
  ]);
});

test('Transfer update and disconnect reject missing, weak or noninteger If-Match revisions before service work', async (t) => {
  const f = await fixture(t);
  for (const value of [undefined, '*', 'W/"3"', '-1', '1.2', '"3", "4"', '9007199254740993']) {
    const headers: Record<string, string> = value === undefined ? {} : { 'if-match': value };
    for (const response of [await f.json(`/${ID}`, 'PATCH', { name: 'Neu' }, headers), await f.request(`/${ID}`, { method: 'DELETE', headers })]) {
      assert.ok(response.status >= 400 && response.status < 500, `Invalid If-Match ${String(value)} must be rejected`);
      await response.arrayBuffer();
    }
  }
  assert.deepEqual(f.calls, []);
});

test('Transfer routes forward explicit FTPS, implicit FTPS, acknowledged FTP and pinned SFTP options unchanged', async (t) => {
  const f = await fixture(t);
  const configs = [
    { ...CONFIG, mode: 'manual', port: 21, ftpsMode: 'explicit' },
    { ...CONFIG, mode: 'manual', port: 990, ftpsMode: 'implicit' },
    { ...CONFIG, protocol: 'ftp', mode: 'manual', port: 21, allowInsecure: true },
    { ...CONFIG, protocol: 'sftp', mode: 'manual', port: 22, hostFingerprint: VALID_FINGERPRINT },
  ];
  for (const config of configs) {
    const response = await f.json('/test', 'POST', config);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, checkedAt: CHECKED_AT });
  }
  assert.deepEqual(f.calls, configs.map(config => ({ method: 'test', args: [ANNA, config] })));
});

test('Transfer file routes preserve relative paths and exact binary download/upload bytes', async (t) => {
  const f = await fixture(t);
  const path = 'Berichte/Grüße.txt';
  const query = `?path=${encodeURIComponent(path)}`;
  const listed = await f.request(`/${ID}/entries${query}`);
  assert.equal(listed.status, 200);
  const body = await listed.json() as { path: string; entries: unknown[] };
  assert.equal(body.path, path);
  assert.equal(body.entries.length, 1);
  const download = await f.request(`/${ID}/download${query}`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.match(download.headers.get('content-disposition') || '', /attachment.*bericht\.txt/i);
  const bytes = new Uint8Array([0, 255, 13, 10, 128]);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
  const upload = await f.request(`/${ID}/upload${query}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes });
  assert.equal(upload.status, 200);
  await upload.arrayBuffer();
  assert.deepEqual(f.calls.slice(0, 2), [{ method: 'listEntries', args: [ANNA, ID, path] }, { method: 'download', args: [ANNA, ID, path] }]);
  assert.deepEqual(f.calls[2]!.args.slice(0, 3), [ANNA, ID, path]);
  assert.ok(Buffer.isBuffer(f.calls[2]!.args[3]));
  assert.deepEqual(f.calls[2]!.args[3], Buffer.from(bytes));
});

test('Transfer folder creation, rename and deletion pass authenticated ownership and exact paths', async (t) => {
  const f = await fixture(t);
  for (const response of [
    await f.json(`/${ID}/folders`, 'POST', { path: 'Berichte/Neu' }),
    await f.json(`/${ID}/rename`, 'POST', { from: 'Berichte/Alt.txt', to: 'Berichte/Neu.txt' }),
    await f.request(`/${ID}/entry?path=Berichte%2FNeu.txt&kind=file`, { method: 'DELETE' }),
  ]) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.deepEqual(f.calls, [
    { method: 'mkdir', args: [ANNA, ID, 'Berichte/Neu'] },
    { method: 'rename', args: [ANNA, ID, 'Berichte/Alt.txt', 'Berichte/Neu.txt'] },
    { method: 'remove', args: [ANNA, ID, 'Berichte/Neu.txt', 'file'] },
  ]);
});

test('Transfer file operations reject unknown fields, ownership parameters and ambiguous paths before service work', async (t) => {
  const f = await fixture(t);
  for (const [path, method, body, headers] of [
    ['/', 'POST', { ...CONFIG, ownerId: BERT }, {}],
    ['/test', 'POST', { ...CONFIG, accountId: BERT }, {}],
    ['/', 'POST', { ...CONFIG, domain: 'WORKGROUP' }, {}],
    ['/test', 'POST', { ...CONFIG, webdavUrl: 'https://cloud.example.invalid/dav/' }, {}],
    ['/', 'POST', { ...CONFIG, protection: 'encrypt' }, {}],
    ['/test', 'POST', { ...CONFIG, share: 'team' }, {}],
    ['/', 'POST', { ...CONFIG, testOnly: { allowLoopback: true } }, {}],
    ['/test', 'POST', { ...CONFIG, tls: { rejectUnauthorized: false } }, {}],
    [`/${ID}`, 'PATCH', { name: 'Neu', revision: 3 }, { 'if-match': '3' }],
    [`/${ID}`, 'PATCH', { name: 'Neu', userId: BERT }, { 'if-match': '3' }],
    [`/${ID}`, 'DELETE', { revision: 3 }, { 'if-match': '3' }],
    [`/${ID}/entry?path=Alt.txt&kind=file`, 'DELETE', { ownerId: BERT }, {}],
  ] as const) {
    const response = await f.json(path, method, body, headers);
    assert.equal(response.status, 400);
    await response.arrayBuffer();
  }
  for (const [path, body] of [
    [`/${ID}/folders`, { path: 'Neu', ownerId: BERT }], [`/${ID}/folders`, []],
    [`/${ID}/rename`, { from: 'Alt', to: 'Neu', ownerId: BERT }], [`/${ID}/rename`, { from: 'Alt' }],
    [`/${ID}/test`, { ownerId: BERT }],
  ] as const) {
    const response = await f.json(path, 'POST', body);
    assert.equal(response.status, 400);
    await response.arrayBuffer();
  }
  for (const path of [
    `/${ID}/entries?path=&ownerId=${BERT}`, `/${ID}/entries?path=one&path=two`,
    `/${ID}/download?path=file.txt&accountId=${BERT}`,
  ]) {
    const response = await f.request(path);
    assert.equal(response.status, 400);
    await response.arrayBuffer();
  }
  const removal = await f.request(`/${ID}/entry?path=file.txt&kind=file&ownerId=${BERT}`, { method: 'DELETE' });
  assert.equal(removal.status, 400);
  await removal.arrayBuffer();
  assert.deepEqual(f.calls, []);
});

test('Transfer upload accepts only bounded uncompressed octet-stream data', async (t) => {
  const f = await fixture(t);
  for (const response of [
    await f.json(`/${ID}/upload?path=file.txt`, 'POST', { ownerId: BERT }),
    await f.request(`/${ID}/upload?path=file.txt`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip' }, body: new Uint8Array([0, 1, 2]) }),
  ]) {
    assert.ok(response.status === 400 || response.status === 415);
    await response.arrayBuffer();
  }
  const oversized = await f.request(`/${ID}/upload?path=large.bin`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(25 * 1024 * 1024 + 1) });
  assert.equal(oversized.status, 413);
  await oversized.arrayBuffer();
  assert.deepEqual(f.calls, []);
});

test('Transfer unexpected service errors never expose remote credentials or host paths', async (t) => {
  const f = await fixture(t);
  f.fail(new Error('synthetic-fixture-password at /private/host/share; remote user anna'));
  const response = await f.request(`/${ID}/entries?path=`);
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /synthetic-fixture-password|private\/host|remote user anna/);
  assert.deepEqual(f.calls, [{ method: 'listEntries', args: [ANNA, ID, ''] }]);
});

test('Transfer routes never expose host-key observations from an untyped service error', async (t) => {
  const f = await fixture(t);
  f.fail(Object.assign(new Error('synthetic-fixture-password at /private/host/share'), {
    code: 'TRANSFER_HOST_KEY_REQUIRED', statusCode: 409, observedFingerprint: VALID_FINGERPRINT,
  }));
  const response = await f.json('/test', 'POST', CONFIG);
  assert.equal(response.status, 503);
  const text = await response.text();
  const body = JSON.parse(text) as { error: Record<string, unknown> };
  assert.equal(body.error.code, 'TRANSFER_SERVICE_UNAVAILABLE');
  assert.equal(Object.hasOwn(body.error, 'observedFingerprint'), false);
  assert.ok(!text.includes(VALID_FINGERPRINT));
  assert.doesNotMatch(text, /synthetic-fixture-password|private\/host/);
});

test('Transfer routes expose only a canonical observation from the typed SFTP host-key challenge', async (t) => {
  const f = await fixture(t);
  f.fail(new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', true, VALID_FINGERPRINT));
  const response = await f.json('/test', 'POST', { ...CONFIG, protocol: 'sftp' });
  assert.equal(response.status, 409);
  const body = await response.json() as { error: Record<string, unknown> };
  assert.equal(body.error.code, 'TRANSFER_HOST_KEY_REQUIRED');
  assert.equal(body.error.observedFingerprint, VALID_FINGERPRINT);
  assert.equal(Buffer.from(String(body.error.observedFingerprint).slice(7), 'base64').length, 32);
  assert.doesNotMatch(JSON.stringify(body), /synthetic-fixture-password|private\/host/);
});

test('Transfer routes withhold malformed observations and observations on a typed host-key mismatch', async (t) => {
  const f = await fixture(t);
  for (const fingerprint of [
    'SHA256:short', `${VALID_FINGERPRINT}=`, `${VALID_FINGERPRINT}\n`,
    `SHA256:${'A'.repeat(42)}B`, `SHA256:${'!'.repeat(43)}`, `MD5:${'a'.repeat(32)}`,
  ]) {
    f.fail(new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', true, fingerprint));
    const response = await f.json('/test', 'POST', { ...CONFIG, protocol: 'sftp' });
    assert.equal(response.status, 409);
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(body.error.code, 'TRANSFER_HOST_KEY_REQUIRED');
    assert.equal(Object.hasOwn(body.error, 'observedFingerprint'), false);
  }
  f.fail(new TransferClientError('TRANSFER_HOST_KEY_MISMATCH', false, VALID_FINGERPRINT));
  const response = await f.json('/test', 'POST', { ...CONFIG, protocol: 'sftp' });
  assert.equal(response.status, 403);
  const body = await response.json() as { error: Record<string, unknown> };
  assert.equal(body.error.code, 'TRANSFER_HOST_KEY_MISMATCH');
  assert.equal(Object.hasOwn(body.error, 'observedFingerprint'), false);
  assert.ok(!JSON.stringify(body).includes(VALID_FINGERPRINT));
});

test('Transfer routes preserve a safe typed unsupported-operation response for file deletion', async (t) => {
  const f = await fixture(t);
  f.fail(new TransferClientError('TRANSFER_UNSUPPORTED'));
  const response = await f.request(`/${ID}/entry?path=Berichte%2FAlt.txt&kind=file`, { method: 'DELETE' });
  assert.equal(response.status, 405);
  const body = await response.json() as { error: Record<string, unknown> };
  assert.equal(body.error.code, 'TRANSFER_UNSUPPORTED');
  assert.equal(Object.hasOwn(body.error, 'observedFingerprint'), false);
  assert.deepEqual(f.calls, [{ method: 'remove', args: [ANNA, ID, 'Berichte/Alt.txt', 'file'] }]);
});

