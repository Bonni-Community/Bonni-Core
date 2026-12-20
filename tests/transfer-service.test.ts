import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTransferRepository } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-repository.js';
import { createTransferConnectionService } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-service.js';
import { TransferClientError, type TransferConfig, type TransferTransport } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-contracts.js';

const alice = 'cm5xq8vea000010p9h86hf001', bob = 'cm5xq8vea000010p9h86hf002';
const idA = '11111111-1111-4111-8111-111111111111', idB = '22222222-2222-4222-8222-222222222222';
const fingerprint = 'SHA256:' + Buffer.alloc(32, 7).toString('base64').replace(/=+$/, '');
const input = { name: 'Mein SFTP', server: 'files.example.invalid', username: 'alice', password: 'TRANSFER-Fixture!Passwort2026',
  protocol: 'sftp', mode: 'auto', port: 22, ftpsMode: 'explicit', folder: '/private', readOnly: false, allowInsecure: false, hostFingerprint: fingerprint };
function fixture(t: { after: (fn: () => void) => void }) {
  const previous = process.env.MODULE_PRIVATE_DATA_SECRET;
  process.env.MODULE_PRIVATE_DATA_SECRET = '9kRfM2V!FiXtureOnly$KeyNeverProduction_82hH76tK4pE9';
  t.after(() => { if (previous === undefined) delete process.env.MODULE_PRIVATE_DATA_SECRET; else process.env.MODULE_PRIVATE_DATA_SECRET = previous; });
  const rows = new Map<string, any>();
  const accounts = new Map([alice, bob].map(id => [id, { id, isActive: true, type: 'MEMBER', personId: `person-${id}` }]));
  let failPersist = false;
  const prisma = {
    account: { async findUnique({ where }: any) { return structuredClone(accounts.get(where.id) ?? null); } },
    systemSetting: {
      async findMany({ where }: any) { return [...rows].filter(([key]) => key.startsWith(where.key.startsWith)).map(([key, value]) => ({ key, value: structuredClone(value) })); },
      async findUnique({ where }: any) { return rows.has(where.key) ? { value: structuredClone(rows.get(where.key)) } : null; },
      async create({ data }: any) { if (failPersist) throw new Error('private database path and password must not be public'); if (rows.has(data.key)) throw { code: 'P2002' }; rows.set(data.key, structuredClone(data.value)); },
      async updateMany({ where, data }: any) { if (failPersist) throw new Error('fixture-persist-failed'); const value = rows.get(where.key); if (!value || value.revision !== where.value.equals) return { count: 0 }; rows.set(where.key, structuredClone(data.value)); return { count: 1 }; },
      async deleteMany({ where }: any) { const value = rows.get(where.key); if (!value || value.revision !== where.value.equals) return { count: 0 }; rows.delete(where.key); return { count: 1 }; },
    },
  };
  const calls: { action: string; config?: TransferConfig; path?: string }[] = [];
  const transport: TransferTransport = {
    async health() { return { available: true, client: 'ftp-ftps-sftp', version: null }; },
    async probe(config) { calls.push({ action: 'probe', config: structuredClone(config) }); return { ok: true, checkedAt: '2026-12-19T10:00:00.000Z' }; },
    async list(config, path) { calls.push({ action: 'list', config, path }); return []; },
    async download(config, path) { calls.push({ action: 'download', config, path }); return Buffer.from([0, 255, 13]); },
    async upload(config, path) { calls.push({ action: 'upload', config, path }); },
    async mkdir(config, path) { calls.push({ action: 'mkdir', config, path }); },
    async rename(config, from, to) { calls.push({ action: 'rename', config, path: `${from}:${to}` }); },
    async remove(config, path) { calls.push({ action: 'remove', config, path }); },
  };
  const repository = createTransferRepository({ prisma });
  let next = idA;
  const options = { repository, transport, newId: () => next, now: () => new Date('2026-12-19T10:00:00.000Z') };
  return { rows, accounts, calls, transport, repository, options, service: createTransferConnectionService(options), setId: (id: string) => { next = id; }, failPersist: () => { failPersist = true; } };
}

