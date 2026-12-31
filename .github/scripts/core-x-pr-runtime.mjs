// Internal, unsigned PR checkpoint only. Never accepted as production approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPOSITORY = 'Bonni-Community/Bonni-Core';
export const HEAD_REF = 'release/core-v0.1.24-stueberl';
export const NATIVE_HEAD_REF = 'release/core-v0.1.24-native-20261230';
export const VERSION = '0.1.24';
export const CHECKPOINT_SCHEMA = 'bonni.core-pr-unsigned-runtime-checkpoint/v1';
export const BASE_IMAGES = Object.freeze({ node: 'node:24.24.0-bookworm-slim', postgres: 'postgres:16.14-bookworm' });
const OUT = 'ci-output/pr-runtime';
const UNTRACKED_INPUT_ARGS = Object.freeze(['ls-files', '--others', '-z', '--', ':(top,glob,exclude)ci-output/pr-runtime/**']);
const SHA = /^[a-f0-9]{40}$/u, HASH = /^[a-f0-9]{64}$/u, IMAGE = /^sha256:[a-f0-9]{64}$/u;
const stable = value => JSON.stringify(value, null, 2) + '\n';
const digest = value => createHash('sha256').update(value).digest('hex');
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const git = args => run('git', args);

async function regularBytes(file, max = 32 * 1024 * 1024) {
  const stat = await lstat(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= max);
  const value = await readFile(file); assert.equal(value.length, stat.size); return value;
}
const json = async file => JSON.parse((await regularBytes(file)).toString('utf8'));
async function fileDigest(file) {
  const hash = createHash('sha256'); let size = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk); size += chunk.length; }
  return { size, sha256: hash.digest('hex') };
}
async function outputs(value) {
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT,
    Object.entries(value).map(([key, item]) => `${key}=${item}\n`).join(''), { flag: 'a' });
  console.info(JSON.stringify(value));
}

export function validateSourceEvent(event, env) {
  assert.equal(env.GITHUB_ACTIONS, 'true'); assert.equal(env.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(env.GITHUB_EVENT_NAME, 'pull_request');
  const pr = event.pull_request;
  assert.ok(pr && Number.isSafeInteger(pr.number) && pr.number > 0);
  assert.equal(event.number, pr.number);
  assert.equal(env.GITHUB_REF, `refs/pull/${pr.number}/merge`);
  assert.equal(pr.head.repo.full_name, REPOSITORY); assert.equal(pr.base.repo.full_name, REPOSITORY);
  assert.ok(pr.head.ref === HEAD_REF || pr.head.ref === NATIVE_HEAD_REF, 'Only the two fixed Core release candidates are permitted.');
  assert.equal(pr.base.ref, 'x');
  assert.match(pr.head.sha, SHA); assert.match(pr.base.sha, SHA); assert.match(env.GITHUB_SHA ?? '', SHA);
  assert.match(env.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/u);
  assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/u);
  return { repository: REPOSITORY, pullRequest: pr.number, sourceHeadRef: pr.head.ref,
    sourceHeadCommit: pr.head.sha, baseRef: pr.base.ref, baseCommit: pr.base.sha,
    checkedMergeRef: env.GITHUB_REF, checkedMergeCommit: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT };
}
export function validateGitBinding(binding, observed) {
  assert.equal(observed.checkoutCommit, binding.checkedMergeCommit);
  assert.match(observed.headTree, SHA); assert.match(observed.mergeTree, SHA);
  assert.equal(observed.mergeTree, observed.headTree,
    'PR merge differs from the exact candidate head; no unsigned checkpoint is allowed.');
  assert.deepEqual([...observed.mergeParents].sort(), [binding.baseCommit, binding.sourceHeadCommit].sort());
  return { ...binding, sourceHeadTree: observed.headTree, checkedMergeTree: observed.mergeTree,
    checkedMergeParents: observed.mergeParents };
}
export function assertNoUnexpectedUntracked(runGit = git) {
  // Exclude the exported runtime inside Git before it reaches execFileSync's
  // bounded stdout buffer. Ignored files outside this fixed subtree still count.
  assert.equal(runGit(UNTRACKED_INPUT_ARGS), '', 'Unexpected untracked build input.');
}
async function currentBinding() {
  const event = await json(process.env.GITHUB_EVENT_PATH);
  const binding = validateSourceEvent(event, process.env);
  assert.equal(git(['status', '--porcelain', '--untracked-files=no']), '', 'Tracked source changed after checkout.');
  assertNoUnexpectedUntracked();
  return validateGitBinding(binding, { checkoutCommit: git(['rev-parse', 'HEAD']),
    headTree: git(['rev-parse', `${binding.sourceHeadCommit}^{tree}`]),
    mergeTree: git(['rev-parse', 'HEAD^{tree}']),
    mergeParents: git(['show', '-s', '--format=%P', 'HEAD']).split(' ') });
}
const imageTag = binding => `bonni-core-pr-unsigned:${VERSION}-${binding.sourceHeadCommit}-${binding.runId}-${binding.runAttempt}`;
const artifactName = binding => `bonni-core-x-pr-${binding.pullRequest}-UNSIGNED-runtime-${binding.sourceHeadCommit}-${binding.checkedMergeCommit}-r${binding.runAttempt}`;
async function assertSavedBinding() {
  const binding = await currentBinding(); assert.deepEqual(await json(join(OUT, 'source-binding.json')), binding); return binding;
}
async function source() {
  const binding = await currentBinding();
  assert.equal((await json('package.json')).version, VERSION);
  await mkdir(OUT, { recursive: true }); await writeFile(join(OUT, 'source-binding.json'), stable(binding));
  await outputs({ unsigned_image: imageTag(binding), artifact_name: artifactName(binding) });
}

