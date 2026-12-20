import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDropboxClientTransport } from '../apps/backend/dist/system/routes/explorer/cloud/providers/dropbox-client.js';
import { createBoxClientTransport } from '../apps/backend/dist/system/routes/explorer/cloud/providers/box-client.js';
import { cloudItemPath, cloudNamePath } from '../apps/backend/dist/system/routes/explorer/cloud/cloud-paths.js';
import { CloudClientError, type CloudConfig, type CloudTokens } from '../apps/backend/dist/system/routes/explorer/cloud/cloud-contracts.js';
import { createCloudHttpClient, type CloudHttpClient, type CloudHttpOptions, type CloudHttpResponse } from '../apps/backend/dist/system/routes/explorer/cloud/cloud-http.js';

const TOKEN = 'fixture-cloud-token-only', tokens: CloudTokens = { accessToken: TOKEN, tokenType: 'Bearer' };
const date = '2026-12-19T10:00:00Z';
type Call = { url: URL; method: string; options: CloudHttpOptions };
const result = (status: number, value: unknown, headers: Record<string, string> = {}): CloudHttpResponse => ({ status, headers,
  bytes: Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)), });
const header = (options: CloudHttpOptions, name: string) => Object.entries(options.headers || {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
const body = (options: CloudHttpOptions): Record<string, unknown> => JSON.parse(Buffer.from(options.body || '').toString('utf8'));
const config = (provider: CloudConfig['provider']): CloudConfig => ({ name: `Fixture ${provider}`, provider, folder: provider === 'dropbox' ? 'id:root' : '1', readOnly: false });
type DMeta = { '.tag': 'file' | 'folder'; id: string; name: string; path_lower: string; path_display: string; rev?: string; size?: number; server_modified?: string; is_downloadable?: boolean };
const dFolder = (id: string, display: string): DMeta => ({ '.tag': 'folder', id, name: display.slice(display.lastIndexOf('/') + 1), path_lower: display.toLowerCase(), path_display: display });
const dFile = (id: string, display: string, size = 5): DMeta => ({ ...dFolder(id, display), '.tag': 'file', rev: '0123456789ab', size, server_modified: date, is_downloadable: true });

function dropboxFixture(options: { paginate?: boolean; repeatedCursor?: boolean; foreign?: boolean; badDownload?: boolean; failStatus?: number } = {}) {
  const items = new Map<string, DMeta>([['id:root', dFolder('id:root', '/DriveRoot')], ['id:folder', dFolder('id:folder', '/DriveRoot/Docs')],
    ['id:file', dFile('id:file', '/DriveRoot/Docs/Report.txt')], ['id:other', dFile('id:other', '/Elsewhere/Secret.txt')]]);
  const files = new Map<string, Buffer>([['id:file', Buffer.from('hello')]]), calls: Call[] = []; let next = 0;
  const request: CloudHttpClient = async (input, init = {}) => {
    const url = new URL(input), method = init.method || 'GET'; calls.push({ url, method, options: init });
    assert.ok(['api.dropboxapi.com', 'content.dropboxapi.com'].includes(url.hostname)); assert.equal(method, 'POST'); assert.equal(header(init, 'authorization'), `Bearer ${TOKEN}`);
    if (options.failStatus) return result(options.failStatus, { error_summary: 'raw secret fixture-token-should-never-be-shown' });
    const endpoint = url.pathname.slice('/2/files/'.length);
    if (endpoint === 'get_metadata') { const value = items.get(String(body(init).path)); return value ? result(200, value) : result(409, { error_summary: 'path/not_found/fixture' }); }
    if (endpoint === 'list_folder' || endpoint === 'list_folder/continue') {
      const data = body(init), parent = endpoint === 'list_folder/continue' ? items.get('id:root')! : items.get(String(data.path));
      assert.equal(data.recursive ?? false, false); const display = parent?.path_display || '';
      const values = [...items.values()].filter(item => item.path_display.slice(0, item.path_display.lastIndexOf('/')) === display);
      if (options.foreign) values.push(items.get('id:other')!);
      if (options.paginate && endpoint === 'list_folder') return result(200, { entries: values.slice(0, 1), has_more: true, cursor: 'next-page' });
      if (options.repeatedCursor) return result(200, { entries: [], has_more: true, cursor: 'same-page' });
      return result(200, { entries: endpoint === 'list_folder/continue' ? values.slice(1) : values, has_more: false, cursor: 'finished' });
    }
    if (endpoint === 'download') {
      const arg = JSON.parse(header(init, 'dropbox-api-arg') || '{}'); assert.equal(arg.path, 'rev:0123456789ab');
      const meta = items.get('id:file')!, { '.tag': _tag, ...metadata } = meta;
      return result(200, options.badDownload ? Buffer.from('bad') : files.get(meta.id)!, { 'dropbox-api-result': JSON.stringify(metadata) });
    }
    if (endpoint === 'upload') {
      const text = header(init, 'dropbox-api-arg') || ''; assert.ok(/^[\x20-\x7e]*$/u.test(text), 'header is ASCII, including non-BMP names'); const arg = JSON.parse(text);
      assert.equal(arg.mode, 'add'); assert.equal(arg.autorename, false); assert.equal(arg.strict_conflict, true);
      if ([...items.values()].some(item => item.path_lower === arg.path.toLowerCase())) return result(409, { error_summary: 'path/conflict/file/fixture' });
      const bytes = Buffer.from(init.body || ''), value = dFile(`id:new${++next}`, arg.path, bytes.length); items.set(value.id, value); files.set(value.id, bytes);
      const { '.tag': _tag, ...metadata } = value; return result(200, metadata);
    }
    if (endpoint === 'create_folder_v2') {
      const arg = body(init); assert.equal(arg.autorename, false); const value = dFolder(`id:new${++next}`, String(arg.path)); items.set(value.id, value); return result(200, { metadata: value });
    }
    if (endpoint === 'move_v2') {
      const arg = body(init), value = items.get(String(arg.from_path)); assert.ok(value); assert.equal(arg.autorename, false); assert.equal(arg.allow_ownership_transfer, false);
      const display = String(arg.to_path), renamed = { ...value, name: display.slice(display.lastIndexOf('/') + 1), path_display: display, path_lower: display.toLowerCase() }; items.set(value.id, renamed); return result(200, { metadata: renamed });
    }
    if (endpoint === 'delete_v2') {
      const arg = body(init), value = items.get(String(arg.path)); assert.ok(value); assert.equal(arg.parent_rev, value.rev); items.delete(value.id); files.delete(value.id); return result(200, { metadata: value });
    }
    throw new Error(`Unexpected isolated Dropbox endpoint ${endpoint}`);
  };
  return { request, calls, items, files };
}
type BMeta = { type: 'folder' | 'file' | 'web_link'; id: string; name: string; parent: { id: string } | null; size?: number; modified_at?: string; etag?: string; file_version?: { id: string } };
const bFolder = (id: string, parent: string | null, name: string): BMeta => ({ type: 'folder', id, name, parent: parent === null ? null : { id: parent }, etag: '1' });
const bFile = (id: string, parent: string, name: string, size = 5): BMeta => ({ type: 'file', id, name, parent: { id: parent }, size, modified_at: date, etag: '7', file_version: { id: '23' } });
function boxFixture(options: { redirect?: string; foreign?: boolean; repeatedMarker?: boolean; failMatch?: boolean; shortDownload?: boolean } = {}) {
  const items = new Map<string, BMeta>([['0', bFolder('0', null, 'All Files')], ['1', bFolder('1', '0', 'DriveRoot')], ['2', bFolder('2', '1', 'Docs')],
    ['3', bFile('3', '2', 'Report.txt')], ['4', { type: 'web_link', id: '4', name: 'Link', parent: { id: '2' } }], ['9', bFile('9', '0', 'Outside.txt')]]);
  const files = new Map<string, Buffer>([['3', Buffer.from('hello')]]), calls: Call[] = []; let next = 100;
  const request: CloudHttpClient = async (input, init = {}) => {
    const url = new URL(input), method = init.method || 'GET'; calls.push({ url, method, options: init });
    if (url.hostname.endsWith('.boxcloud.com')) { assert.equal(init.policy, 'download'); assert.equal(header(init, 'authorization'), undefined); assert.equal(header(init, 'cookie'), undefined); return result(200, options.shortDownload ? Buffer.from('bad') : Buffer.from('hello')); }
    assert.ok(['api.box.com', 'upload.box.com'].includes(url.hostname)); assert.equal(header(init, 'authorization'), `Bearer ${TOKEN}`);
    const location = /^\/2\.0\/(folders|files)\/(\d+)(?:\/(items|content))?$/u.exec(url.pathname);
    if (method === 'GET' && location) {
      const [, resource, identifier, action] = location, value = items.get(identifier!);
      if (!value || resource === 'folders' && value.type !== 'folder' || resource === 'files' && value.type !== 'file') return result(404, { code: 'not_found' });
      if (action === 'items') {
        const values = [...items.values()].filter(item => item.parent?.id === identifier); if (options.foreign) values.push(items.get('9')!);
        return result(200, { entries: options.repeatedMarker ? [] : values, next_marker: options.repeatedMarker ? 'same' : null });
      }
      if (action === 'content') { assert.equal(url.searchParams.get('version'), value.file_version?.id); return result(302, Buffer.alloc(0), { location: options.redirect || 'https://dl.boxcloud.com/d/1/fixture/download' }); }
      return result(200, value);
    }
    if (method === 'POST' && url.hostname === 'upload.box.com') {
      assert.equal(url.pathname, '/api/2.0/files/content'); const type = header(init, 'content-type')!; assert.match(type, /^multipart\/form-data; boundary=bonni-/u);
      const boundary = type.split('boundary=')[1]!, raw = Buffer.from(init.body || ''), text = raw.toString('utf8');
      const captured = /name="attributes"\r\nContent-Type: application\/json\r\n\r\n([^\r]*)\r\n/u.exec(text); assert.ok(captured); const attributes = JSON.parse(captured[1]!);
      const fileStart = raw.indexOf(Buffer.from('Content-Type: application/octet-stream\r\n\r\n')) + Buffer.byteLength('Content-Type: application/octet-stream\r\n\r\n');
      const bytes = raw.subarray(fileStart, raw.lastIndexOf(Buffer.from(`\r\n--${boundary}--`)));
      if ([...items.values()].some(item => item.parent?.id === attributes.parent.id && item.name === attributes.name)) return result(409, { code: 'item_name_in_use' });
      const value = bFile(String(++next), attributes.parent.id, attributes.name, bytes.length); items.set(value.id, value); files.set(value.id, Buffer.from(bytes)); return result(201, { entries: [value], total_count: 1 });
    }
    if (method === 'POST' && url.pathname === '/2.0/folders') { const data = body(init), parent = data.parent as { id: string }; const value = bFolder(String(++next), parent.id, String(data.name)); items.set(value.id, value); return result(201, value); }
    if ((method === 'PUT' || method === 'DELETE') && location) {
      const value = items.get(location[2]!); assert.ok(value); assert.equal(header(init, 'if-match'), value.etag);
      if (options.failMatch) return result(412, { message: 'raw secret fixture-token' });
      if (method === 'DELETE') { items.delete(value.id); return result(204, Buffer.alloc(0)); }
      const renamed = { ...value, name: String(body(init).name), etag: String(Number(value.etag) + 1) }; items.set(value.id, renamed); return result(200, renamed);
    }
    throw new Error(`Unexpected isolated Box route ${method} ${url.href}`);
  };
  return { request, calls, items, files };
}

async function localTls(t: TestContext, handler: CloudHttpClient): Promise<CloudHttpClient> {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-cloud-provider-https-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = path.join(directory, 'key.pem'), certFile = path.join(directory, 'cert.pem');
  await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=cloud.fixture.test', '-addext', 'subjectAltName=DNS:cloud.fixture.test', '-keyout', keyFile, '-out', certFile], { timeout: 15_000 });
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]), failures: unknown[] = [];
  const server = createServer({ key, cert }, async (request, response) => {
    try { const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const headers = Object.fromEntries(Object.entries(request.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      const original = headers['x-fixture-url']!; delete headers['x-fixture-url']; const policy = headers['x-fixture-policy'] as CloudHttpOptions['policy']; delete headers['x-fixture-policy'];
      const value = await handler(original, { method: request.method || 'GET', headers, body: Buffer.concat(chunks), policy: policy || 'api' }); response.writeHead(value.status, value.headers); response.end(value.bytes);
    } catch (error) { failures.push(error); response.writeHead(500); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); assert.ok(address && typeof address === 'object');
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); key.fill(0); assert.deepEqual(failures, []); });
  const client = createCloudHttpClient({ lookup: async host => { assert.equal(host, 'cloud.fixture.test'); return [{ address: '127.0.0.1', family: 4 }]; }, testOnly: { allowLoopback: true, ca: cert, hosts: ['cloud.fixture.test'] } });
  return (input, init = {}) => {
    const original = new URL(input); assert.ok(['api.dropboxapi.com', 'content.dropboxapi.com', 'api.box.com', 'upload.box.com', 'dl.boxcloud.com'].includes(original.hostname));
    return client(`https://cloud.fixture.test:${address.port}/wire`, { ...init, headers: { ...init.headers, 'X-Fixture-URL': original.href, 'X-Fixture-Policy': init.policy || 'api' } });
  };
}

test('Dropbox stable IDs and cursor pagination retain parent association and readable trail names', async () => {
  const f = dropboxFixture({ paginate: true }), transport = createDropboxClientTransport({ request: f.request });
  const listed = await transport.list(config('dropbox'), tokens, ''); assert.equal(listed.entries[0]?.path, cloudItemPath('', 'id:folder')); assert.deepEqual(listed.trail, [{ name: 'Fixture dropbox', path: '' }]);
  const nested = await createDropboxClientTransport({ request: dropboxFixture().request }).list(config('dropbox'), tokens, cloudItemPath('', 'id:folder'));
  assert.equal(nested.entries[0]?.name, 'Report.txt'); assert.deepEqual(nested.trail.map(item => item.name), ['Fixture dropbox', 'Docs']);
  assert.ok(f.calls.some(call => call.url.pathname.endsWith('/list_folder/continue')));
});

test('Dropbox uses immutable download revisions, strict new-file conflicts and revision-guarded delete', async () => {
  const f = dropboxFixture(), transport = createDropboxClientTransport({ request: f.request }), parent = cloudItemPath('', 'id:folder'), file = cloudItemPath(parent, 'id:file');
  assert.deepEqual(await transport.download(config('dropbox'), tokens, file), Buffer.from('hello'));
  await transport.upload(config('dropbox'), tokens, cloudNamePath(parent, 'Übung 🐌.txt'), Buffer.from('data'));
  assert.ok([...f.items.values()].some(item => item.name === 'Übung 🐌.txt')); await assert.rejects(transport.upload(config('dropbox'), tokens, cloudNamePath(parent, 'Report.txt'), Buffer.from('replace')), { code: 'CLOUD_TARGET_EXISTS' });
  await transport.mkdir(config('dropbox'), tokens, cloudNamePath(parent, 'New'));
  await transport.rename(config('dropbox'), tokens, file, cloudNamePath(parent, 'Renamed.txt')); await transport.remove(config('dropbox'), tokens, file, 'file');
  assert.equal(f.items.has('id:file'), false);
});

test('Dropbox rejects IDs outside the selected root, bad pagination and invalid partial downloads', async () => {
  const f = dropboxFixture(), transport = createDropboxClientTransport({ request: f.request });
  await assert.rejects(transport.download(config('dropbox'), tokens, cloudItemPath('', 'id:other')), { code: 'CLOUD_PATH_INVALID' }); assert.ok(!f.calls.some(call => call.url.hostname === 'content.dropboxapi.com'));
  await assert.rejects(createDropboxClientTransport({ request: dropboxFixture({ foreign: true }).request }).list(config('dropbox'), tokens, ''), { code: 'CLOUD_PATH_INVALID' });
  await assert.rejects(createDropboxClientTransport({ request: dropboxFixture({ repeatedCursor: true }).request }).list(config('dropbox'), tokens, ''), { code: 'CLOUD_RESPONSE_INVALID' });
  const parent = cloudItemPath('', 'id:folder'); await assert.rejects(createDropboxClientTransport({ request: dropboxFixture({ badDownload: true }).request }).download(config('dropbox'), tokens, cloudItemPath(parent, 'id:file')), { code: 'CLOUD_PRECONDITION_FAILED' });
});

test('Box stable IDs, parent checks and unsupported web links survive the listing without following links', async () => {
  const f = boxFixture(), transport = createBoxClientTransport({ request: f.request }), parent = cloudItemPath('', '2');
  const listed = await transport.list(config('box'), tokens, parent); assert.equal(listed.entries.find(item => item.name === 'Link')?.unsupported, true);
  assert.deepEqual(listed.trail.map(item => item.name), ['Fixture box', 'Docs']); assert.equal(listed.entries.find(item => item.name === 'Report.txt')?.path, cloudItemPath(parent, '3'));
  await assert.rejects(transport.download(config('box'), tokens, cloudItemPath('', '9')), { code: 'CLOUD_PATH_INVALID' }); assert.ok(!f.calls.some(call => call.url.pathname.endsWith('/content')));
  await assert.rejects(createBoxClientTransport({ request: boxFixture({ foreign: true }).request }).list(config('box'), tokens, parent), { code: 'CLOUD_PATH_INVALID' });
});

test('Box download redirects only to official signed content hosts and strips all OAuth credentials', async () => {
  const parent = cloudItemPath('', '2'), file = cloudItemPath(parent, '3'), f = boxFixture(), transport = createBoxClientTransport({ request: f.request });
  assert.deepEqual(await transport.download(config('box'), tokens, file), Buffer.from('hello')); assert.equal(f.calls.at(-1)?.url.hostname, 'dl.boxcloud.com'); assert.equal(header(f.calls.at(-1)!.options, 'authorization'), undefined);
  for (const redirect of ['https://dl.boxcloud.com.evil.invalid/download', 'http://dl.boxcloud.com/download', 'https://dl.boxcloud.com:444/download', 'https://user:password@dl.boxcloud.com/download']) {
    const poisoned = boxFixture({ redirect }); await assert.rejects(createBoxClientTransport({ request: poisoned.request }).download(config('box'), tokens, file), { code: 'CLOUD_REDIRECT_REJECTED' }); assert.ok(!poisoned.calls.some(call => call.url.hostname.endsWith('.boxcloud.com')));
  }
  await assert.rejects(createBoxClientTransport({ request: boxFixture({ shortDownload: true }).request }).download(config('box'), tokens, file), { code: 'CLOUD_PRECONDITION_FAILED' });
});

test('Box creates new files and folders, and guards rename/delete with the fetched ETag', async () => {
  const f = boxFixture(), transport = createBoxClientTransport({ request: f.request }), parent = cloudItemPath('', '2'), file = cloudItemPath(parent, '3');
  await transport.upload(config('box'), tokens, cloudNamePath(parent, 'Übung 🐌.txt'), Buffer.from('data')); assert.ok([...f.items.values()].some(item => item.name === 'Übung 🐌.txt'));
  await assert.rejects(transport.upload(config('box'), tokens, cloudNamePath(parent, 'Report.txt'), Buffer.from('replace')), { code: 'CLOUD_TARGET_EXISTS' });
  await transport.mkdir(config('box'), tokens, cloudNamePath(parent, 'New')); await transport.rename(config('box'), tokens, file, cloudNamePath(parent, 'Renamed.txt')); await transport.remove(config('box'), tokens, file, 'file'); assert.equal(f.items.has('3'), false);
  const stale = boxFixture({ failMatch: true }); await assert.rejects(createBoxClientTransport({ request: stale.request }).remove(config('box'), tokens, file, 'file'), { code: 'CLOUD_PRECONDITION_FAILED' }); assert.ok(stale.items.has('3'));
});

test('both adapters block read-only writes, recursive folder removal and path moves before any request', async () => {
  for (const provider of ['dropbox', 'box'] as const) {
    const f = provider === 'dropbox' ? dropboxFixture() : boxFixture(), transport = provider === 'dropbox' ? createDropboxClientTransport({ request: f.request }) : createBoxClientTransport({ request: f.request });
    const parent = cloudItemPath('', provider === 'dropbox' ? 'id:folder' : '2'), file = cloudItemPath(parent, provider === 'dropbox' ? 'id:file' : '3'), readOnly = { ...config(provider), readOnly: true };
    for (const operation of [() => transport.upload(readOnly, tokens, cloudNamePath(parent, 'New'), Buffer.from('x')), () => transport.mkdir(readOnly, tokens, cloudNamePath(parent, 'New')), () => transport.rename(readOnly, tokens, file, cloudNamePath(parent, 'New')), () => transport.remove(readOnly, tokens, file, 'file')]) await assert.rejects(operation(), { code: 'CLOUD_READ_ONLY' });
    await assert.rejects(transport.remove(config(provider), tokens, parent, 'directory'), { code: 'CLOUD_DIRECTORY_DELETE_UNSUPPORTED' });
    await assert.rejects(transport.rename(config(provider), tokens, file, cloudNamePath('', 'Moved')), { code: 'CLOUD_PATH_INVALID' });
    assert.equal(f.calls.length, 0);
  }
});

test('both adapters enforce byte/list bounds and never reveal provider error bodies', async () => {
  const d = dropboxFixture(), b = boxFixture();
  const dp = cloudItemPath('', 'id:folder'), bp = cloudItemPath('', '2');
  await assert.rejects(createDropboxClientTransport({ request: d.request, maxFileBytes: 4 }).download(config('dropbox'), tokens, cloudItemPath(dp, 'id:file')), { code: 'CLOUD_FILE_TOO_LARGE' });
  await assert.rejects(createBoxClientTransport({ request: b.request, maxFileBytes: 4 }).download(config('box'), tokens, cloudItemPath(bp, '3')), { code: 'CLOUD_FILE_TOO_LARGE' });
  await assert.rejects(createBoxClientTransport({ request: b.request, maxListEntries: 1 }).list(config('box'), tokens, bp), { code: 'CLOUD_OUTPUT_LIMIT' });
  await assert.rejects(createBoxClientTransport({ request: boxFixture({ repeatedMarker: true }).request }).list(config('box'), tokens, ''), { code: 'CLOUD_RESPONSE_INVALID' });
  await assert.rejects(createDropboxClientTransport({ request: dropboxFixture({ failStatus: 401 }).request }).probe(config('dropbox'), tokens), error => { assert.ok(error instanceof CloudClientError); assert.equal(error.code, 'CLOUD_AUTH_FAILED'); assert.ok(!error.message.includes('fixture-token')); return true; });
});

test('an adapter timeout rejects late replies without starting pagination or a write afterward', async () => {
  for (const provider of ['dropbox', 'box'] as const) {
    let release: ((response: CloudHttpResponse) => void) | undefined, calls = 0;
    const request: CloudHttpClient = async () => { calls++; return new Promise(resolve => { release = resolve; }); };
    const transport = provider === 'dropbox' ? createDropboxClientTransport({ request, timeoutMs: 20 }) : createBoxClientTransport({ request, timeoutMs: 20 });
    await assert.rejects(transport.probe(config(provider), tokens), { code: 'CLOUD_TIMEOUT' });
    release?.(result(200, provider === 'dropbox' ? dFolder('id:root', '/DriveRoot') : bFolder('1', '0', 'DriveRoot'))); await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(calls, 1);
  }
});

test('actual local HTTPS carries Dropbox content and Box multipart/signed downloads without contacting real providers', async t => {
  const d = dropboxFixture(), b = boxFixture(), request = await localTls(t, (input, options) => new URL(input).hostname.includes('dropbox') ? d.request(input, options) : b.request(input, options));
  const dropbox = createDropboxClientTransport({ request }), box = createBoxClientTransport({ request });
  const dp = cloudItemPath('', 'id:folder'), bp = cloudItemPath('', '2');
  assert.equal((await dropbox.list(config('dropbox'), tokens, dp)).entries[0]?.name, 'Report.txt');
  assert.deepEqual(await dropbox.download(config('dropbox'), tokens, cloudItemPath(dp, 'id:file')), Buffer.from('hello'));
  await dropbox.upload(config('dropbox'), tokens, cloudNamePath(dp, 'Änderung 🐌.txt'), Buffer.from('wire data'));
  assert.equal((await box.list(config('box'), tokens, bp)).entries[0]?.name, 'Report.txt');
  assert.deepEqual(await box.download(config('box'), tokens, cloudItemPath(bp, '3')), Buffer.from('hello'));
  await box.upload(config('box'), tokens, cloudNamePath(bp, 'Änderung 🐌.txt'), Buffer.from('wire data'));
  assert.ok(d.calls.every(call => call.url.hostname.endsWith('.dropboxapi.com'))); assert.ok(b.calls.filter(call => call.url.hostname.endsWith('.boxcloud.com')).every(call => header(call.options, 'authorization') === undefined));
});
