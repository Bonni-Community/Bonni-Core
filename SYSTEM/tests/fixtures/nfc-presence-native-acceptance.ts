import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { collectRoutes } from '@bonni/core-http';
import pg from 'pg';
import { getServerPrismaClient } from '../../apps/backend/dist/core/database/database.js';
import { getDataDomainConnectionString } from '../../apps/backend/dist/core/database/data-domain-routing.js';
import { hashExactLocalPassword } from '../../apps/backend/dist/core/modules/identity/local-password-policy.js';
import { nfcService } from '../../apps/backend/dist/platform/security/nfc/index.js';
import { presenceService } from '../../apps/backend/dist/platform/security/presence/index.js';
import { NfcManagementSource } from '../../apps/backend/dist/system/native/nfc.module.js';
import { PresenceManagementSource } from '../../apps/backend/dist/system/native/presence.module.js';

type Json = Record<string, unknown>;
function record(value: unknown): Json { assert.ok(value && typeof value === 'object' && !Array.isArray(value)); return value as Json; }
function rows(value: unknown): Json[] { assert.ok(Array.isArray(value)); return value.map(record); }
function numeric(value: unknown): number { assert.equal(typeof value, 'number'); return value as number; }
function iso(value: unknown): void { assert.equal(typeof value, 'string'); assert.ok(Number.isFinite(Date.parse(value as string))); }
function safeCode(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'UNSPECIFIED';
  const code = (value as Json).code; return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'UNSPECIFIED';
}
const userBases = ['/api/system/user', '/api/system/users', '/api/system/system/user'] as const;
export type NfcPresenceAcceptanceContext = { completed: string[]; memberId: string; managerToken: string; memberToken: string; bridgeToken: string };
function client(origin: string, label: string, completed: string[], defaultToken: string) {
  return async (name: string, method: string, path: string, expected = 200, body?: unknown, accessToken = defaultToken, extra: Record<string, string> = {}) => {
    const response = await fetch(new URL(path, origin), { method,
      headers: { ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'Request-Id': 'caller-controlled', ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text(), data: unknown = text ? JSON.parse(text) : null;
    assert.equal(response.status, expected, `${label}/${name}: ${method} ${path}; code=${safeCode(data)}`);
    assert.match(response.headers.get('request-id') || '', /^[a-f0-9-]{36}$/); assert.notEqual(response.headers.get('request-id'), 'caller-controlled');
    assert.equal(response.headers.get('x-request-id'), response.headers.get('request-id'));
    completed.push(`${label}-nfc-presence-${name}`); return { response, data };
  };
}
function assertNativeOwnership(instance: NestFastifyApplication) {
  assert.equal(instance.get(NfcManagementSource).service, nfcService);
  assert.equal(instance.get(PresenceManagementSource).service, presenceService);
  assert.equal(instance.get(PresenceManagementSource).nfc, nfcService);
  const legacy = collectRoutes(instance.get('CORE_HTTP_SURFACE'));
  assert.equal(legacy.some(route => /\/api\/system\/(?:system\/)?(?:user|users)\/(?:presence(?:\/|$)|members\/[^/]+\/nfc(?:\/|$))/i.test(route.path)), false, 'NFC/presence business handlers must not remain in generated adapter controllers');
  assert.equal(legacy.some(route => /^\/api\/bridge\/presence(?:\/|$)/i.test(route.path)), false, 'external presence handlers must be native');
}

/** Real TCP ingress and Core transactions in the signed disposable distribution. */
export async function assertNativeNfcPresenceAcceptance(instance: NestFastifyApplication, origin: string, administratorToken: string): Promise<NfcPresenceAcceptanceContext> {
  assertNativeOwnership(instance);
  const completed: string[] = [], suffix = randomUUID().replaceAll('-', '').slice(0, 14);
  const db = getServerPrismaClient('core'), request = client(origin, 'platform', completed, administratorToken);
  const provider = await db.authProvider.findUniqueOrThrow({ where: { key: 'local' } });
  const password = 'Synthetic!NativeNfcPresence2026', passwordHash = await hashExactLocalPassword(password, 4);
  async function actor(label: string, permissions: string[]) {
    const person = await db.person.create({ data: { displayName: `Synthetic NFC ${label} ${suffix}` } });
    const account = await db.account.create({ data: { loginName: `native-${label}-${suffix}`, type: 'MEMBER', passwordHash, personId: person.id, authProviderId: provider.id } });
    const role = await db.role.create({ data: { key: `native-${label}-${suffix}`, label: 'Disposable native migration role' } });
    await db.accountRole.create({ data: { accountId: account.id, roleId: role.id } });
    for (const key of permissions) {
      const permission = await db.permission.upsert({ where: { key }, create: { key, label: key }, update: {} });
      await db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    }
    const login = record((await request(`login-${label}`, 'POST', '/api/auth/login', 200, { login: account.loginName, password }, '')).data);
    assert.equal(typeof login.accessToken, 'string'); return { account, token: login.accessToken as string };
  }
  const manager = await actor('manager', ['auth.users.write']), ordinary = await actor('member', []);
  const person = await db.person.create({ data: { id: `native-person-${suffix}`, displayName: `Synthetic NFC member ${suffix}` } });
  const member = await db.memberProfile.create({ data: { id: `native-member.${suffix}`, personId: person.id } });
  const base = `${userBases[0]}/members/${member.id}/nfc`, presence = `${userBases[0]}/presence`;
  const nfcCode = '04' + randomUUID().replaceAll('-', '').slice(0, 14), register = { code: nfcCode, label: '  Native scanner  ' };
  const nfcError = (code: string) => ({ code, message: code });
  await request('nfc-anonymous', 'GET', base, 401, undefined, '');
  await request('nfc-member-before-body', 'POST', base, 403, {}, ordinary.token);
  await request('presence-member-before-body', 'POST', presence, 403, {}, ordinary.token);
  await request('nested-manager-before-body', 'POST', `${userBases[2]}/presence`, 403, {}, manager.token);
  await request('settings-admin-before-body', 'POST', `${presence}/settings`, 403, {}, manager.token);
  await request('bridge-admin-before-body', 'POST', `${presence}/bridges`, 403, {}, manager.token);
  await request('list-bridges-admin', 'GET', `${presence}/bridges`, 403, undefined, manager.token);
  for (const [name, path] of [['nfc', base], ['presence', presence]] as const) {
    await request(`${name}-unknown-auth`, 'GET', path + '/unknown', 401, undefined, '');
    await request(`${name}-unknown-member`, 'GET', path + '/unknown', 403, undefined, ordinary.token);
    await request(`${name}-unknown-manager`, 'GET', path + '/unknown', 403, undefined, manager.token);
    await request(`${name}-unknown-admin`, 'GET', path + '/unknown', 404);
    await request(`${name}-unsupported-method-auth`, 'PUT', path, 401, undefined, '');
    await request(`${name}-unsupported-method-manager`, 'PUT', path, 403, undefined, manager.token);
    await request(`${name}-unsupported-method-admin`, 'PUT', path, 404);
  }
  await request('nfc-nested-unknown-manager', 'GET', `${userBases[2]}/members/${member.id}/nfc/unknown`, 403, undefined, manager.token);
  await request('presence-nested-unknown-manager', 'GET', `${userBases[2]}/presence/unknown`, 403, undefined, manager.token);
  for (const [name, path] of [
    ['user', '/api/system/%75ser/presence'], ['presence', `${userBases[0]}/%70resence`],
    ['nfc', `${userBases[0]}/members/${member.id}/%6efc`],
  ] as const) await request(`encoded-prefix-${name}-ordinary`, 'POST', path, 403, {}, ordinary.token);
  await request('encoded-nested-prefix-manager', 'POST', '/api/system/system/%75ser/presence', 403, {}, manager.token);
  for (const [name, method, leaf, body] of [
    ['settings', 'POST', '/%73ettings', {}], ['bridges-read', 'GET', '/%62ridges', undefined], ['bridges-create', 'POST', '/%62ridges', {}],
  ] as const) {
    await request(`encoded-leaf-${name}-manager`, method, presence + leaf, 403, body, manager.token);
    await request(`encoded-leaf-${name}-ordinary`, method, presence + leaf, 403, body, ordinary.token);
  }
  assert.deepEqual((await request('nfc-input', 'POST', base, 400, { ...register, roles: ['ADMIN'] }, manager.token)).data, nfcError('NFC_PAYLOAD_INVALID'));
  const registered = record((await request('nfc-register', 'POST', base, 200, register, manager.token)).data);
  assert.equal(registered.label, 'Native scanner'); assert.equal(registered.memberId, member.id); assert.equal(registered.kind, 'NFC');
  assert.equal(registered.loginAccountId, null); iso(registered.createdAt); assert.equal(registered.revokedAt, null); assert.equal(registered.lastUsedAt, null);
  assert.equal(Object.hasOwn(registered, 'codeHash'), false); assert.equal(Object.hasOwn(registered, 'code'), false); assert.equal(typeof registered.id, 'string');
  assert.equal((await db.securityNfcTag.findUniqueOrThrow({ where: { id: registered.id as string } })).createdBy, manager.account.id);
  const list = await request('nfc-list-case-slash', 'GET', `/API/SYSTEM/USER/MEMBERS/${member.id}/NFC/`, 200, undefined, manager.token);
  assert.equal(list.response.headers.get('cache-control'), 'no-store'); assert.ok(rows(list.data).some(tag => tag.id === registered.id));
  assert.deepEqual((await request('nfc-duplicate', 'POST', base, 409, { ...register, code: 'BONNI:NFC:' + nfcCode.toLowerCase() }, manager.token)).data, nfcError('NFC_ALREADY_ASSIGNED'));
  assert.deepEqual((await request('nfc-invalid-code', 'POST', base, 400, { code: 'invalid-code', label: 'Invalid medium' }, manager.token)).data, nfcError('NFC_CODE_INVALID'));
  assert.deepEqual((await request('nfc-domain-label', 'POST', base, 400, { code: '0411223344556677', label: 'Invalid\nlabel' }, manager.token)).data, nfcError('NFC_LABEL_INVALID'));
  assert.deepEqual((await request('nfc-foreign-account', 'POST', base, 400, { code: '0411223344556678', label: 'Wrong account', loginAccountId: manager.account.id }, manager.token)).data, nfcError('NFC_ACCOUNT_INVALID'));
  assert.deepEqual((await request('nfc-missing-list', 'GET', `${userBases[0]}/members/unknown.member.${suffix}/nfc`, 200, undefined, manager.token)).data, []);
  assert.deepEqual((await request('nfc-missing-revoke', 'POST', `${base}/unknown.tag/revoke`, 404, { ignored: 'legacy' }, manager.token)).data, nfcError('NFC_NOT_FOUND'));
  // Only the isolated administrator adds this temporary fault. The actual
  // service must roll back a tag insert when its own audit commit fails.
  assert.ok(process.env.BONNI_TEST_ADMIN_DATABASE_URL);
  const adminUrl = new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL!);
  adminUrl.pathname = new URL(getDataDomainConnectionString('core', 'normal', adminUrl.href)).pathname;
  const admin = new pg.Pool({ connectionString: adminUrl.href, max: 1 });
  const fault = `native_nfc_audit_${suffix}`, auditCount = await db.auditLog.count({ where: { event: 'NFC_REGISTERED', accountId: manager.account.id } });
  let createdFunction = false, createdTrigger = false;
  try {
    await admin.query(`CREATE FUNCTION core.${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event = 'NFC_REGISTERED' THEN RAISE EXCEPTION 'SYNTHETIC_NFC_AUDIT_REJECTED'; END IF; RETURN NEW; END; $$`); createdFunction = true;
    await admin.query(`CREATE TRIGGER ${fault} BEFORE INSERT ON core."AuditLog" FOR EACH ROW EXECUTE FUNCTION core.${fault}()`); createdTrigger = true;
    assert.deepEqual((await request('nfc-atomic-rollback', 'POST', base, 503, { code: '0411223344556679', label: `Rollback ${suffix}` }, manager.token)).data, nfcError('NFC_SERVICE_UNAVAILABLE'));
    assert.equal(await db.securityNfcTag.count({ where: { memberId: member.id, label: `Rollback ${suffix}` } }), 0);
    assert.equal(await db.auditLog.count({ where: { event: 'NFC_REGISTERED', accountId: manager.account.id } }), auditCount);
  } finally {
    try { if (createdTrigger) await admin.query(`DROP TRIGGER ${fault} ON core."AuditLog"`); if (createdFunction) await admin.query(`DROP FUNCTION core.${fault}()`); }
    finally { await admin.end(); }
  }
  const before = record((await request('presence-manager-overview', 'GET', presence, 200, undefined, manager.token)).data);
  const initialTimeout = numeric(before.timeoutMinutes); iso(before.asOf); assert.ok(Array.isArray(before.members));
  rows((await request('nfc-nested-admin-alias', 'GET', `${userBases[2]}/members/${member.id}/nfc`)).data);
  iso(record((await request('presence-nested-admin-alias', 'GET', `${userBases[2]}/presence`)).data).asOf);
  await request('nfc-no-platform-plural-alias', 'GET', `${userBases[1]}/members/${member.id}/nfc`, 404);
  await request('presence-no-platform-plural-alias', 'GET', `${userBases[1]}/presence`, 404);
  assert.equal((await request('nfc-head-case-slash', 'HEAD', `/API/SYSTEM/USER/MEMBERS/${member.id}/NFC/`, 200, undefined, manager.token)).data, null);
  assert.equal((await request('presence-head-case-slash', 'HEAD', '/API/SYSTEM/USER/PRESENCE/', 200, undefined, manager.token)).data, null);
  assert.deepEqual((await request('presence-xor', 'POST', presence, 400, { memberId: member.id, code: nfcCode, status: 'IN' }, manager.token)).data, { code: 'PRESENCE_PAYLOAD_INVALID' });
  assert.deepEqual((await request('presence-unknown-field', 'POST', presence, 400, { memberId: member.id, status: 'IN', roles: ['ADMIN'] }, manager.token)).data, { code: 'PRESENCE_PAYLOAD_INVALID' });
  const marked = record((await request('presence-in', 'POST', presence, 200, { memberId: member.id, status: 'IN', expectedVersion: 0 }, manager.token)).data);
  assert.equal(marked.memberId, member.id); assert.equal(marked.status, 'IN'); assert.equal(marked.present, true); assert.equal(marked.version, 1);
  iso(marked.changedAt); iso(marked.lastSeenAt); iso(marked.presentUntil);
  assert.deepEqual((await request('presence-cas-conflict', 'POST', presence, 409, { memberId: member.id, status: 'OUT', expectedVersion: 0 }, manager.token)).data, { code: 'PRESENCE_CONFLICT' });
  assert.equal((await db.securityMemberPresence.findUniqueOrThrow({ where: { memberId: member.id } })).version, 1);
  const byScanner = record((await request('presence-by-nfc', 'POST', presence, 200, { code: nfcCode, status: 'OUT', expectedVersion: 1 }, manager.token)).data);
  assert.equal(byScanner.version, 2); assert.equal(byScanner.status, 'OUT'); assert.equal(byScanner.presentUntil, null);
  assert.ok((await db.securityNfcTag.findUniqueOrThrow({ where: { id: registered.id as string } })).lastUsedAt);
  const repeated = record((await request('presence-out-idempotent-before-cas', 'POST', presence, 200, { memberId: member.id, status: 'OUT', expectedVersion: 0 }, manager.token)).data);
  assert.equal(repeated.version, 2, 'existing non-IN repeat precedes the version check');
  assert.deepEqual((await request('presence-missing', 'POST', presence, 404, { memberId: `unknown.member.${suffix}`, status: 'IN' }, manager.token)).data, { code: 'PRESENCE_MEMBER_UNAVAILABLE' });
  assert.deepEqual((await request('settings-range', 'POST', `${presence}/settings`, 400, { timeoutMinutes: 4 })).data, { code: 'PRESENCE_PAYLOAD_INVALID' });
  assert.deepEqual((await request('settings-admin', 'POST', `${presence}/settings`, 200, { timeoutMinutes: 120 })).data, { timeoutMinutes: 120 });
  assert.deepEqual((await request('encoded-settings-admin', 'POST', `${presence}/%73ettings`, 200, { timeoutMinutes: 120 })).data, { timeoutMinutes: 120 });
  assert.equal(record((await request('presence-updated-settings', 'GET', presence)).data).timeoutMinutes, 120);
  const bridgeBase = '/api/bridge/presence';
  const countBridge = record((await request('bridge-create-count', 'POST', `${presence}/bridges`, 200, { label: 'Native count bridge', scope: 'COUNT' })).data);
  const membersBridge = record((await request('bridge-create-members', 'POST', `${presence}/bridges`, 200, { label: 'Native member bridge', scope: 'MEMBERS' })).data);
  assert.equal(typeof countBridge.token, 'string'); assert.equal(typeof membersBridge.token, 'string');
  assert.match(countBridge.token as string, /^bonni-presence-[A-Za-z0-9_-]{43}$/); iso(countBridge.createdAt); iso(countBridge.expiresAt);
  const bridges = rows((await request('bridge-list', 'GET', `${presence}/bridges`)).data);
  assert.ok(rows((await request('encoded-bridges-admin', 'GET', `${presence}/%62ridges`)).data).some(bridge => bridge.id === countBridge.id));
  assert.ok(bridges.some(bridge => bridge.id === countBridge.id)); assert.ok(bridges.every(bridge => !Object.hasOwn(bridge, 'token') && !Object.hasOwn(bridge, 'tokenHash')));
  assert.notEqual((await db.securityPresenceBridge.findUniqueOrThrow({ where: { id: countBridge.id as string } })).tokenHash, countBridge.token);
  assert.deepEqual((await request('bridge-anonymous', 'GET', bridgeBase, 401, undefined, '')).data, { code: 'PRESENCE_BRIDGE_UNAUTHORIZED' });
  assert.deepEqual((await request('bridge-core-session-is-not-bridge', 'GET', bridgeBase, 401)).data, { code: 'PRESENCE_BRIDGE_UNAUTHORIZED' });
  const counts = record((await request('bridge-count', 'GET', '/API/BRIDGE/PRESENCE/', 200, undefined, countBridge.token as string)).data);
  iso(counts.asOf); assert.equal(counts.timeoutMinutes, 120); assert.ok(numeric(counts.memberCount) >= 1); assert.equal(Object.hasOwn(counts, 'members'), false);
  assert.deepEqual((await request('bridge-count-no-members', 'GET', `${bridgeBase}/members/${member.id}`, 403, undefined, countBridge.token as string)).data, { code: 'PRESENCE_BRIDGE_SCOPE_DENIED' });
  const bridgeMember = record((await request('bridge-members', 'GET', `${bridgeBase}/members/${member.id}`, 200, undefined, membersBridge.token as string)).data);
  assert.equal(bridgeMember.memberId, member.id); assert.equal(bridgeMember.status, 'OUT'); assert.equal(Object.hasOwn(bridgeMember, 'displayName'), false);
  assert.equal((await request('bridge-head', 'HEAD', bridgeBase, 200, undefined, countBridge.token as string)).data, null);
  for (const [name, method, path] of [['write', 'POST', bridgeBase], ['unknown', 'GET', bridgeBase + '/unknown'], ['nested-write', 'DELETE', bridgeBase + '/members/unknown.member']] as const) {
    const blocked = await request(`bridge-${name}`, method, path, 405, undefined, '');
    assert.equal(blocked.response.headers.get('allow'), 'GET'); assert.equal(blocked.response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(blocked.data, { code: 'PRESENCE_BRIDGE_READ_ONLY' });
  }
  assert.equal(record((await request('bridge-origin', 'GET', bridgeBase, 403, undefined, membersBridge.token as string, { origin: 'https://foreign.invalid' })).data).code, 'BROWSER_ORIGIN_FORBIDDEN');
  await request('encoded-revoke-manager', 'POST', `${presence}/bridges/${countBridge.id}/%72evoke`, 403, { ignored: 'legacy' }, manager.token);
  await request('encoded-revoke-ordinary', 'POST', `${presence}/bridges/${countBridge.id}/%72evoke`, 403, { ignored: 'legacy' }, ordinary.token);
  assert.deepEqual((await request('encoded-revoke-admin', 'POST', `${presence}/bridges/${countBridge.id}/%72evoke`, 200, { ignored: 'legacy' })).data, { ok: true });
  assert.deepEqual((await request('bridge-revoke', 'POST', `${presence}/bridges/${countBridge.id}/revoke`, 200, { ignored: 'legacy' })).data, { ok: true });
  assert.deepEqual((await request('bridge-revoke-replay', 'POST', `${presence}/bridges/${countBridge.id}/revoke`, 200, { ignored: true })).data, { ok: true });
  assert.deepEqual((await request('bridge-revoked', 'GET', bridgeBase, 401, undefined, countBridge.token as string)).data, { code: 'PRESENCE_BRIDGE_UNAUTHORIZED' });
  assert.deepEqual((await request('nfc-revoke', 'POST', `${base}/${registered.id}/revoke`, 200, { ignored: 'legacy' }, manager.token)).data, { ok: true });
  assert.deepEqual((await request('nfc-revoke-replay', 'POST', `${base}/${registered.id}/revoke`, 200, { ignored: true }, manager.token)).data, { ok: true });
  const revoked = rows((await request('nfc-revoked-list', 'GET', base, 200, undefined, manager.token)).data).find(tag => tag.id === registered.id);
  assert.ok(revoked); iso(revoked.revokedAt);
  assert.equal(await db.auditLog.count({ where: { event: 'NFC_REVOKED', targetId: registered.id as string } }), 1);
  assert.deepEqual((await request('presence-revoked-nfc', 'POST', presence, 403, { code: nfcCode, status: 'IN' }, manager.token)).data, { code: 'NFC_NOT_AVAILABLE' });
  await request('settings-restore', 'POST', `${presence}/settings`, 200, { timeoutMinutes: initialTimeout });
  // Exercise the real scoped-token rate guard last. Local and emergency must
  // never invoke this platform-only service, so they cannot share its budget.
  let rateLimited = false;
  for (let attempt = 0; attempt < 121; attempt++) {
    const response = await fetch(new URL(bridgeBase, origin), { headers: { authorization: `Bearer ${membersBridge.token}` } });
    if (response.status === 429) { assert.deepEqual(await response.json(), { code: 'NFC_TRY_LATER' }); rateLimited = true; break; }
    assert.equal(response.status, 200); await response.arrayBuffer();
  }
  assert.equal(rateLimited, true); completed.push('platform-nfc-presence-bridge-existing-rate-limit');
  return { completed, memberId: member.id, managerToken: manager.token, memberToken: ordinary.token, bridgeToken: membersBridge.token as string };
}

/** Preserve each old alias on separately listening local/emergency surfaces. */
export async function assertNativeNfcPresenceListenerAcceptance(instance: NestFastifyApplication, origin: string,
  administratorToken: string, fixture: NfcPresenceAcceptanceContext, kind: 'local' | 'emergency'): Promise<string[]> {
  assertNativeOwnership(instance);
  const completed: string[] = [], request = client(origin, kind, completed, administratorToken);
  for (const [index, base] of userBases.entries()) {
    rows((await request(`nfc-alias-${index}`, 'GET', `${base}/members/${fixture.memberId}/nfc`)).data);
    const overview = record((await request(`presence-alias-${index}`, 'GET', `${base}/presence`)).data); iso(overview.asOf); assert.ok(Array.isArray(overview.members));
    if (index < 2) await request(`manager-alias-${index}`, 'GET', `${base}/presence`, 200, undefined, fixture.managerToken);
    else await request('nested-manager-denied', 'GET', `${base}/presence`, 403, undefined, fixture.managerToken);
  }
  await request('member-denied-before-input', 'POST', `${userBases[0]}/presence`, kind === 'emergency' ? 405 : 403, {}, fixture.memberToken);
  for (const [name, path] of [
    ['plural-user', '/api/system/%75sers/presence'], ['plural-presence', '/api/system/users/%70resence'],
    ['canonical-user', '/api/system/%75ser/presence'], ['plural-nfc', `/api/system/users/members/${fixture.memberId}/%6efc`],
  ] as const) await request(`encoded-prefix-${name}-ordinary`, 'POST', path, kind === 'emergency' ? 405 : 403, {}, fixture.memberToken);
  await request('encoded-nested-manager', 'GET', '/api/system/system/%75ser/presence', 403, undefined, fixture.managerToken);
  await request('encoded-local-leaf-manager', 'GET', '/api/system/users/presence/%62ridges', 403, undefined, fixture.managerToken);
  await request('encoded-local-leaf-ordinary', 'GET', '/api/system/users/presence/%62ridges', 403, undefined, fixture.memberToken);
  assert.equal((await request('nfc-head-case-slash', 'HEAD', `/API/SYSTEM/USERS/MEMBERS/${fixture.memberId}/NFC/`, 200)).data, null);
  assert.equal((await request('presence-head-case-slash', 'HEAD', '/API/SYSTEM/USERS/PRESENCE/', 200)).data, null);
  for (const path of ['/api/bridge/presence', `/api/bridge/presence/members/${fixture.memberId}`, '/api/bridge/presence/unknown'])
    await request('no-platform-bridge-' + path.split('/').at(-1), 'GET', path, 404, undefined, fixture.bridgeToken);
  if (kind === 'local') {
    const path = `${userBases[1]}/members/${fixture.memberId}/nfc`;
    const tag = record((await request('register-local-barcode', 'POST', path, 200,
      { code: `native.local.${randomUUID()}`, kind: 'BARCODE', label: 'Native local barcode' }, fixture.managerToken)).data);
    assert.equal(tag.kind, 'BARCODE'); iso(tag.createdAt);
    assert.deepEqual((await request('revoke-local-barcode', 'POST', `${path}/${tag.id}/revoke`, 200, { ignored: true }, fixture.managerToken)).data, { ok: true });
  } else {
    for (const [index, base] of userBases.entries()) {
      for (const [name, suffix, body] of [
        ['nfc-register', `/members/${fixture.memberId}/nfc`, {}], ['nfc-revoke', `/members/${fixture.memberId}/nfc/opaque.tag/revoke`, {}],
        ['presence-mark', '/presence', {}], ['presence-settings', '/presence/settings', {}],
        ['presence-bridge', '/presence/bridges', {}], ['presence-bridge-revoke', '/presence/bridges/opaque.bridge/revoke', {}],
      ] as const) await request(`${index}-${name}-before-auth`, 'POST', base + suffix, 405, body, '');
    }
  }
  return completed;
}
