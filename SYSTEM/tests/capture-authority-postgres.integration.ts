import assert from 'node:assert/strict';
import { test } from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createCaptureProcessingAuthority } from '../apps/backend/dist/core/module-services/processing-authority-runtime.js';
import { createProcessingAuthorityStore } from '../apps/backend/dist/core/module-services/capture-native-bridge-policy.js';
import { createModuleServicesRegistry } from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import { runWithVerifiedRequestIdentity, getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance, type RequestIdentity, type RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import { captureInputDigest } from '@bonni/capture-sdk';

test('real PostgreSQL stores opaque grants and fresh Core account/session/role/tenant changes revoke them', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'capture-authority-pg-'));
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => {
      const selected = (probe.address() as { port: number }).port; probe.close(() => resolve(selected));
    });
  });
  const password = randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'authority_test', password, port, persistent: false,
    autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  let disconnect: (() => Promise<void>) | undefined;
  t.after(async () => { await disconnect?.(); await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true }); });
  // TCP only for this disposable fixture. Production callback transport stays Unix-only.
  try { await postgres.initialise(); await postgres.start(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Execution environment forbids the PostgreSQL fixture process/listener.'); return; }
    throw error;
  }
  await postgres.createDatabase('authority');
  const url = `postgresql://authority_test:${password}@127.0.0.1:${port}/authority?schema=core`;
  process.env.MASTER_KEY = 'synthetic-capture-authority-master-key'; process.env.DATABASE_URL = url; process.env.SERVER_DATABASE_URL = url;
  process.env.BONNI_STORAGE_ROOT = path.join(directory, 'storage'); process.env.BONNI_RUNTIME_STATE_ROOT = path.join(directory, 'runtime');
  const status = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], {
      cwd: path.resolve('apps/backend'), env: process.env, stdio: 'ignore',
    }); child.once('error', reject); child.once('close', resolve);
  });
  assert.equal(status, 0, 'Disposable PostgreSQL Core schema bootstrap failed.');
  const { getServerPrismaClient, disconnectPrismaClients } = await import('../apps/backend/dist/core/database/prisma.js');
  const { reloadVerifiedRequestSession, currentUserMiddleware } = await import('../apps/backend/dist/platform/auth/middleware/current-user.middleware.js');
  disconnect = disconnectPrismaClients;
  const db = getServerPrismaClient('core');
  await db.authProvider.create({ data: { id: 'local', key: 'local', name: 'Synthetic local', type: 'LOCAL' } });
  await db.account.create({ data: { id: 'alice', loginName: 'alice', type: 'MEMBER', authProviderId: 'local', credentialRevision: 1 } });
  await db.permission.create({ data: { id: 'capture-manager', key: 'module.app-kontorapp.manager', label: 'Synthetic capture test' } });
  await db.role.create({ data: { id: 'kontor-manager', key: 'access:app:app-kontorapp:manager', label: 'Synthetic manager' } });
  await db.accountRole.create({ data: { accountId: 'alice', roleId: 'kontor-manager' } });
  await db.rolePermission.create({ data: { roleId: 'kontor-manager', permissionId: 'capture-manager' } });
  const {coreTokenService} = await import('../apps/backend/dist/platform/auth/token/core-token.service.js');
  const token = coreTokenService.issueToken({accountId:'alice',loginName:'alice',sessionId:'session-synthetic',credentialRevision:1});
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await db.session.create({ data: { id: 'session-synthetic', accountId: 'alice', credentialRevision: 1, tokenHash } });
  await db.systemSetting.create({ data: { key: 'system.instance.organizationId', value: 'org:synthetic' } });
  await db.systemSetting.create({ data: { key: 'system.instance.tenantId', value: 'tenant:synthetic' } });
  let session!: RequestSessionAssurance, actor!: RequestIdentity;
  await currentUserMiddleware({headers:{authorization:'Bearer '+token},user:{accountId:'admin',permissions:['*']}},
    {status() { throw Error('Unexpected auth error'); }}, () => { session = getVerifiedRequestSessionAssurance()!; actor = getVerifiedRequestIdentity()!; });
  assert.ok(session); assert.equal(session.tokenHash,tokenHash);
  assert.equal(session.expiresAt,new Date(coreTokenService.verifyToken(token).exp*1000).toISOString());
  assert.equal(actor.accountId,'alice');
  assert.deepEqual(await reloadVerifiedRequestSession(session), actor);
  assert.deepEqual(actor.allowedApps, ['app.kontorapp']); assert.deepEqual(actor.permissions, ['module.app-kontorapp.manager']);
  const store = createProcessingAuthorityStore(db);
  const authority = createCaptureProcessingAuthority({ socketPath: '/run/bonni/capture.sock', token: 'h'.repeat(48) }, {
    store, reloadSession: reloadVerifiedRequestSession, assertAvailable: async () => {},
    async readInstance() {
      const values = new Map((await db.systemSetting.findMany({ where: { key: { startsWith: 'system.instance.' } } })).map(row => [row.key, row.value]));
      return { organizationId: values.get('system.instance.organizationId') as string, tenantId: values.get('system.instance.tenantId') as string };
    }, readPublicWeb: async () => { throw Error('unused'); }, invokeModuleService: async () => { throw Error('unused'); },
  }); authority.activate();
  const registry = createModuleServicesRegistry(), offer = { id: 'capture', version: 'bonni.capture/v1', operations: ['features'] };
  const provider = registry.stage('addon.capture', { key: 'addon.capture', dependsOn: ['core.module-services'], metadata: { moduleServices: { provides: [offer] } } });
  const origin = { callId: randomUUID(), service: 'capture', version: offer.version, operation: 'features', inputDigest: captureInputDigest({}) };
  provider.runtime.register('capture', { version: offer.version, invoke: async (_operation, _input, context) => authority.runtime.capture(origin, context) }); provider.activate();
  const caller = registry.stage('app.kontorapp', { key: 'app.kontorapp', dependsOn: ['core.module-services'], permissions: { requires: ['module.app-kontorapp.manager'] },
    metadata: { moduleServices: { consumes: [{ ...offer, provider: 'addon.capture', permission: 'module.app-kontorapp.manager' }] } } }); caller.activate();
  const reference = await runWithVerifiedRequestIdentity(actor, () => caller.runtime.invoke('addon.capture', 'capture', offer.version, 'features', {}), session);
  assert.equal((await db.systemSetting.findMany({ where: { key: { startsWith: 'capture-authority:v1:' } } })).length, 1);
  assert.ok(await store.read(reference.id));
  const request = { schema: 'bonni.capture.authorize/v1', ...origin, reference, stage: 'commit' };
  assert.equal((await authority.authorize(request)).actorAccountId, 'alice');
  await db.rolePermission.deleteMany({ where: { roleId: 'kontor-manager' } }); await assert.rejects(authority.authorize(request), /PERMISSION_REVOKED/);
  await db.rolePermission.create({ data: { roleId: 'kontor-manager', permissionId: 'capture-manager' } });
  await db.session.update({ where: { id: session.sessionId }, data: { endedAt: new Date() } }); await assert.rejects(authority.authorize(request), /SESSION_REVOKED/);
  await db.session.update({ where: { id: session.sessionId }, data: { endedAt: null, tokenHash: 'b'.repeat(64) } }); await assert.rejects(authority.authorize(request), /SESSION_REVOKED/);
  await db.session.update({ where: { id: session.sessionId }, data: { tokenHash: session.tokenHash } });
  await db.account.update({ where: { id: 'alice' }, data: { isActive: false } }); await assert.rejects(authority.authorize(request), /SESSION_REVOKED/);
  await db.account.update({ where: { id: 'alice' }, data: { isActive: true, credentialRevision: 2 } }); await assert.rejects(authority.authorize(request), /SESSION_REVOKED/);
  await db.account.update({ where: { id: 'alice' }, data: { credentialRevision: 1 } });
  await db.systemSetting.update({ where: { key: 'system.instance.tenantId' }, data: { value: 'tenant:other' } }); await assert.rejects(authority.authorize(request), /TENANT_CHANGED/);
  await authority.runtime.release(reference); assert.equal(await store.read(reference.id), undefined); authority.dispose(); caller.dispose(); provider.dispose();
});
