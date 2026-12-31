import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { access, chmod, link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCoreIntegrityCli, type CoreIntegrityCliOptions } from '../tools/core-integrity.ts';
import {
  CORE_INTEGRITY_FILE, CORE_INTEGRITY_PENDING_FILE, coreIntegritySignatureBytes,
  verifyCoreIntegritySync,
} from '../apps/backend/src/system/integrity/core-integrity.ts';
import { createIntegrityFixture, FIXTURE_CORE_FILE } from './fixtures/core-integrity-fixture.ts';

async function externalFile(t: TestContext, content: string, name = 'release.pem') {
  const directory = await mkdtemp(join(tmpdir(), 'bonni-core-signing-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, name);
  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600);
  return { file, directory };
}

function privatePem(privateKey: KeyObject) { return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(); }

async function run(args: string[], options: CoreIntegrityCliOptions) {
  let stdout = '';
  let stderr = '';
  const code = await runCoreIntegrityCli(args, {
    ...options, stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}

test('integrity CLI runs directly with native Node TypeScript stripping', () => {
  const tool = fileURLToPath(new URL('../tools/core-integrity.ts', import.meta.url));
  const help = spawnSync(process.execPath, [tool, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /prepare\|verify\|sign/u);
  assert.equal(help.stderr, '');
  const invalid = spawnSync(process.execPath, [tool, '--unsigned'], { encoding: 'utf8' });
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr, 'CORE_INTEGRITY_ARGUMENTS_INVALID\n');
});

test('integrity CLI rejects bypass, enrollment, password argument, and ambiguous options', async (t) => {
  const fixture = await createIntegrityFixture(t);
  const invalid = [
    [], ['keygen'], ['enroll'], ['prepare', '--force'], ['verify', '--skip'],
    ['verify', '--trust', 'attacker.json'], ['verify', '--root', fixture.root],
    ['sign'], ['sign', '--private-key', 'secret.pem'],
    ['sign', '--private-key', 'secret.pem', '--key-id', fixture.keyId, '--password-stdin'],
    ['sign', '--keystore', 'store.json'],
    ['sign', '--keystore', 'store.json', '--password-stdin', '--password', 'must-never-print'],
    ['sign', '--keystore', 'store.json', '--password-stdin', '--password-stdin'],
    ['sign', '--private-key', 'one.pem', '--private-key', 'two.pem', '--key-id', fixture.keyId],
    ['sign', '--private-key', 'one.pem', '--keystore', 'store.json', '--key-id', fixture.keyId, '--password-stdin'],
  ];
  for (const args of invalid) {
    const result = await run(args, { root: fixture.root, trustedKeys: fixture.trustedKeys });
    assert.equal(result.code, 1, JSON.stringify(args));
    assert.equal(result.stderr, 'CORE_INTEGRITY_ARGUMENTS_INVALID\n');
    assert.equal(result.stdout, '');
    assert.ok(!result.stderr.includes('must-never-print'));
  }
  await assert.rejects(access(join(fixture.root, CORE_INTEGRITY_PENDING_FILE)), { code: 'ENOENT' });
  const help = await run(['--help'], { root: fixture.root });
  assert.equal(help.code, 0);
  assert.match(help.stdout, /prepare\|verify\|sign/u);
});

test('prepare changes only the pending artifact and preserves an existing signed manifest', async (t) => {
  const fixture = await createIntegrityFixture(t);
  const trustedBefore = await readFile(join(fixture.root, CORE_INTEGRITY_FILE));
  const runtimeBefore = await readFile(join(fixture.root, FIXTURE_CORE_FILE));
  const result = await run(['prepare'], { root: fixture.root });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(JSON.parse(result.stdout).status, 'prepared');
  const pending = JSON.parse(await readFile(join(fixture.root, CORE_INTEGRITY_PENDING_FILE), 'utf8'));
  assert.deepEqual(coreIntegritySignatureBytes(pending), coreIntegritySignatureBytes(fixture.payload));
  assert.deepEqual(await readFile(join(fixture.root, CORE_INTEGRITY_FILE)), trustedBefore);
  assert.deepEqual(await readFile(join(fixture.root, FIXTURE_CORE_FILE)), runtimeBefore);
  await fixture.write(FIXTURE_CORE_FILE, 'export const original = "BBBB";\n');
  const changedPrepare = await run(['prepare'], { root: fixture.root });
  assert.equal(changedPrepare.code, 0, changedPrepare.stderr);
  assert.deepEqual(await readFile(join(fixture.root, CORE_INTEGRITY_FILE)), trustedBefore);
  assert.throws(() => verifyCoreIntegritySync(fixture.root, { trustedKeys: fixture.trustedKeys }));
});

test('verify uses pinned production trust unless the in-process test seam is explicit', async (t) => {
  const fixture = await createIntegrityFixture(t);
  const rejected = await run(['verify'], { root: fixture.root });
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /INTEGRITY_KEY/u);
  const accepted = await run(['verify'], { root: fixture.root, trustedKeys: fixture.trustedKeys });
  assert.equal(accepted.code, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).status, 'verified');
  await fixture.write(FIXTURE_CORE_FILE, 'export const original = "BBBB";\n');
  const tampered = await run(['verify'], { root: fixture.root, trustedKeys: fixture.trustedKeys });
  assert.equal(tampered.code, 1);
  assert.equal(tampered.stdout, '');
});

test('sign accepts only the prepared unchanged runtime and a pinned existing Ed25519 key', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createIntegrityFixture(t);
  const secret = await externalFile(t, privatePem(fixture.privateKey));
  assert.equal((await run(['prepare'], { root: fixture.root })).code, 0);
  const pendingBefore = await readFile(join(fixture.root, CORE_INTEGRITY_PENDING_FILE));
  const result = await run(['sign', '--private-key', secret.file, '--key-id', fixture.keyId], {
    root: fixture.root, trustedKeys: fixture.trustedKeys,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'signed');
  assert.equal(JSON.parse(result.stdout).keyId, fixture.keyId);
  assert.ok(!result.stdout.includes(secret.file));
  assert.ok(!result.stdout.includes('PRIVATE KEY'));
  assert.deepEqual(await readFile(join(fixture.root, CORE_INTEGRITY_PENDING_FILE)), pendingBefore);
  assert.equal(verifyCoreIntegritySync(fixture.root, { trustedKeys: fixture.trustedKeys }).keyId, fixture.keyId);
});

test('sign refuses missing preparation, unknown signer, and another key using a trusted ID', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createIntegrityFixture(t);
  const secret = await externalFile(t, privatePem(fixture.privateKey));
  const args = ['sign', '--private-key', secret.file, '--key-id', fixture.keyId];
  const options = { root: fixture.root, trustedKeys: fixture.trustedKeys };
  const signedBefore = await readFile(join(fixture.root, CORE_INTEGRITY_FILE));
  const missing = await run(args, options);
  assert.equal(missing.code, 1);
  assert.equal(missing.stderr, 'CORE_INTEGRITY_PREPARED_INVALID\n');
  await run(['prepare'], options);
  const unknown = await run(['sign', '--private-key', '/nonexistent/secret.pem', '--key-id', 'unregistered'], options);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stderr, 'CORE_INTEGRITY_SIGNER_NOT_TRUSTED\n');
  const impostor = generateKeyPairSync('ed25519').privateKey;
  await writeFile(secret.file, privatePem(impostor), { mode: 0o600 });
  const mismatch = await run(args, options);
  assert.equal(mismatch.code, 1);
  assert.equal(mismatch.stderr, 'CORE_INTEGRITY_SIGNER_KEY_MISMATCH\n');
  assert.deepEqual(await readFile(join(fixture.root, CORE_INTEGRITY_FILE)), signedBefore);
});

