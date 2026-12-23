import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from '@bonni/core-http';
import {
  createDocumentArchiveService, documentArchiveCategory, DocumentArchiveError,
  type DocumentArchiveReadPort, type DocumentArchiveSourceFile, type DocumentArchiveSourceFolder, type DocumentArchiveUploadPort,
} from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.service.js';
import { createDocumentArchiveRouter } from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.routes.js';
import {
  parsePersonalDocumentArchiveMembership, personalDocumentArchiveKey,
  createDocumentArchiveUploadRepository, parseDocumentArchiveUploadReceipt, personalDocumentUploadKey,
  DocumentArchiveUploadReplay, erasePersonalDocumentArchiveMemberships, verifyPersonalDocumentArchiveMembershipsErased,
  type DocumentArchiveMembershipRepository, type DocumentArchiveUploadRepository,
} from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.repository.js';

const ALICE = 'archive-alice', BOB = 'archive-bob';
const access = { list: true, read: true, copy: true };
const sourceFolder = (id: string, permissions: DocumentArchiveSourceFolder['permissions'] = access): DocumentArchiveSourceFolder => ({ id, permissions });
function file(id: string, originalName: string, year = 2026, folderId = 'personal'): DocumentArchiveSourceFile {
  return { id, folderId, originalName, displayName: `Alias ${id}`, mimeType: 'application/octet-stream', sizeBytes: 123,
    createdAt: `${year}-05-06T12:00:00.000Z`, updatedAt: '2026-12-19T10:00:00.000Z',
    folder: { id: folderId, permissions: access } };
}
function fixture(initialFiles: DocumentArchiveSourceFile[] = [], registerInitial = true) {
  const calls: string[] = [], rows = new Map<string, { folder: DocumentArchiveSourceFolder; files: DocumentArchiveSourceFile[] }>();
  rows.set('personal', { folder: sourceFolder('personal'), files: initialFiles });
  const registered = new Map<string, Set<string>>([[ALICE, new Set(registerInitial ? initialFiles.map(value => value.id) : [])]]);
  let allowed = true;
  const memberships: DocumentArchiveMembershipRepository = {
    async list(owner) { calls.push(`${owner}:memberships`); return [...registered.get(owner) ?? []]; },
    registration(owner) { calls.push(`${owner}:registration`); return async (_transaction, created) => {
      const ids = registered.get(owner) ?? new Set<string>(); ids.add(created.id); registered.set(owner, ids);
    }; },
  };
  const port: DocumentArchiveReadPort = {
    async workspace(owner) { calls.push(`${owner}:workspace`); if (!allowed) throw Object.assign(new Error('private database details'), { statusCode: 401 }); return { accountId: owner }; },
    async sources(owner, ids) {
      calls.push(`${owner}:sources`); if (owner !== ALICE) return [];
      return [...rows].flatMap(([folderId, row]) => row.files.filter(value => ids.includes(value.id)).map(value => ({ id: value.id, folderId })));
    },
    async folder(owner, folderId) { calls.push(`${owner}:folder:${folderId}`); const row = rows.get(folderId); if (!allowed || owner !== ALICE || !row) throw Object.assign(new Error('private object key'), { statusCode: 403 }); return row.folder; },
    async files(owner, folderId, ids) { calls.push(`${owner}:files:${folderId}`); const row = rows.get(folderId); if (!allowed || owner !== ALICE || !row) throw Object.assign(new Error('private object key'), { statusCode: 403 }); return row.files.filter(value => ids.includes(value.id)); },
  };
  const service = (limits?: { maxFolders?: number; maxFiles?: number; timeoutMs?: number; maxConcurrent?: number }) => createDocumentArchiveService({ port, memberships, ...(limits ? { limits } : {}) });
  return { port, memberships, rows, calls, registered, service, setAllowed(value: boolean) { allowed = value; } };
}
const rejectsCode = (code: string) => (error: unknown) => error instanceof DocumentArchiveError && error.code === code;
const UPLOAD_ID = '0c332885-63fa-4a14-8acd-6ee2b2805234';

