import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from '@bonni/core-http';
import type { RequestIdentity, RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import type { PrismaClient } from '@prisma/client';

process.env.MASTER_KEY ??= 'synthetic-native-identities-key-32';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/native_identities_unit';
const logRoot = mkdtempSync(join(tmpdir(), 'bonni-native-identities-log-'));
process.env.BONNI_LOG_ROOT = logRoot;
process.once('exit', () => rmSync(logRoot, { recursive: true, force: true }));
const { IdentitiesModule, LocalIdentitiesModule, IdentityManagementSource } = await import('../apps/backend/dist/system/native/identities.module.js');
const { identityService } = await import('../apps/backend/dist/platform/security/identities/index.js');
const { createIdentityService, IdentityError } = await import('../apps/backend/dist/platform/security/identities/service.js');
const { runWithVerifiedRequestIdentity } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
const { errorHandler } = await import('../apps/backend/dist/core/http/middleware/errorHandler.js');
const { createDatabaseContextMiddleware, getDatabaseContext } = await import('../apps/backend/dist/core/database/database-context.js');
const { emergencyReadOnlyMethodGuard } = await import('../apps/backend/scripts/runtime/emergency-read-only-guard.mjs');

const base = '/api/system/user/identities', personId = 'identity-person_reference', codeId = 'medium-code_reference';
const operationId = '10000000-0000-4000-8000-000000000001';
const reference = { identityId: personId, personId, displayName: 'Ada', memberId: null, memberStatus: null };
const credential = { id: codeId, personId, label: 'Ausweis', createdAt: new Date('2026-12-01T10:00:00.000Z'), expiresAt: null, revokedAt: null, lastUsedAt: null };
const credentialJson = { ...credential, createdAt: credential.createdAt.toISOString() };
const display = { credential, code: 'BONNI:IDENTITY:v1:' + 'a'.repeat(43), qrCodeDataUrl: 'data:image/png;base64,AA==' };
const displayJson = { ...display, credential: credentialJson };
const actor: RequestIdentity = { accountId: 'native-identity-writer', loginName: 'writer', type: 'MEMBER', roles: [], permissions: ['auth.users.write'], allowedApps: [], personId: null, memberId: null, credentialRevision: 1 };
const actors: Record<string, RequestIdentity> = { writer: actor, admin: { ...actor, roles: ['SYSTEM_ADMIN'], permissions: [] }, member: { ...actor, permissions: [] }, 'identity-only': actor };
const assurance = (identity: RequestIdentity): RequestSessionAssurance => ({ sessionId: 'native-identity-session', accountId: identity.accountId, credentialRevision: identity.credentialRevision, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null });
type Method = 'listPeople' | 'createPerson' | 'get' | 'listCodes' | 'issueCode' | 'displayCode' | 'revokeCode' | 'identify';
type Route = { method: 'GET' | 'POST'; path: string; source: Method; body?: unknown; response: unknown };
const routes: Route[] = [
  { method: 'GET', path: base + '?q=Ada&after=person-0&ignored=legacy', source: 'listPeople', response: { identities: [reference], nextCursor: null } },
  { method: 'POST', path: base, source: 'createPerson', body: { displayName: ' Ada ' }, response: reference },
  { method: 'POST', path: base + '/identify', source: 'identify', body: { code: display.code }, response: { ...reference, medium: 'QR', identificationOnly: true } },
  { method: 'GET', path: base + '/' + personId, source: 'get', response: reference },
  { method: 'GET', path: base + '/' + personId + '/codes', source: 'listCodes', response: [credentialJson] },
  { method: 'POST', path: base + '/' + personId + '/codes', source: 'issueCode', body: { label: ' Ausweis ', expiresAt: null }, response: displayJson },
  { method: 'POST', path: base + '/' + personId + '/codes/' + codeId + '/display', source: 'displayCode', body: {}, response: displayJson },
  { method: 'POST', path: base + '/' + personId + '/codes/' + codeId + '/revoke', source: 'revokeCode', body: {}, response: { revoked: true } },
];

async function fixture(options: { surface?: 'platform' | 'local'; emergency?: boolean } = {}) {
  const surface = http(), ingress = http.Router();
  const stages: string[] = [], calls: Array<{ method: Method; args: unknown[]; actor: unknown; locked: boolean; surface: string | undefined }> = [];
  const writeScope = new AsyncLocalStorage<boolean>();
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
    if (/^\/api\/system\/system\/user\/identities(?:\/|\?|$)/i.test(req.path) && req.get('authorization') !== 'Bearer admin') {
      res.status(403).json({ error: 'FORBIDDEN', permission: 'SYSTEM_ADMIN' }); return;
    }
    stages.push('manager');
    if (req.get('authorization') === 'Bearer member') { res.status(403).json({ error: 'FORBIDDEN', permission: 'SYSTEM_ADMIN', permissions: ['SYSTEM_ADMIN', 'auth.users.write'] }); return; }
    next();
  });
  surface.locals.nativeIngress = ingress; surface.locals.nativeErrorHandler = errorHandler;
  surface.locals.nativeModules = [options.surface === 'local' ? LocalIdentitiesModule : IdentitiesModule];
  const app = await surface.createNestApplication(), source = app.get(IdentityManagementSource);
  assert.equal(source.service, identityService, 'the native boundary must start with the actual app-port singleton');
  source.withWrite = async <T>(work: () => Promise<T>): Promise<T> => writeScope.run(true, async () => { stages.push('lock-enter'); try { return await work(); } finally { stages.push('lock-exit'); } });
  const record = (method: Method, args: unknown[], currentActor: unknown) => { calls.push({ method, args, actor: currentActor, locked: writeScope.getStore() === true, surface: getDatabaseContext()?.surface }); };
  source.service = { ...source.service,
    async listPeople(input, currentActor) { record('listPeople', [input], currentActor); return { identities: [reference], nextCursor: null }; },
    async createPerson(input, currentActor, id) { record('createPerson', [input, id], currentActor); return reference; },
    async get(id, currentActor) { record('get', [id], currentActor); return reference; },
    async listCodes(id, currentActor) { record('listCodes', [id], currentActor); return [structuredClone(credential)]; },
    async issueCode(id, input, currentActor) { record('issueCode', [id, input], currentActor); return structuredClone(display); },
    async displayCode(id, medium, currentActor) { record('displayCode', [id, medium], currentActor); return structuredClone(display); },
    async revokeCode(id, medium, currentActor) { record('revokeCode', [id, medium], currentActor); return { revoked: true }; },
    async identify(code, currentActor) { record('identify', [code], currentActor); return { ...reference, medium: 'QR', identificationOnly: true }; },
  };
  const inject = (method: 'GET' | 'POST', path: string, body?: unknown, token = 'writer', headers: Record<string, string> = {}) => app.inject({ method, url: path,
    headers: { authorization: 'Bearer ' + token, 'Idempotency-Key': operationId, ...headers }, ...(body === undefined ? {} : { payload: body as never }) });
  return { app, source, stages, calls, writeScope, inject, close: () => app.close() };
}

