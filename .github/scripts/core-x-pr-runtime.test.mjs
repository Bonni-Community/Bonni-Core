import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateSourceEvent, validateGitBinding, selectOfficialImage, assertUnsignedRejection,
  assertNoUnexpectedUntracked, buildCheckpoint, BASE_IMAGES, CHECKPOINT_SCHEMA, REPOSITORY, HEAD_REF, NATIVE_HEAD_REF } from './core-x-pr-runtime.mjs';
import { validatePrepared } from './core-x-container.mjs';

const head = 'a'.repeat(40), base = 'b'.repeat(40), merge = 'c'.repeat(40), tree = 'd'.repeat(40), hash = 'e'.repeat(64);
const event = () => ({ number: 1, pull_request: { number: 1,
  head: { ref: HEAD_REF, sha: head, repo: { full_name: REPOSITORY } },
  base: { ref: 'x', sha: base, repo: { full_name: REPOSITORY } } } });
const env = () => ({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPOSITORY, GITHUB_EVENT_NAME: 'pull_request',
  GITHUB_REF: 'refs/pull/1/merge', GITHUB_SHA: merge, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' });
const observed = () => ({ checkoutCommit: merge, headTree: tree, mergeTree: tree, mergeParents: [base, head] });

test('the fixed native release candidate retains all original PR and merge bindings', () => {
  const native = event(); native.pull_request.head.ref = NATIVE_HEAD_REF;
  const binding = validateSourceEvent(native, env());
  assert.equal(binding.sourceHeadRef, NATIVE_HEAD_REF);
  assert.equal(validateGitBinding(binding, observed()).sourceHeadCommit, head);
  native.pull_request.head.repo.full_name = 'another/repo';
  assert.throws(() => validateSourceEvent(native, env()));
});

test('source binding accepts only the fixed same-repository PR and actual merge checkout', () => {
  const binding = validateSourceEvent(event(), env());
  assert.equal(binding.sourceHeadCommit, head); assert.equal(binding.checkedMergeCommit, merge);
  assert.deepEqual(validateGitBinding(binding, observed()), { ...binding, sourceHeadTree: tree,
    checkedMergeTree: tree, checkedMergeParents: [base, head] });
  for (const change of [{ GITHUB_ACTIONS: 'false' }, { GITHUB_REPOSITORY: 'another/repo' },
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_EVENT_NAME: 'pull_request_target' }, { GITHUB_REF: 'refs/heads/x' },
    { GITHUB_REF: 'refs/pull/2/merge' }, { GITHUB_SHA: 'not-a-commit' },
    { GITHUB_RUN_ID: '0' }, { GITHUB_RUN_ATTEMPT: '../1' }]) {
    assert.throws(() => validateSourceEvent(event(), { ...env(), ...change }), JSON.stringify(change));
  }
  for (const change of [e => { e.pull_request.head.repo.full_name = 'fork/repo'; },
    e => { e.pull_request.base.repo.full_name = 'another/repo'; },
    e => { e.pull_request.head.ref = 'release/core-v0.1.24-other'; },
    e => { e.pull_request.base.ref = 'main'; }, e => { e.number = 2; },
    e => { e.pull_request.head.sha = '../head'; }]) {
    const e = event(); change(e); assert.throws(() => validateSourceEvent(e, env()));
  }
});

test('different merge trees, checkout commits or merge parents are rejected', () => {
  const binding = validateSourceEvent(event(), env());
  for (const change of [{ mergeTree: 'f'.repeat(40) }, { checkoutCommit: head },
    { headTree: 'invalid' }, { mergeParents: [head] }, { mergeParents: [head, head] },
    { mergeParents: [base, 'f'.repeat(40)] }]) {
    assert.throws(() => validateGitBinding(binding, { ...observed(), ...change }), JSON.stringify(change));
  }
});

test('Git excludes a runtime path list larger than the default stdout buffer and still rejects ignored foreign bytes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bonni-pr-untracked-'));
  const readGit = args => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  try {
    readGit(['init', '--quiet']);
    const runtime = join(directory, 'ci-output/pr-runtime', ...Array(7).fill('runtime-part-'.padEnd(180, 'x')));
    mkdirSync(runtime, { recursive: true });
    for (let i = 0; i < 1024; i++) writeFileSync(join(runtime, `entry-${i}.txt`), '');
    const control = execFileSync('git', ['ls-files', '--others'],
      { cwd: directory, maxBuffer: 4 * 1024 * 1024 });
    assert.ok(control.length > 1024 * 1024, 'Control runtime must exceed the original default buffer.');
    assertNoUnexpectedUntracked(readGit);
    appendFileSync(join(directory, '.git/info/exclude'), '\nforeign-ignored.bin\n');
    writeFileSync(join(directory, 'foreign-ignored.bin'), 'foreign bytes');
    assert.throws(() => assertNoUnexpectedUntracked(readGit), /Unexpected untracked build input/u);
    rmSync(join(directory, 'foreign-ignored.bin'));
    writeFileSync(join(directory, ' '), 'foreign bytes');
    assert.throws(() => assertNoUnexpectedUntracked(readGit), /Unexpected untracked build input/u);
    rmSync(join(directory, ' '));
    const sibling = join(directory, 'ci-output/pr-runtime-other'); mkdirSync(sibling);
    writeFileSync(join(sibling, 'foreign.txt'), 'foreign bytes');
    assert.throws(() => assertNoUnexpectedUntracked(readGit), /Unexpected untracked build input/u);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('only the unchanged Dockerfile Node24.24 and PostgreSQL16.14 official AMD64 digests are recorded', () => {
  const dockerfile = readFileSync(new URL('../../deploy/core-x/Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, new RegExp('^ARG NODE_IMAGE=' + BASE_IMAGES.node.replaceAll('.', '\\.') + '$', 'mu'));
  assert.match(dockerfile, new RegExp('^ARG POSTGRES_IMAGE=' + BASE_IMAGES.postgres.replaceAll('.', '\\.') + '$', 'mu'));
  for (const component of ['node', 'postgres']) {
    const inspection = { Os: 'linux', Architecture: 'amd64', Id: 'sha256:' + hash,
      RepoDigests: [component + '@sha256:' + hash] };
    assert.deepEqual(selectOfficialImage(component, inspection), { tag: BASE_IMAGES[component],
      reference: component + '@sha256:' + hash, imageId: 'sha256:' + hash });
    for (const change of [{ Os: 'windows' }, { Architecture: 'arm64' }, { Id: 'mutable:tag' },
      { RepoDigests: [component + ':latest'] }, { RepoDigests: ['foreign/' + component + '@sha256:' + hash] },
      { RepoDigests: [] }, { RepoDigests: [component + '@sha256:' + hash, component + '@sha256:' + 'f'.repeat(64)] }]) {
      assert.throws(() => selectOfficialImage(component, { ...inspection, ...change }), JSON.stringify(change));
    }
  }
  assert.throws(() => selectOfficialImage('nginx', {}));
});

test('unsigned proof accepts only the normal missing-manifest verifier rejection', () => {
  const rejection = { status: 1, signal: null, stdout: '', stderr: 'INTEGRITY_MANIFEST_MISSING\n' };
  assertUnsignedRejection(rejection);
  for (const change of [{ status: 0 }, { status: 125 }, { signal: 'SIGTERM' }, { error: new Error('docker failed') },
    { stdout: 'verified' }, { stderr: 'INTEGRITY_SIGNATURE_INVALID\n' }, { stderr: 'network unavailable' }]) {
    assert.throws(() => assertUnsignedRejection({ ...rejection, ...change }));
  }
});

test('internal checkpoint is explicitly unsigned and incompatible with production PREPARED approval input', () => {
  const binding = validateGitBinding(validateSourceEvent(event(), env()), observed());
  const receipt = buildCheckpoint({ binding, resolved: {}, unsignedImageId: 'sha256:' + hash,
    inventory: { sha256: hash, protectedFiles: 12 }, archive: { sha256: hash, size: 456 },
    dockerfileSha256: hash, lockfileSha256: hash });
  assert.equal(receipt.schema, CHECKPOINT_SCHEMA);
  assert.equal(receipt.purpose, 'internal-pr-unsigned-checkpoint-only');
  for (const flag of ['productionApprovalInput', 'productionSigned', 'productionDeployed', 'keysCreated']) assert.equal(receipt[flag], false);
  assert.throws(() => validatePrepared(receipt));
  assert.equal(Object.hasOwn(receipt, 'signature'), false);
  assert.equal(Object.hasOwn(receipt, 'preparedRunId'), false);
});

const workflow = readFileSync(new URL('../workflows/core-x-pr-check.yml', import.meta.url), 'utf8');
const checkpointJob = workflow.slice(workflow.indexOf('\n  unsigned_runtime_checkpoint:'));
function allowed(state) {
  const lines = checkpointJob.split('\n'), start = lines.indexOf('    if: >-') + 1;
  assert.ok(start > 0);
  const body = [];
  for (let i = start; i < lines.length && lines[i].startsWith('      '); i++) body.push(lines[i].trim());
  return runInNewContext(body.join(' '), state, { timeout: 100 });
}
const state = () => ({ needs: { verify: { result: 'success' } },
  github: { repository: REPOSITORY, event_name: 'pull_request', event: event() } });

test('actual checkpoint job requires full verification, the same repository and exact release PR branch', () => {
  assert.equal(allowed(state()), true);
  for (const change of [s => { s.needs.verify.result = 'failure'; }, s => { s.needs.verify.result = 'skipped'; },
    s => { s.needs.verify.result = 'cancelled'; }, s => { s.github.repository = 'another/repo'; },
    s => { s.github.event_name = 'pull_request_target'; }, s => { s.github.event_name = 'workflow_dispatch'; },
    s => { s.github.event.pull_request.head.repo.full_name = 'fork/repo'; },
    s => { s.github.event.pull_request.base.repo.full_name = 'another/repo'; },
    s => { s.github.event.pull_request.base.ref = 'main'; },
    s => { s.github.event.pull_request.head.ref = 'another'; }]) {
    const s = state(); change(s); assert.equal(allowed(s), false);
  }
  assert.match(checkpointJob, /permissions:\n      contents: read/u);
  assert.match(checkpointJob, /ref: \$\{\{ github\.sha \}\}\n          fetch-depth: 2\n          persist-credentials: false/u);
  assert.match(checkpointJob, /docker build --platform linux\/amd64 --target unsigned/u);
  assert.match(checkpointJob, /--file deploy\/core-x\/Dockerfile/u);
  assert.match(checkpointJob, /path: ci-output\/pr-runtime\/checkpoint\//u);
  assert.doesNotMatch(checkpointJob, /GH_TOKEN|GITHUB_TOKEN|BUILD_SIGNING_BUNDLE|secrets\.|secrets\[|contents: write|packages: write/u);
  assert.doesNotMatch(checkpointJob, /GITHUB_(?:REF|EVENT_NAME|ACTIONS|REPOSITORY):/u);
  assert.doesNotMatch(checkpointJob, /core-x-container\.mjs|core-x-container-publish\.mjs|core-x-source\.mjs|integrity:sign/u);
});