test('real CUID accounts own separate encrypted per-connection records; public DTOs never contain passwords or ciphertext', async t => {
  const f = fixture(t);
  const first = await f.service.create(alice, input);
  assert.equal(first.connection.id, idA); assert.equal(first.connection.revision, 1);
  assert.equal(first.connection.hasPassword, true);
  assert.equal(first.connection.username, input.username);
  const stored = f.rows.get(`personal-transfer:${alice}:${idA}`);
  assert.match(stored.credentialsEncrypted, /^mpd1\./);
  assert.ok(!JSON.stringify(stored).includes(input.password));
  assert.ok(!JSON.stringify(stored.config).includes('"credentials"') && !JSON.stringify(stored.config).includes('"password"'));
  assert.ok(!JSON.stringify(first).includes(input.password));
  assert.ok(!JSON.stringify(first).includes(stored.credentialsEncrypted));
  f.setId(idB); await f.service.create(bob, { ...input, username: 'bob', password: 'Bob-Fixture!Password' });
  assert.deepEqual((await f.service.list(alice)).connections.map(row => row.id), [idA]);
  assert.deepEqual((await f.service.list(bob)).connections.map(row => row.id), [idB]);
  await assert.rejects(() => f.service.testSaved(bob, idA), { code: 'TRANSFER_CONNECTION_NOT_FOUND' });
  await f.service.testSaved(alice, idA);
  assert.equal(f.calls.at(-1)!.config!.credentials.password, input.password);
});

test('existing privateData binds encrypted credentials to both account and connection', async t => {
  const f = fixture(t); await f.service.create(alice, input); f.setId(idB); await f.service.create(bob, input);
  const a = f.rows.get(`personal-transfer:${alice}:${idA}`), b = f.rows.get(`personal-transfer:${bob}:${idB}`);
  b.credentialsEncrypted = a.credentialsEncrypted;
  const before = f.calls.length;
  await assert.rejects(() => f.service.testSaved(bob, idB), { code: 'TRANSFER_STORAGE_UNAVAILABLE' });
  assert.equal(f.calls.length, before, 'failed owner/connection binding never reaches the TRANSFER transport');
});

test('create requires a successful probe and a functioning sealed store; failed persistence never reports an assignment', async t => {
  const f = fixture(t);
  f.transport.probe = async () => { throw new TransferClientError('TRANSFER_AUTH_FAILED'); };
  await assert.rejects(() => f.service.create(alice, input), { code: 'TRANSFER_AUTH_FAILED' }); assert.equal(f.rows.size, 0);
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
  for (const field of ['ownerId', 'accountId', 'tenantId', 'revision', 'credentials', 'domain', 'webdavUrl', 'share', 'protection', 'rejectUnauthorized']) await assert.rejects(() => f.service.create(alice, { ...input, [field]: 'other' }), { code: 'TRANSFER_CONFIG_INVALID' });
});

test('updates retain omitted passwords only for the same target identity and require a fresh successful probe', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  await f.service.update(alice, idA, { name: 'Neuer Name' }, 1);
  assert.equal(f.calls.at(-1)!.config!.credentials.password, input.password);
  for (const patch of [{ server: 'other.example.invalid' }, { username: 'other' }, { protocol: 'ftps' }, { port: 2022 }, { ftpsMode: 'implicit' },
    { hostFingerprint: 'SHA256:' + Buffer.alloc(32, 8).toString('base64').replace(/=+$/, '') }]) {
    await assert.rejects(() => f.service.update(alice, idA, patch, 2), { code: 'TRANSFER_PASSWORD_REENTRY_REQUIRED' });
  }
  await assert.rejects(() => f.service.update(alice, idA, { password: '' }, 2));
  f.transport.probe = async () => { throw new TransferClientError('TRANSFER_NETWORK_FAILED', true); };
  await assert.rejects(() => f.service.update(alice, idA, { name: 'Fehlgeschlagen' }, 2), { code: 'TRANSFER_NETWORK_FAILED' });
  assert.equal((await f.service.list(alice)).connections[0]!.revision, 2);
});

