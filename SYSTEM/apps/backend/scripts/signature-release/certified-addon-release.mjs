import { createPublicKey, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  canonical, compareCoreVersions, packageChannel, isXModuleVersion, coreVersionParts, inventory, parseAppTrust, plainDirectory,
  readFile, sha256, verifyAddon, versionParts,
} from '../apps/app-package.mjs';
import { readAppSchemaUpgrade } from '../apps/app-schema-contract.mjs';
import { addonArchiveFilename } from '../apps/app-filename.mjs';
import { extractUpdateZip } from '../setup/safe-update-zip.mjs';
import { keyForScope, unlockBonniKeystore } from './bonni-keystore.mjs';
import { buildDeterministicUpdateZip } from './certified-github-release.mjs';
import { parsePublicCertificationSource } from '../setup/public-certification-store.mjs';
import {assertHubManifest, validateHubAddonPayload} from './hub-addon-release-contract.mjs';

export const ADDON_SIGNING_INPUT_SCHEMA = 'bonni.addon-signing-input/v1';
export const ADDON_SIGNING_INPUT_FILE = 'ADDON-SIGNING-INPUT.json';
const PREFIX = 'BONNI-STANDALONE-ADDON/v1\n';
const HASH = /^[a-f0-9]{64}$/;
const PRIVATE_KEY = /-----BEGIN (?:(?:DSA|EC|ENCRYPTED|OPENSSH|RSA) )?PRIVATE KEY-----/;
const KEYSTORE_MARKER = /"schema"\s*:\s*"bonni\.keystore(?:-content)?\/v1"/u;
const PRIVATE_KEYSTORE_FILENAME = /^(?:bonni\.private(?:\.[^/]+)?|(?:bonni[-_.])?keystore(?:\.[^/]+)?)$/iu;
// Explicit targets only. Neither paths nor signing scopes come from package metadata.
const DOCKER = Object.freeze({
  id: 'DOCKER', directory: 'docker', moduleKey: 'addon.docker', minimumCore: '0.1.22-x-DEV46',
  files: [
    'package.json', 'package-lock.json', 'module.manifest.json', 'module.entry.mjs',
    'rpc-contract.json', 'viewer-auth.mjs', 'frontend/package.json', 'frontend/package-lock.json',
    'THIRD_PARTY_NOTICES.md', 'frontend/THIRD_PARTY_NOTICES.md',
  ],
  directories: ['dist', 'frontend/dist', 'frontend/src', 'frontend/licenses', 'viewer', 'licenses', 'node_modules/ws'],
});
const GOURMET = Object.freeze({
  id: 'GOURMET', directory: 'gourmet', moduleKey: 'addon.gourmet', minimumCore: '0.1.22-x-DEV62',
  files: ['package.json', 'module.manifest.json', 'THIRD_PARTY_NOTICES.txt',
    'backend/package.json', 'backend/package-lock.json', 'frontend/package.json', 'frontend/package-lock.json'],
  directories: ['backend/dist', 'frontend/dist', 'frontend/src', 'contracts', 'database/migrations',
    'database/client', 'prisma/domains/gourmet', 'licenses'],
});
const HUB = Object.freeze({
  id: 'HUB', directory: 'hub', moduleKey: 'addon.hub', minimumCore: '0.1.24',
  files: ['package.json', 'package-lock.json', 'module.manifest.json', 'APP-DATABASE.json',
    'README.md', 'INSTALLATION.md', 'REGELWERK.md', 'VERTRAG.md',
    'prisma/inventory.prisma', 'prisma/products.prisma', 'prisma/tree.prisma',
    'database/install.sql', 'database/models.prisma', 'database/PRISMA-LICENSE.txt'],
  directories: ['backend/dist', 'contracts', 'database/client'],
});
function resolveTarget(addonId) {
  if (addonId === HUB.id) return HUB;
  if (addonId === GOURMET.id) return GOURMET;
  if (addonId === DOCKER.id) return DOCKER;
  fail('ADDON_PUBLISH_TARGET_UNSUPPORTED');
}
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
function checkRuntimeFile(source, bytes) {
  if (/(?:^|[\\/])\.env(?:$|\.)|(?:^|[\\/])(?:credentials|secrets)(?:\.|$)|\.(?:key|p12|pfx|bonni)$/i.test(source)) fail('ADDON_PUBLISH_SECRET_FILE_IN_PAYLOAD');
  const text = bytes.toString('utf8');
  if (PRIVATE_KEY.test(text)) fail('ADDON_PUBLISH_PRIVATE_KEY_IN_PAYLOAD');
  if (KEYSTORE_MARKER.test(text) || PRIVATE_KEYSTORE_FILENAME.test(path.basename(source))) fail('ADDON_PUBLISH_KEYSTORE_IN_PAYLOAD');
}
async function copyRuntimeFile(source, target, expected) {
  const bytes = await readFile(source, 64 * 1024 * 1024);
  if (expected && (sha256(bytes) !== expected.sha256 || bytes.length !== expected.sizeBytes)) fail('ADDON_PUBLISH_SOURCE_CHANGED');
  checkRuntimeFile(expected?.path ?? path.basename(source), bytes);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await writeExclusive(target, bytes);
}
async function copyRuntimeDirectory(source, target) {
  const tree = await inventory(source);
  for (const file of tree.files) {
    await copyRuntimeFile(path.join(source, ...file.path.split('/')), path.join(target, ...file.path.split('/')), file);
  }
}
function assertIdentity(pkg, module, target, minimumCoreVersion) {
  if (module?.key !== target.moduleKey || module?.kind !== 'addon' || pkg?.version !== module?.version) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
  versionParts(pkg.version);
  if (target === HUB) { assertHubManifest(pkg, module, minimumCoreVersion); return; }
  if (target !== GOURMET) return;
  const front = module.frontend, meta = module.metadata, ext = meta?.extensionTarget;
  if (pkg.name !== 'bonni-addon-gourmet' || !isXModuleVersion(pkg.version) || meta?.coreLine !== 'x'
    || !isXModuleVersion(minimumCoreVersion) || module.compatibility?.minimumCoreVersion !== minimumCoreVersion
    || module.backend?.entry !== 'backend/dist/registerFeatureModule.js'
    || front?.publicRoot !== 'frontend/dist' || front.mountPath !== '/feature-modules/gourmet'
    || front.runtimeEntry !== front.mountPath + '/index-' + pkg.version + '.html'
    || front.transport !== 'opaque-rpc-v1' || front.rpcContract !== 'contracts/gourmet-rpc.v1.json'
    || meta.display?.frontendEntry !== front.mountPath + '/display-' + pkg.version + '.html'
    || meta.display.contract !== 'contracts/gourmet-display.v1.json'
    || ext?.moduleKey !== 'app.stueberlapp' || ext.contract !== 'stueberl.extension/v1'
    || ext.warehouseContract !== 'stueberl.warehouse.gourmet/v1'
    || !Array.isArray(module.dependsOn) || !module.dependsOn.includes(ext.moduleKey)
    || module.prisma?.source !== 'prisma/domains/gourmet' || meta.database?.domain !== 'gourmet'
    || meta.database.mode !== 'scoped-v1' || !meta.database.schemaUpgrade
    || module.security?.requiresAuth !== true || module.security.requiresAudit !== true) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
}

