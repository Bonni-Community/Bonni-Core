import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import ssh2, { type Connection, type Attributes } from 'ssh2';
import { createSftpClientTransport, type SftpClientOptions } from '../apps/backend/dist/system/routes/explorer/transfer/sftp-client.js';
import { normalizeTransferConfig } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-common.js';
import { TransferClientError, type TransferConfig } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-contracts.js';

const { Server, utils } = ssh2;

type Item = { type: 'file' | 'directory' | 'symlink'; bytes: Buffer; mtime: number; target?: string };
type Handle = { path: string; kind: 'file' | 'directory'; read: boolean };
const empty = (type: Item['type'], text = ''): Item => ({ type, bytes: Buffer.from(text), mtime: 1_798_000_000 });
const attrs = (item: Item): Attributes => ({ mode: item.type === 'directory' ? 0o040700 : item.type === 'symlink' ? 0o120777 : 0o100600,
  size: item.bytes.length, uid: 1000, gid: 1000, atime: item.mtime, mtime: item.mtime });
const STATUS = utils.sftp.STATUS_CODE, FLAGS = utils.sftp.OPEN_MODE;

async function fixture(t: TestContext, options: { client?: SftpClientOptions; hang?: string; malformedName?: string; failWrite?: boolean; mutateDownload?: boolean; raceRename?: boolean; raceRmdir?: boolean } = {}) {
  // Only test-local ephemeral SSH material is generated. Nothing is written
  // into source, operator profiles, known_hosts or production trust stores.
  const keys = utils.generateKeyPairSync('ed25519'), parsed = utils.parseKey(keys.private);
  assert.ok(!(parsed instanceof Error) && !Array.isArray(parsed));
  const fingerprint = `SHA256:${createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/u, '')}`;
  const files = new Map<string, Item>([['/', empty('directory')], ['/data', empty('directory')], ['/outside', empty('directory')],
    ['/data/report.txt', empty('file', 'hello')], ['/data/Folder', empty('directory')], ['/data/link', { ...empty('symlink'), target: '/outside' }]]);
  const clients = new Set<Connection>(), events: Array<{ action: string; path?: string; flags?: number }> = [];
  let authAttempts = 0, connectionCount = 0, sessionCount = 0, lookupCount = 0;
  const server = new Server({ hostKeys: [keys.private] }, client => {
    if ('setNoDelay' in client && typeof client.setNoDelay === 'function') client.setNoDelay(true);
    connectionCount++; clients.add(client); client.on('close', () => clients.delete(client)); client.on('error', () => undefined);
    client.on('authentication', context => {
      authAttempts++;
      if (context.method === 'password' && context.username === 'fixture-member' && context.password === 'fixture-sftp-password') context.accept();
      else context.reject(['password']);
    });
    client.on('session', accept => {
      sessionCount++; const session = accept();
      session.on('exec', (_accept, reject) => reject());
      session.on('shell', (_accept, reject) => reject());
      session.on('sftp', acceptSftp => {
        const sftp = acceptSftp(), handles = new Map<string, Handle>(); let nextHandle = 0;
        const emit = (action: string, remotePath?: string, flags?: number) => { events.push({ action, ...(remotePath ? { path: remotePath } : {}), ...(flags === undefined ? {} : { flags }) }); return options.hang === action; };
        const known = (id: number, remotePath: string): Item | undefined => { const item = files.get(remotePath); if (!item) sftp.status(id, STATUS.NO_SUCH_FILE, 'fixture missing'); return item; };
        const handle = (id: number, remotePath: string, kind: Handle['kind']) => { const token = Buffer.from(String(++nextHandle)); handles.set(token.toString(), { path: remotePath, kind, read: false }); sftp.handle(id, token); };
        const byHandle = (id: number, token: Buffer): Handle | undefined => { const current = handles.get(token.toString()); if (!current) sftp.status(id, STATUS.FAILURE); return current; };
        sftp.on('LSTAT', (id, remotePath) => { if (emit('lstat', remotePath)) return; const item = known(id, remotePath); if (item) sftp.attrs(id, attrs(item)); });
        sftp.on('STAT', (id, remotePath) => { if (emit('stat', remotePath)) return; const item = known(id, remotePath); if (item) sftp.attrs(id, attrs(item)); });
        sftp.on('REALPATH', (id, remotePath) => { if (emit('realpath', remotePath)) return; const item = known(id, remotePath); if (item) sftp.name(id, [{ filename: item.target || remotePath, longname: '', attrs: attrs(item) }]); });
        sftp.on('OPENDIR', (id, remotePath) => { if (emit('opendir', remotePath)) return; const item = known(id, remotePath); if (!item) return; if (item.type !== 'directory') return sftp.status(id, STATUS.FAILURE); handle(id, remotePath, 'directory'); });
        sftp.on('READDIR', (id, token) => {
          if (emit('readdir')) return; const current = byHandle(id, token); if (!current) return;
          if (current.read) return sftp.status(id, STATUS.EOF); current.read = true;
          const prefix = current.path === '/' ? '/' : `${current.path}/`;
          const entries = [...files].filter(([name]) => name.startsWith(prefix) && name !== current.path && !name.slice(prefix.length).includes('/'))
            .map(([name, item]) => ({ filename: name.slice(prefix.length), longname: '', attrs: attrs(item) }));
          entries.unshift({ filename: '.', longname: '', attrs: attrs(empty('directory')) }, { filename: '..', longname: '', attrs: attrs(empty('directory')) });
          if (options.malformedName) entries.push({ filename: options.malformedName, longname: '', attrs: attrs(empty('file')) });
          sftp.name(id, entries);
        });
        sftp.on('OPEN', (id, remotePath, flags) => {
          if (emit('open', remotePath, flags)) return;
          if (flags & FLAGS.CREAT) {
            if (files.has(remotePath) && flags & FLAGS.EXCL) return sftp.status(id, STATUS.FAILURE, 'fixture exists');
            if (!files.has(remotePath)) files.set(remotePath, empty('file'));
          }
          const item = known(id, remotePath); if (!item) return; if (item.type !== 'file') return sftp.status(id, STATUS.FAILURE); handle(id, remotePath, 'file');
        });
        sftp.on('READ', (id, token, offset, length) => {
          if (emit('read')) return; const current = byHandle(id, token); if (!current) return; const item = known(id, current.path); if (!item) return;
          if (options.mutateDownload && offset === 0) item.bytes = Buffer.from('hi');
          if (offset >= item.bytes.length) return sftp.status(id, STATUS.EOF); sftp.data(id, item.bytes.subarray(offset, offset + length));
        });
        sftp.on('WRITE', (id, token, offset, bytes) => {
          if (emit('write')) return; const current = byHandle(id, token); if (!current) return; const item = known(id, current.path); if (!item) return;
          if (options.failWrite) return sftp.status(id, STATUS.PERMISSION_DENIED, 'sensitive raw fixture message');
          const updated = Buffer.alloc(Math.max(item.bytes.length, offset + bytes.length)); item.bytes.copy(updated); bytes.copy(updated, offset); item.bytes = updated; sftp.status(id, STATUS.OK);
        });
        sftp.on('FSTAT', (id, token) => { if (emit('fstat')) return; const current = byHandle(id, token); if (!current) return; const item = known(id, current.path); if (item) sftp.attrs(id, attrs(item)); });
        sftp.on('CLOSE', (id, token) => { if (emit('close')) return; handles.delete(token.toString()); sftp.status(id, STATUS.OK); });
        sftp.on('MKDIR', (id, remotePath) => { if (emit('mkdir', remotePath)) return; if (files.has(remotePath)) return sftp.status(id, STATUS.FAILURE); files.set(remotePath, empty('directory')); sftp.status(id, STATUS.OK); });
        sftp.on('RENAME', (id, from, to) => {
          if (emit('rename', from)) return; const item = known(id, from); if (!item) return;
          if (options.raceRename) files.set(to, empty('file', 'concurrent owner data'));
          if (files.has(to)) return sftp.status(id, STATUS.FAILURE, 'fixture exists');
          for (const [path, value] of [...files]) if (path === from || path.startsWith(`${from}/`)) { files.delete(path); files.set(`${to}${path.slice(from.length)}`, value); } sftp.status(id, STATUS.OK);
        });
        sftp.on('REMOVE', (id, remotePath) => { if (emit('unlink', remotePath)) return; const item = known(id, remotePath); if (!item) return; if (item.type !== 'file') return sftp.status(id, STATUS.FAILURE); files.delete(remotePath); sftp.status(id, STATUS.OK); });
        sftp.on('RMDIR', (id, remotePath) => { if (emit('rmdir', remotePath)) return; const item = known(id, remotePath); if (!item) return; if (options.raceRmdir) files.set(`${remotePath}/concurrent.txt`, empty('file', 'concurrent')); if (item.type !== 'directory' || [...files.keys()].some(path => path.startsWith(`${remotePath}/`))) return sftp.status(id, STATUS.FAILURE); files.delete(remotePath); sftp.status(id, STATUS.OK); });
        sftp.on('EXTENDED', (id, extension) => { emit(`extended:${extension}`); sftp.status(id, STATUS.OP_UNSUPPORTED); });
      });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); assert.ok(address && typeof address === 'object');
  t.after(async () => { for (const client of clients) client.end(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const config = normalizeTransferConfig({ name: 'SFTP fixture', server: 'sftp.fixture.test', protocol: 'sftp', mode: 'manual', port: address.port,
    folder: '/data', readOnly: false, hostFingerprint: fingerprint, credentials: { username: 'fixture-member', password: 'fixture-sftp-password' } });
  const transport = createSftpClientTransport({ timeoutMs: 2000, testOnly: { allowLoopback: true }, lookup: async host => { assert.equal(host, config.server); lookupCount++; return [{ address: '127.0.0.1', family: 4 }]; }, ...options.client });
  return { config, transport, files, events, fingerprint, counts: () => ({ authAttempts, connectionCount, sessionCount, lookupCount }) };
}

test('real local SSH/SFTP verifies the pinned host and performs rooted file and empty-directory operations', async t => {
  const f = await fixture(t);
  assert.equal((await f.transport.probe(f.config)).ok, true);
  assert.deepEqual((await f.transport.list(f.config, '')).map(entry => [entry.name, entry.type]), [['Folder', 'directory'], ['link', 'symlink'], ['report.txt', 'file']]);
  assert.deepEqual(await f.transport.list(f.config, 'Folder'), [], 'a filtered dot-only batch is a valid empty folder');
  assert.deepEqual(await f.transport.download(f.config, 'report.txt'), Buffer.from('hello'));
  await f.transport.mkdir(f.config, 'New'); await f.transport.upload(f.config, 'New/plain; ü%.txt', Buffer.from('new data'));
  assert.deepEqual(f.files.get('/data/New/plain; ü%.txt')?.bytes, Buffer.from('new data'));
  assert.ok(f.events.some(event => event.action === 'open' && event.path?.includes('.bonni-upload-') && event.flags! & FLAGS.EXCL));
  await f.transport.rename(f.config, 'New/plain; ü%.txt', 'New/Renamed.txt');
  await f.transport.remove(f.config, 'New/Renamed.txt', 'file'); await f.transport.remove(f.config, 'New', 'directory');
  assert.equal(f.files.has('/data/New'), false); assert.ok(!f.events.some(event => event.action.startsWith('extended:')));
  assert.equal(f.counts().connectionCount, f.counts().lookupCount); assert.equal(f.counts().authAttempts, f.counts().sessionCount);
});

test('missing or changed SFTP fingerprints reject before any authentication or subsystem request', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport.probe({ ...f.config, hostFingerprint: '' }), error => {
    assert.ok(error instanceof TransferClientError); assert.equal(error.code, 'TRANSFER_HOST_KEY_REQUIRED'); assert.equal(error.observedFingerprint, f.fingerprint); return true;
  });
  await assert.rejects(f.transport.probe({ ...f.config, hostFingerprint: `SHA256:${'A'.repeat(43)}` }), error => {
    assert.ok(error instanceof TransferClientError); assert.equal(error.code, 'TRANSFER_HOST_KEY_MISMATCH'); assert.equal(error.observedFingerprint, undefined); return true;
  });
  assert.equal(f.counts().authAttempts, 0); assert.equal(f.counts().sessionCount, 0); assert.deepEqual(f.events, []);
});

test('SFTP authentication errors are sanitized and do not open a file session', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport.probe({ ...f.config, credentials: { ...f.config.credentials, password: 'wrong-sftp-password' } }), error => {
    assert.ok(error instanceof TransferClientError); assert.equal(error.code, 'TRANSFER_AUTH_FAILED'); assert.ok(!error.message.includes('password')); return true;
  });
  assert.equal(f.counts().sessionCount, 0); assert.deepEqual(f.events, []);
});

test('SFTP rejects traversal, symbolic links and unsafe mutation roots without following them', async t => {
  const f = await fixture(t);
  for (const path of ['../outside', '/outside', 'Folder/../../outside', 'bad\\name', 'bad\r\npath']) await assert.rejects(f.transport.list(f.config, path), { code: 'TRANSFER_PATH_INVALID' });
  assert.equal(f.counts().connectionCount, 0);
  for (const operation of [() => f.transport.list(f.config, 'link'), () => f.transport.download(f.config, 'link/secret'),
    () => f.transport.upload(f.config, 'link/new', Buffer.from('x')), () => f.transport.rename(f.config, 'link', 'elsewhere'),
    () => f.transport.remove(f.config, 'link', 'file')]) await assert.rejects(operation(), { code: 'TRANSFER_SYMLINK_UNSUPPORTED' });
  assert.ok(!f.events.some(event => event.path?.startsWith('/outside'))); assert.ok(!f.events.some(event => ['open', 'rename', 'unlink'].includes(event.action)));
  await assert.rejects(f.transport.remove(f.config, '', 'directory'), { code: 'TRANSFER_PATH_INVALID' });
});

test('SFTP read-only blocks every write before DNS and existing targets are never overwritten', async t => {
  const f = await fixture(t), readOnly = { ...f.config, readOnly: true };
  for (const operation of [() => f.transport.upload(readOnly, 'x', Buffer.from('x')), () => f.transport.mkdir(readOnly, 'x'), () => f.transport.rename(readOnly, 'report.txt', 'x'), () => f.transport.remove(readOnly, 'report.txt', 'file')]) await assert.rejects(operation(), { code: 'TRANSFER_READ_ONLY' });
  assert.equal(f.counts().lookupCount, 0);
  await assert.rejects(f.transport.upload(f.config, 'report.txt', Buffer.from('replace')), { code: 'TRANSFER_TARGET_EXISTS' });
  await assert.rejects(f.transport.rename(f.config, 'Folder', 'report.txt'), { code: 'TRANSFER_TARGET_EXISTS' });
  assert.deepEqual(f.files.get('/data/report.txt')?.bytes, Buffer.from('hello')); assert.ok(!f.events.some(event => event.action === 'open' || event.action === 'rename'));
});

test('SFTP refuses nonempty directory deletion and a failed upload cannot delete or replace the final target', async t => {
  const f = await fixture(t, { failWrite: true }); f.files.set('/data/Folder/keep.txt', empty('file', 'keep'));
  await assert.rejects(f.transport.remove(f.config, 'Folder', 'directory'), { code: 'TRANSFER_DIRECTORY_NOT_EMPTY' });
  assert.equal(f.events.some(event => event.action === 'rmdir'), false);
  await assert.rejects(f.transport.upload(f.config, 'partial.txt', Buffer.from('new')), error => { assert.ok(error instanceof TransferClientError); assert.equal(error.code, 'TRANSFER_ACCESS_DENIED'); assert.ok(!error.message.includes('sensitive')); return true; });
  assert.equal(f.files.has('/data/partial.txt'), false); assert.ok(![...f.files.keys()].some(name => name.includes('.bonni-upload-')));
  assert.ok(f.events.filter(event => event.action === 'unlink').every(event => event.path?.includes('.bonni-upload-'))); assert.equal(f.files.get('/data/Folder/keep.txt')?.bytes.toString(), 'keep');
});

test('SFTP bounds listings, downloads, uploads and detects a file shortened while reading', async t => {
  const limited = await fixture(t, { client: { maxListEntries: 1, maxFileBytes: 4 } });
  await assert.rejects(limited.transport.list(limited.config, ''), { code: 'TRANSFER_OUTPUT_LIMIT' });
  await assert.rejects(limited.transport.download(limited.config, 'report.txt'), { code: 'TRANSFER_FILE_TOO_LARGE' });
  const before = limited.counts().lookupCount; await assert.rejects(limited.transport.upload(limited.config, 'x', Buffer.alloc(5)), { code: 'TRANSFER_FILE_TOO_LARGE' }); assert.equal(limited.counts().lookupCount, before);
  const changed = await fixture(t, { mutateDownload: true }); await assert.rejects(changed.transport.download(changed.config, 'report.txt'), { code: 'TRANSFER_RESPONSE_INVALID' });
});

test('SFTP no-replace publish and nonrecursive RMDIR preserve concurrent target data', async t => {
  const f = await fixture(t, { raceRename: true, raceRmdir: true });
  await assert.rejects(f.transport.upload(f.config, 'raced.txt', Buffer.from('new upload')), { code: 'TRANSFER_OPERATION_FAILED' });
  assert.equal(f.files.get('/data/raced.txt')?.bytes.toString(), 'concurrent owner data');
  assert.ok(![...f.files.keys()].some(path => path.includes('.bonni-upload-')));
  assert.ok(f.events.filter(event => event.action === 'unlink').every(event => event.path?.includes('.bonni-upload-')));
  await assert.rejects(f.transport.remove(f.config, 'Folder', 'directory'), { code: 'TRANSFER_OPERATION_FAILED' });
  assert.equal(f.files.get('/data/Folder/concurrent.txt')?.bytes.toString(), 'concurrent'); assert.ok(f.files.has('/data/Folder'));
});

test('SFTP malformed returned names are rejected and a stalled request consumes only the configured bounded slot', async t => {
  const malformed = await fixture(t, { malformedName: '../escape' }); await assert.rejects(malformed.transport.list(malformed.config, ''), { code: 'TRANSFER_PATH_INVALID' });
  const stalled = await fixture(t, { hang: 'lstat', client: { timeoutMs: 300, maxConcurrent: 1 } });
  const first = stalled.transport.probe(stalled.config); const rejection = assert.rejects(first, { code: 'TRANSFER_TIMEOUT' });
  await assert.rejects(stalled.transport.probe(stalled.config), { code: 'TRANSFER_BUSY' }); await rejection;
});

test('SFTP production host policy denies loopback and mixed metadata DNS before any SSH connection', async t => {
  const f = await fixture(t), factory = (addresses: Array<{ address: string; family: number }>) => createSftpClientTransport({ lookup: async () => addresses, timeoutMs: 300 });
  for (const addresses of [[{ address: '127.0.0.1', family: 4 }], [{ address: '169.254.169.254', family: 4 }],
    [{ address: '10.0.0.2', family: 4 }, { address: '::ffff:127.0.0.1', family: 6 }]]) await assert.rejects(factory(addresses).probe(f.config), { code: 'TRANSFER_HOST_FORBIDDEN' });
  assert.equal(f.counts().connectionCount, 0);
});

test('a late SFTP DNS result cannot start a connection after the operation has timed out', async t => {
  const f = await fixture(t);
  let release: ((addresses: Array<{ address: string; family: number }>) => void) | undefined;
  const late = createSftpClientTransport({ timeoutMs: 40, testOnly: { allowLoopback: true }, lookup: () => new Promise(resolve => { release = resolve; }) });
  await assert.rejects(late.probe(f.config), error => {
    assert.ok(error instanceof TransferClientError); assert.ok(['TRANSFER_TIMEOUT', 'TRANSFER_DNS_FAILED'].includes(error.code)); return true;
  });
  release?.([{ address: '127.0.0.1', family: 4 }]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(f.counts().connectionCount, 0);
});
