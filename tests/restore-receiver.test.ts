import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { requireRestoreReceiver } from '../apps/backend/dist/system/routes/control-api/backup/restore-receiver.service.js';

test('local receiver binds the live Supervisor instance and rechecks readiness after the health response', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-restore-receiver-'));
  const old = { product: process.env.BONNI_PRODUCT_ROOT, runner: process.env.BONNI_UPDATE_RUNNER_STATE_ROOT };
  process.env.BONNI_PRODUCT_ROOT = directory; process.env.BONNI_UPDATE_RUNNER_STATE_ROOT = path.join(directory, 'docker-outbox');
  t.after(async () => { for (const [key, value] of [['BONNI_PRODUCT_ROOT', old.product], ['BONNI_UPDATE_RUNNER_STATE_ROOT', old.runner]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } await rm(directory, { recursive: true, force: true }); });
  const instance = 'live-supervisor-instance-0001', capability = { protocol: 'bonni.restore-host/v1', ready: true, profileSha256: 'a'.repeat(64), physicalKeys: ['main-core'], backupRootSha256: 'b'.repeat(64) };
  const file = path.join(directory, 'SYSTEM', '.bonni-source-update', 'control-center', 'heartbeat.json'); await mkdir(path.dirname(file), { recursive: true });
  let healthInstance = instance, closeDuringHealth = false;
  const server = createServer(async (_request, response) => {
    if (closeDuringHealth) await heartbeat(false);
    response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ schemaVersion: 'bonni.local-source-update-monitor/v1', supervisorInstanceId: healthInstance, restore: capability }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  async function heartbeat(ready = true) { await writeFile(file, JSON.stringify({ available: true, state: 'idle', instanceId: instance, updatedAt: new Date().toISOString(), monitor: { available: true, origin }, restore: { ...capability, ready } })); }
  await heartbeat(); assert.equal((await requireRestoreReceiver()).mode, 'local-source');
  healthInstance = 'different-supervisor-instance'; await assert.rejects(requireRestoreReceiver(), { code: 'RESTORE_RECEIVER_UNAVAILABLE' });
  healthInstance = instance; closeDuringHealth = true; await heartbeat(); await assert.rejects(requireRestoreReceiver(), { code: 'RESTORE_RECEIVER_UNAVAILABLE' });
});

test('Docker receiver accepts only a fresh bounded Runner capability with usable unique physical keys', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-restore-docker-capability-'));
  const old = { product: process.env.BONNI_PRODUCT_ROOT, runner: process.env.BONNI_UPDATE_RUNNER_STATE_ROOT };
  process.env.BONNI_PRODUCT_ROOT = directory; process.env.BONNI_UPDATE_RUNNER_STATE_ROOT = path.join(directory, 'docker-outbox');
  t.after(async () => { for (const [key, value] of [['BONNI_PRODUCT_ROOT', old.product], ['BONNI_UPDATE_RUNNER_STATE_ROOT', old.runner]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } await rm(directory, { recursive: true, force: true }); });
  const file = path.join(process.env.BONNI_UPDATE_RUNNER_STATE_ROOT, 'restore-capability.json'); await mkdir(path.dirname(file));
  const record = { schemaVersion: 1, mode: 'docker', updatedAt: new Date().toISOString(), restore: { protocol: 'bonni.restore-host/v1', ready: true, profileSha256: 'c'.repeat(64), physicalKeys: ['main-core'], backupRootSha256: 'd'.repeat(64) } };
  const save = (value: unknown) => writeFile(file, JSON.stringify(value));
  await assert.rejects(requireRestoreReceiver(), { code: 'RESTORE_RECEIVER_UNAVAILABLE' });
  await save(record); assert.equal((await requireRestoreReceiver()).mode, 'docker');
  await save({ ...record, updatedAt: new Date(Date.now() - 60_000).toISOString() }); await assert.rejects(requireRestoreReceiver(), { code: 'RESTORE_RECEIVER_UNAVAILABLE' });
  for (const keys of [['main-core', 'main-core'], ['unsafe.key'], ['a'.repeat(64)]]) { await save({ ...record, restore: { ...record.restore, physicalKeys: keys } }); await assert.rejects(requireRestoreReceiver(), { code: 'RESTORE_RECEIVER_UNAVAILABLE' }); }
  if (process.platform !== 'win32') { const target = file + '.original'; await writeFile(target, JSON.stringify(record)); await rm(file); await symlink(target, file); await assert.rejects(requireRestoreReceiver(), { code: 'RESTORE_RECEIVER_UNAVAILABLE' }); }
});
