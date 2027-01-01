import { lstatSync, mkdirSync, openSync, closeSync, writeFileSync, fsyncSync } from 'node:fs';
import path from 'node:path';
import { resolvePersistentStorageRoot } from '../storage/persistent-storage-root.mjs';

const configuration = ['BONNI_CAPTURE_HOST_SOCKET', 'BONNI_CAPTURE_HOST_TOKEN_FILE', 'BONNI_CAPTURE_CORE_CALLBACK_SOCKET', 'BONNI_CAPTURE_CORE_CALLBACK_TOKEN_FILE'];
function marker(options = {}) {
  return path.join(options.storageRoot || resolvePersistentStorageRoot({ environment: options.environment || process.env }), 'system', 'native-capture-present');
}
/** Durable presence is deliberately sticky across Core/provider restarts and
 * configuration removal. Only a future verified external-writer drain protocol
 * may replace this gate. A missing socket is not proof that writers stopped. */
export function nativeCaptureRequiresQuiescence(options = {}) {
  const environment = options.environment || process.env;
  if (configuration.some(name => Boolean(environment[name]))) return true;
  // Probe both supported implicit legacy locations without requiring a new
  // canonical storage choice for installations that never configured Capture.
  const files = options.storageRoot || environment.BONNI_STORAGE_ROOT ? [marker(options)]
    : [path.join(process.cwd(), 'system', 'native-capture-present'), path.join(process.cwd(), 'storage', 'system', 'native-capture-present')];
  for (const file of files) {
    try { lstatSync(file); return true; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  return false;
}
export function assertNativeCaptureOperationSafe(operation, options = {}) {
  if (!nativeCaptureRequiresQuiescence(options)) return;
  throw Object.assign(new Error('Native Capture requires a verified external-writer drain before this operation.'), {
    code: 'CAPTURE_EXTERNAL_QUIESCENCE_REQUIRED', statusCode: 423, operation,
  });
}
export function recordNativeCapturePresence(options = {}) {
  const file = marker(options);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const directory = lstatSync(path.dirname(file));
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('CAPTURE_NATIVE_PRESENCE_DIRECTORY_UNSAFE');
  let descriptor;
  try {
    descriptor = openSync(file, 'wx', 0o600);
    writeFileSync(descriptor, 'bonni.capture.external-writer/v1\n');
    fsyncSync(descriptor);
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { if (descriptor !== undefined) closeSync(descriptor); }
  const parent = openSync(path.dirname(file), 'r');
  try { fsyncSync(parent); } finally { closeSync(parent); }
}
