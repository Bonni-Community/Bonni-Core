import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

export const repo = 'Bonni-Community/Bonni-Core';
export const workflow = 'core-x-internal.yml';
export const keyId = 'bonni-release-set-01';
export const root = createPublicKey({ format: 'der', type: 'spki',
  key: Buffer.from('MCowBQYDK2VwAyEAyulAGehQth9XnZxIwsRvwxKpJ388y9Yq16sz6kN4m6Q=', 'base64') });
export const sha256 = input => createHash('sha256').update(input).digest('hex');
export const json = data => Buffer.from(JSON.stringify(data));
export const check = (condition, code) => { if (!condition) throw Object.assign(new Error(code), { code }); };
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validId = id => Number.isSafeInteger(id) && id > 0;
const fingerprint = key => sha256(key.export({ type: 'spki', format: 'der' }));
const buildId = key => 'bonni-build-' + fingerprint(key).slice(0, 48);
export function secretName(id) {
  check(/^bonni-build-[0-9a-f]{48}$/.test(id), 'BUILD_KEY_ID');
  return 'BONNI_BUILD_' + id.slice(12).toUpperCase();
}
function exact(value, fields) {
  check(value && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).sort().join('\0') === fields.split(' ').sort().join('\0'), 'BUILD_FIELDS');
}
function bytes(kind, body) {
  return Buffer.from('BONNI_CORE_X_' + kind + '_V1\n' + JSON.stringify(body) + '\n');
}
function signed(kind, body, key) {
  return { body, signature: sign(null, bytes(kind, body), key).toString('base64') };
}
function open(kind, record, key) {
  exact(record, 'body signature');
  check(typeof record.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(record.signature)
    && verify(null, bytes(kind, record.body), key, Buffer.from(record.signature, 'base64')), 'BUILD_SIGNATURE');
  return record.body;
}
export function checkTarget(target) {
  exact(target, 'uuid transferId version sourceSha256 modulesSha256 revision');
  check(typeof target.uuid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(target.uuid)
    && validId(target.transferId) && typeof target.version === 'string'
    && /^\d+\.\d+\.\d+(?:-x-DEV[1-9]\d*)?$/.test(target.version) && validHash(target.sourceSha256)
    && (target.modulesSha256 === null || validHash(target.modulesSha256))
    && typeof target.revision === 'string' && /^[0-9a-f]{40}$/.test(target.revision), 'BUILD_TARGET');
  return target;
}

// Separate purpose from the old stable update certificates. A DEV grant
// cannot mint a stable update, sign a Core inventory or delegate another key.
export function authorize(target, issuer, now = Date.now()) {
  checkTarget(target);
  const pair = generateKeyPairSync('ed25519');
  const id = buildId(pair.publicKey);
  const authorization = signed('BUILD_AUTHORIZATION', {
    schema: 'bonni.core-x-build-authorization/v1', repository: repo, issuerKeyId: keyId,
    target, keyId: id, publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    issuedAt: now, expiresAt: now + 3 * 3600000,
  }, issuer);
  return { keyId: id, privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), authorization };
}
export function verifyGrant(authorization, target, issuer = root, now = Date.now()) {
  checkTarget(target);
  const body = open('BUILD_AUTHORIZATION', authorization, issuer);
  exact(body, 'schema repository issuerKeyId target keyId publicKey issuedAt expiresAt');
  check(body.schema === 'bonni.core-x-build-authorization/v1' && body.issuerKeyId === keyId
    && body.repository === repo && json(body.target).equals(json(target)), 'BUILD_TARGET_MISMATCH');
  check(validId(body.issuedAt) && validId(body.expiresAt) && body.expiresAt - body.issuedAt === 10800000
    && now >= body.issuedAt - 300000 && now <= body.expiresAt, 'BUILD_EXPIRED');
  check(typeof body.publicKey === 'string' && body.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'), 'BUILD_PUBLIC_KEY');
  const key = createPublicKey(body.publicKey);
  check(key.asymmetricKeyType === 'ed25519' && body.keyId === buildId(key), 'BUILD_KEY_ID');
  return key;
}
export function loadBundle(raw, target, name, issuer = root, now = Date.now()) {
  check(typeof raw === 'string' && raw.length > 0 && raw.length <= 40000, 'BUILD_SECRET_MISSING');
  const bundle = JSON.parse(raw);
  exact(bundle, 'keyId privateKey authorization');
  const pub = verifyGrant(bundle.authorization, target, issuer, now);
  const privateKey = createPrivateKey(bundle.privateKey);
  check(secretName(bundle.keyId) === name && bundle.keyId === buildId(pub)
    && createPublicKey(privateKey).equals(pub), 'BUILD_SECRET_MISMATCH');
  return privateKey;
}
export function inspectPayload(payload, version) {
  exact(payload, 'schema product line version platform arch nodeMajor files');
  check(payload.schema === 'bonni.core-integrity/v1' && payload.product === 'bonni-core'
    && payload.line === 'x' && payload.version === version && payload.platform === 'linux'
    && payload.arch === 'x64' && payload.nodeMajor === 24 && Array.isArray(payload.files)
    && payload.files.length > 0 && payload.files.length <= 100000, 'BUILD_PROFILE_MISMATCH');
}
export function requestSignature(target, runId, payload, buildKey) {
  inspectPayload(payload, target.version);
  check(validId(runId), 'BUILD_RUN_ID');
  return signed('INVENTORY', { target, runId, payload }, buildKey);
}
export function checkRequest(request, target, runId, publicKey) {
  const b = open('INVENTORY', request, publicKey);
  exact(b, 'target runId payload');
  check(validId(runId) && runId === b.runId && json(b.target).equals(json(target)), 'BUILD_RUN_MISMATCH');
  inspectPayload(b.payload, target.version);
  return b.payload;
}
export function finishManifest(payload, approval, issuer = root) {
  exact(approval, 'keyId signature');
  check(approval.keyId === keyId && typeof approval.signature === 'string'
    && /^[A-Za-z0-9+/]{86}==$/.test(approval.signature)
    && verify(null, Buffer.from('bonni.core-integrity/v1\n' + JSON.stringify(payload)),
      issuer, Buffer.from(approval.signature, 'base64')), 'BUILD_ROOT_SIGNATURE');
  return { payload, keyId, signature: approval.signature };
}
export function receipt(target, runId, request, approval, imageSha256, imageID, buildKey) {
  return signed('IMAGE', { target, runId, inventorySha256: sha256(json(request.body.payload)),
    approval, imageSha256, imageID }, buildKey);
}
export function checkReceipt(record, target, runId, request, approval, publicKey) {
  const b = open('IMAGE', record, publicKey);
  exact(b, 'target runId inventorySha256 approval imageSha256 imageID');
  check(b.runId === runId && validId(runId) && json(b.target).equals(json(target))
    && b.inventorySha256 === sha256(json(request.body.payload)) && json(b.approval).equals(json(approval))
    && validHash(b.imageSha256) && /^sha256:[a-f0-9]{64}$/.test(b.imageID), 'BUILD_RESULT_MISMATCH');
  return b;
}