test('all eight native identity routes keep 200, aliases, trusted actors, write scope and ISO projections', async () => {
  const f = await fixture();
  try {
    for (const route of routes) for (const path of [route.path, route.path.replace(base, base.toUpperCase()).replace(/(?=\?|$)/, '/')]) {
      const response = await f.inject(route.method, path, route.body);
      assert.equal(response.statusCode, 200, `${route.method} ${path}: ${response.body}`);
      assert.deepEqual(response.json(), route.response);
      assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(response.headers.pragma, 'no-cache');
      assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
      assert.equal(f.calls.at(-1)?.method, route.source);
      assert.deepEqual(f.calls.at(-1)?.actor, actor);
      assert.equal(f.calls.at(-1)?.locked, route.method === 'POST');
    }
    assert.deepEqual(f.calls.find(call => call.method === 'createPerson')?.args, [{ displayName: 'Ada' }, operationId]);
    assert.deepEqual(f.calls.find(call => call.method === 'listPeople')?.args, [{ query: 'Ada', after: 'person-0' }]);
    assert.deepEqual(f.calls.find(call => call.method === 'issueCode')?.args, [personId, { label: 'Ausweis', expiresAt: null }]);
    const head = await f.app.inject({ method: 'HEAD', url: base + '/' + personId, headers: { authorization: 'Bearer writer' } });
    assert.equal(head.statusCode, 200); assert.equal(head.body, '');
    assert.deepEqual(f.stages.slice(0, 3), ['current-user', 'require-auth', 'manager']);
  } finally { await f.close(); }
});

