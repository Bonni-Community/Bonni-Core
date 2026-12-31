/** Metadata references only. The original ArchiveFile and its object are never moved. */
export const PERSONAL_FILE_REFERENCE_PREFIX = 'personal-file-reference:';
export const PERSONAL_FILE_REFERENCE_LIMIT = 1000;

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

export type PersonalFileReference = {
  id: string;
  ownerId: string;
  targetFolderId: string;
  sourceFileId: string;
  createdAt: string;
  updatedAt: string;
};

const errors = {
  FILE_REFERENCE_AUTH_REQUIRED: [401, 'Bitte zuerst anmelden.'],
  FILE_REFERENCE_REQUEST_INVALID: [400, 'Die Anfrage für die Dateiverknüpfung ist ungültig.'],
  FILE_REFERENCE_ACCESS_DENIED: [403, 'Für diesen Vorgang fehlt die Berechtigung.'],
  FILE_REFERENCE_SOURCE_UNAVAILABLE: [404, 'Die ursprüngliche Datei ist nicht verfügbar.'],
  FILE_REFERENCE_TARGET_UNAVAILABLE: [404, 'Der Zielordner ist nicht verfügbar.'],
  FILE_REFERENCE_TARGET_READ_ONLY: [403, 'In diesen Ordner kann nichts eingefügt werden.'],
  FILE_REFERENCE_EXISTS: [409, 'Die Datei ist in diesem Ordner bereits vorhanden.'],
  FILE_REFERENCE_LIMIT: [409, 'Die Höchstzahl persönlicher Dateiverknüpfungen ist erreicht.'],
  FILE_REFERENCE_OPERATION_FAILED: [503, 'Die Dateiverknüpfung konnte nicht verarbeitet werden.'],
} as const;
export type FileReferenceErrorCode = keyof typeof errors;
export class FileReferenceError extends Error {
  readonly statusCode: number;
  constructor(readonly code: FileReferenceErrorCode) {
    super(errors[code][1]);
    this.name = 'FileReferenceError';
    this.statusCode = errors[code][0];
  }
}
export function referenceIdPart(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw new FileReferenceError('FILE_REFERENCE_REQUEST_INVALID');
  return value;
}
export function referenceActorId(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw new FileReferenceError('FILE_REFERENCE_AUTH_REQUIRED');
  return value;
}
export function personalFileReferencePrefix(ownerId: string, targetFolderId?: string): string {
  return PERSONAL_FILE_REFERENCE_PREFIX + referenceIdPart(ownerId) + ':'
    + (targetFolderId === undefined ? '' : referenceIdPart(targetFolderId) + ':');
}
export function personalFileReferenceKey(ownerId: string, targetFolderId: string, sourceFileId: string): string {
  return personalFileReferencePrefix(ownerId, targetFolderId) + referenceIdPart(sourceFileId);
}
export function parsePersonalFileReference(value: unknown, key: string, ownerId: string, targetFolderId: string): PersonalFileReference {
  const row = value as PersonalFileReference | null;
  if (!row || typeof row !== 'object' || Array.isArray(row)
    || Object.keys(row).sort().join(',') !== 'createdAt,id,ownerId,sourceFileId,targetFolderId,updatedAt'
    || typeof row.id !== 'string' || !UUID.test(row.id)
    || row.ownerId !== ownerId || row.targetFolderId !== targetFolderId
    || typeof row.sourceFileId !== 'string' || !ID.test(row.sourceFileId)
    || key !== personalFileReferenceKey(ownerId, targetFolderId, row.sourceFileId)
    || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))
    || typeof row.updatedAt !== 'string' || !Number.isFinite(Date.parse(row.updatedAt))) {
    throw new FileReferenceError('FILE_REFERENCE_OPERATION_FAILED');
  }
  return { ...row };
}
export function referenceUuid(value: string): string {
  if (!UUID.test(value)) throw new FileReferenceError('FILE_REFERENCE_OPERATION_FAILED');
  return value;
}

function erasureFilter(accountIds: readonly string[]) {
  if (!Array.isArray(accountIds) || accountIds.length > 100
    || accountIds.some(id => typeof id !== 'string' || !ID.test(id))) {
    throw new Error('FILE_REFERENCE_ERASURE_SCOPE_INVALID');
  }
  return { OR: [...new Set(accountIds)].map(id => ({ key: { startsWith: personalFileReferencePrefix(id) } })) };
}
/** Use the caller's erasure transaction. Never deletes source files or objects. */
export async function erasePersonalFileReferences(database: any, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  if (where.OR.length) await database.systemSetting.deleteMany({ where });
}
export async function verifyPersonalFileReferencesErased(database: any, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  return !where.OR.length || await database.systemSetting.count({ where }) === 0;
}
