import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';

const publisher = await import(new URL('../apps/backend/scripts/signature-release/certified-addon-release.mjs', import.meta.url).href);
const keystore = await import(new URL('../apps/backend/scripts/signature-release/bonni-keystore.mjs', import.meta.url).href);
const packages = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href);
const publicCertification = await import(new URL('../apps/backend/scripts/setup/public-certification-store.mjs', import.meta.url).href);
const cli = await import(new URL('../apps/backend/scripts/signature-release/create-certified-addon-release.mjs', import.meta.url).href);
const keyCli = await import(new URL('../apps/backend/scripts/signature-release/bonni-keystore-cli.mjs', import.meta.url).href);
const VERSION = '0.0.1+a-DEV.6';
const CORE_VERSION = '0.1.22-x-DEV46';
const PASSWORD = 'synthetic-fixture-only-password';

async function fixture(t: TestContext, withKeys = true) {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-addon-publisher-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'); await mkdir(source);
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: '@bonni/docker-addon', version: VERSION, dependencies: { ws: '8.23.4' } }),
    'package-lock.json': JSON.stringify({ packages: { 'node_modules/ws': { version: '8.23.4' } } }),
    'module.manifest.json': JSON.stringify({ key: 'addon.docker', kind: 'addon', version: VERSION }),
    'module.entry.mjs': 'export function registerModule() {}\n', 'rpc-contract.json': '{}\n', 'viewer-auth.mjs': 'export {};\n',
    'frontend/package.json': JSON.stringify({ version: VERSION }), 'frontend/package-lock.json': '{}\n',
    'THIRD_PARTY_NOTICES.md': 'Synthetic dependency notices.\n', 'frontend/THIRD_PARTY_NOTICES.md': 'Synthetic frontend notices.\n',
    'frontend/licenses/LICENSE.txt': 'Synthetic license notice.\n',
    'dist/bootstrap.js': 'export {};\n', 'frontend/dist/index.html': '<p>synthetic fixture</p>\n',
    'frontend/src/main.jsx': 'export default function App() { return null; }\n',
    'viewer/vnc.html': '<p>synthetic fixed viewer</p>\n', 'licenses/NOTICE.txt': 'Synthetic fixture only.\n',
    'node_modules/ws/package.json': JSON.stringify({ name: 'ws', version: '8.23.4' }),
    'node_modules/ws/index.js': 'export {};\n',
  };
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(source, name); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, content);
  }
  const output = path.join(root, 'prepared');
  const prepared = await publisher.prepareAddonSigningInput({ sourceRoot: source, outputDirectory: output, addonId: 'DOCKER',
    minimumCoreVersion: CORE_VERSION, releaseSequence: 4, releaseNotes: 'Synthetic fixture only, not a production certification.' });
  const value = { root, source, output, prepared, trust: path.join(root, 'APP-INSTALL-TRUST.json'), store: path.join(root, 'fixture.bonni'), trustHash: '' };
  if (withKeys) {
    const contents = await keystore.createBonniKeystore({ password: PASSWORD, keyDefinitions: [
      { keyId: 'fixture-offline', scope: 'offline-root' }, { keyId: 'fixture-release', scope: 'release-set' },
      { keyId: 'fixture-addon', scope: 'addon:docker' },
    ] });
    await writeFile(value.store, contents, { mode: 0o600 });
    const unlocked = await keystore.unlockBonniKeystore(contents, PASSWORD);
    const trust = { schema: 'bonni.app-install-trust/v1', keys: unlocked.keys.filter((k: any) => k.scope !== 'offline-root')
      .map((k: any) => ({ keyId: k.keyId, scopes: [k.scope === 'release-set' ? 'RELEASE' : 'ADDON:DOCKER'], publicKey: k.publicKeyPem })) };
    const bytes = Buffer.from(JSON.stringify(trust)); await writeFile(value.trust, bytes); value.trustHash = packages.sha256(bytes);
  }
  return value;
}
function signOptions(f: Awaited<ReturnType<typeof fixture>>) {
  return { inputDirectory: f.output, expectedInputSha256: f.prepared.inputSha256, keyStore: f.store,
    masterPassword: PASSWORD, trustFile: f.trust, expectedTrustSha256: f.trustHash, coreVersion: CORE_VERSION };
}
async function missing(file: string) { await assert.rejects(readFile(file), { code: 'ENOENT' }); }

