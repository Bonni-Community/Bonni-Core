import type { NextcloudConfig } from './nextcloud-contracts.js';

export const NEXTCLOUD_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class NextcloudConnectionError extends Error {
  readonly retryWithManual = false;
  constructor(readonly code: string, readonly statusCode: number) { super(code); this.name = 'NextcloudConnectionError'; }
}
export interface StoredNextcloudConnection {
  schemaVersion: 1; id: string; ownerId: string; config: Omit<NextcloudConfig, 'credentials'>;
  credentialsEncrypted: string; revision: number; createdAt: string; updatedAt: string; checkedAt: string;
}
export interface NextcloudRepository {
  assertOwner(ownerId: string): Promise<void>;
  list(ownerId: string): Promise<StoredNextcloudConnection[]>;
  get(ownerId: string, id: string): Promise<StoredNextcloudConnection>;
  create(ownerId: string, value: StoredNextcloudConnection): Promise<void>;
  replace(ownerId: string, value: StoredNextcloudConnection, revision: number): Promise<void>;
  remove(ownerId: string, id: string, revision: number): Promise<void>;
}
const fail = (code: string, status = 400): never => { throw new NextcloudConnectionError(code, status); };
export function nextcloudConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !NEXTCLOUD_UUID.test(value)) fail('NEXTCLOUD_CONNECTION_ID_INVALID');
  return value as string;
}
export function nextcloudRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) fail('NEXTCLOUD_REVISION_REQUIRED', 428);
  return Number(value);
}
export function nextcloudOwnerId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) fail('NEXTCLOUD_ACCOUNT_INACTIVE', 401);
  return value as string;
}
const prefix = (owner: string) => `personal-nextcloud:${nextcloudOwnerId(owner)}:`;
const key = (owner: string, id: string) => prefix(owner) + nextcloudConnectionId(id);
type ErasureDatabase = { systemSetting: { deleteMany(input: any): Promise<{ count: number }>; count(input: any): Promise<number> } };
function erasureFilter(accountIds: readonly string[]) {
  if (!Array.isArray(accountIds) || accountIds.length > 100) fail('NEXTCLOUD_STORAGE_UNAVAILABLE', 503);
  return { OR: [...new Set(accountIds)].map(owner => ({ key: { startsWith: prefix(owner) } })) };
}
/** Core erasure only: local metadata/credentials, never remote Nextcloud content. Call inside its transaction. */
export async function erasePersonalNextcloudConnections(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  if (where.OR.length) await database.systemSetting.deleteMany({ where });
}
export async function verifyPersonalNextcloudConnectionsErased(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  return !where.OR.length || await database.systemSetting.count({ where }) === 0;
}
function record(value: unknown, owner: string, id: string): StoredNextcloudConnection {
  const row = value as StoredNextcloudConnection;
  if (!row || row.schemaVersion !== 1 || row.ownerId !== owner || row.id !== id || !row.config || typeof row.config !== 'object'
    || typeof row.credentialsEncrypted !== 'string' || !row.credentialsEncrypted.startsWith('mpd1.')
    || !Number.isSafeInteger(row.revision) || row.revision < 1
    || ![row.createdAt, row.updatedAt, row.checkedAt].every(time => typeof time === 'string' && Number.isFinite(Date.parse(time)))) {
    fail('NEXTCLOUD_STORAGE_UNAVAILABLE', 503);
  }
  return structuredClone(row);
}

/** Values are account-scoped records, never an owner array or a plaintext credential store. */
export function createNextcloudRepository(options: { prisma?: any } = {}): NextcloudRepository {
  const database = async () => options.prisma ?? (await import('../../../../core/database/database.js')).getPrismaClient();
  async function assertOwner(ownerId: string) {
    nextcloudOwnerId(ownerId);
    const account = await (await database()).account.findUnique({ where: { id: ownerId }, select: { id: true, isActive: true, type: true, personId: true } });
    if (!account?.isActive || account.id !== ownerId) fail('NEXTCLOUD_ACCOUNT_INACTIVE', 401);
    if (!['MEMBER', 'ADMIN'].includes(account.type) || !account.personId) fail('NEXTCLOUD_PERSONAL_ACCOUNT_REQUIRED', 403);
  }
  return {
    assertOwner,
    async list(ownerId) {
      await assertOwner(ownerId);
      const start = prefix(ownerId);
      const rows = await (await database()).systemSetting.findMany({ where: { key: { startsWith: start } }, select: { key: true, value: true } });
      if (rows.length > 100) fail('NEXTCLOUD_CONNECTION_LIMIT', 409);
      return rows.map((row: any) => record(row.value, ownerId, nextcloudConnectionId(row.key.slice(start.length))));
    },
    async get(ownerId, id) {
      await assertOwner(ownerId);
      const row = await (await database()).systemSetting.findUnique({ where: { key: key(ownerId, id) }, select: { value: true } });
      if (!row) fail('NEXTCLOUD_CONNECTION_NOT_FOUND', 404);
      return record(row.value, ownerId, id);
    },
    async create(ownerId, value) {
      await assertOwner(ownerId);
      record(value, ownerId, value.id);
      try { await (await database()).systemSetting.create({ data: { key: key(ownerId, value.id), value } }); }
      catch (error) { if ((error as { code?: string })?.code === 'P2002') fail('NEXTCLOUD_REVISION_CONFLICT', 409); throw error; }
    },
    async replace(ownerId, value, revision) {
      await assertOwner(ownerId); nextcloudRevision(revision); record(value, ownerId, value.id);
      if (value.revision !== revision + 1) fail('NEXTCLOUD_REVISION_CONFLICT', 409);
      const result = await (await database()).systemSetting.updateMany({
        where: { key: key(ownerId, value.id), value: { path: ['revision'], equals: revision } }, data: { value },
      });
      if (result.count !== 1) fail('NEXTCLOUD_REVISION_CONFLICT', 409);
    },
    async remove(ownerId, id, revision) {
      await assertOwner(ownerId); nextcloudRevision(revision);
      const result = await (await database()).systemSetting.deleteMany({ where: { key: key(ownerId, id), value: { path: ['revision'], equals: revision } } });
      if (result.count !== 1) fail('NEXTCLOUD_REVISION_CONFLICT', 409);
    },
  };
}
