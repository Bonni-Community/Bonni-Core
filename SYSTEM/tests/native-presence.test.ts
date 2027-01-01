import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from '@bonni/core-http';
import type { RequestIdentity, RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

process.env.MASTER_KEY ??= 'synthetic-native-presence-key-32';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/native_presence_unit';
const logs = mkdtempSync(join(tmpdir(), 'bonni-native-presence-'));
process.env.BONNI_LOG_ROOT = logs;
process.once('exit', () => rmSync(logs, { recursive: true, force: true }));
const { PresenceManagementModule, LocalPresenceManagementModule, PresenceBridgeModule, PresenceManagementSource, presenceBridgeIngressGuard } = await import('../apps/backend/dist/system/native/presence.module.js');
const { presenceService } = await import('../apps/backend/dist/platform/security/presence/index.js');
const { nfcService } = await import('../apps/backend/dist/platform/security/nfc/index.js');
const { NfcError } = await import('../apps/backend/dist/platform/security/nfc/service.js');
const { runWithVerifiedRequestIdentity } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
const { errorHandler } = await import('../apps/backend/dist/core/http/middleware/errorHandler.js');
const { createDatabaseContextMiddleware, getDatabaseContext } = await import('../apps/backend/dist/core/database/database-context.js');
const { emergencyReadOnlyMethodGuard } = await import('../apps/backend/scripts/runtime/emergency-read-only-guard.mjs');
const base = '/api/system/user/presence', bridge = '/api/bridge/presence', memberId = 'member.reference-0', bridgeId = 'bridge.reference-0';
const at = new Date('2026-12-25T07:00:00.000Z');
const state = { memberId, status: 'IN' as const, present: true, changedAt: at.toISOString(), version: 3, lastSeenAt: at.toISOString(), secondsSinceLastSeen: 0, presentUntil: '2026-12-25T08:00:00.000Z' };
const counts = { asOf: at.toISOString(), timeoutMinutes: 60, memberCount: 1, presentCount: 1, absentCount: 0, expiredCount: 0, unknownCount: 0 };
const overview = { ...counts, truncated: false, members: [{ ...state, displayName: 'Ada' }] };
const record = { id: bridgeId, label: 'Anzeige', scope: 'COUNT' as const, createdAt: at, expiresAt: new Date('2027-01-01T00:00:00.000Z'), revokedAt: null };
const recordJson = { ...record, createdAt: record.createdAt.toISOString(), expiresAt: record.expiresAt.toISOString() };
const bridgeToken = 'bonni-presence-' + 'a'.repeat(43);
const actor: RequestIdentity = { accountId: 'native-presence-writer', loginName: 'writer', type: 'MEMBER', roles: [], permissions: ['AUTH_USERS_WRITE'], allowedApps: [], personId: null, memberId: null, credentialRevision: 1 };
const actors: Record<string, RequestIdentity> = { writer: actor, admin: { ...actor, roles: ['SYSTEM_ADMIN'], permissions: [] }, member: { ...actor, permissions: [] }, 'identity-only': actor };
const assurance = (identity: RequestIdentity): RequestSessionAssurance => ({ sessionId: 'native-presence-session', accountId: identity.accountId, credentialRevision: identity.credentialRevision, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null });
type Operation = 'overview' | 'mark' | 'setTimeoutMinutes' | 'listBridges' | 'createBridge' | 'revokeBridge' | 'readBridge' | 'identify';

async function fixture(options: { surface?: 'platform' | 'local'; emergency?: boolean; bridge?: boolean } = {}) {
  const surface = http(), ingress = http.Router();
  const calls: Array<{ operation: Operation; args: unknown[]; surface: string | undefined }> = [], stages: string[] = [];
  ingress.use((req, res, next) => { if (req.get('origin') === 'https://foreign.test') { res.status(403).json({ code: 'BROWSER_ORIGIN_FORBIDDEN' }); return; } next(); });
  ingress.use(http.json({ limit: '16kb' }));
  ingress.use(createDatabaseContextMiddleware(options.surface ?? 'platform'));
  if (options.emergency) ingress.use(emergencyReadOnlyMethodGuard);
  if (options.bridge) { ingress.use(bridge, presenceBridgeIngressGuard); surface.use(bridge, presenceBridgeIngressGuard); }
  else {
    ingress.use((req, _res, next) => {
      stages.push('current-user');
      const token = (req.get('authorization') || '').replace(/^Bearer /, ''), identity = actors[token] ?? null;
      if (identity) req.auth = { accountId: identity.accountId, roles: [...identity.roles], permissions: token === 'writer' ? ['auth.users.write'] : [...identity.permissions] };
      runWithVerifiedRequestIdentity(identity, () => { setImmediate(next); }, identity && token !== 'identity-only' ? assurance(identity) : null);
    });
    ingress.use((req, res, next) => {
      stages.push('require-auth'); const token = (req.get('authorization') || '').replace(/^Bearer /, '');
      if (!actors[token]) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
      stages.push('manager'); if (token === 'member') { res.status(403).json({ error: 'FORBIDDEN' }); return; }
      const administrative = /^\/api\/system\/system\//i.test(req.originalUrl) || /\/presence\/(?:settings|bridges)(?:\/|\?|$)/i.test(req.originalUrl);
      if (administrative && token !== 'admin') { res.status(403).json({ error: 'FORBIDDEN', permission: 'SYSTEM_ADMIN' }); return; }
      next();
    });
  }
  surface.locals.nativeIngress = ingress; surface.locals.nativeErrorHandler = errorHandler;
  surface.locals.nativeModules = options.bridge ? [PresenceBridgeModule] : [options.surface === 'local' ? LocalPresenceManagementModule : PresenceManagementModule];
  const app = await surface.createNestApplication(), source = app.get(PresenceManagementSource);
  assert.equal(source.service, presenceService); assert.equal(source.nfc, nfcService);
  const note = (operation: Operation, args: unknown[]) => calls.push({ operation, args, surface: getDatabaseContext()?.surface });
  source.service = { ...source.service,
    async overview() { note('overview', []); return structuredClone(overview); },
    async mark(...args) { note('mark', args); return { ...state }; },
    async setTimeoutMinutes(...args) { note('setTimeoutMinutes', args); return { timeoutMinutes: args[0] }; },
    async listBridges() { note('listBridges', []); return [structuredClone(record)]; },
    async createBridge(...args) { note('createBridge', args); return { ...structuredClone(record), label: args[0], scope: args[1], token: bridgeToken }; },
    async revokeBridge(...args) { note('revokeBridge', args); return { ok: true }; },
    async readBridge(...args) { note('readBridge', args); if (args[0] !== 'Bearer ' + bridgeToken) throw new NfcError('PRESENCE_BRIDGE_UNAUTHORIZED', 401); return args[1] ? { asOf: counts.asOf, timeoutMinutes: counts.timeoutMinutes, ...state } : { ...counts }; },
  };
  source.nfc = { ...source.nfc, async identify(...args) { note('identify', args); return { memberId, personId: 'person.reference', accountId: null, displayName: 'Ada', assurance: 'identification-only', securityLevel: 'IDENTIFICATION_ONLY' }; } };
  await app.init();
  const inject = (method: 'GET' | 'HEAD' | 'POST' | 'DELETE' | 'PUT' | 'OPTIONS', url: string, payload?: Record<string, unknown>, token = 'admin', headers: Record<string, string> = {}) => app.inject({ method, url, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, ...(payload === undefined ? {} : { payload }) });
  return { app, source, calls, stages, inject, close: () => app.close() };
}

test('all six management leaves use injected domain singletons and unchanged response envelopes', async () => {
  const f = await fixture();
  try {
    const cases: Array<{ method: 'GET' | 'POST'; path: string; body?: Record<string, unknown>; operation: Operation; response: unknown }> = [
      { method: 'GET', path: base + '?ignored=legacy', operation: 'overview', response: overview },
      { method: 'POST', path: base, body: { memberId, status: 'IN', expectedVersion: 2 }, operation: 'mark', response: state },
      { method: 'POST', path: base + '/settings', body: { timeoutMinutes: 120 }, operation: 'setTimeoutMinutes', response: { timeoutMinutes: 120 } },
      { method: 'GET', path: base + '/bridges', operation: 'listBridges', response: [recordJson] },
      { method: 'POST', path: base + '/bridges', body: { label: ' Anzeige ', scope: 'COUNT' }, operation: 'createBridge', response: { ...recordJson, token: bridgeToken } },
      { method: 'POST', path: base + '/bridges/' + bridgeId + '/revoke', body: { ignored: 'accepted old body' }, operation: 'revokeBridge', response: { ok: true } },
    ];
    for (const route of cases) { f.calls.length = 0; const response = await f.inject(route.method, route.path, route.body); assert.equal(response.statusCode, 200, response.body); assert.deepEqual(response.json(), route.response); assert.equal(response.headers['cache-control'], 'no-store'); assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/); assert.equal(f.calls.length, 1); assert.equal(f.calls[0]!.operation, route.operation); assert.equal(f.calls[0]!.surface, 'platform'); }
  } finally { await f.close(); }
});

