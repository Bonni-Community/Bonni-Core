import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { CHECKS, PROFILE } from '../../apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs';
import { artifactNames, validateApproval, validatePrepared, validateSignatureBinding,
  VERSION, REPOSITORY, WORKFLOW, TRUST_SHA256, SIGNER, SIGNER_FINGERPRINT } from './core-x-container.mjs';
import { assertReleaseOwner, validateInstallationReceipt } from './core-x-container-publish.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const commit = 'a'.repeat(40), hash = 'b'.repeat(64);
const payload = { schema: 'bonni.core-integrity/v1', product: 'bonni-core', line: 'x',
  version: VERSION, platform: 'linux', arch: 'x64', nodeMajor: 24,
  files: [{ path: 'package.json', type: 'file', size: 2, sha256: hash, executable: false }] };
const prepared = () => ({ schema: 'bonni.core-prepared-runtime/v1', version: VERSION,
  repository: REPOSITORY, workflow: WORKFLOW, sourceCommit: commit, runId: '123', runAttempt: '2',
  platform: 'linux', arch: 'x64', nodeMajor: 24, signerKeyId: SIGNER,
  signerFingerprintSha256: SIGNER_FINGERPRINT, trustSourceSha256: TRUST_SHA256,
  unsignedImageId: 'sha256:' + hash, images: { node: 'node@sha256:' + hash,
    database: 'postgres@sha256:' + hash, proxy: 'nginx@sha256:' + hash },
  pendingManifestSha256: digest(JSON.stringify(payload, null, 2) + '\n'), protectedFiles: 1,
  runtimeArchive: { name: 'runtime.tar.gz', size: 123, sha256: hash },
  imageArchive: { name: 'unsigned-image.tar.gz', size: 456, sha256: hash },
  artifactNames: artifactNames(commit, '2'), productionSigned: false, productionDeployed: false });

test('prepared transport binds exact repository, architecture, root trust, attempt, immutable images and archives', () => {
  validatePrepared(prepared());
  for (const change of [{ repository: 'another/repo' }, { workflow: 'another.yml' }, { version: '0.1.25' },
    { arch: 'arm64' }, { nodeMajor: 22 }, { signerKeyId: 'bonni-build-unrelated' },
    { signerFingerprintSha256: hash }, { trustSourceSha256: hash }, { productionSigned: true },
    { images: { ...prepared().images, node: 'node:24' } },
    { artifactNames: artifactNames(commit, '1') }, { unsignedImageId: 'mutable:tag' }]) {
    assert.throws(() => validatePrepared({ ...prepared(), ...change }));
  }
});

test('public approval permits no secret, arbitrary file path, unbound attempt or target version', () => {
  const approval = { schema: 'bonni.core-runtime-approval/v1', version: VERSION,
    preparedRunId: '123', preparedRunAttempt: '2', preparedCommit: commit,
    preparedMetadataSha256: hash, signedManifestSha256: hash };
  validateApproval(approval);
  for (const change of [{ privateKey: 'not an input' }, { signedManifestPath: '/arbitrary/path' },
    { preparedRunAttempt: '0' }, { preparedRunId: '../123' }, { version: '0.1.25' },
    { preparedCommit: 'x' }, { preparedMetadataSha256: 'not-a-hash' }]) {
    assert.throws(() => validateApproval({ ...approval, ...change }));
  }
});

test('public signature binding rejects another inventory, signer or runtime profile before full image verification', () => {
  // Deliberately not a real signature: this tests public transport binding only.
  // The actual workflow must still pass the original full-image pinned verifier.
  const manifest = { payload, keyId: SIGNER, signature: 'A'.repeat(86) + '==' };
  const raw = Buffer.from(JSON.stringify(manifest));
  assert.equal(validateSignatureBinding(manifest, raw, prepared()), digest(raw));
  for (const changed of [{ ...manifest, keyId: 'untrusted' },
    { ...manifest, payload: { ...payload, version: '0.1.25' } },
    { ...manifest, payload: { ...payload, files: [] } },
    { ...manifest, payload: { ...payload, arch: 'arm64' } },
    { ...manifest, signature: 'invalid' }]) {
    assert.throws(() => validateSignatureBinding(changed, Buffer.from(JSON.stringify(changed)), prepared()));
  }
});

test('installable publication requires actual offline completion and binds the exact finish run', () => {
  const c = { commit, runId: '456', attempt: '1' };
  const receipt = { schema: 'bonni.core-installable-release/v1', version: VERSION,
    repository: REPOSITORY, preparedCommit: 'c'.repeat(40), approvalCommit: commit,
    runId: c.runId, runAttempt: c.attempt, keyId: SIGNER,
    signerFingerprintSha256: SIGNER_FINGERPRINT, runtimeIntegrityVerified: true,
    containerComposeSmokePassed: true, offlineInstallerSmokePassed: true, productionDeployed: false,
    addonDockerIsolationSmokePassed: true, protectedProbeSha256: hash,
    addonDockerIsolation: { schema: 'bonni.addon-host-policy/v1', ready: true, profile: PROFILE,
      imageId: 'sha256:' + hash, abi: 4, runtimeProbe: { schema: 'bonni.addon-runtime-probe/v1',
        ready: true, profile: PROFILE, checks: Object.fromEntries(CHECKS.map(name => [name, true])), failedChecks: [] } },
    archive: { name: '64-Bit-Bonni-Core-v0.1.24-AMD64.zip', size: 12, sha256: hash },
    images: Object.fromEntries(Object.entries({ core: 'ghcr.io/bonni-community/bonni-core',
      database: 'postgres', proxy: 'nginx' }).map(([name, reference]) => [name,
      { id: 'sha256:' + hash, reference: reference + '@sha256:' + hash }])) };
  validateInstallationReceipt(receipt, c);
  for (const change of [{ offlineInstallerSmokePassed: false }, { runtimeIntegrityVerified: false },
    { containerComposeSmokePassed: false }, { addonDockerIsolationSmokePassed: false },
    { addonDockerIsolation: { ...receipt.addonDockerIsolation, imageId: 'sha256:' + 'c'.repeat(64) } },
    { addonDockerIsolation: { ...receipt.addonDockerIsolation, runtimeProbe: { ...receipt.addonDockerIsolation.runtimeProbe, checks: {} } } }, { productionDeployed: true }, { runId: 'other' },
    { signerFingerprintSha256: 'c'.repeat(64) }]) {
    assert.throws(() => validateInstallationReceipt({ ...receipt, ...change }, c));
  }
  assertReleaseOwner({ tag_name: 'v0.1.24', name: 'Bonni Core v0.1.24',
    body: '<!-- bonni-core-x-verified-source-draft/v1 -->' });
  assert.throws(() => assertReleaseOwner({ tag_name: 'v0.1.24', name: 'Bonni Core v0.1.24', body: 'foreign release' }));
});
