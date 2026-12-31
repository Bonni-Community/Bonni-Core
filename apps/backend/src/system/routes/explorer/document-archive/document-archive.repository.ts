import type { ArchiveFileCreatedRegistration } from '../archive-file.service.js';
import { DocumentArchiveError, documentArchiveId, documentArchiveUploadId } from './document-archive.contracts.js';

/** Intake membership, not another stored copy of an ArchiveFile. */
export const PERSONAL_DOCUMENT_ARCHIVE_PREFIX = 'personal-document-archive:';
export const BUSINESS_PREFIX = 'personal-document-access:';
export const PERSONAL_DOCUMENT_UPLOAD_PREFIX = 'personal-document-upload:';
export const PERSONAL_DOCUMENT_ARCHIVE_LIMIT = 5000;
export type PersonalDocumentArchiveMembership = { version: 1; accountId: string; sourceFileId: string; createdAt: string };
export function personalDocumentArchivePrefix(accountId: string): string {
  if (!documentArchiveId(accountId)) throw new DocumentArchiveError('UNAUTHENTICATED', 401);
  return `${PERSONAL_DOCUMENT_ARCHIVE_PREFIX}${accountId}:`;
}
export function personalDocumentArchiveKey(accountId: string, sourceFileId: string): string {
  if (!documentArchiveId(sourceFileId)) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
  return personalDocumentArchivePrefix(accountId) + sourceFileId;
}
export function parsePersonalDocumentArchiveMembership(value: unknown, key: string, accountId: string): PersonalDocumentArchiveMembership {
  const row = value as PersonalDocumentArchiveMembership | null;
  if (!row || typeof row !== 'object' || Array.isArray(row)
    || Object.keys(row).sort().join(',') !== 'accountId,createdAt,sourceFileId,version'
    || row.version !== 1 || row.accountId !== accountId || !documentArchiveId(row.sourceFileId)
    || key !== personalDocumentArchiveKey(accountId, row.sourceFileId)
    || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))) {
    throw new DocumentArchiveError('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
  }
  return { ...row };
}
export interface DocumentArchiveMembershipRepository {
  list(accountId: string, maxFiles: number): Promise<string[]>;
  registration(accountId: string): ArchiveFileCreatedRegistration;
}

export type DocumentArchiveUploadReceipt = {
  version: 1; accountId: string; uploadId: string; sourceFileId: string; fingerprint: string; createdAt: string;
};
export function personalDocumentUploadPrefix(accountId: string): string {
  if (!documentArchiveId(accountId)) throw new DocumentArchiveError('UNAUTHENTICATED', 401);
  return `${PERSONAL_DOCUMENT_UPLOAD_PREFIX}${accountId}:`;
}
export function personalDocumentUploadKey(accountId: string, uploadId: string): string {
  return personalDocumentUploadPrefix(accountId) + documentArchiveUploadId(uploadId);
}
export function parseDocumentArchiveUploadReceipt(value: unknown, key: string, accountId: string): DocumentArchiveUploadReceipt {
  const row = value as DocumentArchiveUploadReceipt | null;
  if (!row || typeof row !== 'object' || Array.isArray(row)
    || Object.keys(row).sort().join(',') !== 'accountId,createdAt,fingerprint,sourceFileId,uploadId,version'
    || row.version !== 1 || row.accountId !== accountId || !documentArchiveId(row.sourceFileId)
    || typeof row.uploadId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(row.uploadId)
    || key !== personalDocumentUploadKey(accountId, row.uploadId)
    || typeof row.fingerprint !== 'string' || !/^[0-9a-f]{64}$/u.test(row.fingerprint)
    || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))) {
    throw new DocumentArchiveError('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
  }
  return { ...row };
}
export class DocumentArchiveUploadReplay extends Error {
  constructor(readonly receipt: DocumentArchiveUploadReceipt) { super('DOCUMENT_ARCHIVE_UPLOAD_REPLAY'); this.name = 'DocumentArchiveUploadReplay'; }
}
export interface DocumentArchiveUploadRepository {
  find(accountId: string, uploadId: string): Promise<DocumentArchiveUploadReceipt | null>;
  registration(accountId: string, uploadId: string, fingerprint: string, registerMembership: ArchiveFileCreatedRegistration): ArchiveFileCreatedRegistration;
}