test('code-based marking preserves resolved Core actor and delegates identification before the same mark service', async () => {
  const f = await fixture(); try {
    const response = await f.inject('POST', base, { code: '00-11-22-33', status: 'OUT', expectedVersion: 0 }, 'writer'); assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(f.calls.map(call => call.operation), ['identify', 'mark']);
    assert.deepEqual(f.calls[0]!.args, ['00-11-22-33', { accountId: actor.accountId, roles: [], permissions: ['auth.users.write'] }]); assert.deepEqual(f.calls[1]!.args, [memberId, 'OUT', actor.accountId, 0]);
  } finally { await f.close(); }
});

test('payload strictness, XOR and numeric settings/CAS boundaries retain PRESENCE_PAYLOAD_INVALID', async () => {
  const f = await fixture(); try {
    const bad: Array<[string, Record<string, unknown>]> = [[base, {}], [base, { memberId, code: '00112233', status: 'IN' }], [base, { memberId, status: 'EXPIRED' }], [base, { memberId, status: 'IN', expectedVersion: '1' }], [base, { memberId, status: 'IN', expectedVersion: -1 }], [base, { memberId, status: 'IN', injected: true }], [base + '/settings', { timeoutMinutes: 4 }], [base + '/settings', { timeoutMinutes: 1441 }], [base + '/settings', { timeoutMinutes: '60' }], [base + '/bridges', { label: ' ', scope: 'COUNT' }], [base + '/bridges', { label: 'A', scope: 'ALL' }]];
    for (const [path, body] of bad) { const result = await f.inject('POST', path, body); assert.equal(result.statusCode, 400, result.body); assert.deepEqual(result.json(), { code: 'PRESENCE_PAYLOAD_INVALID' }); } assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('session/manager/admin ingress wins before validation and no request field creates authority', async () => {
  const f = await fixture(); try {
    for (const [token, expected] of [['', 401], ['member', 403], ['identity-only', 401]] as const) assert.equal((await f.inject('POST', base, { memberId, status: 'IN', roles: ['SYSTEM_ADMIN'] }, token, { 'x-system-admin': 'true' })).statusCode, expected);
    assert.equal((await f.inject('POST', base + '/settings', {}, 'writer')).statusCode, 403); assert.equal((await f.inject('GET', base + '/bridges', undefined, 'writer')).statusCode, 403); assert.equal((await f.inject('POST', '/api/system/system/user/presence', {}, 'writer')).statusCode, 403); assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('local plural/nested aliases, case, trailing slash and HEAD keep the listener contract', async () => {
  const f = await fixture({ surface: 'local' }); try {
    for (const path of [base, '/api/system/users/presence', '/api/system/system/user/presence', '/API/SYSTEM/USERS/PRESENCE/']) { const response = await f.inject('GET', path); assert.equal(response.statusCode, 200, response.body); assert.deepEqual(response.json(), overview); }
    const head = await f.inject('HEAD', base); assert.equal(head.statusCode, 200); assert.equal(head.body, ''); assert.ok(f.calls.every(call => call.surface === 'local'));
  } finally { await f.close(); }
  const platform = await fixture(); try { assert.equal((await platform.inject('GET', '/api/system/users/presence')).statusCode, 404); } finally { await platform.close(); }
});

test('emergency POST denial precedes authentication, validation and domain work while GET stays available', async () => {
  const f = await fixture({ surface: 'local', emergency: true }); try {
    for (const path of [base, base + '/settings', base + '/bridges', base + '/bridges/x/revoke']) { const response = await f.inject('POST', path, { malformed: true }, ''); assert.equal(response.statusCode, 405); assert.equal(response.json().error, 'EMERGENCY_BACKEND_READ_ONLY'); }
    assert.deepEqual(f.stages, []); assert.equal(f.calls.length, 0); assert.equal((await f.inject('GET', base)).statusCode, 200);
  } finally { await f.close(); }
});

test('typed conflicts, unknown errors and response private fields keep safe old error envelopes', async () => {
  const f = await fixture(); try {
    f.source.service = { ...f.source.service, mark: async () => { throw new NfcError('PRESENCE_CONFLICT', 409); } }; const conflict = await f.inject('POST', base, { memberId, status: 'IN' }); assert.equal(conflict.statusCode, 409); assert.deepEqual(conflict.json(), { code: 'PRESENCE_CONFLICT' });
    f.source.service = { ...f.source.service, overview: async () => { throw new Error('private diagnostic'); } }; const unavailable = await f.inject('GET', base); assert.equal(unavailable.statusCode, 503); assert.deepEqual(unavailable.json(), { code: 'PRESENCE_UNAVAILABLE' });
    f.source.service = { ...f.source.service, overview: async () => ({ ...overview, secret: 'must not be serialized' }) }; const badResponse = await f.inject('GET', base); assert.equal(badResponse.statusCode, 503); assert.deepEqual(badResponse.json(), { code: 'PRESENCE_UNAVAILABLE' });
  } finally { await f.close(); }
});

test('external bridge delegates scoped Bearer and IP without a Core session and preserves GET/HEAD leaves', async () => {
  const f = await fixture({ bridge: true }); try {
    const read = await f.inject('GET', bridge, undefined, bridgeToken); assert.equal(read.statusCode, 200, read.body); assert.deepEqual(read.json(), counts);
    const member = await f.inject('GET', bridge + '/members/' + memberId, undefined, bridgeToken); assert.equal(member.statusCode, 200); assert.deepEqual(member.json(), { asOf: counts.asOf, timeoutMinutes: counts.timeoutMinutes, ...state });
    assert.deepEqual(f.calls.map(call => call.args.slice(0, 2)), [['Bearer ' + bridgeToken, undefined], ['Bearer ' + bridgeToken, memberId]]); assert.ok(f.calls.every(call => typeof call.args[2] === 'string' && call.args[2]));
    const head = await f.inject('HEAD', bridge, undefined, bridgeToken); assert.equal(head.statusCode, 200); assert.equal(head.body, '');
    const denied = await f.inject('GET', bridge, undefined, ''); assert.equal(denied.statusCode, 401); assert.deepEqual(denied.json(), { code: 'PRESENCE_BRIDGE_UNAUTHORIZED' });
  } finally { await f.close(); }
});

test('bridge unknown suffixes and non-GET operations retain read-only fallback before tokens', async () => {
  const f = await fixture({ bridge: true }); try {
    for (const path of [bridge, bridge + '/members/' + memberId, bridge + '/unrecognized', bridge + '/members/' + memberId + '/extra']) for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS'] as const) { const result = await f.inject(method, path, undefined, ''); assert.equal(result.statusCode, 405, result.body); assert.equal(result.headers.allow, 'GET'); assert.equal(result.headers['cache-control'], 'no-store'); assert.deepEqual(result.json(), { code: 'PRESENCE_BRIDGE_READ_ONLY' }); }
    const get = await f.inject('GET', bridge + '/unrecognized', undefined, ''); assert.equal(get.statusCode, 405); assert.equal(get.headers.allow, 'GET'); assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});