test('equivalent normalized host spelling does not require retyping a stored password', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  const result = await f.service.update(alice, idA, { server: input.server.toUpperCase() }, 1);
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
  await createTransferConnectionService(f.options).update(alice, idA, { name: 'Fast' }, 1); release();
  await assert.rejects(() => slow, { code: 'TRANSFER_REVISION_CONFLICT' });
  assert.equal((await f.service.list(alice)).connections[0]!.name, 'Fast');
  await assert.rejects(() => f.service.disconnect(alice, idA, 1), { code: 'TRANSFER_REVISION_CONFLICT' });
  await f.service.disconnect(alice, idA, 2); assert.equal(f.rows.size, 0);
});

test('account deactivation during probe prevents persistence and leaves the previous record intact', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  const before = structuredClone([...f.rows]);
  f.transport.probe = async () => { f.accounts.get(alice)!.isActive = false; return { ok: true, checkedAt: '2026-12-19T11:00:00.000Z' }; };
  await assert.rejects(() => f.service.update(alice, idA, { name: 'Changed' }, 1), { code: 'TRANSFER_ACCOUNT_INACTIVE' });
  assert.deepEqual([...f.rows], before);
});

test('content operations enforce readOnly before remote access and respect exact-name collision checks', async t => {
  const f = fixture(t); await f.service.create(alice, { ...input, readOnly: true });
  const before = f.calls.length;
  for (const operation of [() => f.service.upload(alice, idA, 'a.txt', Buffer.from('x')), () => f.service.mkdir(alice, idA, 'folder'),
    () => f.service.rename(alice, idA, 'a.txt', 'b.txt'), () => f.service.remove(alice, idA, 'a.txt', 'file')]) await assert.rejects(operation, { code: 'TRANSFER_READ_ONLY' });
  assert.equal(f.calls.length, before);
  assert.deepEqual((await f.service.download(alice, idA, 'a.txt')).bytes, Buffer.from([0, 255, 13]));
  await f.service.update(alice, idA, { readOnly: false }, 1);
  f.transport.list = async () => [{ name: 'Existing.txt', path: 'Existing.txt', type: 'file', size: 1, modifiedAt: null }];
  await assert.rejects(() => f.service.upload(alice, idA, 'Existing.txt', Buffer.from('x')), { code: 'TRANSFER_TARGET_EXISTS' });
  await assert.rejects(() => f.service.rename(alice, idA, 'a.txt', 'Existing.txt'), { code: 'TRANSFER_TARGET_EXISTS' });
  assert.ok(!f.calls.some(row => row.action === 'upload' || row.action === 'rename'));
});

test('invalid paths and injected persisted config cannot escape the owner scope or leak through public metadata', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  for (const path of ['../other', '/outside', 'x\\..\\outside', 'a\nother']) await assert.rejects(() => f.service.listEntries(alice, idA, path));
  f.rows.get(`personal-transfer:${alice}:${idA}`).config.password = 'CORRUPTED-PLAINTEXT-MUST-NOT-ESCAPE';
  try { const result = await f.service.list(alice); assert.ok(!JSON.stringify(result).includes('CORRUPTED')); }
  catch (error) { assert.equal((error as { code: string }).code, 'TRANSFER_STORAGE_UNAVAILABLE'); }
});

test('a busy transport is an honest capability and probe failure, never a successful connection', async t => {
  const f = fixture(t);
  f.transport.health = async () => ({ available: false, client: 'ftp-ftps-sftp', version: null, code: 'TRANSFER_BUSY' });
  f.transport.probe = async () => { throw new TransferClientError('TRANSFER_BUSY'); };
  assert.equal((await f.service.list(alice)).capabilities.available, false);
  await assert.rejects(() => f.service.create(alice, input), { code: 'TRANSFER_BUSY' });
  assert.equal(f.rows.size, 0);
});

