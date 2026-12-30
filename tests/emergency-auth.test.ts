import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';

process.env.MASTER_KEY = randomBytes(32).toString('hex');
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/emergency_auth_unit';
const { runWithEmergencyAdministration, isEmergencyAdministration } = await import('../apps/backend/dist/platform/auth/emergency-admin/emergency-auth-context.js');
const { coreTokenService } = await import('../apps/backend/dist/platform/auth/token/core-token.service.js');
const technical = await import('../apps/backend/dist/platform/auth/token/token.service.js');
const identity = await import('../apps/backend/dist/platform/security/identity/services/token.service.js');
const { EMERGENCY_ADMIN_TOKEN_AUDIENCE, authenticationTokenSigningSecret } = await import('../apps/backend/dist/platform/auth/token/jwt-policy.js');
const { getLoginChallengeAccessScope } = await import('../apps/backend/dist/platform/security/two-factor/services/two-factor.service.js');
const payload = { accountId: 'synthetic-admin', loginName: 'admin', sessionId: 'synthetic-session', credentialRevision: 7, type: 'ADMIN' };

test('emergency context stays private across asynchronous work and restores the normal login scope', async () => {
  assert.equal(isEmergencyAdministration(), false);
  assert.equal(getLoginChallengeAccessScope(), 'CORE.LOGIN');
  await Promise.all([
    runWithEmergencyAdministration(async () => {
      await Promise.resolve();
      assert.equal(isEmergencyAdministration(), true);
      assert.equal(getLoginChallengeAccessScope(), 'CORE.EMERGENCY_ADMIN_LOGIN');
    }),
    Promise.resolve().then(() => assert.equal(isEmergencyAdministration(), false)),
  ]);
  assert.equal(isEmergencyAdministration(), false);
});

test('all Core token parsers fence recovery audiences while retaining existing sessions', () => {
  const parsers = [coreTokenService.verifyToken.bind(coreTokenService), technical.verifyAccessToken, identity.verifyAccessToken];
  const normal = coreTokenService.issueToken(payload);
  const emergency = runWithEmergencyAdministration(() => coreTokenService.issueToken(payload));
  assert.equal((jwt.decode(normal) as jwt.JwtPayload).aud, undefined);
  assert.equal((jwt.decode(emergency) as jwt.JwtPayload).aud, EMERGENCY_ADMIN_TOKEN_AUDIENCE);
  // An old Active ignores audience but still cannot verify the new recovery
  // signature with its unchanged ordinary JWT key.
  assert.throws(() => jwt.verify(emergency, process.env.JWT_SECRET!, { algorithms: ['HS256'] }), /invalid signature/);
  for (const parse of parsers) {
    assert.equal(parse(normal).accountId, payload.accountId);
    assert.throws(() => parse(emergency), /INVALID_TOKEN_AUDIENCE/);
    runWithEmergencyAdministration(() => {
      assert.equal(parse(normal).accountId, payload.accountId);
      assert.equal(parse(emergency).accountId, payload.accountId);
    });
    for (const aud of ['foreign-audience', [EMERGENCY_ADMIN_TOKEN_AUDIENCE], [EMERGENCY_ADMIN_TOKEN_AUDIENCE, 'foreign-audience']]) {
      const token = jwt.sign({ ...payload, aud }, process.env.JWT_SECRET!, { expiresIn: '5m', algorithm: 'HS256' });
      assert.throws(() => parse(token), /INVALID_TOKEN_AUDIENCE/);
      runWithEmergencyAdministration(() => assert.throws(() => parse(token), /INVALID_TOKEN_AUDIENCE/));
    }
  }
  const falselyScoped = jwt.sign({ ...payload, aud: EMERGENCY_ADMIN_TOKEN_AUDIENCE }, process.env.JWT_SECRET!, { expiresIn: '5m' });
  runWithEmergencyAdministration(() => {
    for (const parse of parsers) assert.throws(() => parse(falselyScoped), /invalid signature/);
  });
});

test('every access-token signer scopes tokens issued inside recovery and retains signature/expiry checks', () => {
  for (const sign of [technical.signAccessToken, identity.signAccessToken]) {
    const token = runWithEmergencyAdministration(() => sign(payload));
    assert.equal((jwt.decode(token) as jwt.JwtPayload).aud, EMERGENCY_ADMIN_TOKEN_AUDIENCE);
    assert.throws(() => identity.verifyAccessToken(token), /INVALID_TOKEN_AUDIENCE/);
    runWithEmergencyAdministration(() => assert.equal(identity.verifyAccessToken(token).accountId, payload.accountId));
  }
  const expired = runWithEmergencyAdministration(() => jwt.sign({ ...payload, aud: EMERGENCY_ADMIN_TOKEN_AUDIENCE }, authenticationTokenSigningSecret(process.env.JWT_SECRET!), { expiresIn: -1 }));
  runWithEmergencyAdministration(() => assert.throws(() => coreTokenService.verifyToken(expired), /jwt expired/));
  const changedSignature = jwt.sign({ ...payload, aud: EMERGENCY_ADMIN_TOKEN_AUDIENCE }, randomBytes(32).toString('hex'), { expiresIn: '5m' });
  runWithEmergencyAdministration(() => assert.throws(() => coreTokenService.verifyToken(changedSignature), /invalid signature/));
});
