import assert from 'node:assert/strict';
import test from 'node:test';
import http from '@bonni/core-http';
import type { RequestIdentity, RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import { contactInputSchema, templateFieldsSchema } from '@bonni/core-contracts';

process.env.MASTER_KEY ??= 'synthetic-native-contacts-test';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/native_contacts_unit';
const { ContactsModule } = await import('../apps/backend/dist/system/native/contacts.module.js');
const { ContactsService, contactsService, createModuleContactsRuntime } = await import('../apps/backend/dist/core/modules/organization/contacts/index.js');
const { ContactsError, parseInput } = await import('../apps/backend/dist/core/modules/organization/contacts/contracts.js');
const { ContactCsvError } = await import('../apps/backend/dist/core/modules/organization/contacts/csv.js');
const { assertContactsAccess } = await import('../apps/backend/dist/core/modules/organization/contacts/access.js');
const { runWithVerifiedRequestIdentity } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
const { errorHandler } = await import('../apps/backend/dist/core/http/middleware/errorHandler.js');

const GROUP = '10000000-0000-4000-8000-000000000001', CONTACT = '10000000-0000-4000-8000-000000000002';
const TEMPLATE = '10000000-0000-4000-8000-000000000003', IMPORT = '10000000-0000-4000-8000-000000000004';
const group = { id: GROUP, name: 'Gast', baseKind: 'GUEST', proposedPermissions: [], revision: 0, template: { id: TEMPLATE, revision: 0, fields: [] } };
const summary = { id: CONTACT, kind: 'PERSON', displayName: 'Ada Lovelace', firstName: 'Ada', lastName: 'Lovelace', groupId: GROUP, groupName: 'Gast', photo: null };
const detail = { ...summary, name: '', revision: 0, personUpdatedAt: null, group, values: {}, connections: [] };
const write = { kind: 'PERSON', groupId: GROUP, firstName: ' Ada ', lastName: 'Lovelace', values: {}, expectedTemplateRevision: 0 };
const csv = { importId: IMPORT, text: 'Vorname;Nachname\nAda;Lovelace', kind: 'PERSON', groupId: GROUP };
const preview = { headers: ['Vorname', 'Nachname'], delimiter: ';', mapping: [{ column: 0, target: 'firstName' }, { column: 1, target: 'lastName' }], fields: [], addedFields: [], templateRevision: 0,
  rows: [{ row: 1, cells: ['Ada', 'Lovelace'], firstName: 'Ada', lastName: 'Lovelace', name: '', displayName: 'Ada Lovelace', values: {}, error: '', possibleDuplicate: false }] };
type Method = 'groups' | 'createGroup' | 'updateTemplate' | 'list' | 'save' | 'read' | 'deletionInfo' | 'remove' | 'importPeople' | 'previewCsv' | 'importCsv';
const methods: Method[] = ['groups', 'createGroup', 'updateTemplate', 'list', 'save', 'read', 'deletionInfo', 'remove', 'importPeople', 'previewCsv', 'importCsv'];
const readMethods = new Set<Method>(['groups', 'list', 'read']);
const member: RequestIdentity = { accountId: 'native-contact-member', loginName: 'member', type: 'MEMBER', roles: [], permissions: ['contacts.write'], allowedApps: [], personId: null, memberId: null, credentialRevision: 1 };
const actors: Record<string, RequestIdentity> = { writer: member, reader: { ...member, permissions: ['contacts.read'] }, denied: { ...member, permissions: [] }, terminal: { ...member, type: 'TERMINAL', permissions: ['*'] }, admin: { ...member, roles: ['SYSTEM_ADMIN'], permissions: [] }, 'identity-only': member };
const assurance = (actor: RequestIdentity): RequestSessionAssurance => ({ sessionId: 'synthetic-contact-session', accountId: actor.accountId, credentialRevision: actor.credentialRevision, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null });
type RouteCase = { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; payload?: unknown; source: Method; result: unknown };
const routes: RouteCase[] = [
  { method: 'GET', url: '/api/contacts/groups', source: 'groups', result: [group] },
  { method: 'POST', url: '/api/contacts/groups', payload: { name: ' Gast ', baseKind: 'GUEST' }, source: 'createGroup', result: group },
  { method: 'PUT', url: `/api/contacts/groups/${GROUP}/template`, payload: { expectedRevision: 0, fields: [] }, source: 'updateTemplate', result: group },
  { method: 'POST', url: '/api/contacts/csv/preview', payload: csv, source: 'previewCsv', result: preview },
  { method: 'POST', url: '/api/contacts/csv/import', payload: { ...csv, selectedRows: [1], expectedTemplateRevision: 0 }, source: 'importCsv', result: { imported: 1, skipped: 0, contactIds: [CONTACT], groupId: GROUP } },
  { method: 'POST', url: '/api/contacts/import-people', payload: { cursor: 'legacy-person-id' }, source: 'importPeople', result: { contractVersion: 'bonni.contacts/v1', imported: 1, nextCursor: null } },
  { method: 'GET', url: `/api/contacts?query=Ada%20Lovelace&cursor=${CONTACT}&limit=3`, source: 'list', result: { contacts: [summary], nextCursor: null } },
  { method: 'POST', url: '/api/contacts', payload: write, source: 'save', result: detail },
  { method: 'GET', url: `/api/contacts/${CONTACT}`, source: 'read', result: detail },
  { method: 'PUT', url: `/api/contacts/${CONTACT}`, payload: { ...write, expectedRevision: 0 }, source: 'save', result: detail },
  { method: 'GET', url: `/api/contacts/${CONTACT}/deletion`, source: 'deletionInfo', result: { revision: 0, groupRevision: 0, groupName: 'Gast', deleteGroup: true } },
  { method: 'DELETE', url: `/api/contacts/${CONTACT}`, payload: { expectedRevision: 0, expectedGroupRevision: 0 }, source: 'remove', result: { deleted: true, groupDeleted: true } },
];

async function fixture(stub = true) {
  const surface = http(), ingress = http.Router();
  ingress.use((req, res, next) => {
    if (req.get('origin') === 'https://foreign.test') { res.status(403).json({ code: 'BROWSER_ORIGIN_FORBIDDEN' }); return; }
    res.setHeader('X-Test-Ingress', 'passed'); next();
  });
  ingress.use(http.json({ limit: '1mb', inflate: false }));
  ingress.use((req, _res, next) => {
    const token = (req.get('authorization') || '').replace(/^Bearer /, '');
    const actor = actors[token] ?? null;
    runWithVerifiedRequestIdentity(actor, () => { setImmediate(next); }, actor && token !== 'identity-only' ? assurance(actor) : null);
  });
  surface.locals.nativeIngress = ingress; surface.locals.nativeErrorHandler = errorHandler; surface.locals.nativeModules = [ContactsModule];
  const app = await surface.createNestApplication(), service = app.get(ContactsService);
  const originals = Object.fromEntries(methods.map(method => [method, service[method]]));
  const calls: Array<{ method: Method; args: unknown[] }> = [];
  const responses: Record<Method, unknown> = { groups: [group], createGroup: group, updateTemplate: group, list: { contacts: [summary], nextCursor: null }, save: detail, read: detail,
    deletionInfo: { revision: 0, groupRevision: 0, groupName: 'Gast', deleteGroup: true }, remove: { deleted: true, groupDeleted: true }, importPeople: { contractVersion: 'bonni.contacts/v1', imported: 1, nextCursor: null }, previewCsv: preview, importCsv: { imported: 1, skipped: 0, contactIds: [CONTACT], groupId: GROUP } };
  if (stub) for (const method of methods) Reflect.set(service, method, async (...args: unknown[]) => {
    assertContactsAccess(readMethods.has(method) ? 'read' : 'write');
    if (method === 'updateTemplate') parseInput(templateFieldsSchema, args[2]);
    calls.push({ method, args }); return structuredClone(responses[method]);
  });
  const inject = (route: Pick<RouteCase, 'method' | 'url' | 'payload'>, token = 'writer', headers: Record<string, string> = {}) => app.inject({ method: route.method, url: route.url,
    headers: { authorization: 'Bearer ' + token, ...headers }, ...(route.payload === undefined ? {} : { payload: route.payload as never }) });
  return { app, service, calls, responses, inject, async close() { Object.assign(service, originals); await app.close(); } };
}

test('all twelve native contact routes retain 200 projections, aliases, DTOs and shared service identity', async () => {
  const f = await fixture();
  try {
    assert.equal(f.service, contactsService, 'native HTTP and the existing module port must share one domain service');
    for (const route of routes) {
      for (const alias of [route.url, route.url.replace('/api/contacts', '/API/CONTACTS').replace(/(?=\?|$)/, '/')]) {
        const response = await f.inject({ ...route, url: alias });
        assert.equal(response.statusCode, 200, `${route.method} ${alias}: ${response.body}`);
        assert.deepEqual(response.json(), route.result);
        assert.equal(response.headers['cache-control'], 'no-store');
        assert.equal(response.headers['x-test-ingress'], 'passed');
        assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
        assert.equal(f.calls.at(-1)?.method, route.source);
      }
    }
    assert.deepEqual(f.calls.find(call => call.method === 'list')?.args, [{ query: 'Ada Lovelace', cursor: CONTACT, limit: 3 }]);
    assert.deepEqual(f.calls.find(call => call.method === 'createGroup')?.args, [{ name: 'Gast', baseKind: 'GUEST', proposedPermissions: [] }]);
    assert.deepEqual(f.calls.find(call => call.method === 'save')?.args, [null, contactInputSchema.parse(write)]);
    assert.deepEqual(f.calls.find(call => call.method === 'updateTemplate')?.args, [GROUP, 0, []]);
    assert.deepEqual(f.calls.find(call => call.method === 'remove')?.args, [CONTACT, 0, 0]);
    assert.equal((f.calls.find(call => call.method === 'previewCsv')?.args[0] as { delimiter: string }).delimiter, 'auto');
    assert.deepEqual(f.calls.find(call => call.method === 'importPeople')?.args, ['legacy-person-id']);
    const port = createModuleContactsRuntime();
    const moduleReply = await runWithVerifiedRequestIdentity(member, () => port.read(CONTACT), assurance(member));
    assert.deepEqual(moduleReply, detail); assert.equal(f.calls.at(-1)?.method, 'read');
  } finally { await f.close(); }
});

test('native contact authentication and Origin gates precede payloads and keep private responses uncached', async () => {
  const f = await fixture();
  try {
    for (const route of routes) for (const token of ['absent', 'identity-only']) {
      const response = await f.inject({ ...route, ...(route.payload === undefined ? {} : { payload: { private: 'forged' } }) }, token);
      assert.equal(response.statusCode, 401, `${route.method} ${route.url}`); assert.deepEqual(response.json(), { error: 'UNAUTHORIZED' });
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    const foreign = await f.inject(routes[0]!, 'writer', { origin: 'https://foreign.test' });
    assert.equal(foreign.statusCode, 403); assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('contact permission and validation order matches the former router/domain-service boundary', async () => {
  const f = await fixture(false);
  const check = async (method: RouteCase['method'], url: string, payload: unknown, token: string, status: number, code: string) => {
    const response = await f.inject({ method, url, ...(payload === undefined ? {} : { payload }) }, token);
    assert.equal(response.statusCode, status, `${method} ${url}: ${response.body}`); assert.deepEqual(response.json(), { code });
  };
  try {
    for (const url of ['/api/contacts', '/api/contacts/groups', '/api/contacts/csv/preview', '/api/contacts/csv/import']) {
      await check('POST', url, { private: 'invalid' }, 'reader', 403, 'FORBIDDEN');
      await check('POST', url, { private: 'invalid' }, 'writer', 400, 'CONTACTS_PAYLOAD_INVALID');
    }
    await check('PUT', '/api/contacts/not-a-uuid', {}, 'reader', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('PUT', `/api/contacts/${CONTACT}`, {}, 'reader', 403, 'FORBIDDEN');
    await check('PUT', `/api/contacts/groups/${GROUP}/template`, { expectedRevision: -1, fields: [] }, 'reader', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('PUT', `/api/contacts/groups/${GROUP}/template`, { expectedRevision: 0, fields: 'invalid-field-semantics' }, 'reader', 403, 'FORBIDDEN');
    await check('PUT', `/api/contacts/groups/${GROUP}/template`, { expectedRevision: 0, fields: 'invalid-field-semantics' }, 'writer', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('POST', '/api/contacts/import-people', { cursor: '' }, 'reader', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('POST', '/api/contacts/import-people', {}, 'reader', 403, 'FORBIDDEN');
    await check('GET', '/api/contacts?limit=101', undefined, 'denied', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('GET', '/api/contacts?unknown=1', undefined, 'denied', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('GET', '/api/contacts?limit=1&limit=2', undefined, 'denied', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('GET', '/api/contacts', undefined, 'denied', 403, 'FORBIDDEN');
    await check('GET', '/api/contacts/not-a-uuid', undefined, 'denied', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('GET', `/api/contacts/${CONTACT}`, undefined, 'denied', 403, 'FORBIDDEN');
    await check('GET', `/api/contacts/${CONTACT}/deletion`, undefined, 'reader', 403, 'FORBIDDEN');
    await check('DELETE', `/api/contacts/${CONTACT}`, { expectedRevision: 0 }, 'reader', 400, 'CONTACTS_PAYLOAD_INVALID');
    await check('DELETE', `/api/contacts/${CONTACT}`, { expectedRevision: 0, expectedGroupRevision: 0 }, 'reader', 403, 'FORBIDDEN');
    await check('GET', '/api/contacts/groups', undefined, 'terminal', 403, 'FORBIDDEN');
  } finally { await f.close(); }
});

test('contact response schemas fail closed with redacted 503 for every native operation', async () => {
  const f = await fixture();
  try {
    for (const route of routes) {
      const original = f.responses[route.source];
      f.responses[route.source] = { privateDatabaseValue: 'secret-email@example.test', sql: 'SELECT private document', invalid: true };
      const response = await f.inject(route);
      assert.equal(response.statusCode, 503, `${route.method} ${route.url}: ${response.body}`);
      assert.deepEqual(response.json(), { code: 'CONTACTS_UNAVAILABLE' });
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.body.includes('secret-email'), false); assert.equal(response.body.includes('SELECT'), false);
      f.responses[route.source] = original;
    }
    f.service.read = async () => { throw Error('postgresql://private-user:password@database/private'); };
    const unknown = await f.inject({ method: 'GET', url: `/api/contacts/${CONTACT}` });
    assert.equal(unknown.statusCode, 503); assert.deepEqual(unknown.json(), { code: 'CONTACTS_UNAVAILABLE' });
  } finally { await f.close(); }
});

test('native contacts preserve known domain/CSV status and safe code-only errors', async () => {
  const f = await fixture();
  try {
    for (const [status, code] of [[404, 'CONTACTS_NOT_FOUND'], [409, 'CONTACTS_CHANGED'], [423, 'PASSWORD_RECOVERY_LOCKED']] as const) {
      f.service.read = async () => { throw new ContactsError(code, status); };
      const response = await f.inject({ method: 'GET', url: `/api/contacts/${CONTACT}` });
      assert.equal(response.statusCode, status); assert.deepEqual(response.json(), { code });
    }
    f.service.previewCsv = async () => { throw new ContactCsvError('CONTACTS_CSV_QUOTES'); };
    const response = await f.inject({ method: 'POST', url: '/api/contacts/csv/preview', payload: csv });
    assert.equal(response.statusCode, 400); assert.deepEqual(response.json(), { code: 'CONTACTS_CSV_QUOTES' });
    f.responses.groups = [group];
    const role = await f.inject({ method: 'GET', url: '/api/contacts/groups' }, 'admin'); assert.equal(role.statusCode, 200);
    const head = await f.app.inject({ method: 'HEAD', url: '/API/CONTACTS/GROUPS/', headers: { authorization: 'Bearer writer' } });
    assert.equal(head.statusCode, 200); assert.equal(head.body, '');
  } finally { await f.close(); }
});
