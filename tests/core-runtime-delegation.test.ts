import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, createHash, type KeyObject } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalAuthorization, signCoreCertificate, verifyBuildAuthorization, verifyRuntimeAuthorization,
  type CoreSignerCertificate, type CoreBuildCertificate, type CoreRuntimeCertificate, type CoreBuildAuthorization, type CoreRuntimeAuthorization,
} from '../apps/backend/src/system/integrity/core-build-authorization.ts';
import { signDelegatedCoreIntegrity, verifyCoreIntegritySync, type CoreIntegrityDelegation } from '../apps/backend/src/system/integrity/core-integrity.ts';
import { createIntegrityFixture, FIXTURE_CORE_FILE } from './fixtures/core-integrity-fixture.ts';

const now = new Date('2027-01-01T12:00:00.000Z'), source = 'a'.repeat(64);
const spki = (key: KeyObject) => key.export({ type: 'spki', format: 'pem' }).toString();
const id = (key: KeyObject, kind: string) => kind + createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 48);
function authorize(root: {keyId: string; privateKey: KeyObject}, version: string) {
  const device = generateKeyPairSync('ed25519'), build = generateKeyPairSync('ed25519');
  const deviceId = id(device.publicKey, 'bonni-core-'), buildId = id(build.publicKey, 'bonni-build-');
  const certificate = signCoreCertificate({ schema: 'bonni.core-signer-certificate/v1', product: 'bonni-core', keyId: deviceId,
    publicKey: spki(device.publicKey), issuerKeyId: root.keyId, issuedAt: '2027-01-01T00:00:00.000Z', expiresAt: '2027-12-31T23:59:59.000Z' }, root.privateKey) as CoreSignerCertificate;
  const scope = { product: 'bonni-core' as const, keyId: buildId, publicKey: spki(build.publicKey), issuerKeyId: deviceId,
    issuedAt: now.toISOString(), version, channel: 'stable' as const, sourceSha256: source };
  const buildCertificate = signCoreCertificate({ ...scope, schema: 'bonni.core-build-certificate/v1', expiresAt: '2027-01-01T18:00:00.000Z' }, device.privateKey) as CoreBuildCertificate;
  const runtimeCertificate = signCoreCertificate({ ...scope, schema: 'bonni.core-runtime-certificate/v1', purpose: 'immutable-core-runtime', buildBefore: '2027-01-01T18:00:00.000Z' }, device.privateKey) as CoreRuntimeCertificate;
  const live: CoreBuildAuthorization = { schema: 'bonni.core-build-authorization/v1', coreCertificates: [certificate], buildCertificate };
  const durable: CoreRuntimeAuthorization = { schema: 'bonni.core-runtime-authorization/v1', coreCertificates: [certificate], runtimeCertificate };
  const delegation: CoreIntegrityDelegation = { schema: 'bonni.core-runtime-delegation/v1', authorization: durable,
    repository: 'Bonni-Community/Bonni-Core', workflow: '.github/workflows/core-delegated-publish.yml',
    sourceCommit: 'b'.repeat(40), sourceInventorySha256: source, runId: '123', runAttempt: '1',
    requestId: '11111111-2222-4333-8444-555555555555' };
  return { device, build, buildId, certificate, live, durable, delegation };
}

test('canonical authorization remains compatible with existing sorted-key certificate encoding', () => {
  assert.equal(canonicalAuthorization({ z: [1, true, null], a: 'x' }), '{"a":"x","z":[1,true,null]}');
});

test('two independently Master-certified devices authorize their own build keys without copying device keys', async t => {
  const f = await createIntegrityFixture(t);
  for (const _name of ['Windows', 'Linux']) {
    const a = authorize(f, f.payload.version);
    const target = { trustedKeys: f.trustedKeys, version: f.payload.version, keyId: a.buildId, sourceSha256: source, now };
    assert.ok(verifyBuildAuthorization(a.live, target).equals(a.build.publicKey));
    assert.ok(verifyRuntimeAuthorization(a.durable, { ...target, mode: 'live' }).equals(a.build.publicKey));
    const signed = signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey, a.delegation, a.live, { trustedKeys: f.trustedKeys, now });
    await f.writeJson(signed);
    assert.equal(verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }).keyId, a.buildId);
  }
});

