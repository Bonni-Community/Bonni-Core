import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import http from '@bonni/core-http';
import { createWebdavRepository } from '../apps/backend/dist/system/routes/explorer/webdav/webdav-repository.js';
import { createWebdavConnectionService } from '../apps/backend/dist/system/routes/explorer/webdav/webdav-service.js';
import { createWebdavConnectionsRouter } from '../apps/backend/dist/system/routes/explorer/webdav/webdav.routes.js';
import type { WebdavConfig, WebdavTransport } from '../apps/backend/dist/system/routes/explorer/webdav/webdav-contracts.js';
import { createModulePrivateDataRuntime } from '../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js';

const MEMBER_A = 'cm5j8a0x10000q5sqb4j3k2l1';
const MEMBER_B = 'cm5j8a0x10001q5sqb4j3k2l2';
const PASSWORD = 'fixture-only-Password-27!';
const UUIDS = ['1d402cf2-59ac-409d-a58a-223358464ac1', 'e37813d5-2528-4efb-839d-dac188f1af03'];
const INPUT = { name: 'Persönliche Webdav', server: 'https://cloud.invalid', username: 'fixture-member',
  password: PASSWORD, mode: 'auto', webdavUrl: '', folder: 'private', readOnly: false };

function databaseFixture() {
  const rows = new Map<string, any>();
  const accounts = new Map([MEMBER_A, MEMBER_B].map(id => [id, { id, isActive: true, type: 'MEMBER', personId: `person-${id}` }]));
  let transactionQueue: Promise<void> = Promise.resolve();
  const account = { async findUnique({ where }: any) { return structuredClone(accounts.get(where.id) ?? null); } };
  const settings = (current: Map<string, any>) => ({
    async findMany({ where }: any) { return [...current.entries()].filter(([key]) => key.startsWith(where.key.startsWith)).map(([key, value]) => ({ key, value: structuredClone(value) })); },
    async findUnique({ where }: any) { return current.has(where.key) ? { value: structuredClone(current.get(where.key)) } : null; },
    async count({ where }: any) { return [...current.keys()].filter(key => key.startsWith(where.key.startsWith)).length; },
    async create({ data }: any) { if (current.has(data.key)) throw Object.assign(new Error('duplicate fixture'), { code: 'P2002' }); current.set(data.key, structuredClone(data.value)); },
    async updateMany({ where, data }: any) { const row = current.get(where.key); if (!row || row.revision !== where.value.equals) return { count: 0 }; current.set(where.key, structuredClone(data.value)); return { count: 1 }; },
    async deleteMany({ where }: any) { const row = current.get(where.key); if (!row || row.revision !== where.value.equals) return { count: 0 }; current.delete(where.key); return { count: 1 }; },
  });
  return { rows, accounts, prisma: {
    account, systemSetting: settings(rows),
    async $transaction<T>(work: (tx: { account: typeof account; systemSetting: ReturnType<typeof settings> }) => Promise<T>, options: unknown) {
      assert.deepEqual(options, { isolationLevel: 'Serializable' });
      const pending = transactionQueue.then(async () => {
        const staged = structuredClone(rows);
        const result = await work({ account, systemSetting: settings(staged) });
        rows.clear(); for (const [key, value] of staged) rows.set(key, value);
        return result;
      });
      transactionQueue = pending.then(() => undefined, () => undefined); return pending;
    },
  } };
}

