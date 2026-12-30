import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from '@bonni/core-http';
import type { RequestIdentity, RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import { nfcApiContracts, nfcRegisterSchema, nfcTagListSchema } from '../packages/contracts/src/nfc.ts';

process.env.MASTER_KEY ??= 'synthetic-native-nfc-key-32-characters';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/native_nfc_unit';
const logRoot = mkdtempSync(join(tmpdir(), 'bonni-native-nfc-log-'));
process.env.BONNI_LOG_ROOT = logRoot;
process.once('exit', () => rmSync(logRoot, { recursive: true, force: true }));
const { NfcManagementModule, LocalNfcManagementModule, NfcManagementSource } = await import('../apps/backend/dist/system/native/nfc.module.js');
const { nfcService } = await import('../apps/backend/dist/platform/security/nfc/index.js');
const { NfcError } = await import('../apps/backend/dist/platform/security/nfc/service.js');
const { runWithVerifiedRequestIdentity } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
const { createDatabaseContextMiddleware, getDatabaseContext } = await import('../apps/backend/dist/core/database/database-context.js');
const { errorHandler } = await import('../apps/backend/dist/core/http/middleware/errorHandler.js');
const { emergencyReadOnlyMethodGuard } = await import('../apps/backend/scripts/runtime/emergency-read-only-guard.mjs');

const memberId = 'member.reference-opaque', tagId = 'medium.reference:old';
const base = '/api/system/user/members/' + memberId + '/nfc';
const tag = { id: tagId, memberId, loginAccountId: null, label: 'Ausweis', kind: 'NFC',
  createdAt: new Date('2026-12-01T10:00:00.000Z'), revokedAt: null, lastUsedAt: null };
const tagJson = { ...tag, createdAt: tag.createdAt.toISOString() };
const writer: RequestIdentity = { accountId: 'native-nfc-operator', loginName: 'writer', type: 'MEMBER', roles: [],
  permissions: ['auth.users.write'], allowedApps: [], personId: null, memberId: null, credentialRevision: 1 };
const actors: Record<string, RequestIdentity> = { writer, admin: { ...writer, roles: ['SYSTEM_ADMIN'], permissions: [] },
  member: { ...writer, permissions: [] }, 'identity-only': writer };
function assurance(actor: RequestIdentity): RequestSessionAssurance {
  return { sessionId: 'native-nfc-session', accountId: actor.accountId, credentialRevision: actor.credentialRevision,
    mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null };
}
type Method = 'list' | 'register' | 'revoke';
type Call = { method: Method; args: unknown[]; actorId: string | undefined; surface: string | undefined };
const routes = [
  { method: 'GET', path: base, source: 'list', body: undefined, response: [tagJson] },
  { method: 'POST', path: base, source: 'register', body: { code: 'bonni:nfc:00:11:22:33', label: ' Ausweis ' }, response: tagJson },
  { method: 'POST', path: base + '/' + tagId + '/revoke', source: 'revoke', body: { ignored: 'legacy field' }, response: { ok: true } },
] as const;

async function fixture(options: { surface?: 'platform' | 'local'; emergency?: boolean } = {}) {
  const surface = http(), ingress = http.Router(), calls: Call[] = [], stages: string[] = [];
  ingress.use((req, res, next) => {
    if (req.get('origin') === 'https://foreign.test') { res.status(403).json({ code: 'BROWSER_ORIGIN_FORBIDDEN' }); return; }
    next();
  });
  ingress.use(http.json({ limit: '16kb' }));
  ingress.use(createDatabaseContextMiddleware(options.surface ?? 'platform'));
  if (options.emergency) ingress.use(emergencyReadOnlyMethodGuard);
  ingress.use((req, _res, next) => {
    stages.push('current-user');
    const token = (req.get('authorization') || '').replace(/^Bearer /, ''), identity = actors[token] ?? null;
    runWithVerifiedRequestIdentity(identity, () => { setImmediate(next); }, identity && token !== 'identity-only' ? assurance(identity) : null);
  });
  ingress.use((req, res, next) => {
    stages.push('require-auth');
    if (!actors[(req.get('authorization') || '').replace(/^Bearer /, '')]) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    next();
  });
  ingress.use((req, res, next) => {
    if (/^\/api\/system\/system\/user\//i.test(req.path) && req.get('authorization') !== 'Bearer admin') {
      res.status(403).json({ error: 'FORBIDDEN', permission: 'SYSTEM_ADMIN' }); return;
    }
    stages.push('manager');
    if (req.get('authorization') === 'Bearer member') { res.status(403).json({ error: 'FORBIDDEN', permission: 'SYSTEM_ADMIN', permissions: ['SYSTEM_ADMIN', 'auth.users.write'] }); return; }
    next();
  });
  surface.locals.nativeIngress = ingress; surface.locals.nativeErrorHandler = errorHandler;
  surface.locals.nativeModules = [options.surface === 'local' ? LocalNfcManagementModule : NfcManagementModule];
  const app = await surface.createNestApplication(), source = app.get(NfcManagementSource);
  assert.equal(source.service, nfcService, 'native management uses the existing module-port singleton');
  const record = (method: Method, args: unknown[], actorId?: string) => calls.push({ method, args, actorId, surface: getDatabaseContext()?.surface });
  source.service = { ...source.service,
    async list(id) { record('list', [id]); return [structuredClone(tag)]; },
    async register(id, input, actorId) { record('register', [id, input], actorId); return structuredClone(tag); },
    async revoke(id, mediumId, actorId) { record('revoke', [id, mediumId], actorId); return { ok: true }; },
  };
  const inject = (method: 'GET' | 'POST' | 'HEAD', url: string, payload?: unknown, token = 'writer', headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: 'Bearer ' + token, ...headers }, ...(payload === undefined ? {} : { payload: payload as never }) });
  return { app, source, calls, stages, inject, close: () => app.close() };
}

