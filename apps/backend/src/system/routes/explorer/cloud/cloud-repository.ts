import type { CloudConfig } from './cloud-contracts.js';

export const CLOUD_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class CloudConnectionError extends Error {
  readonly retryWithManual = false;
  constructor(readonly code: string, readonly statusCode: number) { super(code); this.name = 'CloudConnectionError'; }
}
export interface StoredCloudConnection {
  schemaVersion: 1; id: string; ownerId: string; config: CloudConfig;
  tokensEncrypted: string; tokenVersion: number; clientBinding: string; refreshPending?: string; reconnectRequired?: boolean; revision: number; createdAt: string; updatedAt: string; checkedAt: string;
}
export interface CloudRepository {
  assertOwner(ownerId: string): Promise<void>;
  list(ownerId: string): Promise<StoredCloudConnection[]>;
  get(ownerId: string, id: string): Promise<StoredCloudConnection>;
  create(ownerId: string, value: StoredCloudConnection): Promise<void>;
  replace(ownerId: string, value: StoredCloudConnection, revision: number): Promise<void>;
  remove(ownerId: string, id: string, revision: number): Promise<void>;
  createGrant(ownerId: string, grant: StoredCloudGrant): Promise<void>;
  getGrant(ownerId: string, id: string): Promise<StoredCloudGrant>;
  consumeGrant(ownerId: string, id: string, revision: number): Promise<void>;
  cancelGrant(ownerId: string, id: string): Promise<void>;
}
export interface StoredCloudGrant {
  schemaVersion: 1; id: string; ownerId: string; provider: CloudConfig['provider']; config: CloudConfig;
  secretEncrypted: string; stateHash: string; configRevision: string; revision: number; createdAt: string; expiresAt: string;
}
const fail = (code: string, status = 400): never => { throw new CloudConnectionError(code, status); };
export function cloudConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !CLOUD_UUID.test(value)) fail('CLOUD_CONNECTION_ID_INVALID');
  return value as string;
}
export function cloudRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) fail('CLOUD_REVISION_REQUIRED', 428);
  return Number(value);
}
export function cloudOwnerId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) fail('CLOUD_ACCOUNT_INACTIVE', 401);
  return value as string;
}
const prefix = (owner: string) => `personal-cloud:${cloudOwnerId(owner)}:`;
const key = (owner: string, id: string) => prefix(owner) + cloudConnectionId(id);
const grantPrefix = (owner: string) => `personal-cloud-grant:${cloudOwnerId(owner)}:`;
const grantKey = (owner: string, id: string) => grantPrefix(owner) + cloudConnectionId(id);
type ErasureDatabase = { systemSetting: { deleteMany(input: any): Promise<{ count: number }>; count(input: any): Promise<number> } };
function erasureFilter(accountIds: readonly string[]) {
  if (!Array.isArray(accountIds) || accountIds.length > 100) fail('CLOUD_STORAGE_UNAVAILABLE', 503);
  return { OR: [...new Set(accountIds)].flatMap(owner => [prefix(owner), grantPrefix(owner)].map(start => ({ key: { startsWith: start } }))) };
}
/** Core erasure only: local metadata/tokens, never remote Cloud content. Call inside its transaction. */
export async function erasePersonalCloudConnections(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  if (where.OR.length) await database.systemSetting.deleteMany({ where });
}
export async function verifyPersonalCloudConnectionsErased(database: ErasureDatabase, accountIds: readonly string[]) {
  const where = erasureFilter(accountIds);
  return !where.OR.length || await database.systemSetting.count({ where }) === 0;
}
function record(value: unknown, owner: string, id: string): StoredCloudConnection {
  const row = value as StoredCloudConnection;
  if (!row || row.schemaVersion !== 1 || row.ownerId !== owner || row.id !== id || !row.config || typeof row.config !== 'object'
    || typeof row.tokensEncrypted !== 'string' || !row.tokensEncrypted.startsWith('mpd1.')
    || typeof row.clientBinding !== 'string' || !/^[a-f0-9]{64}$/.test(row.clientBinding)
    || !Number.isSafeInteger(row.tokenVersion) || row.tokenVersion < 1
    || row.refreshPending !== undefined && (typeof row.refreshPending !== 'string' || !CLOUD_UUID.test(row.refreshPending))
    || row.reconnectRequired !== undefined && typeof row.reconnectRequired !== 'boolean'
    || !Number.isSafeInteger(row.revision) || row.revision < 1
    || ![row.createdAt, row.updatedAt, row.checkedAt].every(time => typeof time === 'string' && Number.isFinite(Date.parse(time)))) {
    fail('CLOUD_STORAGE_UNAVAILABLE', 503);
  }
  return structuredClone(row);
}