function retryFixture() {
  const f = fixture([], false), receipts = new Map<string, unknown>();
  let uploadCalls = 0;
  const systemSetting = {
    async findUnique(input: { where: { key: string } }) { return receipts.has(input.where.key) ? { value: receipts.get(input.where.key) } : null; },
    async create(input: { data: { key: string; value: unknown } }) { assert.ok(!receipts.has(input.data.key)); receipts.set(input.data.key, input.data.value); return input.data; },
  };
  const transaction = { async $queryRaw() {}, account: { async findUnique() { return { isActive: true, type: 'MEMBER', personId: 'alice-person' }; } }, systemSetting };
  const uploads = createDocumentArchiveUploadRepository({ prisma: { systemSetting } });
  const uploadPort: DocumentArchiveUploadPort = {
    async workspace(owner) { return { accountId: owner, roots: [{ ...sourceFolder('personal', { ...access, write: true }), kind: 'PERSONAL', readOnly: false }] }; },
    async upload(owner, folderId, input, registration) {
      uploadCalls++;
      const received = { ...file('received-' + uploadCalls, String(input.originalName)), sizeBytes: input.bytes.length,
        mimeType: String(input.mimeType || 'application/octet-stream'), displayName: String(input.displayName || input.originalName) };
      await registration(transaction as unknown as Parameters<typeof registration>[0], {
        id: received.id, ownerPersonId: 'alice-person', createdByAccountId: owner, createdAt: new Date(received.createdAt!),
      });
      f.rows.get(folderId)!.files.push(received); return { file: received };
    },
  };
  const service = (receiptPort: DocumentArchiveUploadRepository = uploads) => createDocumentArchiveService({ port: f.port, memberships: f.memberships, uploadPort, uploads: receiptPort });
  return { ...f, receipts, uploads, service, get uploadCalls() { return uploadCalls; } };
}

test('new intake stays empty despite existing files and reveals no other account intake', async () => {
  const f = fixture([file('existing', 'already-here.pdf')], false), service = f.service();
  const before = JSON.stringify([...f.rows]);
  const root = await service.list(ALICE);
  assert.deepEqual(root.entries, []); assert.deepEqual(root.files, []);
  assert.equal(root.folder.name, 'Dokumentenablage'); assert.equal(root.folder.id, 'doc-archive:');
  assert.equal(root.capabilities.upload, true); assert.equal(root.maxFolders, 7);
  assert.ok(!f.calls.some(value => /:(?:sources|folder|files)(?::|$)/u.test(value)), 'empty intake performs no source enumeration');
  assert.equal(JSON.stringify([...f.rows]), before, 'opening the intake never imports existing files');
  f.registered.set(ALICE, new Set(['existing']));
  assert.equal((await service.list(ALICE)).entries.length, 1);
  assert.deepEqual((await service.list(BOB)).entries, []);
  await assert.rejects(service.list(BOB, 'documents'), rejectsCode('DOCUMENT_ARCHIVE_FOLDER_NOT_FOUND'));
});

test('populated categories use original metadata and never expose storage details or writable managed folders', async () => {
  const privateSource = Object.assign(file('pdf', 'bericht.pdf'), { displayName: 'bild.png', storageKey: 'secret-folder', storageName: 'secret-storage', objectKey: 'secret-blob' });
  const f = fixture([privateSource, file('image', 'foto.jpg'), file('music', 'musik.mp3'), file('video', 'film.mp4'), file('archive', 'sicherung.rar'), file('program', 'software.exe'), file('other', 'unknown.dat')]);
  const before = JSON.stringify([...f.rows]), service = f.service(), root = await service.list(ALICE);
  assert.deepEqual(root.entries.map(entry => entry.name), ['Dokumente', 'Bilder', 'Musik', 'Videos', 'Archive', 'Programme', 'Sonstiges']);
  for (const entry of root.entries) { assert.equal(entry.readOnly, true); assert.equal(entry.permissions.write, false); }
  const leaf = await service.list(ALICE, 'documents/y-2026');
  assert.deepEqual(leaf.files.map(value => value.id), ['pdf']); assert.deepEqual(leaf.trail.map(value => value.name), ['Dokumentenablage', 'Dokumente', '2026']);
  assert.equal(leaf.capabilities.upload, false);
  assert.equal(leaf.files[0]!.displayName, 'bild.png'); assert.equal(leaf.files[0]!.sourceFileId, 'pdf');
  assert.equal(leaf.files[0]!.sourceFolderId, 'personal'); assert.equal(leaf.files[0]!.canCopy, true); assert.equal(leaf.files[0]!.canRename, false);
  const text = JSON.stringify(leaf); for (const secret of ['secret-folder', 'secret-storage', 'secret-blob', 'storageName', 'storageKey', 'objectKey']) assert.ok(!text.includes(secret), secret);
  assert.equal(JSON.stringify([...f.rows]), before);
  assert.equal(documentArchiveCategory('renamed.unknown', 'image/png'), 'images');
  assert.equal(documentArchiveCategory('x.pdf', 'image/png'), 'documents');
});

