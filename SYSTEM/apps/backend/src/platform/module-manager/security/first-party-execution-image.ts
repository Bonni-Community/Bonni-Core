import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, readdir, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isModulePackageRelativePath } from '../module-entry-containment.js';
import { packageInventoryDigest } from '../external-runtime/package-snapshot.js';
import { allocateModuleImage, assertModuleImagePreparationOpen, disposeFirstPartyModuleImageRoots } from './module-image-root.js';
import { getVerifiedModuleExecutionBinding, type ModuleExecutionAuthorization } from './module-execution-policy.js';

export type FirstPartyExecutionImage = Readonly<{
  packageRoot: string; root: string; moduleKey: string; version: string; sourcePath: string; treeSha256: string;
  entryPath: string | null; resolveFile(relative: string): string;
}>;
// Separate FP budgets permit genuine Prisma native engines above 16 MiB.
const MAX_FILES = 10_000, MAX_FILE_BYTES = 512 * 1024 * 1024, MAX_IMAGE_BYTES = 1024 * 1024 * 1024;
const MAX_PROCESS_BYTES = 2 * 1024 * 1024 * 1024, MAX_IMAGES = 64;
const images = new Map<string, Promise<FirstPartyExecutionImage>>();
let issuedImages = new WeakSet<object>();
let retainedBytes = 0;
const fail = (code = 'MODULE_FIRST_PARTY_IMAGE_INVALID'): never => { throw Object.assign(new Error(code), { code, statusCode: 503 }); };
export function assertFirstPartyExecutionImage(image: FirstPartyExecutionImage): void {
  if (!image || typeof image !== 'object' || !issuedImages.has(image)) fail('MODULE_FIRST_PARTY_IMAGE_REQUIRED');
}
async function copyImage(authorization: ModuleExecutionAuthorization, binding: { coreRoot: string; sourcePath: string }, bytes: number) {
  const source = await realpath(authorization.packageRoot);
  if (source !== path.resolve(authorization.packageRoot) || (await lstat(authorization.packageRoot)).isSymbolicLink()) fail();
  const sourcePath = binding.sourcePath.startsWith('./') ? binding.sourcePath.slice(2) : binding.sourcePath;
  if (!isModulePackageRelativePath(sourcePath) || ['backend', 'node_modules'].includes(sourcePath.split('/')[0]!)) fail();
  const lease = await allocateModuleImage('first-party', bytes), base = lease.root;
  const packageRoot = path.join(base, sourcePath), names = new Set(authorization.files.map(file => file.path));
  try {
    await mkdir(packageRoot, { recursive: true, mode: 0o700 });
    for (const file of authorization.files) {
      let candidate = source;
      const parts = file.path.split('/');
      for (const [index, part] of parts.entries()) {
        candidate = path.join(candidate, part); const state = await lstat(candidate);
        if (state.isSymbolicLink() || (index < parts.length - 1 ? !state.isDirectory() : !state.isFile() || state.nlink !== 1)) fail();
      }
      const target = path.join(packageRoot, file.path);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const input = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await input.stat();
        if (!before.isFile() || before.nlink !== 1 || before.size !== file.sizeBytes) fail();
        const output = await open(target, 'wx', 0o400);
        try {
          const hash = createHash('sha256'), buffer = Buffer.alloc(Math.min(64 * 1024, Math.max(1, file.sizeBytes)));
          let offset = 0;
          while (offset < file.sizeBytes) {
            const read = await input.read(buffer, 0, Math.min(buffer.length, file.sizeBytes - offset), offset);
            if (!read.bytesRead) fail();
            const chunk = buffer.subarray(0, read.bytesRead); hash.update(chunk);
            let written = 0;
            while (written < chunk.length) {
              const next = await output.write(chunk, written, chunk.length - written, offset + written);
              if (!next.bytesWritten) fail(); written += next.bytesWritten;
            }
            offset += read.bytesRead;
          }
          const extra = await input.read(buffer, 0, 1, file.sizeBytes);
          const after = await input.stat(), named = await lstat(candidate);
          if (extra.bytesRead || hash.digest('hex') !== file.sha256 || before.size !== after.size
            || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || named.isSymbolicLink()
            || named.ino !== after.ino || named.dev !== after.dev || await realpath(candidate) !== candidate) fail();
        } finally { await output.close(); }
      } finally { await input.close(); }
    }
    // Verifier-owned aliases only, outside the link-free package payload.
    for (const [name, relative] of [['node_modules', 'node_modules'], ['backend', 'apps/backend']] as const) {
      const target = path.join(binding.coreRoot, relative), state = await lstat(target);
      if (!state.isDirectory() || state.isSymbolicLink() || await realpath(target) !== target) fail();
      await symlink(target, path.join(base, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
    async function freeze(directory: string) {
      for (const entry of await readdir(directory, { withFileTypes: true })) if (entry.isDirectory()) await freeze(path.join(directory, entry.name));
      await chmod(directory, 0o500);
    }
    await freeze(base);
    const resolveFile = (relative: string) => {
      const normalized = relative.startsWith('./') ? relative.slice(2) : relative;
      if (!isModulePackageRelativePath(normalized) || !names.has(normalized)) return fail();
      return path.join(packageRoot, normalized);
    };
    const image = Object.freeze({ packageRoot, root: packageRoot, moduleKey: authorization.moduleKey, version: authorization.version,
      sourcePath: binding.sourcePath, treeSha256: authorization.treeSha256,
      entryPath: authorization.backendEntry ? resolveFile(authorization.backendEntry) : null, resolveFile });
    issuedImages.add(image); return image;
  } catch (error) {
    try { lease.finish(); await lease.dispose(); }
    catch (cleanupError) {
      // Failed deletion retains its lease and budget until process end.
      throw Object.assign(new Error('MODULE_FIRST_PARTY_IMAGE_CLEANUP_UNCONFIRMED', {
        cause: { error, cleanupError, privateRoot: base },
      }), { code: 'MODULE_FIRST_PARTY_IMAGE_CLEANUP_UNCONFIRMED' });
    }
    throw error;
  } finally { lease.finish(); }
}

/** Process-lifetime retention: Prisma constructors and ESM modules may lazily
 * resolve engines/sidecars after router deactivation. No per-route unlink. */
export function prepareFirstPartyExecutionImage(authorization: ModuleExecutionAuthorization): Promise<FirstPartyExecutionImage> {
  assertModuleImagePreparationOpen();
  const binding = getVerifiedModuleExecutionBinding(authorization);
  if (authorization.execution !== 'first-party') fail('MODULE_FIRST_PARTY_IMAGE_REQUIRED');
  const key = [binding.coreRoot, authorization.moduleKey, authorization.version, binding.sourcePath, authorization.treeSha256].join('\0');
  const existing = images.get(key); if (existing) return existing;
  if (!authorization.files.length || authorization.files.length > MAX_FILES) fail();
  const names = new Set<string>(); let total = 0;
  for (const file of authorization.files) {
    if (!isModulePackageRelativePath(file.path) || file.path.startsWith('./') || names.has(file.path) || !Number.isSafeInteger(file.sizeBytes)
      || file.sizeBytes < 0 || file.sizeBytes > MAX_FILE_BYTES || !/^[a-f0-9]{64}$/.test(file.sha256)
      || (total += file.sizeBytes) > MAX_IMAGE_BYTES) fail();
    names.add(file.path);
  }
  if (packageInventoryDigest(authorization.files) !== authorization.treeSha256) fail();
  if (images.size >= MAX_IMAGES || retainedBytes + total > MAX_PROCESS_BYTES) fail('MODULE_FIRST_PARTY_IMAGE_CAPACITY');
  retainedBytes += total;
  const pending = copyImage(authorization, binding, total).catch(error => {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'MODULE_FIRST_PARTY_IMAGE_CLEANUP_UNCONFIRMED')) {
      images.delete(key); retainedBytes -= total;
    }
    throw error;
  });
  images.set(key, pending); return pending;
}

/** Call after admission is sealed and every module reader has drained. Lazy
 * Prisma/ESM references retain their immutable image until this final boundary. */
export async function disposeFirstPartyExecutionImages(): Promise<void> {
  await Promise.allSettled([...images.values()]);
  await disposeFirstPartyModuleImageRoots();
  images.clear(); retainedBytes = 0; issuedImages = new WeakSet<object>();
}
