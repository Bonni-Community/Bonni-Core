import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebdavRepository } from '../apps/backend/dist/system/routes/explorer/webdav/webdav-repository.js';
import { createWebdavConnectionService } from '../apps/backend/dist/system/routes/explorer/webdav/webdav-service.js';
import { WebdavClientError, type WebdavConfig, type WebdavTransport } from '../apps/backend/dist/system/routes/explorer/webdav/webdav-contracts.js';

const alice = 'cm5xq8vea000010p9h86hf001', bob = 'cm5xq8vea000010p9h86hf002';
const idA = '11111111-1111-4111-8111-111111111111', idB = '22222222-2222-4222-8222-222222222222';
const input = { name: 'Meine WebDAV-Ablage', server: 'https://dav.example.invalid/team/', username: 'alice', password: 'WEBDAV-Fixture!Passwort2026',
  mode: 'auto', webdavUrl: '', folder: '', readOnly: false };
function fixture(t: { after: (fn: () => void) => void }) {
  const previous = process.env.MODULE_PRIVATE_DATA_SECRET;
  process.env.MODULE_PRIVATE_DATA_SECRET = '9kRfM2V!FiXtureOnly$KeyNeverProduction_82hH76tK4pE9';
  t.after(() => { if (previous === undefined) delete process.env.MODULE_PRIVATE_DATA_SECRET; else process.env.MODULE_PRIVATE_DATA_SECRET = previous; });
  const rows = new Map<string, any>();
  const accounts = new Map([alice, bob].map(id => [id, { id, isActive: true, type: 'MEMBER', personId: `person-${id}` }]));
  let failPersist = false, conflicts = 0, transactionCalls = 0;
  let transactionQueue: Promise<void> = Promise.resolve();
  const account = { async findUnique({ where }: any) { return structuredClone(accounts.get(where.id) ?? null); } };
  const settings = (current: Map<string, any>) => ({
    async findMany({ where }: any) { return [...current].filter(([key]) => key.startsWith(where.key.startsWith)).map(([key, value]) => ({ key, value: structuredClone(value) })); },
    async findUnique({ where }: any) { return current.has(where.key) ? { value: structuredClone(current.get(where.key)) } : null; },
    async count({ where }: any) { return [...current.keys()].filter(key => key.startsWith(where.key.startsWith)).length; },
    async create({ data }: any) { if (failPersist) throw new Error('private database path and password must not be public'); if (current.has(data.key)) throw { code: 'P2002' }; current.set(data.key, structuredClone(data.value)); },
    async updateMany({ where, data }: any) { if (failPersist) throw new Error('fixture-persist-failed'); const value = current.get(where.key); if (!value || value.revision !== where.value.equals) return { count: 0 }; current.set(where.key, structuredClone(data.value)); return { count: 1 }; },
    async deleteMany({ where }: any) { if (failPersist) throw new Error('fixture-persist-failed'); const value = current.get(where.key); if (!value || value.revision !== where.value.equals) return { count: 0 }; current.delete(where.key); return { count: 1 }; },
  });
  const prisma = {
    account, systemSetting: settings(rows),
    async $transaction<T>(work: (tx: { account: typeof account; systemSetting: ReturnType<typeof settings> }) => Promise<T>, options: unknown) {
      transactionCalls++;
      assert.deepEqual(options, { isolationLevel: 'Serializable' });
      const pending = transactionQueue.then(async () => {
        if (conflicts > 0) { conflicts--; throw Object.assign(new Error('synthetic serialization conflict'), { code: 'P2034' }); }
        const staged = structuredClone(rows);
        const result = await work({ account, systemSetting: settings(staged) });
        rows.clear(); for (const [key, value] of staged) rows.set(key, value);
        return result;
      });
      transactionQueue = pending.then(() => undefined, () => undefined);
      return pending;
    },
  };
  const calls: { action: string; config?: WebdavConfig; path?: string }[] = [];
  const transport: WebdavTransport = {
    async health() { return { available: true, client: 'webdav', version: null }; },
    async probe(config) { calls.push({ action: 'probe', config: structuredClone(config) }); return { ok: true, checkedAt: '2026-12-19T10:00:00.000Z' }; },
    async list(config, path) { calls.push({ action: 'list', config, path }); return []; },
    async download(config, path) { calls.push({ action: 'download', config, path }); return Buffer.from([0, 255, 13]); },
    async upload(config, path) { calls.push({ action: 'upload', config, path }); },
    async mkdir(config, path) { calls.push({ action: 'mkdir', config, path }); },
    async rename(config, from, to) { calls.push({ action: 'rename', config, path: `${from}:${to}` }); },
    async remove(config, path) { calls.push({ action: 'remove', config, path }); },
  };
  const repository = createWebdavRepository({ prisma });
  let next = idA;
  const options = { repository, transport, newId: () => next, now: () => new Date('2026-12-19T10:00:00.000Z') };
  return { rows, accounts, calls, transport, repository, prisma, options, service: createWebdavConnectionService(options), setId: (id: string) => { next = id; }, failPersist: () => { failPersist = true; }, conflict: (count: number) => { conflicts = count; }, transactions: () => transactionCalls };
}