// The signer checks the staged files again, without ever importing the add-on,
// executing a build script or opening a connection to a database.
async function validateGourmetPayload(root, tree, pkg, module) {
  const present = new Set(tree.files.filter(f => f.sizeBytes > 0).map(f => f.path));
  const required = [...GOURMET.files, 'backend/dist/registerFeatureModule.js', 'frontend/src/main.tsx',
    'contracts/gourmet-rpc.v1.json', 'contracts/gourmet-display.v1.json', 'prisma/domains/gourmet/gourmet.prisma',
    'licenses/third-party/react-LICENSE.txt', 'licenses/third-party/react-dom-LICENSE.txt',
    ...['LICENSE','index.js','package.json','runtime/client.js','query_compiler_bg.js','query_compiler_bg.wasm','schema.prisma']
      .map(file => 'database/client/' + file)];
  if (required.some(file => !present.has(file)) || tree.files.some(({ path: file }) =>
    !GOURMET.files.includes(file) && !GOURMET.directories.some(dir => file.startsWith(dir + '/'))))
    fail('ADDON_PUBLISH_RUNTIME_INCOMPLETE');
  for (const { path: file } of tree.files) {
    checkRuntimeFile(file, await readFile(path.join(root, file), 64 * 1024 * 1024));
  }
  const read = relative => readFile(path.join(root, relative));
  const json = async relative => JSON.parse(await read(relative));
  for (const dir of ['backend', 'frontend']) {
    const part = await json(dir + '/package.json'), lock = await json(dir + '/package-lock.json');
    if (part.version !== pkg.version || lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version
      || part.name !== lock.name || lock.packages[''].name !== part.name) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
  }
  const backend = (await read(module.backend.entry)).toString('utf8');
  if (![pkg.version, '@bonni/core-http', 'registerModule'].every(value => backend.includes(value)))
    fail('ADDON_PUBLISH_RUNTIME_INCOMPLETE');
  for (const name of ['index', 'display']) {
    const html = 'frontend/dist/' + name + '-' + pkg.version + '.html';
    if (!present.has(html)) fail('ADDON_PUBLISH_RUNTIME_INCOMPLETE');
    const page = (await read(html)).toString('utf8');
    const assets = [...page.matchAll(/(?:src|href)=["'](?:[.][/])?(assets[/][^"']+)["']/g)].map(m => m[1]);
    if (!assets.some(asset => asset.endsWith('.js')) || assets.some(asset => !present.has('frontend/dist/' + asset)))
      fail('ADDON_PUBLISH_RUNTIME_INCOMPLETE');
  }
  const rpc = await json(module.frontend.rpcContract), display = await json(module.metadata.display.contract);
  if (rpc.moduleId !== GOURMET.moduleKey || rpc.basePath !== '/api/addons/gourmet' || !Array.isArray(rpc.routes)
    || !rpc.routes.length || display.frontend !== module.metadata.display.frontendEntry
    || display.globalRequiresAuthRemainsEnabled !== true) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
  const migration = await readAppSchemaUpgrade(root, GOURMET.moduleKey, module.metadata.database);
  if (migration.plan.source.directory !== module.prisma.source || migration.plan.bootstrap !== 'empty-schema'
    || (await json('database/client/package.json')).name !== 'gourmet-prisma-runtime')
    fail('ADDON_PUBLISH_RUNTIME_INCOMPLETE');
}

