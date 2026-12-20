import { createPublicKey, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  canonical, compareCoreVersions, coreVersionParts, inventory, parseAppTrust, plainDirectory,
  readFile, sha256, verifyAddon, versionParts,
} from '../apps/app-package.mjs';
import { addonArchiveFilename } from '../apps/app-filename.mjs';
import { extractUpdateZip } from '../setup/safe-update-zip.mjs';
import { keyForScope, unlockBonniKeystore } from './bonni-keystore.mjs';
import { buildDeterministicUpdateZip } from './certified-github-release.mjs';
import { parsePublicCertificationSource } from '../setup/public-certification-store.mjs';

export const ADDON_SIGNING_INPUT_SCHEMA = 'bonni.addon-signing-input/v1';
export const ADDON_SIGNING_INPUT_FILE = 'ADDON-SIGNING-INPUT.json';
const PREFIX = 'BONNI-STANDALONE-ADDON/v1\n';
const HASH = /^[a-f0-9]{64}$/;
const MINIMUM_ADDON_CORE = '0.1.22-x-DEV46';
const PRIVATE_KEY = /-----BEGIN (?:(?:DSA|EC|ENCRYPTED|OPENSSH|RSA) )?PRIVATE KEY-----/;
const KEYSTORE_MARKER = /"schema"\s*:\s*"bonni\.keystore(?:-content)?\/v1"/u;
const PRIVATE_KEYSTORE_FILENAME = /^(?:bonni\.private(?:\.[^/]+)?|(?:bonni[-_.])?keystore(?:\.[^/]+)?)$/iu;
// First supported publisher target. This does not turn arbitrary apps into add-ons.
const TARGET = Object.freeze({ id: 'DOCKER', directory: 'docker', moduleKey: 'addon.docker' });
const REQUIRED_FILES = Object.freeze([
  'package.json', 'package-lock.json', 'module.manifest.json', 'module.entry.mjs',
  'rpc-contract.json', 'viewer-auth.mjs', 'frontend/package.json', 'frontend/package-lock.json',
  'THIRD_PARTY_NOTICES.md', 'frontend/THIRD_PARTY_NOTICES.md',
]);
const REQUIRED_DIRECTORIES = Object.freeze(['dist', 'frontend/dist', 'frontend/src', 'frontend/licenses', 'viewer', 'licenses', 'node_modules/ws']);
function fail(code) { throw Object.assign(new Error(code), { code }); }
function exact(value, names, code) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join('\0') !== [...names].sort().join('\0')) fail(code);
}
function within(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}
function absolute(value) { if (typeof value !== 'string' || !path.isAbsolute(value)) fail('ADDON_PUBLISH_PATH_INVALID'); return path.resolve(value); }
async function privateFile(file) {
  await plainDirectory(path.dirname(file));
  const state = await fs.lstat(file);
  if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1 || state.size > 4 * 1024 * 1024
    || process.platform !== 'win32' && ((state.mode & 0o077) !== 0 || state.uid !== process.getuid())) fail('ADDON_PUBLISH_KEYSTORE_UNSAFE');
  return readFile(file, 4 * 1024 * 1024);
}
async function writeExclusive(file, bytes) {
  await plainDirectory(path.dirname(file));
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}
async function copyRuntimeFile(source, target) {
  const bytes = await readFile(source, 64 * 1024 * 1024);
  const text = bytes.toString('utf8');
  if (PRIVATE_KEY.test(text)) fail('ADDON_PUBLISH_PRIVATE_KEY_IN_PAYLOAD');
  if (KEYSTORE_MARKER.test(text) || PRIVATE_KEYSTORE_FILENAME.test(path.basename(source))) fail('ADDON_PUBLISH_KEYSTORE_IN_PAYLOAD');
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await writeExclusive(target, bytes);
}
async function copyRuntimeDirectory(source, target) {
  const tree = await inventory(source);
  for (const file of tree.files) {
    if (/(?:^|\/)\.env(?:$|\.)|(?:^|\/)(?:credentials|secrets)(?:\.|$)|\.(?:key|p12|pfx|bonni)$/i.test(file.path)) fail('ADDON_PUBLISH_SECRET_FILE_IN_PAYLOAD');
    const bytes = await readFile(path.join(source, ...file.path.split('/')), 64 * 1024 * 1024);
    if (sha256(bytes) !== file.sha256 || bytes.length !== file.sizeBytes) fail('ADDON_PUBLISH_SOURCE_CHANGED');
    await copyRuntimeFile(path.join(source, ...file.path.split('/')), path.join(target, ...file.path.split('/')));
  }
}
function assertIdentity(pkg, module) {
  if (module?.key !== TARGET.moduleKey || module?.kind !== 'addon' || pkg?.version !== module?.version) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
  versionParts(pkg.version);
}