test('all native NFC operations preserve 200, no-store, exact inputs and ISO public projections', async () => {
  const f = await fixture();
  try {
    for (const route of routes) for (const url of [route.path, route.path.replace('/api/system/user', '/API/SYSTEM/USER').replace('/members/', '/MEMBERS/').replace('/nfc', '/NFC').replace('/revoke', '/REVOKE') + '/']) {
      const response = await f.inject(route.method, url, route.body);
      assert.equal(response.statusCode, 200, response.body); assert.deepEqual(response.json(), route.response);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
      assert.equal(f.calls.at(-1)?.method, route.source);
      if (route.method === 'POST') assert.equal(f.calls.at(-1)?.actorId, writer.accountId);
    }
    // Code normalization belongs to the unchanged service, not a new DTO.
    assert.deepEqual(f.calls.find(call => call.method === 'register')?.args, [memberId, { code: 'bonni:nfc:00:11:22:33', label: 'Ausweis' }]);
    assert.deepEqual(f.calls.find(call => call.method === 'revoke')?.args, [memberId, tagId]);
    assert.deepEqual(f.stages.slice(0, 3), ['current-user', 'require-auth', 'manager']);
    const head = await f.inject('HEAD', base); assert.equal(head.statusCode, 200); assert.equal(head.body, '');
  } finally { await f.close(); }
});