// Makes a NEW public-trust candidate for an operator-signed Core rebuild. This
// never edits the current trust file or enrolls a key on a running installation.
export async function prepareAddonTrustCandidate({ existingTrustFile, expectedExistingSha256,
  publicTrustFile, expectedPublicSha256, outputFile, addonId = 'DOCKER' }) {
  const target = resolveTarget(addonId), addonScope = 'ADDON:' + target.id;
  existingTrustFile = absolute(existingTrustFile); publicTrustFile = absolute(publicTrustFile); outputFile = absolute(outputFile);
  if ([existingTrustFile, publicTrustFile].includes(outputFile)) fail('ADDON_PUBLISH_TRUST_OUTPUT_MUST_BE_NEW');
  if (!HASH.test(expectedExistingSha256 || '') || !HASH.test(expectedPublicSha256 || '')) fail('ADDON_PUBLISH_REVIEW_DIGEST_REQUIRED');
  const existingBytes = await readFile(existingTrustFile), publicBytes = await readFile(publicTrustFile);
  if (sha256(existingBytes) !== expectedExistingSha256 || sha256(publicBytes) !== expectedPublicSha256) fail('ADDON_PUBLISH_TRUST_CHANGED');
  const existing = parseAppTrust(existingBytes), exported = parsePublicCertificationSource(publicBytes);
  const release = exported.keys.find(key => key.purpose === 'release-set');
  const addon = exported.keys.find(key => key.purpose === 'addon:' + target.directory);
  if (!release || !addon) fail('ADDON_PUBLISH_PUBLIC_SCOPE_MISSING');
  const enrolledRelease = existing.get(release.keyId);
  if (!enrolledRelease?.scopes.includes('RELEASE') || !enrolledRelease.publicKey.export({ type: 'spki', format: 'der' })
    .equals(createPublicKey(release.publicKeyPem).export({ type: 'spki', format: 'der' }))) fail('ADDON_PUBLISH_RELEASE_AUTHORITY_MISMATCH');
  const addonKey = createPublicKey(addon.publicKeyPem);
  for (const [id, key] of existing) {
    if (id === addon.keyId || key.scopes.includes(addonScope)) {
      if (id !== addon.keyId || key.scopes.join(',') !== addonScope
        || !key.publicKey.export({ type: 'spki', format: 'der' }).equals(addonKey.export({ type: 'spki', format: 'der' }))) fail('ADDON_PUBLISH_ADDON_TRUST_CONFLICT');
    }
  }
  const candidate = JSON.parse(existingBytes);
  if (!existing.has(addon.keyId)) candidate.keys.push({ keyId: addon.keyId, scopes: [addonScope], publicKey: addon.publicKeyPem });
  parseAppTrust(candidate);
  const bytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  await writeExclusive(outputFile, bytes);
  return { outputFile, sha256: sha256(bytes), addonScope,
    existingReleaseAuthorityPreserved: true, sourceFilesUnchanged: true,
    trustEnrolledByThisCommand: false, requiresSignedCoreRebuild: true };
}