export function selectOfficialImage(component, inspection) {
  assert.ok(Object.hasOwn(BASE_IMAGES, component));
  assert.equal(inspection.Os, 'linux'); assert.equal(inspection.Architecture, 'amd64'); assert.match(inspection.Id, IMAGE);
  const repository = component === 'node' ? 'node' : 'postgres';
  const references = (inspection.RepoDigests || []).filter(reference =>
    new RegExp('^(?:docker\\.io/library/)?' + repository + '@sha256:[a-f0-9]{64}$', 'u').test(reference));
  assert.equal(references.length, 1, 'Expected exactly one official immutable image reference.');
  return { tag: BASE_IMAGES[component], reference: references[0], imageId: inspection.Id };
}
async function images() {
  await assertSavedBinding(); const resolved = {};
  for (const [component, tag] of Object.entries(BASE_IMAGES)) {
    execFileSync('docker', ['pull', '--platform=linux/amd64', tag], { stdio: 'inherit' });
    const inspection = JSON.parse(run('docker', ['image', 'inspect', tag]));
    assert.equal(inspection.length, 1); resolved[component] = selectOfficialImage(component, inspection[0]);
  }
  await writeFile(join(OUT, 'base-images.json'), stable(resolved));
  await outputs({ node_image: resolved.node.reference, postgres_image: resolved.postgres.reference });
}
export function assertUnsignedRejection(result) {
  assert.equal(result.error, undefined); assert.equal(result.signal, null); assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), ''); assert.equal(result.stderr.trim(), 'INTEGRITY_MANIFEST_MISSING',
    'The normal verifier must reject specifically the absent release signature.');
}
export function buildCheckpoint({ binding, resolved, unsignedImageId, inventory, archive, dockerfileSha256, lockfileSha256 }) {
  assert.match(unsignedImageId, IMAGE); assert.match(inventory.sha256, HASH);
  assert.ok(Number.isSafeInteger(inventory.protectedFiles) && inventory.protectedFiles > 0);
  assert.match(archive.sha256, HASH); assert.ok(Number.isSafeInteger(archive.size) && archive.size > 0);
  assert.match(dockerfileSha256, HASH); assert.match(lockfileSha256, HASH);
  return { schema: CHECKPOINT_SCHEMA, purpose: 'internal-pr-unsigned-checkpoint-only', version: VERSION,
    workflow: '.github/workflows/core-x-pr-check.yml', binding, platform: 'linux/amd64',
    baseImages: resolved, unsignedImageId, dockerfileSha256, lockfileSha256,
    runtimeArchive: { name: 'runtime.tar.gz', ...archive }, inventory: { name: 'INVENTORY.json', ...inventory },
    unsignedVerificationRejectedMissingManifest: true, runtimeInventoryVerified: true,
    productionApprovalInput: false, productionSigned: false, productionDeployed: false, keysCreated: false };
}
async function checkpoint() {
  const binding = await assertSavedBinding(), resolved = await json(join(OUT, 'base-images.json'));
  for (const component of Object.keys(BASE_IMAGES)) {
    assert.equal(resolved[component].tag, BASE_IMAGES[component]);
    const inspection = JSON.parse(run('docker', ['image', 'inspect', resolved[component].reference]));
    assert.equal(inspection.length, 1); assert.deepEqual(selectOfficialImage(component, inspection[0]), resolved[component]);
  }
  const tag = imageTag(binding), inspection = JSON.parse(run('docker', ['image', 'inspect', tag]));
  assert.equal(inspection.length, 1); assert.equal(inspection[0].Os, 'linux'); assert.equal(inspection[0].Architecture, 'amd64');
  const unsignedImageId = inspection[0].Id; assert.match(unsignedImageId, IMAGE);
  const rejected = spawnSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--entrypoint', 'node', tag, 'tools/core-integrity.ts', 'verify'],
    { encoding: 'utf8', timeout: 120000 });
  assertUnsignedRejection(rejected);
  const runtime = resolve(OUT, 'runtime'), target = resolve(OUT, 'checkpoint');
  await mkdir(runtime, { recursive: true }); await mkdir(target, { recursive: true });
  const container = run('docker', ['create', tag]); assert.match(container, /^[a-f0-9]{64}$/u);
  try { execFileSync('docker', ['cp', `${container}:/opt/bonni/core/.`, runtime], { stdio: 'inherit' }); }
  finally { execFileSync('docker', ['rm', container], { stdio: 'ignore' }); }
  assert.equal(await access(join(runtime, 'CORE-INTEGRITY.json')).then(() => true, () => false), false);
  const engine = await import(pathToFileURL(join(runtime, 'apps/backend/dist/system/integrity/core-integrity.js')).href);
  const pending = await regularBytes(join(runtime, 'CORE-INTEGRITY.pending.json'));
  const observed = engine.buildCoreIntegrityPayload(runtime);
  assert.equal(pending.toString('utf8'), stable(observed), 'Exported runtime inventory changed.');
  assert.equal(observed.version, VERSION); assert.equal(observed.platform, 'linux'); assert.equal(observed.arch, 'x64'); assert.equal(observed.nodeMajor, 24);
  await copyFile(join(runtime, 'CORE-INTEGRITY.pending.json'), join(target, 'INVENTORY.json'));
  await writeFile(join(target, 'UNSIGNED-VERIFY.log'), rejected.stderr);
  execFileSync('tar', ['-C', resolve(OUT), '-czf', join(target, 'runtime.tar.gz'), 'runtime']);
  assert.deepEqual(await assertSavedBinding(), binding);
  const receipt = buildCheckpoint({ binding, resolved, unsignedImageId,
    inventory: { sha256: digest(pending), protectedFiles: observed.files.length },
    archive: await fileDigest(join(target, 'runtime.tar.gz')),
    dockerfileSha256: digest(await regularBytes('deploy/core-x/Dockerfile')),
    lockfileSha256: digest(await regularBytes('package-lock.json')) });
  await writeFile(join(target, 'CHECKPOINT.json'), stable(receipt));
  await writeFile(join(target, 'README.txt'),
    'INTERNAL PR CHECKPOINT — UNSIGNED — NOT AN INSTALLATION RELEASE\n\n'
    + 'The exact PR head and identical merge tree are recorded in CHECKPOINT.json.\n'
    + 'The normal unmodified Dockerfile built only its unsigned target.\n'
    + 'Its normal verifier rejected INTEGRITY_MANIFEST_MISSING with no network and read-only filesystem.\n'
    + 'Runtime and complete protected-file inventory are exported for internal inspection.\n'
    + 'No keys, signatures, installer approval, production PREPARED metadata or deployment are supplied.\n'
    + 'The production release workflow does not accept this checkpoint as approval or signing input.\n');
  const sums = [];
  for (const name of ['runtime.tar.gz', 'INVENTORY.json', 'UNSIGNED-VERIFY.log', 'CHECKPOINT.json', 'README.txt'])
    sums.push(`${(await fileDigest(join(target, name))).sha256}  ${name}\n`);
  await writeFile(join(target, 'SHA256SUMS.txt'), sums.join(''));
  console.info(stable({ checkpoint: join(target, 'CHECKPOINT.json'), sourceHead: binding.sourceHeadCommit,
    mergeTree: binding.checkedMergeTree, protectedFiles: observed.files.length, productionApprovalInput: false }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2); assert.equal(args.length, 0);
  if (command === 'source') await source();
  else if (command === 'images') await images();
  else if (command === 'checkpoint') await checkpoint();
  else throw new Error('Usage: core-x-pr-runtime.mjs source|images|checkpoint');
}

