import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  erasePersonalFileReferences, verifyPersonalFileReferencesErased, personalFileReferenceKey, personalFileReferencePrefix,
} from '../apps/backend/dist/system/routes/explorer/file-references/file-reference-repository.js';
import { fileReferenceFixture, REF_ALICE, REF_BOB, REF_TARGET, REF_SOURCE, REF_FOREIGN, REF_FILE, REF_SECOND_FILE, REF_FOREIGN_FILE } from './personal-file-references.fixture.js';

test('copy out stores only a reference and resolves current original metadata without byte I/O', async () => {
  const f = fileReferenceFixture(), before = structuredClone(f.files);
  const result = await f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  assert.equal(result.ok, true);
  assert.equal(result.file.id, REF_FILE);
  assert.equal(result.file.folderId, REF_TARGET);
  assert.equal(result.file.fileReference, true);
  assert.equal(result.file.canRename, false);
  assert.equal(result.file.folder.id, REF_SOURCE);
  assert.match(result.file.referenceId, /^[a-f0-9-]{36}$/u);
  assert.deepEqual(f.files, before);
  assert.equal(f.rows.size, 1);
  const row = f.rows.get(personalFileReferenceKey(REF_ALICE, REF_TARGET, REF_FILE));
  assert.deepEqual(Object.keys(row).sort(), ['createdAt', 'id', 'ownerId', 'sourceFileId', 'targetFolderId', 'updatedAt']);
  assert.ok(!JSON.stringify([...f.rows]).includes('Bericht.pdf'));
  f.files.get(REF_FILE).displayName = 'Aktueller Bericht.pdf';
  assert.equal((await f.service.list(REF_ALICE, REF_TARGET))[0]!.displayName, 'Aktueller Bericht.pdf');
  assert.deepEqual(f.calls.filter(call => !call.startsWith('access:') && !call.startsWith('source-list:')), ['metadata-create']);
});

test('source/target IDOR, readonly destinations, invalid bodies and nonhuman accounts cannot create references', async () => {
  const f = fileReferenceFixture();
  const copy = (sourceFileId = REF_FILE, targetFolderId = REF_TARGET) => f.service.copy(REF_ALICE, { sourceFileId, targetFolderId });
  await assert.rejects(copy(REF_FOREIGN_FILE), { code: 'FILE_REFERENCE_SOURCE_UNAVAILABLE' });
  await assert.rejects(copy(REF_FILE, REF_FOREIGN), { code: 'FILE_REFERENCE_ACCESS_DENIED' });
  await assert.rejects(copy(REF_FILE, REF_SOURCE), { code: 'FILE_REFERENCE_TARGET_READ_ONLY' });
  f.grants.set(`${REF_ALICE}:${REF_FOREIGN}`, f.permissions(true));
  await assert.rejects(copy(REF_FILE, REF_FOREIGN), { code: 'FILE_REFERENCE_ACCESS_DENIED' });
  await assert.rejects(f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET, ownerId: REF_BOB }), { code: 'FILE_REFERENCE_REQUEST_INVALID' });
  await assert.rejects(f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET + ':escape' }), { code: 'FILE_REFERENCE_REQUEST_INVALID' });
  f.accounts.get(REF_ALICE)!.isActive = false;
  await assert.rejects(copy(), { code: 'FILE_REFERENCE_ACCESS_DENIED' });
  f.accounts.get(REF_ALICE)!.isActive = true; f.accounts.get(REF_ALICE)!.type = 'SERVICE';
  await assert.rejects(copy(), { code: 'FILE_REFERENCE_ACCESS_DENIED' });
  assert.equal(f.rows.size, 0);
});

test('revoked copy/read grants or deleted sources disappear; target sharing never expands source access', async () => {
  const f = fileReferenceFixture();
  const grant = f.permissions(); f.grants.set(`${REF_ALICE}:${REF_FOREIGN}`, grant);
  await f.service.copy(REF_ALICE, { sourceFileId: REF_FOREIGN_FILE, targetFolderId: REF_TARGET });
  assert.equal((await f.service.list(REF_ALICE, REF_TARGET)).length, 1);
  grant.copy = false;
  assert.deepEqual(await f.service.list(REF_ALICE, REF_TARGET), []);
  await assert.rejects(f.service.copy(REF_ALICE, { sourceFileId: REF_FOREIGN_FILE, targetFolderId: REF_TARGET }), { code: 'FILE_REFERENCE_SOURCE_UNAVAILABLE' });
  grant.copy = true; grant.read = false;
  assert.deepEqual(await f.service.list(REF_ALICE, REF_TARGET), []);
  grant.read = true; f.grants.delete(`${REF_ALICE}:${REF_FOREIGN}`);
  assert.deepEqual(await f.service.list(REF_ALICE, REF_TARGET), []);
  f.grants.set(`${REF_ALICE}:${REF_FOREIGN}`, grant); f.files.get(REF_FOREIGN_FILE).deletedAt = new Date();
  assert.deepEqual(await f.service.list(REF_ALICE, REF_TARGET), []);
  f.grants.set(`${REF_BOB}:${REF_TARGET}`, f.permissions(true));
  assert.deepEqual(await f.service.list(REF_BOB, REF_TARGET), []);
  f.grants.delete(`${REF_BOB}:${REF_TARGET}`);
  await assert.rejects(f.service.list(REF_BOB, REF_TARGET), { code: 'FILE_REFERENCE_ACCESS_DENIED' });
  assert.equal(f.rows.size, 1);
});

