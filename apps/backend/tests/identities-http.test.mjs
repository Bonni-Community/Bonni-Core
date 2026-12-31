import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from '@bonni/core-http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MASTER_KEY ??= 'synthetic-native-identities-http-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/identities_http_unit';
const logRoot = mkdtempSync(join(tmpdir(), 'bonni-native-identities-http-log-'));
process.env.BONNI_LOG_ROOT = logRoot;
process.once('exit', () => rmSync(logRoot, { recursive: true, force: true }));
const { IdentitiesModule, IdentityManagementSource } = await import('../dist/system/native/identities.module.js');
const { runWithVerifiedRequestIdentity } = await import('../dist/platform/auth/request-identity/request-identity-context.js');

test('native management HTTP stays strict, uncached and uses only the verified operator', async () => {
  const calls = []; let authenticated = true;
  const actor = { accountId: 'verified-operator', loginName: 'operator', type: 'MEMBER', roles: [], permissions: ['auth.users.write'], allowedApps: [], personId: null, memberId: null, credentialRevision: 1 };
  const reference = { identityId: 'person-one', personId: 'person-one', displayName: 'Ohne Account', memberId: null, memberStatus: null };
  const credential = { id: 'code-one', personId: 'person-one', label: 'Ausweis', createdAt: new Date('2026-12-01T10:00:00.000Z'), expiresAt: null, revokedAt: null, lastUsedAt: null };
  const displayed = { credential, code: 'BONNI:IDENTITY:v1:' + 'a'.repeat(43), qrCodeDataUrl: 'data:image/png;base64,AA==' };
  const surface = http(), ingress = http.Router();
  ingress.use(http.json({ limit: '16kb' }));
  ingress.use((_req, _res, next) => runWithVerifiedRequestIdentity(authenticated ? actor : null, () => { setImmediate(next); }, authenticated ? {
    sessionId: 'synthetic-session', accountId: actor.accountId, credentialRevision: 1, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null,
  } : null));
  surface.locals.nativeIngress = ingress; surface.locals.nativeModules = [IdentitiesModule];
  const app = await surface.createNestApplication(), source = app.get(IdentityManagementSource);
  source.withWrite = work => work();
  source.service = { ...source.service,
    async listPeople(input, currentActor) { calls.push(['list', input, currentActor]); return { identities: [], nextCursor: null }; },
    async createPerson(input, currentActor, operationId) { calls.push(['create', input, currentActor, operationId]); return { ...reference, displayName: input.displayName }; },
    async identify(code, currentActor) { calls.push(['identify', code, currentActor]); return { ...reference, medium: 'QR', identificationOnly: true }; },
    async listCodes(id) { calls.push(['codes', id]); return []; },
    async issueCode(id, input) { calls.push(['issue', id, input]); return displayed; },
    async displayCode(id, medium) { calls.push(['display', id, medium]); return displayed; },
    async revokeCode(id, medium) { calls.push(['revoke', id, medium]); return { revoked: true }; },
    async get() { return reference; },
  };
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}/api/system/user/identities`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': '7ad1a96b-4e75-4235-ad00-4ac777244cc4' }, body: JSON.stringify(body) });
  try {
    let response = await post('', { displayName: 'Ohne Account' });
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('pragma'), 'no-cache');
    assert.equal((await response.json()).identityId, 'person-one'); assert.equal(calls.at(-1)[2].accountId, 'verified-operator');
    assert.equal(calls.at(-1)[3], '7ad1a96b-4e75-4235-ad00-4ac777244cc4');
    const count = calls.length;
    for (const [path, body] of [['', { displayName: 'X', accountId: 'victim', roles: ['ADMIN'] }], ['/identify', { code: 'code', personId: 'victim' }]]) {
      response = await post(path, body); assert.equal(response.status, 400); assert.equal(calls.length, count);
    }
    response = await post('/identify', { code: 'code' }); assert.equal(response.status, 200); assert.equal(calls.at(-1)[2].accountId, 'verified-operator');
    response = await post('/person-one/codes', { label: 'Ausweis', expiresAt: null }); assert.equal(response.status, 200);
    assert.equal((await response.json()).credential.createdAt, credential.createdAt.toISOString());
    assert.deepEqual(calls.at(-1), ['issue', 'person-one', { label: 'Ausweis', expiresAt: null }]);
    response = await post('/person-one/codes/code-one/display', {}); assert.equal(response.status, 200); assert.equal((await response.json()).code, displayed.code);
    response = await post('/person-one/codes/code-one/revoke', {}); assert.equal(response.status, 200); assert.deepEqual(calls.at(-1), ['revoke', 'person-one', 'code-one']);
    authenticated = false; response = await post('/identify', { code: 'code' });
    assert.equal(response.status, 401); assert.deepEqual(await response.json(), { error: 'UNAUTHORIZED' });
  } finally { await app.close(); }
});
