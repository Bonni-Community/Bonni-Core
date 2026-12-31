import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { allocateModuleImage } from '../security/module-image-root.js';
import { isModulePackageRelativePath } from '../module-entry-containment.js';

export type VerifiedPackageFile = Readonly<{ path: string; sizeBytes: number; sha256: string }>;
export type IsolatedPackageSnapshot = Readonly<{ root: string; entry: string; treeSha256: string; dispose(): Promise<void> }>;
const MAX_FILES = 10_000, MAX_FILE_BYTES = 16 * 1024 * 1024, MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const fail = (): never => { throw Object.assign(new Error('MODULE_ISOLATED_SNAPSHOT_INVALID'), { code: 'MODULE_ISOLATED_SNAPSHOT_INVALID' }); };
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

/** Same canonical public inventory used by the signed standalone package.
 * This digest is comparison data, never an authority to trust a package. */
export function packageInventoryDigest(files: readonly VerifiedPackageFile[]): string {
  return sha256('[' + [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
    .map(file => '{"path":' + JSON.stringify(file.path) + ',"sha256":' + JSON.stringify(file.sha256)
      + ',"sizeBytes":' + JSON.stringify(file.sizeBytes) + '}').join(',') + ']');
}
/** Call only with an inventory authenticated by the Core execution gate.
 * Foreign code sees this private frozen copy, never the mutable install tree.
 * No package file is evaluated, built, or imported while making the snapshot. */
export async function createIsolatedPackageSnapshot(input: {
  packageRoot: string; entry: string; treeSha256: string; files: readonly VerifiedPackageFile[];
}): Promise<IsolatedPackageSnapshot> {
  const source = await realpath(input.packageRoot);
  if (source !== path.resolve(input.packageRoot) || (await lstat(input.packageRoot)).isSymbolicLink()) fail();
  const entry = input.entry.startsWith('./') ? input.entry.slice(2) : input.entry;
  if (!isModulePackageRelativePath(entry) || !Array.isArray(input.files) || input.files.length < 1 || input.files.length > MAX_FILES
    || !/^[a-f0-9]{64}$/.test(input.treeSha256)) fail();
  const names = new Set<string>(); let total = 0;
  for (const file of input.files) {
    if (!isModulePackageRelativePath(file.path) || file.path.startsWith('./') || names.has(file.path)
      || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 || file.sizeBytes > MAX_FILE_BYTES
      || !/^[a-f0-9]{64}$/.test(file.sha256) || (total += file.sizeBytes) > MAX_TOTAL_BYTES) fail();
    names.add(file.path);
  }
  if (!names.has(entry) || packageInventoryDigest(input.files) !== input.treeSha256) fail();
  const lease = await allocateModuleImage('external', total), root = lease.root;
  try {
    for (const file of input.files) {
      let candidate = source;
      const parts = file.path.split('/');
      for (const [index, part] of parts.entries()) {
        candidate = path.join(candidate, part);
        const state = await lstat(candidate);
        if (state.isSymbolicLink() || (index < parts.length - 1 ? !state.isDirectory() : !state.isFile() || state.nlink !== 1)) fail();
      }
      const handle = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let bytes: Buffer;
      try {
        const before = await handle.stat();
        if (!before.isFile() || before.nlink !== 1 || before.size !== file.sizeBytes) fail();
        // A mutable source can grow after fstat. Never let readFile allocate
        // beyond the authenticated budget while discovering that mutation.
        const bounded = Buffer.alloc(file.sizeBytes + 1);
        let length = 0;
        while (length < bounded.length) {
          const part = await handle.read(bounded, length, bounded.length - length, length);
          if (!part.bytesRead) break;
          length += part.bytesRead;
        }
        if (length !== file.sizeBytes) fail();
        bytes = bounded.subarray(0, length);
        const after = await handle.stat(), named = await lstat(candidate);
        if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256
          || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
          || named.isSymbolicLink() || named.ino !== after.ino || named.dev !== after.dev
          || await realpath(candidate) !== candidate) fail();
      } finally { await handle.close(); }
      const target = path.join(root, file.path);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes!, { flag: 'wx', mode: 0o400 });
    }
    async function freeze(directory: string) {
      for (const item of await readdir(directory, { withFileTypes: true })) {
        if (item.isDirectory()) await freeze(path.join(directory, item.name));
      }
      await chmod(directory, 0o500);
    }
    await freeze(root);
    let disposed = false, closing: Promise<void> | undefined;
    return Object.freeze({ root, entry, treeSha256: input.treeSha256, dispose(): Promise<void> {
      if (disposed) return Promise.resolve();
      return closing ??= lease.dispose().then(() => { disposed = true; }).finally(() => { closing = undefined; });
    } });
  } catch (error) {
    lease.finish();
    try { await lease.dispose(); }
    catch (cleanupError) { throw Object.assign(new Error('MODULE_ISOLATED_SNAPSHOT_CLEANUP_UNCONFIRMED', { cause: { error, cleanupError } }),
      { code: 'MODULE_ISOLATED_SNAPSHOT_CLEANUP_UNCONFIRMED' }); }
    throw error;
  } finally { lease.finish(); }
}
