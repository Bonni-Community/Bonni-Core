import assert from 'node:assert/strict';
import { createPersonalFileReferenceService } from '../apps/backend/dist/system/routes/explorer/file-references/file-reference-service.js';

export const REF_ALICE = 'member-alice', REF_BOB = 'member-bob';
export const REF_TARGET = 'alice-personal', REF_SOURCE = 'alice-documents', REF_FOREIGN = 'bob-documents';
export const REF_FILE = 'document-one', REF_SECOND_FILE = 'document-two', REF_FOREIGN_FILE = 'document-bob';
const permissions = (write = false) => ({ list: true, read: true, copy: true, write, manage: write, share: write, export: true, deposit: false });
export function fileReferenceFixture() {
  const rows = new Map<string, any>();
  const accounts = new Map([REF_ALICE, REF_BOB].map(id => [id, { id, personId: `person-${id}`, type: 'MEMBER', isActive: true }]));
  const folders = new Map<string, any>([
    [REF_TARGET, { id: REF_TARGET, ownerPersonId: `person-${REF_ALICE}`, kind: 'PERSONAL', readOnly: false, parentId: null, name: 'Persönlich' }],
    [REF_SOURCE, { id: REF_SOURCE, ownerPersonId: `person-${REF_ALICE}`, kind: 'DOCUMENTS', readOnly: true, parentId: null, name: 'Dokumente' }],
    [REF_FOREIGN, { id: REF_FOREIGN, ownerPersonId: `person-${REF_BOB}`, kind: 'DOCUMENTS', readOnly: true, parentId: null, name: 'Dokumente' }],
  ]);
  const files = new Map<string, any>([
    [REF_FILE, { id: REF_FILE, folderId: REF_SOURCE, displayName: 'Bericht.pdf', originalName: 'Bericht.pdf', objectKey: 'unaltered-object-one', deletedAt: null }],
    [REF_SECOND_FILE, { id: REF_SECOND_FILE, folderId: REF_SOURCE, displayName: 'Bild.png', originalName: 'Bild.png', objectKey: 'unaltered-object-two', deletedAt: null }],
    [REF_FOREIGN_FILE, { id: REF_FOREIGN_FILE, folderId: REF_FOREIGN, displayName: 'Privat.pdf', originalName: 'Privat.pdf', objectKey: 'unaltered-object-bob', deletedAt: null }],
  ]);
  const grants = new Map<string, ReturnType<typeof permissions>>();
  const calls: string[] = [];
  let queue = Promise.resolve(), conflictCount = 0, writesFail = false, transactions = 0;
  const matches = (key: string, where: any): boolean => where.OR ? where.OR.some((part: any) => matches(key, part))
    : typeof where.key === 'string' ? key === where.key : key.startsWith(where.key.startsWith);
  const settings = (data: Map<string, any>) => ({
    async findUnique({ where }: any) { return data.has(where.key) ? { key: where.key, value: structuredClone(data.get(where.key)) } : null; },
    async findMany({ where, take }: any) { return [...data].filter(([key]) => matches(key, where)).slice(0, take).map(([key, value]) => ({ key, value: structuredClone(value) })); },
    async count({ where }: any) { return [...data.keys()].filter(key => matches(key, where)).length; },
    async create({ data: value }: any) {
      calls.push('metadata-create');
      if (writesFail) throw new Error('sensitive database diagnostics');
      if (data.has(value.key)) throw { code: 'P2002' };
      data.set(value.key, structuredClone(value.value));
    },
    async deleteMany({ where }: any) { const keys = [...data.keys()].filter(key => matches(key, where)); keys.forEach(key => data.delete(key)); return { count: keys.length }; },
  });
  const account = { async findUnique({ where }: any) { return structuredClone(accounts.get(where.id) ?? null); } };
  const archiveFolder = { async findFirst({ where }: any) { const value = folders.get(where.id); return value?.deletedAt ? null : structuredClone(value ?? null); } };
  // Deliberately offers no create, update, blob read/write, move or delete port.
  const archiveFile = { async findFirst({ where }: any) { const value = files.get(where.id); return value?.deletedAt ? null : structuredClone(value ?? null); } };
  const prisma = {
    account, archiveFolder, archiveFile, systemSetting: settings(rows),
    async $transaction<T>(work: (tx: any) => Promise<T>, options: any) {
      assert.deepEqual(options, { isolationLevel: 'Serializable' }); transactions++;
      const pending = queue.then(async () => {
        if (conflictCount > 0) { conflictCount--; throw { code: 'P2034' }; }
        const staged = structuredClone(rows);
        const result = await work({ account, archiveFolder, archiveFile, systemSetting: settings(staged) });
        rows.clear(); for (const [key, value] of staged) rows.set(key, value);
        return result;
      });
      queue = pending.then(() => undefined, () => undefined);
      return pending;
    },
  };
  async function access(owner: string, folderId: string) {
    calls.push(`access:${owner}:${folderId}`);
    const actor = accounts.get(owner), folder = folders.get(folderId);
    if (!actor?.isActive || !['MEMBER', 'ADMIN'].includes(actor.type) || !actor.personId) throw { statusCode: 403 };
    if (!folder || folder.deletedAt) throw { statusCode: 404 };
    const allowed = folder.ownerPersonId === actor.personId ? permissions(!folder.readOnly && folder.kind !== 'DOCUMENTS') : grants.get(`${owner}:${folderId}`);
    if (!allowed) throw { statusCode: 403 };
    return { account: structuredClone(actor), folder: structuredClone(folder), permissions: structuredClone(allowed) };
  }
  async function listSourceFiles(owner: string, folderId: string) {
    calls.push(`source-list:${owner}:${folderId}`);
    const context = await access(owner, folderId);
    if (!context.permissions.list) throw { statusCode: 403 };
    return [...files.values()].filter(file => file.folderId === folderId && !file.deletedAt).map(file => ({
      id: file.id, type: 'file', folderId, displayName: file.displayName, originalName: file.originalName,
      storageName: 'opaque-storage-name', downloadName: file.displayName, mimeType: 'application/pdf', sizeBytes: 123,
      encrypted: true, encryptionVersion: 1, canRename: false, createdAt: '2026-12-19T10:00:00.000Z', updatedAt: '2026-12-19T10:00:00.000Z',
      folder: { id: folderId, name: context.folder.name, parentId: null, kind: context.folder.kind, readOnly: context.folder.readOnly, permissions: context.permissions },
    })) as any[];
  }
  const service = createPersonalFileReferenceService({ prisma, access, listSourceFiles, now: () => new Date('2026-12-19T10:00:00.000Z') });
  return { rows, accounts, folders, files, grants, calls, prisma, service, permissions, access, listSourceFiles,
    conflict: (count: number) => { conflictCount = count; }, transactions: () => transactions, failWrites: () => { writesFail = true; } };
}