test('preparation is unsigned, excludes development dependencies and keeps the DEV identity unchanged', async t => {
  const f = await fixture(t, false);
  const input = JSON.parse(await readFile(f.prepared.inputFile, 'utf8'));
  assert.equal(input.productionSigned, false); assert.equal(input.privateKeysIncluded, false);
  assert.equal(input.signed.version, VERSION); assert.equal(input.signed.channel, 'dev');
  assert.equal(input.signed.schema, 'bonni.standalone-addon/v1'); assert.equal(input.signed.addonId, 'DOCKER');
  assert.deepEqual(await readdir(path.join(f.output, 'package')), ['PAYLOAD']);
  await missing(path.join(f.output, 'package', 'ADDON-RELEASE.json'));
  assert.equal(input.signed.files.length, 18);
  assert.ok(input.signed.files.every((x: any) => !x.path.includes('node_modules/typescript')));
});

test('two explicitly enrolled scopes sign an archive that passes the actual addon verifier after extraction', async t => {
  const f = await fixture(t);
  const result = await publisher.signAddonRelease(signOptions(f));
  assert.equal(result.signaturesVerified, true); assert.equal(result.extractedArchiveVerified, true);
  assert.equal(result.version, VERSION); assert.equal(result.channel, 'dev'); assert.equal(result.trustEnrolledByThisCommand, false);
  assert.equal(path.basename(result.outputFile), 'Bonni-Docker-Addon-v0.0.1a-DEV.6.zip');
  const trustedKeys = await packages.loadAppTrust(f.trust);
  const verified = await packages.verifyAddon({ root: path.join(f.output, 'verified-package'), trustedKeys, coreVersion: CORE_VERSION, lastSequence: 3 });
  assert.equal(verified.moduleKey, 'addon.docker');
  assert.deepEqual(verified.packageManifest.signatures.map((s: any) => s.scope), ['RELEASE', 'ADDON:DOCKER']);
  const archive = await readFile(result.outputFile);
  assert.equal(packages.sha256(archive), result.sha256);
});

test('reviewed input and payload changes are rejected before creating any signature', async t => {
  const f = await fixture(t);
  const request = await readFile(f.prepared.inputFile);
  await writeFile(f.prepared.inputFile, Buffer.concat([request, Buffer.from(' ')]));
  await assert.rejects(publisher.signAddonRelease(signOptions(f)), { code: 'ADDON_PUBLISH_INPUT_CHANGED' });
  await writeFile(f.prepared.inputFile, request);
  await writeFile(path.join(f.output, 'package/PAYLOAD/ADDON/docker/module.entry.mjs'), 'export const tampered = true;');
  await assert.rejects(publisher.signAddonRelease(signOptions(f)), { code: 'ADDON_PUBLISH_PAYLOAD_CHANGED' });
  await missing(path.join(f.output, 'package', 'ADDON-RELEASE.json'));
});

test('changed public trust and an app-scoped key cannot authorize an addon release', async t => {
  const f = await fixture(t);
  const raw = JSON.parse(await readFile(f.trust, 'utf8'));
  raw.keys.find((k: any) => k.keyId === 'fixture-addon').scopes = ['APP:DOCKER'];
  const changed = Buffer.from(JSON.stringify(raw)); await writeFile(f.trust, changed);
  await assert.rejects(publisher.signAddonRelease(signOptions(f)), { code: 'ADDON_PUBLISH_TRUST_CHANGED' });
  await assert.rejects(publisher.signAddonRelease({ ...signOptions(f), expectedTrustSha256: packages.sha256(changed) }), { code: 'ADDON_PUBLISH_SIGNER_NOT_ENROLLED' });
  await missing(path.join(f.output, 'package', 'ADDON-RELEASE.json'));
});