test('sign never refreshes preparation after a file, metadata, or payload modification', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createIntegrityFixture(t);
  const secret = await externalFile(t, privatePem(fixture.privateKey));
  const args = ['sign', '--private-key', secret.file, '--key-id', fixture.keyId];
  const options = { root: fixture.root, trustedKeys: fixture.trustedKeys };
  const signedBefore = await readFile(join(fixture.root, CORE_INTEGRITY_FILE));
  await run(['prepare'], options);
  const pendingFile = join(fixture.root, CORE_INTEGRITY_PENDING_FILE);
  const pendingBefore = await readFile(pendingFile, 'utf8');
  await fixture.write(FIXTURE_CORE_FILE, 'export const original = "BBBB";\n');
  const changedFile = await run(args, options);
  assert.equal(changedFile.code, 1);
  assert.equal(changedFile.stderr, 'CORE_INTEGRITY_PREPARED_CHANGED\n');
  assert.equal(await readFile(pendingFile, 'utf8'), pendingBefore);
  await fixture.write(FIXTURE_CORE_FILE, 'export const original = "AAAA";\n');
  const pending = JSON.parse(pendingBefore);
  pending.version = '0.1.22-x-DEV999';
  await writeFile(pendingFile, JSON.stringify(pending, null, 2) + '\n');
  const changedMetadata = await run(args, options);
  assert.equal(changedMetadata.code, 1);
  assert.equal(changedMetadata.stderr, 'CORE_INTEGRITY_PREPARED_CHANGED\n');
  await writeFile(pendingFile, pendingBefore.replace('"product": "bonni-core",', '"product": "wrong",\n  "product": "bonni-core",'));
  const duplicateField = await run(args, options);
  assert.equal(duplicateField.code, 1);
  assert.equal(duplicateField.stderr, 'CORE_INTEGRITY_PREPARED_INVALID\n');
  await writeFile(pendingFile, JSON.stringify({ ...JSON.parse(pendingBefore), signature: 'unsigned-bypass' }, null, 2) + '\n');
  assert.equal((await run(args, options)).code, 1);
  assert.deepEqual(await readFile(join(fixture.root, CORE_INTEGRITY_FILE)), signedBefore);
});

