import assert from 'node:assert/strict';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import pg from 'pg';
import { CoreXClient } from './fixtures/stueberl-dev2-core-client.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(join(root, 'apps/backend'));
const database = await import('../apps/backend/dist/core/database/database.js');
await database.initializeDatabaseRouting();
const prisma = database.getServerPrismaClient();
const { seedSystemDatabase } = await import('../apps/backend/dist/system/database/seed-system.js');
await seedSystemDatabase();
const { hashExactLocalPassword } = await import('../apps/backend/dist/core/modules/identity/local-password-policy.js');
const { createPlatformApp } = await import('../apps/backend/dist/system/routes/create-system-app.js');
const group = await createPlatformApp();
const app = await group.createNestApplication();
await app.listen(0, '127.0.0.1');
const origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
const checks: string[] = [];
const password = 'Synthetic!Rights2026';
const provider = await prisma.authProvider.findUniqueOrThrow({ where: { key: 'local' } });
const passwordHash = await hashExactLocalPassword(password, 4);
async function actor(loginName: string, permissions: string[] = [], type: 'MEMBER' | 'ADMIN' | 'TERMINAL' | 'SERVICE' = 'MEMBER') {
  const person = await prisma.person.create({ data: { displayName: `Synthetic ${loginName}` } });
  const account = await prisma.account.create({ data: { loginName, type, passwordHash, personId: person.id, authProviderId: provider.id } });
  const role = await prisma.role.create({ data: { key: `review-${loginName}`, label: 'Synthetic review fixture' } });
  await prisma.accountRole.create({ data: { accountId: account.id, roleId: role.id } });
  for (const key of permissions) {
    const permission = await prisma.permission.upsert({ where: { key }, create: { key, label: key }, update: {} });
    await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  return { ...account, roleId: role.id };
}
async function request(path: string, token = '', method = 'GET', body?: unknown) {
  return fetch(origin + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function status(path: string, code: number, token = '', method = 'GET', body?: unknown) {
  const response = await request(path, token, method, body);
  assert.equal(response.status, code, `${method} ${path}: ${await response.text()}`);
}
async function login(loginName: string, secret = password) {
  const response = await request('/api/auth/login', '', 'POST', { login: loginName, password: secret });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(typeof body.accessToken, 'string');
  return body.accessToken as string;
}
try {
  const adminToken = await login('admin', process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD!);
  const manager = await actor('review-manager', ['auth.users.write']);
  const member = await actor('review-member', ['module.app-worksapp.member']);
  const reader = await actor('review-reader', ['contacts.read']);
  const managerToken = await login(manager.loginName);
  const memberToken = await login(member.loginName);
  const readerToken = await login(reader.loginName);
  // Real PostgreSQL storage, JSON-revision CAS and erasure; NAS execution alone is a fixture.
  {
    const { createSmbConnectionService } = await import('../apps/backend/dist/system/routes/explorer/smb/smb-service.js');
    const { createSmbRepository, erasePersonalSmbConnections, verifyPersonalSmbConnectionsErased } = await import('../apps/backend/dist/system/routes/explorer/smb/smb-repository.js');
    const { smbClientTransport } = await import('../apps/backend/dist/system/routes/explorer/smb/smb-client.js');
    const originalTransport = { ...smbClientTransport };
    let probeCalls = 0, dataCalls = 0, raceArrivals = 0;
    let releaseRace!: () => void;
    const bothRaceUpdates = new Promise<void>(resolveRace => { releaseRace = resolveRace; });
    const noNasData = async (): Promise<never> => { dataCalls++; throw new Error('SMB_PG_FIXTURE_FORBIDS_NAS_DATA'); };
    const transport: import('../apps/backend/dist/system/routes/explorer/smb/smb-contracts.js').SmbTransport = {
      async health() { return { available: true, client: 'smbclient', version: '4.20.0' }; },
      async probe(config) {
        probeCalls++;
        if (config.name.startsWith('PG-CAS ')) {
          if (++raceArrivals === 2) releaseRace();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([bothRaceUpdates, new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('SMB_PG_CAS_BARRIER_TIMEOUT')), 3000);
          })]); } finally { if (timer) clearTimeout(timer); }
        }
        return { ok: true, checkedAt: new Date().toISOString() };
      },
      list: noNasData, download: noNasData, upload: noNasData, mkdir: noNasData, rename: noNasData, remove: noNasData,
    };
    const ownerPrefix = `personal-smb:${member.id}:`, otherPrefix = `personal-smb:${reader.id}:`;
    const scope = { OR: [{ key: { startsWith: ownerPrefix } }, { key: { startsWith: otherPrefix } }] };
    const secret = 'Synthetic!SMB-PostgreSQL-Only-2026';
    const input = { name: 'PG integration own', server: 'nas.example.invalid', share: 'Fixture', username: 'synthetic-smb-user', password: secret,
      domain: 'SYNTHETIC', mode: 'manual', port: 1445, protocol: 'smb3', folder: 'Synthetic', protection: 'encrypt', readOnly: true };
    Object.assign(smbClientTransport, transport);
    try {
      assert.equal(await prisma.systemSetting.count({ where: scope }), 0, 'new synthetic accounts start without connection rows');
      const personal = createSmbConnectionService({ repository: createSmbRepository({ prisma }), transport });
      const own = (await personal.create(member.id, input)).connection;
      const other = (await personal.create(reader.id, { ...input, name: 'PG integration other' })).connection;
      const key = ownerPrefix + own.id, otherKey = otherPrefix + other.id;
      const stored = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      const value = stored.value as Record<string, unknown>;
      assert.match(String(value.credentialsEncrypted), /^mpd1\./);
      assert.ok(!JSON.stringify(stored.value).includes(secret));
      const ownResponse = await request('/api/system/explorer/workspace/connections', memberToken);
      assert.equal(ownResponse.status, 200);
      const ownPublicText = await ownResponse.text();
      assert.ok(!ownPublicText.includes(secret) && !ownPublicText.includes(String(value.credentialsEncrypted)));
      assert.ok(!ownPublicText.includes('"password":') && !ownPublicText.includes('credentialsEncrypted'));
      assert.deepEqual((JSON.parse(ownPublicText).connections as Array<{ id: string }>).map(row => row.id), [own.id]);
      const otherResponse = await request('/api/system/explorer/workspace/connections', readerToken);
      assert.equal(otherResponse.status, 200);
      assert.deepEqual(((await otherResponse.json()).connections as Array<{ id: string }>).map(row => row.id), [other.id]);
      const probesBeforeForeignRead = probeCalls;
      await status(`/api/system/explorer/workspace/connections/${own.id}/entries?path=`, 404, readerToken);
      assert.equal(probeCalls, probesBeforeForeignRead); assert.equal(dataCalls, 0);
      checks.push('smb-real-pg-encrypted-storage-and-http-owner-isolation');

      const competing = await Promise.allSettled([
        personal.update(member.id, own.id, { name: 'PG-CAS one' }, 1),
        personal.update(member.id, own.id, { name: 'PG-CAS two' }, 1),
      ]);
      assert.equal(raceArrivals, 2, 'both updates read revision one before the real PostgreSQL compare-and-swap');
      assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = competing.find(result => result.status === 'rejected');
      assert.ok(rejected && rejected.status === 'rejected');
      assert.equal((rejected.reason as { code: string }).code, 'SMB_REVISION_CONFLICT');
      const current = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      assert.equal((current.value as Record<string, unknown>).revision, 2);
      const probesBeforeStale = probeCalls;
      await assert.rejects(() => personal.update(member.id, own.id, { name: 'Stale' }, 1), { code: 'SMB_REVISION_CONFLICT', statusCode: 409 });
      await assert.rejects(() => personal.disconnect(member.id, own.id, 1), { code: 'SMB_REVISION_CONFLICT', statusCode: 409 });
      assert.equal(probeCalls, probesBeforeStale);
      checks.push('smb-real-pg-json-revision-cas-rejects-concurrent-and-stale-writes');

      await assert.rejects(prisma.$transaction(async transaction => {
        await erasePersonalSmbConnections(transaction, [member.id]);
        assert.equal(await verifyPersonalSmbConnectionsErased(transaction, [member.id]), true);
        throw new Error('SMB_PG_ERASURE_ROLLBACK');
      }), /SMB_PG_ERASURE_ROLLBACK/);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key } }));
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      await prisma.$transaction(async transaction => { await erasePersonalSmbConnections(transaction, [member.id]); });
      assert.equal(await verifyPersonalSmbConnectionsErased(prisma, [member.id]), true);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      assert.equal(dataCalls, 0, 'erasure touches only local credentials and metadata, never NAS data');
      checks.push('smb-real-pg-erasure-rollback-commit-and-other-owner-retention');
    } finally {
      releaseRace();
      Object.assign(smbClientTransport, originalTransport);
      await prisma.systemSetting.deleteMany({ where: scope });
    }
  }
  // Real PostgreSQL storage, JSON-revision CAS and erasure; Nextcloud transport alone is a fixture.
  {
    const { createNextcloudConnectionService } = await import('../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-service.js');
    const { createNextcloudRepository, erasePersonalNextcloudConnections, verifyPersonalNextcloudConnectionsErased } = await import('../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-repository.js');
    const { nextcloudClientTransport } = await import('../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-client.js');
    const originalTransport = { ...nextcloudClientTransport };
    let probeCalls = 0, dataCalls = 0, raceArrivals = 0;
    let releaseRace!: () => void;
    const bothRaceUpdates = new Promise<void>(resolveRace => { releaseRace = resolveRace; });
    const noNasData = async (): Promise<never> => { dataCalls++; throw new Error('NEXTCLOUD_PG_FIXTURE_FORBIDS_NAS_DATA'); };
    const transport: import('../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-contracts.js').NextcloudTransport = {
      async health() { return { available: true, client: 'nextcloud-webdav', version: null }; },
      async probe(config) {
        probeCalls++;
        if (config.name.startsWith('PG-CAS ')) {
          if (++raceArrivals === 2) releaseRace();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([bothRaceUpdates, new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('NEXTCLOUD_PG_CAS_BARRIER_TIMEOUT')), 3000);
          })]); } finally { if (timer) clearTimeout(timer); }
        }
        return { ok: true, checkedAt: new Date().toISOString() };
      },
      list: noNasData, download: noNasData, upload: noNasData, mkdir: noNasData, rename: noNasData, remove: noNasData,
    };
    const ownerPrefix = `personal-nextcloud:${member.id}:`, otherPrefix = `personal-nextcloud:${reader.id}:`;
    const scope = { OR: [{ key: { startsWith: ownerPrefix } }, { key: { startsWith: otherPrefix } }] };
    const secret = 'Synthetic!NEXTCLOUD-PostgreSQL-Only-2026';
    const input = { name: 'PG integration own', server: 'https://cloud.example.invalid/nextcloud', username: 'synthetic-nextcloud-user', password: secret,
      mode: 'manual', webdavUrl: 'https://cloud.example.invalid/nextcloud/remote.php/dav/files/synthetic-nextcloud-user/', folder: 'Synthetic', readOnly: true };
    Object.assign(nextcloudClientTransport, transport);
    try {
      assert.equal(await prisma.systemSetting.count({ where: scope }), 0, 'new synthetic accounts start without connection rows');
      const personal = createNextcloudConnectionService({ repository: createNextcloudRepository({ prisma }), transport });
      const own = (await personal.create(member.id, input)).connection;
      const other = (await personal.create(reader.id, { ...input, name: 'PG integration other' })).connection;
      const key = ownerPrefix + own.id, otherKey = otherPrefix + other.id;
      const stored = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      const value = stored.value as Record<string, unknown>;
      assert.match(String(value.credentialsEncrypted), /^mpd1\./);
      assert.ok(!JSON.stringify(stored.value).includes(secret));
      const ownResponse = await request('/api/system/explorer/workspace/nextcloud-connections', memberToken);
      assert.equal(ownResponse.status, 200);
      const ownPublicText = await ownResponse.text();
      assert.ok(!ownPublicText.includes(secret) && !ownPublicText.includes(String(value.credentialsEncrypted)));
      assert.ok(!ownPublicText.includes('"password":') && !ownPublicText.includes('credentialsEncrypted'));
      assert.deepEqual((JSON.parse(ownPublicText).connections as Array<{ id: string }>).map(row => row.id), [own.id]);
      const otherResponse = await request('/api/system/explorer/workspace/nextcloud-connections', readerToken);
      assert.equal(otherResponse.status, 200);
      assert.deepEqual(((await otherResponse.json()).connections as Array<{ id: string }>).map(row => row.id), [other.id]);
      const probesBeforeForeignRead = probeCalls;
      await status(`/api/system/explorer/workspace/nextcloud-connections/${own.id}/entries?path=`, 404, readerToken);
      assert.equal(probeCalls, probesBeforeForeignRead); assert.equal(dataCalls, 0);
      checks.push('nextcloud-real-pg-encrypted-storage-and-http-owner-isolation');

      const competing = await Promise.allSettled([
        personal.update(member.id, own.id, { name: 'PG-CAS one' }, 1),
        personal.update(member.id, own.id, { name: 'PG-CAS two' }, 1),
      ]);
      assert.equal(raceArrivals, 2, 'both updates read revision one before the real PostgreSQL compare-and-swap');
      assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = competing.find(result => result.status === 'rejected');
      assert.ok(rejected && rejected.status === 'rejected');
      assert.equal((rejected.reason as { code: string }).code, 'NEXTCLOUD_REVISION_CONFLICT');
      const current = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      assert.equal((current.value as Record<string, unknown>).revision, 2);
      const probesBeforeStale = probeCalls;
      await assert.rejects(() => personal.update(member.id, own.id, { name: 'Stale' }, 1), { code: 'NEXTCLOUD_REVISION_CONFLICT', statusCode: 409 });
      await assert.rejects(() => personal.disconnect(member.id, own.id, 1), { code: 'NEXTCLOUD_REVISION_CONFLICT', statusCode: 409 });
      assert.equal(probeCalls, probesBeforeStale);
      checks.push('nextcloud-real-pg-json-revision-cas-rejects-concurrent-and-stale-writes');

      await assert.rejects(prisma.$transaction(async transaction => {
        await erasePersonalNextcloudConnections(transaction, [member.id]);
        assert.equal(await verifyPersonalNextcloudConnectionsErased(transaction, [member.id]), true);
        throw new Error('NEXTCLOUD_PG_ERASURE_ROLLBACK');
      }), /NEXTCLOUD_PG_ERASURE_ROLLBACK/);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key } }));
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      await prisma.$transaction(async transaction => { await erasePersonalNextcloudConnections(transaction, [member.id]); });
      assert.equal(await verifyPersonalNextcloudConnectionsErased(prisma, [member.id]), true);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      assert.equal(dataCalls, 0, 'erasure touches only local credentials and metadata, never remote Nextcloud data');
      checks.push('nextcloud-real-pg-erasure-rollback-commit-and-other-owner-retention');
    } finally {
      releaseRace();
      Object.assign(nextcloudClientTransport, originalTransport);
      await prisma.systemSetting.deleteMany({ where: scope });
    }
  }
  // Real PostgreSQL storage, JSON-revision CAS and erasure; Transfer transport alone is a fixture.
  {
    const { createTransferConnectionService } = await import('../apps/backend/dist/system/routes/explorer/transfer/transfer-service.js');
    const { createTransferRepository, erasePersonalTransferConnections, verifyPersonalTransferConnectionsErased } = await import('../apps/backend/dist/system/routes/explorer/transfer/transfer-repository.js');
    const { transferClientTransport } = await import('../apps/backend/dist/system/routes/explorer/transfer/transfer-client.js');
    const originalTransport = { ...transferClientTransport };
    let probeCalls = 0, dataCalls = 0, raceArrivals = 0;
    let releaseRace!: () => void;
    const bothRaceUpdates = new Promise<void>(resolveRace => { releaseRace = resolveRace; });
    const noNasData = async (): Promise<never> => { dataCalls++; throw new Error('TRANSFER_PG_FIXTURE_FORBIDS_NAS_DATA'); };
    const transport: import('../apps/backend/dist/system/routes/explorer/transfer/transfer-contracts.js').TransferTransport = {
      async health() { return { available: true, client: 'ftp-ftps-sftp', version: null }; },
      async probe(config) {
        probeCalls++;
        if (config.name.startsWith('PG-CAS ')) {
          if (++raceArrivals === 2) releaseRace();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([bothRaceUpdates, new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('TRANSFER_PG_CAS_BARRIER_TIMEOUT')), 3000);
          })]); } finally { if (timer) clearTimeout(timer); }
        }
        return { ok: true, checkedAt: new Date().toISOString() };
      },
      list: noNasData, download: noNasData, upload: noNasData, mkdir: noNasData, rename: noNasData, remove: noNasData,
    };
    const ownerPrefix = `personal-transfer:${member.id}:`, otherPrefix = `personal-transfer:${reader.id}:`;
    const scope = { OR: [{ key: { startsWith: ownerPrefix } }, { key: { startsWith: otherPrefix } }] };
    const secret = 'Synthetic!TRANSFER-PostgreSQL-Only-2026';
    const input = { name: 'PG integration own', server: 'files.example.invalid', protocol: 'ftps', username: 'synthetic-transfer-user', password: secret,
      mode: 'manual', port: 21, ftpsMode: 'explicit', folder: '/Synthetic', allowInsecure: false, hostFingerprint: '', readOnly: true };
    Object.assign(transferClientTransport, transport);
    try {
      assert.equal(await prisma.systemSetting.count({ where: scope }), 0, 'new synthetic accounts start without connection rows');
      const personal = createTransferConnectionService({ repository: createTransferRepository({ prisma }), transport });
      const own = (await personal.create(member.id, input)).connection;
      const other = (await personal.create(reader.id, { ...input, name: 'PG integration other' })).connection;
      const key = ownerPrefix + own.id, otherKey = otherPrefix + other.id;
      const stored = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      const value = stored.value as Record<string, unknown>;
      assert.match(String(value.credentialsEncrypted), /^mpd1\./);
      assert.ok(!JSON.stringify(stored.value).includes(secret));
      const ownResponse = await request('/api/system/explorer/workspace/transfer-connections', memberToken);
      assert.equal(ownResponse.status, 200);
      const ownPublicText = await ownResponse.text();
      assert.ok(!ownPublicText.includes(secret) && !ownPublicText.includes(String(value.credentialsEncrypted)));
      assert.ok(!ownPublicText.includes('"password":') && !ownPublicText.includes('credentialsEncrypted'));
      assert.deepEqual((JSON.parse(ownPublicText).connections as Array<{ id: string }>).map(row => row.id), [own.id]);
      const otherResponse = await request('/api/system/explorer/workspace/transfer-connections', readerToken);
      assert.equal(otherResponse.status, 200);
      assert.deepEqual(((await otherResponse.json()).connections as Array<{ id: string }>).map(row => row.id), [other.id]);
      const probesBeforeForeignRead = probeCalls;
      await status(`/api/system/explorer/workspace/transfer-connections/${own.id}/entries?path=`, 404, readerToken);
      assert.equal(probeCalls, probesBeforeForeignRead); assert.equal(dataCalls, 0);
      checks.push('transfer-real-pg-encrypted-storage-and-http-owner-isolation');

      const competing = await Promise.allSettled([
        personal.update(member.id, own.id, { name: 'PG-CAS one' }, 1),
        personal.update(member.id, own.id, { name: 'PG-CAS two' }, 1),
      ]);
      assert.equal(raceArrivals, 2, 'both updates read revision one before the real PostgreSQL compare-and-swap');
      assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = competing.find(result => result.status === 'rejected');
      assert.ok(rejected && rejected.status === 'rejected');
      assert.equal((rejected.reason as { code: string }).code, 'TRANSFER_REVISION_CONFLICT');
      const current = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      assert.equal((current.value as Record<string, unknown>).revision, 2);
      const probesBeforeStale = probeCalls;
      await assert.rejects(() => personal.update(member.id, own.id, { name: 'Stale' }, 1), { code: 'TRANSFER_REVISION_CONFLICT', statusCode: 409 });
      await assert.rejects(() => personal.disconnect(member.id, own.id, 1), { code: 'TRANSFER_REVISION_CONFLICT', statusCode: 409 });
      assert.equal(probeCalls, probesBeforeStale);
      checks.push('transfer-real-pg-json-revision-cas-rejects-concurrent-and-stale-writes');

      await assert.rejects(prisma.$transaction(async transaction => {
        await erasePersonalTransferConnections(transaction, [member.id]);
        assert.equal(await verifyPersonalTransferConnectionsErased(transaction, [member.id]), true);
        throw new Error('TRANSFER_PG_ERASURE_ROLLBACK');
      }), /TRANSFER_PG_ERASURE_ROLLBACK/);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key } }));
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      await prisma.$transaction(async transaction => { await erasePersonalTransferConnections(transaction, [member.id]); });
      assert.equal(await verifyPersonalTransferConnectionsErased(prisma, [member.id]), true);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      assert.equal(dataCalls, 0, 'erasure touches only local credentials and metadata, never remote Transfer data');
      checks.push('transfer-real-pg-erasure-rollback-commit-and-other-owner-retention');
    } finally {
      releaseRace();
      Object.assign(transferClientTransport, originalTransport);
      await prisma.systemSetting.deleteMany({ where: scope });
    }
  }
  // Real PostgreSQL storage, JSON-revision CAS and erasure; Webdav transport alone is a fixture.
  {
    const { createWebdavConnectionService } = await import('../apps/backend/dist/system/routes/explorer/webdav/webdav-service.js');
    const { createWebdavRepository, erasePersonalWebdavConnections, verifyPersonalWebdavConnectionsErased } = await import('../apps/backend/dist/system/routes/explorer/webdav/webdav-repository.js');
    const { webdavClientTransport } = await import('../apps/backend/dist/system/routes/explorer/webdav/webdav-client.js');
    const originalTransport = { ...webdavClientTransport };
    let probeCalls = 0, dataCalls = 0, raceArrivals = 0;
    let releaseRace!: () => void;
    const bothRaceUpdates = new Promise<void>(resolveRace => { releaseRace = resolveRace; });
    const noNasData = async (): Promise<never> => { dataCalls++; throw new Error('WEBDAV_PG_FIXTURE_FORBIDS_NAS_DATA'); };
    const transport: import('../apps/backend/dist/system/routes/explorer/webdav/webdav-contracts.js').WebdavTransport = {
      async health() { return { available: true, client: 'webdav', version: null }; },
      async probe(config) {
        probeCalls++;
        if (config.name.startsWith('PG-CAS ')) {
          if (++raceArrivals === 2) releaseRace();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([bothRaceUpdates, new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('WEBDAV_PG_CAS_BARRIER_TIMEOUT')), 3000);
          })]); } finally { if (timer) clearTimeout(timer); }
        }
        return { ok: true, checkedAt: new Date().toISOString() };
      },
      list: noNasData, download: noNasData, upload: noNasData, mkdir: noNasData, rename: noNasData, remove: noNasData,
    };
    const ownerPrefix = `personal-webdav:${member.id}:`, otherPrefix = `personal-webdav:${reader.id}:`;
    const scope = { OR: [{ key: { startsWith: ownerPrefix } }, { key: { startsWith: otherPrefix } }] };
    const secret = 'Synthetic!WEBDAV-PostgreSQL-Only-2026';
    const input = { name: 'PG integration own', server: 'https://dav.example.invalid/team/', username: 'synthetic-webdav-user', password: secret,
      mode: 'manual', webdavUrl: '', folder: 'Synthetic', readOnly: true };
    Object.assign(webdavClientTransport, transport);
    try {
      assert.equal(await prisma.systemSetting.count({ where: scope }), 0, 'new synthetic accounts start without connection rows');
      const personal = createWebdavConnectionService({ repository: createWebdavRepository({ prisma }), transport });
      const own = (await personal.create(member.id, input)).connection;
      const other = (await personal.create(reader.id, { ...input, name: 'PG integration other' })).connection;
      const key = ownerPrefix + own.id, otherKey = otherPrefix + other.id;
      const stored = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      const value = stored.value as Record<string, unknown>;
      assert.match(String(value.credentialsEncrypted), /^mpd1\./);
      assert.ok(!JSON.stringify(stored.value).includes(secret));
      const ownResponse = await request('/api/system/explorer/workspace/webdav-connections', memberToken);
      assert.equal(ownResponse.status, 200);
      const ownPublicText = await ownResponse.text();
      assert.ok(!ownPublicText.includes(secret) && !ownPublicText.includes(String(value.credentialsEncrypted)));
      assert.ok(!ownPublicText.includes('"password":') && !ownPublicText.includes('credentialsEncrypted'));
      assert.deepEqual((JSON.parse(ownPublicText).connections as Array<{ id: string }>).map(row => row.id), [own.id]);
      const otherResponse = await request('/api/system/explorer/workspace/webdav-connections', readerToken);
      assert.equal(otherResponse.status, 200);
      assert.deepEqual(((await otherResponse.json()).connections as Array<{ id: string }>).map(row => row.id), [other.id]);
      const probesBeforeForeignRead = probeCalls;
      await status(`/api/system/explorer/workspace/webdav-connections/${own.id}/entries?path=`, 404, readerToken);
      assert.equal(probeCalls, probesBeforeForeignRead); assert.equal(dataCalls, 0);
      checks.push('webdav-real-pg-encrypted-storage-and-http-owner-isolation');

      const competing = await Promise.allSettled([
        personal.update(member.id, own.id, { name: 'PG-CAS one' }, 1),
        personal.update(member.id, own.id, { name: 'PG-CAS two' }, 1),
      ]);
      assert.equal(raceArrivals, 2, 'both updates read revision one before the real PostgreSQL compare-and-swap');
      assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = competing.find(result => result.status === 'rejected');
      assert.ok(rejected && rejected.status === 'rejected');
      assert.equal((rejected.reason as { code: string }).code, 'WEBDAV_REVISION_CONFLICT');
      const current = await prisma.systemSetting.findUniqueOrThrow({ where: { key } });
      assert.equal((current.value as Record<string, unknown>).revision, 2);
      const probesBeforeStale = probeCalls;
      await assert.rejects(() => personal.update(member.id, own.id, { name: 'Stale' }, 1), { code: 'WEBDAV_REVISION_CONFLICT', statusCode: 409 });
      await assert.rejects(() => personal.disconnect(member.id, own.id, 1), { code: 'WEBDAV_REVISION_CONFLICT', statusCode: 409 });
      assert.equal(probeCalls, probesBeforeStale);
      checks.push('webdav-real-pg-json-revision-cas-rejects-concurrent-and-stale-writes');

      // Prepare 99 valid, owner-bound encrypted rows without involving a wire.
      const { randomUUID } = await import('node:crypto');
      const { createModulePrivateDataRuntime } = await import('../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js');
      const quotaVault = createModulePrivateDataRuntime('core.webdav-connections');
      const quotaRows = Array.from({ length: 98 }, () => {
        const id = randomUUID();
        return { key: ownerPrefix + id, value: { ...(current.value as Record<string, any>), id,
          credentialsEncrypted: quotaVault.encrypt(`${Buffer.from(member.id).toString('hex')}:${id}`, 'webdav.credentials.v1', JSON.stringify({ username: input.username, password: secret })) } };
      });
      await prisma.systemSetting.createMany({ data: quotaRows });
      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: ownerPrefix } } }), 99);
      let quotaArrivals = 0, releaseQuota!: () => void;
      const quotaReady = new Promise<void>(resolveQuota => { releaseQuota = resolveQuota; });
      const previousProbe = transport.probe;
      transport.probe = async () => {
        probeCalls++;
        if (++quotaArrivals === 2) releaseQuota();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([quotaReady, new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('WEBDAV_PG_QUOTA_BARRIER_TIMEOUT')), 3000);
        })]); } finally { clearTimeout(timer); }
        return { ok: true, checkedAt: new Date().toISOString() };
      };
      let quotaResults: Awaited<ReturnType<typeof Promise.allSettled>>;
      try { quotaResults = await Promise.allSettled([
        personal.create(member.id, { ...input, name: 'PG-QUOTA one' }),
        personal.create(member.id, { ...input, name: 'PG-QUOTA two' }),
      ]); } finally { releaseQuota(); transport.probe = previousProbe; }
      assert.equal(quotaArrivals, 2, 'both requests finish their preflight and remote probe before entering PostgreSQL admission');
      assert.equal(quotaResults.filter(result => result.status === 'fulfilled').length, 1);
      const quotaRejected = quotaResults.find(result => result.status === 'rejected');
      assert.ok(quotaRejected?.status === 'rejected');
      assert.equal(quotaRejected.reason.code, 'WEBDAV_CONNECTION_LIMIT'); assert.equal(quotaRejected.reason.statusCode, 409);
      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: ownerPrefix } } }), 100);
      const atQuota = await request('/api/system/explorer/workspace/webdav-connections', memberToken);
      assert.equal(atQuota.status, 200); assert.equal((await atQuota.json()).connections.length, 100);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      assert.equal(dataCalls, 0);
      checks.push('webdav-real-pg-atomic-quota-99-concurrent-creations');

      await assert.rejects(prisma.$transaction(async transaction => {
        await erasePersonalWebdavConnections(transaction, [member.id]);
        assert.equal(await verifyPersonalWebdavConnectionsErased(transaction, [member.id]), true);
        throw new Error('WEBDAV_PG_ERASURE_ROLLBACK');
      }), /WEBDAV_PG_ERASURE_ROLLBACK/);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key } }));
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      await prisma.$transaction(async transaction => { await erasePersonalWebdavConnections(transaction, [member.id]); });
      assert.equal(await verifyPersonalWebdavConnectionsErased(prisma, [member.id]), true);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      assert.equal(dataCalls, 0, 'erasure touches only local credentials and metadata, never remote Webdav data');
      checks.push('webdav-real-pg-erasure-rollback-commit-and-other-owner-retention');
    } finally {
      releaseRace();
      Object.assign(webdavClientTransport, originalTransport);
      await prisma.systemSetting.deleteMany({ where: scope });
    }
  }
  // Real PostgreSQL OAuth pending CAS, sealed tokens, quota and local erasure; no provider wire.
  {
    const {createCloudConnectionService}=await import('../apps/backend/dist/system/routes/explorer/cloud/cloud-service.js');
    const {createCloudRepository,erasePersonalCloudConnections,verifyPersonalCloudConnectionsErased}=await import('../apps/backend/dist/system/routes/explorer/cloud/cloud-repository.js');
    const {createCloudProviderConfig}=await import('../apps/backend/dist/system/routes/explorer/cloud/cloud-config.js');
    const {createModulePrivateDataRuntime}=await import('../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js');
    const {randomUUID}=await import('node:crypto');
    const ownerPrefix=`personal-cloud:${member.id}:`,otherPrefix=`personal-cloud:${reader.id}:`;
    const ownerGrant=`personal-cloud-grant:${member.id}:`,otherGrant=`personal-cloud-grant:${reader.id}:`;
    const scope={OR:[ownerPrefix,otherPrefix,ownerGrant,otherGrant].map(start=>({key:{startsWith:start}}))};
    let exchanges=0,probes=0,dataCalls=0;
    const noCloudData=async():Promise<never>=>{dataCalls++;throw new Error('CLOUD_PG_FIXTURE_FORBIDS_PROVIDER_DATA');};
    const transport:import('../apps/backend/dist/system/routes/explorer/cloud/cloud-contracts.js').CloudTransport={
      async probe(){probes++;return {ok:true,checkedAt:new Date().toISOString()};},list:noCloudData,download:noCloudData,upload:noCloudData,mkdir:noCloudData,rename:noCloudData,remove:noCloudData,
    };
    const secret='Synthetic-Cloud-PostgreSQL-Token-Only';
    const oauth:import('../apps/backend/dist/system/routes/explorer/cloud/cloud-oauth.js').CloudOAuth={
      async begin(){return {authorizationUrl:'https://accounts.google.com/o/oauth2/v2/auth',state:'A'.repeat(43),secret:{state:'A'.repeat(43),verifier:'V'.repeat(43)}};},
      async exchange(){exchanges++;return {accessToken:secret,refreshToken:secret+'-refresh',tokenType:'Bearer'};},
      async refresh(){throw new Error('CLOUD_PG_FIXTURE_FORBIDS_REFRESH');},
    };
    const repository=createCloudRepository({prisma});
    const configuration=createCloudProviderConfig({prisma,env:{PUBLIC_BASE_URL:'https://bonni.example.invalid',BONNI_CLOUD_GOOGLE_CLIENT_ID:'pg-fixture-client',BONNI_CLOUD_GOOGLE_CLIENT_SECRET:'pg-fixture-secret'}});
    const personal=createCloudConnectionService({repository,configuration,transport,oauth});
    const input={name:'PG Cloud own',provider:'google',folder:'',readOnly:true};
    const connect=async(owner:string)=>{const grant=await personal.start(owner,input);return (await personal.complete(owner,{grantId:grant.grantId,provider:grant.provider,state:grant.state,code:'pg-fixture-code'})).connection;};
    try{
      // The exact production router must expose only the static OAuth relay
      // before authentication; storage and token completion remain protected.
      const callback=await request('/api/system/explorer/workspace/cloud-oauth/callback/google?state='+('S'.repeat(43))+'&code=DO_NOT_REFLECT_SYNTHETIC_CODE');
      assert.equal(callback.status,200);assert.equal(callback.headers.get('cache-control'),'no-store');
      assert.equal(callback.headers.get('referrer-policy'),'no-referrer');
      assert.match(callback.headers.get('content-security-policy')||'',/default-src 'none'/);
      const callbackHtml=await callback.text();assert.ok(!callbackHtml.includes('DO_NOT_REFLECT_SYNTHETIC_CODE'));
      assert.match(callbackHtml,/history\.replaceState/);
      await status('/api/system/explorer/workspace/cloud-connections',401);
      await status('/api/system/explorer/workspace/cloud-connections/oauth/complete',401,'','POST',{});
      checks.push('cloud-production-router-public-static-callback-and-authenticated-storage');
      assert.equal(await prisma.systemSetting.count({where:scope}),0);
      const grant=await personal.start(member.id,input);
      const pending=await prisma.systemSetting.findUniqueOrThrow({where:{key:ownerGrant+grant.grantId}});
      assert.match(String((pending.value as any).secretEncrypted),/^mpd1\./);assert.ok(!JSON.stringify(pending.value).includes(grant.state));
      const completed=await Promise.allSettled([personal.complete(member.id,{grantId:grant.grantId,provider:grant.provider,state:grant.state,code:'pg-fixture-code'}),personal.complete(member.id,{grantId:grant.grantId,provider:grant.provider,state:grant.state,code:'pg-fixture-code'})]);
      assert.equal(completed.filter(result=>result.status==='fulfilled').length,1);assert.equal(exchanges,1);
      const winner=completed.find(result=>result.status==='fulfilled');assert.ok(winner?.status==='fulfilled');const own=winner.value.connection;
      const other=await connect(reader.id),key=ownerPrefix+own.id,otherKey=otherPrefix+other.id;
      const stored=await prisma.systemSetting.findUniqueOrThrow({where:{key}}),value=stored.value as Record<string,any>;
      assert.match(String(value.tokensEncrypted),/^mpd1\./);assert.ok(!JSON.stringify(value).includes(secret));
      const ownResponse=await request('/api/system/explorer/workspace/cloud-connections',memberToken);assert.equal(ownResponse.status,200);const text=await ownResponse.text();
      assert.ok(!text.includes(secret)&&!text.includes('tokensEncrypted')&&!text.includes('mpd1.'));assert.deepEqual(JSON.parse(text).connections.map((row:any)=>row.id),[own.id]);
      const otherResponse=await request('/api/system/explorer/workspace/cloud-connections',readerToken);assert.equal(otherResponse.status,200);assert.deepEqual((await otherResponse.json()).connections.map((row:any)=>row.id),[other.id]);
      const beforeForeign=probes;await status(`/api/system/explorer/workspace/cloud-connections/${own.id}/entries?path=`,404,readerToken);assert.equal(probes,beforeForeign);assert.equal(dataCalls,0);
      checks.push('cloud-real-pg-one-use-oauth-sealed-tokens-and-http-owner-isolation');
      const competing=await Promise.allSettled(['One','Two'].map(name=>repository.replace(member.id,{...value,config:{...value.config,name},revision:2} as any,1)));
      assert.equal(competing.filter(result=>result.status==='fulfilled').length,1);const loser=competing.find(result=>result.status==='rejected');assert.ok(loser?.status==='rejected');assert.equal(loser.reason.code,'CLOUD_REVISION_CONFLICT');
      const current=await prisma.systemSetting.findUniqueOrThrow({where:{key}});assert.equal((current.value as any).revision,2);
      await assert.rejects(()=>personal.update(member.id,own.id,{name:'Stale'},1),{code:'CLOUD_REVISION_CONFLICT'});
      checks.push('cloud-real-pg-json-cas-rejects-concurrent-and-stale-writes');
      const vault=createModulePrivateDataRuntime('core.cloud-connections');
      await prisma.systemSetting.createMany({data:Array.from({length:98},()=>{const id=randomUUID();return {key:ownerPrefix+id,value:{...(current.value as any),id,tokensEncrypted:vault.encrypt(`${Buffer.from(member.id).toString('hex')}:${id}`,'cloud.tokens.v1',JSON.stringify({accessToken:secret,tokenType:'Bearer'}))}};})});
      const leftover=await personal.start(member.id,input),g1=await personal.start(member.id,input),g2=await personal.start(member.id,input);
      let arrivals=0,release!:()=>void;const both=new Promise<void>(resolve=>{release=resolve;}),previousProbe=transport.probe;
      transport.probe=async()=>{probes++;if(++arrivals===2)release();let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([both,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('CLOUD_PG_QUOTA_BARRIER_TIMEOUT')),3000);})]);}finally{clearTimeout(timer);}return {ok:true,checkedAt:new Date().toISOString()};};
      let quota:PromiseSettledResult<unknown>[]=[];
      try{quota=await Promise.allSettled([g1,g2].map(g=>personal.complete(member.id,{grantId:g.grantId,provider:g.provider,state:g.state,code:'pg-fixture-code'})));}finally{release();transport.probe=previousProbe;}
      assert.equal(arrivals,2);assert.equal(quota.filter(result=>result.status==='fulfilled').length,1);const quotaLoser=quota.find(result=>result.status==='rejected');assert.ok(quotaLoser?.status==='rejected');assert.equal(quotaLoser.reason.code,'CLOUD_CONNECTION_LIMIT');
      assert.equal(await prisma.systemSetting.count({where:{key:{startsWith:ownerPrefix}}}),100);
      const atQuota=await request('/api/system/explorer/workspace/cloud-connections',memberToken);assert.equal(atQuota.status,200);assert.equal((await atQuota.json()).connections.length,100);
      checks.push('cloud-real-pg-atomic-quota-99-concurrent-completions');
      await assert.rejects(prisma.$transaction(async tx=>{await erasePersonalCloudConnections(tx,[member.id]);assert.equal(await verifyPersonalCloudConnectionsErased(tx,[member.id]),true);throw new Error('CLOUD_PG_ERASURE_ROLLBACK');}),/CLOUD_PG_ERASURE_ROLLBACK/);
      assert.ok(await prisma.systemSetting.findUnique({where:{key:ownerGrant+leftover.grantId}}));assert.ok(await prisma.systemSetting.findUnique({where:{key}}));
      await prisma.$transaction(tx=>erasePersonalCloudConnections(tx,[member.id]));assert.equal(await verifyPersonalCloudConnectionsErased(prisma,[member.id]),true);assert.ok(await prisma.systemSetting.findUnique({where:{key:otherKey}}));assert.equal(dataCalls,0);
      checks.push('cloud-real-pg-drive-and-pending-grant-erasure-rollback-commit');
    }finally{await prisma.systemSetting.deleteMany({where:scope});}
  }
  // Real PostgreSQL USB selections, serializable quota/CAS and erasure; no mount or worker execution.
  {
    const {createUsbConnectionService}=await import('../apps/backend/dist/system/routes/explorer/usb/usb.routes.js');
    const {usbFileTransport}=await import('../apps/backend/dist/system/routes/explorer/usb/usb-client.js');
    const {erasePersonalUsbConnections,verifyPersonalUsbConnectionsErased}=await import('../apps/backend/dist/system/routes/explorer/usb/usb-repository.js');
    const {randomUUID}=await import('node:crypto');
    const ownerPrefix=`personal-usb:${member.id}:`,otherPrefix=`personal-usb:${reader.id}:`;
    const scope={OR:[ownerPrefix,otherPrefix].map(start=>({key:{startsWith:start}}))};
    const volumes:import('../apps/backend/dist/system/routes/explorer/usb/usb-client.js').UsbVolume[]=[
      {id:'pg-usb-member',label:'PG Member USB',path:'/bonni-fixture-private/member-usb',readOnly:false,accounts:[member.id]},
      {id:'pg-usb-reader',label:'PG Reader USB',path:'/bonni-fixture-private/reader-usb',readOnly:false,accounts:[reader.id]},
    ];
    let probes=0,dataCalls=0;
    const noUsbData=async():Promise<never>=>{dataCalls++;throw new Error('USB_PG_FIXTURE_FORBIDS_WORKER_DATA');};
    const transport:typeof usbFileTransport={
      async available(){return true;},
      async probe(){probes++;return {ok:true,checkedAt:new Date().toISOString()};},
      list:noUsbData,download:noUsbData,upload:noUsbData,mkdir:noUsbData,rename:noUsbData,remove:noUsbData,
    };
    const originalTransport={...usbFileTransport};
    const originalVolumeEnvironment=process.env.BONNI_USB_VOLUMES_JSON;
    let serializableTransactions=0;
    const serviceDatabase={account:prisma.account,systemSetting:prisma.systemSetting,
      async $transaction(work:(transaction:any)=>Promise<void>,options:{isolationLevel:'Serializable'}){
        assert.deepEqual(options,{isolationLevel:'Serializable'});
        return prisma.$transaction(async transaction=>{
          const isolation=await transaction.$queryRawUnsafe<Array<{transaction_isolation:string}>>('SHOW transaction_isolation');
          assert.equal(isolation[0]?.transaction_isolation,'serializable');serializableTransactions++;
          await work(transaction);
        },options);
      },
    };
    const personal=createUsbConnectionService({prisma:serviceDatabase,volumes:()=>volumes,transport});
    const input={name:'PG USB own',volumeId:'pg-usb-member',readOnly:true};
    // The production HTTP service retains its normal volume configuration. Stub its
    // transport only, so a list can never inspect a host mount or launch a worker.
    Object.assign(usbFileTransport,transport);
    try{
      assert.equal(await prisma.systemSetting.count({where:scope}),0);
      const beforeDenied=probes;
      assert.deepEqual((await personal.volumes(reader.id)).volumes.map(volume=>volume.id),['pg-usb-reader']);
      await assert.rejects(()=>personal.create(reader.id,input),{code:'USB_ACCESS_DENIED',statusCode:403});
      await assert.rejects(()=>personal.volumes('usb-pg-no-such-account'),{code:'USB_ACCESS_DENIED',statusCode:403});
      const restricted=await actor('review-usb-restricted',[],'TERMINAL');
      try{
        await assert.rejects(()=>personal.volumes(restricted.id),{code:'USB_ACCESS_DENIED',statusCode:403});
        await prisma.account.update({where:{id:restricted.id},data:{type:'MEMBER',isActive:false}});
        await assert.rejects(()=>personal.volumes(restricted.id),{code:'USB_ACCESS_DENIED',statusCode:403});
        await prisma.account.update({where:{id:restricted.id},data:{isActive:true,personId:null}});
        await assert.rejects(()=>personal.volumes(restricted.id),{code:'USB_ACCESS_DENIED',statusCode:403});
      }finally{await prisma.account.update({where:{id:restricted.id},data:{type:'TERMINAL',isActive:true,personId:restricted.personId}});}
      assert.equal(probes,beforeDenied,'account and volume ACL rejection precedes the USB transport');
      const own=(await personal.create(member.id,input)).connection;
      const other=(await personal.create(reader.id,{name:'PG USB other',volumeId:'pg-usb-reader',readOnly:true})).connection;
      const key=ownerPrefix+own.id,otherKey=otherPrefix+other.id;
      const stored=await prisma.systemSetting.findUniqueOrThrow({where:{key}});
      assert.equal((stored.value as any).ownerId,member.id);assert.equal((stored.value as any).volumeId,'pg-usb-member');
      for(const volume of volumes)assert.ok(!JSON.stringify(stored.value).includes(volume.path),'selections store no host filesystem paths');
      const endpoint='/api/system/explorer/workspace/usb-connections';
      await status(endpoint,401);
      const ownResponse=await request(endpoint,memberToken);assert.equal(ownResponse.status,200);const ownText=await ownResponse.text();
      assert.deepEqual((JSON.parse(ownText).connections as Array<{id:string}>).map(row=>row.id),[own.id]);
      for(const volume of volumes)assert.ok(!ownText.includes(volume.path));
      const otherResponse=await request(endpoint,readerToken);assert.equal(otherResponse.status,200);
      assert.deepEqual(((await otherResponse.json()).connections as Array<{id:string}>).map(row=>row.id),[other.id]);
      const beforeForeign=probes;
      await status(`${endpoint}/${own.id}/entries?path=`,404,readerToken);
      await assert.rejects(()=>personal.upload(member.id,own.id,'no-write.txt',Buffer.from('never')),{code:'USB_READ_ONLY',statusCode:403});
      assert.equal(probes,beforeForeign);assert.equal(dataCalls,0);
      checks.push('usb-real-pg-account-volume-acl-private-selection-and-http-owner-isolation');

      const beforeStale=serializableTransactions;
      await assert.rejects(()=>personal.disconnect(member.id,own.id,2),{code:'USB_CHANGED',statusCode:409});
      assert.ok(serializableTransactions>beforeStale);assert.ok(await prisma.systemSetting.findUnique({where:{key}}));
      const disposable=(await personal.create(member.id,{...input,name:'PG USB CAS disposable'})).connection;
      const competing=await Promise.allSettled([personal.disconnect(member.id,disposable.id,1),personal.disconnect(member.id,disposable.id,1)]);
      assert.equal(competing.filter(result=>result.status==='fulfilled').length,1);
      const loser=competing.find(result=>result.status==='rejected');assert.ok(loser?.status==='rejected');assert.equal(loser.reason.code,'USB_CHANGED');
      assert.equal(await prisma.systemSetting.findUnique({where:{key:ownerPrefix+disposable.id}}),null);
      assert.ok(await prisma.systemSetting.findUnique({where:{key:otherKey}}));
      checks.push('usb-real-pg-serializable-revision-cas-disconnect-rejects-stale-and-concurrent-delete');

      await prisma.systemSetting.createMany({data:Array.from({length:98},()=>{const id=randomUUID();return {key:ownerPrefix+id,value:{...(stored.value as any),id}};})});
      assert.equal(await prisma.systemSetting.count({where:{key:{startsWith:ownerPrefix}}}),99);
      let arrivals=0,release!:()=>void;const both=new Promise<void>(resolve=>{release=resolve;}),previousProbe=transport.probe;
      transport.probe=async()=>{probes++;if(++arrivals===2)release();let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([both,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('USB_PG_QUOTA_BARRIER_TIMEOUT')),3000);})]);}finally{if(timer)clearTimeout(timer);}return {ok:true,checkedAt:new Date().toISOString()};};
      let quota:PromiseSettledResult<unknown>[]=[];
      try{quota=await Promise.allSettled(['One','Two'].map(name=>personal.create(member.id,{...input,name:`PG USB quota ${name}`})));}finally{release();transport.probe=previousProbe;}
      assert.equal(arrivals,2);assert.equal(quota.filter(result=>result.status==='fulfilled').length,1);
      const quotaLoser=quota.find(result=>result.status==='rejected');assert.ok(quotaLoser?.status==='rejected');assert.equal(quotaLoser.reason.code,'USB_OUTPUT_LIMIT');
      assert.equal(await prisma.systemSetting.count({where:{key:{startsWith:ownerPrefix}}}),100);
      const atQuota=await request(endpoint,memberToken);assert.equal(atQuota.status,200);assert.equal((await atQuota.json()).connections.length,100);
      checks.push('usb-real-pg-serializable-quota-99-concurrent-creations');

      const probesBeforeErasure=probes;
      await assert.rejects(prisma.$transaction(async transaction=>{await erasePersonalUsbConnections(transaction,[member.id]);assert.equal(await verifyPersonalUsbConnectionsErased(transaction,[member.id]),true);throw new Error('USB_PG_ERASURE_ROLLBACK');}),/USB_PG_ERASURE_ROLLBACK/);
      assert.equal(await prisma.systemSetting.count({where:{key:{startsWith:ownerPrefix}}}),100);
      assert.ok(await prisma.systemSetting.findUnique({where:{key:otherKey}}));
      await prisma.$transaction(transaction=>erasePersonalUsbConnections(transaction,[member.id]));
      assert.equal(await verifyPersonalUsbConnectionsErased(prisma,[member.id]),true);assert.ok(await prisma.systemSetting.findUnique({where:{key:otherKey}}));
      assert.equal(probes,probesBeforeErasure);assert.equal(dataCalls,0,'erasure removes selections only, never USB data');
      const erased=await request(endpoint,memberToken);assert.equal(erased.status,200);assert.deepEqual((await erased.json()).connections,[]);
      assert.equal(process.env.BONNI_USB_VOLUMES_JSON,originalVolumeEnvironment,'USB tests do not alter operator volume configuration');
      checks.push('usb-real-pg-selection-erasure-rollback-commit-and-other-owner-retention');
    }finally{
      Object.assign(usbFileTransport,originalTransport);
      await prisma.systemSetting.deleteMany({where:scope});
    }
  }
  // Real PostgreSQL archive projection and metadata-only copies, using only this
  // runner's disposable archive root. No external storage or member data is used.
  {
    const {
      getArchiveWorkspace, createLogicalArchiveFolder, grantArchiveFolderAccess,
      revokeArchiveFolderGrant,
    } = await import('../apps/backend/dist/system/routes/explorer/archive-account.service.js');
    const { uploadArchiveFile } = await import('../apps/backend/dist/system/routes/explorer/archive-file.service.js');
    const { getRunSystemArchivRoot } = await import('../apps/backend/dist/system/boot/run-system/run-system.paths.js');
    const {
      PERSONAL_DATA_MASTER_KEY_ALLOWED_ROOTS_ENV, getPersonalDataMasterKeyStatus,
      initializePersonalDataMasterKeyStorage, loadPersonalDataMasterKeyFromFile,
      forgetPersonalDataMasterKeyForShutdown,
    } = await import('../apps/backend/dist/platform/security/crypto/master-key.js');
    const {
      personalFileReferencePrefix, personalFileReferenceKey,
      erasePersonalFileReferences, verifyPersonalFileReferencesErased,
    } = await import('../apps/backend/dist/system/routes/explorer/file-references/file-reference-repository.js');
    const {
      personalDocumentArchivePrefix, erasePersonalDocumentArchiveMemberships,
      verifyPersonalDocumentArchiveMembershipsErased,
    } = await import('../apps/backend/dist/system/routes/explorer/document-archive/document-archive.repository.js');
    const runtimeState = process.env.BONNI_RUNTIME_STATE_ROOT;
    assert.ok(runtimeState, 'archive upload fixtures require the integration runner runtime root');
    assert.match(basename(dirname(resolve(runtimeState))), /^bonni-core-x-integration-/u);
    const archiveRoot = resolve(getRunSystemArchivRoot());
    assert.equal(archiveRoot, join(resolve(runtimeState), 'archiv'), 'fixtures cannot use an operator archive override');
    assert.equal(getPersonalDataMasterKeyStatus().loaded, false, 'archive fixtures never replace an existing loaded key');
    const previousKeyRoots = process.env[PERSONAL_DATA_MASTER_KEY_ALLOWED_ROOTS_ENV];
    let fixtureKeyDirectory: string | undefined;
    const owner = await actor('review-document-archive');
    const otherOwner = await actor('review-document-archive-other');
    const viewer = await actor('review-document-archive-viewer');
    const fresh = await actor('review-document-archive-fresh');
    const ownerToken = await login(owner.loginName);
    const otherToken = await login(otherOwner.loginName);
    const viewerToken = await login(viewer.loginName);
    const freshToken = await login(fresh.loginName);
    const archiveEndpoint = '/api/system/explorer/workspace/document-archive';
    const referenceEndpoint = '/api/system/explorer/workspace/file-references';
    const folderEndpoint = (id: string) => '/api/system/explorer/workspace/folders/' + encodeURIComponent(id);
    const ownerPrefix = personalFileReferencePrefix(owner.id);
    const otherPrefix = personalFileReferencePrefix(otherOwner.id);
    const scope = { OR: [ownerPrefix, otherPrefix].map(prefix => ({ key: { startsWith: prefix } })) };
    const membershipPrefix = personalDocumentArchivePrefix(owner.id);
    const otherMembershipPrefix = personalDocumentArchivePrefix(otherOwner.id);
    const membershipScope = { OR: [membershipPrefix, otherMembershipPrefix].map(prefix => ({ key: { startsWith: prefix } })) };
    const bytes = Buffer.from('Synthetic Bonni archive integration fixture.\n');
    type ProjectionFolder = {
      id: string; name: string; documentArchivePath: string; readOnly: boolean;
      documentArchive: boolean; permissions: { write: boolean; manage: boolean; share: boolean };
    };
    type ProjectionFile = {
      id: string; sourceFileId: string; sourceFolderId: string; folderId: string;
      originalName: string; canRename: boolean; canCopy: boolean; readOnly: boolean;
    };
    type Projection = {
      folder: ProjectionFolder; entries: ProjectionFolder[]; files: ProjectionFile[]; trail: ProjectionFolder[];
      capabilities: { upload: boolean };
    };
    async function readProjection(path = '', token = ownerToken) {
      const response = await request(archiveEndpoint + '?path=' + encodeURIComponent(path), token);
      const text = await response.text();
      assert.equal(response.status, 200, text);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(text, /"(?:objectKey|storageKey|storageName|sha256)"\s*:/u);
      const value = JSON.parse(text) as Projection;
      for (const folder of [value.folder, ...value.entries, ...value.trail]) {
        assert.equal(folder.readOnly, true);
        assert.equal(folder.documentArchive, true);
        assert.equal(folder.permissions.write, false);
        assert.equal(folder.permissions.manage, false);
        assert.equal(folder.permissions.share, false);
        assert.equal(folder.id, 'doc-archive:' + folder.documentArchivePath);
      }
      assert.ok(value.entries.length <= 7, 'every projected level has at most seven folders');
      assert.equal(value.trail.at(-1)?.id, value.folder.id);
      assert.equal(value.capabilities.upload, path === '', 'only the intake root can accept uploads');
      return value;
    }
    async function walkProjection(path = '', token = ownerToken): Promise<{ files: ProjectionFile[]; leaves: Projection[] }> {
      const listing = await readProjection(path, token);
      const files = [...listing.files], leaves: Projection[] = listing.entries.length ? [] : [listing];
      for (const folder of listing.entries) {
        const child = await walkProjection(folder.documentArchivePath, token);
        files.push(...child.files); leaves.push(...child.leaves);
      }
      return { files, leaves };
    }
    async function storageSnapshot() {
      const entries: string[] = [];
      async function visit(directory: string, prefix = ''): Promise<void> {
        let children;
        try { children = await readdir(directory, { withFileTypes: true }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        for (const child of children) {
          const name = prefix + child.name;
          if (child.isDirectory()) { entries.push('directory:' + name); await visit(join(directory, child.name), name + '/'); }
          else {
            assert.equal(child.isFile(), true, 'the disposable archive contains no links or devices');
            entries.push('file:' + name + ':' + createHash('sha256').update(await readFile(join(directory, child.name))).digest('hex'));
          }
        }
      }
      await visit(archiveRoot);
      return entries.sort();
    }
    async function archiveRows() {
      return prisma.archiveFile.findMany({
        where: { ownerPersonId: { in: [owner.personId!, otherOwner.personId!] } },
        select: { id: true, folderId: true, ownerPersonId: true, objectKey: true, sha256: true, sizeBytes: true },
        orderBy: { id: 'asc' },
      });
    }
    async function folderFiles(id: string, token = ownerToken) {
      const response = await request(folderEndpoint(id), token);
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body.files as Array<{ id: string; folderId: string; referenceId?: string; fileReference?: boolean; canRename: boolean }>;
    }
    function uploadIntake(originalName: string, mimeType = 'application/pdf', token = ownerToken,
      endpoint = archiveEndpoint + '/files', extraHeaders: Record<string, string> = {}, payload: Buffer = bytes) {
      return fetch(origin + endpoint, { method: 'POST', headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/octet-stream',
        'x-archive-original-name': encodeURIComponent(originalName),
        'x-archive-display-name': encodeURIComponent('PG ' + originalName),
        'x-archive-content-type': encodeURIComponent(mimeType), ...extraHeaders,
      }, body: new Uint8Array(payload) });
    }
    async function intake(originalName: string, mimeType = 'application/pdf', year = 2024, token = ownerToken, uploadId?: string) {
      const response = await uploadIntake(originalName, mimeType, token, archiveEndpoint + '/files', uploadId ? { 'x-archive-upload-id': uploadId } : {});
      const text = await response.text();
      assert.equal(response.status, 201, text);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(text, /"(?:objectKey|storageKey|storageName|sha256)"\s*:/u);
      const result = JSON.parse(text) as { ok: boolean; documentArchive: boolean; documentArchivePath: string; file: ProjectionFile };
      assert.equal(result.ok, true); assert.equal(result.documentArchive, true);
      assert.match(result.documentArchivePath, /^(?:documents|images|audio|video|archives|programs|other)$/u);
      assert.equal(typeof result.file.id, 'string');
      await prisma.archiveFile.update({ where: { id: result.file.id }, data: { createdAt: new Date(`${year}-06-15T12:00:00.000Z`) } });
      return result.file;
    }
    try {
      await mkdir(runtimeState, { recursive: true });
      fixtureKeyDirectory = await mkdtemp(join(resolve(runtimeState), 'archive-key-fixture-'));
      process.env[PERSONAL_DATA_MASTER_KEY_ALLOWED_ROOTS_ENV] = fixtureKeyDirectory;
      const fixtureKey = initializePersonalDataMasterKeyStorage({
        directoryPath: fixtureKeyDirectory, loadAfterCreate: false,
        confirmationPhrase: 'MASTER KEY USB INITIALISIEREN',
      });
      assert.equal(fixtureKey.loadedIntoMemory, false);
      assert.equal(getPersonalDataMasterKeyStatus().loaded, false);
      const loadedFixtureKey = loadPersonalDataMasterKeyFromFile(fixtureKey.filePath);
      loadedFixtureKey.fill(0);
      assert.equal(getPersonalDataMasterKeyStatus().loaded, true);
      await status(archiveEndpoint, 401);
      await status(referenceEndpoint, 401, '', 'POST', { sourceFileId: 'missing', targetFolderId: 'missing' });
      assert.equal(await prisma.archiveFolder.count({ where: { ownerPersonId: fresh.personId! } }), 0);
      const beforeFreshFolders = await prisma.archiveFolder.count();
      const beforeFreshFiles = await prisma.archiveFile.count();
      const beforeFreshStorage = await storageSnapshot();
      const freshListing = await walkProjection('', freshToken);
      assert.deepEqual(freshListing.files, []);
      assert.deepEqual((await readProjection('', freshToken)).entries, []);
      assert.equal(await prisma.archiveFolder.count(), beforeFreshFolders, 'reading does not provision account folders');
      assert.equal(await prisma.archiveFile.count(), beforeFreshFiles);
      assert.deepEqual(await storageSnapshot(), beforeFreshStorage, 'reading does not create physical storage');
      checks.push('document-archive-real-pg-authenticated-read-does-not-provision-or-write');

      const ownerWorkspace = await getArchiveWorkspace(owner.id);
      const otherWorkspace = await getArchiveWorkspace(otherOwner.id);
      await getArchiveWorkspace(viewer.id);
      const personal = ownerWorkspace.roots.find(folder => folder.kind === 'PERSONAL')!;
      const documents = ownerWorkspace.roots.find(folder => folder.kind === 'DOCUMENTS')!;
      const otherPersonal = otherWorkspace.roots.find(folder => folder.kind === 'PERSONAL')!;
      assert.ok(personal && documents && otherPersonal);
      const sourceFolder = (await createLogicalArchiveFolder(owner.id, { parentId: personal.id, name: 'PG Inhalte' })).folder;
      const target = (await createLogicalArchiveFolder(owner.id, { parentId: personal.id, name: 'PG Kopien' })).folder;
      const secondTarget = (await createLogicalArchiveFolder(owner.id, { parentId: personal.id, name: 'PG Weitere Kopien' })).folder;
      const otherSource = (await createLogicalArchiveFolder(otherOwner.id, { parentId: otherPersonal.id, name: 'PG Freigabe' })).folder;
      const otherTarget = (await createLogicalArchiveFolder(otherOwner.id, { parentId: otherPersonal.id, name: 'PG Andere Kopien' })).folder;
      const ownIds: string[] = [];
      async function upload(accountId: string, folderId: string, originalName: string, mimeType: string, year = 2024) {
        const result = await uploadArchiveFile(accountId, folderId, { bytes, originalName, displayName: 'PG ' + originalName, mimeType });
        await prisma.archiveFile.update({ where: { id: result.file.id }, data: { createdAt: new Date(`${year}-06-15T12:00:00.000Z`) } });
        return result.file;
      }
      const unregistered = await upload(owner.id, sourceFolder.id, 'preexisting-unregistered.pdf', 'application/pdf');
      const localFile = await upload(owner.id, target.id, 'local.txt', 'text/plain');
      const privateFile = await upload(otherOwner.id, otherPersonal.id, 'other-private.pdf', 'application/pdf');
      const sharedFile = await upload(otherOwner.id, otherSource.id, 'other-shared.pdf', 'application/pdf');
      const sourceGrant = (await grantArchiveFolderAccess(otherOwner.id, otherSource.id, { granteeAccountId: owner.id, preset: 'read' })).grant;
      await grantArchiveFolderAccess(owner.id, target.id, { granteeAccountId: viewer.id, preset: 'read' });
      const beforeIntakeRows = await archiveRows();
      const beforeIntakeStorage = (await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry));
      const beforeIntakeFolders = await prisma.archiveFolder.count();
      const emptyWithExistingFiles = await readProjection();
      assert.deepEqual(emptyWithExistingFiles.entries, []);
      assert.deepEqual(emptyWithExistingFiles.files, []);
      assert.deepEqual((await readProjection('', otherToken)).entries, []);
      assert.deepEqual(await archiveRows(), beforeIntakeRows, 'existing files are neither imported nor changed by opening the archive');
      assert.equal(await prisma.archiveFolder.count(), beforeIntakeFolders);
      assert.equal(await prisma.systemSetting.count({ where: membershipScope }), 0);
      const firstUploadId = randomUUID();
      const firstStatusEndpoint = archiveEndpoint + '/uploads/' + firstUploadId;
      await status(firstStatusEndpoint, 401);
      const missingStatus = await request(firstStatusEndpoint, ownerToken);
      assert.equal(missingStatus.status, 200);
      assert.deepEqual(await missingStatus.json(), { ok: true, uploadId: firstUploadId, uploaded: false });
      const firstIntake = await intake('document-2010.pdf', 'application/pdf', 2010, ownerToken, firstUploadId);
      ownIds.push(firstIntake.id);
      const firstRow = await prisma.archiveFile.findUniqueOrThrow({ where: { id: firstIntake.id } });
      assert.equal(firstRow.folderId, personal.id, 'the server chooses the authenticated owner personal storage');
      assert.equal(firstRow.ownerPersonId, owner.personId);
      assert.equal((await archiveRows()).length, beforeIntakeRows.length + 1);
      const firstObjects = (await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry));
      assert.equal(firstObjects.length, beforeIntakeStorage.length + 1, 'intake creates exactly one encrypted file object');
      assert.ok(beforeIntakeStorage.every(entry => firstObjects.includes(entry)), 'existing encrypted objects are unchanged');
      assert.equal(firstObjects.filter(entry => entry.includes('/' + firstRow.objectKey + ':')).length, 1);
      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: membershipPrefix } } }), 1);
      const firstListing = await readProjection();
      assert.deepEqual(firstListing.entries.map(folder => [folder.documentArchivePath, folder.name]), [['documents', 'Dokumente']]);
      assert.deepEqual((await walkProjection()).files.map(file => file.id), [firstIntake.id]);
      const firstDownload = await request('/api/system/explorer/workspace/files/' + firstIntake.id + '/download', ownerToken);
      assert.equal(firstDownload.status, 200); assert.deepEqual(Buffer.from(await firstDownload.arrayBuffer()), bytes);
      await status('/api/system/explorer/workspace/files/' + firstIntake.id + '/download', 403, otherToken);
      checks.push('document-archive-real-pg-empty-despite-existing-files-and-actual-http-intake-one-original-one-object');

      const rowsBeforeReplay = await archiveRows(), objectsBeforeReplay = await storageSnapshot();
      const confirmed = await request(firstStatusEndpoint, ownerToken);
      const confirmationText = await confirmed.text();
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(confirmationText, /"(?:objectKey|storageKey|storageName|sha256|fingerprint)"\s*:/u);
      const confirmation = JSON.parse(confirmationText);
      assert.equal(confirmation.uploaded, true); assert.equal(confirmation.file.id, firstIntake.id);
      const hiddenConfirmation = await request(firstStatusEndpoint, otherToken);
      assert.deepEqual(await hiddenConfirmation.json(), { ok: true, uploadId: firstUploadId, uploaded: false });
      const replay = await uploadIntake('document-2010.pdf', 'application/pdf', ownerToken, archiveEndpoint + '/files', { 'x-archive-upload-id': firstUploadId });
      assert.equal(replay.status, 201, await replay.clone().text());
      assert.equal((await replay.json()).file.id, firstIntake.id);
      for (const [name, mime, body] of [
        ['different.pdf', 'application/pdf', bytes],
        ['document-2010.pdf', 'text/plain', bytes],
        ['document-2010.pdf', 'application/pdf', Buffer.from('different body')],
      ] as const) {
        const conflict = await uploadIntake(name, mime, ownerToken, archiveEndpoint + '/files', { 'x-archive-upload-id': firstUploadId }, body);
        assert.equal(conflict.status, 409, await conflict.text());
      }
      assert.deepEqual(await archiveRows(), rowsBeforeReplay);
      assert.deepEqual(await storageSnapshot(), objectsBeforeReplay, 'lost upload confirmation and replay create no duplicate object');
      const concurrentId = randomUUID();
      const simultaneous = await Promise.all([0, 1].map(() => uploadIntake('concurrent.pdf', 'application/pdf', ownerToken,
        archiveEndpoint + '/files', { 'x-archive-upload-id': concurrentId })));
      const simultaneousBodies = [];
      for (const response of simultaneous) {
        const text = await response.text(); assert.equal(response.status, 201, text); simultaneousBodies.push(JSON.parse(text));
      }
      assert.equal(simultaneousBodies[0].file.id, simultaneousBodies[1].file.id);
      ownIds.push(simultaneousBodies[0].file.id);
      assert.equal((await archiveRows()).length, rowsBeforeReplay.length + 1);
      assert.equal((await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry)).length,
        objectsBeforeReplay.filter(entry => /^file:.*\.arc:/u.test(entry)).length + 1);
      checks.push('document-archive-real-pg-persisted-job-status-owner-isolation-replay-conflict-and-concurrent-exactly-once-storage');

      const beforeRejectedUploads = await archiveRows();
      const beforeRejectedObjects = (await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry));
      const beforeRejectedMemberships = await prisma.systemSetting.findMany({ where: membershipScope, orderBy: { key: 'asc' } });
      const anonymousUpload = await uploadIntake('unauthorized.pdf', 'application/pdf', '');
      assert.equal(anonymousUpload.status, 401, await anonymousUpload.text());
      for (const [endpoint, headers, expected] of [
        [archiveEndpoint + '/files?path=documents', {}, 400],
        [archiveEndpoint + '/files?ownerId=' + otherOwner.id, {}, 400],
        [archiveEndpoint + '/files', { 'x-archive-folder-id': otherPersonal.id }, 400],
        [archiveEndpoint + '/files', { 'x-archive-owner-id': otherOwner.id }, 400],
        [archiveEndpoint + '/files', { 'x-archive-path': 'documents' }, 400],
        [archiveEndpoint + '/files', { 'x-archive-upload-id': 'invalid-job-id' }, 400],
        [archiveEndpoint + '/files', { 'content-type': 'application/json' }, 415],
        [archiveEndpoint + '/documents/files', {}, 405],
      ] as Array<[string, Record<string, string>, number]>) {
        const rejected = await uploadIntake('must-not-upload.pdf', 'application/pdf', ownerToken, endpoint, headers,
          headers['content-type'] === 'application/json' ? Buffer.from('{}') : bytes);
        assert.equal(rejected.status, expected, await rejected.text());
      }
      const emptyUpload = await uploadIntake('empty.pdf', 'application/pdf', ownerToken, archiveEndpoint + '/files', {}, Buffer.alloc(0));
      assert.equal(emptyUpload.status, 400, await emptyUpload.text());
      assert.deepEqual(await archiveRows(), beforeRejectedUploads);
      assert.deepEqual((await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry)), beforeRejectedObjects);
      assert.deepEqual(await prisma.systemSetting.findMany({ where: membershipScope, orderBy: { key: 'asc' } }), beforeRejectedMemberships);
      checks.push('document-archive-real-pg-http-intake-auth-server-selected-owner-and-target-no-client-path-or-json');

      const archiveFixtureUrl = new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL!);
      archiveFixtureUrl.searchParams.delete('schema');
      const archiveFixturePool = new pg.Pool({ connectionString: archiveFixtureUrl.toString() });
      try {
        await archiveFixturePool.query(`CREATE FUNCTION core.review_reject_document_archive_membership() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."key" LIKE 'personal-document-archive:%' THEN RAISE EXCEPTION 'synthetic document archive membership failure'; END IF; RETURN NEW; END $$`);
        await archiveFixturePool.query(`CREATE TRIGGER review_reject_document_archive_membership BEFORE INSERT ON core."SystemSetting" FOR EACH ROW EXECUTE FUNCTION core.review_reject_document_archive_membership()`);
        try {
          const rejected = await uploadIntake('transaction-must-roll-back.pdf');
          assert.equal(rejected.status, 503, await rejected.text());
          assert.deepEqual(await archiveRows(), beforeRejectedUploads, 'failed membership insertion rolls back the original ArchiveFile row');
          assert.deepEqual((await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry)), beforeRejectedObjects,
            'failed membership insertion leaves no encrypted orphan object');
          assert.deepEqual(await prisma.systemSetting.findMany({ where: membershipScope, orderBy: { key: 'asc' } }), beforeRejectedMemberships);
        } finally {
          await archiveFixturePool.query('DROP TRIGGER review_reject_document_archive_membership ON core."SystemSetting"');
          await archiveFixturePool.query('DROP FUNCTION core.review_reject_document_archive_membership()');
        }
      } finally { await archiveFixturePool.end(); }
      checks.push('document-archive-real-pg-http-intake-membership-row-and-object-rollback-atomically-on-database-failure');

      for (let year = 2011; year <= 2024; year++) ownIds.push((await intake(`document-${year}.pdf`, 'application/pdf', year)).id);
      // Files do not count toward the seven-folder limit.
      for (let index = 0; index < 8; index++) ownIds.push((await intake(`extra-${index}.pdf`, 'application/pdf')).id);
      for (const [name, mime] of [
        ['image.png', 'image/png'], ['music.flac', 'audio/flac'], ['video.mp4', 'video/mp4'],
        ['archive.rar', 'application/vnd.rar'], ['program.exe', 'application/octet-stream'], ['unknown.bin', 'application/octet-stream'],
      ] as const) ownIds.push((await intake(name, mime)).id);
      const otherIntake = await intake('other-intake.pdf', 'application/pdf', 2024, otherToken);
      const beforeProjectionRows = await archiveRows();
      const beforeProjectionFolders = await prisma.archiveFolder.count();
      const beforeProjectionStorage = await storageSnapshot();
      const rootListing = await readProjection();
      assert.deepEqual(rootListing.entries.map(folder => [folder.documentArchivePath, folder.name]), [
        ['documents', 'Dokumente'], ['images', 'Bilder'], ['audio', 'Musik'], ['video', 'Videos'],
        ['archives', 'Archive'], ['programs', 'Programme'], ['other', 'Sonstiges'],
      ]);
      const projected = await walkProjection();
      assert.deepEqual(projected.files.map(file => file.id).sort(), ownIds.toSorted());
      assert.equal(projected.files.some(file => [unregistered.id, localFile.id, sharedFile.id, privateFile.id, otherIntake.id].includes(file.id)), false,
        'ordinary own files, shared files and other members intake do not enter the personal archive');
      assert.equal(new Set(projected.files.map(file => file.id)).size, projected.files.length, 'intake shows each original file ID once');
      assert.ok(projected.leaves.some(leaf => leaf.files.length > 7), 'file counts do not impose an unintended folder quota');
      const yearRanges = await readProjection('documents');
      assert.ok(yearRanges.entries.some(folder => /^\d{4}–\d{4}$/u.test(folder.name)), 'more than seven years use automatic content ranges');
      for (const file of projected.files) {
        assert.equal(file.id, file.sourceFileId);
        assert.equal(file.folderId, file.sourceFolderId);
        assert.equal(file.readOnly, true); assert.equal(file.canRename, false); assert.equal(file.canCopy, true);
      }
      const otherProjection = await walkProjection('', otherToken);
      assert.deepEqual(otherProjection.files.map(file => file.id), [otherIntake.id]);
      assert.deepEqual(await archiveRows(), beforeProjectionRows);
      assert.equal(await prisma.archiveFolder.count(), beforeProjectionFolders);
      assert.deepEqual(await storageSnapshot(), beforeProjectionStorage);
      await status(archiveEndpoint, 405, ownerToken, 'POST', { name: 'must-not-write' });
      for (const method of ['PATCH', 'PUT', 'DELETE', 'HEAD']) await status(archiveEndpoint, 405, ownerToken, method);
      await status(archiveEndpoint + '?path=documents%2F..%2Fimages', 400, ownerToken);
      await status(archiveEndpoint + '?path=documents%2Fy-1999', 404, ownerToken);
      await status(archiveEndpoint + '?accountId=' + otherOwner.id, 400, ownerToken);
      await status('/api/system/explorer/workspace/folders', 404, ownerToken, 'POST', { parentId: rootListing.folder.id, name: 'must-not-write' });
      await status('/api/system/explorer/workspace/folders', 403, ownerToken, 'POST', { parentId: documents.id, name: 'must-not-write' });
      await status(referenceEndpoint, 400, ownerToken, 'POST', { sourceFileId: ownIds[0], targetFolderId: rootListing.folder.id });
      assert.equal(await prisma.archiveFolder.count(), beforeProjectionFolders);
      checks.push('document-archive-real-pg-content-year-projection-seven-every-level-read-only-and-owner-isolation');

      const copy = (sourceFileId: string, targetFolderId = target.id, token = ownerToken) => request(referenceEndpoint, token, 'POST', { sourceFileId, targetFolderId });
      await status(referenceEndpoint, 404, ownerToken, 'POST', { sourceFileId: privateFile.id, targetFolderId: target.id });
      await status(referenceEndpoint, 403, ownerToken, 'POST', { sourceFileId: ownIds[0], targetFolderId: otherTarget.id });
      await status(referenceEndpoint, 403, otherToken, 'POST', { sourceFileId: privateFile.id, targetFolderId: target.id });
      await status(referenceEndpoint, 403, ownerToken, 'POST', { sourceFileId: ownIds[0], targetFolderId: documents.id });
      await status(referenceEndpoint, 400, ownerToken, 'POST', { sourceFileId: ownIds[0], targetFolderId: target.id, ownerId: otherOwner.id });
      await prisma.archiveFolderGrant.update({ where: { id: sourceGrant.id }, data: { canCopy: false } });
      await status(referenceEndpoint, 404, ownerToken, 'POST', { sourceFileId: sharedFile.id, targetFolderId: target.id });
      assert.equal((await folderFiles(otherSource.id)).some(file => file.id === sharedFile.id), true, 'read permission alone still lists the source');
      assert.equal((await walkProjection('documents')).files.some(file => file.id === sharedFile.id), false);
      await prisma.archiveFolderGrant.update({ where: { id: sourceGrant.id }, data: { canCopy: true } });
      assert.equal(await prisma.systemSetting.count({ where: scope }), 0, 'denied copies leave no reference metadata');
      const beforeCopyRows = await archiveRows();
      const beforeCopyStorage = await storageSnapshot();
      const ownCopyResponse = await copy(ownIds[0]!);
      const ownCopy = await ownCopyResponse.json();
      assert.equal(ownCopyResponse.status, 201, JSON.stringify(ownCopy));
      assert.equal(ownCopy.file.id, ownIds[0]); assert.equal(ownCopy.file.folderId, target.id);
      assert.equal(ownCopy.file.fileReference, true); assert.equal(ownCopy.file.canRename, false);
      assert.equal(typeof ownCopy.file.referenceId, 'string');
      const sharedCopyResponse = await copy(sharedFile.id);
      const sharedCopy = await sharedCopyResponse.json();
      assert.equal(sharedCopyResponse.status, 201, JSON.stringify(sharedCopy));
      assert.equal(sharedCopy.file.id, sharedFile.id); assert.equal(sharedCopy.file.fileReference, true);
      await status(referenceEndpoint, 409, ownerToken, 'POST', { sourceFileId: ownIds[0], targetFolderId: target.id });
      await status(referenceEndpoint, 409, ownerToken, 'POST', { sourceFileId: localFile.id, targetFolderId: target.id });
      const referenceKey = personalFileReferenceKey(owner.id, target.id, ownIds[0]!);
      const stored = await prisma.systemSetting.findUniqueOrThrow({ where: { key: referenceKey } });
      assert.deepEqual(Object.keys(stored.value as object).sort(), ['createdAt', 'id', 'ownerId', 'sourceFileId', 'targetFolderId', 'updatedAt']);
      const merged = await folderFiles(target.id);
      assert.deepEqual(merged.map(file => file.id).sort(), [localFile.id, ownIds[0], sharedFile.id].sort());
      assert.equal(merged.find(file => file.id === localFile.id)?.fileReference, undefined);
      assert.equal(merged.find(file => file.id === ownIds[0])?.referenceId, ownCopy.file.referenceId);
      const viewerFiles = await folderFiles(target.id, viewerToken);
      assert.deepEqual(viewerFiles.map(file => file.id), [localFile.id], 'sharing the destination does not share private source references');
      await status(referenceEndpoint, 403, viewerToken, 'POST', { sourceFileId: localFile.id, targetFolderId: target.id });
      const download = await request('/api/system/explorer/workspace/files/' + sharedFile.id + '/download', ownerToken);
      assert.equal(download.status, 200); assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
      assert.deepEqual(await archiveRows(), beforeCopyRows, 'copy changes no ArchiveFile row or original storage binding');
      assert.deepEqual(await storageSnapshot(), beforeCopyStorage, 'copy creates no second encrypted object');
      checks.push('file-references-real-pg-metadata-only-copy-merged-listing-copy-acl-idors-and-no-object-duplication');

      await revokeArchiveFolderGrant(otherOwner.id, otherSource.id, sourceGrant.id);
      assert.deepEqual((await folderFiles(target.id)).map(file => file.id).sort(), [localFile.id, ownIds[0]].sort());
      assert.equal((await walkProjection('documents')).files.some(file => file.id === sharedFile.id), false);
      await status(referenceEndpoint, 404, ownerToken, 'POST', { sourceFileId: sharedFile.id, targetFolderId: secondTarget.id });
      await status('/api/system/explorer/workspace/files/' + sharedFile.id + '/download', 403, ownerToken);
      await status('/api/system/explorer/workspace/files/' + ownCopy.file.referenceId + '/download', 404, ownerToken);
      assert.deepEqual(await archiveRows(), beforeCopyRows);
      assert.deepEqual(await storageSnapshot(), beforeCopyStorage);
      checks.push('file-references-real-pg-source-revocation-hides-projection-and-reference-and-reauthorizes-download');

      const otherCopy = await copy(privateFile.id, otherTarget.id, otherToken);
      assert.equal(otherCopy.status, 201, await otherCopy.text());
      const otherKey = personalFileReferenceKey(otherOwner.id, otherTarget.id, privateFile.id);
      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: ownerPrefix } } }), 2);
      await assert.rejects(prisma.$transaction(async transaction => {
        await erasePersonalFileReferences(transaction, [owner.id]);
        assert.equal(await verifyPersonalFileReferencesErased(transaction, [owner.id]), true);
        throw new Error('FILE_REFERENCE_PG_ERASURE_ROLLBACK');
      }), /FILE_REFERENCE_PG_ERASURE_ROLLBACK/u);
      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: ownerPrefix } } }), 2);
      await prisma.$transaction(transaction => erasePersonalFileReferences(transaction, [owner.id]));
      assert.equal(await verifyPersonalFileReferencesErased(prisma, [owner.id]), true);
      assert.ok(await prisma.systemSetting.findUnique({ where: { key: otherKey } }));
      assert.deepEqual((await folderFiles(target.id)).map(file => file.id), [localFile.id]);
      assert.deepEqual(await archiveRows(), beforeCopyRows, 'erasure removes references only');
      assert.deepEqual(await storageSnapshot(), beforeCopyStorage);
      checks.push('file-references-real-pg-erasure-rollback-commit-retains-originals-and-other-owner');

      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: membershipPrefix } } }), ownIds.length);
      await assert.rejects(prisma.$transaction(async transaction => {
        await erasePersonalDocumentArchiveMemberships(transaction, [owner.id]);
        assert.equal(await verifyPersonalDocumentArchiveMembershipsErased(transaction, [owner.id]), true);
        throw new Error('DOCUMENT_ARCHIVE_PG_ERASURE_ROLLBACK');
      }), /DOCUMENT_ARCHIVE_PG_ERASURE_ROLLBACK/u);
      assert.deepEqual((await walkProjection()).files.map(file => file.id).sort(), ownIds.toSorted());
      await prisma.$transaction(transaction => erasePersonalDocumentArchiveMemberships(transaction, [owner.id]));
      assert.equal(await verifyPersonalDocumentArchiveMembershipsErased(prisma, [owner.id]), true);
      assert.equal(await prisma.systemSetting.count({ where: { key: { startsWith: otherMembershipPrefix } } }), 1);
      const erasedArchive = await readProjection();
      assert.deepEqual(erasedArchive.entries, []); assert.deepEqual(erasedArchive.files, []);
      const erasedUploadStatus = await request(firstStatusEndpoint, ownerToken);
      assert.deepEqual(await erasedUploadStatus.json(), { ok: true, uploadId: firstUploadId, uploaded: false });
      assert.deepEqual((await walkProjection('', otherToken)).files.map(file => file.id), [otherIntake.id]);
      assert.deepEqual(await archiveRows(), beforeCopyRows, 'membership erasure never deletes or duplicates original files');
      assert.deepEqual(await storageSnapshot(), beforeCopyStorage);
      checks.push('document-archive-real-pg-membership-erasure-rollback-commit-isolated-from-originals-and-other-members');

      // The worker is an injected provider here; real 7-Zip/container protocol
      // checks live in the separately packaged Docker add-on. Core storage,
      // authentication, module lifecycle and HTTP are actual implementations.
      const { moduleServicesRegistry } = await import('../apps/backend/dist/core/module-services/module-services-runtime.js');
      const archiveProgramInstalled = new Set<string>();
      const entryBytes = new Map([
        ['report', Buffer.from('%PDF-1.4 Synthetic extracted report\n')],
        ['photo', Buffer.from('Synthetic extracted image\n')],
        ['empty', Buffer.alloc(0)],
      ]);
      const memberPaths = new Map([['report', 'Unterlagen/Bericht.pdf'], ['photo', 'Bilder/Foto.jpg'], ['empty', 'Unterlagen/Leer.txt']]);
      const extractionCalls: string[] = [];
      let rejectPhotoOnce = true;
      const archiveStage = moduleServicesRegistry.stage('addon.docker', {
        key: 'addon.docker', dependsOn: ['core.module-services'],
        metadata: { moduleServices: { provides: [{ id: 'archiveTools', version: 'bonni.archive-tools/v1', operations: ['capability', 'inspect', 'extract'] }] } },
      });
      archiveStage.runtime.register('archiveTools', { version: 'bonni.archive-tools/v1', async invoke(operation, input, context) {
        context.assertActive();
        const installed = archiveProgramInstalled.has(context.actorAccountId);
        if (operation === 'capability') return { installed, available: installed };
        assert.ok(installed, 'the provider cannot process an uninstalled personal program');
        assert.ok(input && typeof input === 'object');
        const payload = input as { bytes: Uint8Array; entryIds?: string[] };
        assert.deepEqual(Buffer.from(payload.bytes), bytes, 'only authorized source bytes cross the bridge');
        if (operation === 'inspect') return { format: 'zip', entries: [...entryBytes].map(([id, value]) => ({ id, path: memberPaths.get(id), size: value.length, type: 'file' })) };
        const id = payload.entryIds?.[0]; assert.ok(id && entryBytes.has(id));
        extractionCalls.push(id);
        if (id === 'photo' && rejectPhotoOnce) { rejectPhotoOnce = false; throw Object.assign(new Error('synthetic worker interruption'), { code: 'ARCHIVE_TOOLS_IMPORT_FAILED', statusCode: 503 }); }
        return { files: [{ id, path: memberPaths.get(id), size: entryBytes.get(id)!.length, bytes: new Uint8Array(entryBytes.get(id)!) }] };
      } });
      archiveStage.activate();
      try {
        const bundle = await upload(owner.id, sourceFolder.id, 'Synthetic-Bundle.zip', 'application/zip');
        const archiveViewEndpoint = '/api/system/explorer/workspace/files/' + bundle.id + '/archive';
        const archiveCapabilities = '/api/system/explorer/workspace/archive-tools';
        await status(archiveCapabilities, 401);
        const notInstalled = await request(archiveCapabilities, ownerToken);
        assert.equal(notInstalled.status, 200);
        assert.equal((await notInstalled.json()).installed, false);
        await status(archiveViewEndpoint, 403, ownerToken);
        archiveProgramInstalled.add(owner.id);
        const ownCapability = await request(archiveCapabilities, ownerToken);
        assert.equal((await ownCapability.json()).available, true);
        const otherCapability = await request(archiveCapabilities, otherToken);
        assert.equal((await otherCapability.json()).installed, false, 'installation is personal, never global');
        archiveProgramInstalled.add(otherOwner.id);
        await status(archiveViewEndpoint, 403, otherToken);
        const contents = await request(archiveViewEndpoint, ownerToken);
        const contentsText = await contents.text();
        assert.equal(contents.status, 200, contentsText);
        assert.equal(contents.headers.get('cache-control'), 'no-store');
        assert.doesNotMatch(contentsText, /"(?:objectKey|storageKey|storageName|sha256)"\s*:/u);
        assert.deepEqual(JSON.parse(contentsText).entries.map((entry: { id: string }) => entry.id), ['report', 'photo', 'empty']);
        const beforeExtractRows = await archiveRows(), beforeExtractObjects = await storageSnapshot();
        const operationId = randomUUID(), selection = { operationId, entryIds: ['report', 'photo', 'empty'] };
        const firstExtract = await request(archiveViewEndpoint + '/extract', ownerToken, 'POST', selection);
        const firstExtractText = await firstExtract.text();
        assert.equal(firstExtract.status, 200, firstExtractText);
        const partial = JSON.parse(firstExtractText);
        assert.equal(partial.completed.length, 1);
        assert.deepEqual(partial.pendingEntryIds, ['photo', 'empty']);
        assert.equal((await archiveRows()).length, beforeExtractRows.length + 1);
        const retry = await request(archiveViewEndpoint + '/extract', ownerToken, 'POST', selection);
        const retryText = await retry.text(); assert.equal(retry.status, 200, retryText);
        const completed = JSON.parse(retryText) as { completed: Array<{ entryId: string; fileId: string }>; pendingEntryIds: string[] };
        assert.deepEqual(completed.pendingEntryIds, []); assert.equal(completed.completed.length, 3);
        assert.equal(extractionCalls.filter(id => id === 'report').length, 1, 'a successful prefix is not extracted or stored twice');
        assert.equal((await archiveRows()).length, beforeExtractRows.length + 3);
        assert.equal((await storageSnapshot()).filter(entry => /^file:.*\.arc:/u.test(entry)).length,
          beforeExtractObjects.filter(entry => /^file:.*\.arc:/u.test(entry)).length + 3);
        const imported = await walkProjection();
        assert.deepEqual(imported.files.map(file => file.id).sort(), completed.completed.map(file => file.fileId).sort());
        for (const result of completed.completed) {
          const downloaded = await request('/api/system/explorer/workspace/files/' + result.fileId + '/download', ownerToken);
          assert.equal(downloaded.status, 200);
          assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), entryBytes.get(result.entryId));
        }
        const original = await request('/api/system/explorer/workspace/files/' + bundle.id + '/download', ownerToken);
        assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes, 'original archive is retained unchanged');
        const finalRows = await archiveRows();
        const repeated = await request(archiveViewEndpoint + '/extract', ownerToken, 'POST', selection);
        assert.equal(repeated.status, 200); assert.equal((await repeated.json()).completed.length, 3);
        assert.deepEqual(await archiveRows(), finalRows);
        await status(archiveViewEndpoint + '/extract', 400, ownerToken, 'POST', { operationId, entryIds: ['unknown'] });
        archiveProgramInstalled.delete(owner.id);
        await status(archiveViewEndpoint, 403, ownerToken);
        await status(archiveViewEndpoint + '/extract', 403, ownerToken, 'POST', selection);
        assert.deepEqual(await archiveRows(), finalRows);
      } finally {
        archiveStage.dispose();
        await prisma.$transaction(transaction => erasePersonalDocumentArchiveMemberships(transaction, [owner.id]));
      }
      const removedProvider = await request('/api/system/explorer/workspace/archive-tools', ownerToken);
      assert.equal((await removedProvider.json()).available, false);
      checks.push('archive-tools-real-pg-optional-per-user-authenticated-source-partial-retry-empty-member-single-copy-and-uninstall');

      // Verify the exact owner HTTP path and privileged Core port against the
      // same encrypted archive object. The receiver identity is scoped to this test.
      const content = Buffer.from('%PDF-1.6\nTest invoice archive\n%%EOF');
      const uploaded = await uploadIntake('Rechnung-Club.pdf','application/pdf',ownerToken,archiveEndpoint+'/files',{},content);
      assert.equal(uploaded.status,201);
      const item = await uploaded.json();
      assert.equal(item.documentArchivePath,'documents/invoices');
      assert.deepEqual(item.file.business,{kind:'INVOICE',revision:0,stueberl:false,kontor:false,suggested:true});
      const originalId = item.file.id as string;
      const endpoint = archiveEndpoint + '/files/' + originalId + '/business';
      const originalUrl = '/api/system/explorer/workspace/files/' + originalId + '/download';
      const selection = {kind:'INVOICE',revision:0,stueberl:true,kontor:false};
      await status(endpoint,404,otherToken,'POST',selection);
      await status(endpoint,400,ownerToken,'POST',{...selection,ownerAccountId:otherOwner.id});
      const general = await grantArchiveFolderAccess(owner.id,personal.id,{granteeAccountId:viewer.id,preset:'read'});
      assert.equal((await folderFiles(personal.id,viewerToken)).some(file=>file.id===originalId),false);
      await status(originalUrl,404,viewerToken);
      const {createModuleArchiveRuntime} = await import('../apps/backend/dist/core/archive/module-archive-runtime.js');
      const {runWithVerifiedRequestIdentity} = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
      const port = createModuleArchiveRuntime('app.kontorapp',prisma);
      const reviewer = {accountId:viewer.id,loginName:viewer.loginName,personId:viewer.personId,memberId:null,type:'MEMBER' as const,
        roles:[],permissions:['module.app-stueberlapp.expense-reviewer'],allowedApps:['app.stueberlapp'],credentialRevision:0};
      const readGranted = () => runWithVerifiedRequestIdentity(reviewer,()=>port.readSharedDocument!({target:'stueberl',documentId:originalId}));
      const itemsGranted = () => runWithVerifiedRequestIdentity(reviewer,()=>port.listSharedDocuments!({target:'stueberl'}));
      const snapshot = await storageSnapshot(), beforeRelease = await archiveRows();
      assert.equal((await itemsGranted()).documents.length,0);
      await assert.rejects(readGranted(),{statusCode:404});
      await status(endpoint,200,ownerToken,'POST',selection);
      await status(endpoint,409,ownerToken,'POST',selection);
      assert.deepEqual((await itemsGranted()).documents.map(row=>row.id),[originalId]);
      const shared = await readGranted();
      assert.deepEqual(shared.data,content);
      assert.equal(shared.fileName,'Rechnung-Club.pdf');
      await status(originalUrl,404,viewerToken);
      await assert.rejects(runWithVerifiedRequestIdentity(reviewer,()=>port.authorizeFile(originalId)),{statusCode:404});
      await status(endpoint,200,ownerToken,'POST',{...selection,revision:1,stueberl:false,kind:'CONTRACT'});
      await assert.rejects(readGranted(),{statusCode:404});
      assert.equal((await itemsGranted()).documents.length,0);
      assert.deepEqual((await walkProjection('documents/contracts')).files.map(file=>file.id),[originalId]);
      assert.deepEqual(Buffer.from(await (await request(originalUrl,ownerToken)).arrayBuffer()),content);
      assert.deepEqual(await archiveRows(),beforeRelease);
      assert.deepEqual(await storageSnapshot(),snapshot);
      // Verify an ordinary authenticated upload with the real storage, identity, registry and HTTP routes.
      const recognition = archiveEndpoint+'/recognition';
      assert.deepEqual(await (await request(recognition,ownerToken)).json(),{ok:true,available:false});
      const docVersion = 'bonni.document-classification/v1';
      const helperStage = moduleServicesRegistry.stage('addon.bonni-helfer', {
        key:'addon.bonni-helfer',dependsOn:['core.module-services'],
        metadata:{moduleServices:{provides:[{id:'documentClassification',version:docVersion,operations:['classify']}]}}
      });
      helperStage.runtime.register('documentClassification',{version:docVersion,async invoke(operation,input,context){
        context.assertActive();
        assert.equal(context.sourceModule,'core.document-archive');
        assert.equal(context.actorAccountId,owner.id);
        assert.equal(operation,'classify');
        assert.deepEqual(input,{pages:[3285]});
        return {kind:'TILL',reason:'clear'};
      }});
      helperStage.activate();
      try {
        assert.deepEqual(await (await request(recognition,ownerToken)).json(),{ok:true,available:true});
        await status(recognition+'?owner=bob',400,ownerToken);
        const upload = await uploadIntake('IMG_0101.pdf','application/pdf',ownerToken,archiveEndpoint+'/files',{},
          Buffer.from('%PDF-1.6\nSynthetic neutral upload\n%%EOF'));
        assert.equal(upload.status,201);
        const {file}=await upload.json();
        const analyze = archiveEndpoint+'/files/'+file.id+'/recognition';
        const features={revision:0,pages:[3285]};
        const stored=await storageSnapshot();
        await status(analyze,404,viewerToken,'POST',features);
        await status(analyze,400,ownerToken,'POST',{...features,kontor:true});
        await status(analyze,400,ownerToken,'POST',{...features,text:'no free text'});
        const classified=await request(analyze,ownerToken,'POST',features);
        assert.equal(classified.status,200);
        assert.equal(classified.headers.get('cache-control'),'no-store');
        assert.deepEqual(await classified.json(),{ok:true,outcome:'classified',documentArchivePath:'documents/receipts',
          business:{kind:'TILL',revision:1,source:'helper',stueberl:false,kontor:false}});
        await status(analyze,409,ownerToken,'POST',features);
        assert.deepEqual((await walkProjection('documents/receipts')).files.map(f=>f.id),[file.id]);
        assert.equal((await itemsGranted()).documents.length,0);
        await status('/api/system/explorer/workspace/files/'+file.id+'/download',404,viewerToken);
        assert.deepEqual(await storageSnapshot(),stored);
        checks.push('document-archive-helper-personal-classification-private-original-no-auto-grant');
      } finally {helperStage.dispose();}
      assert.deepEqual(await (await request(recognition,ownerToken)).json(),{ok:true,available:false});
      await prisma.archiveFolderGrant.delete({where:{id:general.grant.id}});
      await prisma.$transaction(tx=>erasePersonalDocumentArchiveMemberships(tx,[owner.id]));
      checks.push('document-archive-real-http-encrypted-original-personal-visibility-role-grant-revocation-reclassification');

    } finally {
      try { await prisma.systemSetting.deleteMany({ where: { OR: [...scope.OR, ...membershipScope.OR] } }); }
      finally {
        forgetPersonalDataMasterKeyForShutdown();
        if (previousKeyRoots === undefined) delete process.env[PERSONAL_DATA_MASTER_KEY_ALLOWED_ROOTS_ENV];
        else process.env[PERSONAL_DATA_MASTER_KEY_ALLOWED_ROOTS_ENV] = previousKeyRoots;
        if (fixtureKeyDirectory) await rm(fixtureKeyDirectory, { recursive: true, force: true });
      }
    }
  }
  // A read compares only the current primary personal account. No plaintext in persistence.
  {
    const number="K482A732468",other="R482A732468";
    const hash=(value:string)=>createHash("sha256").update("bonni.works.field5.v1\0"+value).digest("hex");
    const path=(id:string)=>"/api/system/user/"+id+"/driving-license";
    const own=path("me")+"/compare", endpoint=path(member.id), value={digest:hash(number)};
    const register={action:"register",...value,originalChecked:true,revision:null,personId:member.personId};
    async function compare(input:string,result:string){
      const response=await request(own,memberToken,"POST",{digest:hash(input)});
      assert.equal(response.status,200);assert.deepEqual(await response.json(),{status:result});
    }
    await compare(number,"missing");
    await status(endpoint,403,memberToken,"POST",register);
    await status(endpoint,403,managerToken,"POST",register);
    await status(endpoint,400,adminToken,"POST",{...register,originalChecked:false});
    await status(endpoint,400,adminToken,"POST",{...register,digest:number});
    await status(own,400,memberToken,"POST",{...value,accountId:reader.id});
    const assignment=await request(endpoint,adminToken,"POST",register);
    assert.equal(assignment.status,200);
    const saved=await assignment.json();
    assert.equal(saved.personId,member.personId);assert.ok(saved.revision);
    const stored=await prisma.drivingLicenseBinding.findUniqueOrThrow({where:{accountId:member.id}});
    assert.ok(!JSON.stringify(stored).includes(number)&&stored.comparator!==value.digest);
    await compare(number,"matched");await compare(other,"mismatch");
    await status(path(reader.id),409,adminToken,"POST",{...register,personId:reader.personId});
    await status(endpoint,409,adminToken,"POST",{...register,digest:hash(other)});
    await status(endpoint,200,adminToken,"POST",{...register,digest:hash(other),revision:saved.revision});
    await compare(number,"mismatch");await compare(other,"matched");
    const current=await (await request(endpoint,adminToken)).json();
    assert.deepEqual(Object.keys(current).sort(),["personId","revision"]);
    await status(endpoint,409,adminToken,"POST",{action:"remove",...saved});
    await status(endpoint,200,adminToken,"POST",{action:"remove",...current});
    await compare(other,"missing");
    checks.push("works-full-field-five-personal-match","works-registration-replacement-duplicates-removal");
  }
  await status('/api/system/user', 200, managerToken);
  const newMember = { loginName: 'review-created-member', displayName: 'Synthetic managed member', password };
  await status('/api/system/user', 201, managerToken, 'POST', newMember);
  checks.push('user-manager-can-create-unprivileged-member');
  const variantManager = await actor('review-variant-manager', ['AUTH_USERS_WRITE']);
  const variantToken = await login(variantManager.loginName);
  await status('/api/system/user', 201, variantToken, 'POST', { createAccount: false, displayName: 'Synthetic permission spelling' });
  checks.push('permission-spelling-consistent-between-route-and-service');
  const escalated = { ...newMember, loginName: 'review-forbidden-admin', moduleAccess: [
    { kind: 'control-center', moduleKey: 'control-center', moduleName: 'Control Center', permissions: ['Administrator'] },
  ] };
  await status('/api/system/user', 403, managerToken, 'POST', escalated);
  assert.equal(await prisma.account.count({ where: { loginName: escalated.loginName } }), 0);
  checks.push('user-manager-cannot-create-admin-or-leave-partial-account');
  await status('/api/system/user', 201, adminToken, 'POST', { ...escalated, loginName: 'review-approved-admin' });
  const approvedAdmin = await prisma.account.findUniqueOrThrow({ where: { loginName: 'review-approved-admin' }, include: { roles: { include: { role: true } } } });
  assert.equal(approvedAdmin.type, 'ADMIN');
  assert.ok(approvedAdmin.roles.some((entry: { role: { key: string } }) => entry.role.key === 'admin'));
  checks.push('administrator-can-assign-admin-profile');
  const mutations = await import('../apps/backend/dist/platform/auth/users/users.mutations.service.js');
  for (const work of [
    () => mutations.updateLocalMemberProfile(member.id, { displayName: 'Unauthorized' }, { accountId: manager.id }),
    () => mutations.updateLocalMemberAccess(member.id, { password: 'Unauthorized!2026' }, { accountId: manager.id }),
    () => mutations.deleteLocalMemberAccount(member.id, { accountId: manager.id }),
  ]) await assert.rejects(work, { code: 'USER_ACCESS_MANAGEMENT_FORBIDDEN', status: 403 });
  checks.push('service-boundary-rejects-account-management-without-admin');
  await status(`/api/system/user/${member.id}/access`, 403, managerToken, 'PATCH', { password: 'Unexpected!Replacement2026' });
  await status(`/api/system/user/${member.id}`, 403, managerToken, 'PATCH', { isActive: false });
  await status(`/api/system/user/${member.id}`, 403, managerToken, 'DELETE');
  checks.push('user-manager-cannot-change-access-profile-or-delete-accounts');
  for (const path of ['/api/system/settings', '/api/system/security/overview', '/api/system/backup',
    '/api/system/integrations/jitsi', '/api/system/integrations/web/drupal', '/api/system/integrations/web/typo3', '/api/system/integrations/matrix']) {
    await status(path, 401);
    await status(path, 403, memberToken);
    await status(path, 403, managerToken);
    await status(path, 200, adminToken);
  }
  checks.push('admin-surfaces-and-integration-configs-reject-members-and-managers');
  await status('/api/system/modules', 401);
  await status('/api/system/modules', 200, memberToken);
  for (const action of ['install', 'activate', 'deactivate', 'uninstall']) {
    await status(`/api/system/modules/packages/app.synthetic/${action}`, 403, memberToken, 'POST', {});
  }
  await status('/api/system/modules/packages/app.synthetic', 403, memberToken, 'DELETE');
  checks.push('module-catalog-readable-to-members-lifecycle-restricted-to-admin');
  await status('/api/contacts', 403, memberToken);
  await status('/api/contacts', 200, readerToken);
  await status('/api/contacts/groups', 403, readerToken, 'POST', { name: 'Forbidden write' });
  checks.push('contact-read-permission-does-not-grant-write');
  await Promise.all(Array.from({ length: 6 }, () => Promise.all([
    status('/api/contacts', 200, readerToken), status('/api/contacts', 403, memberToken), status('/api/system/settings', 200, adminToken),
  ])));
  checks.push('parallel-requests-keep-identities-and-permissions-isolated');
  // The token stays the same: authorization must follow the current database grant.
  await prisma.rolePermission.deleteMany({ where: { roleId: reader.roleId } });
  await status('/api/contacts', 403, readerToken);
  checks.push('permission-revocation-effective-with-existing-token');
  await prisma.account.update({ where: { id: member.id }, data: { isActive: false } });
  await status('/api/auth/me', 401, memberToken);
  await prisma.account.update({ where: { id: manager.id }, data: { credentialRevision: { increment: 1 } } });
  await status('/api/system/user', 401, managerToken);
  checks.push('disabled-account-and-credential-revision-revoke-existing-access');
  const service = await actor('review-service', ['*'], 'SERVICE');
  const serviceLogin = await request('/api/auth/login', '', 'POST', { login: service.loginName, password });
  assert.ok([401, 403, 409].includes(serviceLogin.status), `SERVICE login: ${serviceLogin.status}`);
  checks.push('service-account-cannot-use-interactive-login');
  const terminal = await actor('review-terminal', ['*'], 'TERMINAL');
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: 'admin' } });
  await prisma.accountRole.create({ data: { accountId: terminal.id, roleId: adminRole.id } });
  await status('/api/auth/login', 403, '', 'POST', { login: terminal.loginName, password });
  checks.push('terminal-does-not-inherit-admin-or-wildcard-without-declared-technical-profile');
  await status('/api/system/integrations/jitsi', 428, adminToken, 'PUT', { enabled: true, serverUrl: 'https://jitsi.example.invalid', appId: 'review', secret: 'Synthetic!NotARealSecret' });
  await status('/api/system/integrations/web/drupal', 428, adminToken, 'PUT', {});
  await status('/api/system/integrations/matrix', 428, adminToken, 'PUT', {});
  await status('/api/system/integrations/matrix/command', 428, adminToken, 'POST', { action: 'install' });
  checks.push('integration-configuration-mutations-require-admin-elevation');
  const jitsi = await import('../apps/backend/dist/core/video-conferencing/jitsi-settings.js');
  const admin = await prisma.account.findUniqueOrThrow({ where: { loginName: 'admin' } });
  const jitsiSecret = 'Synthetic!Jitsi-HMAC-Secret-2026-For-Disposable-Tests';
  await jitsi.updateJitsiSettings({ enabled: true, serverUrl: 'https://jitsi.example.invalid', appId: 'review-core', secret: jitsiSecret }, admin.id);
  const encrypted = await prisma.systemSetting.findUniqueOrThrow({ where: { key: 'integration.jitsi.secretEncrypted' } });
  assert.ok(String(encrypted.value).startsWith('jitsi1.'));
  assert.ok(!String(encrypted.value).includes(jitsiSecret));
  const publicJitsi = await (await request('/api/system/integrations/jitsi', adminToken)).text();
  assert.ok(!publicJitsi.includes(jitsiSecret));
  assert.ok(!publicJitsi.includes(String(encrypted.value)));
  const joined = await jitsi.createModuleVideoConferenceRuntime('app.review-one').issueJoin({ roomId: 'room-12345', userId: 'synthetic-person', displayName: 'Synthetic Person' });
  const [header, payload, signature] = joined.token.split('.');
  assert.ok(header && payload && signature);
  assert.equal(signature, createHmac('sha256', jitsiSecret).update(`${header}.${payload}`).digest('base64url'));
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(claims.room, 'app-review-one-room-12345');
  assert.equal(claims.context.user.moderator, false);
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  const otherModule = await jitsi.createModuleVideoConferenceRuntime('app.review-two').issueJoin({ roomId: 'room-12345', userId: 'synthetic-person', displayName: 'Synthetic Person' });
  assert.notEqual(otherModule.roomName, joined.roomName);
  await assert.rejects(jitsi.createModuleVideoConferenceRuntime('app.review-one').issueJoin({ roomId: '../other-room', userId: 'synthetic-person', displayName: 'Synthetic Person' }), /VIDEO_CONFERENCE_ROOM_ID_INVALID/);
  await assert.rejects(jitsi.updateJitsiSettings({ serverUrl: 'http://jitsi.example.invalid' }, admin.id), /JITSI_SERVER_HTTPS_REQUIRED/);
  checks.push('jitsi-secret-encrypted-and-never-returned-by-configuration-api');
  checks.push('jitsi-jwt-signature-validated-and-rooms-separated-by-module');
  const webBridge = await import('../apps/backend/dist/core/web-bridge/service.js');
  const bridgeConfig = { enabled: true, baseUrl: 'https://cms.example.invalid', siteId: 'review-site',
    secret: '0123456789abcdef'.repeat(4), webEnabled: true, shopEnabled: false, autoSync: false, pollSeconds: 60 };
  await webBridge.updateWebBridgeConfig('drupal', bridgeConfig, admin.id);
  const publicBridge = JSON.stringify(await webBridge.getWebBridgeStatus('drupal'));
  assert.ok(!publicBridge.includes(bridgeConfig.secret));
  assert.ok(!publicBridge.includes('secretCipher'));
  const savedBridge = await prisma.systemSetting.findUniqueOrThrow({ where: { key: 'integration.webBridge.drupal.config' } });
  assert.ok(!JSON.stringify(savedBridge.value).includes(bridgeConfig.secret));
  checks.push('web-bridge-configuration-persists-with-encrypted-secret');
  // Force the audit insert to fail after setting writes. Both operations must roll back.
  const { getDataDomainConnectionString } = await import('../apps/backend/dist/core/database/data-domain-routing.js');
  const fixtureUrl = new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL!);
  fixtureUrl.pathname = new URL(getDataDomainConnectionString('core', 'normal', fixtureUrl.href)).pathname;
  const fixturePool = new pg.Pool({ connectionString: fixtureUrl.href });
  await fixturePool.query(`CREATE FUNCTION core.review_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."accountId" = 'synthetic-reject-audit' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
  await fixturePool.query(`CREATE TRIGGER review_reject_audit BEFORE INSERT ON core."AuditLog" FOR EACH ROW EXECUTE FUNCTION core.review_reject_audit()`);
  try {
    const before = await jitsi.getJitsiPublicSettings();
    await assert.rejects(jitsi.updateJitsiSettings({ serverUrl: 'https://rollback.example.invalid' }, 'synthetic-reject-audit'));
    assert.deepEqual(await jitsi.getJitsiPublicSettings(), before);
    await assert.rejects(webBridge.updateWebBridgeConfig('drupal', { ...bridgeConfig, siteId: 'review-rollback' }, 'synthetic-reject-audit'));
    const after = await prisma.systemSetting.findUniqueOrThrow({ where: { key: savedBridge.key } });
    assert.deepEqual(after.value, savedBridge.value);
  } finally {
    await fixturePool.query('DROP TRIGGER review_reject_audit ON core."AuditLog"');
    await fixturePool.query('DROP FUNCTION core.review_reject_audit()');
    await fixturePool.end();
  }
  checks.push('integration-config-and-audit-write-rollback-atomically-on-failure');
  // The actual HTTP listener is not involved in this outbound transport fixture.
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input, init) => {
      assert.equal(String(input), 'https://jitsi.example.invalid/external_api.js');
      assert.equal(init?.redirect, 'manual');
      return new Response('synthetic-api', { headers: { 'content-type': 'application/javascript' } });
    }) as typeof fetch;
    assert.equal((await jitsi.testJitsiConnection()).ok, true);
    globalThis.fetch = (async () => new Response('', { status: 302, headers: { location: 'https://other.invalid' } })) as typeof fetch;
    assert.equal((await jitsi.testJitsiConnection()).ok, false);
  } finally { globalThis.fetch = originalFetch; }
  checks.push('jitsi-connection-probe-accepts-script-and-rejects-redirect');
  const { createModuleDomainMessageRuntime } = await import('../apps/backend/dist/core/domain-messages/domain-message-runtime.js');
  const source = createModuleDomainMessageRuntime('app.hocketapp', prisma, { retryBackoffMs: 3_600_000 });
  const destination = createModuleDomainMessageRuntime('app.kontorapp', prisma, { retryBackoffMs: 3_600_000 });
  const protocol = 'bonni.finance.kontor.hocket-settlement.released/v1';
  try {
    destination.subscribe(protocol, async message => {
      if (message.payload.mode === 'reject') throw Object.assign(new Error('SYNTHETIC_REJECT'), { statusCode: 422, code: 'SYNTHETIC_REJECT' });
      if (message.payload.mode === 'retry') throw new Error('SYNTHETIC_TRANSIENT_FAILURE');
      return { targetRecordId: 'synthetic-target', result: { accepted: true } };
    });
    for (const [mode, expectedStatus] of [['deliver', 'DELIVERED'], ['reject', 'REJECTED'], ['retry', 'FAILED']] as const) {
      const input = { protocol, payload: { mode }, idempotencyKey: `review-${mode}` };
      const published = await source.publish(input);
      let row = await prisma.domainMessage.findUniqueOrThrow({ where: { id: published.id } });
      const deadline = Date.now() + 10_000;
      while (['PENDING', 'DELIVERING'].includes(row.status) && Date.now() < deadline) {
        await new Promise(accept => setTimeout(accept, 30));
        row = await prisma.domainMessage.findUniqueOrThrow({ where: { id: published.id } });
      }
      assert.equal(row.status, expectedStatus, JSON.stringify(row));
      assert.equal(await prisma.domainMessageAttempt.count({ where: { messageId: row.id } }), 1);
      if (mode === 'retry') assert.ok(row.payloadCiphertext);
      else assert.equal(row.payloadCiphertext, null);
      if (mode === 'deliver') assert.equal((await source.publish(input)).id, published.id);
    }
    await assert.rejects(destination.publish({ protocol, payload: {}, idempotencyKey: 'review-forbidden-direction' }), /DOMAIN_MESSAGE_PROTOCOL_PUBLISH_DENIED/);
  } finally { destination.dispose(); source.dispose(); }
  checks.push('app-domain-message-delivery-rejection-and-retry-state-persist-atomically');
  checks.push('app-domain-messages-enforce-direction-and-idempotent-delivery');
  // Exact historical DEV2 client only recognizes the old -x-DEV version syntax.
  // Keep the fixture unchanged and prove the stable release is rejected safely;
  // current Core metadata/capabilities are checked in full-core.integration.ts.
  const releaseInfo = await (await request('/api/core')).json();
  assert.deepEqual({ product: releaseInfo.product, branch: releaseInfo.branch, version: releaseInfo.version,
    framework: releaseInfo.framework, httpAdapter: releaseInfo.httpAdapter },
  { product: 'Bonni Core', branch: 'x', version: '0.1.24', framework: 'NestJS', httpAdapter: 'Fastify' });
  const handshake = await new CoreXClient(origin).inspect();
  assert.equal(handshake.reachable, true, JSON.stringify(handshake));
  assert.equal(handshake.protocolCompatible, false, JSON.stringify(handshake));
  assert.equal(handshake.versionTested, false);
  assert.equal(handshake.operationalReady, false);
  assert.equal(handshake.code, 'CORE_RESPONSE_INVALID');
  assert.deepEqual(handshake.missingCapabilities, ['database', 'identity', 'people', 'module-manager', 'hub']);
  checks.push('historical-stueberl-dev2-client-rejects-stable-release-version-without-claiming-app-readiness');
  const redundant = database.getDatabaseTargetPrismaClient('redundant', 'core');
  let transactionCalls = 0;
  await prisma.$transaction(async transaction => {
    transactionCalls++;
    await transaction.systemSetting.create({ data: { key: 'synthetic.mirrored.transaction', value: { retained: true } } });
    await transaction.person.create({ data: { id: 'synthetic-mirrored-person', displayName: 'Synthetic mirrored person' } });
  });
  assert.equal(transactionCalls, 1);
  assert.deepEqual(await redundant.systemSetting.findUnique({ where: { key: 'synthetic.mirrored.transaction' } }),
    await prisma.systemSetting.findUnique({ where: { key: 'synthetic.mirrored.transaction' } }));
  assert.ok(await redundant.person.findUnique({ where: { id: 'synthetic-mirrored-person' } }));
  await assert.rejects(prisma.$transaction(async transaction => {
    await transaction.person.create({ data: { id: 'synthetic-rolled-back-person', displayName: 'Aborted person' } });
    throw new Error('SYNTHETIC_ROLLBACK');
  }), /SYNTHETIC_ROLLBACK/);
  assert.equal(await redundant.person.count({ where: { id: 'synthetic-rolled-back-person' } }), 0);
  assert.equal(await prisma.person.count({ where: { id: 'synthetic-rolled-back-person' } }), 0);
  checks.push('real-prisma-callback-runs-once-and-replicates-related-records-atomically');
  checks.push('real-prisma-rollback-keeps-both-databases-unchanged');
  const privacy = database.getDatabaseTargetPrismaClient('normal', 'privacy');
  await assert.rejects(privacy.$queryRawUnsafe('SELECT count(*) FROM core_mirror.change'));
  checks.push('private-domain-cannot-read-core-replication-journal');
  const controlUrl = new URL(fixtureUrl.href); controlUrl.pathname = '/postgres';
  const control = new pg.Client({ connectionString: controlUrl.href });
  await control.connect();
  const databaseName = decodeURIComponent(fixtureUrl.pathname.slice(1));
  await database.disconnectDatabaseTarget('normal');
  const disable = await control.query<{ sql: string }>(`SELECT format('ALTER DATABASE %I ALLOW_CONNECTIONS false',$1::text) AS sql`, [databaseName]);
  const enable = await control.query<{ sql: string }>(`SELECT format('ALTER DATABASE %I ALLOW_CONNECTIONS true',$1::text) AS sql`, [databaseName]);
  let outageCallbackCalls = 0;
  try {
    await control.query(disable.rows[0]!.sql);
    await assert.rejects(prisma.account.findUnique({ where: { loginName: newMember.loginName } }));
    await assert.rejects(prisma.$transaction(async () => { outageCallbackCalls++; }));
    assert.equal(outageCallbackCalls, 0);
    assert.ok(await redundant.account.findUnique({ where: { loginName: newMember.loginName } }));
  } finally { await control.query(enable.rows[0]!.sql); await control.end(); }
  assert.equal((await database.flushDatabaseMirror('core')).error, null);
  checks.push('primary-outage-does-not-run-callback-on-backup-or-silently-fall-back');
  const primaryAccount = await prisma.account.findUniqueOrThrow({ where: { loginName: newMember.loginName } });
  const redundantAccount = await redundant.account.findUnique({ where: { loginName: newMember.loginName } });
  const redundancyDiagnostic = { mode: database.getDatabaseRoutingStatus().mode, operation: 'member-created-in-transaction',
    primaryPresent: Boolean(primaryAccount), redundantPresent: Boolean(redundantAccount),
    consistent: primaryAccount.id === redundantAccount?.id };
  await writeFile(join(root, 'docs/verification/rights-integrations-result.json'), JSON.stringify({ checks, stueberlHandshake: handshake,
    redundancyDiagnostic, mirror: database.getDatabaseMirrorStatus(), externalSystemsContacted: false }, null, 2) + '\n');
  assert.equal(redundancyDiagnostic.consistent, true, JSON.stringify(database.getDatabaseMirrorStatus()));
  console.info(`${checks.length} authorization and integration checks passed.`);
} finally {
  await app.close(); await database.disconnectPrismaClients();
}