test('switching a manual connection to automatic mode preserves its explicit protocol, port, TLS mode and host key', async t => {
  const f = fixture(t);
  await f.service.create(alice, { ...input, mode: 'manual', port: 2022, ftpsMode: 'implicit', folder: '/Eigene Dateien' });
  const result = await f.service.update(alice, idA, { mode: 'auto' }, 1);
  assert.equal(result.connection.mode, 'auto'); assert.equal(result.connection.folder, '/Eigene Dateien');
  assert.equal(result.connection.protocol, 'sftp'); assert.equal(result.connection.port, 2022); assert.equal(result.connection.ftpsMode, 'implicit');
  assert.equal(result.connection.hostFingerprint, fingerprint);
  const probed = f.calls.at(-1)!.config!;
  assert.equal(probed.port, 2022); assert.equal(probed.folder, '/Eigene Dateien'); assert.equal(probed.hostFingerprint, fingerprint);
});

test('only listing permits the empty connection root; file and directory mutations never operate on that root', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  await f.service.listEntries(alice, idA, '');
  const before = f.calls.length;
  for (const action of [() => f.service.download(alice, idA, ''), () => f.service.upload(alice, idA, '', Buffer.from('x')),
    () => f.service.mkdir(alice, idA, ''), () => f.service.rename(alice, idA, '', 'new'),
    () => f.service.rename(alice, idA, 'old', ''), () => f.service.remove(alice, idA, '', 'directory')]) await assert.rejects(action, { code: 'TRANSFER_PATH_INVALID' });
  assert.equal(f.calls.length, before);
});

test('empty directory deletion is delegated to the bounded transport and capabilities distinguish SFTP and FTP atomicity', async t => {
  const f = fixture(t); await f.service.create(alice, input);
  assert.equal((await f.service.listEntries(alice, idA, '')).capabilities.folderDelete, true);
  assert.equal((await f.service.listEntries(alice, idA, '')).capabilities.atomicNoReplace, true);
  await f.service.remove(alice, idA, 'Ordner', 'directory'); assert.equal(f.calls.at(-1)!.action, 'remove');
  f.setId(idB); const ftp = await f.service.create(alice, { ...input, protocol: 'ftp', port: 21, allowInsecure: true, hostFingerprint: '' });
  assert.equal(ftp.connection.capabilities.atomicNoReplace, false);
});

test('an unpinned SFTP test may return a host-key challenge but no unverified connection can be persisted', async t => {
  const f = fixture(t);
  f.transport.probe = async () => { throw new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', false, fingerprint); };
  await assert.rejects(() => f.service.test(alice, { ...input, hostFingerprint: '' }), { code: 'TRANSFER_HOST_KEY_REQUIRED' });
  await assert.rejects(() => f.service.create(alice, { ...input, hostFingerprint: '' }), { code: 'TRANSFER_HOST_KEY_REQUIRED' });
  assert.equal(f.rows.size, 0);
  f.transport.probe = async () => ({ ok: true, checkedAt: '2026-12-19T10:00:00.000Z' });
  await assert.rejects(() => f.service.create(alice, { ...input, hostFingerprint: '' }), { code: 'TRANSFER_HOST_KEY_REQUIRED' });
  assert.equal(f.rows.size, 0);
});

test('plaintext FTP requires explicit consent and cannot persist an unacknowledged downgrade', async t => {
  const f = fixture(t); const before = f.calls.length;
  await assert.rejects(() => f.service.create(alice, { ...input, protocol: 'ftp', port: 21, hostFingerprint: '', allowInsecure: false }));
  assert.equal(f.calls.length, before); assert.equal(f.rows.size, 0);
});
