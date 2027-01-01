import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { chmod, copyFile, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createExternalAddonHost } from '../apps/backend/src/platform/module-manager/external-runtime/host.ts';
import { launchAddonSandbox, type AddonSandboxLimits, type SpawnedSandbox } from '../apps/backend/src/platform/module-manager/external-runtime/linux-sandbox.ts';

// Deliberately no platform/capability skips: absence of the real boundary must
// block this acceptance, never turn an unsandboxed substitute green.
async function fixture(source: string) {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-addon-os-'));
  const snapshotRoot = path.join(directory, 'snapshot'), bootstrapFile = path.join(directory, 'bootstrap.mjs');
  const sentinel = path.join(directory, 'host-sentinel');
  await mkdir(snapshotRoot); await writeFile(sentinel, 'SYNTHETIC_HOST_SENTINEL');
  await writeFile(bootstrapFile, `import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[2]).href);`);
  await writeFile(path.join(snapshotRoot, 'entry.mjs'), source.replaceAll('__HOST_SENTINEL__', JSON.stringify(sentinel)));
  await writeFile(path.join(snapshotRoot, 'public.txt'), 'SYNTHETIC_PACKAGE_FILE');
  await symlink(sentinel, path.join(snapshotRoot, 'outside-link'));
  const launch = (limits?: Partial<AddonSandboxLimits>) => launchAddonSandbox({ snapshotRoot, entry: 'entry.mjs', bootstrapFile, ...(limits ? { limits } : {}) });
  return { directory, snapshotRoot, bootstrapFile, sentinel, launch, close: () => rm(directory, { recursive: true, force: true }) };
}
function collect(sandbox: SpawnedSandbox) {
  let stdout = '', stderr = '';
  sandbox.child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); assert.ok(stdout.length < 65536); });
  sandbox.child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); assert.ok(stderr.length < 65536); });
  sandbox.child.stdin.end();
  return async () => ({ ...await sandbox.closed, stdout, stderr });
}
function alive() { assert.equal(process.kill(process.pid, 0), true); }
function parsed(output: string): Record<string, unknown> { return JSON.parse(output.trim()) as Record<string, unknown>; }

test('real Linux namespace/rootfs/seccomp boundary denies host files, writes, network and process creation', async () => {
  const f = await fixture(`
    import assert from 'node:assert/strict'; import fs from 'node:fs'; import net from 'node:net'; import {spawnSync} from 'node:child_process';
    assert.equal(fs.readFileSync('/addon/public.txt','utf8'),'SYNTHETIC_PACKAGE_FILE');
    for(const name of [__HOST_SENTINEL__,'/addon/outside-link']) assert.throws(()=>fs.readFileSync(name),error=>error.code==='ENOENT');
    assert.throws(()=>fs.writeFileSync('/addon/public.txt','changed'),error=>error.code==='EROFS');
    for(const name of ['/escape','/dev/escape','/host/escape'])assert.throws(()=>fs.writeFileSync(name,'escape'),error=>error.code==='EROFS');
    assert.deepEqual(Object.keys(process.env),[]);
    const status=fs.readFileSync('/proc/self/status','utf8'); assert.match(status,/^CapEff:\\s+0+$/m); assert.match(status,/^NoNewPrivs:\\s+1$/m);
    assert.equal(process.pid,2);
    const child=spawnSync(process.execPath,['-e','process.exit(0)']);assert.equal(child.error?.code,'EPERM');
    const socket=new net.Socket();socket.once('error',error=>{assert.equal(error.code,'EPERM'); console.log(JSON.stringify({fs:'isolated',network:error.code,fork:child.error.code,netns:fs.statSync('/proc/self/ns/net').ino,capabilities:'none'}));});
    socket.connect({host:'192.0.2.1',port:9});
  `);
  const previous = process.env.BONNI_SYNTHETIC_SANDBOX_SECRET; process.env.BONNI_SYNTHETIC_SANDBOX_SECRET = 'MUST_NOT_INHERIT';
  try {
    const sandbox = await f.launch(), result = await collect(sandbox)();
    assert.equal(result.code, 0, result.stderr); const payload = parsed(result.stdout);
    assert.equal(payload.network, 'EPERM'); assert.equal(payload.fork, 'EPERM');
    assert.notEqual(payload.netns, (await stat('/proc/self/ns/net')).ino);
    assert.equal(await readFile(f.sentinel, 'utf8'), 'SYNTHETIC_HOST_SENTINEL');
    assert.equal(await readFile(path.join(f.snapshotRoot, 'public.txt'), 'utf8'), 'SYNTHETIC_PACKAGE_FILE'); alive();
  } finally { if (previous === undefined) delete process.env.BONNI_SYNTHETIC_SANDBOX_SECRET; else process.env.BONNI_SYNTHETIC_SANDBOX_SECRET = previous; await f.close(); }
});

