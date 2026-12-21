import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createDocumentArchiveService, validateDocumentArchivePath, businessEligible, suggestBusinessKind,
  type Business, type DocumentArchiveSourceFile,
} from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.service.js';

const owner = 'owner';
const folder = { id: 'personal', permissions: { list: true, read: true, copy: true, write: true } };
const file = (id: string, originalName: string, year = 2026): DocumentArchiveSourceFile => ({
  id, originalName, folderId: folder.id, folder, displayName: 'Rechnung alias', mimeType: 'application/octet-stream',
  sizeBytes: 123, createdAt: year + '-01-01T10:00:00Z',
});
function fixture(files: DocumentArchiveSourceFile[]) {
  const states = new Map<string, Business>();
  const calls: string[][] = [];
  const service = createDocumentArchiveService({
    port: {
      async workspace(accountId) { return { accountId }; },
      async sources(accountId, ids) { return ids.map(id => ({ id, folderId: folder.id })); },
      async files(accountId, folderId, ids) { return files.filter(row => ids.includes(row.id)); },
      async folder() { return folder; },
      async listBusiness(accountId, ids) {
        assert.equal(accountId, owner);
        calls.push([...ids]);
        return states;
      },
    },
    memberships: {
      async list(accountId) { return accountId === owner ? files.map(row => row.id) : []; },
      registration() { return async () => {}; },
    },
    uploadPort: {
      async workspace(accountId) { return { accountId, roots: [{ ...folder, kind: 'PERSONAL', readOnly: false }] }; },
      async upload(accountId, folderId, input) {
        const created = file('new', String(input.originalName));
        files.push(created);
        return { file: created };
      },
    },
    uploads: {
      async find(accountId, uploadId) {
        return { version: 1, accountId, uploadId, sourceFileId: 'new', fingerprint: '0'.repeat(64), createdAt: new Date().toISOString() };
      },
      registration() { return async () => {}; },
    },
  });
  return { service, states, calls };
}

test('business hints require a supported file and an unambiguous original name', () => {
  for (const [name, mimeType] of [['bon.jpg', 'image/jpeg'], ['abc.JPEG', 'application/octet-stream'],
    ['Mietvertrag.pdf', 'application/pdf'], ['foo.png', 'image/png'], ['foo.webp', 'image/webp']] as const) {
    assert.ok(businessEligible(name, mimeType));
  }
  assert.equal(businessEligible('bon.jpeg.exe', 'image/jpeg'), false);
  assert.equal(businessEligible('bon.pdf', 'image/png'), false);
  assert.equal(suggestBusinessKind('bon_12.png'), 'TILL');
  assert.equal(suggestBusinessKind('Mietvertrag-2026.pdf'), 'CONTRACT');
  assert.equal(suggestBusinessKind('Schlussrechnung 9.pdf'), 'INVOICE');
  assert.equal(suggestBusinessKind('Bonn.jpg'), null);
  assert.equal(suggestBusinessKind('Rechnung-Vertrag.pdf'), null);
  for (const path of ['images/receipts', 'documents/invoices/contracts', 'documents/y-2024/contracts', 'documents/receipts/..']) {
    assert.throws(() => validateDocumentArchivePath(path), /DOCUMENT_ARCHIVE_PATH_INVALID/u);
  }
});

test('one visible original per file, private by default, owner corrections include an explicit no-category choice', async () => {
  const { service, states, calls } = fixture([file('a', 'Kassenbon.jpg'), file('b', 'Rechnung-Vertrag.pdf'), file('c', 'Rechnung.exe')]);
  const first = await service.list(owner, 'documents/receipts/y-2026');
  assert.deepEqual(first.trail.map(item => item.name), ['Dokumentenablage', 'Dokumente', 'Kassenbons', '2026']);
  assert.deepEqual(first.files[0]?.business, { kind: 'TILL', revision: 0, stueberl: false, kontor: false, suggested: true });
  assert.equal(first.files[0]?.sourceFileId, 'a');
  assert.deepEqual(calls, [['a', 'b']]);
  assert.deepEqual((await service.list('else')).entries, []);
  assert.equal(calls.length, 1);
  assert.equal((await service.list(owner, 'documents/y-2026')).files[0]?.business?.kind, null);
  assert.equal((await service.list(owner, 'programs/y-2026')).files[0]?.business, undefined);
  states.set('a', { kind: null, revision: 1, stueberl: false, kontor: false });
  states.set('b', { kind: 'CONTRACT', revision: 2, stueberl: false, kontor: true });
  const image = (await service.list(owner, 'images/y-2026')).files[0]!;
  assert.equal(image.id, 'a');
  assert.deepEqual(image.business, states.get('a'));
  const contract = (await service.list(owner, 'documents/contracts/y-2026')).files[0]!;
  assert.deepEqual(contract.business, states.get('b'));
  assert.equal(contract.id, 'b');
  assert.equal(contract.canRename, false);
  await assert.rejects(service.list(owner, 'documents/receipts'), /DOCUMENT_ARCHIVE_FOLDER_NOT_FOUND/u);
  states.set('b', { kind: null, revision: 3, stueberl: false, kontor: true });
  await assert.rejects(service.list(owner), /DOCUMENT_ARCHIVE_SOURCE_INVALID/u);
});

test('automatic year grouping reserves up to three direct slots and never duplicates files', async () => {
  const files = Array.from({ length: 60 }, (_, i) => file('old-' + i, 'Notiz.pdf', 1960 + i));
  files.push(...Array.from({ length: 12 }, (_, i) => file('invoice-' + i, 'Rechnung.pdf', 2010 + i)));
  files.push(file('contract', 'Vertrag.pdf'), file('receipt', 'Kassenzettel.jpg'));
  const { service } = fixture(files);
  const documents = await service.list(owner, 'documents');
  assert.deepEqual(documents.entries.slice(0, 3).map(item => item.name), ['Kassenbons', 'Rechnungen', 'Verträge']);
  const found: string[] = [];
  async function visit(path: string) {
    const listing = await service.list(owner, path);
    assert.ok(listing.entries.length <= 7);
    for (const row of listing.files) found.push(row.sourceFileId);
    for (const entry of listing.entries) await visit(entry.documentArchivePath);
  }
  await visit('');
  assert.deepEqual(found.sort(), files.map(row => row.id).sort());
});

test('upload result includes a suggestion and subsequent status reflects the current saved choice', async () => {
  const { service, states } = fixture([]);
  const first = await service.upload(owner, { bytes: Buffer.from('synthetic'), originalName: 'Bon.jpg' });
  assert.equal(first.documentArchivePath, 'documents/receipts');
  assert.equal(first.file.business?.kind, 'TILL');
  states.set(first.file.id, { kind: 'INVOICE', revision: 1, stueberl: true, kontor: false });
  const status = await service.status(owner, '1c332885-63fa-4a14-8acd-6ee2b2805234');
  assert.ok('file' in status);
  assert.equal(status.documentArchivePath, 'documents/invoices');
  assert.deepEqual(status.file.business, states.get('new'));
});
