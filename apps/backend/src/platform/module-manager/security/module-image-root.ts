import { chmod, lstat, mkdtemp, readdir, realpath, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type ModuleImageKind = 'first-party' | 'external';
export type ModuleImageLease = Readonly<{ root: string; finish(): void; dispose(): Promise<void> }>;
type Identity = { dev: number; ino: number; uid: number; gid: number };
type Record = { kind: ModuleImageKind; bytes: number; root?: string; identity?: Identity; pending: Promise<void>;
  finish(): void; disposing?: Promise<void> };
const limits = Object.freeze({ 'first-party': 2 * 1024 ** 3, external: 512 * 1024 ** 2 });
const failure = (code = 'MODULE_IMAGE_CLEANUP_UNCONFIRMED') => Object.assign(new Error(code), { code, statusCode: 503 });
const owned = (state: { uid: number; gid: number }) => (typeof process.geteuid !== 'function' || state.uid === process.geteuid())
  && (typeof process.getegid !== 'function' || state.gid === process.getegid());
const same = (state: Identity, expected: Identity) => state.dev === expected.dev && state.ino === expected.ino
  && state.uid === expected.uid && state.gid === expected.gid;
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

/** A store owns one fresh process lifetime directory. It never searches for or
 * removes roots left by another process, PID generation, or older deployment. */
export function createModuleImageStore(options: {
  configuredRoot?: string; fallbackDirectory?: string; removeRoot?: (root: string) => Promise<void>;
} = {}) {
  const records = new Set<Record>();
  const bytes = { 'first-party': 0, external: 0 };
  let sealed = false, initialization: Promise<string> | undefined, lifetimeRoot: string | undefined, identity: Identity | undefined;
  let disposing: Promise<void> | undefined;
  function assertOpen() { if (sealed) throw failure('MODULE_IMAGE_PREPARATION_CLOSED'); }
  async function checkDirectory(directory: string, privateMode = true) {
    const state = await lstat(directory);
    if (!state.isDirectory() || state.isSymbolicLink() || !owned(state) || await realpath(directory) !== directory
      || privateMode && process.platform !== 'win32' && (state.mode & 0o777) !== 0o700) throw failure('MODULE_IMAGE_ROOT_INVALID');
    return state;
  }
  function initialize() {
    return initialization ??= (async () => {
      let parent: string;
      if (options.configuredRoot !== undefined) {
        if (!path.isAbsolute(options.configuredRoot) || path.resolve(options.configuredRoot) !== options.configuredRoot) throw failure('MODULE_IMAGE_ROOT_INVALID');
        parent = options.configuredRoot; await checkDirectory(parent);
      } else {
        parent = await realpath(options.fallbackDirectory ?? tmpdir());
        if (!(await lstat(parent)).isDirectory()) throw failure('MODULE_IMAGE_ROOT_INVALID');
      }
      lifetimeRoot = await mkdtemp(path.join(parent, options.configuredRoot === undefined ? 'bonni-module-images-' : 'process-'));
      await chmod(lifetimeRoot, 0o700); identity = await checkDirectory(lifetimeRoot);
      return lifetimeRoot;
    })();
  }
  async function checkLifetime() {
    if (!lifetimeRoot || !identity || !same(await checkDirectory(lifetimeRoot), identity)) throw failure();
    return lifetimeRoot;
  }
  async function removeOwned(record: Record) {
    if (!record.root) return;
    const parent = await checkLifetime();
    if (path.dirname(record.root) !== parent || !record.identity) throw failure();
    let state;
    try { state = await lstat(record.root); } catch (error) { if (absent(error)) return; throw error; }
    if (!state.isDirectory() || state.isSymbolicLink() || !same(state, record.identity) || !owned(state)
      || await realpath(record.root) !== record.root) throw failure();
    async function writable(directory: string) {
      const current = await lstat(directory);
      if (!current.isDirectory() || current.isSymbolicLink() || !owned(current)) throw failure();
      await chmod(directory, 0o700);
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        // First-party images contain verifier-owned dependency aliases. Never
        // follow those links when making our own private directories writable.
        if (entry.isDirectory()) await writable(path.join(directory, entry.name));
      }
    }
    await writable(record.root);
    await (options.removeRoot ?? (root => rm(root, { recursive: true, force: true })))(record.root);
    try { await lstat(record.root); } catch (error) { if (absent(error)) return; throw error; }
    throw failure();
  }
  function remove(record: Record) {
    if (!records.has(record)) return Promise.resolve();
    if (record.disposing) return record.disposing;
    const operation = (async () => {
      await record.pending; await removeOwned(record);
      records.delete(record); bytes[record.kind] -= record.bytes;
    })();
    record.disposing = operation;
    // Failed removal stays charged and retryable; never declare missing proof
    // to be successful cleanup merely because the removal call resolved.
    void operation.catch(() => { if (record.disposing === operation) delete record.disposing; });
    return operation;
  }
  function allocate(kind: ModuleImageKind, size: number): Promise<ModuleImageLease> {
    assertOpen();
    if (!Object.hasOwn(limits, kind) || !Number.isSafeInteger(size) || size < 0 || bytes[kind] + size > limits[kind]) throw failure('MODULE_IMAGE_CAPACITY');
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const record: Record = { kind, bytes: size, pending, finish };
    // Reserve synchronously before mkdir/copy can yield, including empty files.
    records.add(record); bytes[kind] += size;
    return (async () => {
      try {
        const parent = await initialize(); await checkLifetime();
        record.root = await mkdtemp(path.join(parent, kind === 'external' ? 'addon-' : 'first-party-'));
        await chmod(record.root, 0o700); record.identity = await checkDirectory(record.root);
        return Object.freeze({ root: record.root, finish, dispose: () => remove(record) });
      } catch (error) {
        finish();
        // An unknown created root is retained rather than deleting an unproved
        // identity. An initialization error before creation has no disk lease.
        await remove(record); throw error;
      }
    })();
  }
  function seal() { sealed = true; return Promise.all([...records].map(record => record.pending)).then(() => undefined); }
  async function disposeKind(kind: ModuleImageKind) {
    if (!sealed) throw failure('MODULE_IMAGE_PREPARATION_OPEN');
    const results = await Promise.allSettled([...records].filter(record => record.kind === kind).map(remove));
    if (results.some(result => result.status === 'rejected')) throw failure();
  }
  function dispose() {
    if (!sealed) return Promise.reject(failure('MODULE_IMAGE_PREPARATION_OPEN'));
    if (disposing) return disposing;
    const operation = (async () => {
      const results = await Promise.allSettled([...records].map(remove));
      if (results.some(result => result.status === 'rejected') || records.size) throw failure();
      if (initialization) { await initialization; const root = await checkLifetime(); await rmdir(root); lifetimeRoot = undefined; identity = undefined; }
    })();
    disposing = operation;
    void operation.catch(() => { if (disposing === operation) disposing = undefined; });
    return operation;
  }
  return Object.freeze({ allocate, assertOpen, seal, disposeKind, dispose,
    status: () => Object.freeze({ sealed, firstPartyBytes: bytes['first-party'], externalBytes: bytes.external,
      allocations: records.size, root: lifetimeRoot }) });
}
let store: ReturnType<typeof createModuleImageStore> | undefined;
const currentStore = () => store ??= createModuleImageStore(process.env.BONNI_MODULE_IMAGE_ROOT === undefined ? {} : { configuredRoot: process.env.BONNI_MODULE_IMAGE_ROOT });
export function allocateModuleImage(kind: ModuleImageKind, bytes: number): Promise<ModuleImageLease> { return currentStore().allocate(kind, bytes); }
export function assertModuleImagePreparationOpen(): void { currentStore().assertOpen(); }
export function sealModuleImagePreparation(): Promise<void> { return currentStore().seal(); }
export function disposeFirstPartyModuleImageRoots(): Promise<void> { return currentStore().disposeKind('first-party'); }
export async function disposeModuleImageLifetime(): Promise<void> {
  const current = currentStore();
  if (!current.status().sealed) throw failure('MODULE_IMAGE_PREPARATION_OPEN');
  const { drainAllAddonSandboxes } = await import('../external-runtime/linux-sandbox.js');
  await drainAllAddonSandboxes(); await current.dispose();
}
