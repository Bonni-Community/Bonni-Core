import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptUrl = new URL('../apps/backend/scripts/backup/restore-pending.mjs', import.meta.url);
const script = fileURLToPath(scriptUrl);
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const bytes = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-pending-restore-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storage = path.join(root, 'storage'), system = path.join(storage, 'system');
  const id = 'backup-20261224T120000Z-01234567', backup = path.join(system, 'backups', id);
  const request = path.join(system, 'restore-request.json'), result = path.join(system, 'restore-result.json');
  await mkdir(path.join(backup, 'database'), { recursive: true });
  const controlledDump = 'controlled process/file fixture; not a PostgreSQL restoration test';
  await writeFile(path.join(backup, 'database', 'database.dump'), controlledDump);
  const manifest = { schemaVersion: 1, id, status: 'completed', createdAt: '2026-12-24T12:00:00.000Z',
    files: [{ path: 'database/database.dump', sizeBytes: Buffer.byteLength(controlledDump), sha256: digest(controlledDump) }] };
  await writeFile(path.join(backup, 'manifest.json'), bytes(manifest));
  const pending = { schemaVersion: 1, backupId: id, backupPath: backup, requestedAt: '2026-12-24T12:01:00.000Z',
    status: 'pending-restart', safetyBackupId: 'backup-safety-proof' };
  const env: NodeJS.ProcessEnv = { ...process.env, BONNI_STORAGE_ROOT: storage, BONNI_BACKUP_ROOT: path.dirname(backup),
    DATABASE_URL: 'postgresql://controlled:controlled@127.0.0.1:1/restore_fixture', SYSTEM_SLOT_ROLE: 'active' };
  for (const key of ['BONNI_CAPTURE_HOST_SOCKET', 'BONNI_CAPTURE_HOST_TOKEN_FILE', 'BONNI_CAPTURE_CORE_CALLBACK_SOCKET', 'BONNI_CAPTURE_CORE_CALLBACK_TOKEN_FILE']) delete env[key];
  return { root, storage, system, id, backup, request, result, manifest, pending, env };
}
function launch(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); }); child.stderr.on('data', chunk => { output += String(chunk); });
  const done = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    child.once('error', reject); child.once('close', code => resolve({ code, output }));
  });
  return { child, done };
}
async function boot(f: Fixture) {
  const result = await launch([script], f.env).done;
  if (result.code === 0) {
    const probe = await launch(['--input-type=module', '-e', "import{writeFileSync}from'node:fs';writeFileSync(process.env.START_PROBE,'started')"],
      { ...f.env, START_PROBE: path.join(f.root, 'backend-started') }).done;
    assert.equal(probe.code, 0, probe.output);
  }
  return result;
}
async function notStarted(f: Fixture) { await assert.rejects(stat(path.join(f.root, 'backend-started')), { code: 'ENOENT' }); }
async function inspect(f: Fixture) {
  return launch(['--input-type=module', '-e', `import{inspectPendingRestoreStart}from${JSON.stringify(scriptUrl.href)};console.log(JSON.stringify(await inspectPendingRestoreStart()))`], f.env).done;
}
async function fakePostgres(f: Fixture, mode: 'ok' | 'fail' | 'wait') {
  const bin = path.join(f.root, 'bin'); await mkdir(bin);
  const invocation = path.join(f.root, 'pg-invocations'), running = path.join(f.root, 'pg-running.json');
  await writeFile(path.join(bin, 'pg_restore'), `#!${process.execPath}\nimport{appendFileSync,readFileSync,writeFileSync}from'node:fs';
appendFileSync(process.env.FIXTURE_PG_CALLS,'pg_restore\\n');
writeFileSync(process.env.FIXTURE_PG_RUNNING,JSON.stringify({pid:process.pid,request:JSON.parse(readFileSync(process.env.FIXTURE_RESTORE_REQUEST,'utf8'))}));
if(process.env.FIXTURE_PG_MODE==='fail')process.exit(31);
if(process.env.FIXTURE_PG_MODE==='wait')setTimeout(()=>{},30000);
`, { mode: 0o700 });
  Object.assign(f.env, { PATH: bin + path.delimiter + (process.env.PATH || ''), FIXTURE_PG_CALLS: invocation,
    FIXTURE_PG_RUNNING: running, FIXTURE_RESTORE_REQUEST: f.request, FIXTURE_PG_MODE: mode });
  return { invocation, running };
}

test('absent request permits actual CLI boot and importing the exported inspector performs no restore', async t => {
  const f = await fixture(t);
  const checked = await inspect(f); assert.equal(checked.code, 0, checked.output); assert.deepEqual(JSON.parse(checked.output), { state: 'absent' });
  const result = await boot(f); assert.equal(result.code, 0, result.output);
  assert.equal(await readFile(path.join(f.root, 'backend-started'), 'utf8'), 'started');
});

test('failed, running, unknown and malformed pending records block every subsequent real process start', async t => {
  const f = await fixture(t);
  for (const status of ['failed', 'running', 'restoring', 'unknown', '', 'completed']) {
    const raw = bytes({ ...f.pending, status }); await writeFile(f.request, raw);
    const result = await boot(f); assert.notEqual(result.code, 0, status); await notStarted(f);
    assert.equal(await readFile(f.request, 'utf8'), raw, 'a blocked latch must not be silently rewritten or removed');
  }
  for (const raw of ['null', '[]', '{}', '{broken', ' '.repeat(64 * 1024 + 1)]) {
    await writeFile(f.request, raw); assert.notEqual((await boot(f)).code, 0); await notStarted(f);
    assert.equal(await readFile(f.request, 'utf8'), raw);
  }
});

