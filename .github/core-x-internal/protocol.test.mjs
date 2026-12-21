import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { authorize, verifyGrant, loadBundle, secretName, sha256, json, keyId, requestSignature, checkRequest,
  finishManifest, receipt, checkReceipt } from './protocol.mjs';

const issuer = generateKeyPairSync('ed25519');
const target = { uuid: randomUUID(), transferId: 321, version: '0.1.22-x-DEV64', sourceSha256: sha256('src'),
  modulesSha256: sha256('site'), revision: 'd'.repeat(40) };
const payload = { schema: 'bonni.core-integrity/v1', product: 'bonni-core', line: 'x', version: target.version,
  platform: 'linux', arch: 'x64', nodeMajor: 24, files: [{ path: 'package.json', type: 'file', sha256: sha256('package'), size: 7 }] };
const bundle = authorize(target, issuer.privateKey);
const name = secretName(bundle.keyId);
const key = loadBundle(JSON.stringify(bundle), target, name, issuer.publicKey);
const pub = verifyGrant(bundle.authorization, target, issuer.publicKey);
const req = requestSignature(target, 100, payload, key);
const approval = { keyId, signature: sign(null, Buffer.from('bonni.core-integrity/v1\n' + JSON.stringify(payload)), issuer.privateKey).toString('base64') };
test('a job key signs one build request and its image, only the publisher signs the Core inventory', () => {
  assert.deepEqual(checkRequest(req, target, 100, pub), payload);
  assert.deepEqual(finishManifest(payload, approval, issuer.publicKey), { payload, ...approval });
  const result = receipt(target, 100, req, approval, sha256('image'), 'sha256:' + sha256('id'), key);
  assert.equal(checkReceipt(result, target, 100, req, approval, pub).imageSha256, sha256('image'));
  assert.throws(() => finishManifest(payload, approval), /BUILD_ROOT_SIGNATURE/);
  assert.throws(() => finishManifest(payload, { keyId, signature: req.signature }, issuer.publicKey), /BUILD_ROOT_SIGNATURE/);
  const tampered = structuredClone(result);
  tampered.body.imageSha256 = sha256('replacement');
  assert.throws(() => checkReceipt(tampered, target, 100, req, approval, pub), /BUILD_SIGNATURE/);
  assert.equal(json(result).toString().includes('PRIVATE KEY'), false);
});
test('a job cannot be reused for another version, source, module set, workflow or run', () => {
  for (const change of [{ version: '0.1.23' }, { sourceSha256: sha256('other') }, { modulesSha256: null },
      { revision: 'a'.repeat(40) }, { uuid: randomUUID() }, { transferId: 322 }]) {
    assert.throws(() => verifyGrant(bundle.authorization, { ...target, ...change }, issuer.publicKey), /BUILD_TARGET_MISMATCH/);
  }
  assert.throws(() => checkRequest(req, target, 101, pub), /BUILD_RUN_MISMATCH/);
  assert.throws(() => finishManifest({ ...payload, version:'0.1.23' }, approval, issuer.publicKey), /BUILD_ROOT_SIGNATURE/);
  assert.throws(() => requestSignature(target, 100, { ...payload, platform:'win32' }, key), /BUILD_PROFILE_MISMATCH/);
});
test('expired, missing, wrong or untrusted keys stop before packaging', () => {
  assert.throws(() => verifyGrant(bundle.authorization, target, issuer.publicKey, bundle.authorization.body.expiresAt + 1), /BUILD_EXPIRED/);
  assert.throws(() => loadBundle('', target, name), /BUILD_SECRET_MISSING/);
  assert.throws(() => loadBundle(JSON.stringify(bundle), target, name), /BUILD_SIGNATURE/);
  assert.throws(() => loadBundle(JSON.stringify({ ...bundle, privateKey:authorize(target, issuer.privateKey).privateKey }),
     target, name, issuer.publicKey), /BUILD_SECRET_MISMATCH/);
  assert.throws(() => loadBundle(JSON.stringify(bundle), target, 'BONNI_BUILD_UNKNOWN', issuer.publicKey), /BUILD_SECRET_MISMATCH/);
});
