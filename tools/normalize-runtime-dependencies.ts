import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync,
  openSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeSync,
  type Stats,
} from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEPENDENCY_ROOTS = [
  'node_modules',
  'apps/api/node_modules',
  'apps/backend/node_modules',
  'apps/frontend/node_modules',
  'packages/contracts/node_modules',
  'packages/http/node_modules',
  'packages/sdk/node_modules',
] as const;
const CHUNK_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_TREE_NODES = 200_000;

function reject(message: string): never {
  throw new Error(`DEPENDENCY_NORMALIZATION: ${message}`);
}

function unchanged(before: Stats, after: Stats): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mode === after.mode && before.nlink === after.nlink
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

/** Missing optional trees are allowed; every existing ancestor must be real. */
function realDirectoryChain(directory: string, optional: boolean): boolean {
  const absolute = resolve(directory), prefix = parse(absolute).root;
  let current = prefix;
  for (const component of absolute.slice(prefix.length).split(sep).filter(Boolean)) {
    current = join(current, component);
    let value: Stats;
    try { value = lstatSync(current); } catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (!value.isDirectory() || value.isSymbolicLink()) reject(`A dependency ancestor is not a real directory: ${current}`);
  }
  return true;
}

function requireRegular(value: Stats, filename: string): void {
  if (!value.isFile() || !Number.isSafeInteger(value.size) || value.size < 0 || value.size > MAX_FILE_BYTES) {
    reject(`Unsupported dependency file: ${filename}`);
  }
}

function detachHardlink(filename: string, initial: Stats): void {
  realDirectoryChain(dirname(filename), false);
  if (realpathSync(dirname(filename)) !== dirname(filename)) reject('A dependency parent changed during preparation.');
  const temporary = join(dirname(filename), `.bonni-dependency-normalize-${process.pid}-${randomUUID()}.tmp`);
  let source: number | undefined;
  let destination: number | undefined;
  let temporaryExists = false;
  try {
    source = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = fstatSync(source);
    requireRegular(before, filename);
    if (!unchanged(initial, before) || before.nlink <= 1) reject('A dependency changed while opening.');
    destination = openSync(temporary,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), before.mode & 0o7777);
    temporaryExists = true;
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES), sourceHash = createHash('sha256');
    let offset = 0;
    while (offset < before.size) {
      const read = readSync(source, buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (read === 0) reject('A dependency was truncated while copying.');
      sourceHash.update(buffer.subarray(0, read));
      let written = 0;
      while (written < read) {
        const count = writeSync(destination, buffer, written, read - written, offset + written);
        if (count === 0) reject('A dependency copy could not make progress.');
        written += count;
      }
      offset += read;
    }
    fchmodSync(destination, before.mode & 0o7777);
    fsyncSync(destination);
    const copied = fstatSync(destination);
    if (!copied.isFile() || copied.nlink !== 1 || copied.size !== before.size
      || (copied.mode & 0o7777) !== (before.mode & 0o7777)) reject('Dependency copy metadata differs.');
    const destinationHash = createHash('sha256');
    offset = 0;
    while (offset < copied.size) {
      const read = readSync(destination, buffer, 0, Math.min(buffer.length, copied.size - offset), offset);
      if (read === 0) reject('A dependency copy was truncated while checking.');
      destinationHash.update(buffer.subarray(0, read));
      offset += read;
    }
    if (sourceHash.digest('hex') !== destinationHash.digest('hex')
      || !unchanged(copied, fstatSync(destination)) || !unchanged(copied, lstatSync(temporary))
      || !unchanged(before, fstatSync(source)) || !unchanged(before, lstatSync(filename))) {
      reject('A dependency changed during preparation.');
    }
    closeSync(destination);
    destination = undefined;
    closeSync(source);
    source = undefined;
    realDirectoryChain(dirname(filename), false);
    if (!unchanged(before, lstatSync(filename)) || !unchanged(copied, lstatSync(temporary))) {
      reject('A dependency changed before replacement.');
    }
    renameSync(temporary, filename);
    temporaryExists = false;
    const replaced = lstatSync(filename);
    if (!replaced.isFile() || replaced.nlink !== 1 || replaced.ino !== copied.ino || replaced.dev !== copied.dev
      || replaced.size !== copied.size || (replaced.mode & 0o7777) !== (copied.mode & 0o7777)) {
      reject('The detached dependency file could not be confirmed.');
    }
  } finally {
    if (destination !== undefined) closeSync(destination);
    if (source !== undefined) closeSync(source);
    if (temporaryExists) {
      try { unlinkSync(temporary); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
}

/** Build preparation only: preserve bytes/mode while removing npm-created hardlinks. */
export function normalizeRuntimeDependencyFiles(root: string): number {
  const absolute = resolve(root);
  realDirectoryChain(absolute, false);
  let normalized = 0, nodes = 0;
  const visit = (filename: string): void => {
    nodes += 1;
    if (nodes > MAX_TREE_NODES) reject('The dependency tree exceeds its entry limit.');
    const value = lstatSync(filename);
    if (value.isSymbolicLink()) return;
    if (value.isDirectory()) {
      for (const name of readdirSync(filename).sort()) visit(join(filename, name));
      const after = lstatSync(filename);
      if (!after.isDirectory() || after.isSymbolicLink() || after.dev !== value.dev || after.ino !== value.ino) {
        reject('A dependency directory changed during preparation.');
      }
    } else if (value.isFile()) {
      requireRegular(value, filename);
      if (value.nlink > 1) {
        detachHardlink(filename, value);
        normalized += 1;
      }
    } else {
      reject(`Special files are forbidden in dependency trees: ${filename}`);
    }
  };
  for (const [index, relative] of DEPENDENCY_ROOTS.entries()) {
    const directory = join(absolute, relative);
    if (realDirectoryChain(directory, index !== 0)) visit(directory);
  }
  return normalized;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) reject('Usage: node tools/normalize-runtime-dependencies.ts');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  console.log(`Runtime dependency files normalized: ${normalizeRuntimeDependencyFiles(root)}`);
}