test('recursive year ranges contain at most seven direct folders and reach each received file once', async () => {
  const values = Array.from({ length: 60 }, (_value, index) => file(`document-${index}`, 'report.pdf', 1960 + index));
  const undated = file('undated', 'note.txt'); delete undated.createdAt; delete undated.updatedAt; values.push(undated);
  const f = fixture(values), service = f.service(), seen = new Set<string>(); let ranges = 0;
  async function visit(path: string) {
    const listing = await service.list(ALICE, path);
    assert.ok(listing.entries.length <= 7, path); assert.ok(listing.trail.length <= 24);
    for (const value of listing.files) { assert.ok(!seen.has(value.id)); seen.add(value.id); }
    for (const entry of listing.entries) { if (entry.documentArchivePath.includes('/r-')) ranges++; await visit(entry.documentArchivePath); }
  }
  await visit(''); assert.equal(seen.size, values.length); assert.ok(ranges > 7);
  await assert.rejects(service.list(ALICE, 'images'), rejectsCode('DOCUMENT_ARCHIVE_FOLDER_NOT_FOUND'));
  await assert.rejects(service.list(ALICE, 'documents/y-1800'), rejectsCode('DOCUMENT_ARCHIVE_FOLDER_NOT_FOUND'));
});

test('membership and source authorization are checked again on every read', async () => {
  const f = fixture([file('own', 'own.pdf')]);
  f.rows.set('shared', { folder: sourceFolder('shared', { list: true, read: true, copy: false }), files: [{ ...file('shared-file', 'shared.pdf', 2025, 'shared'), folder: { id: 'shared', permissions: { list: true, read: true, copy: false } } }] });
  f.registered.get(ALICE)!.add('shared-file');
  const service = f.service(), listing = await service.list(ALICE, 'documents/y-2025');
  assert.equal(listing.files[0]!.canCopy, false); assert.equal(listing.files[0]!.canDownload, true);
  assert.equal(f.calls.filter(call => call === `${ALICE}:folder:shared`).length, 1);
  f.rows.get('shared')!.folder.permissions = { list: false, read: false, copy: false };
  await assert.rejects(service.list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_ACCESS_CHANGED'));
  f.registered.get(ALICE)!.delete('shared-file');
  assert.deepEqual((await service.list(ALICE)).entries.map(value => value.name), ['Dokumente']);
  f.setAllowed(false); await assert.rejects(service.list(ALICE), error => (error as { statusCode: number }).statusCode === 401);
});

test('malformed paths, cross-folder records, and traversal limits fail without a partial listing', async () => {
  const f = fixture([file('first', 'a.pdf'), file('second', 'b.pdf')]);
  await assert.rejects(f.service({ maxFiles: 1 }).list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_LIMIT'));
  const service = f.service(), before = f.calls.length;
  for (const path of ['../personal', '/documents', 'documents/', 'documents//y-2026', 'documents\\y-2026', '%2e%2e', ['documents'], 'documents/' + Array(25).fill('y-2026').join('/')]) await assert.rejects(service.list(ALICE, path), rejectsCode('DOCUMENT_ARCHIVE_PATH_INVALID'));
  assert.equal(f.calls.length, before, 'syntax is rejected before archive reads');
  f.rows.get('personal')!.files = [file('first', 'secret.pdf', 2026, 'unrelated')];
  await assert.rejects(service.list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_SOURCE_INVALID'));
  f.rows.get('personal')!.files = [file('first', 'a.pdf')];
  f.rows.set('second-folder', { folder: sourceFolder('second-folder'), files: [file('second', 'b.pdf', 2025, 'second-folder')] });
  await assert.rejects(f.service({ maxFolders: 1 }).list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_LIMIT'));
  f.port.workspace = async () => ({ accountId: BOB });
  await assert.rejects(service.list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_SOURCE_INVALID'));
});

test('deadline blocks late traversal and retains capacity until the pending read settles', async () => {
  const f = fixture(); let finish: ((value: Awaited<ReturnType<DocumentArchiveReadPort['workspace']>>) => void) | undefined;
  f.port.workspace = () => new Promise(resolve => { finish = resolve; });
  const service = f.service({ timeoutMs: 20, maxConcurrent: 1 });
  await assert.rejects(service.list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_TIMEOUT'));
  await assert.rejects(service.list(ALICE), rejectsCode('DOCUMENT_ARCHIVE_BUSY'));
  finish!({ accountId: ALICE }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 0, 'expired read never follows into membership or source reads');
  f.port.workspace = async owner => ({ accountId: owner });
  assert.deepEqual((await service.list(ALICE)).entries, []);
});

test('upload chooses the own writable personal root and registers the received file before projecting it', async () => {
  const f = fixture([file('existing', 'unregistered.pdf')], false); let uploadCalls = 0;
  const uploadPort: DocumentArchiveUploadPort = {
    async workspace(owner) { return { accountId: owner, roots: [
      { ...sourceFolder('shared'), kind: 'PERSONAL', shared: true, readOnly: false },
      { ...sourceFolder('documents'), kind: 'DOCUMENTS', readOnly: false },
      { ...sourceFolder('personal', { ...access, write: true }), kind: 'PERSONAL', readOnly: false },
    ] }; },
    async upload(owner, folderId, input, registration) {
      uploadCalls++; assert.equal(owner, ALICE); assert.equal(folderId, 'personal'); assert.equal(input.originalName, 'received.pdf');
      const received = file('received', 'received.pdf');
      await registration({} as Parameters<typeof registration>[0], { id: received.id, ownerPersonId: 'alice-person', createdByAccountId: owner, createdAt: new Date(received.createdAt!) });
      f.rows.get(folderId)!.files.push(received); return { file: received };
    },
  };
  const service = createDocumentArchiveService({ port: f.port, memberships: f.memberships, uploadPort });
  const result = await service.upload(ALICE, { bytes: Buffer.from('document'), originalName: 'received.pdf' });
  assert.equal(uploadCalls, 1); assert.equal(result.file.id, 'received'); assert.equal(result.documentArchivePath, 'documents');
  assert.deepEqual((await service.list(ALICE, 'documents/y-2026')).files.map(value => value.id), ['received']);
  assert.deepEqual((await service.list(BOB)).entries, []);
  uploadPort.workspace = async owner => ({ accountId: owner, roots: [{ ...sourceFolder('personal', { ...access, write: true }), kind: 'PERSONAL', readOnly: true }] });
  await assert.rejects(service.upload(ALICE, { bytes: Buffer.from('x'), originalName: 'x.pdf' }), rejectsCode('DOCUMENT_ARCHIVE_UPLOAD_DENIED'));
  assert.equal(uploadCalls, 1);
});

test('membership metadata rejects foreign accounts, mismatched source ids, and extra fields', () => {
  const key = personalDocumentArchiveKey(ALICE, 'received');
  const row = { version: 1, accountId: ALICE, sourceFileId: 'received', createdAt: '2026-12-19T12:00:00.000Z' };
  assert.deepEqual(parsePersonalDocumentArchiveMembership(row, key, ALICE), row);
  for (const [value, rowKey, owner] of [[row, key, BOB], [{ ...row, sourceFileId: 'different' }, key, ALICE], [{ ...row, extra: true }, key, ALICE], [{ ...row, createdAt: 'invalid' }, key, ALICE]] as const) assert.throws(() => parsePersonalDocumentArchiveMembership(value, rowKey, owner), rejectsCode('DOCUMENT_ARCHIVE_SOURCE_INVALID'));
});

test('stable upload jobs reconcile a lost response and replay without another file or registration', async () => {
  const f = retryFixture(), service = f.service();
  assert.deepEqual(await service.status(ALICE, UPLOAD_ID), { ok: true, uploaded: false, uploadId: UPLOAD_ID });
  const input = { bytes: Buffer.from('document'), originalName: 'received.pdf', displayName: 'First name', mimeType: 'application/pdf', uploadId: UPLOAD_ID };
  const first = await service.upload(ALICE, input);
  assert.equal(first.file.id, 'received-1'); assert.equal(f.uploadCalls, 1);
  const status = await service.status(ALICE, UPLOAD_ID.toUpperCase());
  assert.equal(status.uploaded, true); assert.equal('file' in status && status.file.id, first.file.id);
  assert.doesNotMatch(JSON.stringify(status), /fingerprint|sha256|objectKey|storageKey/u);
  const retry = await service.upload(ALICE, { ...input, displayName: 'A later name' });
  assert.equal(retry.file.id, first.file.id); assert.equal(retry.file.displayName, 'First name');
  assert.equal('reused' in retry && retry.reused, true); assert.equal(f.uploadCalls, 1);
  assert.equal(f.rows.get('personal')!.files.length, 1); assert.equal(f.receipts.size, 1);
  assert.deepEqual(await service.status(BOB, UPLOAD_ID), { ok: true, uploaded: false, uploadId: UPLOAD_ID });
  for (const patch of [{ bytes: Buffer.from('different') }, { originalName: 'other.pdf' }, { mimeType: 'image/png' }]) {
    await assert.rejects(service.upload(ALICE, { ...input, ...patch }), rejectsCode('DOCUMENT_ARCHIVE_UPLOAD_CONFLICT'));
  }
  assert.equal(f.uploadCalls, 1);
  f.rows.get('personal')!.folder.permissions = { list: false, read: false, copy: false };
  await assert.rejects(service.status(ALICE, UPLOAD_ID), rejectsCode('DOCUMENT_ARCHIVE_ACCESS_CHANGED'));
  f.setAllowed(false);
  await assert.rejects(service.status(ALICE, UPLOAD_ID), error => (error as { statusCode: number }).statusCode === 401);
});

test('a concurrent registration found after prelookup rolls back the tentative second upload', async () => {
  const f = retryFixture(), input = { bytes: Buffer.from('document'), originalName: 'received.pdf', uploadId: UPLOAD_ID };
  const first = await f.service().upload(ALICE, input);
  const racePort: DocumentArchiveUploadRepository = { ...f.uploads, async find() { return null; } };
  const replay = await f.service(racePort).upload(ALICE, input);
  assert.equal(replay.file.id, first.file.id); assert.equal('reused' in replay && replay.reused, true);
  assert.equal(f.uploadCalls, 2, 'second attempt reached the transactional registration');
  assert.equal(f.rows.get('personal')!.files.length, 1, 'replay exception prevents committing the tentative file');
  assert.equal(f.registered.get(ALICE)!.size, 1); assert.equal(f.receipts.size, 1);
  f.registered.get(ALICE)!.clear();
  await assert.rejects(f.service().status(ALICE, UPLOAD_ID), rejectsCode('DOCUMENT_ARCHIVE_UPLOAD_STALE'));
});

test('upload receipt validation, replay conflicts and account erasure stay scoped', async () => {
  const f = retryFixture();
  await f.service().upload(ALICE, { bytes: Buffer.from('document'), originalName: 'received.pdf', uploadId: UPLOAD_ID });
  const key = personalDocumentUploadKey(ALICE, UPLOAD_ID), raw = f.receipts.get(key);
  const receipt = parseDocumentArchiveUploadReceipt(raw, key, ALICE);
  for (const [value, rowKey, owner] of [[raw, key, BOB], [{ ...receipt, sourceFileId: '../different' }, key, ALICE],
    [{ ...receipt, uploadId: 'invalid' }, key, ALICE], [{ ...receipt, fingerprint: 'bad' }, key, ALICE],
    [{ ...receipt, extra: true }, key, ALICE]] as const) {
    assert.throws(() => parseDocumentArchiveUploadReceipt(value, rowKey, owner), rejectsCode('DOCUMENT_ARCHIVE_SOURCE_INVALID'));
  }
  const registration = f.uploads.registration(ALICE, UPLOAD_ID, receipt.fingerprint, async () => assert.fail('an existing receipt never registers again'));
  const transaction = { async $queryRaw() {}, account: { async findUnique() { return { isActive: true, type: 'MEMBER', personId: 'alice-person' }; } },
    systemSetting: { async findUnique() { return { value: receipt }; } } };
  await assert.rejects(registration(transaction as unknown as Parameters<typeof registration>[0], {
    id: 'tentative', createdByAccountId: ALICE, ownerPersonId: 'alice-person', createdAt: new Date(),
  }), error => error instanceof DocumentArchiveUploadReplay && error.receipt.sourceFileId === receipt.sourceFileId);
  let deletion: unknown;
  await erasePersonalDocumentArchiveMemberships({ systemSetting: { async deleteMany(input: unknown) { deletion = input; } } }, [ALICE]);
  assert.deepEqual(deletion, { where: { OR: [
    { key: { startsWith: 'personal-document-archive:' + ALICE + ':' } }, { key: { startsWith: 'personal-document-upload:' + ALICE + ':' } },
    { key: { startsWith: 'personal-document-access:' + ALICE + ':' } },
  ] } });
  assert.equal(await verifyPersonalDocumentArchiveMembershipsErased({ systemSetting: { async count(input: unknown) { assert.deepEqual(input, deletion); return 0; } } }, [ALICE]), true);
});

test('router authenticates before reads or uploads and permits only the dedicated binary intake', async t => {
  const f = fixture([file('document', 'report.pdf')]); let actor: string | undefined, uploads = 0;
  const uploadPort: DocumentArchiveUploadPort = {
    async workspace(owner) { return { accountId: owner, roots: [{ ...sourceFolder('personal', { ...access, write: true }), kind: 'PERSONAL', readOnly: false }] }; },
    async upload(_owner, _folder, input) { uploads++; assert.equal(input.originalName, 'upload.pdf'); assert.equal(input.bytes.toString(), 'bytes'); return { file: file('uploaded', 'upload.pdf') }; },
  };
  const surface = http();
  surface.use('/archive', createDocumentArchiveRouter(createDocumentArchiveService({ port: f.port, memberships: f.memberships, uploadPort }), {
    authenticate(req, _res, next) { if (actor) req.auth = { accountId: actor }; req.user = { accountId: ALICE }; return next(); },
  }));
  const app = await surface.createNestApplication(), server = app.getHttpAdapter().getInstance(); t.after(() => app.close());
  for (const [method, url] of [['GET', '/archive?path=../secret'], ['POST', '/archive/files'], ['DELETE', '/archive/something']] as const) assert.equal((await server.inject({ method, url })).statusCode, 401);
  assert.equal(f.calls.length, 0); assert.equal(uploads, 0); actor = ALICE;
  let response = await server.inject({ method: 'GET', url: '/archive?path=documents/y-2026' });
  assert.equal(response.statusCode, 200); assert.equal(response.json().files[0].id, 'document'); assert.equal(response.headers['cache-control'], 'no-store');
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const) { response = await server.inject({ method, url: '/archive' }); assert.equal(response.statusCode, 405); assert.equal(response.headers.allow, 'GET'); }
  for (const url of ['/archive?path=documents&ownerId=foreign', '/archive?path=documents&path=images', '/archive?path=../personal']) assert.equal((await server.inject({ method: 'GET', url })).statusCode, 400);
  response = await server.inject({ method: 'POST', url: '/archive/files', headers: { 'content-type': 'application/octet-stream', 'x-archive-original-name': 'upload.pdf' }, payload: Buffer.from('bytes') });
  assert.equal(response.statusCode, 201); assert.equal(response.json().documentArchivePath, 'documents'); assert.equal(uploads, 1);
  for (const [url, headers] of [
    ['/archive/files?folderId=foreign', { 'content-type': 'application/octet-stream', 'x-archive-original-name': 'upload.pdf' }],
    ['/archive/files', { 'content-type': 'application/json', 'x-archive-original-name': 'upload.pdf' }],
    ['/archive/files', { 'content-type': 'application/octet-stream', 'x-archive-original-name': '%ZZ' }],
  ] as const) assert.ok((await server.inject({ method: 'POST', url, headers, payload: Buffer.from('bytes') })).statusCode >= 400);
  assert.equal(uploads, 1, 'invalid intake requests never reach storage');
  f.setAllowed(false); response = await server.inject({ method: 'GET', url: '/archive' }); assert.equal(response.statusCode, 401);
  assert.ok(!response.body.includes('private database')); assert.ok(!response.body.includes('private object key'));
});

test('real router reconciles a committed job, rejects changed content, and never accepts a foreign owner', async t => {
  const f = retryFixture(); let actor: string | undefined;
  const surface = http();
  surface.use('/archive', createDocumentArchiveRouter(f.service(), {
    authenticate(req, _res, next) { if (actor) req.auth = { accountId: actor }; return next(); },
  }));
  const app = await surface.createNestApplication(), server = app.getHttpAdapter().getInstance(); t.after(() => app.close());
  const statusUrl = '/archive/uploads/' + UPLOAD_ID;
  for (const url of [statusUrl, '/archive/uploads/invalid']) assert.equal((await server.inject({ method: 'GET', url })).statusCode, 401);
  assert.equal(f.calls.length, 0); actor = ALICE;
  let response = await server.inject({ method: 'GET', url: statusUrl });
  assert.equal(response.statusCode, 200); assert.deepEqual(response.json(), { ok: true, uploadId: UPLOAD_ID, uploaded: false });
  assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(f.uploadCalls, 0);
  for (const url of ['/archive/uploads/invalid', statusUrl + '?ownerId=' + BOB]) assert.equal((await server.inject({ method: 'GET', url })).statusCode, 400);
  const request = { method: 'POST' as const, url: '/archive/files', headers: {
    'content-type': 'application/octet-stream', 'x-archive-original-name': 'received.pdf', 'x-archive-content-type': 'application%2Fpdf', 'x-archive-upload-id': UPLOAD_ID,
  }, payload: Buffer.from('document') };
  response = await server.inject({ ...request, headers: { ...request.headers, 'x-archive-upload-id': 'invalid' } });
  assert.equal(response.statusCode, 400); assert.equal(f.uploadCalls, 0);
  response = await server.inject(request); assert.equal(response.statusCode, 201);
  const firstId = response.json().file.id;
  response = await server.inject({ method: 'GET', url: statusUrl });
  assert.equal(response.statusCode, 200); assert.equal(response.json().uploaded, true); assert.equal(response.json().file.id, firstId);
  assert.doesNotMatch(response.body, /fingerprint|sha256|storageKey|objectKey/u);
  response = await server.inject(request);
  assert.equal(response.statusCode, 201); assert.equal(response.json().reused, true); assert.equal(response.json().file.id, firstId);
  assert.equal(f.uploadCalls, 1);
  response = await server.inject({ ...request, payload: Buffer.from('changed') });
  assert.equal(response.statusCode, 409); assert.equal(response.json().error.code, 'DOCUMENT_ARCHIVE_UPLOAD_CONFLICT'); assert.equal(f.uploadCalls, 1);
  response = await server.inject({ method: 'POST', url: statusUrl });
  assert.equal(response.statusCode, 405); assert.equal(response.headers.allow, 'GET');
  actor = BOB; response = await server.inject({ method: 'GET', url: statusUrl });
  assert.equal(response.statusCode, 200); assert.deepEqual(response.json(), { ok: true, uploadId: UPLOAD_ID, uploaded: false });
  actor = ALICE; f.setAllowed(false); response = await server.inject({ method: 'GET', url: statusUrl });
  assert.equal(response.statusCode, 401); assert.ok(!response.body.includes('private'));
});
