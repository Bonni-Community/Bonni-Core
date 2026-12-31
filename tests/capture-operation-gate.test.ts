import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertNativeCaptureOperationSafe, nativeCaptureRequiresQuiescence, recordNativeCapturePresence } from '../apps/backend/scripts/backup/native-capture-operation-gate.mjs';
const { createCutoverSnapshot, restoreCutoverSnapshot } = await import(new URL('../apps/backend/scripts/backup/update-cutover-snapshot-lib.mjs', import.meta.url).href);

const blocked = (error: unknown) => (error as {code?:string;statusCode?:number})?.code === 'CAPTURE_EXTERNAL_QUIESCENCE_REQUIRED' && (error as {statusCode?:number}).statusCode === 423;
test('native external-writer gate preserves legacy operations and is sticky after native configuration disappears', async t => {
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'capture-gate-')); t.after(() => rm(storageRoot, { recursive: true, force: true }));
  const options = { storageRoot, environment: {} };
  assert.equal(nativeCaptureRequiresQuiescence(options), false); assert.doesNotThrow(() => assertNativeCaptureOperationSafe('backup', options));
  assert.throws(() => assertNativeCaptureOperationSafe('backup', { ...options, environment: { BONNI_CAPTURE_HOST_SOCKET: '/run/bonni/capture.sock' } }), blocked);
  recordNativeCapturePresence(options); assert.equal((await stat(path.join(storageRoot, 'system/native-capture-present'))).mode & 0o777, 0o600);
  for (const operation of ['backup', 'snapshot', 'restore', 'route-change', 'full-sync']) assert.throws(() => assertNativeCaptureOperationSafe(operation, options), blocked);
});

test('actual backup, restore, full sync and route-changing entrypoints reject before work for configured native Capture', async t => {
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'capture-gated-entrypoints-')); t.after(() => rm(storageRoot, { recursive: true, force: true }));
  process.env.MASTER_KEY = 'synthetic-capture-gate-master-key'; process.env.DATABASE_URL = 'postgresql://synthetic@127.0.0.1:1/synthetic';
  process.env.BONNI_STORAGE_ROOT = storageRoot; process.env.BONNI_RUNTIME_STATE_ROOT = path.join(storageRoot, 'runtime');
  process.env.BONNI_CAPTURE_HOST_SOCKET = '/run/bonni/capture.sock';
  t.after(() => { delete process.env.BONNI_CAPTURE_HOST_SOCKET; });
  const backup = await import('../apps/backend/dist/system/routes/control-api/backup/backup.service.js');
  const routing = await import('../apps/backend/dist/core/database/database-routing.js');
  const sync = await import('../apps/backend/dist/system/routes/config/database-full-sync.service.js');
  await assert.rejects(backup.createSystemBackup(), blocked);
  await assert.rejects(backup.requestSystemRestore('synthetic', 'synthetic'), blocked);
  await assert.rejects(sync.runDatabaseFullSync({}), blocked);
  assert.throws(() => routing.beginDatabaseFullSync('normal', 'redundant'), blocked);
  await assert.rejects(routing.configureDatabaseRouting({ normalUrl: 'postgresql://synthetic@127.0.0.1:1/changed', persist: false }), blocked);
  await assert.rejects(createCutoverSnapshot({}), blocked); await assert.rejects(restoreCutoverSnapshot({}), blocked);
});

test('cutover child processes honor presence markers in explicit source and restore target mounts', async t => {
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'capture-cutover-gate-')); t.after(() => rm(storageRoot, {recursive:true,force:true}));
  recordNativeCapturePresence({storageRoot,environment:{}});
  await assert.rejects(createCutoverSnapshot({sourceStorage:storageRoot}),blocked);
  await assert.rejects(restoreCutoverSnapshot({targetStorage:storageRoot}),blocked);
});
