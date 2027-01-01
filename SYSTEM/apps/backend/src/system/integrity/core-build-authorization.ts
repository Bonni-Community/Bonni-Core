// Public Master -> certified device -> bounded CI build delegation.
// Live build authorization and durable runtime authority are distinct policies.
// A durable certificate is NOT a trusted timestamp or a proof of creation time.
import crypto, { type KeyObject } from 'node:crypto';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:[-+][0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;
const HASH = /^[a-f0-9]{64}$/u;
const DAY = 86_400_000;
export type CoreAuthorizationTrust = Readonly<Record<string, string | Buffer | KeyObject>>;
export interface CoreAuthorizationSignature { algorithm: 'Ed25519'; value: string }
export interface CoreSignerCertificate {
  schema: 'bonni.core-signer-certificate/v1'; product: 'bonni-core'; keyId: string;
  publicKey: string; issuerKeyId: string; issuedAt: string; expiresAt: string;
  signature: CoreAuthorizationSignature;
}
export interface CoreBuildCertificate extends Omit<CoreSignerCertificate, 'schema'> {
  schema: 'bonni.core-build-certificate/v1'; version: string; channel: 'stable'; sourceSha256: string;
}
export interface CoreBuildAuthorization {
  schema: 'bonni.core-build-authorization/v1'; coreCertificates: CoreSignerCertificate[];
  buildCertificate: CoreBuildCertificate;
}
export interface CoreRuntimeCertificate {
  schema: 'bonni.core-runtime-certificate/v1'; product: 'bonni-core'; purpose: 'immutable-core-runtime';
  keyId: string; publicKey: string; issuerKeyId: string; issuedAt: string; buildBefore: string;
  version: string; channel: 'stable'; sourceSha256: string; signature: CoreAuthorizationSignature;
}
export interface CoreRuntimeAuthorization {
  schema: 'bonni.core-runtime-authorization/v1'; coreCertificates: CoreSignerCertificate[];
  runtimeCertificate: CoreRuntimeCertificate;
}
export interface CoreAuthorizationTarget {
  trustedKeys: CoreAuthorizationTrust; version: string; keyId: string; sourceSha256: string;
  product?: 'bonni-core'; channel?: 'stable'; now?: Date;
}
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }
function exact(value: unknown, fields: string[]): asserts value is Record<string, unknown> {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).sort().join(',') !== fields.slice().sort().join(',')) fail('BUILD_AUTHORIZATION_FIELDS_INVALID');
}
export function canonicalAuthorization(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalAuthorization).join(',') + ']';
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonicalAuthorization(record[key])).join(',') + '}';
  }
  return fail('BUILD_AUTHORIZATION_INVALID');
}
function date(value: unknown): number {
  if (typeof value !== 'string' || value.length !== 24) fail('BUILD_AUTHORIZATION_DATE_INVALID');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) fail('BUILD_AUTHORIZATION_DATE_INVALID');
  return parsed;
}
export function parseCoreAuthorizationPublicKey(value: string | Buffer | KeyObject): KeyObject {
  if (!(value instanceof crypto.KeyObject)) {
    const pem = Buffer.isBuffer(value) ? value.toString('utf8') : value;
    if (typeof pem !== 'string' || pem.length > 1024
      || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/u.test(pem)) fail('BUILD_AUTHORIZATION_KEY_INVALID');
  }
  let key: KeyObject;
  try { key = value instanceof crypto.KeyObject ? value : crypto.createPublicKey(value); } catch { return fail('BUILD_AUTHORIZATION_KEY_INVALID'); }
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') fail('BUILD_AUTHORIZATION_KEY_INVALID');
  return key;
}
function parseCertificate(value: unknown, kind: 'device' | 'build' | 'runtime'): CoreSignerCertificate | CoreBuildCertificate | CoreRuntimeCertificate {
  const runtime = kind === 'runtime', build = kind === 'build';
  exact(value, ['schema', 'product', 'keyId', 'publicKey', 'issuerKeyId', 'issuedAt', runtime ? 'buildBefore' : 'expiresAt', 'signature',
    ...(build || runtime ? ['version', 'channel', 'sourceSha256'] : []), ...(runtime ? ['purpose'] : [])]);
  const schema = runtime ? 'bonni.core-runtime-certificate/v1' : build ? 'bonni.core-build-certificate/v1' : 'bonni.core-signer-certificate/v1';
  if (value.schema !== schema || value.product !== 'bonni-core' || typeof value.keyId !== 'string' || !ID.test(value.keyId)
    || typeof value.issuerKeyId !== 'string' || !ID.test(value.issuerKeyId) || value.keyId === value.issuerKeyId) fail('BUILD_AUTHORIZATION_SCOPE_INVALID');
  if (typeof value.publicKey !== 'string') fail('BUILD_AUTHORIZATION_KEY_INVALID');
  parseCoreAuthorizationPublicKey(value.publicKey);
  const start = date(value.issuedAt), end = date(value[runtime ? 'buildBefore' : 'expiresAt']);
  if (end <= start || end - start > (runtime ? DAY : build ? 90 * DAY : 366 * DAY)) fail('BUILD_AUTHORIZATION_VALIDITY_INVALID');
  if ((build || runtime) && (typeof value.version !== 'string' || value.version.length > 100 || !VERSION.test(value.version)
    || value.channel !== 'stable' || typeof value.sourceSha256 !== 'string' || !HASH.test(value.sourceSha256))) fail('BUILD_AUTHORIZATION_SCOPE_INVALID');
  if (runtime && value.purpose !== 'immutable-core-runtime') fail('BUILD_AUTHORIZATION_SCOPE_INVALID');
  exact(value.signature, ['algorithm', 'value']);
  if (value.signature.algorithm !== 'Ed25519' || typeof value.signature.value !== 'string'
    || !/^[A-Za-z0-9+/]{86}==$/u.test(value.signature.value)
    || Buffer.from(value.signature.value, 'base64').toString('base64') !== value.signature.value) fail('BUILD_AUTHORIZATION_SIGNATURE_INVALID');
  return value as unknown as CoreSignerCertificate | CoreBuildCertificate | CoreRuntimeCertificate;
}
export function parseCoreSignerCertificate(value: unknown): CoreSignerCertificate {
  return parseCertificate(value, 'device') as CoreSignerCertificate;
}
export function parseBuildAuthorization(value: unknown): CoreBuildAuthorization {
  exact(value, ['schema', 'coreCertificates', 'buildCertificate']);
  if (value.schema !== 'bonni.core-build-authorization/v1' || !Array.isArray(value.coreCertificates) || value.coreCertificates.length > 8) fail('BUILD_AUTHORIZATION_INVALID');
  value.coreCertificates.forEach(parseCoreSignerCertificate); parseCertificate(value.buildCertificate, 'build');
  return value as unknown as CoreBuildAuthorization;
}
export function parseRuntimeAuthorization(value: unknown): CoreRuntimeAuthorization {
  exact(value, ['schema', 'coreCertificates', 'runtimeCertificate']);
  if (value.schema !== 'bonni.core-runtime-authorization/v1' || !Array.isArray(value.coreCertificates) || value.coreCertificates.length > 8) fail('BUILD_AUTHORIZATION_INVALID');
  value.coreCertificates.forEach(parseCoreSignerCertificate); parseCertificate(value.runtimeCertificate, 'runtime');
  return value as unknown as CoreRuntimeAuthorization;
}
function certificateBytes(certificate: CoreSignerCertificate | CoreBuildCertificate | CoreRuntimeCertificate): Buffer {
  const { signature: _signature, ...payload } = certificate;
  const domain = certificate.schema === 'bonni.core-runtime-certificate/v1' ? 'BONNI_CORE_RUNTIME_CERTIFICATE_V1' : 'BONNI_CORE_KEY_CERTIFICATE_V1';
  return Buffer.from(domain + '\n' + canonicalAuthorization(payload) + '\n');
}
export function signCoreCertificate(payload: Omit<CoreSignerCertificate, 'signature'> | Omit<CoreBuildCertificate, 'signature'> | Omit<CoreRuntimeCertificate, 'signature'>, privateKey: string | KeyObject): CoreSignerCertificate | CoreBuildCertificate | CoreRuntimeCertificate {
  const key = privateKey instanceof crypto.KeyObject ? privateKey : crypto.createPrivateKey(privateKey);
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') fail('BUILD_AUTHORIZATION_PRIVATE_KEY_INVALID');
  const unsigned = { ...payload, signature: { algorithm: 'Ed25519' as const, value: '' } };
  const certificate = { ...payload, signature: { algorithm: 'Ed25519' as const, value: crypto.sign(null, certificateBytes(unsigned as CoreRuntimeCertificate), key).toString('base64') } };
  return parseCertificate(certificate, payload.schema === 'bonni.core-runtime-certificate/v1' ? 'runtime' : payload.schema === 'bonni.core-build-certificate/v1' ? 'build' : 'device');
}
function verifyChain(core: CoreSignerCertificate[], leaf: CoreBuildCertificate | CoreRuntimeCertificate, target: CoreAuthorizationTarget, live: boolean): KeyObject {
  if (target.product !== undefined && target.product !== 'bonni-core' || target.channel !== undefined && target.channel !== 'stable'
    || leaf.version !== target.version || leaf.channel !== 'stable' || leaf.keyId !== target.keyId || leaf.sourceSha256 !== target.sourceSha256) fail('BUILD_AUTHORIZATION_TARGET_MISMATCH');
  if (!target.trustedKeys || Object.getPrototypeOf(target.trustedKeys) !== Object.prototype) fail('UNTRUSTED_BUILD_AUTHORITY');
  const certificates = new Map<string, CoreSignerCertificate>();
  for (const certificate of core) {
    if (certificates.has(certificate.keyId) || certificate.keyId === leaf.keyId || Object.hasOwn(target.trustedKeys, certificate.keyId)) fail('BUILD_AUTHORIZATION_DUPLICATE_KEY');
    certificates.set(certificate.keyId, certificate);
  }
  const now = (target.now ?? new Date()).getTime();
  if (live && !Number.isFinite(now)) fail('BUILD_AUTHORIZATION_DATE_INVALID');
  const visited = new Set<string>();
  function check(certificate: CoreSignerCertificate | CoreBuildCertificate | CoreRuntimeCertificate): void {
    if (visited.has(certificate.keyId)) fail('BUILD_AUTHORIZATION_CYCLE'); visited.add(certificate.keyId);
    const start = date(certificate.issuedAt), end = date('buildBefore' in certificate ? certificate.buildBefore : certificate.expiresAt);
    if (live && (now + 300_000 < start || now > end)) fail('BUILD_AUTHORIZATION_EXPIRED');
    let issuer: string | Buffer | KeyObject | undefined = Object.hasOwn(target.trustedKeys, certificate.issuerKeyId) ? target.trustedKeys[certificate.issuerKeyId] : undefined;
    if (issuer === undefined) {
      const parent = certificates.get(certificate.issuerKeyId);
      if (!parent) fail('UNTRUSTED_BUILD_AUTHORITY');
      check(parent);
      if (start < date(parent.issuedAt) || end > date(parent.expiresAt)) fail('BUILD_AUTHORIZATION_VALIDITY_ESCALATION');
      issuer = parent.publicKey;
    }
    if (!crypto.verify(null, certificateBytes(certificate), parseCoreAuthorizationPublicKey(issuer), Buffer.from(certificate.signature.value, 'base64'))) fail('BUILD_AUTHORIZATION_SIGNATURE_INVALID');
  }
  check(leaf);
  if (visited.size !== core.length + 1) fail('BUILD_AUTHORIZATION_UNUSED_CERTIFICATE');
  return parseCoreAuthorizationPublicKey(leaf.publicKey);
}
/** Existing bounded CI protocol: expiry is ALWAYS checked against current time. */
export function verifyBuildAuthorization(value: unknown, target: CoreAuthorizationTarget): KeyObject {
  const authorization = parseBuildAuthorization(value);
  return verifyChain(authorization.coreCertificates, authorization.buildCertificate, target, true);
}
/**
 * `live` is for new CI signing/publication and enforces the <=24h build window.
 * `durable` is the explicit offline artifact policy; it proves signed authority
 * and source/version scope, never a trusted production timestamp. The original
 * live build certificate alone cannot grant durable runtime startup authority.
 */
export function verifyRuntimeAuthorization(value: unknown, target: CoreAuthorizationTarget & { mode: 'live' | 'durable' }): KeyObject {
  if (target.mode !== 'live' && target.mode !== 'durable') fail('BUILD_AUTHORIZATION_POLICY_INVALID');
  const authorization = parseRuntimeAuthorization(value);
  return verifyChain(authorization.coreCertificates, authorization.runtimeCertificate, target, target.mode === 'live');
}
