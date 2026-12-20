// Two-phase release transport. Private release keys never enter this workflow.
import assert from 'node:assert/strict';
import { createHash, createPublicKey } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, mkdir, lstat, copyFile, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const VERSION = '0.1.23';
export const REPOSITORY = 'Bonni-Community/Bonni-Core';
export const WORKFLOW = '.github/workflows/core-x-container.yml';
export const TRUST_SOURCE = 'apps/backend/src/system/integrity/core-integrity-trust.ts';
export const TRUST_SHA256 = '2360ac0fa81d449ac77904a10e00a729de2aa5ad80198b51e130ca0eb3e7dc60';
export const SIGNER = 'bonni-release-set-01';
export const SIGNER_FINGERPRINT = '4e59e71e429d2ddd98a285a464b354ada18ca710420221613b92bd83db3f87bd';
export const APPROVAL_FILE = '.release/core-x/approval.json';
export const SIGNATURE_FILE = '.release/core-x/CORE-INTEGRITY.json';
export const OUT = 'ci-core';
const HASH = /^[a-f0-9]{64}$/u;
const SHA = /^[a-f0-9]{40}$/u;
const NUMBER = /^[1-9][0-9]*$/u;
const IMAGE = /^sha256:[a-f0-9]{64}$/u;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const stableJson = value => JSON.stringify(value, null, 2) + '\n';
const exact = (value, names) => {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), [...names].sort());
};
async function bytes(file, max = 32 * 1024 * 1024) {
  const stat = await lstat(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= max, 'Unsafe public release input: ' + file);
  const value = await readFile(file);
  assert.equal(value.length, stat.size);
  return value;
}
const json = async file => JSON.parse((await bytes(file)).toString('utf8'));
export async function fileDigest(file) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk); size += chunk.length; }
  return { size, sha256: hash.digest('hex') };
}
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', ...options }).trim();
async function outputs(value) {
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT,
    Object.entries(value).map(([key, item]) => `${key}=${item}\n`).join(''), { flag: 'a' });
  console.info(JSON.stringify(value));
}
export function artifactNames(commit, attempt) {
  assert.match(commit, SHA); assert.match(attempt, NUMBER);
  return { signing: `bonni-core-signing-${VERSION}-${commit}-r${attempt}`,
    image: `bonni-core-unsigned-image-${VERSION}-${commit}-r${attempt}` };
}
export function validateApproval(value) {
  exact(value, ['schema', 'version', 'preparedRunId', 'preparedRunAttempt', 'preparedCommit',
    'preparedMetadataSha256', 'signedManifestSha256']);
  assert.equal(value.schema, 'bonni.core-runtime-approval/v1');
  assert.equal(value.version, VERSION);
  assert.match(value.preparedRunId, NUMBER); assert.match(value.preparedRunAttempt, NUMBER);
  assert.match(value.preparedCommit, SHA);
  assert.match(value.preparedMetadataSha256, HASH); assert.match(value.signedManifestSha256, HASH);
  return value;
}
export function validatePrepared(value) {
  exact(value, ['schema', 'version', 'repository', 'workflow', 'sourceCommit', 'runId', 'runAttempt',
    'platform', 'arch', 'nodeMajor', 'signerKeyId', 'signerFingerprintSha256', 'trustSourceSha256',
    'unsignedImageId', 'images', 'pendingManifestSha256', 'protectedFiles', 'runtimeArchive',
    'imageArchive', 'artifactNames', 'productionSigned', 'productionDeployed']);
  assert.equal(value.schema, 'bonni.core-prepared-runtime/v1'); assert.equal(value.version, VERSION);
  assert.equal(value.repository, REPOSITORY); assert.equal(value.workflow, WORKFLOW);
  assert.match(value.sourceCommit, SHA); assert.match(value.runId, NUMBER); assert.match(value.runAttempt, NUMBER);
  assert.equal(value.platform, 'linux'); assert.equal(value.arch, 'x64'); assert.equal(value.nodeMajor, 24);
  assert.equal(value.signerKeyId, SIGNER); assert.equal(value.signerFingerprintSha256, SIGNER_FINGERPRINT);
  assert.equal(value.trustSourceSha256, TRUST_SHA256); assert.match(value.unsignedImageId, IMAGE);
  assert.match(value.pendingManifestSha256, HASH); assert.ok(Number.isSafeInteger(value.protectedFiles) && value.protectedFiles > 0);
  assert.deepEqual(value.artifactNames, artifactNames(value.sourceCommit, value.runAttempt));
  exact(value.images, ['node', 'database', 'proxy']);
  for (const [component, reference] of Object.entries(value.images)) {
    const repository = { node: 'node', database: 'postgres', proxy: 'nginx' }[component];
    assert.match(reference, new RegExp('^(?:docker\\.io/library/)?' + repository + '@sha256:[a-f0-9]{64}$', 'u'));
  }
  for (const [field, name] of [['runtimeArchive', 'runtime.tar.gz'], ['imageArchive', 'unsigned-image.tar.gz']]) {
    exact(value[field], ['name', 'size', 'sha256']); assert.equal(value[field].name, name);
    assert.ok(Number.isSafeInteger(value[field].size) && value[field].size > 0);
    assert.match(value[field].sha256, HASH);
  }
  assert.equal(value.productionSigned, false); assert.equal(value.productionDeployed, false);
  return value;
}
export function validateSignatureBinding(manifest, rawBytes, prepared) {
  exact(manifest, ['payload', 'keyId', 'signature']); assert.equal(manifest.keyId, SIGNER);
  assert.equal(manifest.payload.version, VERSION); assert.equal(manifest.payload.platform, 'linux');
  assert.equal(manifest.payload.arch, 'x64'); assert.equal(manifest.payload.nodeMajor, 24);
  assert.match(manifest.signature, /^[A-Za-z0-9+/]{86}==$/u);
  assert.equal(sha256(stableJson(manifest.payload)), prepared.pendingManifestSha256,
    'Signed payload differs from the exact prepared inventory.');
  // Cryptographic and full-filesystem verification still runs in the unchanged
  // original image, using its pinned verifier, before any finished image exists.
  return sha256(rawBytes);
}
function context() {
  const e = process.env;
  assert.equal(e.GITHUB_ACTIONS, 'true'); assert.equal(e.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(e.GITHUB_REF, 'refs/heads/x'); assert.match(e.GITHUB_SHA ?? '', SHA);
  assert.match(e.GITHUB_RUN_ID ?? '', NUMBER); assert.match(e.GITHUB_RUN_ATTEMPT ?? '', NUMBER);
  return { commit: e.GITHUB_SHA, runId: e.GITHUB_RUN_ID, attempt: e.GITHUB_RUN_ATTEMPT };
}
async function assertPinnedSource() {
  assert.equal(sha256(await bytes(TRUST_SOURCE)), TRUST_SHA256, 'The compiled-in release trust must remain unchanged.');
  assert.equal((await json('package.json')).version, VERSION);
}
async function plan() {
  context(); await assertPinnedSource();
  const approvalExists = await access(APPROVAL_FILE).then(() => true, () => false);
  const signatureExists = await access(SIGNATURE_FILE).then(() => true, () => false);
  assert.equal(approvalExists, signatureExists, 'Approval and signed manifest must be supplied together.');
  const requested = process.env.REQUESTED_PHASE || 'auto';
  assert.ok(['auto', 'prepare', 'finish'].includes(requested));
  const phase = requested === 'auto' ? (approvalExists ? 'finish' : 'prepare') : requested;
  if (phase === 'prepare') {
    assert.ok(!approvalExists, 'A prior public approval must be removed before preparing another runtime.');
    await outputs({ phase, prepared_run_id: '', prepared_run_attempt: '', prepared_commit: '', image_artifact: '' });
  } else {
    assert.ok(approvalExists, 'An existing-key signed runtime manifest and approval are required.');
    const approval = validateApproval(await json(APPROVAL_FILE));
    assert.equal(sha256(await bytes(SIGNATURE_FILE)), approval.signedManifestSha256);
    await outputs({ phase, prepared_run_id: approval.preparedRunId,
      prepared_run_attempt: approval.preparedRunAttempt, prepared_commit: approval.preparedCommit,
      image_artifact: artifactNames(approval.preparedCommit, approval.preparedRunAttempt).image });
  }
}
async function resolveImages() {
  context();
  const images = {};
  for (const [component, tag, repository] of [
    ['node', 'node:24.24.0-bookworm-slim', 'node'],
    ['database', 'postgres:16.14-bookworm', 'postgres'],
    ['proxy', 'nginx:stable-bookworm', 'nginx'],
  ]) {
    execFileSync('docker', ['pull', '--platform=linux/amd64', tag], { stdio: 'inherit' });
    const refs = JSON.parse(run('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', tag]));
    const found = refs.find(ref => new RegExp('^(?:docker\\.io/library/)?' + repository + '@sha256:[a-f0-9]{64}$', 'u').test(ref));
    assert.ok(found, 'Official image did not resolve to an immutable digest: ' + tag); images[component] = found;
  }
  await mkdir(OUT, { recursive: true }); await writeFile(join(OUT, 'base-images.json'), stableJson(images));
  await outputs({ node_image: images.node, database_image: images.database, proxy_image: images.proxy });
}
async function recordPrepared() {
  const c = context(); await assertPinnedSource();
  assert.equal(run('git', ['rev-parse', 'HEAD']), c.commit);
  const runtime = resolve(OUT, 'runtime');
  assert.equal(sha256(await bytes(join(runtime, TRUST_SOURCE))), TRUST_SHA256);
  const trust = await import(pathToFileURL(join(runtime, 'apps/backend/dist/system/integrity/core-integrity-trust.js')).href);
  assert.deepEqual(Object.keys(trust.CORE_INTEGRITY_TRUSTED_KEYS), [SIGNER]);
  const key = createPublicKey(trust.CORE_INTEGRITY_TRUSTED_KEYS[SIGNER]);
  assert.equal(sha256(key.export({ type: 'spki', format: 'der' })), SIGNER_FINGERPRINT);
  const engine = await import(pathToFileURL(join(runtime, 'apps/backend/dist/system/integrity/core-integrity.js')).href);
  const pending = await bytes(join(runtime, 'CORE-INTEGRITY.pending.json'));
  assert.equal(pending.toString('utf8'), stableJson(engine.buildCoreIntegrityPayload(runtime)),
    'Exporting the final runtime changed its prepared inventory.');
  const imageId = run('docker', ['image', 'inspect', '--format', '{{.Id}}', `bonni-core-unsigned:${VERSION}-${c.commit}`]);
  assert.match(imageId, IMAGE);
  const runtimeArchive = { name: 'runtime.tar.gz', ...await fileDigest(join(OUT, 'signing/runtime.tar.gz')) };
  const imageArchive = { name: 'unsigned-image.tar.gz', ...await fileDigest(join(OUT, 'image/unsigned-image.tar.gz')) };
  const prepared = validatePrepared({ schema: 'bonni.core-prepared-runtime/v1', version: VERSION,
    repository: REPOSITORY, workflow: WORKFLOW, sourceCommit: c.commit, runId: c.runId, runAttempt: c.attempt,
    platform: 'linux', arch: 'x64', nodeMajor: 24, signerKeyId: SIGNER,
    signerFingerprintSha256: SIGNER_FINGERPRINT, trustSourceSha256: TRUST_SHA256,
    unsignedImageId: imageId, images: await json(join(OUT, 'base-images.json')),
    pendingManifestSha256: sha256(pending), protectedFiles: JSON.parse(pending).files.length,
    runtimeArchive, imageArchive, artifactNames: artifactNames(c.commit, c.attempt),
    productionSigned: false, productionDeployed: false });
  for (const directory of ['signing', 'image']) await writeFile(join(OUT, directory, 'PREPARED.json'), stableJson(prepared));
  await writeFile(join(OUT, 'signing/CORE-INTEGRITY.pending.json'), pending);
  const metadataHash = sha256(stableJson(prepared));
  for (const [directory, archive] of [['signing', runtimeArchive], ['image', imageArchive]]) {
    await writeFile(join(OUT, directory, 'SHA256SUMS.txt'), `${archive.sha256}  ${archive.name}\n${metadataHash}  PREPARED.json\n`);
  }
  await writeFile(join(OUT, 'signing/SIGNIEREN.md'),
    `# Bonni Core v${VERSION} · vorhandene Release-Signatur\n\n`
    + `Quellcommit: ${c.commit}. SHA-256 PREPARED.json: ${metadataHash}.\n\n`
    + 'Prüfsummen kontrollieren und runtime.tar.gz in einem eigenen Ordner unter Linux entpacken. '
    + 'Node.js 24 verwenden. Weder npm ci noch einen erneuten Build ausführen. '
    + 'Im entpackten runtime-Ordner den vorhandenen externen Keystore verwenden:\n\n'
    + '```bash\nnpm run integrity:sign -- --keystore /PFAD/ZUM/VORHANDENEN/bonni.private.json --password-stdin --key-id bonni-release-set-01\nnpm run integrity:verify\n```\n\n'
    + `Der vorhandene öffentliche Release-Fingerabdruck muss ${SIGNER_FINGERPRINT} sein. `
    + 'Keine Ersatzschlüssel anlegen und den eingebauten Prüfschlüssel nicht ändern. '
    + 'Nur die entstandene öffentliche CORE-INTEGRITY.json zurückgeben. Keystore und Passwort bleiben lokal.\n');
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,
    `## Bonni Core v${VERSION}: finale Runtime vorbereitet\n\n`
    + 'Bau und Vorprüfung abgeschlossen. Das Signierartefakt enthält die exakte Linux-x64-/Node-24-Runtime. '
    + 'Der Produktionsstart bleibt ohne vorhandene Release-Signatur gesperrt.\n\n'
    + `Artefakt: \`${prepared.artifactNames.signing}\`. Geschützte Einträge: ${prepared.protectedFiles}.\n`, { flag: 'a' });
  await outputs({ signing_artifact: prepared.artifactNames.signing, image_artifact: prepared.artifactNames.image,
    prepared_metadata_sha256: metadataHash, protected_files: prepared.protectedFiles });
}
async function api(path) {
  assert.ok(process.env.GH_TOKEN);
  const response = await fetch('https://api.github.com/repos/' + REPOSITORY + path, {
    headers: { authorization: 'Bearer ' + process.env.GH_TOKEN, accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error('GitHub read returned HTTP ' + response.status);
  return response.json();
}
async function verifyPrepared() {
  context(); await assertPinnedSource();
  const approval = validateApproval(await json(APPROVAL_FILE));
  const rawPrepared = await bytes(join(OUT, 'image/PREPARED.json'));
  assert.equal(sha256(rawPrepared), approval.preparedMetadataSha256);
  const prepared = validatePrepared(JSON.parse(rawPrepared));
  assert.equal(prepared.sourceCommit, approval.preparedCommit);
  assert.equal(prepared.runId, approval.preparedRunId); assert.equal(prepared.runAttempt, approval.preparedRunAttempt);
  const previous = await api(`/actions/runs/${approval.preparedRunId}/attempts/${approval.preparedRunAttempt}`);
  assert.equal(previous.status, 'completed'); assert.equal(previous.conclusion, 'success');
  assert.equal(previous.path, WORKFLOW); assert.equal(previous.head_sha, approval.preparedCommit);
  assert.equal(previous.head_branch, 'x'); assert.equal(String(previous.run_attempt), approval.preparedRunAttempt);
  assert.equal(previous.repository.full_name, REPOSITORY);
  const changed = run('git', ['diff', '--no-renames', '--name-only', approval.preparedCommit, 'HEAD']).split('\n').filter(Boolean);
  assert.ok(changed.every(path => [APPROVAL_FILE, SIGNATURE_FILE].includes(path)),
    'Source changed after preparation; prepare and approve a new exact runtime.');
  assert.deepEqual(await fileDigest(join(OUT, 'image/unsigned-image.tar.gz')),
    { size: prepared.imageArchive.size, sha256: prepared.imageArchive.sha256 });
  const signature = await bytes(SIGNATURE_FILE);
  assert.equal(sha256(signature), approval.signedManifestSha256);
  validateSignatureBinding(JSON.parse(signature), signature, prepared);
  await mkdir(join(OUT, 'signed-context'), { recursive: true });
  await writeFile(join(OUT, 'signed-context/CORE-INTEGRITY.json'), signature);
  await outputs({ unsigned_image_id: prepared.unsignedImageId,
    database_image: prepared.images.database, proxy_image: prepared.images.proxy,
    node_image: prepared.images.node, source_commit: prepared.sourceCommit });
}
async function loadedImage() {
  context();
  const prepared = validatePrepared(await json(join(OUT, 'image/PREPARED.json')));
  assert.equal(run('docker', ['image', 'inspect', '--format', '{{.Id}}', prepared.unsignedImageId]), prepared.unsignedImageId);
  const name = `bonni-core-unsigned:${VERSION}-${prepared.sourceCommit}`;
  run('docker', ['tag', prepared.unsignedImageId, name]);
  await outputs({ unsigned_image: name });
}
async function approval(preparedFile, signatureFile) {
  assert.ok(preparedFile && signatureFile, 'Both public prepared metadata and signed manifest are required.');
  await assertPinnedSource();
  const preparedBytes = await bytes(preparedFile);
  const prepared = validatePrepared(JSON.parse(preparedBytes));
  const signature = await bytes(signatureFile);
  const signatureHash = validateSignatureBinding(JSON.parse(signature), signature, prepared);
  const value = validateApproval({ schema: 'bonni.core-runtime-approval/v1', version: VERSION,
    preparedRunId: prepared.runId, preparedRunAttempt: prepared.runAttempt,
    preparedCommit: prepared.sourceCommit, preparedMetadataSha256: sha256(preparedBytes), signedManifestSha256: signatureHash });
  await mkdir('.release/core-x', { recursive: true });
  assert.ok(!await access(APPROVAL_FILE).then(() => true, () => false), 'Approval already exists; inspect it before replacement.');
  assert.ok(!await access(SIGNATURE_FILE).then(() => true, () => false), 'Signed manifest already exists; inspect it before replacement.');
  await writeFile(SIGNATURE_FILE, signature, { flag: 'wx', mode: 0o644 });
  await writeFile(APPROVAL_FILE, stableJson(value), { flag: 'wx', mode: 0o644 });
  console.info(JSON.stringify({ approvalFile: APPROVAL_FILE, signedManifest: SIGNATURE_FILE,
    preparedCommit: prepared.sourceCommit, cryptographicVerificationRequiredInOriginalImage: true }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'plan' && !args.length) await plan();
  else if (command === 'resolve-images' && !args.length) await resolveImages();
  else if (command === 'record-prepared' && !args.length) await recordPrepared();
  else if (command === 'verify-prepared' && !args.length) await verifyPrepared();
  else if (command === 'loaded-image' && !args.length) await loadedImage();
  else if (command === 'approval' && args.length === 2) await approval(...args);
  else throw new Error('Usage: core-x-container.mjs plan|resolve-images|record-prepared|verify-prepared|loaded-image|approval <PREPARED.json> <CORE-INTEGRITY.json>');
}
