import assert from 'node:assert/strict';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { createCloudHttpClient, isCloudDownloadUrl, runCloudOperation, cloudJson } from '../apps/backend/src/system/routes/explorer/cloud/cloud-http.js';
import { cloudItemPath, cloudNamePath, cloudParentPath, decodeCloudPath, normalizeCloudPath } from '../apps/backend/src/system/routes/explorer/cloud/cloud-paths.js';
import { CloudClientError } from '../apps/backend/src/system/routes/explorer/cloud/cloud-contracts.js';
import { localCloudProviderFixture } from './fixtures/local-cloud-provider-fixture.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('real local HTTPS pins the configured host, validates TLS and transmits only explicit request data', async t => {
  const fixture = await localCloudProviderFixture(t, request => ({ json: { method: request.method, received: request.bytes.toString(), authorization: request.headers.authorization } }));
  const response = await fixture.request('https://graph.microsoft.com/v1.0/me/drive', { method: 'POST', headers: { Authorization: 'Bearer fixture-access-token', 'Content-Type': 'application/json' }, body: '{"fixture":true}' });
  assert.equal(response.status, 200); assert.deepEqual(cloudJson(response), { method: 'POST', received: '{"fixture":true}', authorization: 'Bearer fixture-access-token' });
  assert.equal(fixture.requests.length, 1); assert.equal(fixture.requests[0]?.headers['accept-encoding'], 'identity');
  const untrusted = createCloudHttpClient({ lookup: fixture.lookup, testOnly: { allowLoopback: true, hosts: fixture.hosts } });
  await assert.rejects(untrusted(`https://graph.microsoft.com:${fixture.port}/untrusted`), { code: 'CLOUD_TLS_FAILED' });
  const wrongHostname = createCloudHttpClient({ lookup: fixture.lookup, testOnly: { allowLoopback: true, hosts: ['api.box.com'], ca: fixture.ca } });
  await assert.rejects(wrongHostname(`https://api.box.com:${fixture.port}/mismatch`), { code: 'CLOUD_TLS_FAILED' });
  assert.equal(fixture.requests.length, 1, 'rejected TLS does not transmit an HTTP request');
});

test('redirect responses are returned without following their Location or forwarding Bearer credentials', async t => {
  const fixture = await localCloudProviderFixture(t, () => ({ status: 302, headers: { Location: 'https://unapproved.invalid/stolen' }, body: 'not downloaded' }));
  const response = await fixture.request('https://graph.microsoft.com/redirect', { headers: { Authorization: 'Bearer fixture-access-token' } });
  assert.equal(response.status, 302); assert.equal(response.headers.location, 'https://unapproved.invalid/stolen'); assert.equal(response.bytes.length, 0);
  await sleep(20); assert.equal(fixture.requests.length, 1); assert.equal(fixture.attempts.length, 1);
});

test('signed download requests reject OAuth/cookie headers and carry no credentials when explicitly requested', async t => {
  const fixture = await localCloudProviderFixture(t, request => ({ body: Buffer.from('file'), headers: { 'X-Fixture-Auth': request.headers.authorization || 'absent' } }));
  for (const key of ['Authorization', 'aUtHoRiZaTiOn', 'Cookie', 'Cookie2']) {
    await assert.rejects(fixture.request('https://dl.files.1drv.com/file', { policy: 'download', headers: { [key]: 'fixture-secret' } }), { code: 'CLOUD_HOST_FORBIDDEN' });
  }
  for (const key of ['Host', 'Proxy-Authorization', 'Connection']) await assert.rejects(fixture.request('https://graph.microsoft.com/file', { headers: { [key]: 'unapproved' } }), { code: 'CLOUD_HOST_FORBIDDEN' });
  assert.equal(fixture.requests.length, 0);
  const response = await fixture.request('https://dl.files.1drv.com/file', { policy: 'download' });
  assert.equal(response.bytes.toString(), 'file'); assert.equal(response.headers['x-fixture-auth'], 'absent');
  assert.equal(fixture.requests[0]?.headers.authorization, undefined); assert.equal(fixture.requests[0]?.headers.cookie, undefined);
});

