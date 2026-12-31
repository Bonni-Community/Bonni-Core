import assert from 'node:assert/strict';
import test from 'node:test';
import { contactInputSchema, contactsApiContracts, createOpenApiDocument } from '@bonni/core-contracts';
import { createBonniClient } from '../packages/sdk/dist/index.js';

const GROUP = '20000000-0000-4000-8000-000000000001', CONTACT = '20000000-0000-4000-8000-000000000002';
const TEMPLATE = '20000000-0000-4000-8000-000000000003', IMPORT = '20000000-0000-4000-8000-000000000004';
const group = { id: GROUP, name: 'Gast', baseKind: 'GUEST', proposedPermissions: [], revision: 0, template: { id: TEMPLATE, revision: 0, fields: [] } };
const summary = { id: CONTACT, kind: 'PERSON', displayName: 'Ada Lovelace', firstName: 'Ada', lastName: 'Lovelace', groupId: GROUP, groupName: 'Gast', photo: null };
const detail = { ...summary, name: '', revision: 0, personUpdatedAt: null, group, values: {}, connections: [] };
const write = { kind: 'PERSON', groupId: GROUP, firstName: ' Ada ', lastName: 'Lovelace', values: {}, expectedTemplateRevision: 0 } as const;
const csv = { importId: IMPORT, text: 'Vorname;Nachname\nAda;Lovelace', kind: 'PERSON', groupId: GROUP } as const;
const preview = { headers: ['Vorname', 'Nachname'], delimiter: ';', mapping: [{ column: 0, target: 'firstName' }, { column: 1, target: 'lastName' }], fields: [], addedFields: [], templateRevision: 0,
  rows: [{ row: 1, cells: ['Ada', 'Lovelace'], firstName: 'Ada', lastName: 'Lovelace', name: '', displayName: 'Ada Lovelace', values: {}, error: '', possibleDuplicate: false }] };
type Client = ReturnType<typeof createBonniClient>;
type Case = { operation: keyof typeof contactsApiContracts; call: (client: Client, signal?: AbortSignal) => Promise<unknown>; path: string; body?: unknown; result: unknown };
const cases: Case[] = [
  { operation: 'contactsList', call: (c, s) => c.contacts.list({ query: 'Ada & Grace', cursor: CONTACT, limit: 3 }, s), path: `/api/contacts?query=Ada+%26+Grace&cursor=${CONTACT}&limit=3`, result: { contacts: [summary], nextCursor: null } },
  { operation: 'contactsGroups', call: (c, s) => c.contacts.groups(s), path: '/api/contacts/groups', result: [group] },
  { operation: 'contactsCreateGroup', call: (c, s) => c.contacts.createGroup({ name: ' Gast ', baseKind: 'GUEST' }, s), path: '/api/contacts/groups', body: { name: 'Gast', baseKind: 'GUEST', proposedPermissions: [] }, result: group },
  { operation: 'contactsUpdateTemplate', call: (c, s) => c.contacts.updateTemplate(GROUP, { expectedRevision: 0, fields: [] }, s), path: `/api/contacts/groups/${GROUP}/template`, body: { expectedRevision: 0, fields: [] }, result: group },
  { operation: 'contactsRead', call: (c, s) => c.contacts.read(CONTACT, s), path: `/api/contacts/${CONTACT}`, result: detail },
  { operation: 'contactsCreate', call: (c, s) => c.contacts.create(write, s), path: '/api/contacts', body: contactInputSchema.parse(write), result: detail },
  { operation: 'contactsUpdate', call: (c, s) => c.contacts.update(CONTACT, { ...write, expectedRevision: 0 }, s), path: `/api/contacts/${CONTACT}`, body: contactInputSchema.parse({ ...write, expectedRevision: 0 }), result: detail },
  { operation: 'contactsDeletionInfo', call: (c, s) => c.contacts.deletionInfo(CONTACT, s), path: `/api/contacts/${CONTACT}/deletion`, result: { revision: 0, groupRevision: 0, groupName: 'Gast', deleteGroup: true } },
  { operation: 'contactsDelete', call: (c, s) => c.contacts.remove(CONTACT, { expectedRevision: 0, expectedGroupRevision: 0 }, s), path: `/api/contacts/${CONTACT}`, body: { expectedRevision: 0, expectedGroupRevision: 0 }, result: { deleted: true, groupDeleted: true } },
  { operation: 'contactsImportPeople', call: (c, s) => c.contacts.importPeople({ cursor: 'legacy-person' }, s), path: '/api/contacts/import-people', body: { cursor: 'legacy-person' }, result: { contractVersion: 'bonni.contacts/v1', imported: 1, nextCursor: null } },
  { operation: 'contactsPreviewCsv', call: (c, s) => c.contacts.previewCsv(csv, s), path: '/api/contacts/csv/preview', body: { ...csv, delimiter: 'auto' }, result: preview },
  { operation: 'contactsImportCsv', call: (c, s) => c.contacts.importCsv({ ...csv, selectedRows: [1], expectedTemplateRevision: 0 }, s), path: '/api/contacts/csv/import', body: { ...csv, delimiter: 'auto', selectedRows: [1], expectedTemplateRevision: 0 }, result: { imported: 1, skipped: 0, contactIds: [CONTACT], groupId: GROUP } },
];

