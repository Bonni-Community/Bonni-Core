import type { WebdavConfig } from './webdav-contracts.js';

export const WEBDAV_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class WebdavConnectionError extends Error {
  readonly retryWithManual = false;
  constructor(readonly code: string, readonly statusCode: number) { super(code); this.name = 'WebdavConnectionError'; }
}
export interface StoredWebdavConnection {
  schemaVersion: 1; id: string; ownerId: string; config: Omit<WebdavConfig, 'credentials'>;
  credentialsEncrypted: string; revision: number; createdAt: string; updatedAt: string; checkedAt: string;
}
export interface WebdavRepository {
  assertOwner(ownerId: string): Promise<void>;
  list(ownerId: string): Promise<StoredWebdavConnection[]>;
  get(ownerId: string, id: string): Promise<StoredWebdavConnection>;
  create(ownerId: string, value: StoredWebdavConnection): Promise<void>;
  replace(ownerId: string, value: StoredWebdavConnection, revision: number): Promise<void>;
  remove(ownerId: string, id: string, revision: number): Promise<void>;
}
const fail = (code: string, status = 400): never => { throw new WebdavConnectionError(code, status); };
export function webdavConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !WEBDAV_UUID.test(value)) fail('WEBDAV_CONNECTION_ID_INVALID');
  return value as string;
}
export function webdavRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) fail('WEBDAV_REVISION_REQUIRED', 428);
  return Number(value);
}
export function webdavOwnerId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) fail('WEBDAV_ACCOUNT_INACTIVE', 401);
  return value as string;
}
const prefix = (owner: string) => `personal-webdav:${webdavOwnerId(owner)}:`;
const key = (owner: string, id: string) => prefix(owner) + webdavConnectionId(id);
type ErasureDatabase = { systemSetting: { deleteMany(input: any): Promise<{ count: number }>; count(input: any): Promise<number> } };
function erasureFilter(accountIds: readonly string[]) {
  if (!Array.isArray(accountIds) || accountIds.length > 100) fail('WEBDAV_STORAGE_UNAVAILABLE', 503);
  return { OR: [...new Set(accountIds)].map(owner => ({ key: { startsWith: prefix(owner) } })) };
}
/** Core erasure only: local metadata/credentials, never remote Webdav content. Call inside its transaction. */
export async function erasePersonalWebdavConnections(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  if (where.OR.length) await database.systemSetting.deleteMany({ where });
}
export async function verifyPersonalWebdavConnectionsErased(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  return !where.OR.length || await database.systemSetting.count({ where }) === 0;
}
function record(value: unknown, owner: string, id: string): StoredWebdavConnection {
  const row = value as StoredWebdavConnection;
  if (!row || row.schemaVersion !== 1 || row.ownerId !== owner || row.id !== id || !row.config || typeof row.config !== 'object'
    || typeof row.credentialsEncrypted !== 'string' || !row.credentialsEncrypted.startsWith('mpd1.')
    || !Number.isSafeInteger(row.revision) || row.revision < 1
    || ![row.createdAt, row.updatedAt, row.checkedAt].every(time => typeof time === 'string' && Number.isFinite(Date.parse(time)))) {
    fail('WEBDAV_STORAGE_UNAVAILABLE', 503);
  }
  return structuredClone(row);
}

/** Values are account-scoped records, never an owner array or a plaintext credential store. */
export function createWebdavRepository(options: { prisma?: any } = {}): WebdavRepository {
  const database = async () => options.prisma ?? (await import('../../../../core/database/database.js')).getServerPrismaClient('core');
  async function assertOwnerIn(client: any, ownerId: string) {
    webdavOwnerId(ownerId);
    const account = await client.account.findUnique({ where: { id: ownerId }, select: { id: true, isActive: true, type: true, personId: true } });
    if (!account?.isActive || account.id !== ownerId) fail('WEBDAV_ACCOUNT_INACTIVE', 401);
    if (!['MEMBER', 'ADMIN'].includes(account.type) || !account.personId) fail('WEBDAV_PERSONAL_ACCOUNT_REQUIRED', 403);
  }
  const assertOwner = async (ownerId: string) => assertOwnerIn(await database(), ownerId);
  async function writeTransaction(work: (transaction: any) => Promise<void>) {
    const client = await database();
    if (typeof client.$transaction !== 'function') fail('WEBDAV_STORAGE_UNAVAILABLE', 503);
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await client.$transaction(work, { isolationLevel: 'Serializable' }); return; }
      catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === 'P2002') fail('WEBDAV_REVISION_CONFLICT', 409);
        if (code !== 'P2034') throw error;
        if (attempt === 2) fail('WEBDAV_STORAGE_UNAVAILABLE', 503);
      }
    }
  }
  return {
    assertOwner,
    async list(ownerId) {
      await assertOwner(ownerId);
      const start = prefix(ownerId);
      const rows = await (await database()).systemSetting.findMany({ where: { key: { startsWith: start } }, select: { key: true, value: true } });
      return rows.map((row: any) => record(row.value, ownerId, webdavConnectionId(row.key.slice(start.length))));
    },
    async get(ownerId, id) {
      await assertOwner(ownerId);
      const row = await (await database()).systemSetting.findUnique({ where: { key: key(ownerId, id) }, select: { value: true } });
      if (!row) fail('WEBDAV_CONNECTION_NOT_FOUND', 404);
      return record(row.value, ownerId, id);
    },
    async create(ownerId, value) {
      record(value, ownerId, value.id);
      // Only local admission is transactional. The service has already finished
      // its remote probe; SERIALIZABLE also protects this count across processes.
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction, ownerId);
        const count = await transaction.systemSetting.count({ where: { key: { startsWith: prefix(ownerId) } } });
        if (count >= 100) fail('WEBDAV_CONNECTION_LIMIT', 409);
        await transaction.systemSetting.create({ data: { key: key(ownerId, value.id), value } });
      });
    },
    async replace(ownerId, value, revision) {
      webdavRevision(revision); record(value, ownerId, value.id);
      if (value.revision !== revision + 1) fail('WEBDAV_REVISION_CONFLICT', 409);
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction, ownerId);
        const result = await transaction.systemSetting.updateMany({
          where: { key: key(ownerId, value.id), value: { path: ['revision'], equals: revision } }, data: { value },
        });
        if (result.count !== 1) fail('WEBDAV_REVISION_CONFLICT', 409);
      });
    },
    async remove(ownerId, id, revision) {
      webdavRevision(revision);
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction, ownerId);
        const result = await transaction.systemSetting.deleteMany({ where: { key: key(ownerId, id), value: { path: ['revision'], equals: revision } } });
        if (result.count !== 1) fail('WEBDAV_REVISION_CONFLICT', 409);
      });
    },
  };
}