test('fixed-host and public-DNS checks reject private, mapped and malformed destinations before any socket', async t => {
  let lookups = 0, sockets = 0;
  // Fail closed even if an address-policy regression reaches the socket layer.
  // No real public/private address may be contacted by this denial test.
  const blocked = t.mock.method(https, 'request', (..._args: unknown[]) => { sockets++; throw new Error('Unapproved outbound request from isolated test'); });
  syncBuiltinESMExports();
  try {
    const neverResolve = createCloudHttpClient({ lookup: async () => { lookups++; throw new Error('Unexpected DNS for forbidden hostname'); } });
    for (const url of ['http://graph.microsoft.com/', 'https://graph.microsoft.com.evil.invalid/', 'https://graph.microsoft.com:444/', 'https://user:pass@graph.microsoft.com/', 'https://graph.microsoft.com/#fragment', 'https://127.0.0.1/']) {
      await assert.rejects(neverResolve(url), { code: 'CLOUD_HOST_FORBIDDEN' });
    }
    for (const address of [{ address: '10.0.0.1', family: 4 }, { address: '172.16.0.1', family: 4 }, { address: '192.168.0.1', family: 4 },
      { address: '169.254.169.254', family: 4 }, { address: '::ffff:10.0.0.1', family: 6 }, { address: '::ffff:ac10:1', family: 6 },
      { address: 'fc00::1', family: 6 }, { address: '::1', family: 6 }]) {
      const request = createCloudHttpClient({ lookup: async () => { lookups++; return [address]; } });
      await assert.rejects(request('https://graph.microsoft.com/'), { code: 'CLOUD_HOST_FORBIDDEN' });
    }
    assert.equal(sockets, 0); assert.equal(lookups, 8);
    assert.equal(isCloudDownloadUrl('https://dl.boxcloud.com/d/1/file'), true);
    for (const url of ['https://dl.boxcloud.com.evil.invalid/file', 'https://boxcloud.com/file', 'http://dl.boxcloud.com/file', 'https://dl.boxcloud.com:444/file', 'https://u:p@dl.boxcloud.com/file']) assert.equal(isCloudDownloadUrl(url), false);
  } finally { blocked.mock.restore(); syncBuiltinESMExports(); }
});

test('HTTP response bounds reject announced/chunked overflow, compression and truncated content', async t => {
  const fixture = await localCloudProviderFixture(t, request => request.url === '/gzip' ? { headers: { 'Content-Encoding': 'gzip' }, body: 'fake compressed data' }
    : request.url === '/truncated' ? { headers: { 'Content-Length': '20' }, body: 'abc' }
      : request.url === '/chunked' ? { headers: { 'Transfer-Encoding': 'chunked' }, body: '123456789' }
        : { headers: { 'Content-Length': '9' }, body: '123456789' });
  await assert.rejects(fixture.request('https://graph.microsoft.com/announced', { responseLimit: 8 }), { code: 'CLOUD_OUTPUT_LIMIT' });
  await assert.rejects(fixture.request('https://graph.microsoft.com/chunked', { responseLimit: 8 }), { code: 'CLOUD_OUTPUT_LIMIT' });
  await assert.rejects(fixture.request('https://graph.microsoft.com/gzip'), { code: 'CLOUD_RESPONSE_INVALID' });
  await assert.rejects(fixture.request('https://graph.microsoft.com/truncated', { timeoutMs: 200 }), error => { assert.ok(error instanceof CloudClientError); assert.ok(['CLOUD_NETWORK_FAILED', 'CLOUD_TIMEOUT'].includes(error.code)); return true; });
  assert.throws(() => cloudJson({ status: 200, headers: {}, bytes: Buffer.from([0xff]) }), { code: 'CLOUD_RESPONSE_INVALID' });
  assert.throws(() => cloudJson({ status: 200, headers: {}, bytes: Buffer.from('null') }), { code: 'CLOUD_RESPONSE_INVALID' });
});

test('the shared operation deadline aborts a live TLS request and does not poison later independent calls', async t => {
  const fixture = await localCloudProviderFixture(t, request => request.url === '/hang' ? { hang: true } : { body: 'ok' });
  const started = Date.now();
  await assert.rejects(runCloudOperation(() => fixture.request('https://graph.microsoft.com/hang', { timeoutMs: 5000 }), 300), { code: 'CLOUD_TIMEOUT' });
  assert.ok(Date.now() - started < 2000); assert.equal(fixture.requests.length, 1);
  const response = await fixture.request('https://graph.microsoft.com/independent'); assert.equal(response.bytes.toString(), 'ok'); assert.equal(fixture.requests.length, 2);
});

