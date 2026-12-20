import { randomUUID } from 'node:crypto';
import {
  FileReferenceError, PERSONAL_FILE_REFERENCE_LIMIT, parsePersonalFileReference,
  personalFileReferenceKey, personalFileReferencePrefix, referenceActorId, referenceIdPart, referenceUuid,
  type PersonalFileReference,
} from './file-reference-repository.js';

type ArchiveFileDto = Awaited<ReturnType<typeof import('../archive-file.service.js').listArchiveFiles>>[number];
type AccessContext = {
  account: { id: string; personId: string };
  folder: { id: string; ownerPersonId: string; kind: string; readOnly: boolean };
  permissions: { list: boolean; read: boolean; copy: boolean; write: boolean };
};
type Options = {
  prisma?: any;
  access?: (accountId: string, folderId: string) => Promise<AccessContext>;
  listSourceFiles?: (accountId: string, folderId: string) => Promise<ArchiveFileDto[]>;
  now?: () => Date;
  newId?: () => string;
};
export type PersonalFileReferenceDto = ArchiveFileDto & {
  referenceId: string;
  fileReference: true;
  canRename: false;
};
function statusOf(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null && 'statusCode' in error
    ? Number(error.statusCode) : undefined;
}
function input(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'sourceFileId,targetFolderId') {
    throw new FileReferenceError('FILE_REFERENCE_REQUEST_INVALID');
  }
  const row = value as Record<string, unknown>;
  return { sourceFileId: referenceIdPart(row.sourceFileId), targetFolderId: referenceIdPart(row.targetFolderId) };
}
function referenced(file: ArchiveFileDto, row: PersonalFileReference): PersonalFileReferenceDto {
  // Keep the original file ID and source-folder permission information. Existing
  // downloads therefore always authorize the original ArchiveFile, even if the
  // destination folder is later shared with somebody else.
  return { ...file, folderId: row.targetFolderId, referenceId: row.id, fileReference: true, canRename: false };
}