test('the existing manager and verified-session gates run before NFC payload validation or service access', async () => {
  const f = await fixture();
  try {
    for (const [token, expected] of [['absent', 401], ['member', 403], ['identity-only', 401]] as const) {
      for (const route of routes) {
        const response = await f.inject(route.method, route.path, route.method === 'POST' ? { accountId: 'forged', roles: ['ADMIN'] } : undefined, token);
        assert.equal(response.statusCode, expected); assert.equal(f.calls.length, 0);
      }
    }
    const origin = await f.inject('POST', base, {}, 'writer', { origin: 'https://foreign.test' });
    assert.equal(origin.statusCode, 403); assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('listener aliases, nested admin ingress and emergency write denial remain unchanged', async () => {
  for (const [surface, emergency] of [['platform', false], ['local', false], ['local', true]] as const) {
    const f = await fixture({ surface, emergency });
    try {
      const prefixes = surface === 'platform' ? ['/api/system/user', '/api/system/system/user'] : ['/api/system/user', '/api/system/users', '/api/system/system/user'];
      for (const prefix of prefixes) {
        const nested = prefix === '/api/system/system/user';
        for (const route of routes) {
          const before = f.calls.length;
          const response = await f.inject(route.method, route.path.replace('/api/system/user', prefix), route.body, nested ? 'admin' : 'writer');
          if (emergency && route.method === 'POST') {
            assert.equal(response.statusCode, 405); assert.equal(response.json().error, 'EMERGENCY_BACKEND_READ_ONLY');
            assert.equal(f.calls.length, before);
          } else {
            assert.equal(response.statusCode, 200, response.body); assert.deepEqual(response.json(), route.response);
            assert.equal(f.calls.at(-1)?.surface, surface);
          }
        }
        if (nested) assert.equal((await f.inject('GET', base.replace('/api/system/user', prefix), undefined, 'writer')).statusCode, 403);
      }
      if (surface === 'platform') assert.equal((await f.inject('GET', base.replace('/api/system/user', '/api/system/users'), undefined, 'admin')).statusCode, 404);
      if (emergency) assert.equal((await f.inject('POST', base, {}, 'absent')).statusCode, 405);
    } finally { await f.close(); }
  }
});

test('registration retains strict legacy payload errors; revoke ignores body fields and parameters remain opaque', async () => {
  const f = await fixture();
  try {
    for (const body of [{}, { code: '00112233', label: ' ' }, { code: '00112233', label: 'Tag', roles: ['ADMIN'] },
      { code: '00112233', label: 'Tag', kind: 'UNKNOWN' }, { code: '00112233', label: 'Tag', loginAccountId: 1 }]) {
      const response = await f.inject('POST', base, body); assert.equal(response.statusCode, 400);
      assert.deepEqual(response.json(), { code: 'NFC_PAYLOAD_INVALID', message: 'NFC_PAYLOAD_INVALID' });
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    assert.equal(f.calls.length, 0);
    const opaqueMember = 'member.old reference', opaqueTag = 'medium.old:reference';
    const url = '/api/system/user/members/' + encodeURIComponent(opaqueMember) + '/nfc/' + encodeURIComponent(opaqueTag) + '/revoke';
    const response = await f.inject('POST', url, { memberId: 'forged', tagId: 'forged', accountId: 'forged', roles: ['ADMIN'] });
    assert.equal(response.statusCode, 200); assert.deepEqual(response.json(), { ok: true });
    assert.deepEqual(f.calls.at(-1)?.args, [opaqueMember, opaqueTag]); assert.equal(f.calls.at(-1)?.actorId, writer.accountId);
    const queried = await f.inject('GET', base + '?ignored=legacy&after=x&after=y'); assert.equal(queried.statusCode, 200);
    assert.deepEqual(f.calls.at(-1)?.args, [memberId]);
  } finally { await f.close(); }
});

test('known NFC errors keep their status and code/message envelope; arbitrary errors are redacted', async () => {
  const f = await fixture();
  try {
    for (const [status, code] of [[400, 'NFC_CODE_INVALID'], [403, 'NFC_NOT_AVAILABLE'], [404, 'NFC_NOT_FOUND'], [409, 'NFC_TAG_LIMIT'], [429, 'NFC_TRY_LATER'], [503, 'NFC_KEY_UNAVAILABLE']] as const) {
      f.source.service = { ...f.source.service, async list() { throw new NfcError(code, status); } };
      const response = await f.inject('GET', base); assert.equal(response.statusCode, status);
      assert.deepEqual(response.json(), { code, message: code }); assert.equal(response.headers['cache-control'], 'no-store');
    }
    f.source.service = { ...f.source.service, async list() { throw Object.assign(Error('private DSN and raw code'), { statusCode: 404 }); } };
    const response = await f.inject('GET', base); assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { code: 'NFC_SERVICE_UNAVAILABLE', message: 'NFC_SERVICE_UNAVAILABLE' });
    assert.equal(response.body.includes('private DSN'), false);
  } finally { await f.close(); }
});

test('extra response fields or invalid dates fail closed without leaking NFC hashes or audit actors', async () => {
  const f = await fixture();
  try {
    f.source.service = { ...f.source.service, async list() { return [{ ...tag, codeHash: 'secret-hash' }]; } };
    let response = await f.inject('GET', base); assert.equal(response.statusCode, 503); assert.equal(response.body.includes('secret-hash'), false);
    f.source.service = { ...f.source.service, async register() { return { ...tag, createdBy: 'private-audit-actor' }; } };
    response = await f.inject('POST', base, { code: '00112233', label: 'Tag' }); assert.equal(response.statusCode, 503); assert.equal(response.body.includes('private-audit-actor'), false);
    f.source.service = { ...f.source.service, async revoke() { return { ok: true, revokedBy: 'private-audit-actor' }; } };
    response = await f.inject('POST', base + '/' + tagId + '/revoke'); assert.equal(response.statusCode, 503); assert.equal(response.body.includes('private-audit-actor'), false);
    f.source.service = { ...f.source.service, async list() { return [{ ...tag, createdAt: new Date('invalid') }]; } };
    response = await f.inject('GET', base); assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { code: 'NFC_SERVICE_UNAVAILABLE', message: 'NFC_SERVICE_UNAVAILABLE' });
  } finally { await f.close(); }
});

test('shared NFC schemas retain strict input, unbounded revoked history and canonical API methods', () => {
  assert.deepEqual(nfcRegisterSchema.parse({ code: '00112233', label: ' Tag ' }), { code: '00112233', label: 'Tag' });
  assert.equal(nfcRegisterSchema.safeParse({ code: '00112233', label: 'Tag', accountId: 'forged' }).success, false);
  assert.equal(nfcTagListSchema.parse(Array.from({ length: 25 }, () => ({ ...tagJson, revokedAt: tagJson.createdAt }))).length, 25);
  assert.equal(nfcApiContracts.nfcRegister.method, 'POST'); assert.equal(nfcApiContracts.nfcRevoke.method, 'POST');
  assert.equal('body' in nfcApiContracts.nfcRevoke, false);
});
