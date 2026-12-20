import type { SmbConfig } from './smb-contracts.js';

export const SMB_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class SmbConnectionError extends Error {
  readonly retryWithManual = false;
  constructor(readonly code: string, readonly statusCode: number) { super(code); this.name = 'SmbConnectionError'; }
}
export interface StoredSmbConnection {
  schemaVersion: 1; id: string; ownerId: string; config: Omit<SmbConfig, 'credentials'>;
  credentialsEncrypted: string; revision: number; createdAt: string; updatedAt: string; checkedAt: string;
}
export interface SmbRepository {
  assertOwner(ownerId: string): Promise<void>;
  list(ownerId: string): Promise<StoredSmbConnection[]>;
  get(ownerId: string, id: string): Promise<StoredSmbConnection>;
  create(ownerId: string, value: StoredSmbConnection): Promise<void>;
  replace(ownerId: string, value: StoredSmbConnection, revision: number): Promise<void>;
  remove(ownerId: string, id: string, revision: number): Promise<void>;
}
const fail = (code: string, status = 400): never => { throw new SmbConnectionError(code, status); };
export function smbConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !SMB_UUID.test(value)) fail('SMB_CONNECTION_ID_INVALID');
  return value as string;
}
export function smbRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) fail('SMB_REVISION_REQUIRED', 428);
  return Number(value);
}
export function smbOwnerId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) fail('SMB_ACCOUNT_INACTIVE', 401);
  return value as string;
}
const prefix = (owner: string) => `personal-smb:${smbOwnerId(owner)}:`;
const key = (owner: string, id: string) => prefix(owner) + smbConnectionId(id);
type ErasureDatabase = { systemSetting: { deleteMany(input: any): Promise<{ count: number }>; count(input: any): Promise<number> } };
function erasureFilter(accountIds: readonly string[]) {
  if (!Array.isArray(accountIds) || accountIds.length > 100) fail('SMB_STORAGE_UNAVAILABLE', 503);
  return { OR: [...new Set(accountIds)].map(owner => ({ key: { startsWith: prefix(owner) } })) };
}
/** Core erasure only: local metadata/credentials, never NAS content. Call inside its transaction. */
export async function erasePersonalSmbConnections(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  if (where.OR.length) await database.systemSetting.deleteMany({ where });
}
export async function verifyPersonalSmbConnectionsErased(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  return !where.OR.length || await database.systemSetting.count({ where }) === 0;
}
function record(value: unknown, owner: string, id: string): StoredSmbConnection {
  const row = value as StoredSmbConnection;
  if (!row || row.schemaVersion !== 1 || row.ownerId !== owner || row.id !== id || !row.config || typeof row.config !== 'object'
    || typeof row.credentialsEncrypted !== 'string' || !row.credentialsEncrypted.startsWith('mpd1.')
    || !Number.isSafeInteger(row.revision) || row.revision < 1
    || ![row.createdAt, row.updatedAt, row.checkedAt].every(time => typeof time === 'string' && Number.isFinite(Date.parse(time)))) {
    fail('SMB_STORAGE_UNAVAILABLE', 503);
  }
  return structuredClone(row);
}

/** Values are account-scoped records, never an owner array or a plaintext credential store. */
export function createSmbRepository(options: { prisma?: any } = {}): SmbRepository {
  const database = async () => options.prisma ?? (await import('../../../../core/database/database.js')).getPrismaClient();
  async function assertOwner(ownerId: string) {
    smbOwnerId(ownerId);
    const account = await (await database()).account.findUnique({ where: { id: ownerId }, select: { id: true, isActive: true, type: true, personId: true } });
    if (!account?.isActive || account.id !== ownerId) fail('SMB_ACCOUNT_INACTIVE', 401);
    if (!['MEMBER', 'ADMIN'].includes(account.type) || !account.personId) fail('SMB_PERSONAL_ACCOUNT_REQUIRED', 403);
  }
  return {
    assertOwner,
    async list(ownerId) {
      await assertOwner(ownerId);
      const start = prefix(ownerId);
      const rows = await (await database()).systemSetting.findMany({ where: { key: { startsWith: start } }, select: { key: true, value: true } });
      if (rows.length > 100) fail('SMB_CONNECTION_LIMIT', 409);
      return rows.map((row: any) => record(row.value, ownerId, smbConnectionId(row.key.slice(start.length))));
    },
    async get(ownerId, id) {
      await assertOwner(ownerId);
      const row = await (await database()).systemSetting.findUnique({ where: { key: key(ownerId, id) }, select: { value: true } });
      if (!row) fail('SMB_CONNECTION_NOT_FOUND', 404);
      return record(row.value, ownerId, id);
    },
    async create(ownerId, value) {
      await assertOwner(ownerId);
      record(value, ownerId, value.id);
      try { await (await database()).systemSetting.create({ data: { key: key(ownerId, value.id), value } }); }
      catch (error) { if ((error as { code?: string })?.code === 'P2002') fail('SMB_REVISION_CONFLICT', 409); throw error; }
    },
    async replace(ownerId, value, revision) {
      await assertOwner(ownerId); smbRevision(revision); record(value, ownerId, value.id);
      if (value.revision !== revision + 1) fail('SMB_REVISION_CONFLICT', 409);
      const result = await (await database()).systemSetting.updateMany({
        where: { key: key(ownerId, value.id), value: { path: ['revision'], equals: revision } }, data: { value },
      });
      if (result.count !== 1) fail('SMB_REVISION_CONFLICT', 409);
    },
    async remove(ownerId, id, revision) {
      await assertOwner(ownerId); smbRevision(revision);
      const result = await (await database()).systemSetting.deleteMany({ where: { key: key(ownerId, id), value: { path: ['revision'], equals: revision } } });
      if (result.count !== 1) fail('SMB_REVISION_CONFLICT', 409);
    },
  };
}
