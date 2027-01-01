import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, open, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertAddonParentPolicy } from './parent-policy.js';
import { isModulePackageRelativePath } from '../module-entry-containment.js';

const execute = promisify(execFile);
export type AddonSandboxLimits = {
  heapMiB: number; addressSpaceMiB: number; dataMiB: number; cpuSeconds: number;
  fileSizeBytes: number; openFiles: number; processes: number; scratchBytes: number; wallTimeMs: number;
};
export type SandboxExit = { code: number | null; signal: NodeJS.Signals | null };
export type SpawnedSandbox = { child: ChildProcessWithoutNullStreams; closed: Promise<SandboxExit>; readonly namespacePid?: number; killTree(signal?: NodeJS.Signals): Promise<void> };
export type AddonSandboxOptions = { snapshotRoot: string; entry: string; bootstrapFile: string; limits?: Partial<AddonSandboxLimits> };
type TrackedSandbox = {
  lease: symbol; snapshotRoot: string; child?: ChildProcessWithoutNullStreams; closedObserved: boolean;
  namespacePid?: number; namespaceIdentity?: string | null; killTree?: (signal?: NodeJS.Signals) => Promise<void>;
  cancelled: boolean; setupSettled: boolean; unconfirmed: boolean; ready: Promise<void>; settle(): void;
};
const MAX_ACTIVE_ADDON_SANDBOXES = 2;
// Reservations, preflight processes and failed startups share the same hard
// Core-wide budget. No manifest may increase it or release an unproved slot.
const trackedAddonSandboxes = new Map<symbol, TrackedSandbox>();
function drainUnconfirmed(): Error & { code: string } {
  return Object.assign(new Error('MODULE_SANDBOX_DRAIN_UNCONFIRMED'), { code: 'MODULE_SANDBOX_DRAIN_UNCONFIRMED' });
}
function namespaceProcessIdentity(pid: number): string | null {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // comm can contain spaces/parentheses. Fields after its final ')' begin
    // with field3; starttime is field22 and changes when a PID is reused.
    const tail = raw.slice(raw.lastIndexOf(')') + 1).trim().split(/\s+/);
    const start = tail[19];
    if (!start || !/^\d+$/.test(start)) throw drainUnconfirmed();
    return start;
  } catch (error) {
    if (['ENOENT', 'ESRCH'].includes(String((error as NodeJS.ErrnoException).code))) return null;
    throw error;
  }
}
function namespaceEnded(record: TrackedSandbox): boolean {
  if (!record.child || record.child.pid === undefined) return true;
  if (!record.namespacePid) return false;
  if (record.namespaceIdentity === null) return true;
  const current = namespaceProcessIdentity(record.namespacePid);
  return current === null || record.namespaceIdentity !== undefined && current !== record.namespaceIdentity;
}
function reserveSandbox(snapshotRoot: string): TrackedSandbox {
  // close can arrive just before the kernel removes the namespace PID. Recheck
  // completed leases atomically before charging another slot; only the same
  // existing PID/starttime proof may release them.
  for (const record of trackedAddonSandboxes.values()) if (record.closedObserved) releaseClosedSandbox(record);
  if (trackedAddonSandboxes.size >= MAX_ACTIVE_ADDON_SANDBOXES) throw Object.assign(new Error('MODULE_SANDBOX_CAPACITY'), { code: 'MODULE_SANDBOX_CAPACITY', statusCode: 429 });
  let resolve!: () => void;
  const ready = new Promise<void>(done => { resolve = done; });
  const record: TrackedSandbox = { lease: Symbol(), snapshotRoot, closedObserved: false, cancelled: false,
    setupSettled: false, unconfirmed: false, ready, settle() { record.setupSettled = true; resolve(); } };
  trackedAddonSandboxes.set(record.lease, record);
  return record;
}
function releaseClosedSandbox(record: TrackedSandbox): boolean {
  if (!record.setupSettled || !record.closedObserved) return false;
  try { if (!namespaceEnded(record)) return false; }
  catch { return false; }
  trackedAddonSandboxes.delete(record.lease);
  return true;
}
async function drainTrackedSandboxes(snapshotRoot?: string): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const pending = () => [...trackedAddonSandboxes.values()].filter(record => snapshotRoot === undefined || record.snapshotRoot === snapshotRoot);
  const work = (async () => {
    for (;;) {
      const records = pending();
      if (!records.length) return;
      for (const record of records) record.cancelled = true;
      const results = await Promise.allSettled(records.map(async record => {
        await record.ready;
        if (releaseClosedSandbox(record)) return;
        if (!record.killTree) throw drainUnconfirmed();
        await record.killTree('SIGKILL');
        if (!releaseClosedSandbox(record)) throw drainUnconfirmed();
      }));
      if (results.some(result => result.status === 'rejected') && pending().length) throw drainUnconfirmed();
    }
  })();
  try {
    await Promise.race([work, new Promise<never>((_resolve, reject) => { deadline = setTimeout(() => reject(drainUnconfirmed()), 3000); })]);
    if (pending().length) throw drainUnconfirmed();
  } finally { if (deadline) clearTimeout(deadline); }
}
export function drainAddonSandboxRoot(snapshotRoot: string): Promise<void> {
  if (typeof snapshotRoot !== 'string' || !path.isAbsolute(snapshotRoot)) return Promise.reject(drainUnconfirmed());
  return drainTrackedSandboxes(path.resolve(snapshotRoot));
}
export function drainAllAddonSandboxes(): Promise<void> { return drainTrackedSandboxes(); }
/** Host-only aggregate diagnostics, containing no PID, token or capability. */
export function getAddonSandboxActivity(snapshotRoot: string): Readonly<{ reserved: number; active: number; unconfirmed: number }> {
  for (const record of trackedAddonSandboxes.values()) if (record.closedObserved) releaseClosedSandbox(record);
  const records = [...trackedAddonSandboxes.values()].filter(record => record.snapshotRoot === path.resolve(snapshotRoot));
  return Object.freeze({ reserved: records.filter(record => !record.child).length,
    active: records.filter(record => record.child && !record.closedObserved).length,
    unconfirmed: records.filter(record => record.unconfirmed || record.closedObserved).length });
}
const defaults: AddonSandboxLimits = { heapMiB: 64, addressSpaceMiB: 2048, dataMiB: 128, cpuSeconds: 5,
  fileSizeBytes: 8 * 1024 * 1024, openFiles: 64, processes: 64, scratchBytes: 16 * 1024 * 1024, wallTimeMs: 30_000 };