test('all twelve contacts SDK methods use the shared URL, method, auth, DTO and AbortSignal contracts', async () => {
  assert.equal(cases.length, 12);
  assert.deepEqual(new Set(cases.map(item => item.operation)), new Set(Object.keys(contactsApiContracts)));
  for (const item of cases) {
    let calls = 0;
    const signal = new AbortController().signal;
    const client = createBonniClient('https://core.test/ignored-base-path/', async (target, options) => {
      calls++;
      assert.equal(String(target), 'https://core.test' + item.path);
      assert.equal(options?.method, contactsApiContracts[item.operation].method);
      assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer synthetic-contact-token');
      assert.equal(options?.signal, signal);
      assert.equal(new Headers(options?.headers).get('content-type'), item.body === undefined ? null : 'application/json');
      assert.deepEqual(options?.body === undefined ? undefined : JSON.parse(String(options.body)), item.body);
      return Response.json(item.result);
    }, () => 'synthetic-contact-token');
    assert.deepEqual(await item.call(client, signal), item.result);
    assert.equal(calls, 1, item.operation);
  }
});

test('contacts SDK rejects malformed IDs, queries, body fields and CSV before token lookup or network access', async () => {
  let requests = 0, tokenLookups = 0;
  const c = createBonniClient('https://core.test', async () => { requests++; throw Error('unexpected network'); }, () => { tokenLookups++; return 'synthetic'; });
  const invalid = [
    () => c.contacts.list({ limit: 101 }),
    () => c.contacts.list({ cursor: 'not-a-uuid' }),
    () => c.contacts.list({ query: 'x'.repeat(161) }),
    () => c.contacts.list({ arbitrarySql: 'private' } as never),
    () => c.contacts.read('../private?token=injected'),
    () => c.contacts.deletionInfo('invalid'),
    () => c.contacts.create({ ...write, kind: 'INVALID' } as never),
    () => c.contacts.create({ ...write, privatePath: '/private' } as never),
    () => c.contacts.createGroup({ name: 'Guest', baseKind: 'GUEST', proposedPermissions: ['contacts.write'] }),
    () => c.contacts.update('invalid', write),
    () => c.contacts.update(CONTACT, { ...write, expectedRevision: -1 }),
    () => c.contacts.updateTemplate(GROUP, { expectedRevision: 0, fields: [{ id: TEMPLATE, label: 'Mail', type: 'text', builtin: 'email', spacing: 0 }] }),
    () => c.contacts.remove(CONTACT, { expectedRevision: -1, expectedGroupRevision: 0 }),
    () => c.contacts.importPeople({ cursor: '' }),
    () => c.contacts.importPeople({ privatePath: '/private' } as never),
    () => c.contacts.previewCsv({ ...csv, newGroupName: 'Ambiguous' }),
    () => c.contacts.previewCsv({ ...csv, text: '' }),
    () => c.contacts.importCsv({ ...csv, selectedRows: [1, 1] }),
    () => c.contacts.importCsv({ ...csv, mapping: [{ column: 80, target: 'name' }] }),
  ];
  for (const call of invalid) await assert.rejects(call());
  assert.equal(requests, 0); assert.equal(tokenLookups, 0);
  const unsigned = createBonniClient('https://core.test', async () => { requests++; throw Error('unexpected'); });
  await assert.rejects(unsigned.contacts.groups(), /SDK_AUTH_REQUIRED/u);
  assert.equal(requests, 0);
});

test('contacts SDK validates every response and preserves safe HTTP failure status', async () => {
  for (const item of cases) {
    const client = createBonniClient('https://core.test', async () => Response.json({ malformedPrivateResponse: 'secret-email@example.test' }), () => 'synthetic');
    await assert.rejects(item.call(client), item.operation);
  }
  for (const status of [400, 401, 403, 404, 409, 423, 503]) {
    const client = createBonniClient('https://core.test', async () => new Response('private response body', { status }), () => 'synthetic');
    await assert.rejects(client.contacts.groups(), error => error instanceof Error && error.message === 'SDK_HTTP_ERROR' && Reflect.get(error, 'status') === status);
  }
});

test('OpenAPI retains all contact operations on shared paths with UUID/query/body and code-only error schemas', () => {
  const document = createOpenApiDocument('synthetic-contacts');
  const paths = document.paths as Record<string, Record<string, { operationId: string; security: unknown; parameters: Array<{ name: string; in: string; required: boolean; schema: { format?: string; maximum?: number } }>; requestBody?: { required: boolean; content: Record<string, { schema: { additionalProperties?: boolean } }> }; responses: Record<string, { content?: Record<string, { schema: { properties?: Record<string, unknown> } }> }> }>>;
  assert.deepEqual(Object.keys(paths['/api/contacts']!).sort(), ['get', 'post']);
  assert.deepEqual(Object.keys(paths['/api/contacts/{id}']!).sort(), ['delete', 'get', 'put']);
  assert.deepEqual(Object.keys(paths['/api/contacts/groups']!).sort(), ['get', 'post']);
  for (const [name, contract] of Object.entries(contactsApiContracts)) {
    const operation = paths[contract.path]?.[contract.method.toLowerCase()];
    assert.ok(operation, name); assert.equal(operation.operationId, name); assert.deepEqual(operation.security, [{ bearerAuth: [] }]);
    assert.ok(operation.responses['200']);
    for (const status of ['400', '403', '404', '409', '423', '503']) assert.deepEqual(Object.keys(operation.responses[status]?.content?.['application/json']?.schema.properties ?? {}), ['code']);
    if ('params' in contract) {
      const id = operation.parameters.find(parameter => parameter.name === 'id');
      assert.equal(id?.in, 'path'); assert.equal(id?.required, true); assert.equal(id?.schema.format, 'uuid');
    }
    if ('body' in contract) { assert.equal(operation.requestBody?.required, true); assert.equal(operation.requestBody?.content['application/json']?.schema.additionalProperties, false); }
  }
  const limit = paths['/api/contacts']?.get?.parameters.find(parameter => parameter.name === 'limit');
  assert.equal(limit?.in, 'query'); assert.equal(limit?.schema.maximum, 100);
});