function grantRecord(value: unknown, owner: string, id: string): StoredCloudGrant {
  const row = value as StoredCloudGrant;
  if (!row || row.schemaVersion !== 1 || row.id !== id || row.ownerId !== owner || row.provider !== row.config?.provider
    || !['onedrive','google','dropbox','box'].includes(row.provider) || typeof row.secretEncrypted !== 'string' || !row.secretEncrypted.startsWith('mpd1.')
    || typeof row.stateHash !== 'string' || !/^[a-f0-9]{64}$/.test(row.stateHash) || typeof row.configRevision !== 'string'
    || row.revision !== 1 || ![row.createdAt,row.expiresAt].every(time => typeof time === 'string' && Number.isFinite(Date.parse(time)))) fail('CLOUD_STORAGE_UNAVAILABLE',503);
  return structuredClone(row);
}
/** Values are account-scoped records, never an owner array or a plaintext credential store. */
export function createCloudRepository(options: { prisma?: any } = {}): CloudRepository {
  const database = async () => options.prisma ?? (await import('../../../../core/database/database.js')).getServerPrismaClient('core');
  async function assertOwnerIn(client: any, ownerId: string) {
    cloudOwnerId(ownerId);
    const account = await client.account.findUnique({ where: { id: ownerId }, select: { id: true, isActive: true, type: true, personId: true } });
    if (!account?.isActive || account.id !== ownerId) fail('CLOUD_ACCOUNT_INACTIVE', 401);
    if (!['MEMBER', 'ADMIN'].includes(account.type) || !account.personId) fail('CLOUD_PERSONAL_ACCOUNT_REQUIRED', 403);
  }
  const assertOwner = async (ownerId: string) => assertOwnerIn(await database(), ownerId);
  async function writeTransaction(work: (transaction: any) => Promise<void>) {
    const client = await database();
    if (typeof client.$transaction !== 'function') fail('CLOUD_STORAGE_UNAVAILABLE', 503);
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await client.$transaction(work, { isolationLevel: 'Serializable' }); return; }
      catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === 'P2002') fail('CLOUD_REVISION_CONFLICT', 409);
        if (code !== 'P2034') throw error;
        if (attempt === 2) fail('CLOUD_STORAGE_UNAVAILABLE', 503);
      }
    }
  }
  return {
    assertOwner,
    async list(ownerId) {
      await assertOwner(ownerId);
      const start = prefix(ownerId);
      const rows = await (await database()).systemSetting.findMany({ where: { key: { startsWith: start } }, select: { key: true, value: true } });
      return rows.map((row: any) => record(row.value, ownerId, cloudConnectionId(row.key.slice(start.length))));
    },
    async get(ownerId, id) {
      await assertOwner(ownerId);
      const row = await (await database()).systemSetting.findUnique({ where: { key: key(ownerId, id) }, select: { value: true } });
      if (!row) fail('CLOUD_CONNECTION_NOT_FOUND', 404);
      return record(row.value, ownerId, id);
    },
    async create(ownerId, value) {
      record(value, ownerId, value.id);
      // Only local admission is transactional. The service has already finished
      // its remote probe; SERIALIZABLE also protects this count across processes.
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction, ownerId);
        const count = await transaction.systemSetting.count({ where: { key: { startsWith: prefix(ownerId) } } });
        if (count >= 100) fail('CLOUD_CONNECTION_LIMIT', 409);
        await transaction.systemSetting.create({ data: { key: key(ownerId, value.id), value } });
      });
    },
    async replace(ownerId, value, revision) {
      cloudRevision(revision); record(value, ownerId, value.id);
      if (value.revision !== revision + 1) fail('CLOUD_REVISION_CONFLICT', 409);
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction, ownerId);
        const result = await transaction.systemSetting.updateMany({
          where: { key: key(ownerId, value.id), value: { path: ['revision'], equals: revision } }, data: { value },
        });
        if (result.count !== 1) fail('CLOUD_REVISION_CONFLICT', 409);
      });
    },
    async createGrant(ownerId, value) {
      grantRecord(value,ownerId,value.id);
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction,ownerId);
        // Expired grants contain secrets and are pruned on the next owner action.
        const rows = await transaction.systemSetting.findMany({where:{key:{startsWith:grantPrefix(ownerId)}},select:{key:true,value:true}});
        for (const row of rows) if (Date.parse(row.value?.expiresAt) <= Date.parse(value.createdAt)) await transaction.systemSetting.deleteMany({where:{key:row.key}});
        if (await transaction.systemSetting.count({where:{key:{startsWith:grantPrefix(ownerId)}}}) >= 10) fail('CLOUD_GRANT_LIMIT',429);
        await transaction.systemSetting.create({data:{key:grantKey(ownerId,value.id),value}});
      });
    },
    async getGrant(ownerId,id) {
      await assertOwner(ownerId); const row=await (await database()).systemSetting.findUnique({where:{key:grantKey(ownerId,id)},select:{value:true}});
      if(!row) fail('CLOUD_GRANT_INVALID',404); return grantRecord(row.value,ownerId,id);
    },
    async consumeGrant(ownerId,id,revision) {
      await writeTransaction(async transaction=>{
        await assertOwnerIn(transaction,ownerId);
        const result=await transaction.systemSetting.deleteMany({where:{key:grantKey(ownerId,id),value:{path:['revision'],equals:revision}}});
        if(result.count!==1) fail('CLOUD_GRANT_INVALID',409);
      });
    },
    async cancelGrant(ownerId,id) {
      await writeTransaction(async transaction=>{await assertOwnerIn(transaction,ownerId);await transaction.systemSetting.deleteMany({where:{key:grantKey(ownerId,id)}});});
    },
    async remove(ownerId, id, revision) {
      cloudRevision(revision);
      await writeTransaction(async transaction => {
        await assertOwnerIn(transaction, ownerId);
        const result = await transaction.systemSetting.deleteMany({ where: { key: key(ownerId, id), value: { path: ['revision'], equals: revision } } });
        if (result.count !== 1) fail('CLOUD_REVISION_CONFLICT', 409);
      });
    },
  };
}
