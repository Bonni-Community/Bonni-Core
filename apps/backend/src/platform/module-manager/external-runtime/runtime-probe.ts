import { createHash } from 'node:crypto';
import { chmod, copyFile, lstat, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createModuleImageStore } from '../security/module-image-root.js';
import { createExternalAddonHost, type ExternalAddonHost } from './host.js';
import { drainAddonSandboxRoot, launchAddonSandbox, type SandboxExit } from './linux-sandbox.js';
import { createIsolatedPackageSnapshot, packageInventoryDigest, type IsolatedPackageSnapshot } from './package-snapshot.js';
import { ADDON_DOCKER_PROFILE, assertAddonParentPolicy } from './parent-policy.js';

export const ADDON_RUNTIME_PROBE_CHECKS = Object.freeze(['parentPolicy', 'immutablePackage', 'hostBootstrap', 'namespace',
  'emptyEnvironment', 'hostFileIsolation', 'readOnlyRoot', 'networkDenied', 'forkDenied', 'effectiveKernelLimits',
  'bufferLimit', 'sharedBufferLimit', 'tmpfsLimit', 'fileLimit', 'cpuLimit', 'nativeImageCache', 'cleanup'] as const);
export type AddonRuntimeProbeResult = Readonly<{ schema: 'bonni.addon-runtime-probe/v1'; ready: boolean; failedChecks: readonly typeof ADDON_RUNTIME_PROBE_CHECKS[number][];
  profile: 'native' | typeof ADDON_DOCKER_PROFILE | 'invalid'; checks: Readonly<Record<typeof ADDON_RUNTIME_PROBE_CHECKS[number], boolean>> }>;
const MiB = 1024 ** 2;

/** Load a genuine installed native Prisma engine, without constructing a client
 * or opening a database. The private image also retains a lazy sidecar reader. */
