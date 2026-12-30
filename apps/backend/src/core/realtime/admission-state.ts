import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, realpathSync,
  mkdirSync, writeFileSync, renameSync, fsyncSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const listeners = new Set<() => void>();
export function onBarRealtimeAdmissionRevoked(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

export function appRealtimeAdmissionFiles(productRoot: string, runInstallRoot = '') {
  return [...new Set([path.join(runInstallRoot || path.join(productRoot, 'RUN_INSTALL'), 'state', 'app-realtime-admission.json'),
    '/run/bonni-restore/app-realtime-admission.json'])];
}
/** Fixed finite records. Never follow a link or accept a partly replaced file. */
export function readRealtimeBytes(file: string, optional = true): Buffer | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = fstatSync(fd), named = lstatSync(file), parent = lstatSync(path.dirname(file));
    if (!before.isFile() || before.nlink !== 1 || before.size < 2 || before.size > 65536 || before.mode & 0o022
      || named.ino !== before.ino || named.dev !== before.dev || parent.isSymbolicLink() || parent.mode & 0o022
      || realpathSync(path.dirname(file)) !== path.resolve(path.dirname(file))
      || typeof process.getuid === 'function' && before.uid !== 0 && before.uid !== process.getuid()) throw Error('REALTIME_ADMISSION_FILE_UNSAFE');
    const bytes = readFileSync(fd), after = fstatSync(fd), current = lstatSync(file);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs
      || current.ino !== before.ino || current.dev !== before.dev || bytes.length !== before.size) throw Error('REALTIME_ADMISSION_FILE_CHANGED');
    return bytes;
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}
export function readRealtimeRecord(file: string, optional = true): Record<string, unknown> | null {
  const bytes = readRealtimeBytes(file, optional);
  if (!bytes) return null;
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('REALTIME_ADMISSION_FILE_INVALID');
  return value as Record<string, unknown>;
}
export function writeRealtimeRecord(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const parent = lstatSync(path.dirname(file));
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.mode & 0o022 || realpathSync(path.dirname(file)) !== path.resolve(path.dirname(file))) throw Error('REALTIME_ADMISSION_FILE_UNSAFE');
  const temporary = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try { writeFileSync(fd, JSON.stringify(value) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, file);
  if (process.platform !== 'win32') { const directory = openSync(path.dirname(file), constants.O_RDONLY); try { fsyncSync(directory); } finally { closeSync(directory); } }
}
export function revokeBarRealtimeAdmission(options: { productRoot: string; runInstallRoot?: string; stateRoot: string; reason: string }) {
  const ids = appRealtimeAdmissionFiles(options.productRoot, options.runInstallRoot).map(file => readRealtimeRecord(file))
    .filter((record): record is Record<string, unknown> => !!record).map(record => {
      if (typeof record.operationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(record.operationId)) throw Error('REALTIME_ADMISSION_FILE_INVALID');
      return record.operationId;
    });
  if (ids.length) writeRealtimeRecord(path.join(options.stateRoot, 'system', 'app-realtime-revoked.json'), {
    schema: 'bonni.app-realtime-revocation/v1', operationIds: [...new Set(ids)], reason: options.reason, revokedAt: new Date().toISOString(),
  });
  for (const listener of listeners) listener();
}