test('real CUID accounts own separate encrypted per-connection records; public DTOs never contain passwords or ciphertext', async t => {
  const f = fixture(t);
  const first = await f.service.create(alice, input);
  assert.equal(first.connection.id, idA); assert.equal(first.connection.revision, 1);
  assert.equal(first.connection.hasPassword, true);
  assert.equal(first.connection.username, input.username);
  const stored = f.rows.get(`personal-webdav:${alice}:${idA}`);
  assert.match(stored.credentialsEncrypted, /^mpd1\./);
  assert.ok(!JSON.stringify(stored).includes(input.password));
  assert.ok(!JSON.stringify(stored.config).includes('"credentials"') && !JSON.stringify(stored.config).includes('"password"'));
  assert.ok(!JSON.stringify(first).includes(input.password));
  assert.ok(!JSON.stringify(first).includes(stored.credentialsEncrypted));
  f.setId(idB); await f.service.create(bob, { ...input, username: 'bob', password: 'Bob-Fixture!Password' });
  assert.deepEqual((await f.service.list(alice)).connections.map(row => row.id), [idA]);
  assert.deepEqual((await f.service.list(bob)).connections.map(row => row.id), [idB]);
  await assert.rejects(() => f.service.testSaved(bob, idA), { code: 'WEBDAV_CONNECTION_NOT_FOUND' });
  await f.service.testSaved(alice, idA);
  assert.equal(f.calls.at(-1)!.config!.credentials.password, input.password);
});

test('existing privateData binds encrypted credentials to both account and connection', async t => {
  const f = fixture(t); await f.service.create(alice, input); f.setId(idB); await f.service.create(bob, input);
  const a = f.rows.get(`personal-webdav:${alice}:${idA}`), b = f.rows.get(`personal-webdav:${bob}:${idB}`);
  b.credentialsEncrypted = a.credentialsEncrypted;
  const before = f.calls.length;
  await assert.rejects(() => f.service.testSaved(bob, idB), { code: 'WEBDAV_STORAGE_UNAVAILABLE' });
  assert.equal(f.calls.length, before, 'failed owner/connection binding never reaches the WEBDAV transport');
});

test('create requires a successful probe and a functioning sealed store; failed persistence never reports an assignment', async t => {
  const f = fixture(t);
  f.transport.probe = async () => { throw new WebdavClientError('WEBDAV_AUTH_FAILED'); };
  await assert.rejects(() => f.service.create(alice, input), { code: 'WEBDAV_AUTH_FAILED' }); assert.equal(f.rows.size, 0);
  const g = fixture(t); g.failPersist();
  await assert.rejects(() => g.service.create(alice, input)); assert.equal(g.rows.size, 0);
  const h = fixture(t); delete process.env.MODULE_PRIVATE_DATA_SECRET;
  await assert.rejects(() => h.service.create(alice, input)); assert.equal(h.calls.length, 0); assert.equal(h.rows.size, 0);
});