test('secret files must be external, private, regular, and unlinked', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createIntegrityFixture(t);
  const secret = await externalFile(t, privatePem(fixture.privateKey));
  const options = { root: fixture.root, trustedKeys: fixture.trustedKeys };
  await run(['prepare'], options);
  const args = (file: string) => ['sign', '--private-key', file, '--key-id', fixture.keyId];
  await chmod(secret.file, 0o644);
  assert.equal((await run(args(secret.file), options)).stderr, 'CORE_INTEGRITY_SECRET_PERMISSIONS\n');
  await chmod(secret.file, 0o700);
  assert.equal((await run(args(secret.file), options)).stderr, 'CORE_INTEGRITY_SECRET_PERMISSIONS\n');
  await chmod(secret.file, 0o600);
  const symbolic = join(secret.directory, 'symbolic.pem');
  await symlink(secret.file, symbolic);
  assert.equal((await run(args(symbolic), options)).stderr, 'CORE_INTEGRITY_SECRET_FILE_UNSAFE\n');
  const hard = join(secret.directory, 'hard.pem');
  await link(secret.file, hard);
  assert.equal((await run(args(secret.file), options)).stderr, 'CORE_INTEGRITY_SECRET_FILE_UNSAFE\n');
  await rm(hard);
  const internal = join(fixture.root, 'must-not-ship.pem');
  await writeFile(internal, privatePem(fixture.privateKey), { mode: 0o600 });
  assert.equal((await run(args(internal), options)).stderr, 'CORE_INTEGRITY_SECRET_INSIDE_CORE\n');
  const oversized = await externalFile(t, 'X'.repeat(64 * 1024 + 1), 'oversized.pem');
  assert.equal((await run(args(oversized.file), options)).stderr, 'CORE_INTEGRITY_SECRET_SIZE\n');
  assert.equal((await run(args(secret.directory), options)).stderr, 'CORE_INTEGRITY_SECRET_FILE_UNSAFE\n');
});