test('target permissions are fresh and original files already at the target are rejected', async () => {
  const f = fileReferenceFixture();
  await f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  f.folders.get(REF_TARGET).readOnly = true;
  await assert.rejects(f.service.copy(REF_ALICE, { sourceFileId: REF_SECOND_FILE, targetFolderId: REF_TARGET }), { code: 'FILE_REFERENCE_TARGET_READ_ONLY' });
  assert.equal((await f.service.list(REF_ALICE, REF_TARGET)).length, 1);
  f.folders.get(REF_TARGET).readOnly = false;
  f.files.get(REF_SECOND_FILE).folderId = REF_TARGET;
  await assert.rejects(f.service.copy(REF_ALICE, { sourceFileId: REF_SECOND_FILE, targetFolderId: REF_TARGET }), { code: 'FILE_REFERENCE_EXISTS' });
  f.folders.get(REF_TARGET).deletedAt = new Date();
  await assert.rejects(f.service.list(REF_ALICE, REF_TARGET));
});

test('ordinary list-only and read-only shared-folder grants remain valid without exposing owner references', async () => {
  const f = fileReferenceFixture();
  await f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  const listOnly = f.permissions(); listOnly.read = false; listOnly.copy = false;
  f.grants.set(`${REF_BOB}:${REF_TARGET}`, listOnly);
  const before = f.calls.length;
  assert.deepEqual(await f.service.list(REF_BOB, REF_TARGET), []);
  const readOnly = f.permissions(); readOnly.list = false; readOnly.copy = false;
  f.grants.set(`${REF_BOB}:${REF_TARGET}`, readOnly);
  assert.deepEqual(await f.service.list(REF_BOB, REF_TARGET), []);
  assert.ok(f.calls.slice(before).every(call => !call.startsWith('source-list:')));
  const neither = f.permissions(); neither.list = false; neither.read = false;
  f.grants.set(`${REF_BOB}:${REF_TARGET}`, neither);
  await assert.rejects(f.service.list(REF_BOB, REF_TARGET), { code: 'FILE_REFERENCE_ACCESS_DENIED' });
  assert.equal(f.rows.size, 1);
});

test('serializable duplicate and quota races admit one copy and bounded conflicts retry', async () => {
  const f = fileReferenceFixture();
  f.conflict(2);
  await f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  assert.equal(f.transactions(), 3);
  const duplicate = await Promise.allSettled([1, 2].map(() => f.service.copy(REF_ALICE, { sourceFileId: REF_SECOND_FILE, targetFolderId: REF_TARGET })));
  assert.equal(duplicate.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((duplicate.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'FILE_REFERENCE_EXISTS');
  const quota = fileReferenceFixture();
  for (let index = 0; index < 999; index++) quota.rows.set(personalFileReferencePrefix(REF_ALICE) + `synthetic-${index}`, {});
  const boundary = await Promise.allSettled([REF_FILE, REF_SECOND_FILE].map(sourceFileId => quota.service.copy(REF_ALICE, { sourceFileId, targetFolderId: REF_TARGET })));
  assert.equal(boundary.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((boundary.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'FILE_REFERENCE_LIMIT');
  assert.equal(quota.rows.size, 1000);
  const exhausted = fileReferenceFixture(); exhausted.conflict(3);
  await assert.rejects(exhausted.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET }));
  assert.equal(exhausted.transactions(), 3); assert.equal(exhausted.rows.size, 0);
});

test('erasure uses exact owner prefixes, the caller transaction, and no source deletion', async () => {
  const f = fileReferenceFixture(), originals = structuredClone(f.files);
  await f.service.copy(REF_ALICE, { sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  const otherKey = personalFileReferencePrefix(REF_ALICE + '-other') + 'unrelated'; f.rows.set(otherKey, {});
  f.rows.set('unrelated-system-setting', { keep: true });
  await assert.rejects(f.prisma.$transaction(async tx => {
    await erasePersonalFileReferences(tx, [REF_ALICE]);
    assert.equal(await verifyPersonalFileReferencesErased(tx, [REF_ALICE]), true);
    throw new Error('roll back');
  }, { isolationLevel: 'Serializable' }));
  assert.equal(await verifyPersonalFileReferencesErased(f.prisma, [REF_ALICE]), false);
  await f.prisma.$transaction(async tx => { await erasePersonalFileReferences(tx, [REF_ALICE, REF_ALICE]); }, { isolationLevel: 'Serializable' });
  assert.equal(await verifyPersonalFileReferencesErased(f.prisma, [REF_ALICE]), true);
  assert.equal(f.rows.has(otherKey), true); assert.equal(f.rows.has('unrelated-system-setting'), true);
  assert.deepEqual(f.files, originals);
  await assert.rejects(erasePersonalFileReferences(f.prisma, ['bad:prefix']), /FILE_REFERENCE_ERASURE_SCOPE_INVALID/u);
  await erasePersonalFileReferences(f.prisma, []);
});