async function nativeImageCacheProbe(): Promise<boolean> {
  const require = createRequire(import.meta.url), directory = path.dirname(require.resolve('@prisma/engines/package.json'));
  const engines = (await readdir(directory)).filter(name => /^libquery_engine-[A-Za-z0-9._-]+\.so\.node$/.test(name));
  if (engines.length !== 1) return false;
  const engine = path.join(directory, engines[0]!), state = await lstat(engine);
  if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1 || state.size < 1 || state.size > 512 * MiB) return false;
  const store = createModuleImageStore(process.env.BONNI_MODULE_IMAGE_ROOT === undefined ? {} : { configuredRoot: process.env.BONNI_MODULE_IMAGE_ROOT });
  let result = false;
  try {
    const image = await store.allocate('first-party', state.size + 64);
    try {
      await copyFile(engine, path.join(image.root, 'engine.node')); await chmod(path.join(image.root, 'engine.node'), 0o400);
      await writeFile(path.join(image.root, 'sidecar.json'), '{"marker":"bonni.synthetic.native-cache"}', { mode: 0o400, flag: 'wx' });
      await chmod(image.root, 0o500);
    } finally { image.finish(); }
    await store.seal();
    const exported = require(path.join(image.root, 'engine.node')) as { QueryEngine?: unknown };
    const sidecar = JSON.parse(await readFile(path.join(image.root, 'sidecar.json'), 'utf8')) as { marker?: unknown };
    result = typeof exported.QueryEngine === 'function' && sidecar.marker === 'bonni.synthetic.native-cache';
  } finally { await store.seal(); await store.dispose(); }
  return result;
}
function probeSource(sentinel: string) {
  return `import fs from 'node:fs';import net from 'node:net';import {spawnSync} from 'node:child_process';
export const contractVersion='bonni.external-addon/v1';
const code=(action)=>{try{action();return 'ALLOWED'}catch(error){return error.code}};
export async function handleRequest(request){let body={};
if(request.path==='/baseline'){
 const status=fs.readFileSync('/proc/self/status','utf8');
 const network=await new Promise(resolve=>{const socket=new net.Socket();socket.once('error',error=>{socket.destroy();resolve(error.code)});socket.once('connect',()=>{socket.destroy();resolve('ALLOWED')});socket.connect({host:'192.0.2.1',port:9});});
 const fork=spawnSync(process.execPath,['-e','process.exit(0)']).error?.code;
 body={pid:process.pid,net:fs.statSync('/proc/self/ns/net').ino,emptyEnvironment:Object.keys(process.env).length===0,
 hostFile:code(()=>fs.openSync(${JSON.stringify(sentinel)},'r')),
 writes:['/escape','/dev/escape','/host/escape','/addon/entry.mjs'].map(file=>code(()=>fs.writeFileSync(file,'DENIED'))),
 network,fork,kernel:/^CapEff:\\s+0+$/m.test(status)&&/^CapBnd:\\s+0+$/m.test(status)&&/^NoNewPrivs:\\s+1$/m.test(status)&&/^Seccomp:\\s+2$/m.test(status),
 limits:fs.readFileSync('/proc/self/limits','utf8')};
}else if(request.path==='/buffer'||request.path==='/shared'){
 const chunks=[];let allocated=0,refused;try{for(;;){const value=request.path==='/buffer'?Buffer.alloc(8388608):new SharedArrayBuffer(8388608);new Uint8Array(value.buffer||value).fill(1);chunks.push(value);allocated+=8388608;}}catch(error){refused=error.name;}body={allocated,refused};
}else if(request.path==='/tmpfs'){
 let bytes=0,refused;try{for(let file=0;file<4;file++){const fd=fs.openSync('/scratch/fill'+file,'wx');try{for(let n=0;n<2048;n++)bytes+=fs.writeSync(fd,Buffer.alloc(4096));}finally{fs.closeSync(fd)}}}catch(error){refused=error.code;}body={bytes,refused};
}else if(request.path==='/file'){
 let bytes=0,refused;const fd=fs.openSync('/scratch/file','wx');try{for(let n=0;n<4096;n++)bytes+=fs.writeSync(fd,Buffer.alloc(4096));}catch(error){refused=error.code;}finally{fs.closeSync(fd)}body={bytes,refused};
}else if(request.path==='/cpu'){for(;;){}}
return {kind:'http',status:200,contentType:'application/json',body};}
`;
}
function limitIs(text: unknown, name: string, value: number) {
  if (typeof text !== 'string') return false;
  const row = text.split('\n').find(line => line.startsWith(name + ' '));
  return !!row && new RegExp(`^${name}\\s+${value}\\s+${value}(?:\\s|$)`).test(row);
}
/** Production acceptance evaluates only a generated synthetic package. Public
 * results contain fixed check names and booleans, never paths, errors, secrets,
 * identities, environment values, database state, or application configuration. */