test('prepare and sign refuse a linked manifest or prepared artifact', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createIntegrityFixture(t);
  const secret = await externalFile(t, privatePem(fixture.privateKey));
  const options = { root: fixture.root, trustedKeys: fixture.trustedKeys };
  const external = await externalFile(t, 'external sentinel\n', 'sentinel.json');
  const pendingFile = join(fixture.root, CORE_INTEGRITY_PENDING_FILE);
  await symlink(external.file, pendingFile);
  assert.equal((await run(['prepare'], options)).stderr, 'CORE_INTEGRITY_OUTPUT_UNSAFE\n');
  assert.equal((await run(['sign', '--private-key', secret.file, '--key-id', fixture.keyId], options)).stderr,
    'CORE_INTEGRITY_PREPARED_INVALID\n');
  assert.equal(await readFile(external.file, 'utf8'), 'external sentinel\n');
  await rm(pendingFile);
  await run(['prepare'], options);
  await rm(join(fixture.root, CORE_INTEGRITY_FILE));
  await symlink(external.file, join(fixture.root, CORE_INTEGRITY_FILE));
  assert.equal((await run(['sign', '--private-key', secret.file, '--key-id', fixture.keyId], options)).stderr,
    'CORE_INTEGRITY_OUTPUT_UNSAFE\n');
  assert.equal(await readFile(external.file, 'utf8'), 'external sentinel\n');
});

interface TestKeystore {
  createBonniKeystore(options: { password: string; keyDefinitions: { keyId: string; scope: string }[] }): Promise<string>;
  unlockBonniKeystore(value: string, password: string): Promise<{ keys: { scope: string; keyId: string; privateKey: KeyObject }[] }>;
}

test('existing keystore signs with the release scope and rechecks files after password input', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createIntegrityFixture(t);
  const moduleUrl = new URL('../apps/backend/scripts/signature-release/bonni-keystore.mjs', import.meta.url).href;
  const keystore = await import(moduleUrl) as TestKeystore;
  const password = 'ephemeral test password, never a production secret';
  const serialized = await keystore.createBonniKeystore({ password, keyDefinitions: [
    { keyId: 'synthetic-offline-root', scope: 'offline-root' },
    { keyId: 'synthetic-release-keystore', scope: 'release-set' },
  ] });
  const opened = await keystore.unlockBonniKeystore(serialized, password);
  const release = opened.keys.find((entry) => entry.scope === 'release-set')!;
  const trustedKeys = { [release.keyId]: createPublicKey(release.privateKey).export({ type: 'spki', format: 'pem' }).toString() };
  const secret = await externalFile(t, serialized, 'bonni.private.json');
  const options = { root: fixture.root, trustedKeys };
  await run(['prepare'], options);
  let reads = 0;
  const args = ['sign', '--keystore', secret.file, '--password-stdin'];
  const signed = await run(args, { ...options, readPassword: async () => { reads += 1; return password; } });
  assert.equal(signed.code, 0, signed.stderr);
  assert.equal(reads, 1);
  assert.equal(JSON.parse(signed.stdout).keyId, release.keyId);
  assert.ok(!signed.stdout.includes(password) && !signed.stderr.includes(password));
  assert.ok(!signed.stdout.includes('PRIVATE KEY') && !signed.stderr.includes('PRIVATE KEY'));
  const manifestBefore = await readFile(join(fixture.root, CORE_INTEGRITY_FILE));
  const changed = await run(args, { ...options, readPassword: async () => {
    await fixture.write(FIXTURE_CORE_FILE, 'export const original = "BBBB";\n');
    return password;
  } });
  assert.equal(changed.code, 1);
  assert.equal(changed.stderr, 'CORE_INTEGRITY_PREPARED_CHANGED\n');
  assert.deepEqual(await readFile(join(fixture.root, CORE_INTEGRITY_FILE)), manifestBefore);
});
