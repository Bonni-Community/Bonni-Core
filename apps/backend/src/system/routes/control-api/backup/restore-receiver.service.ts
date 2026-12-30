import fs from 'node:fs/promises';
import path from 'node:path';
import { getLocalSourceSupervisorStatus } from '../update-center/local-source-inbox.service.js';

export type RestoreReceiver = { mode: 'local-source' | 'docker'; profileSha256: string; physicalKeys: string[]; backupRootSha256: string };
export const DOCKER_RESTORE_REQUEST_ROOT = '/run/bonni-restore/requests';
function unavailable(): never { throw Object.assign(new Error('RESTORE_RECEIVER_UNAVAILABLE'), { code: 'RESTORE_RECEIVER_UNAVAILABLE', statusCode: 503 }); }
function capability(value: unknown): value is { protocol: string; ready: true; profileSha256: string; physicalKeys: string[]; backupRootSha256: string } {
  const record = value as Record<string, unknown> | null;
  return Boolean(record && record.protocol === 'bonni.restore-host/v1' && record.ready === true
    && typeof record.profileSha256 === 'string' && /^[a-f0-9]{64}$/u.test(record.profileSha256)
    && typeof record.backupRootSha256 === 'string' && /^[a-f0-9]{64}$/u.test(record.backupRootSha256)
    && Array.isArray(record.physicalKeys) && record.physicalKeys.length > 0 && record.physicalKeys.length <= 128
    && new Set(record.physicalKeys).size === record.physicalKeys.length
    && record.physicalKeys.every(key => typeof key === 'string' && /^[a-z][a-z0-9_-]{0,62}$/u.test(key)));
}
/** Public capability only: the backend never reads a maintenance URL/profile. */
export async function requireRestoreReceiver(): Promise<RestoreReceiver> {
  const local = await getLocalSourceSupervisorStatus();
  if (local.available && local.instanceId && local.monitor.available && local.monitor.origin && capability(local.restore)) {
    const response = await fetch(local.monitor.origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(1_500),
      headers: { Origin: local.monitor.origin, Accept: 'application/json' } }).catch(() => null);
    if (!response?.ok || Number(response.headers.get('content-length') || 0) > 16_384) return unavailable();
    const reader = response.body?.getReader(); if (!reader) return unavailable(); const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.byteLength; if (size > 16_384) return unavailable(); chunks.push(chunk.value); } }
    finally { await reader.cancel().catch(() => undefined); }
    let health: Record<string, unknown>; try { health = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return unavailable(); }
    const current = await getLocalSourceSupervisorStatus();
    if (health.schemaVersion !== 'bonni.local-source-update-monitor/v1' || health.supervisorInstanceId !== local.instanceId
      || !capability(health.restore) || health.restore.profileSha256 !== local.restore.profileSha256
      || !current.available || current.instanceId !== local.instanceId || current.monitor.origin !== local.monitor.origin
      || !capability(current.restore) || current.restore.profileSha256 !== health.restore.profileSha256) return unavailable();
    return { mode: 'local-source', profileSha256: health.restore.profileSha256, physicalKeys: health.restore.physicalKeys, backupRootSha256: health.restore.backupRootSha256 };
  }
  // Only the existing immutable Runner outbox can advertise the Docker
  // receiver; a caller-selected URL or request marker is never consulted.
  const root = path.resolve(process.env.BONNI_UPDATE_RUNNER_STATE_ROOT || '/run/bonni-update/ipc');
  const file = path.join(root, 'restore-capability.json');
  const info = await fs.lstat(file).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size < 2 || info.size > 16_384) return unavailable();
  let record: Record<string, unknown>; try { record = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return unavailable(); }
  const age = Date.now() - Date.parse(String(record.updatedAt || ''));
  if (record.schemaVersion !== 1 || record.mode !== 'docker' || !Number.isFinite(age) || age < -5_000 || age > 15_000 || !capability(record.restore)) return unavailable();
  return { mode: 'docker', profileSha256: record.restore.profileSha256, physicalKeys: record.restore.physicalKeys, backupRootSha256: record.restore.backupRootSha256 };
}