test('late asynchronous work and late DNS cannot start an HTTP socket after an operation has ended', async t => {
  const fixture = await localCloudProviderFixture(t, () => ({ body: 'unexpected late request' }));
  let laterError: string | undefined;
  await runCloudOperation(async () => {
    setTimeout(() => { void fixture.request('https://graph.microsoft.com/late-success').catch(error => { laterError = error.code; }); }, 20);
    return 'done';
  });
  await sleep(40); assert.equal(laterError, 'CLOUD_TIMEOUT'); assert.equal(fixture.requests.length, 0);
  await assert.rejects(runCloudOperation(async () => { await sleep(60); return fixture.request('https://graph.microsoft.com/late-timeout'); }, 20), { code: 'CLOUD_TIMEOUT' });
  await sleep(70); assert.equal(fixture.requests.length, 0);
  let release: ((values: Array<{ address: string; family: number }>) => void) | undefined;
  const pending = createCloudHttpClient({ lookup: () => new Promise(resolve => { release = resolve; }), testOnly: { allowLoopback: true, ca: fixture.ca, hosts: fixture.hosts } });
  await assert.rejects(runCloudOperation(() => pending(`https://graph.microsoft.com:${fixture.port}/late-dns`), 30), error => {
    assert.ok(error instanceof CloudClientError); assert.ok(['CLOUD_TIMEOUT', 'CLOUD_DNS_FAILED'].includes(error.code)); return true;
  });
  release?.([{ address: '127.0.0.1', family: 4 }]); await sleep(30); assert.equal(fixture.requests.length, 0);
});

test('the shared operation budget enforces concurrency admission and releases completed slots', async () => {
  const releases: Array<() => void> = [], tasks = Array.from({ length: 4 }, () => runCloudOperation(() => new Promise<void>(resolve => releases.push(resolve)), 1000));
  try { await assert.rejects(runCloudOperation(async () => { throw new Error('Over-admitted operation'); }), { code: 'CLOUD_BUSY' }); }
  finally { for (const release of releases) release(); await Promise.all(tasks); }
  assert.equal(await runCloudOperation(async () => 'available'), 'available');
  for (const timeout of [0, 9, 120001, Number.NaN]) await assert.rejects(runCloudOperation(async () => 'invalid', timeout), { code: 'CLOUD_CONFIG_INVALID' });
});

test('opaque cloud paths distinguish IDs from duplicate display names and reject ambiguous encodings', () => {
  const first = cloudItemPath('', 'provider:id/one?query#fragment'), second = cloudItemPath('', 'provider:id/two');
  assert.notEqual(first, second); assert.deepEqual(decodeCloudPath(first), { ids: ['provider:id/one?query#fragment'] });
  const target = cloudNamePath(first, 'Übung 🐌.txt'); assert.deepEqual(decodeCloudPath(target, { target: true }), { ids: ['provider:id/one?query#fragment'], name: 'Übung 🐌.txt' });
  assert.equal(cloudParentPath(target, true), first); assert.throws(() => normalizeCloudPath(target), { code: 'CLOUD_PATH_INVALID' });
  for (const invalid of ['i~YQ=', 'i~YR', 'i~_w', 'i~Cg', '/i~YQ', 'i~YQ/', 'i~YQ//i~Yg', '../file', 'name.txt', `${cloudNamePath('', 'Name')}/${second}`]) assert.throws(() => decodeCloudPath(invalid, { target: true }), { code: 'CLOUD_PATH_INVALID' });
  assert.throws(() => decodeCloudPath(Array.from({ length: 65 }, () => first).join('/')), { code: 'CLOUD_PATH_INVALID' });
  assert.throws(() => cloudNamePath('', '../outside'), { code: 'CLOUD_PATH_INVALID' }); assert.throws(() => cloudNamePath('', 'bad\r\nname'), { code: 'CLOUD_PATH_INVALID' });
});