test('publisher rejects missing review digests, symlinked signer stores and source identity changes', async t => {
  const f = await fixture(t);
  await assert.rejects(publisher.signAddonRelease({ ...signOptions(f), expectedInputSha256: '' }), { code: 'ADDON_PUBLISH_REVIEW_DIGEST_REQUIRED' });
  const linked = path.join(f.root, 'linked.bonni'); await symlink(f.store, linked);
  await assert.rejects(publisher.signAddonRelease({ ...signOptions(f), keyStore: linked }), { code: 'ADDON_PUBLISH_KEYSTORE_UNSAFE' });
  const moduleFile = path.join(f.source, 'module.manifest.json');
  await writeFile(moduleFile, JSON.stringify({ key: 'app.docker', kind: 'app', version: VERSION }));
  await assert.rejects(publisher.prepareAddonSigningInput({ sourceRoot: f.source, outputDirectory: path.join(f.root, 'another'), addonId: 'DOCKER', minimumCoreVersion: CORE_VERSION, releaseSequence: 5, releaseNotes: 'Fixture' }), { code: 'ADDON_PUBLISH_IDENTITY_MISMATCH' });
});

test('new addon key scope preserves the existing keystore identity and all existing key fingerprints', async () => {
  const original = await keystore.createBonniKeystore({ password: PASSWORD, keyDefinitions: [
    { keyId: 'fixture-offline', scope: 'offline-root' }, { keyId: 'fixture-release', scope: 'release-set' }, { keyId: 'fixture-app', scope: 'app:docker' },
  ] });
  const before = await keystore.unlockBonniKeystore(original, PASSWORD);
  const result = await keystore.extendBonniKeystoreWithAddon({ value: original, password: PASSWORD, addonId: 'DOCKER' });
  const after = await keystore.unlockBonniKeystore(result.contents, PASSWORD);
  assert.equal(after.storeId, before.storeId); assert.equal(after.createdAt, before.createdAt); assert.equal(after.keys.length, before.keys.length + 1);
  for (const key of before.keys) assert.equal(after.keys.find((k: any) => k.keyId === key.keyId).fingerprintSha256, key.fingerprintSha256);
  assert.equal(result.addon.scope, 'addon:docker');
  await assert.rejects(keystore.extendBonniKeystoreWithAddon({ value: result.contents, password: PASSWORD, addonId: 'DOCKER' }), { code: 'BONNI_KEYSTORE_ADDON_SCOPE_EXISTS' });
  const publicTrust = keystore.publicTrustExport(after);
  const parsed = publicCertification.parsePublicCertificationSource(Buffer.from(JSON.stringify(publicTrust)));
  assert.ok(parsed.keys.some((k: any) => k.purpose === 'addon:docker'));
  publicTrust.keys.find((k: any) => k.scope === 'addon:docker').scope = 'addon:*';
  assert.throws(() => publicCertification.parsePublicCertificationSource(Buffer.from(JSON.stringify(publicTrust))), { code: 'PUBLIC_CERTIFICATION_TRUST_INVALID' });
});