// Makes a NEW public-trust candidate for an operator-signed Core rebuild. This
// never edits the current trust file or enrolls a key on a running installation.
export async function prepareAddonTrustCandidate({ existingTrustFile, expectedExistingSha256,
  publicTrustFile, expectedPublicSha256, outputFile }) {
  existingTrustFile = absolute(existingTrustFile); publicTrustFile = absolute(publicTrustFile); outputFile = absolute(outputFile);
  if ([existingTrustFile, publicTrustFile].includes(outputFile)) fail('ADDON_PUBLISH_TRUST_OUTPUT_MUST_BE_NEW');
  if (!HASH.test(expectedExistingSha256 || '') || !HASH.test(expectedPublicSha256 || '')) fail('ADDON_PUBLISH_REVIEW_DIGEST_REQUIRED');
  const existingBytes = await readFile(existingTrustFile), publicBytes = await readFile(publicTrustFile);
  if (sha256(existingBytes) !== expectedExistingSha256 || sha256(publicBytes) !== expectedPublicSha256) fail('ADDON_PUBLISH_TRUST_CHANGED');
  const existing = parseAppTrust(existingBytes), exported = parsePublicCertificationSource(publicBytes);
  const release = exported.keys.find(key => key.purpose === 'release-set');
  const addon = exported.keys.find(key => key.purpose === 'addon:docker');
  if (!release || !addon) fail('ADDON_PUBLISH_PUBLIC_SCOPE_MISSING');
  const enrolledRelease = existing.get(release.keyId);
  if (!enrolledRelease?.scopes.includes('RELEASE') || !enrolledRelease.publicKey.export({ type: 'spki', format: 'der' })
    .equals(createPublicKey(release.publicKeyPem).export({ type: 'spki', format: 'der' }))) fail('ADDON_PUBLISH_RELEASE_AUTHORITY_MISMATCH');
  const addonKey = createPublicKey(addon.publicKeyPem);
  for (const [id, key] of existing) {
    if (id === addon.keyId || key.scopes.includes('ADDON:DOCKER')) {
      if (id !== addon.keyId || key.scopes.join(',') !== 'ADDON:DOCKER'
        || !key.publicKey.export({ type: 'spki', format: 'der' }).equals(addonKey.export({ type: 'spki', format: 'der' }))) fail('ADDON_PUBLISH_ADDON_TRUST_CONFLICT');
    }
  }
  const candidate = JSON.parse(existingBytes);
  if (!existing.has(addon.keyId)) candidate.keys.push({ keyId: addon.keyId, scopes: ['ADDON:DOCKER'], publicKey: addon.publicKeyPem });
  parseAppTrust(candidate);
  const bytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  await writeExclusive(outputFile, bytes);
  return { outputFile, sha256: sha256(bytes), addonScope: 'ADDON:DOCKER',
    existingReleaseAuthorityPreserved: true, sourceFilesUnchanged: true,
    trustEnrolledByThisCommand: false, requiresSignedCoreRebuild: true };
}