test('real Webdav router, service, repository and private-data port compose for CUID owners without exposing or crossing credentials', async () => {
  const previousSecret = process.env.MODULE_PRIVATE_DATA_SECRET;
  process.env.MODULE_PRIVATE_DATA_SECRET = randomBytes(48).toString('base64url');
  const database = databaseFixture();
  const events: Array<{ action: string; config?: WebdavConfig }> = [];
  const file = Buffer.from('<html><script>fixture only</script></html>');
  const transport: WebdavTransport = {
    async health() { events.push({ action: 'health' }); return { available: true, client: 'webdav', version: null }; },
    async probe(config) { events.push({ action: 'probe', config: structuredClone(config) }); return { ok: true, checkedAt: '2026-12-19T10:00:00.000Z' }; },
    async list(config) { events.push({ action: 'list', config: structuredClone(config) }); return [{ name: 'report.html', path: 'report.html', type: 'file', size: file.length, modifiedAt: null }]; },
    async download(config) { events.push({ action: 'download', config: structuredClone(config) }); return Buffer.from(file); },
    async upload(config) { events.push({ action: 'upload', config: structuredClone(config) }); },
    async mkdir(config) { events.push({ action: 'mkdir', config: structuredClone(config) }); },
    async rename(config) { events.push({ action: 'rename', config: structuredClone(config) }); },
    async remove(config) { events.push({ action: 'remove', config: structuredClone(config) }); },
  };
  let actor: string | null = MEMBER_A, idIndex = 0;
  const service = createWebdavConnectionService({ repository: createWebdavRepository({ prisma: database.prisma }), transport, newId: () => UUIDS[idIndex++]! });
  const surface = http();
  surface.use('/webdav', createWebdavConnectionsRouter(service, { authenticate(req, res, next) {
    if (!actor) return res.status(401).json({ error: { code: 'UNAUTHENTICATED' } });
    req.auth = { accountId: actor }; return next();
  } }));
  const app = await surface.createNestApplication(), server = app.getHttpAdapter().getInstance();
  const request = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown> | Buffer, headers: Record<string, string> = {}) => server.inject({
    method, url: `/webdav${url}`, ...(payload !== undefined ? { payload } : {}),
    headers: { ...(payload !== undefined && !Buffer.isBuffer(payload) ? { 'content-type': 'application/json' } : {}), ...headers },
  });
  const noSecret = (body: string) => { assert.equal(body.includes(PASSWORD), false); assert.equal(body.includes('mpd1.'), false); assert.equal(body.includes('credentialsEncrypted'), false); };
  try {
    let response = await request('POST', '/', INPUT);
    assert.equal(response.statusCode, 201); noSecret(response.body); assert.equal(response.headers['cache-control'], 'no-store');
    const own = response.json().connection; assert.equal(own.id, UUIDS[0]); assert.equal(own.username, INPUT.username); assert.equal(own.revision, 1);
    const ownKey = `personal-webdav:${MEMBER_A}:${own.id}`, ownStored = database.rows.get(ownKey);
    assert.ok(ownStored); assert.ok(ownStored.credentialsEncrypted.startsWith('mpd1.'));
    assert.equal(JSON.stringify(ownStored).includes(PASSWORD), false); assert.equal(Object.hasOwn(ownStored.config, 'credentials'), false);
    assert.equal(events.at(-1)?.config?.credentials.password, PASSWORD, 'only the injected Webdav transport receives the cleartext password');

    actor = MEMBER_B;
    response = await request('GET', '/'); assert.equal(response.statusCode, 200); assert.deepEqual(response.json().connections, []);
    const beforeForeign = events.length;
    response = await request('GET', `/${own.id}/download?path=report.html`, undefined, { 'x-owner-id': MEMBER_A });
    assert.equal(response.statusCode, 404); noSecret(response.body); assert.equal(events.length, beforeForeign);
    response = await request('POST', '/', { ...INPUT, ownerId: MEMBER_A }); assert.equal(response.statusCode, 400); assert.equal(events.length, beforeForeign);
    response = await request('POST', '/', { ...INPUT, name: 'Zweite Webdav', readOnly: true }); assert.equal(response.statusCode, 201); noSecret(response.body);
    const other = response.json().connection, otherStored = database.rows.get(`personal-webdav:${MEMBER_B}:${other.id}`);
    const beforeReadOnly = events.length;
    response = await request('POST', `/${other.id}/upload?path=new.txt`, Buffer.from('fixture'), { 'content-type': 'application/octet-stream' });
    assert.equal(response.statusCode, 403); assert.equal(events.length, beforeReadOnly);

    actor = MEMBER_A;
    response = await request('GET', `/${own.id}/download?path=report.html`);
    assert.equal(response.statusCode, 200); assert.equal(response.headers['content-type'], 'application/octet-stream');
    assert.match(String(response.headers['content-disposition']), /^attachment;/); assert.equal(response.headers['x-content-type-options'], 'nosniff'); assert.deepEqual(response.rawPayload, file);
    const beforeCipherSwap = events.length;
    database.rows.set(ownKey, { ...structuredClone(ownStored), credentialsEncrypted: otherStored.credentialsEncrypted });
    response = await request('GET', `/${own.id}/entries`); assert.equal(response.statusCode, 503); noSecret(response.body); assert.equal(events.length, beforeCipherSwap);
    const anotherProvider = createModulePrivateDataRuntime('core.smb-connections').encrypt(`${Buffer.from(MEMBER_A).toString('hex')}:${own.id}`, 'smb.credentials.v1', JSON.stringify({ username: INPUT.username, password: PASSWORD }));
    database.rows.set(ownKey, { ...structuredClone(ownStored), credentialsEncrypted: anotherProvider });
    response = await request('GET', `/${own.id}/entries`); assert.equal(response.statusCode, 503); noSecret(response.body); assert.equal(events.length, beforeCipherSwap);
    database.rows.set(ownKey, structuredClone(ownStored));

    const beforeStale = events.length;
    response = await request('DELETE', `/${own.id}/entry?path=folder&kind=directory`);
    assert.equal(response.statusCode, 405); assert.equal(events.length, beforeStale, 'collection deletion never reaches WebDAV transport');
    response = await request('PATCH', `/${own.id}`, { name: 'Stale' }, { 'if-match': '2' }); assert.equal(response.statusCode, 409); assert.equal(events.length, beforeStale);
    response = await request('PATCH', `/${own.id}`, { server: 'https://other-cloud.invalid' }, { 'if-match': '1' }); assert.equal(response.statusCode, 409); assert.equal(events.length, beforeStale);
    response = await request('PATCH', `/${own.id}`, { name: 'Aktueller Name' }, { 'if-match': '1' }); assert.equal(response.statusCode, 200); noSecret(response.body); assert.equal(response.json().connection.revision, 2);
    assert.equal(events.at(-1)?.config?.credentials.password, PASSWORD);
    response = await request('DELETE', `/${own.id}`, undefined, { 'if-match': '1' }); assert.equal(response.statusCode, 409); assert.ok(database.rows.has(ownKey));

    database.accounts.get(MEMBER_A)!.isActive = false;
    const beforeDisabled = events.length;
    response = await request('GET', `/${own.id}/entries`); assert.equal(response.statusCode, 401); assert.equal(events.length, beforeDisabled);
    database.accounts.get(MEMBER_A)!.isActive = true;
    response = await request('DELETE', `/${own.id}`, undefined, { 'if-match': '2' }); assert.equal(response.statusCode, 200);
    assert.equal(database.rows.has(ownKey), false); assert.equal(database.rows.size, 1, 'disconnect leaves the other account connection intact');
    actor = null;
    const beforeUnauthenticated = events.length;
    response = await request('POST', '/test', INPUT); assert.equal(response.statusCode, 401); assert.equal(events.length, beforeUnauthenticated);
  } finally {
    await app.close();
    if (previousSecret === undefined) delete process.env.MODULE_PRIVATE_DATA_SECRET; else process.env.MODULE_PRIVATE_DATA_SECRET = previousSecret;
  }
});
