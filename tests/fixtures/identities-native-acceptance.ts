import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { collectRoutes } from '@bonni/core-http';
import pg from 'pg';
import { identityReferenceSchema, identityListResponseSchema, identityCodeListSchema,
  identityCodeDisplaySchema, identityIdentificationSchema, identityRevokedSchema } from '@bonni/core-contracts';
import { getServerPrismaClient, getDatabaseContext } from '../../apps/backend/dist/core/database/database.js';
import { identityService } from '../../apps/backend/dist/platform/security/identities/index.js';
import { IdentityManagementSource } from '../../apps/backend/dist/system/native/identities.module.js';
import { getDataDomainConnectionString } from '../../apps/backend/dist/core/database/data-domain-routing.js';

/** Real TCP/authentication ingress, native controller and disposable Core DB. */
export async function assertNativeIdentitiesAcceptance(instance: NestFastifyApplication, origin: string, token: string): Promise<string[]> {
  const completed: string[] = [], base = '/api/system/user/identities';
  assert.equal(collectRoutes(instance.get('CORE_HTTP_SURFACE')).some(route => /^\/api\/system\/user\/identities(?:\/|$)/i.test(route.path)), false);
  const source = instance.get(IdentityManagementSource);
  assert.equal(source.service, identityService, 'native administration and the app port must share the same service');
  const db = getServerPrismaClient('core');
  async function request(name: string, method: string, path: string, status = 200, body?: unknown, extra: Record<string, string> = {}) {
    const response = await fetch(new URL(path, origin), { method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'Request-Id': 'caller-controlled', ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    assert.equal(response.status, status, `identities/${name}: unexpected status ${response.status}`);
    assert.match(response.headers.get('request-id') || '', /^[a-f0-9-]{36}$/);
    assert.notEqual(response.headers.get('request-id'), 'caller-controlled');
    if (status === 200) {
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('pragma'), 'no-cache');
    }
    completed.push(`platform-identities-${name}`);
    return JSON.parse(text) as unknown;
  }
  await request('anonymous', 'GET', base, 401, undefined, { authorization: '' });
  await request('invalid-token', 'GET', base, 401, undefined, { authorization: 'Bearer invalid-synthetic-identity-token' });
  const foreign = await fetch(new URL(base, origin), { headers: { authorization: `Bearer ${token}`, origin: 'https://foreign.invalid' } });
  assert.equal(foreign.status, 403); assert.equal((await foreign.json()).code, 'BROWSER_ORIGIN_FORBIDDEN');
  completed.push('platform-identities-origin');
  const operationId = randomUUID(), displayName = `Native Identity ${randomUUID()}`, input = { displayName };
  const headers = { 'Idempotency-Key': operationId };
  const person = identityReferenceSchema.parse(await request('create', 'POST', base, 200, input, headers));
  assert.equal(person.displayName, displayName); assert.equal(person.identityId, person.personId);
  assert.equal(person.memberId, null); assert.equal(person.memberStatus, null);
  assert.deepEqual(await request('create-replay', 'POST', base, 200, input, headers), person);
  assert.deepEqual(await request('create-conflict', 'POST', base, 409, { displayName: `${displayName} changed` }, headers), { code: 'IDENTITY_REQUEST_CHANGED' });
  assert.equal(await db.person.count({ where: { id: person.personId } }), 1);
  assert.equal(await db.auditLog.count({ where: { event: 'IDENTITY_CREATED', targetId: person.personId } }), 1);
  assert.deepEqual(await request('missing-operation', 'POST', base, 400, input), { code: 'IDENTITY_INPUT_INVALID' });
  assert.deepEqual(await request('invalid-input', 'POST', base, 400, { ...input, accountId: 'other', roles: ['ADMIN'] }, { 'Idempotency-Key': randomUUID() }), { code: 'IDENTITY_INPUT_INVALID' });
  const list = identityListResponseSchema.parse(await request('list', 'GET', `${base}?q=${encodeURIComponent(displayName)}&ignored=legacy`));
  assert.ok(list.identities.some(value => value.identityId === person.identityId));
  assert.deepEqual(identityReferenceSchema.parse(await request('read', 'GET', `${base}/${person.identityId}`)), person);
  assert.deepEqual(identityCodeListSchema.parse(await request('codes-empty', 'GET', `${base}/${person.identityId}/codes`)), []);
  const previousAuditCount = await db.auditLog.count({ where: { event: 'IDENTITY_CODE_ISSUED' } });
  let observedIssueError: unknown;
  source.service = { ...identityService, async issueCode(...args: Parameters<typeof identityService.issueCode>) {
    try { return await identityService.issueCode(...args); }
    catch (error) { observedIssueError = error; throw error; }
  } };
  // Only the isolated fixture administrator installs test DDL; the real service
  // retains its existing Core role and transaction authority.
  if (!process.env.BONNI_TEST_ADMIN_DATABASE_URL) throw new Error('IDENTITY_FIXTURE_ADMIN_REQUIRED');
  const fixtureUrl = new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL);
  fixtureUrl.pathname = new URL(getDataDomainConnectionString('core', 'normal', fixtureUrl.href)).pathname;
  const admin = new pg.Pool({ connectionString: fixtureUrl.href, max: 1 });
  let functionCreated = false, triggerCreated = false;
  try {
    await admin.query(`CREATE FUNCTION core.native_identity_reject_issue() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event = 'IDENTITY_CODE_ISSUED' THEN RAISE EXCEPTION 'SYNTHETIC_IDENTITY_AUDIT_REJECTED'; END IF; RETURN NEW; END; $$`);
    functionCreated = true;
    await admin.query(`CREATE TRIGGER native_identity_reject_issue BEFORE INSERT ON core."AuditLog" FOR EACH ROW EXECUTE FUNCTION core.native_identity_reject_issue()`);
    triggerCreated = true;
    assert.deepEqual(await request('issue-rollback', 'POST', `${base}/${person.identityId}/codes`, 503, { label: 'Synthetischer Rollback' }), { code: 'IDENTITY_SERVICE_UNAVAILABLE' });
    assert.match(String(observedIssueError), /SYNTHETIC_IDENTITY_AUDIT_REJECTED/, 'the actual database trigger must cause the refusal');
    assert.equal(await db.securityIdentityCode.count({ where: { personId: person.personId } }), 0);
    assert.equal(await db.auditLog.count({ where: { event: 'IDENTITY_CODE_ISSUED' } }), previousAuditCount);
  } finally {
    source.service = identityService;
    try {
      if (triggerCreated) await admin.query(`DROP TRIGGER native_identity_reject_issue ON core."AuditLog"`);
      if (functionCreated) await admin.query(`DROP FUNCTION core.native_identity_reject_issue()`);
    } finally { await admin.end(); }
  }
  const issued = identityCodeDisplaySchema.parse(await request('issue', 'POST', `${base}/${person.identityId}/codes`, 200, { label: 'Synthetischer Testausweis', expiresAt: null }));
  assert.equal(issued.credential.personId, person.personId); assert.match(issued.code, /^BONNI:IDENTITY:v1:/);
  assert.match(issued.qrCodeDataUrl, /^data:image\/png;base64,/); assert.equal(issued.credential.revokedAt, null);
  const codes = identityCodeListSchema.parse(await request('codes', 'GET', `${base}/${person.identityId}/codes`));
  assert.equal(codes.length, 1); assert.equal(codes[0]?.id, issued.credential.id);
  assert.equal(Object.hasOwn(codes[0]!, 'codeHash'), false); assert.equal(Object.hasOwn(codes[0]!, 'code'), false);
  assert.equal(typeof codes[0]?.createdAt, 'string');
  const displayed = identityCodeDisplaySchema.parse(await request('display', 'POST', `${base}/${person.identityId}/codes/${issued.credential.id}/display`, 200, {}));
  assert.equal(displayed.code, issued.code); assert.equal(displayed.qrCodeDataUrl, issued.qrCodeDataUrl);
  const identified = identityIdentificationSchema.parse(await request('identify', 'POST', `${base}/identify`, 200, { code: issued.code }));
  assert.equal(identified.personId, person.personId); assert.equal(identified.medium, 'QR'); assert.equal(identified.identificationOnly, true);
  const used = identityCodeListSchema.parse(await request('last-used', 'GET', `${base}/${person.identityId}/codes`));
  assert.equal(typeof used[0]?.lastUsedAt, 'string');
  assert.deepEqual(identityRevokedSchema.parse(await request('revoke', 'POST', `${base}/${person.identityId}/codes/${issued.credential.id}/revoke`, 200, {})), { revoked: true });
  assert.deepEqual(await request('revoke-replay', 'POST', `${base}/${person.identityId}/codes/${issued.credential.id}/revoke`, 200, {}), { revoked: true });
  assert.equal(await db.auditLog.count({ where: { event: 'IDENTITY_CODE_REVOKED', targetId: issued.credential.id } }), 1);
  assert.deepEqual(await request('identify-revoked', 'POST', `${base}/identify`, 403, { code: issued.code }), { code: 'IDENTITY_CODE_UNAVAILABLE' });
  assert.deepEqual(await request('display-revoked', 'POST', `${base}/${person.identityId}/codes/${issued.credential.id}/display`, 403, {}), { code: 'IDENTITY_CODE_UNAVAILABLE' });
  const spec = await fetch(new URL('/api/contracts/openapi.json', origin), { headers: { authorization: `Bearer ${token}` } });
  const document = await spec.json() as { paths: Record<string, Record<string, { operationId: string; parameters?: Array<{ name: string; in: string; required: boolean }> }>> };
  assert.equal(document.paths[base]?.get?.operationId, 'identitiesList'); assert.equal(document.paths[base]?.post?.operationId, 'identitiesCreate');
  assert.ok(document.paths[base]?.post?.parameters?.some(value => value.in === 'header' && value.name === 'Idempotency-Key' && value.required));
  completed.push('platform-identities-openapi');
  return completed;
}

