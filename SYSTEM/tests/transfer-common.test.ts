import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeTransferConfig, normalizeTransferPath, normalizeTransferServer, getTransferPath, resolveTransferAddress } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-common.js';
import { TransferClientError, type TransferConfig, type TransferTransport } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-contracts.js';
import { createTransferClientTransport } from '../apps/backend/dist/system/routes/explorer/transfer/transfer-client.js';

const config = (extra: Record<string, unknown> = {}) => normalizeTransferConfig({ name: 'Testverbindung', server: 'files.example.test', credentials: { username: 'test-user', password: 'only-a-test-password' }, ...extra });
test('explicit protocol selection never downgrades FTPS and preserves supplied endpoint constraints', () => {
  assert.equal(config().protocol, 'ftps'); assert.equal(config().port, 21);
  assert.equal(config({ protocol: 'sftp' }).port, 22); assert.equal(config({ ftpsMode: 'implicit' }).port, 990);
  assert.equal(config({ mode: 'auto', port: 2121, ftpsMode: 'implicit', folder: '/Daten/Belege' }).port, 2121);
  assert.equal(config({ readOnly: undefined }).readOnly, true);
  for (const allowInsecure of [undefined, false]) assert.throws(() => config({ protocol: 'ftp', allowInsecure }), { code: 'TRANSFER_INSECURE_NOT_CONFIRMED' });
  assert.equal(config({ protocol: 'ftp', allowInsecure: true }).protocol, 'ftp');
  for (const field of ['protocol', 'mode', 'ftpsMode']) assert.throws(() => config({ [field]: ['ftps'] }), { code: 'TRANSFER_CONFIG_INVALID' });
});

test('provider roots and command paths reject traversal, wildcard masks, backslashes and control injection before requests', () => {
  for (const path of ['../secret', 'a/../secret', '/absolute', 'a//b', 'a/', 'a\\b', 'file\r\nDELE other', '*', 'f?', '[ab]', 'a/./b']) {
    assert.throws(() => normalizeTransferPath(path), { code: 'TRANSFER_PATH_INVALID' });
  }
  for (const folder of ['relative', '//server', '/a/../b', '/a/*', '/a\nUSER other']) assert.throws(() => config({ folder }), { code: 'TRANSFER_PATH_INVALID' });
  const value = config({ folder: '/Daten/Belege/' });
  assert.equal(value.folder, '/Daten/Belege'); assert.equal(getTransferPath(value, '2026/Bon 1.pdf'), '/Daten/Belege/2026/Bon 1.pdf');
  assert.equal(getTransferPath(config(), ''), '/');
});

test('credentials cannot inject commands and host input cannot smuggle a scheme, userinfo, path or port', () => {
  for (const password of ['', 'secret\r\nUSER other', 'a\u0000b']) assert.throws(() => config({ credentials: { username: 'u', password } }), { code: 'TRANSFER_CREDENTIAL_INVALID' });
  for (const server of ['ftp://files.test', 'user@files.test', 'files.test:22', 'files.test/path', 'files.test?x', 'files.test\\share', 'a b']) {
    assert.throws(() => normalizeTransferServer(server), { code: 'TRANSFER_CONFIG_INVALID' });
  }
  assert.equal(normalizeTransferServer('FILES.Example.Test.'), 'files.example.test');
  assert.equal(normalizeTransferServer('127.1'), '127.0.0.1');
});

test('all DNS answers are validated and only one permitted resolved address is selected', async () => {
  const answer = await resolveTransferAddress('files.example.test', Date.now() + 1000, { lookup: async host => {
    assert.equal(host, 'files.example.test'); return [{ address: '10.10.10.10', family: 4 }, { address: '2001:4860:4860::8888', family: 6 }];
  } });
  assert.deepEqual(answer, { address: '10.10.10.10', family: 4 });
  for (const addresses of [[{ address: '10.10.10.10', family: 4 }, { address: '169.254.169.254', family: 4 }], [{ address: '10.0.0.1', family: 6 }], []]) {
    await assert.rejects(resolveTransferAddress('files.example.test', Date.now() + 1000, { lookup: async () => addresses }), { code: 'TRANSFER_HOST_FORBIDDEN' });
  }
});

test('loopback and metadata representations are denied without DNS or constructor fixture permission', async () => {
  let lookups = 0;
  for (const host of ['127.1', '0x7f000001', '[::1]', '[::ffff:127.0.0.1]', '169.254.169.254', '100.100.100.100', '0.0.0.0', '224.0.0.1', '[fe80::1]', '[::]']) {
    await assert.rejects(resolveTransferAddress(host, Date.now() + 1000, { lookup: async () => { lookups++; return []; } }), { code: 'TRANSFER_HOST_FORBIDDEN' });
  }
  assert.equal(lookups, 0);
  assert.deepEqual(await resolveTransferAddress('127.0.0.1', Date.now() + 1000, { testOnly: { allowLoopback: true } }), { address: '127.0.0.1', family: 4 });
});

test('DNS rejection and deadline errors are bounded and contain no raw resolver details', async () => {
  await assert.rejects(resolveTransferAddress('files.example.test', Date.now() + 20, { lookup: async () => new Promise(() => {}) }), { code: 'TRANSFER_DNS_FAILED' });
  await assert.rejects(resolveTransferAddress('files.example.test', Date.now() + 1000, { lookup: async () => { throw new Error('test-password/internal-resolver'); } }), error => {
    assert.ok(error instanceof TransferClientError); assert.equal(error.code, 'TRANSFER_DNS_FAILED'); assert.equal(error.message.includes('test-password'), false); return true;
  });
});

test('host challenges expose only typed public fingerprints and never carry replacement trust on mismatch', () => {
  const fingerprint = `SHA256:${Buffer.alloc(32, 7).toString('base64').replace(/=+$/, '')}`;
  assert.equal(new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', true, fingerprint).observedFingerprint, fingerprint);
  assert.equal(new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', true, 'raw-key-or-secret').observedFingerprint, undefined);
  assert.equal(new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', true, `SHA256:${'A'.repeat(42)}B`).observedFingerprint, undefined);
  assert.throws(() => config({ hostFingerprint: `SHA256:${'A'.repeat(42)}B` }), { code: 'TRANSFER_CONFIG_INVALID' });
  assert.equal(new TransferClientError('TRANSFER_HOST_KEY_MISMATCH', false, fingerprint).observedFingerprint, undefined);
});

test('dispatcher selects only the configured protocol adapter and never retries a failed FTPS connection as FTP', async () => {
  const events: string[] = [];
  const adapter = (id: string): TransferTransport => ({
    async health() { return { available: true, client: 'ftp-ftps-sftp', version: null }; },
    async probe(value) { events.push(`${id}:${value.protocol}`); if (value.protocol === 'ftps') throw new TransferClientError('TRANSFER_TLS_FAILED'); return { ok: true, checkedAt: new Date().toISOString() }; },
    async list() { return []; }, async download() { return Buffer.alloc(0); }, async upload() {}, async mkdir() {}, async rename() {}, async remove() {},
  });
  const transport = createTransferClientTransport({ ftp: adapter('ftp'), sftp: adapter('sftp') });
  await assert.rejects(transport.probe(config()), { code: 'TRANSFER_TLS_FAILED' });
  await transport.probe(config({ protocol: 'sftp' }));
  assert.deepEqual(events, ['ftp:ftps', 'sftp:sftp']);
});
