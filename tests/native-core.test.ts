import assert from 'node:assert/strict';
import test from 'node:test';
import http from '@bonni/core-http';
import { CoreNativeModule, CoreMetadataService } from '../apps/backend/dist/system/native/core-native.module.js';
import { runWithVerifiedRequestIdentity } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

test('native DTO controllers keep shared ingress, verified session, validation and server Request-Id', async () => {
  const surface = http(), ingress = http.Router();
  ingress.use((req, res, next) => {
    if (req.get('origin') === 'https://foreign.test') { res.status(403).json({ error: 'ORIGIN_FORBIDDEN' }); return; }
    const authenticated = req.get('authorization') === 'Bearer synthetic';
    runWithVerifiedRequestIdentity(authenticated ? {
      accountId: 'synthetic', loginName: 'synthetic', type: 'MEMBER', roles: [], permissions: [], allowedApps: [],
      personId: null, memberId: null, credentialRevision: 1,
    } : null, () => { setImmediate(next); }, authenticated ? {
      sessionId: 'synthetic-session', accountId: 'synthetic', credentialRevision: 1,
      mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null,
    } : null);
  });
  surface.locals.nativeIngress = ingress;
  surface.locals.nativeModules = [CoreNativeModule];
  const app = await surface.createNestApplication();
  try {
    const info = await app.inject({ method: 'GET', url: '/api/core', headers: { 'request-id': 'caller-controlled', 'x-request-id': 'legacy-caller-controlled' } });
    assert.equal(info.statusCode, 200); assert.equal(info.json().framework, 'NestJS');
    assert.match(String(info.headers['request-id']), /^[a-f0-9-]{36}$/); assert.notEqual(info.headers['request-id'], 'caller-controlled');
    assert.equal(info.headers['x-request-id'], info.headers['request-id']);
    assert.notEqual(info.headers['x-request-id'], 'legacy-caller-controlled');
    const invalid = await app.inject({ method: 'GET', url: '/api/core/capabilities?state=bad' });
    assert.equal(invalid.statusCode, 400); assert.equal(invalid.json().error, 'CAPABILITY_QUERY_INVALID');
    const anonymous = await app.inject({ method: 'GET', url: '/api/contracts/openapi.json' });
    assert.equal(anonymous.statusCode, 401);
    const signedIn = await app.inject({ method: 'GET', url: '/api/contracts/openapi.json', headers: { authorization: 'Bearer synthetic' } });
    assert.equal(signedIn.statusCode, 200); assert.equal(signedIn.json().openapi, '3.0.3');
    const origin = await app.inject({ method: 'GET', url: '/api/core', headers: { origin: 'https://foreign.test' } });
    assert.equal(origin.statusCode, 403);
    const metadata = app.get(CoreMetadataService), original = metadata.info;
    metadata.info = () => ({ framework: 'bad' }) as never;
    const corrupt = await app.inject({ method: 'GET', url: '/api/core' });
    assert.equal(corrupt.statusCode, 500); assert.equal(corrupt.body.includes('framework'), false);
    metadata.info = original;
  } finally { await app.close(); }
});