test('CLI forbids secret arguments, ambiguous paths and key-store overwrite; explicit add-addon writes a new private store', async t => {
  assert.throws(() => cli.parseAddonReleaseArguments(['sign', '--password', 'must-never-print']), { code: 'ADDON_PUBLISH_ARGUMENTS_INVALID' });
  assert.throws(() => keyCli.parseArguments(['add-addon', '--file', '/tmp/original', '--output', '/tmp/original', '--addon', 'docker']), { message: 'BONNI_KEYSTORE_OUTPUT_MUST_BE_NEW' });
  const f = await fixture(t, false);
  const original = await keystore.createBonniKeystore({ password: PASSWORD, keyDefinitions: [
    { keyId: 'fixture-offline', scope: 'offline-root' }, { keyId: 'fixture-release', scope: 'release-set' },
  ] });
  await writeFile(f.store, original, { mode: 0o600 });
  const output = path.join(f.root, 'extended.bonni');
  const tool = fileURLToPath(new URL('../apps/backend/scripts/signature-release/bonni-keystore-cli.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [tool, 'add-addon', '--file', f.store, '--output', output, '--addon', 'docker'], { input: PASSWORD + '\n', encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(JSON.parse(result.stdout).originalPreserved, true);
  assert.equal(await readFile(f.store, 'utf8'), original);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
});

test('public trust preparation preserves the existing release authority and never enrolls or overwrites trust', async t => {
  const f = await fixture(t);
  const store = await keystore.unlockBonniKeystore(await readFile(f.store), PASSWORD);
  const publicFile = path.join(f.root, 'PUBLIC-TRUST.json');
  const publicBytes = Buffer.from(JSON.stringify(keystore.publicTrustExport(store))); await writeFile(publicFile, publicBytes);
  const current = JSON.parse(await readFile(f.trust, 'utf8'));
  current.keys = current.keys.filter((k: any) => k.scopes.includes('RELEASE'));
  const existingBytes = Buffer.from(JSON.stringify(current)); await writeFile(f.trust, existingBytes);
  const output = path.join(f.root, 'APP-INSTALL-TRUST.candidate.json');
  const result = await publisher.prepareAddonTrustCandidate({ existingTrustFile: f.trust,
    expectedExistingSha256: packages.sha256(existingBytes), publicTrustFile: publicFile,
    expectedPublicSha256: packages.sha256(publicBytes), outputFile: output });
  assert.equal(result.trustEnrolledByThisCommand, false); assert.equal(result.requiresSignedCoreRebuild, true);
  assert.deepEqual(await readFile(f.trust), existingBytes);
  const candidate = packages.parseAppTrust(await readFile(output));
  assert.equal(candidate.size, 2); assert.deepEqual(candidate.get('fixture-addon').scopes, ['ADDON:DOCKER']);
  assert.deepEqual(candidate.get('fixture-release').publicKey.export({ type: 'spki', format: 'der' }),
    packages.parseAppTrust(existingBytes).get('fixture-release').publicKey.export({ type: 'spki', format: 'der' }));
  current.keys[0].publicKey = store.keys.find((k: any) => k.scope === 'offline-root').publicKeyPem;
  const replacedAuthority = Buffer.from(JSON.stringify(current)); await writeFile(f.trust, replacedAuthority);
  await assert.rejects(publisher.prepareAddonTrustCandidate({ existingTrustFile: f.trust,
    expectedExistingSha256: packages.sha256(replacedAuthority), publicTrustFile: publicFile,
    expectedPublicSha256: packages.sha256(publicBytes), outputFile: path.join(f.root, 'rejected.json') }),
  { code: 'ADDON_PUBLISH_RELEASE_AUTHORITY_MISMATCH' });
  await missing(path.join(f.root, 'rejected.json'));
});

test('preparation rejects unsupported old Core versions and accidental secret files', async t => {
  const f = await fixture(t, false);
  const options = { sourceRoot: f.source, addonId: 'DOCKER', minimumCoreVersion: '0.1.22-x-DEV43',
    releaseSequence: 6, releaseNotes: 'Synthetic fixture', outputDirectory: path.join(f.root, 'old-core') };
  await assert.rejects(publisher.prepareAddonSigningInput(options), { code: 'ADDON_PUBLISH_CORE_TOO_OLD' });
  await writeFile(path.join(f.source, 'viewer/.env'), 'SYNTHETIC_SECRET=fixture-only');
  await assert.rejects(publisher.prepareAddonSigningInput({ ...options, minimumCoreVersion: CORE_VERSION,
    outputDirectory: path.join(f.root, 'secret-copy') }), { code: 'ADDON_PUBLISH_SECRET_FILE_IN_PAYLOAD' });
  await missing(path.join(f.root, 'secret-copy/package/ADDON-RELEASE.json'));
});

test('signing refuses a private keystore anywhere in the signing input before it attempts an unlock', async t => {
  const f = await fixture(t);
  const inside = path.join(f.output, 'signer.bonni');
  await writeFile(inside, await readFile(f.store), { mode: 0o600 });
  await assert.rejects(publisher.signAddonRelease({ ...signOptions(f), keyStore: inside,
    masterPassword: 'deliberately-wrong-fixture-password' }), { code: 'ADDON_PUBLISH_KEYSTORE_IN_INPUT' });
  await missing(path.join(f.output, 'package', 'ADDON-RELEASE.json'));
});

test('runtime copying refuses an encrypted Bonni keystore hidden under an ordinary JSON filename', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, 'frontend/src/profile.json'), await readFile(f.store));
  await assert.rejects(publisher.prepareAddonSigningInput({ sourceRoot: f.source,
    outputDirectory: path.join(f.root, 'encrypted-secret-copy'), addonId: 'DOCKER',
    minimumCoreVersion: CORE_VERSION, releaseSequence: 6, releaseNotes: 'Synthetic fixture' }),
  { code: 'ADDON_PUBLISH_KEYSTORE_IN_PAYLOAD' });
  await missing(path.join(f.root, 'encrypted-secret-copy', publisher.ADDON_SIGNING_INPUT_FILE));
});