test('bounded CI authorization expires while explicitly durable already signed runtime stays valid', async t => {
  const f = await createIntegrityFixture(t), a = authorize(f, f.payload.version);
  const target = { trustedKeys: f.trustedKeys, version: f.payload.version, keyId: a.buildId, sourceSha256: source, now: new Date('2028-01-01T00:00:00.000Z') };
  assert.throws(() => verifyBuildAuthorization(a.live, target), /EXPIRED/);
  assert.throws(() => verifyRuntimeAuthorization(a.durable, { ...target, mode: 'live' }), /EXPIRED/);
  assert.ok(verifyRuntimeAuthorization(a.durable, { ...target, mode: 'durable' }).equals(a.build.publicKey));
  const signed = signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey, a.delegation, a.live, { trustedKeys: f.trustedKeys, now });
  await f.writeJson(signed);
  assert.equal(verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }).version, f.payload.version);
  assert.throws(() => signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey, a.delegation, a.live, { trustedKeys: f.trustedKeys, now: target.now }), /INTEGRITY_AUTHORIZATION/);
});

test('ordinary live build certificate alone cannot grant durable runtime startup', async t => {
  const f = await createIntegrityFixture(t), a = authorize(f, f.payload.version);
  assert.throws(() => verifyRuntimeAuthorization(a.live, { trustedKeys: f.trustedKeys, version: f.payload.version, keyId: a.buildId, sourceSha256: source, mode: 'durable' }));
  assert.throws(() => signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey,
    { ...a.delegation, authorization: a.live } as unknown as CoreIntegrityDelegation, a.live, { trustedKeys: f.trustedKeys, now }), /INTEGRITY_AUTHORIZATION/);
});

test('version, source, purpose, product, certificate validity and trust anchors cannot be changed', async t => {
  const f = await createIntegrityFixture(t), a = authorize(f, f.payload.version);
  const target = { trustedKeys: f.trustedKeys, version: f.payload.version, keyId: a.buildId, sourceSha256: source, now, mode: 'live' as const };
  for (const patch of [{ version: '9.9.9' }, { sourceSha256: 'c'.repeat(64) }, { purpose: 'other-purpose' }, { product: 'other-product' },
    { buildBefore: '2027-01-03T00:00:00.000Z' }, { issuedAt: '2026-12-31T23:00:00.000Z' }]) {
    assert.throws(() => verifyRuntimeAuthorization({ ...a.durable, runtimeCertificate: { ...a.durable.runtimeCertificate, ...patch } }, target));
  }
  assert.throws(() => verifyRuntimeAuthorization(a.durable, { ...target, trustedKeys: {} }), /UNTRUSTED/);
  const rogue = generateKeyPairSync('ed25519');
  assert.throws(() => verifyRuntimeAuthorization(a.durable, { ...target, trustedKeys: { [f.keyId]: spki(rogue.publicKey) } }), /SIGNATURE/);
  assert.throws(() => verifyRuntimeAuthorization({ ...a.durable, rootPublicKey: spki(rogue.publicKey) }, target), /FIELDS/);
});

test('separate live and durable authorities must name the same ephemeral signing key', async t => {
  const f = await createIntegrityFixture(t), a = authorize(f, f.payload.version), b = authorize(f, f.payload.version);
  assert.throws(() => signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey, a.delegation, b.live, { trustedKeys: f.trustedKeys, now }), /INTEGRITY_AUTHORIZATION/);
  assert.throws(() => signDelegatedCoreIntegrity(f.payload, a.buildId, b.build.privateKey, a.delegation, a.live, { trustedKeys: f.trustedKeys, now }), /INTEGRITY_KEY/);
});

test('signed runtime provenance cannot be edited or grafted onto a direct-root signature', async t => {
  const f = await createIntegrityFixture(t), a = authorize(f, f.payload.version);
  const signed = signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey, a.delegation, a.live, { trustedKeys: f.trustedKeys, now });
  for (const change of [{ runId: '124' }, { sourceCommit: 'c'.repeat(40) }, { requestId: '22222222-3333-4444-8555-666666666666' }]) {
    await f.writeJson({ ...signed, delegation: { ...signed.delegation, ...change } });
    assert.throws(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), /INTEGRITY_SIGNATURE/);
  }
  await f.writeJson({ ...f.signed, delegation: signed.delegation });
  assert.throws(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('existing inventory tamper and additional-file protections apply to delegated runtime unchanged', async t => {
  const f = await createIntegrityFixture(t), a = authorize(f, f.payload.version);
  const signed = signDelegatedCoreIntegrity(f.payload, a.buildId, a.build.privateKey, a.delegation, a.live, { trustedKeys: f.trustedKeys, now });
  await f.writeJson(signed);
  await writeFile(join(f.root, FIXTURE_CORE_FILE), 'export const original = "BBBB";\n');
  assert.throws(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), /INTEGRITY_MISMATCH/);
  await f.write('apps/backend/dist/new-unlisted.js', 'export const added = true;\n');
  assert.throws(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), /INTEGRITY_MISMATCH/);
  assert.ok(!JSON.stringify(signed).includes('PRIVATE KEY'));
});