// Produces a reviewable unsigned input only. It never unlocks a signer, changes
// a version, certifies the build, or enrolls a trust key.
export async function prepareAddonSigningInput({ sourceRoot, outputDirectory, addonId,
  minimumCoreVersion, releaseSequence, releaseNotes, now = () => new Date() }) {
  if (addonId !== TARGET.id) fail('ADDON_PUBLISH_TARGET_UNSUPPORTED');
  sourceRoot = await plainDirectory(absolute(sourceRoot));
  outputDirectory = absolute(outputDirectory);
  await plainDirectory(path.dirname(outputDirectory));
  if (within(sourceRoot, outputDirectory) || within(outputDirectory, sourceRoot)) fail('ADDON_PUBLISH_OUTPUT_OVERLAPS_SOURCE');
  coreVersionParts(minimumCoreVersion);
  if (compareCoreVersions(minimumCoreVersion, MINIMUM_ADDON_CORE) < 0) fail('ADDON_PUBLISH_CORE_TOO_OLD');
  if (!Number.isSafeInteger(releaseSequence) || releaseSequence < 1) fail('ADDON_PUBLISH_SEQUENCE_INVALID');
  if (typeof releaseNotes !== 'string' || !releaseNotes.trim() || Buffer.byteLength(releaseNotes) > 65536) fail('ADDON_PUBLISH_NOTES_INVALID');
  const pkg = JSON.parse(await readFile(path.join(sourceRoot, 'package.json')));
  const module = JSON.parse(await readFile(path.join(sourceRoot, 'module.manifest.json')));
  assertIdentity(pkg, module);
  const lock = JSON.parse(await readFile(path.join(sourceRoot, 'package-lock.json')));
  const ws = JSON.parse(await readFile(path.join(sourceRoot, 'node_modules/ws/package.json')));
  if (Object.keys(pkg.dependencies || {}).sort().join(',') !== 'ws' || pkg.dependencies.ws !== ws.version
    || lock.packages?.['node_modules/ws']?.version !== ws.version) fail('ADDON_PUBLISH_RUNTIME_DEPENDENCIES_NOT_PREPARED');
  await fs.mkdir(outputDirectory, { mode: 0o700 });
  const packageRoot = path.join(outputDirectory, 'package');
  const payload = path.join(packageRoot, 'PAYLOAD', 'ADDON', TARGET.directory);
  await fs.mkdir(payload, { recursive: true, mode: 0o700 });
  for (const relative of REQUIRED_FILES) await copyRuntimeFile(path.join(sourceRoot, relative), path.join(payload, relative));
  for (const relative of REQUIRED_DIRECTORIES) await copyRuntimeDirectory(path.join(sourceRoot, relative), path.join(payload, relative));
  const tree = await inventory(payload);
  const signed = { schema: 'bonni.standalone-addon/v1', addonId, directory: TARGET.directory,
    version: pkg.version, channel: /-dev\./i.test(pkg.version) ? 'dev' : 'stable', minimumCoreVersion,
    releaseSequence, createdAt: now().toISOString(), releaseNotes: releaseNotes.trim(), ...tree };
  const input = { schema: ADDON_SIGNING_INPUT_SCHEMA, status: 'awaiting-operator-certification',
    productionSigned: false, privateKeysIncluded: false, moduleKey: TARGET.moduleKey, packageDirectory: 'package', signed };
  const bytes = Buffer.from(JSON.stringify(input, null, 2) + '\n');
  const inputFile = path.join(outputDirectory, ADDON_SIGNING_INPUT_FILE);
  await writeExclusive(inputFile, bytes);
  return { inputFile, inputSha256: sha256(bytes), version: pkg.version, channel: signed.channel,
    moduleKey: TARGET.moduleKey, files: tree.files.length, treeSha256: tree.treeSha256,
    signed: false, privateKeysIncluded: false };
}

