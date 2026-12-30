import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { collectRoutes } from '@bonni/core-http';
import { contactDetailSchema, contactGroupResponseSchema, contactGroupsResponseSchema, contactListResponseSchema,
  contactCsvPreviewSchema, contactCsvImportedSchema, contactPeopleImportedSchema, contactDeletionInfoSchema, contactDeletedSchema } from '@bonni/core-contracts';
import { ContactsService, contactsService } from '../../apps/backend/dist/core/modules/organization/contacts/index.js';

/** Real TCP + shared authentication + native Nest + actual Core PostgreSQL.
 * Call once in the isolated full-core integration after its administrator login. */
export async function assertNativeContactsAcceptance(instance: NestFastifyApplication, origin: string, accessToken: string, label = 'platform'): Promise<string[]> {
  const completed: string[] = [];
  assert.equal(instance.get(ContactsService), contactsService, `${label}: contacts must retain the existing module-port service`);
  assert.equal(collectRoutes(instance.get('CORE_HTTP_SURFACE')).some(route => /^\/api\/contacts(?:\/|$)/i.test(route.path)), false, `${label}: functional contact router must be absent`);
  const request = async (name: string, method: string, path: string, status = 200, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(new URL(path, origin), { method,
      headers: { authorization: `Bearer ${accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'Request-Id': 'caller-controlled', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    assert.equal(response.status, status, `${label}/${name}: ${text.slice(0, 500)}`);
    assert.match(response.headers.get('request-id') || '', /^[a-f0-9-]{36}$/);
    assert.notEqual(response.headers.get('request-id'), 'caller-controlled');
    assert.equal(response.headers.get('x-request-id'), response.headers.get('request-id'));
    if (path.startsWith('/api/contacts') || path.startsWith('/API/CONTACTS')) assert.equal(response.headers.get('cache-control'), 'no-store');
    completed.push(`${label}-contacts-${name}`);
    return JSON.parse(text) as unknown;
  };
  const anonymous = await request('anonymous', 'GET', '/api/contacts', 401, undefined, { authorization: '' });
  assert.deepEqual(anonymous, { error: 'UNAUTHORIZED' });
  await request('invalid-token', 'GET', '/api/contacts', 401, undefined, { authorization: 'Bearer invalid-synthetic-contacts-token' });
  // Origin denial happens in the shared ingress before the contact controller.
  const foreign = await fetch(new URL('/api/contacts', origin), { headers: { authorization: `Bearer ${accessToken}`, origin: 'https://foreign.invalid' } });
  assert.equal(foreign.status, 403); assert.equal((await foreign.json()).code, 'BROWSER_ORIGIN_FORBIDDEN');
  completed.push(`${label}-contacts-origin`);
  const suffix = randomUUID(), prefix = `NativeContacts-${suffix.slice(0, 8)}`;
  const group = contactGroupResponseSchema.parse(await request('create-group', 'POST', '/api/contacts/groups', 200, { name: `Native Contacts ${suffix}`, baseKind: 'GUEST', proposedPermissions: [] }));
  const groups = contactGroupsResponseSchema.parse(await request('groups', 'GET', '/API/CONTACTS/GROUPS/'));
  assert.ok(groups.some(candidate => candidate.id === group.id));
  const fieldId = randomUUID();
  const updatedGroup = contactGroupResponseSchema.parse(await request('update-template', 'PUT', `/api/contacts/groups/${group.id}/template`, 200, {
    expectedRevision: group.template.revision, fields: [{ id: fieldId, label: 'Synthetische Notiz', type: 'text', spacing: 0 }],
  }));
  assert.equal(updatedGroup.template.revision, group.template.revision + 1);
  const csvBody = { importId: randomUUID(), kind: 'PERSON', groupId: group.id, text: `Vorname;Nachname;Notiz\n${prefix} CSV;Probe;Synthetischer Import`, delimiter: ';',
    mapping: [{ column: 0, target: 'firstName' }, { column: 1, target: 'lastName' }, { column: 2, target: `field:${fieldId}` }], expectedTemplateRevision: updatedGroup.template.revision };
  const preview = contactCsvPreviewSchema.parse(await request('csv-preview', 'POST', '/api/contacts/csv/preview', 200, csvBody));
  assert.equal(preview.rows.length, 1); assert.equal(preview.rows[0]?.error, '');
  assert.equal(preview.rows[0]?.firstName, `${prefix} CSV`);
  const importBody = { ...csvBody, selectedRows: [1], expectedTemplateRevision: preview.templateRevision };
  const imported = contactCsvImportedSchema.parse(await request('csv-import', 'POST', '/api/contacts/csv/import', 200, importBody));
  assert.equal(imported.imported, 1); assert.equal(imported.contactIds.length, 1);
  assert.deepEqual(await request('csv-replay', 'POST', '/api/contacts/csv/import', 200, importBody), imported);
  const csvContactId = imported.contactIds[0]!;
  const created = contactDetailSchema.parse(await request('create', 'POST', '/api/contacts', 200, {
    kind: 'PERSON', groupId: group.id, firstName: `${prefix} Direct`, lastName: 'Probe', values: { [fieldId]: 'Synthetischer Kontakt' }, expectedTemplateRevision: updatedGroup.template.revision,
  }));
  assert.equal(created.groupId, group.id); assert.equal(created.values[fieldId], 'Synthetischer Kontakt');
  const read = contactDetailSchema.parse(await request('read', 'GET', `/api/contacts/${created.id}`));
  assert.deepEqual(read, created);
  assert.equal(Object.hasOwn(read, 'account'), false); assert.equal(Object.hasOwn(read, 'passwordHash'), false);
  const updateBody = { kind: 'PERSON', groupId: group.id, firstName: `${prefix} Updated`, lastName: 'Probe', values: { [fieldId]: 'Synthetische Änderung' },
    expectedTemplateRevision: updatedGroup.template.revision, expectedRevision: read.revision, expectedPersonUpdatedAt: read.personUpdatedAt };
  const updated = contactDetailSchema.parse(await request('update', 'PUT', `/api/contacts/${created.id}`, 200, updateBody));
  assert.equal(updated.revision, created.revision + 1); assert.equal(updated.values[fieldId], 'Synthetische Änderung');
  assert.deepEqual(await request('stale-update', 'PUT', `/api/contacts/${created.id}`, 409, updateBody), { code: 'CONTACTS_CHANGED' });
  const first = contactListResponseSchema.parse(await request('list-query', 'GET', `/api/contacts?query=${encodeURIComponent(prefix)}&limit=1`));
  assert.equal(first.contacts.length, 1); assert.ok(first.nextCursor);
  const second = contactListResponseSchema.parse(await request('list-cursor', 'GET', `/api/contacts?query=${encodeURIComponent(prefix)}&limit=1&cursor=${first.nextCursor}`));
  assert.equal(second.contacts.length, 1); assert.equal(second.nextCursor, null);
  assert.deepEqual(new Set([...first.contacts, ...second.contacts].map(contact => contact.id)), new Set([created.id, csvContactId]));
  assert.deepEqual(await request('invalid-query', 'GET', '/api/contacts?limit=101', 400), { code: 'CONTACTS_PAYLOAD_INVALID' });
  assert.deepEqual(await request('invalid-id', 'GET', '/api/contacts/not-a-uuid', 400), { code: 'CONTACTS_PAYLOAD_INVALID' });
  const people = contactPeopleImportedSchema.parse(await request('import-people', 'POST', '/api/contacts/import-people', 200, {}));
  assert.equal(people.contractVersion, 'bonni.contacts/v1');
  const deletion = contactDeletionInfoSchema.parse(await request('deletion-info', 'GET', `/api/contacts/${created.id}/deletion`));
  assert.equal(deletion.deleteGroup, false);
  assert.deepEqual(contactDeletedSchema.parse(await request('delete', 'DELETE', `/api/contacts/${created.id}`, 200, {
    expectedRevision: deletion.revision, expectedGroupRevision: deletion.groupRevision,
  })), { deleted: true, groupDeleted: false });
  assert.deepEqual(await request('deleted-absent', 'GET', `/api/contacts/${created.id}`, 404), { code: 'CONTACTS_NOT_FOUND' });
  const csvDeletion = contactDeletionInfoSchema.parse(await request('csv-deletion-info', 'GET', `/api/contacts/${csvContactId}/deletion`));
  assert.equal(csvDeletion.deleteGroup, true);
  assert.deepEqual(contactDeletedSchema.parse(await request('csv-delete', 'DELETE', `/api/contacts/${csvContactId}`, 200, {
    expectedRevision: csvDeletion.revision, expectedGroupRevision: csvDeletion.groupRevision,
  })), { deleted: true, groupDeleted: true });
  const remaining = contactGroupsResponseSchema.parse(await request('group-cleanup', 'GET', '/api/contacts/groups'));
  assert.equal(remaining.some(candidate => candidate.id === group.id), false);
  const specification = await request('openapi', 'GET', '/api/contracts/openapi.json') as { paths: Record<string, Record<string, { operationId: string }>> };
  assert.equal(specification.paths['/api/contacts']?.get?.operationId, 'contactsList');
  assert.equal(specification.paths['/api/contacts']?.post?.operationId, 'contactsCreate');
  assert.equal(specification.paths['/api/contacts/{id}']?.get?.operationId, 'contactsRead');
  assert.equal(specification.paths['/api/contacts/{id}']?.put?.operationId, 'contactsUpdate');
  assert.equal(specification.paths['/api/contacts/{id}']?.delete?.operationId, 'contactsDelete');
  return completed;
}