/** Receipts commit with the original file and membership; a race rolls back the second tentative object. */
export function createDocumentArchiveUploadRepository(options: { prisma?: any } = {}): DocumentArchiveUploadRepository {
  let databaseValue = options.prisma;
  const database = async () => databaseValue ??= (await import('../../../../core/database/database.js')).getPrismaClient();
  return {
    async find(accountId, uploadId) {
      const key = personalDocumentUploadKey(accountId, uploadId);
      const row = await (await database()).systemSetting.findUnique({ where: { key }, select: { value: true } });
      return row ? parseDocumentArchiveUploadReceipt(row.value, key, accountId) : null;
    },
    registration(accountId, uploadId, fingerprint, registerMembership) {
      const key = personalDocumentUploadKey(accountId, uploadId);
      if (!/^[0-9a-f]{64}$/u.test(fingerprint)) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_INVALID', 400);
      return async (transaction, file) => {
        await transaction.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${accountId} FOR NO KEY UPDATE`;
        const account = await transaction.account.findUnique({ where: { id: accountId }, select: { isActive: true, type: true, personId: true } });
        if (!account?.isActive || !['MEMBER', 'ADMIN'].includes(account.type) || !account.personId
          || file.createdByAccountId !== accountId || file.ownerPersonId !== account.personId) {
          throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_DENIED', 403);
        }
        const existing = await transaction.systemSetting.findUnique({ where: { key }, select: { value: true } });
        if (existing) {
          const receipt = parseDocumentArchiveUploadReceipt(existing.value, key, accountId);
          if (receipt.fingerprint !== fingerprint) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_CONFLICT', 409);
          throw new DocumentArchiveUploadReplay(receipt);
        }
        await registerMembership(transaction, file);
        const receipt: DocumentArchiveUploadReceipt = { version: 1, accountId, uploadId: documentArchiveUploadId(uploadId),
          sourceFileId: file.id, fingerprint, createdAt: file.createdAt.toISOString() };
        await transaction.systemSetting.create({ data: { key, value: receipt } });
      };
    },
  };
}
export function createDocumentArchiveMembershipRepository(options: { prisma?: any } = {}): DocumentArchiveMembershipRepository {
  let databaseValue = options.prisma;
  const database = async () => databaseValue ??= (await import('../../../../core/database/database.js')).getPrismaClient();
  return {
    async list(accountId, maxFiles) {
      const prefix = personalDocumentArchivePrefix(accountId);
      if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > PERSONAL_DOCUMENT_ARCHIVE_LIMIT) throw new TypeError('Invalid document archive membership bound');
      const rows = await (await database()).systemSetting.findMany({ where: { key: { startsWith: prefix } }, select: { key: true, value: true }, orderBy: { key: 'asc' }, take: maxFiles + 1 });
      if (rows.length > maxFiles) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_LIMIT', 413);
      return rows.map((row: { key: string; value: unknown }) => parsePersonalDocumentArchiveMembership(row.value, row.key, accountId).sourceFileId);
    },
    registration(accountId) {
      const prefix = personalDocumentArchivePrefix(accountId);
      return async (transaction, file) => {
        // Serialize intake registrations per account, including the bounded membership count.
        await transaction.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${accountId} FOR NO KEY UPDATE`;
        const account = await transaction.account.findUnique({ where: { id: accountId }, select: { id: true, isActive: true, type: true, personId: true } });
        if (!account?.isActive || !['MEMBER', 'ADMIN'].includes(account.type) || !account.personId
          || file.createdByAccountId !== accountId || file.ownerPersonId !== account.personId) {
          throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_DENIED', 403);
        }
        const count = await transaction.systemSetting.count({ where: { key: { startsWith: prefix } } });
        if (count >= PERSONAL_DOCUMENT_ARCHIVE_LIMIT) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_LIMIT', 413);
        const membership: PersonalDocumentArchiveMembership = { version: 1, accountId, sourceFileId: file.id, createdAt: file.createdAt.toISOString() };
        await transaction.systemSetting.create({ data: { key: personalDocumentArchiveKey(accountId, file.id), value: membership } });
      };
    },
  };
}
function erasureFilter(accountIds: readonly string[]) {
  if (!Array.isArray(accountIds) || accountIds.length > 100 || accountIds.some(accountId => !documentArchiveId(accountId))) throw new Error('DOCUMENT_ARCHIVE_ERASURE_SCOPE_INVALID');
  return { OR: [...new Set(accountIds)].flatMap(accountId => [
    { key: { startsWith: personalDocumentArchivePrefix(accountId) } },
    { key: { startsWith: personalDocumentUploadPrefix(accountId) } },
    { key: { startsWith: BUSINESS_PREFIX + accountId + ':' } },
  ]) };
}
/** Use the caller's erasure transaction. Source files and encrypted objects are untouched. */
export async function erasePersonalDocumentArchiveMemberships(database: any, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  if (where.OR.length) await database.systemSetting.deleteMany({ where });
}
export async function verifyPersonalDocumentArchiveMembershipsErased(database: any, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  return !where.OR.length || await database.systemSetting.count({ where }) === 0;
}

/** A general grant on a personal folder must never publish an archive intake.
 * File references, searches and generic module file lookups use this same filter. */
export async function visibleArchiveSources<T extends { id:string; createdByAccountId?:string|null }>(
  database:{systemSetting?: {findMany:(query:{where:{key:{in:string[]}};select:{key:true}})=>Promise<{key:string}[]>}},
  accountId:string, files:readonly T[],
):Promise<T[]> {
  const keys = new Map<string,string>();
  for (const file of files) {
    if (file.createdByAccountId && file.createdByAccountId !== accountId)
      keys.set(file.id,personalDocumentArchiveKey(file.createdByAccountId,file.id));
  }
  if (!keys.size) return [...files];
  if (!database.systemSetting) return files.filter(file=>!keys.has(file.id));
  const privateKeys = new Set<string>();
  const entries = [...keys.values()];
  for (let offset=0;offset<entries.length;offset+=500) {
    const rows = await database.systemSetting.findMany({where:{key:{in:entries.slice(offset,offset+500)}},select:{key:true}});
    for (const row of rows) privateKeys.add(row.key);
  }
  return files.filter(file=>!privateKeys.has(keys.get(file.id) ?? ''));
}