test('transient tests do not persist and wrong accounts, terminals, inactive accounts and body owner overrides cannot connect', async t => {
  const f = fixture(t); await f.service.test(alice, input); assert.equal(f.rows.size, 0);
  for (const patch of [{ isActive: false }, { type: 'TERMINAL' }, { personId: null }]) {
    const old = structuredClone(f.accounts.get(alice)!); Object.assign(f.accounts.get(alice)!, patch); const before = f.calls.length;
    await assert.rejects(() => f.service.test(alice, input)); assert.equal(f.calls.length, before); f.accounts.set(alice, old);
  }
  for (const field of ['ownerId', 'accountId', 'tenantId', 'revision', 'credentials', 'domain', 'port', 'protocol', 'share', 'protection']) await assert.rejects(() => f.service.create(alice, { ...input, [field]: 'other' }), { code: 'WEBDAV_CONFIG_INVALID' });
});

test('updates retain omitted passwords only for the same target identity and require a fresh successful probe', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  await f.service.update(alice, idA, { name: 'Neuer Name' }, 1);
  assert.equal(f.calls.at(-1)!.config!.credentials.password, input.password);
  for (const patch of [{ server: 'https://other.example.invalid' }, { server: 'https://other.example.invalid', webdavUrl: 'https://other.example.invalid/team/' },
    { username: 'other' }, { webdavUrl: 'https://dav.example.invalid/other/' }]) {
    await assert.rejects(() => f.service.update(alice, idA, patch, 2), { code: 'WEBDAV_PASSWORD_REENTRY_REQUIRED' });
  }
  await assert.rejects(() => f.service.update(alice, idA, { password: '' }, 2));
  f.transport.probe = async () => { throw new WebdavClientError('WEBDAV_NETWORK_FAILED', true); };
  await assert.rejects(() => f.service.update(alice, idA, { name: 'Fehlgeschlagen' }, 2), { code: 'WEBDAV_NETWORK_FAILED' });
  assert.equal((await f.service.list(alice)).connections[0]!.revision, 2);
});

test('equivalent normalized URL spelling does not require retyping a stored password', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  const result = await f.service.update(alice, idA, { server: input.server.slice(0, -1), webdavUrl: input.server.slice(0, -1) }, 1);
  assert.equal(result.connection.revision, 2);
  assert.equal(f.calls.at(-1)!.config!.credentials.password, input.password);
});

test('revision CAS rejects an update racing another committed edit and a stale disconnect', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; }), preparing = new Promise<void>(resolve => { entered = resolve; });
  const original = f.transport.probe;
  f.transport.probe = async config => { if (config.name === 'Slow') { entered(); await waiting; } return original(config); };
  const slow = f.service.update(alice, idA, { name: 'Slow' }, 1); await preparing;
  await createWebdavConnectionService(f.options).update(alice, idA, { name: 'Fast' }, 1); release();
  await assert.rejects(() => slow, { code: 'WEBDAV_REVISION_CONFLICT' });
  assert.equal((await f.service.list(alice)).connections[0]!.name, 'Fast');
  await assert.rejects(() => f.service.disconnect(alice, idA, 1), { code: 'WEBDAV_REVISION_CONFLICT' });
  await f.service.disconnect(alice, idA, 2); assert.equal(f.rows.size, 0);
});

test('account deactivation during probe prevents persistence and leaves the previous record intact', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  const before = structuredClone([...f.rows]);
  f.transport.probe = async () => { f.accounts.get(alice)!.isActive = false; return { ok: true, checkedAt: '2026-12-19T11:00:00.000Z' }; };
  await assert.rejects(() => f.service.update(alice, idA, { name: 'Changed' }, 1), { code: 'WEBDAV_ACCOUNT_INACTIVE' });
  assert.deepEqual([...f.rows], before);
});

test('content operations enforce readOnly before remote access and respect exact-name collision checks', async t => {
  const f = fixture(t); await f.service.create(alice, { ...input, readOnly: true });
  const before = f.calls.length;
  for (const operation of [() => f.service.upload(alice, idA, 'a.txt', Buffer.from('x')), () => f.service.mkdir(alice, idA, 'folder'),
    () => f.service.rename(alice, idA, 'a.txt', 'b.txt'), () => f.service.remove(alice, idA, 'a.txt', 'file')]) await assert.rejects(operation, { code: 'WEBDAV_READ_ONLY' });
  assert.equal(f.calls.length, before);
  assert.deepEqual((await f.service.download(alice, idA, 'a.txt')).bytes, Buffer.from([0, 255, 13]));
  await f.service.update(alice, idA, { readOnly: false }, 1);
  f.transport.list = async () => [{ name: 'Existing.txt', path: 'Existing.txt', type: 'file', size: 1, modifiedAt: null }];
  await assert.rejects(() => f.service.upload(alice, idA, 'Existing.txt', Buffer.from('x')), { code: 'WEBDAV_TARGET_EXISTS' });
  await assert.rejects(() => f.service.rename(alice, idA, 'a.txt', 'Existing.txt'), { code: 'WEBDAV_TARGET_EXISTS' });
  assert.ok(!f.calls.some(row => row.action === 'upload' || row.action === 'rename'));
});

