import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getProductRoot } from '../../../boot/run-system/run-system.paths.js';
import { systemBackupsRoot } from '../backup/backup.service.js';
import { getLocalSourceSupervisorStatus, type LocalSourceSupervisorBinding } from './local-source-inbox.service.js';

function unavailable(code = 'EMERGENCY_ROLLBACK_RUNTIME_UNAVAILABLE', statusCode = 503) {
  return Object.assign(new Error(code), { code, statusCode });
}

async function assertWritableDirectory(directory: string) {
  // Use only existing, real directories owned by this installation. A rescue
  // request must not create an alternate inbox when the host mount is absent.
  const resolved = path.resolve(directory);
  if (await fs.realpath(resolved) !== resolved) throw unavailable();
  const stat = await fs.lstat(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw unavailable();
  const probe = path.join(resolved, `.emergency-rollback-probe-${process.pid}-${randomBytes(12).toString('hex')}`);
  const handle = await fs.open(probe, 'wx', 0o600);
  try { await handle.sync(); } finally { await handle.close(); await fs.unlink(probe); }
}

async function assertBackupDestinationWritable() {
  let directory = path.resolve(systemBackupsRoot());
  // Backup service may create its fixed system/backups suffix; validate the
  // nearest existing ancestor rather than requiring a previous backup.
  for (let depth = 0; depth < 8; depth += 1) {
    const stat = await fs.lstat(directory).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (stat) return assertWritableDirectory(directory);
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw unavailable();
}

/**
 * Support only the existing Local-Source supervisor. Docker's read-only rescue
 * image has neither this writable control area nor this receiver. This is a
 * program rollback preflight, not a database-restore or writer-stop receipt.
 */
export async function assertEmergencyRollbackRuntime(expected?: LocalSourceSupervisorBinding): Promise<LocalSourceSupervisorBinding> {
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production'
    || String(process.env.BONNI_LOCAL_SOURCE_UPDATES || 'true').toLowerCase() === 'false'
    || process.env.BONNI_DEPLOYMENT_MODE === 'unraid-single-container') throw unavailable();
  try {
    const runner = await getLocalSourceSupervisorStatus();
    if (!runner.available || !runner.instanceId || !runner.monitor.available || !runner.monitor.origin) throw unavailable();
    const binding = { instanceId: runner.instanceId, monitorOrigin: runner.monitor.origin };
    if (expected && (expected.instanceId !== binding.instanceId || expected.monitorOrigin !== binding.monitorOrigin)) {
      throw unavailable('EMERGENCY_ROLLBACK_SUPERVISOR_CHANGED', 409);
    }
    const response = await fetch(`${binding.monitorOrigin}/health`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(1_500),
      headers: { Origin: binding.monitorOrigin, Accept: 'application/json' },
    });
    if (!response.ok || Number(response.headers.get('content-length') || 0) > 4_096) throw unavailable();
    const reader = response.body?.getReader();
    if (!reader) throw unavailable();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 4_096) throw unavailable();
        chunks.push(chunk.value);
      }
    } finally { await reader.cancel().catch(() => undefined); }
    const health = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    if (health.schemaVersion !== 'bonni.local-source-update-monitor/v1' || health.ok !== true
      || health.role !== 'installation-server' || health.state !== 'ready'
      || health.supervisorInstanceId !== binding.instanceId) throw unavailable();
    // Re-read after the network roundtrip: the durable heartbeat must still be
    // fresh and identify the same receiver before we touch its private inbox.
    const current = await getLocalSourceSupervisorStatus();
    if (!current.available || !current.monitor.available || current.instanceId !== binding.instanceId
      || current.monitor.origin !== binding.monitorOrigin) throw unavailable('EMERGENCY_ROLLBACK_SUPERVISOR_CHANGED', 409);
    const root = path.join(getProductRoot(), 'SYSTEM', '.bonni-source-update');
    await assertWritableDirectory(root);
    await assertWritableDirectory(path.join(root, 'control-center'));
    await assertWritableDirectory(path.join(getProductRoot(), 'UPDATE', 'inbox'));
    await assertBackupDestinationWritable();
    return binding;
  } catch (error) {
    if ((error as { code?: string })?.code?.startsWith('EMERGENCY_ROLLBACK_')) throw error;
    throw unavailable();
  }
}