test('a symlink cannot turn the pending latch into an absent or successful request', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), target = path.join(f.root, 'foreign.json');
  await writeFile(target, bytes(f.pending)); await symlink(target, f.request);
  assert.notEqual((await boot(f)).code, 0); await notStarted(f); assert.equal(await readFile(target, 'utf8'), bytes(f.pending));
});

test('a legacy completed receipt remains inspectable but never substitutes for the host database-bound launch proof', async t => {
  const f = await fixture(t);
  const completed = { ...f.pending, status: 'completed', operationId: randomUUID(), startedAt: '2026-12-24T12:02:00.000Z',
    backupManifestSha256: digest(bytes(f.manifest)), restoredAt: '2026-12-24T12:03:00.000Z' };
  const requestBytes = bytes(completed);
  const receipt = { schemaVersion: 2, status: 'completed', ok: true, backupId: f.id, safetyBackupId: f.pending.safetyBackupId,
    operationId: completed.operationId, requestSha256: digest(requestBytes), backupManifestSha256: completed.backupManifestSha256, restoredAt: completed.restoredAt };
  for (const invalid of [{ ok: true, backupId: f.id, restoredAt: completed.restoredAt },
    { ...receipt, operationId: randomUUID() }, { ...receipt, requestSha256: '0'.repeat(64) },
    { ...receipt, backupManifestSha256: '1'.repeat(64) }, { ...receipt, backupId: 'backup-foreign' }, { ...receipt, status: 'failed' }]) {
    await writeFile(f.request, requestBytes); await writeFile(f.result, bytes(invalid));
    assert.notEqual((await boot(f)).code, 0); await notStarted(f); assert.equal(await readFile(f.request, 'utf8'), requestBytes);
  }
  await writeFile(f.result, bytes(receipt)); const proof = await inspect(f); assert.equal(proof.code, 0, proof.output);
  assert.equal(JSON.parse(proof.output).state, 'completed');
  assert.notEqual((await boot(f)).code, 0); await notStarted(f); assert.equal(await readFile(f.request, 'utf8'), requestBytes);
});

test('pending domain/erasure/slot variants are handed off without any backend-side destructive action', async t => {
  const f = await fixture(t);
  for (const kind of ['domains', 'erasure', 'role']) {
    await writeFile(f.request, bytes(f.pending));
    await writeFile(path.join(f.backup, 'manifest.json'), bytes({ ...f.manifest, ...(kind === 'domains' ? { domainDatabases: [{ domain: 'stueberl', relativePath: 'domains/stueberl.dump' }] } : {}) }));
    if (kind === 'erasure') await writeFile(path.join(f.system, 'erasure-ledger.json'), bytes({ entries: [{ completedAt: '2026-12-24T12:01:00.000Z' }] }));
    f.env.SYSTEM_SLOT_ROLE = kind === 'role' ? 'candidate' : 'active';
    const result = await boot(f); assert.notEqual(result.code, 0, result.output); await notStarted(f);
    assert.equal(JSON.parse(await readFile(f.request, 'utf8')).status, 'pending-restart');
    assert.notEqual((await boot(f)).code, 0); await notStarted(f);
    await rm(path.join(f.system, 'erasure-ledger.json'), { force: true });
  }
});

test('a pending proposal never executes pg_restore, including when a legacy slot claims active authority', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), command = await fakePostgres(f, 'fail'); await writeFile(f.request, bytes(f.pending));
  for (const role of ['active', 'previous', 'candidate', 'emergency']) {
    f.env.SYSTEM_SLOT_ROLE = role;
    const result = await boot(f); assert.notEqual(result.code, 0); assert.match(result.output, /RESTORE_HOST_RECEIVER_REQUIRED/u); await notStarted(f);
    await assert.rejects(stat(command.invocation), { code: 'ENOENT' });
    assert.equal(await readFile(f.request, 'utf8'), bytes(f.pending));
  }
});

test('running cannot be reopened by a stale success receipt or request/environment markers', async t => {
  const f = await fixture(t); await writeFile(f.request, bytes({ ...f.pending, status: 'running', operationId: randomUUID() }));
  await writeFile(f.result, bytes({ ok: true, backupId: f.id, status: 'completed', restoredAt: new Date().toISOString() }));
  Object.assign(f.env, { RESTORE_COMPLETED: 'true', BONNI_RESTORE_APPROVED: '1', SYSTEM_SLOT_ROLE: 'active' });
  assert.notEqual((await boot(f)).code, 0); await notStarted(f);
  assert.equal(JSON.parse(await readFile(f.request, 'utf8')).status, 'running');
});

test('the exported restore function also requires the actual host receiver and cannot bypass the CLI gate', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), command = await fakePostgres(f, 'ok'); await writeFile(f.request, bytes(f.pending));
  const result = await launch(['--input-type=module', '-e', `import{restorePendingBackup}from${JSON.stringify(scriptUrl.href)};await restorePendingBackup()`], f.env).done;
  assert.notEqual(result.code, 0); assert.match(result.output, /RESTORE_HOST_RECEIVER_REQUIRED/u);
  await assert.rejects(stat(command.invocation), { code: 'ENOENT' });
});