export async function runAddonRuntimeProbe(): Promise<AddonRuntimeProbeResult> {
  const checks = Object.fromEntries(ADDON_RUNTIME_PROBE_CHECKS.map(name => [name, false])) as Record<typeof ADDON_RUNTIME_PROBE_CHECKS[number], boolean>;
  let profile: AddonRuntimeProbeResult['profile'] = process.env.BONNI_ADDON_DOCKER_PROFILE === undefined ? 'native'
    : process.env.BONNI_ADDON_DOCKER_PROFILE === ADDON_DOCKER_PROFILE ? ADDON_DOCKER_PROFILE : 'invalid';
  let fixture: string | undefined, snapshot: IsolatedPackageSnapshot | undefined, host: ExternalAddonHost | undefined;
  const exits: SandboxExit[] = [];
  try {
    profile = await assertAddonParentPolicy(); checks.parentPolicy = true;
    fixture = await mkdtemp(path.join(tmpdir(), 'bonni-addon-runtime-probe-')); await chmod(fixture, 0o700);
    const sentinel = path.join(fixture, 'host-sentinel'); await writeFile(sentinel, 'BONNI_SYNTHETIC_PROBE_ONLY', { flag: 'wx', mode: 0o600 });
    const source = probeSource(sentinel), entry = path.join(fixture, 'entry.mjs'); await writeFile(entry, source, { flag: 'wx', mode: 0o600 });
    const files = [{ path: 'entry.mjs', sizeBytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex') }];
    snapshot = await createIsolatedPackageSnapshot({ packageRoot: fixture, entry: 'entry.mjs', files, treeSha256: packageInventoryDigest(files) });
    await writeFile(entry, 'throw Error("MUTABLE_SOURCE_MUST_NOT_EXECUTE");');
    checks.immutablePackage = await readFile(path.join(snapshot.root, 'entry.mjs'), 'utf8') === source;
    host = createExternalAddonHost({ moduleKey: 'addon.synthetic-runtime-probe', snapshotRoot: snapshot.root, entry: snapshot.entry,
      limits: { deadlineMs: 5000, concurrency: 1 }, sandboxLimits: { heapMiB: 64, addressSpaceMiB: 2048, dataMiB: 128,
        cpuSeconds: 1, fileSizeBytes: 8 * MiB, openFiles: 64, processes: 64, scratchBytes: 16 * MiB },
      launch: async options => { const running = await launchAddonSandbox(options); void running.closed.then(exit => { exits.push(exit); }); return running; } });
    await host.ready(); checks.hostBootstrap = true;
    const invoke = async (route: string) => {
      const response = await host!.invoke({ kind: 'http', method: 'GET', path: route, params: {}, query: {}, body: null });
      if (response.kind !== 'http' || response.status !== 200 || !response.body || typeof response.body !== 'object' || Array.isArray(response.body)) throw Error('PROBE_RESPONSE_INVALID');
      return response.body as Record<string, unknown>;
    };
    const base = await invoke('/baseline');
    checks.namespace = base.pid === 2 && typeof base.net === 'number' && base.net !== (await stat('/proc/self/ns/net')).ino && base.kernel === true;
    checks.emptyEnvironment = base.emptyEnvironment === true; checks.hostFileIsolation = base.hostFile === 'ENOENT';
    checks.readOnlyRoot = Array.isArray(base.writes) && base.writes.length === 4 && base.writes.every(code => code === 'EROFS');
    checks.networkDenied = base.network === 'EPERM'; checks.forkDenied = base.fork === 'EPERM';
    checks.effectiveKernelLimits = ([['Max cpu time', 1], ['Max file size', 8 * MiB], ['Max data size', 128 * MiB],
      ['Max address space', 2048 * MiB], ['Max processes', 64], ['Max open files', 64], ['Max core file size', 0]] as const).every(([name, value]) => limitIs(base.limits, name, value));
    for (const [route, name] of [['/buffer', 'bufferLimit'], ['/shared', 'sharedBufferLimit']] as const) {
      const result = await invoke(route); checks[name] = result.refused === 'RangeError' && typeof result.allocated === 'number' && result.allocated > 0 && result.allocated < 128 * MiB;
    }
    const tmp = await invoke('/tmpfs'); checks.tmpfsLimit = tmp.refused === 'ENOSPC' && tmp.bytes === 16 * MiB;
    const fileExits = exits.length;
    try { const file = await invoke('/file'); checks.fileLimit = file.refused === 'EFBIG' && file.bytes === 8 * MiB; }
    catch { checks.fileLimit = exits.slice(fileExits).some(exit => exit.code === 153 || exit.signal === 'SIGXFSZ'); }
    const cpuExits = exits.length, started = Date.now();
    try { await invoke('/cpu'); } catch { checks.cpuLimit = Date.now() - started < 4500 && exits.slice(cpuExits).some(exit => exit.code === 137 || exit.code === 152 || exit.signal === 'SIGKILL' || exit.signal === 'SIGXCPU'); }
    checks.nativeImageCache = await nativeImageCacheProbe();
  } catch { /* Fail closed with fixed metadata only. */ }
  finally {
    let cleanup = true;
    try { await host?.dispose(); } catch { cleanup = false; }
    if (snapshot) { try { await drainAddonSandboxRoot(snapshot.root); await snapshot.dispose(); } catch { cleanup = false; } }
    try { if (fixture) await rm(fixture, { recursive: true, force: true }); } catch { cleanup = false; }
    checks.cleanup = cleanup;
  }
  return Object.freeze({ schema: 'bonni.addon-runtime-probe/v1', ready: ADDON_RUNTIME_PROBE_CHECKS.every(name => checks[name]), failedChecks: Object.freeze(ADDON_RUNTIME_PROBE_CHECKS.filter(name => !checks[name])), profile, checks: Object.freeze(checks) });
}