test('shared auth/manager gates precede invalid input; identity-only context is not a verified session', async () => {
  const f = await fixture();
  try {
    for (const route of routes) for (const [token, status] of [['absent', 401], ['member', 403], ['identity-only', 401]] as const) {
      const response = await f.inject(route.method, route.path, route.method === 'POST' ? { accountId: 'forged', roles: ['ADMIN'] } : undefined, token);
      assert.equal(response.statusCode, status, route.path); assert.equal(f.calls.length, 0);
      assert.equal(f.stages.includes('lock-enter'), false);
    }
    const foreign = await f.inject('POST', base, {}, 'writer', { origin: 'https://foreign.test' });
    assert.equal(foreign.statusCode, 403); assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('baseline platform/local/emergency identity mount matrix preserves aliases, admin nesting, context and write fence', async () => {
  for (const [surface, emergency] of [['platform', false], ['local', false], ['local', true]] as const) {
    const f = await fixture({ surface, emergency });
    try {
      const prefixes = surface === 'platform' ? [base, '/api/system/system/user/identities']
        : [base, '/api/system/users/identities', '/api/system/system/user/identities'];
      for (const prefix of prefixes) {
        const nested = prefix === '/api/system/system/user/identities';
        for (const route of routes) {
          const before = f.calls.length;
          const path = route.path.replace(base, prefix).replace(/(?=\?|$)/, '/');
          const response = await f.inject(route.method, path, route.body, nested ? 'admin' : 'writer');
          if (emergency && route.method === 'POST') {
            assert.equal(response.statusCode, 405, `${surface}/${prefix}: ${response.body}`);
            assert.equal(response.json().error, 'EMERGENCY_BACKEND_READ_ONLY');
            assert.equal(f.calls.length, before, 'emergency blocks writes before auth, pipes, lock and service');
          } else {
            assert.equal(response.statusCode, 200, `${surface}/${prefix}: ${response.body}`);
            assert.deepEqual(response.json(), route.response);
            assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(response.headers.pragma, 'no-cache');
            assert.equal(f.calls.at(-1)?.surface, surface);
            assert.equal(f.calls.at(-1)?.method, route.source);
            assert.equal(f.calls.at(-1)?.locked, route.method === 'POST');
          }
        }
        const anonymous = await f.inject('GET', prefix, undefined, 'absent'); assert.equal(anonymous.statusCode, 401);
        const member = await f.inject('GET', prefix, undefined, 'member'); assert.equal(member.statusCode, 403);
        if (nested) {
          const writer = await f.inject('GET', prefix, undefined, 'writer'); assert.equal(writer.statusCode, 403, 'the nested System alias remains admin-only');
        } else {
          const identityOnly = await f.inject('GET', prefix, undefined, 'identity-only'); assert.equal(identityOnly.statusCode, 401, 'local controller inherits the verified-session guard');
        }
        const head = await f.app.inject({ method: 'HEAD', url: prefix.toUpperCase() + '/', headers: { authorization: 'Bearer admin' } });
        assert.equal(head.statusCode, 200); assert.equal(head.body, '');
      }
      if (surface === 'platform') {
        const before = f.calls.length;
        const absent = await f.inject('GET', '/api/system/users/identities', undefined, 'admin');
        assert.equal(absent.statusCode, 404, 'platform never had the plural local alias'); assert.equal(f.calls.length, before);
      }
      if (emergency) {
        const denied = await f.inject('POST', '/api/system/users/identities', {}, 'absent');
        assert.equal(denied.statusCode, 405, 'emergency method guard remains before authentication');
      }
      f.source.service = { ...f.source.service, async get() { return { codeHash: 'private-value' } as never; } };
      const corrupt = await f.inject('GET', base + '/' + personId);
      assert.equal(corrupt.statusCode, 503, 'all listener controllers inherit strict response validation');
      assert.deepEqual(corrupt.json(), { code: 'IDENTITY_SERVICE_UNAVAILABLE' });
    } finally { await f.close(); }
  }
});

test('every POST enters the existing erasure write lock before body/header/actor validation', async () => {
  const f = await fixture();
  try {
    let actorsRead = 0;
    f.source.readActor = () => { actorsRead++; return actor; };
    f.source.withWrite = async () => { throw Object.assign(Error('private erasure detail'), { code: 'ERASURE_SUBJECT_FROZEN' }); };
    for (const route of routes.filter(route => route.method === 'POST')) {
      const response = await f.inject('POST', route.path, { invalid: true }, 'writer', { 'Idempotency-Key': 'bad' });
      assert.equal(response.statusCode, 423); assert.deepEqual(response.json(), { code: 'ERASURE_SUBJECT_FROZEN' });
      assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(response.headers.pragma, 'no-cache');
    }
    assert.equal(actorsRead, 0); assert.equal(f.calls.length, 0);
    f.source.withWrite = async work => work();
    const invalidBody = await f.inject('POST', base, { displayName: 'Ada', roles: ['ADMIN'] });
    assert.equal(invalidBody.statusCode, 400); assert.equal(actorsRead, 0);
    const invalidHeader = await f.inject('POST', base, { displayName: 'Ada' }, 'writer', { 'Idempotency-Key': '' });
    assert.equal(invalidHeader.statusCode, 400); assert.deepEqual(invalidHeader.json(), { code: 'IDENTITY_INPUT_INVALID' });
    assert.equal(actorsRead, 1, 'body then actor then idempotency header is the captured order');
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('identity IDs and q/after keep service validation, ignored query fields and precise legacy errors', async () => {
  const f = await fixture();
  try {
    const reject = () => { throw Error('DATABASE_MUST_NOT_BE_REACHED'); };
    const db = { person: { findUnique: reject, findMany: reject }, $transaction: reject } as unknown as PrismaClient;
    f.source.service = createIdentityService(db, 'synthetic-identity-validation-key-32', { assertPersonAvailable: async () => {} });
    for (const [path, code] of [[base + '?after=bad%20id', 'IDENTITY_ID_INVALID'], [base + '?after=a&after=b', 'IDENTITY_ID_INVALID'],
      [base + '?q=a&q=b', 'IDENTITY_INPUT_INVALID'], [base + '?q=' + 'x'.repeat(161), 'IDENTITY_INPUT_INVALID'], [base + '/bad%20id', 'IDENTITY_ID_INVALID']] as const) {
      const response = await f.inject('GET', path); assert.equal(response.statusCode, 400); assert.deepEqual(response.json(), { code });
    }
    const expiry = await f.inject('POST', base + '/' + personId + '/codes', { label: 'Ausweis', expiresAt: '2027-02-30T12:00:00Z' });
    assert.equal(expiry.statusCode, 400); assert.deepEqual(expiry.json(), { code: 'IDENTITY_EXPIRY_INVALID' });
    const idBeforeExpiry = await f.inject('POST', base + '/bad%20id/codes', { label: 'Ausweis', expiresAt: 'not-a-date' });
    assert.equal(idBeforeExpiry.statusCode, 400); assert.deepEqual(idBeforeExpiry.json(), { code: 'IDENTITY_ID_INVALID' });
  } finally { await f.close(); }
});

test('unknown/private response fields fail closed on every route instead of exposing code hashes or database details', async () => {
  const f = await fixture();
  try {
    for (const route of routes) {
      const original = f.source.service;
      f.source.service = { ...original, [route.source]: async () => ({ privateDocument: 'synthetic-secret', codeHash: 'must-not-leak' }) };
      const response = await f.inject(route.method, route.path, route.body);
      assert.equal(response.statusCode, 503, `${route.method} ${route.path}`); assert.deepEqual(response.json(), { code: 'IDENTITY_SERVICE_UNAVAILABLE' });
      assert.equal(response.body.includes('must-not-leak'), false); assert.equal(response.body.includes('synthetic-secret'), false);
      f.source.service = original;
    }
    f.source.service = { ...f.source.service, async listCodes() { return [{ ...credential, codeHash: 'private-hash' }]; } };
    const hash = await f.inject('GET', base + '/' + personId + '/codes');
    assert.equal(hash.statusCode, 503); assert.equal(hash.body.includes('private-hash'), false);
  } finally { await f.close(); }
});

test('known identity status codes stay code-only; unknown and non-Identity errors stay redacted 503', async () => {
  const f = await fixture();
  try {
    for (const [status, code] of [[400, 'IDENTITY_ID_INVALID'], [401, 'IDENTITY_UNAUTHENTICATED'], [403, 'IDENTITY_FORBIDDEN'], [404, 'IDENTITY_NOT_FOUND'], [409, 'IDENTITY_REQUEST_CHANGED'], [429, 'IDENTITY_TRY_LATER'], [503, 'IDENTITY_KEY_UNAVAILABLE']] as const) {
      f.source.service = { ...f.source.service, async get() { throw new IdentityError(code, status); } };
      const response = await f.inject('GET', base + '/' + personId); assert.equal(response.statusCode, status); assert.deepEqual(response.json(), { code });
    }
    f.source.service = { ...f.source.service, async get() { throw Object.assign(Error('private-DSN-and-code'), { statusCode: 404 }); } };
    const response = await f.inject('GET', base + '/' + personId); assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { code: 'IDENTITY_SERVICE_UNAVAILABLE' });
  } finally { await f.close(); }
});