const bounds: Record<keyof AddonSandboxLimits, readonly [number, number]> = {
  heapMiB: [16, 128], addressSpaceMiB: [1024, 4096], dataMiB: [128, 256], cpuSeconds: [1, 30],
  fileSizeBytes: [4096, 32 * 1024 * 1024], openFiles: [32, 128], processes: [16, 64],
  scratchBytes: [4096, 64 * 1024 * 1024], wallTimeMs: [100, 60_000],
};
export class AddonSandboxUnavailable extends Error {
  readonly code = 'MODULE_SANDBOX_UNAVAILABLE';
  constructor(cause?: unknown) { super('MODULE_SANDBOX_UNAVAILABLE', { cause }); this.name = 'AddonSandboxUnavailable'; }
}
function unavailable(): never { throw new AddonSandboxUnavailable(); }
function limitsFor(input?: Partial<AddonSandboxLimits>): AddonSandboxLimits {
  const result = { ...defaults, ...input };
  if (input && Object.keys(input).some(key => !Object.hasOwn(bounds, key))) unavailable();
  for (const key of Object.keys(bounds) as Array<keyof AddonSandboxLimits>) {
    const [min, max] = bounds[key], value = result[key];
    if (!Number.isSafeInteger(value) || value < min || value > max) unavailable();
  }
  if (result.heapMiB >= result.dataMiB) unavailable();
  return result;
}
async function binary(name: string): Promise<string> {
  for (const directory of ['/usr/bin', '/bin']) {
    try {
      const file = await realpath(path.join(directory, name)), info = await stat(file);
      // Executor/rootless images can expose system files as overflow UID.
      // Fixed system paths and non-writable public modes are the invariant.
      if (info.isFile() && (info.mode & 0o022) === 0 && (info.mode & 0o111) !== 0) return file;
    } catch { /* Try the other fixed system directory. */ }
  }
  return unavailable();
}
type Runtime = { unshare: string; bwrap: string; prlimit: string; node: string; libraries: string[] };
let runtime: Promise<Runtime> | undefined;
async function discoverRuntime(): Promise<Runtime> {
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) return unavailable();
  const [unshare, bwrap, prlimit, ldd, node] = await Promise.all([
    binary('unshare'), binary('bwrap'), binary('prlimit'), binary('ldd'), realpath(process.execPath),
  ]);
  const nodeInfo = await stat(node);
  if (!nodeInfo.isFile() || (nodeInfo.mode & 0o022) !== 0) return unavailable();
  const result = await execute(ldd, [node], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 2000, maxBuffer: 32_768 });
  const libraries: string[] = [];
  for (const line of result.stdout.split('\n').map(value => value.trim()).filter(Boolean)) {
    if (/^linux-vdso\.so[.\d]*\s+\(/u.test(line)) continue;
    const found = line.match(/^(?:\S+\s+=>\s+)?(\/\S+)\s+\(0x[0-9a-f]+\)$/u);
    if (!found) return unavailable();
    const library = found[1]!;
    if (!/^\/(?:usr\/)?lib(?:64)?\//u.test(library) || libraries.includes(library)) return unavailable();
    const canonical = await realpath(library), info = await stat(canonical);
    if (!/^\/(?:usr\/)?lib(?:64)?\//u.test(canonical) || !info.isFile() || (info.mode & 0o022) !== 0) return unavailable();
    libraries.push(library);
  }
  if (!libraries.length || libraries.length > 16) return unavailable();
  return { unshare, bwrap, prlimit, node, libraries };
}
function contained(root: string, file: string): boolean { return file.startsWith(root + path.sep); }
async function inputs(options: AddonSandboxOptions) {
  if (typeof options.snapshotRoot !== 'string' || typeof options.bootstrapFile !== 'string' || !isModulePackageRelativePath(options.entry)) return unavailable();
  const root = await realpath(options.snapshotRoot), bootstrap = await realpath(options.bootstrapFile);
  const relative = options.entry.replace(/^\.\//u, ''), entry = await realpath(path.join(root, relative));
  const [rootInfo, entryInfo, bootstrapInfo] = await Promise.all([stat(root), stat(entry), stat(bootstrap)]);
  if (root === '/' || !rootInfo.isDirectory() || !contained(root, entry) || !entryInfo.isFile() || entryInfo.nlink !== 1
    || !bootstrapInfo.isFile() || bootstrapInfo.nlink !== 1 || contained(root, bootstrap)) return unavailable();
  return { root, relative, bootstrap };
}
// Native Linux classic BPF. Audit-architecture checks precede every rule.
// The AArch64 syscall numbers use Linux UAPI asm-generic/unistd.h; the x64
// instruction stream and all existing denials remain unchanged.
// clone3 deliberately returns ENOSYS so pthreads may use filtered clone;
// clone without CLONE_THREAD is always forbidden, including child_process.
function seccompRules(architecture: string = process.arch): Buffer {
  if (!['x64', 'arm64'].includes(architecture)) return unavailable();
  const arm64 = architecture === 'arm64';
  const rules: number[][] = [], add = (code: number, jt: number, jf: number, k: number) => { rules.push([code, jt, jf, k]); };
  const allow = 0x7fff0000, denied = 0x00050001;
  add(0x20, 0, 0, 4); add(0x15, 1, 0, arm64 ? 0xc00000b7 : 0xc000003e); add(0x06, 0, 0, 0x80000000);
  add(0x20, 0, 0, 0); add(0x35, 0, 1, 0x40000000); add(0x06, 0, 0, denied);
  add(0x15, 0, 1, 435); add(0x06, 0, 0, 0x00050026);
  add(0x15, 0, 4, arm64 ? 220 : 56); add(0x20, 0, 0, 16); add(0x45, 1, 0, 0x10000); add(0x06, 0, 0, denied); add(0x06, 0, 0, allow);
  // Anonymous/shared mappings, memfd and SysV IPC must not bypass RLIMIT_DATA.
  add(0x15, 0, 4, arm64 ? 222 : 9); add(0x20, 0, 0, 40); add(0x45, 0, 1, 1); add(0x06, 0, 0, denied); add(0x06, 0, 0, allow);
  const forbidden = arm64 ? [
    // Same named IPC/network/process/namespace/kernel denials as x64.
    // AArch64 has no separate fork/vfork syscalls; non-thread clone is denied above.
    194, 196, 195, 198, 203, 202, 206, 207, 211, 212, 200, 201, 199,
    190, 193, 191, 197, 186, 189, 188, 187, 117, 41, 51, 40, 39, 192,
    217, 218, 219, 97, 242, 241, 243, 265, 269, 268, 270, 271, 279, 280, 282,
    425, 426, 427, 428, 429, 430, 431, 432, 438, 442,
  ] : [29, 30, 31, 41, 42, 43, 44, 45, 46, 47, 49, 50, 53, 57, 58, 64, 65, 66, 67, 68, 69, 70, 71,
    101, 155, 161, 165, 166, 220, 248, 249, 250, 272, 288, 298, 299, 304, 307, 308, 310, 311, 319, 321, 323,
    425, 426, 427, 428, 429, 430, 431, 432, 438, 442];
  for (const syscall of forbidden) { add(0x15, 0, 1, syscall); add(0x06, 0, 0, denied); }
  add(0x06, 0, 0, allow);
  const buffer = Buffer.alloc(rules.length * 8);
  rules.forEach(([code, jt, jf, k], index) => {
    const offset = index * 8; buffer.writeUInt16LE(code!, offset); buffer[offset + 2] = jt!;
    buffer[offset + 3] = jf!; buffer.writeUInt32LE(k!, offset + 4);
  });
  return buffer;
}
async function filterDescriptor() {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-addon-seccomp-'));
  const file = path.join(directory, 'filter');
  try {
    await writeFile(file, seccompRules(), { mode: 0o600, flag: 'wx' });
    const handle = await open(file, 'r');
    try { await unlink(file); await rm(directory, { recursive: true }); return handle; }
    catch (error) { await handle.close(); throw error; }
  } finally { await rm(directory, { recursive: true, force: true }); }
}
function command(runtime: Runtime, limits: AddonSandboxLimits, files: Awaited<ReturnType<typeof inputs>>, nodeArgs: string[]) {
  const args = [`--as=${limits.addressSpaceMiB * 1024 * 1024}`, `--data=${limits.dataMiB * 1024 * 1024}`, `--cpu=${limits.cpuSeconds}`,
    `--fsize=${limits.fileSizeBytes}`, `--nofile=${limits.openFiles}`, '--core=0', '--',
    runtime.unshare, '--user', '--map-root-user', '--net', '--',
    // Namespace ucounts must be established before lowering NPROC. Setting it
    // on the outer host UID would count unrelated Core/Prisma/PG threads and
    // refuse even the sandbox namespace creation under ordinary server load.
    runtime.prlimit, `--nproc=${limits.processes}`, '--', runtime.bwrap,
    '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
    '--unshare-cgroup', '--cap-drop', 'ALL', '--new-session', '--die-with-parent', '--clearenv', '--seccomp', '3', '--info-fd', '4',
    '--ro-bind', runtime.node, '/runtime/node'];
  for (const library of runtime.libraries) args.push('--ro-bind', library, library);
  args.push('--ro-bind', files.root, '/addon', '--ro-bind', files.bootstrap, '/host/bootstrap.mjs', '--proc', '/proc',
    '--remount-ro', '/proc', '--dev', '/dev', '--remount-ro', '/dev', '--size', String(limits.scratchBytes), '--tmpfs', '/scratch',
    '--symlink', 'scratch', '/tmp', '--remount-ro', '/', '--chdir', '/addon', '--', '/runtime/node', '--jitless', '--no-addons',
    `--max-old-space-size=${limits.heapMiB}`, '--stack-size=512', '--disable-wasm-trap-handler', ...nodeArgs);
  return args;
}
async function spawned(executable: string, args: string[], wallTimeMs: number, snapshotRoot: string,
  observe?: (child: ChildProcessWithoutNullStreams) => void): Promise<SpawnedSandbox> {
  const record = reserveSandbox(snapshotRoot);
  let filter: Awaited<ReturnType<typeof filterDescriptor>> | undefined;
  let child: ChildProcessWithoutNullStreams;
  try {
    filter = await filterDescriptor();
    if (record.cancelled) throw new AddonSandboxUnavailable();
    child = spawn(executable, args, { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'pipe', filter.fd, 'pipe'], detached: true }) as ChildProcessWithoutNullStreams;
    record.child = child;
  } catch (error) {
    record.closedObserved = true; record.settle(); releaseClosedSandbox(record);
    await filter?.close().catch(() => undefined); throw error;
  }
  let finished = false, namespacePid: number | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
  const closed = new Promise<SandboxExit>(resolve => child.once('close', (code, signal) => {
    finished = true; record.closedObserved = true;
    if (timeout) clearTimeout(timeout); resolve({ code, signal }); releaseClosedSandbox(record);
  }));
  child.on('error', () => undefined);
  const kill = (signal: NodeJS.Signals) => {
    // Kill namespace PID 1 first. Its death kills every namespace descendant,
    // while the outer monitor remains alive to reap it and close the pipes.
    if (namespacePid) {
      try {
        // A retained failed launch must never signal a later process which
        // happens to reuse the original namespace PID.
        if (typeof record.namespaceIdentity === 'string' && namespaceProcessIdentity(namespacePid) === record.namespaceIdentity) process.kill(namespacePid, signal);
      } catch { /* Unknown identity leaves the drain fence closed. */ }
    }
    else if (!finished && child.pid) { try { process.kill(-child.pid, signal); } catch { child.kill('SIGKILL'); } }
  };
  const killTree = async (signal: NodeJS.Signals = 'SIGKILL') => {
    kill(signal); const escalation = setTimeout(() => kill('SIGKILL'), 100); escalation.unref();
    let deadline: ReturnType<typeof setTimeout> | undefined, confirming = true;
    const unconfirmed = new Promise<never>((_resolve, reject) => {
      deadline = setTimeout(() => reject(drainUnconfirmed()), 3000);
    });
    try {
      const confirmed = (async () => {
        await closed;
        // Monitor close can precede the final namespace PID reap. Keep the
        // same lease and deadline until PID/starttime proves its end; zombies
        // still possess that identity and never count as a completed drain.
        while (confirming) {
          if (releaseClosedSandbox(record)) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw drainUnconfirmed();
      })();
      await Promise.race([confirmed, unconfirmed]);
    }
    catch (error) { record.unconfirmed = true; throw error; }
    finally { confirming = false; clearTimeout(escalation); if (deadline) clearTimeout(deadline); }
  };
  record.killTree = killTree;
  const information = new Promise<number>((resolve, reject) => {
    let data = ''; const info = child.stdio[4];
    if (!info || !('readable' in info)) { reject(new AddonSandboxUnavailable()); return; }
    info.on('data', (chunk: Buffer) => { data += chunk.toString(); if (data.length > 4096) { kill('SIGKILL'); reject(new AddonSandboxUnavailable()); } });
    info.once('end', () => {
      try { const parsed = JSON.parse(data) as Record<string, unknown>, pid = parsed['child-pid'];
        if (!Number.isSafeInteger(pid) || Number(pid) < 1) throw new AddonSandboxUnavailable();
        namespacePid = Number(pid); record.namespacePid = namespacePid;
        record.namespaceIdentity = namespaceProcessIdentity(namespacePid); resolve(namespacePid);
      } catch { reject(new AddonSandboxUnavailable()); }
    });
    info.once('error', reject);
  });
  record.settle();
  timeout = setTimeout(() => { void killTree().catch(() => undefined); }, wallTimeMs); timeout.unref();
  const startup = new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  const starting = Promise.all([startup, information]);
  // An observer failure may bypass the await below; retain a rejection handler
  // while process cleanup and the global drain fence remain responsible.
  void starting.catch(() => undefined);
  try {
    observe?.(child);
    [, namespacePid] = await starting;
  } catch (error) { await killTree(); throw error; }
  finally { await filter?.close().catch(() => undefined); }
  return { child, closed, namespacePid, killTree };
}
// Bubblewrap supplies its own constant PWD even after --clearenv. Verify and
// remove that sole launcher value before any trusted bootstrap/package import.
const emptyEnvironment = `if(Object.keys(process.env).some(k=>k!=='PWD')||process.env.PWD!=='/addon')process.exit(70);delete process.env.PWD;`;
const preflightCode = `${emptyEnvironment}const fs=require('node:fs');const s=fs.readFileSync('/proc/self/status','utf8');if(process.pid!==2||!/^CapEff:\\s+0+$/m.test(s)||!/^NoNewPrivs:\\s+1$/m.test(s)||!/^Seccomp:\\s+2$/m.test(s))process.exit(70);console.log(JSON.stringify({net:fs.statSync('/proc/self/ns/net').ino}));`;
async function preflight(runtime: Runtime, limits: AddonSandboxLimits, files: Awaited<ReturnType<typeof inputs>>) {
  const outer = (await stat('/proc/self/ns/net')).ino; let output = '', diagnostic = '', bytes = 0;
  const sandbox = await spawned(runtime.prlimit, command(runtime, limits, files, ['-e', preflightCode]), Math.min(limits.wallTimeMs, 3000), files.root, child => {
    child.stdout.on('data', (data: Buffer) => { output += data.toString(); bytes += data.length; if (bytes > 4096) child.kill('SIGKILL'); });
    child.stderr.on('data', (data: Buffer) => { diagnostic += data.toString(); bytes += data.length; if (bytes > 8192) child.kill('SIGKILL'); });
  });
  try {
    sandbox.child.stdin.end(); const exit = await sandbox.closed;
    if (exit.code !== 0 || exit.signal) throw new AddonSandboxUnavailable({ stage: 'preflight', exitCode: exit.code, exitSignal: exit.signal, output, diagnostic });
    let result: unknown; try { result = JSON.parse(output); } catch { return unavailable(); }
    if (!result || typeof result !== 'object' || !('net' in result) || typeof result.net !== 'number' || result.net === outer) return unavailable();
  } finally { await sandbox.killTree(); }
}
/** Fail-closed Linux boundary. The caller retains the immutable snapshot until
 * `closed` or `killTree` settles; package code never enters the Core process. */
export async function launchAddonSandbox(options: AddonSandboxOptions): Promise<SpawnedSandbox> {
  let sandbox: SpawnedSandbox | undefined;
  try {
    await assertAddonParentPolicy();
    const limits = limitsFor(options.limits), files = await inputs(options);
    runtime ??= discoverRuntime(); const system = await runtime;
    await preflight(system, limits, files);
    sandbox = await spawned(system.prlimit, command(system, limits, files, ['--input-type=module', '-e',
      `${emptyEnvironment}await import('file:///host/bootstrap.mjs');`, '/host/bootstrap.mjs', '/addon/' + files.relative]), limits.wallTimeMs, files.root);
    return sandbox;
  } catch (error) {
    if (sandbox) await sandbox.killTree();
    if (error && typeof error === 'object' && 'code' in error && ['MODULE_SANDBOX_DRAIN_UNCONFIRMED', 'MODULE_SANDBOX_CAPACITY'].includes(String(error.code))) throw error;
    throw new AddonSandboxUnavailable(error);
  }
}