// Produces a reviewable unsigned input only. It never unlocks a signer, changes
// a version, certifies the build, or enrolls a trust key.
export async function prepareAddonSigningInput({ sourceRoot, outputDirectory, addonId,
  minimumCoreVersion, releaseSequence, releaseNotes, now = () => new Date() }) {
  const target = resolveTarget(addonId);
  sourceRoot = await plainDirectory(absolute(sourceRoot));
  outputDirectory = absolute(outputDirectory);
  await plainDirectory(path.dirname(outputDirectory));
  if (within(sourceRoot, outputDirectory) || within(outputDirectory, sourceRoot)) fail('ADDON_PUBLISH_OUTPUT_OVERLAPS_SOURCE');
  coreVersionParts(minimumCoreVersion);
  if (compareCoreVersions(minimumCoreVersion, target.minimumCore) < 0) fail('ADDON_PUBLISH_CORE_TOO_OLD');
  if (!Number.isSafeInteger(releaseSequence) || releaseSequence < 1) fail('ADDON_PUBLISH_SEQUENCE_INVALID');
  if (typeof releaseNotes !== 'string' || !releaseNotes.trim() || Buffer.byteLength(releaseNotes) > 65536) fail('ADDON_PUBLISH_NOTES_INVALID');
  const pkg = JSON.parse(await readFile(path.join(sourceRoot, 'package.json')));
  const module = JSON.parse(await readFile(path.join(sourceRoot, 'module.manifest.json')));
  assertIdentity(pkg, module, target, minimumCoreVersion);
  if (target === DOCKER) {
    const lock = JSON.parse(await readFile(path.join(sourceRoot, 'package-lock.json')));
    const ws = JSON.parse(await readFile(path.join(sourceRoot, 'node_modules/ws/package.json')));
    if (Object.keys(pkg.dependencies || {}).sort().join(',') !== 'ws' || pkg.dependencies.ws !== ws.version
      || lock.packages?.['node_modules/ws']?.version !== ws.version) fail('ADDON_PUBLISH_RUNTIME_DEPENDENCIES_NOT_PREPARED');
  }
  await fs.mkdir(outputDirectory, { mode: 0o700 });
  const packageRoot = path.join(outputDirectory, 'package');
  const payload = path.join(packageRoot, 'PAYLOAD', 'ADDON', target.directory);
  await fs.mkdir(payload, { recursive: true, mode: 0o700 });
  for (const relative of target.files) {
    await plainDirectory(path.dirname(path.join(sourceRoot, relative)));
    await copyRuntimeFile(path.join(sourceRoot, relative), path.join(payload, relative));
  }
  for (const relative of target.directories) await copyRuntimeDirectory(path.join(sourceRoot, relative), path.join(payload, relative));
  const tree = await inventory(payload);
  const copiedModule = JSON.parse(await readFile(path.join(payload, 'module.manifest.json')));
  const copiedPkg = JSON.parse(await readFile(path.join(payload, 'package.json')));
  if (canonical(module) !== canonical(copiedModule) || canonical(pkg) !== canonical(copiedPkg)) fail('ADDON_PUBLISH_SOURCE_CHANGED');
  if (target === HUB) {
    if (tree.files.some(({path: file}) => !HUB.files.includes(file) && !HUB.directories.some(dir => file.startsWith(dir + '/')))) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
    for (const {path: file} of tree.files) checkRuntimeFile(file, await readFile(path.join(payload, file), 64 * 1024 * 1024));
    await validateHubAddonPayload(payload, tree, pkg, module);
  }
  if (target === GOURMET) await validateGourmetPayload(payload, tree, pkg, module);
  const signed = { schema: 'bonni.standalone-addon/v1', addonId, directory: target.directory,
    version: pkg.version, channel: packageChannel(pkg.version), minimumCoreVersion,
    releaseSequence, createdAt: now().toISOString(), releaseNotes: releaseNotes.trim(), ...tree };
  const input = { schema: ADDON_SIGNING_INPUT_SCHEMA, status: 'awaiting-operator-certification',
    productionSigned: false, privateKeysIncluded: false, moduleKey: target.moduleKey, packageDirectory: 'package', signed };
  const bytes = Buffer.from(JSON.stringify(input, null, 2) + '\n');
  const inputFile = path.join(outputDirectory, ADDON_SIGNING_INPUT_FILE);
  await writeExclusive(inputFile, bytes);
  return { inputFile, inputSha256: sha256(bytes), version: pkg.version, channel: signed.channel,
    moduleKey: target.moduleKey, files: tree.files.length, treeSha256: tree.treeSha256,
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
  const target = resolveTarget(input?.signed?.addonId), addonScope = 'ADDON:' + target.id;
  exact(input, ['schema', 'status', 'productionSigned', 'privateKeysIncluded', 'moduleKey', 'packageDirectory', 'signed'], 'ADDON_PUBLISH_INPUT_INVALID');
  if (input.schema !== ADDON_SIGNING_INPUT_SCHEMA || input.status !== 'awaiting-operator-certification'
    || input.productionSigned !== false || input.privateKeysIncluded !== false || input.packageDirectory !== 'package'
    || input.moduleKey !== target.moduleKey || input.signed?.addonId !== target.id
    || input.signed.directory !== target.directory || input.signed.schema !== 'bonni.standalone-addon/v1') fail('ADDON_PUBLISH_INPUT_INVALID');
  const signed = input.signed;
  exact(signed, ['schema', 'addonId', 'directory', 'version', 'channel', 'minimumCoreVersion',
    'releaseSequence', 'createdAt', 'releaseNotes', 'files', 'treeSha256'], 'ADDON_PUBLISH_INPUT_INVALID');
  versionParts(signed.version); coreVersionParts(signed.minimumCoreVersion); coreVersionParts(coreVersion);
  if (compareCoreVersions(signed.minimumCoreVersion, target.minimumCore) < 0) fail('ADDON_PUBLISH_CORE_TOO_OLD');
  if (compareCoreVersions(coreVersion, signed.minimumCoreVersion) < 0) fail('APP_CORE_TOO_OLD');
  if (target === HUB && coreVersion !== HUB.minimumCore) fail('ADDON_PUBLISH_HUB_CORE_VERSION_UNSUPPORTED');
  if (signed.channel !== packageChannel(signed.version)
    || !Number.isSafeInteger(signed.releaseSequence) || signed.releaseSequence < 1
    || typeof signed.createdAt !== 'string' || !Number.isFinite(Date.parse(signed.createdAt))
    || typeof signed.releaseNotes !== 'string' || !signed.releaseNotes.trim() || Buffer.byteLength(signed.releaseNotes) > 65536) fail('ADDON_PUBLISH_INPUT_INVALID');
  const packageRoot = await plainDirectory(path.join(inputDirectory, 'package'));
  const payload = await plainDirectory(path.join(packageRoot, 'PAYLOAD', 'ADDON', target.directory));
  const tree = await inventory(payload);
  const all = await inventory(packageRoot);
  if (canonical(tree) !== canonical({ files: signed.files, treeSha256: signed.treeSha256 })
    || canonical(all.files.map(f => f.path)) !== canonical(tree.files.map(f => 'PAYLOAD/ADDON/' + target.directory + '/' + f.path))) fail('ADDON_PUBLISH_PAYLOAD_CHANGED');
  const pkg = JSON.parse(await readFile(path.join(payload, 'package.json')));
  const module = JSON.parse(await readFile(path.join(payload, 'module.manifest.json')));
  assertIdentity(pkg, module, target, signed.minimumCoreVersion);
  if (target === HUB) {
    if (tree.files.some(({path: file}) => !HUB.files.includes(file) && !HUB.directories.some(dir => file.startsWith(dir + '/')))) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
    for (const {path: file} of tree.files) checkRuntimeFile(file, await readFile(path.join(payload, file), 64 * 1024 * 1024));
    await validateHubAddonPayload(payload, tree, pkg, module);
  }
  if (target === GOURMET) await validateGourmetPayload(payload, tree, pkg, module);
  if (pkg.version !== signed.version) fail('ADDON_PUBLISH_IDENTITY_MISMATCH');
  const trustBytes = await readFile(trustFile);
  if (sha256(trustBytes) !== expectedTrustSha256) fail('ADDON_PUBLISH_TRUST_CHANGED');
  const trustedKeys = parseAppTrust(trustBytes);
  const unlocked = await unlockBonniKeystore(await privateFile(keyStore), masterPassword);
  try {
    const release = keyForScope(unlocked, 'release-set');
    const addon = keyForScope(unlocked, 'addon:' + target.directory);
    if (release.keyId === addon.keyId) fail('ADDON_PUBLISH_DISTINCT_SIGNERS_REQUIRED');
    const selected = [['RELEASE', release], [addonScope, addon]];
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
    const output = path.join(inputDirectory, addonArchiveFilename(target.id, signed.version));
    await writeExclusive(output, zip);
    const verificationRoot = path.join(inputDirectory, 'verified-package');
    await extractUpdateZip(output, verificationRoot);
    const extracted = await verifyAddon({ root: verificationRoot, trustedKeys, coreVersion, lastSequence: signed.releaseSequence - 1 });
    if (extracted.manifestSha256 !== verified.manifestSha256) fail('ADDON_PUBLISH_ARCHIVE_VERIFY_FAILED');
    return { outputFile: output, sha256: sha256(zip), sizeBytes: zip.length, moduleKey: target.moduleKey,
      version: signed.version, channel: signed.channel, releaseSequence: signed.releaseSequence,
      signaturesVerified: true, extractedArchiveVerified: true, trustEnrolledByThisCommand: false };
  } finally {
    for (const key of unlocked.keys) { key.privateKeyPem = ''; key.privateKey = null; }
  }
}