export function createPersonalFileReferenceService(options: Options = {}) {
  let databaseValue = options.prisma;
  const database = async () => databaseValue ??= (await import('../../../../core/database/database.js')).getPrismaClient();
  const access = options.access ?? (async (owner: string, folder: string) =>
    (await import('../archive-account.service.js')).getArchiveFolderAccessContext(owner, folder));
  const listSourceFiles = options.listSourceFiles ?? (async (owner: string, folder: string) =>
    (await import('../archive-file.service.js')).listArchiveFiles(owner, folder));

  async function actor(owner: string, client: any) {
    referenceActorId(owner);
    const account = await client.account.findUnique({
      where: { id: owner }, select: { id: true, isActive: true, type: true, personId: true },
    });
    if (!account?.isActive || account.id !== owner || !['MEMBER', 'ADMIN'].includes(account.type) || !account.personId) {
      throw new FileReferenceError('FILE_REFERENCE_ACCESS_DENIED');
    }
    return account as { id: string; personId: string };
  }
  async function context(owner: string, folderId: string, source = false) {
    try { return await access(owner, folderId); }
    catch (error) {
      if ([401, 403, 404, 409].includes(statusOf(error) ?? 0)) {
        throw new FileReferenceError(source ? 'FILE_REFERENCE_SOURCE_UNAVAILABLE' : 'FILE_REFERENCE_ACCESS_DENIED');
      }
      throw error;
    }
  }
  async function target(owner: string, folderId: string, client: any, writing: boolean) {
    const account = await actor(owner, client);
    const [folder, allowed] = await Promise.all([
      client.archiveFolder.findFirst({ where: { id: folderId, deletedAt: null } }),
      context(owner, folderId),
    ]);
    if (!folder) throw new FileReferenceError('FILE_REFERENCE_TARGET_UNAVAILABLE');
    if (allowed.folder.id !== folderId
      || allowed.account.id !== owner || allowed.account.personId !== account.personId
      || (writing
        ? !allowed.permissions.list || !allowed.permissions.read
        : !allowed.permissions.list && !allowed.permissions.read)) {
      throw new FileReferenceError('FILE_REFERENCE_ACCESS_DENIED');
    }
    const ownFolder = folder.ownerPersonId === account.personId;
    if (writing && !ownFolder) throw new FileReferenceError('FILE_REFERENCE_ACCESS_DENIED');
    if (writing && (folder.readOnly || folder.kind === 'DOCUMENTS' || allowed.folder.readOnly
      || allowed.folder.kind === 'DOCUMENTS' || !allowed.permissions.write)) {
      throw new FileReferenceError('FILE_REFERENCE_TARGET_READ_ONLY');
    }
    return ownFolder;
  }
  async function source(owner: string, sourceFileId: string, client: any) {
    const file = await client.archiveFile.findFirst({ where: { id: sourceFileId, deletedAt: null }, select: { id: true, folderId: true } });
    if (!file) throw new FileReferenceError('FILE_REFERENCE_SOURCE_UNAVAILABLE');
    const allowed = await context(owner, file.folderId, true);
    if (allowed.folder.id !== file.folderId || !allowed.permissions.read || !allowed.permissions.copy) {
      throw new FileReferenceError('FILE_REFERENCE_SOURCE_UNAVAILABLE');
    }
    let files: ArchiveFileDto[];
    try { files = await listSourceFiles(owner, file.folderId); }
    catch (error) {
      if ([401, 403, 404, 409].includes(statusOf(error) ?? 0)) throw new FileReferenceError('FILE_REFERENCE_SOURCE_UNAVAILABLE');
      throw error;
    }
    const dto = files.find(item => item.id === sourceFileId && item.folderId === file.folderId);
    if (!dto) throw new FileReferenceError('FILE_REFERENCE_SOURCE_UNAVAILABLE');
    return dto;
  }
  async function transaction<T>(work: (tx: any) => Promise<T>): Promise<T> {
    const client = await database();
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await client.$transaction(work, { isolationLevel: 'Serializable' }); }
      catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === 'P2002') throw new FileReferenceError('FILE_REFERENCE_EXISTS');
        if (code !== 'P2034' || attempt === 2) throw error;
      }
    }
    throw new FileReferenceError('FILE_REFERENCE_OPERATION_FAILED');
  }
  return {
    async copy(owner: string, value: unknown) {
      referenceActorId(owner);
      const { sourceFileId, targetFolderId } = input(value);
      const row = await transaction(async tx => {
        await target(owner, targetFolderId, tx, true);
        const original = await source(owner, sourceFileId, tx);
        if (original.folderId === targetFolderId) throw new FileReferenceError('FILE_REFERENCE_EXISTS');
        const key = personalFileReferenceKey(owner, targetFolderId, sourceFileId);
        if (await tx.systemSetting.findUnique({ where: { key }, select: { key: true } })) {
          throw new FileReferenceError('FILE_REFERENCE_EXISTS');
        }
        const count = await tx.systemSetting.count({ where: { key: { startsWith: personalFileReferencePrefix(owner) } } });
        if (count >= PERSONAL_FILE_REFERENCE_LIMIT) throw new FileReferenceError('FILE_REFERENCE_LIMIT');
        const time = (options.now?.() ?? new Date()).toISOString();
        const reference: PersonalFileReference = {
          id: referenceUuid(options.newId?.() ?? randomUUID()), ownerId: owner, sourceFileId, targetFolderId,
          createdAt: time, updatedAt: time,
        };
        await tx.systemSetting.create({ data: { key, value: reference } });
        return reference;
      });
      // Re-resolve after committing: a reference never captures source access or
      // metadata that could survive a revoked grant or deletion.
      const file = await source(owner, sourceFileId, await database());
      return { ok: true as const, file: referenced(file, row) };
    },
    async list(owner: string, targetFolderId: string): Promise<PersonalFileReferenceDto[]> {
      referenceActorId(owner); referenceIdPart(targetFolderId);
      const client = await database();
      // Other people may access the shared folder's ordinary files, but these
      // account-owned references never extend its grants to their sources.
      if (!await target(owner, targetFolderId, client, false)) return [];
      const rows = await client.systemSetting.findMany({
        where: { key: { startsWith: personalFileReferencePrefix(owner, targetFolderId) } },
        select: { key: true, value: true }, take: PERSONAL_FILE_REFERENCE_LIMIT + 1,
      });
      if (rows.length > PERSONAL_FILE_REFERENCE_LIMIT) throw new FileReferenceError('FILE_REFERENCE_OPERATION_FAILED');
      const result: PersonalFileReferenceDto[] = [];
      for (const stored of rows) {
        const row = parsePersonalFileReference(stored.value, stored.key, owner, targetFolderId);
        try { result.push(referenced(await source(owner, row.sourceFileId, client), row)); }
        catch (error) {
          if (!(error instanceof FileReferenceError) || error.code !== 'FILE_REFERENCE_SOURCE_UNAVAILABLE') throw error;
        }
      }
      return result;
    },
  };
}
export const personalFileReferenceService = createPersonalFileReferenceService();