/** Preserve every legacy local alias and the stricter Emergency method gate. */
export async function assertNativeIdentityListenerAcceptance(instance: NestFastifyApplication, origin: string, token: string, kind: 'local' | 'emergency'): Promise<string[]> {
  const completed: string[] = [], paths = ['/api/system/user/identities', '/api/system/users/identities', '/api/system/system/user/identities'];
  const source = instance.get(IdentityManagementSource), original = source.service;
  assert.equal(original, identityService);
  let observed: ReturnType<typeof getDatabaseContext> | undefined;
  const readObserved = (): ReturnType<typeof getDatabaseContext> | undefined => observed;
  source.service = { ...original, async listPeople(...args: Parameters<typeof original.listPeople>) {
    observed = getDatabaseContext(); return original.listPeople(...args);
  } };
  async function request(name: string, path: string, method = 'GET', body?: unknown, expected = 200) {
    const response = await fetch(new URL(path, origin), { method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'Idempotency-Key': operationId },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, expected, `${kind}/${name}: unexpected status ${response.status}`);
    if (expected === 200) { assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('pragma'), 'no-cache'); }
    completed.push(`${kind}-identities-${name}`); return response.json() as Promise<unknown>;
  }
  const operationId = randomUUID();
  try {
    for (const [index, path] of paths.entries()) {
      observed = undefined;
      identityListResponseSchema.parse(await request(`alias-${index}`, path));
      assert.equal(readObserved()?.surface, 'local', `${kind}/${path}: preserve listener-specific database context`);
    }
    if (kind === 'local') {
      const body = { displayName: `Native Local Identity ${randomUUID()}` };
      const person = identityReferenceSchema.parse(await request('create-plural', paths[1]!, 'POST', body));
      assert.deepEqual(await request('replay-canonical', paths[0]!, 'POST', body), person);
      assert.deepEqual(identityReferenceSchema.parse(await request('read-nested', `${paths[2]}/${person.identityId}`)), person);
      assert.deepEqual(identityCodeListSchema.parse(await request('codes-empty', `${paths[1]}/${person.identityId}/codes`)), []);
      const issued = identityCodeDisplaySchema.parse(await request('issue-canonical', `${paths[0]}/${person.identityId}/codes`, 'POST', { label: 'Synthetischer Local-Test', expiresAt: null }));
      const displayed = identityCodeDisplaySchema.parse(await request('display-plural', `${paths[1]}/${person.identityId}/codes/${issued.credential.id}/display`, 'POST', {}));
      assert.equal(displayed.code, issued.code);
      const identified = identityIdentificationSchema.parse(await request('identify-nested', `${paths[2]}/identify`, 'POST', { code: issued.code }));
      assert.equal(identified.personId, person.personId);
      assert.deepEqual(identityRevokedSchema.parse(await request('revoke-plural', `${paths[1]}/${person.identityId}/codes/${issued.credential.id}/revoke`, 'POST', {})), { revoked: true });
    } else {
      for (const [index, path] of paths.entries()) {
        for (const [name, suffix, body] of [
          ['create', '', { displayName: 'Must not create' }], ['identify', '/identify', { code: 'Must not identify' }],
          ['issue', '/identity-reference/codes', { label: 'Must not issue' }],
          ['display', '/identity-reference/codes/medium-reference/display', {}],
          ['revoke', '/identity-reference/codes/medium-reference/revoke', {}],
        ] as const) await request(`${index}-${name}-blocked`, path + suffix, 'POST', body, 405);
      }
    }
  } finally { source.service = original; }
  return completed;
}