test('bounded private tmpfs reaches ENOSPC and both tmp aliases share the same budget', async () => {
  const f = await fixture(`
    import fs from 'node:fs';const fd=fs.openSync('/scratch/fill','w');let bytes=0,code;
    try {for(let n=0;n<512;n++)bytes+=fs.writeSync(fd,Buffer.alloc(4096));}catch(error){code=error.code;}finally{fs.closeSync(fd);}
    let alias;try{fs.writeFileSync('/tmp/overflow','x');}catch(error){alias=error.code;}
    console.log(JSON.stringify({bytes,code,alias}));
  `);
  try {
    const result = await collect(await f.launch({ scratchBytes: 1024 * 1024, fileSizeBytes: 2 * 1024 * 1024 }))();
    assert.equal(result.code, 0, result.stderr); assert.deepEqual(parsed(result.stdout), { bytes: 1024 * 1024, code: 'ENOSPC', alias: 'ENOSPC' }); alive();
  } finally { await f.close(); }
});

for (const kind of ['Buffer', 'SharedArrayBuffer'] as const) test(`RLIMIT_DATA refuses actual ${kind} allocations while the parent remains alive`, async () => {
  const f = await fixture(`
    const chunks=[];let allocated=0,refused;
    try {for(;;){const value=${kind === 'Buffer' ? 'Buffer.alloc(8*1024*1024)' : 'new SharedArrayBuffer(8*1024*1024)'};new Uint8Array(value.buffer||value).fill(1);chunks.push(value);allocated+=8*1024*1024;}}
    catch(error){refused=error.name;}console.log(JSON.stringify({allocated,refused,rss:process.memoryUsage().rss}));
  `);
  try {
    const result = await collect(await f.launch({ dataMiB: 128 }))();
    assert.equal(result.code, 0, result.stderr); const payload = parsed(result.stdout);
    assert.equal(payload.refused, 'RangeError'); assert.ok(Number(payload.allocated) > 0 && Number(payload.allocated) < 128 * 1024 * 1024);
    alive();
  } finally { await f.close(); }
});

test('RLIMIT_CPU terminates hostile computation without terminating the parent', async () => {
  const f = await fixture(`for(;;){}`);
  try {
    const started = Date.now();
    const result = await collect(await f.launch({ cpuSeconds: 1, wallTimeMs: 5000 }))();
    assert.ok(result.code === 137 || result.code === 152 || result.signal === 'SIGXCPU' || result.signal === 'SIGKILL', JSON.stringify(result));
    assert.ok(Date.now() - started < 4000, 'CPU hard limit must precede the five-second wall limit'); alive();
  } finally { await f.close(); }
});

test('native crash is contained and kernel core dumps remain disabled', async () => {
  const f = await fixture(`process.abort();`);
  try {
    const result = await collect(await f.launch())();
    assert.ok(result.code === 134 || result.signal === 'SIGABRT', JSON.stringify(result)); alive();
  } finally { await f.close(); }
});

test('RLIMIT_FSIZE bounds a single scratch file independently of its filesystem quota', async () => {
  const f = await fixture(`
    import fs from 'node:fs';let code;const fd=fs.openSync('/scratch/bounded-file','w');
    try {for(let n=0;n<16;n++)fs.writeSync(fd,Buffer.alloc(4096));}catch(error){code=error.code;}
    console.log(JSON.stringify({code,bytes:fs.fstatSync(fd).size}));fs.closeSync(fd);
  `);
  try {
    const result = await collect(await f.launch({ fileSizeBytes: 8192, scratchBytes: 1024 * 1024 }))();
    if (result.code === 0) assert.deepEqual(parsed(result.stdout), { code: 'EFBIG', bytes: 8192 });
    else assert.ok(result.code === 153 || result.signal === 'SIGXFSZ', JSON.stringify(result)); alive();
  } finally { await f.close(); }
});