test('invalid paths and injected persisted config cannot escape the owner scope or leak through public metadata', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  for (const path of ['../other', '/outside', 'x\\..\\outside', 'a\nother']) await assert.rejects(() => f.service.listEntries(alice, idA, path));
  f.rows.get(`personal-webdav:${alice}:${idA}`).config.password = 'CORRUPTED-PLAINTEXT-MUST-NOT-ESCAPE';
  try { const result = await f.service.list(alice); assert.ok(!JSON.stringify(result).includes('CORRUPTED')); }
  catch (error) { assert.equal((error as { code: string }).code, 'WEBDAV_STORAGE_UNAVAILABLE'); }
});

test('a busy transport is an honest capability and probe failure, never a successful connection', async t => {
  const f = fixture(t);
  f.transport.health = async () => ({ available: false, client: 'webdav', version: null, code: 'WEBDAV_BUSY' });
  f.transport.probe = async () => { throw new WebdavClientError('WEBDAV_BUSY'); };
  assert.equal((await f.service.list(alice)).capabilities.available, false);
  await assert.rejects(() => f.service.create(alice, input), { code: 'WEBDAV_BUSY' });
  assert.equal(f.rows.size, 0);
});

test('switching a manual connection to automatic mode preserves its explicit HTTPS WebDAV address and folder', async t => {
  const f = fixture(t);
  const explicit = 'https://dav.example.invalid/custom-collection/';
  await f.service.create(alice, { ...input, mode: 'manual', webdavUrl: explicit, folder: 'Eigene Dateien' });
  const result = await f.service.update(alice, idA, { mode: 'auto' }, 1);
  assert.equal(result.connection.mode, 'auto'); assert.equal(result.connection.folder, 'Eigene Dateien');
  assert.equal(result.connection.webdavUrl, explicit);
  const probed = f.calls.at(-1)!.config!;
  assert.equal(probed.webdavUrl, explicit); assert.equal(probed.folder, 'Eigene Dateien');
});

test('only listing permits the empty connection root; file and directory mutations never operate on that root', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  await f.service.listEntries(alice, idA, '');
  const before = f.calls.length;
  for (const action of [() => f.service.download(alice, idA, ''), () => f.service.upload(alice, idA, '', Buffer.from('x')),
    () => f.service.mkdir(alice, idA, ''), () => f.service.rename(alice, idA, '', 'new'),
    () => f.service.rename(alice, idA, 'old', ''), () => f.service.remove(alice, idA, '', 'directory')]) await assert.rejects(action, { code: 'WEBDAV_PATH_INVALID' });
  assert.equal(f.calls.length, before);
});

test('generic automatic and empty-manual configurations use the exact collection URL without a Nextcloud or username suffix', async t => {
  const f = fixture(t);
  const automatic = await f.service.create(alice, input);
  assert.equal(automatic.connection.webdavUrl, input.server);
  assert.equal(f.calls.at(-1)!.config!.webdavUrl, input.server);
  f.setId(idB);
  const manual = await f.service.create(alice, { ...input, mode: 'manual' });
  assert.equal(manual.connection.webdavUrl, input.server);
  assert.ok(!manual.connection.webdavUrl.includes('remote.php') && !manual.connection.webdavUrl.includes('alice'));
});

test('directory deletion is unsupported and never reaches the transport, while listing advertises that limit', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  assert.equal((await f.service.list(alice)).capabilities.folderDelete, false);
  assert.equal((await f.service.listEntries(alice, idA, '')).capabilities.folderDelete, false);
  const before = f.calls.length;
  await assert.rejects(() => f.service.remove(alice, idA, 'Ordner', 'directory'), { code: 'WEBDAV_DIRECTORY_DELETE_UNSUPPORTED', statusCode: 405 });
  assert.equal(f.calls.length, before);
});