export async function signAddonRelease({ inputDirectory, expectedInputSha256, keyStore,
  masterPassword, trustFile, expectedTrustSha256, coreVersion }) {
  inputDirectory = await plainDirectory(absolute(inputDirectory));
  keyStore = absolute(keyStore); trustFile = absolute(trustFile);
  if (within(inputDirectory, keyStore)) fail('ADDON_PUBLISH_KEYSTORE_IN_INPUT');
  if (!HASH.test(expectedInputSha256 || '') || !HASH.test(expectedTrustSha256 || '')) fail('ADDON_PUBLISH_REVIEW_DIGEST_REQUIRED');
  const inputBytes = await readFile(path.join(inputDirectory, ADDON_SIGNING_INPUT_FILE));
  if (sha256(inputBytes) !== expectedInputSha256) fail('ADDON_PUBLISH_INPUT_CHANGED');
  const input = JSON.parse(inputBytes);
  exact(input, ['schema', 'status', 'productionSigned', 'privateKeysIncluded', 'moduleKey', 'packageDirectory', 'signed'], 'ADDON_PUBLISH_INPUT_INVALID');
  if (input.schema !== ADDON_SIGNING_INPUT_SCHEMA || input.status !== 'awaiting-operator-certification'
    || input.productionSigned !== false || input.privateKeysIncluded !== false || input.packageDirectory !== 'package'
    || input.moduleKey !== TARGET.moduleKey || input.signed?.addonId !== TARGET.id
    || input.signed.directory !== TARGET.directory || input.signed.schema !== 'bonni.standalone-addon/v1') fail('ADDON_PUBLISH_INPUT_INVALID');
  const signed = input.signed;
  exact(signed, ['schema', 'addonId', 'directory', 'version', 'channel', 'minimumCoreVersion',
    'releaseSequence', 'createdAt', 'releaseNotes', 'files', 'treeSha256'], 'ADDON_PUBLISH_INPUT_INVALID');
  versionParts(signed.version); coreVersionParts(signed.minimumCoreVersion); coreVersionParts(coreVersion);
  if (compareCoreVersions(signed.minimumCoreVersion, MINIMUM_ADDON_CORE) < 0) fail('ADDON_PUBLISH_CORE_TOO_OLD');
  if (signed.channel !== (/-dev\./i.test(signed.version) ? 'dev' : 'stable')
    || !Number.isSafeInteger(signed.releaseSequence) || signed.releaseSequence < 1
    || typeof signed.createdAt !== 'string' || !Number.isFinite(Date.parse(signed.createdAt))
    || typeof signed.releaseNotes !== 'string' || !signed.releaseNotes.trim()) fail('ADDON_PUBLISH_INPUT_INVALID');
  const packageRoot = await plainDirectory(path.join(inputDirectory, 'package'));
  const payload = await plainDirectory(path.join(packageRoot, 'PAYLOAD', 'ADDON', TARGET.directory));
  const tree = await inventory(payload);
  const all = await inventory(packageRoot);
  if (canonical(tree) !== canonical({ files: signed.files, treeSha256: signed.treeSha256 })
    || canonical(all.files.map(f => f.path)) !== canonical(tree.files.map(f => 'PAYLOAD/ADDON/' + TARGET.directory + '/' + f.path))) fail('ADDON_PUBLISH_PAYLOAD_CHANGED');
  const pkg = JSON.parse(await readFile(path.join(payload, 'package.json')));
  assertIdentity(pkg, JSON.parse(await readFile(path.join(payload, 'module.manifest.json'))));
  if (pkg.version !== signed.version) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
  const trustBytes = await readFile(trustFile);
  if (sha256(trustBytes) !== expectedTrustSha256) fail('ADDON_PUBLISH_TRUST_CHANGED');
  const trustedKeys = parseAppTrust(trustBytes);
  const unlocked = await unlockBonniKeystore(await privateFile(keyStore), masterPassword);
  try {
    const release = keyForScope(unlocked, 'release-set');
    const addon = keyForScope(unlocked, 'addon:docker');
    if (release.keyId === addon.keyId) fail('ADDON_PUBLISH_DISTINCT_SIGNERS_REQUIRED');
    const selected = [['RELEASE', release], ['ADDON:DOCKER', addon]];
    for (const [scope, key] of selected) {
      const enrolled = trustedKeys.get(key.keyId);
      if (!enrolled?.scopes.includes(scope) || !enrolled.publicKey.export({ type: 'spki', format: 'der' })
        .equals(createPublicKey(key.publicKeyPem).export({ type: 'spki', format: 'der' }))) fail('ADDON_PUBLISH_SIGNER_NOT_ENROLLED');
    }
    const manifest = { signed, signatures: selected.map(([scope, key]) => ({ scope, keyId: key.keyId,
      signature: sign(null, Buffer.from(PREFIX + canonical(signed)), key.privateKey).toString('base64') })) };
    await writeExclusive(path.join(packageRoot, 'ADDON-RELEASE.json'), Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
    const verified = await verifyAddon({ root: packageRoot, trustedKeys, coreVersion, lastSequence: signed.releaseSequence - 1 });
    const packageInventory = await inventory(packageRoot);
    const zip = await buildDeterministicUpdateZip(packageRoot, packageInventory);
    const output = path.join(inputDirectory, addonArchiveFilename(TARGET.id, signed.version));
    await writeExclusive(output, zip);
    const verificationRoot = path.join(inputDirectory, 'verified-package');
    await extractUpdateZip(output, verificationRoot);
    const extracted = await verifyAddon({ root: verificationRoot, trustedKeys, coreVersion, lastSequence: signed.releaseSequence - 1 });
    if (extracted.manifestSha256 !== verified.manifestSha256) fail('ADDON_PUBLISH_ARCHIVE_VERIFY_FAILED');
    return { outputFile: output, sha256: sha256(zip), sizeBytes: zip.length, moduleKey: TARGET.moduleKey,
      version: signed.version, channel: signed.channel, releaseSequence: signed.releaseSequence,
      signaturesVerified: true, extractedArchiveVerified: true, trustEnrolledByThisCommand: false };
  } finally {
    for (const key of unlocked.keys) { key.privateKeyPem = ''; key.privateKey = null; }
  }
}