async function descendants(pid: number): Promise<number[]> {
  let children: number[];
  try { children = (await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8')).trim().split(/\s+/u).filter(Boolean).map(Number); }
  catch { return []; }
  return [...children, ...(await Promise.all(children.map(descendants))).flat()];
}
function exists(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
test('killTree awaits namespace-process cleanup, including a hostile worker ignoring SIGTERM', async () => {
  const f = await fixture(`process.on('SIGTERM',()=>{});console.log('READY');setInterval(()=>{},1000);`);
  let sandbox: SpawnedSandbox | undefined;
  try {
    sandbox = await f.launch(); const running = sandbox, result = collect(running);
    await new Promise<void>((resolve, reject) => {
      running.child.stdout.once('data', () => resolve()); running.child.once('close', () => reject(new Error('worker closed before readiness')));
    });
    assert.equal(typeof running.namespacePid, 'number');
    const pids = [...new Set([running.child.pid!, running.namespacePid!, ...await descendants(running.child.pid!)])];
    assert.ok(pids.length >= 2, 'the real supervisor and namespace worker must be visible');
    await running.killTree('SIGTERM'); await result();
    assert.ok(pids.every(pid => !exists(pid)), 'no namespace supervisor/worker may outlive killTree'); alive();
  } finally { if (sandbox) await sandbox.killTree(); await f.close(); }
});

test('automatic wall limit closes an idle hostile worker', async () => {
  const f = await fixture(`setInterval(()=>{},1000);`);
  try {
    const sandbox = await f.launch({ wallTimeMs: 1000 }), start = Date.now(), result = await collect(sandbox)();
    assert.ok(result.code === 137 || result.signal === 'SIGKILL', JSON.stringify(result));
    assert.ok(Date.now() - start < 3000); assert.equal(exists(sandbox.child.pid!), false); alive();
  } finally { await f.close(); }
});

test('unexpected launcher-parent death terminates the real namespace worker', async () => {
  const f = await fixture(`console.log('READY');setInterval(()=>{},1000);`);
  const driver = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
    fileURLToPath(new URL('./fixtures/addon-linux-parent-driver.mjs', import.meta.url)), f.snapshotRoot, f.bootstrapFile],
    { env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>(resolve => driver.once('close', () => resolve()));
  driver.stderr.resume();
  try {
    const pids = await new Promise<number[]>((resolve, reject) => {
      let output = '';
      const deadline = setTimeout(() => reject(new Error('parent driver did not become ready')), 3000);
      driver.stdout.on('data', (data: Buffer) => {
        output += data.toString(); if (!output.includes('\n')) return;
        clearTimeout(deadline);
        try { const frame = JSON.parse(output.trim()) as { supervisor: number; namespace: number }; resolve([frame.supervisor, frame.namespace]); }
        catch (error) { reject(error); }
      });
      driver.once('error', error => { clearTimeout(deadline); reject(error); });
      driver.once('close', () => { clearTimeout(deadline); reject(new Error('parent driver exited before readiness')); });
    });
    driver.kill('SIGKILL'); await exited;
    const deadline = Date.now() + 2000;
    while (pids.some(exists) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(pids.every(pid => !exists(pid)), 'parent death must remove both namespace worker and supervisor'); alive();
  } finally { driver.kill('SIGKILL'); await exited; await f.close(); }
});

test('unsafe references and unbounded limits fail before sandbox package execution', async () => {
  const f = await fixture(`throw Error('MUST_NOT_IMPORT');`);
  try {
    for (const entry of ['../host-sentinel', '/etc/passwd', 'outside-link']) await assert.rejects(
      launchAddonSandbox({ snapshotRoot: f.snapshotRoot, entry, bootstrapFile: f.bootstrapFile }), { code: 'MODULE_SANDBOX_UNAVAILABLE' });
    await assert.rejects(f.launch({ dataMiB: 4096 }), { code: 'MODULE_SANDBOX_UNAVAILABLE' }); alive();
  } finally { await f.close(); }
});

test('real production host/bootstrap performs readiness through the mandatory Linux boundary', async () => {
  const f = await fixture(`
    import assert from 'node:assert/strict';import fs from 'node:fs';
    assert.deepEqual(Object.keys(process.env),[]);
    assert.throws(()=>fs.readFileSync(__HOST_SENTINEL__),error=>error.code==='ENOENT');
    export const contractVersion='bonni.external-addon/v1';
    export async function handleRequest(){throw Error('READINESS_MUST_NOT_EXECUTE_BUSINESS');}
  `);
  const host = createExternalAddonHost({ moduleKey: 'addon.synthetic-linux-probe', snapshotRoot: f.snapshotRoot, entry: 'entry.mjs',
    bootstrapFile: fileURLToPath(new URL('../apps/backend/src/platform/module-manager/external-runtime/bootstrap.mjs', import.meta.url)) });
  try {
    await host.ready(); assert.deepEqual(await host.invoke({ kind: 'probe' }), { kind: 'probe', ready: true });
    await host.dispose(); await assert.rejects(host.invoke({ kind: 'probe' }), { code: 'EXTERNAL_ADDON_INACTIVE' }); alive();
  } finally { await host.dispose(); await f.close(); }
});

test('NPROC stays effective inside the namespace while unrelated host-UID threads cannot block its creation', { timeout: 10_000 }, async () => {
  const f = await fixture(`
    import fs from 'node:fs';
    fs.copyFileSync('/addon/native-threads','/scratch/native-threads');fs.chmodSync('/scratch/native-threads',0o700);
    process.execve('/scratch/native-threads',['native-threads','96','bounded'],{});
  `);
  let running: SpawnedSandbox | undefined;
  const executable = path.join(f.directory, 'native-threads');
  await promisify(execFile)('/usr/bin/gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-pthread',
    '-o', executable, fileURLToPath(new URL('./fixtures/addon-linux-threads.c', import.meta.url))],
    { env: { PATH: '/usr/bin:/bin' }, timeout: 5000, maxBuffer: 8192 });
  const pressure = spawn(executable, ['128', 'hold'], { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise<void>(resolve => pressure.once('close', () => resolve())); pressure.stderr.resume();
  try {
    const outside = await new Promise<Record<string, unknown>>((resolve, reject) => {
      let output = ''; const timer = setTimeout(() => reject(new Error('thread pressure fixture did not become ready')), 2000);
      pressure.stdout.on('data', (data: Buffer) => {
        output += data.toString(); if (!output.includes('\n')) return;
        clearTimeout(timer); try { resolve(parsed(output)); } catch (error) { reject(error); }
      });
      pressure.once('error', error => { clearTimeout(timer); reject(error); });
      pressure.once('close', () => { clearTimeout(timer); reject(new Error('thread pressure fixture exited before readiness')); });
    });
    assert.equal(outside.created, 128); assert.equal(outside.error, 0);
    await copyFile(executable, path.join(f.snapshotRoot, 'native-threads'));
    for (const name of ['entry.mjs', 'public.txt', 'native-threads']) await chmod(path.join(f.snapshotRoot, name), 0o400);
    await chmod(f.snapshotRoot, 0o500);
    running = await f.launch({ processes: 64 }); const result = await collect(running)();
    assert.equal(result.code, 0, result.stderr); const inside = parsed(result.stdout);
    assert.equal(inside.soft, 64); assert.equal(inside.hard, 64); assert.equal(inside.afterHard, 64);
    assert.equal(inside.raiseResult, -1); assert.equal(inside.raiseErrno, 1, 'namespace UID0 must not regain CAP_SYS_RESOURCE');
    assert.ok(Number(inside.created) > 0 && Number(inside.created) < 64); assert.equal(inside.error, 11, 'thread creation must reach EAGAIN at the unchanged NPROC bound');
    alive();
  } finally {
    if (running) await running.killTree();
    pressure.stdin.end(); let forced = false;
    const emergency = setTimeout(() => { forced = true; pressure.kill('SIGKILL'); }, 1000);
    try { await exited; } finally { clearTimeout(emergency); }
    await chmod(f.snapshotRoot, 0o700); await f.close();
    assert.equal(forced, false, 'the bounded pressure fixture must cleanly terminate');
  }
});