const quotaId = (value: number) => `12345678-1234-4234-8234-${value.toString(16).padStart(12, '0')}`;
test('serializable admission permits only one of two already-probed creations at 99 and preserves all 100 visible records', async t => {
  const f = fixture(t);
  for (let index = 1; index <= 99; index++) { f.setId(quotaId(index)); await f.service.create(alice, input); }
  let arrived = 0, release!: () => void;
  const both = new Promise<void>(resolve => { release = resolve; });
  f.transport.probe = async () => {
    if (++arrived === 2) release(); let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([both, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('quota-probe-barrier-timeout')), 3000); })]); }
    finally { clearTimeout(timer); }
    return { ok: true, checkedAt: '2026-12-19T10:00:00.000Z' };
  };
  const one = createWebdavConnectionService({ ...f.options, newId: () => quotaId(100) });
  const two = createWebdavConnectionService({ ...f.options, newId: () => quotaId(101) });
  const results = await Promise.allSettled([one.create(alice, input), two.create(alice, input)]);
  assert.equal(arrived, 2, 'both requests have passed the nontransactional UI preflight');
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected'); assert.ok(rejected?.status === 'rejected');
  assert.equal(rejected.reason.code, 'WEBDAV_CONNECTION_LIMIT'); assert.equal(rejected.reason.statusCode, 409);
  assert.equal(f.rows.size, 100); assert.equal((await f.service.list(alice)).connections.length, 100);
});

test('existing over-limit rows remain listable and serialization retries are bounded without repeating the remote probe', async t => {
  const f = fixture(t); f.conflict(2);
  await f.service.create(alice, input);
  assert.equal(f.transactions(), 3); assert.equal(f.calls.filter(call => call.action === 'probe').length, 1);
  const original = structuredClone(f.rows.get(`personal-webdav:${alice}:${idA}`));
  const { createModulePrivateDataRuntime } = await import('../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js');
  const vault = createModulePrivateDataRuntime('core.webdav-connections');
  for (let index = 1; index <= 100; index++) {
    const id = quotaId(index);
    f.rows.set(`personal-webdav:${alice}:${id}`, { ...original, id,
      credentialsEncrypted: vault.encrypt(`${Buffer.from(alice).toString('hex')}:${id}`, 'webdav.credentials.v1', JSON.stringify({ username: input.username, password: input.password })) });
  }
  assert.equal((await f.service.list(alice)).connections.length, 101);
  const before = f.calls.length;
  await assert.rejects(() => f.service.create(alice, input), { code: 'WEBDAV_CONNECTION_LIMIT', statusCode: 409 });
  assert.equal(f.calls.length, before, 'an already-full account is rejected before another probe');
  const g = fixture(t); g.conflict(3);
  await assert.rejects(() => g.service.create(alice, input), { code: 'WEBDAV_STORAGE_UNAVAILABLE', statusCode: 503 });
  assert.equal(g.transactions(), 3); assert.equal(g.rows.size, 0); assert.equal(g.calls.filter(call => call.action === 'probe').length, 1);
});

test('all credential-bearing writes require a transaction and persistence failures never change the previous row', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  const before = structuredClone([...f.rows]);
  f.failPersist();
  await assert.rejects(() => f.service.update(alice, idA, { name: 'Must not persist' }, 1));
  await assert.rejects(() => f.service.disconnect(alice, idA, 1));
  assert.deepEqual([...f.rows], before);
  const unsupported = createWebdavRepository({ prisma: { ...f.prisma, $transaction: undefined } });
  const row = structuredClone(f.rows.get(`personal-webdav:${alice}:${idA}`));
  await assert.rejects(() => unsupported.create(alice, { ...row, id: idB }), { code: 'WEBDAV_STORAGE_UNAVAILABLE' });
  await assert.rejects(() => unsupported.replace(alice, { ...row, revision: 2 }, 1), { code: 'WEBDAV_STORAGE_UNAVAILABLE' });
  await assert.rejects(() => unsupported.remove(alice, idA, 1), { code: 'WEBDAV_STORAGE_UNAVAILABLE' });
  assert.deepEqual([...f.rows], before);
});
