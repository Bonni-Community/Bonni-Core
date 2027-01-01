import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, lstat, chmod, rm, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { publishBackupArchiveReadAccess } from '../apps/backend/scripts/backup/restore-host-runtime.mjs';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-archive-access-')); t.after(() => rm(root, { recursive: true, force: true }));
  const backupRoot = path.join(root, 'backups'), folder = path.join(backupRoot, 'group'), archiveRoot = path.join(folder, 'backup-access-proof');
  const database = path.join(archiveRoot, 'database'); await mkdir(database, { recursive: true, mode: 0o700 });
  const files = [path.join(database, 'database.dump'), path.join(archiveRoot, 'manifest.json')];
  for (const file of files) await writeFile(file, 'sealed synthetic archive bytes', { mode: 0o600 });
  const profile = path.join(root, 'private-profile.json'), journal = path.join(root, 'private-journal.json');
  await writeFile(profile, 'synthetic private profile', { mode: 0o600 }); await writeFile(journal, 'synthetic private journal', { mode: 0o600 });
  return { root, backupRoot, folder, archiveRoot, database, files, profile, journal };
}

test('explicit runtime group gets archive read/traverse permission while the maintenance owner keeps all write permission', async t => {
  const f = await fixture(t), gid = process.getgid?.() ?? 0, owner = (await lstat(f.files[0]!)).uid;
  assert.equal((await publishBackupArchiveReadAccess({ backupRoot: f.backupRoot, archiveRoot: f.archiveRoot, runtimeGid: gid })).published, true);
  for (const file of f.files) { const state = await lstat(file); assert.equal(state.uid, owner); assert.equal(state.gid, gid); assert.equal(state.mode & 0o777, 0o640); assert.equal(state.mode & 0o022, 0); assert.equal(await readFile(file, 'utf8'), 'sealed synthetic archive bytes'); }
  for (const directory of [f.backupRoot, f.folder, f.archiveRoot, f.database]) { const state = await lstat(directory); assert.equal(state.uid, owner); assert.equal(state.gid, gid); assert.equal(state.mode & 0o777, 0o750); assert.equal(state.mode & 0o022, 0); }
  for (const privateFile of [f.profile, f.journal]) assert.equal((await lstat(privateFile)).mode & 0o777, 0o600);
  // Cross-UID execution is optional; no privilege escalation or chown is used.
  if (process.getuid?.() === 0) {
    await chmod(f.root, 0o755);
    const script = `import fs from 'node:fs/promises';const [file,archive,profile]=process.argv.slice(1);const denied=async work=>{try{await work();return false;}catch(e){if(e.code!=='EACCES'&&e.code!=='EPERM')throw e;return true;}};console.log(JSON.stringify({read:(await fs.readFile(file,'utf8'))==='sealed synthetic archive bytes',write:await denied(()=>fs.writeFile(file,'forbidden',{flag:'r+'})),append:await denied(()=>fs.writeFile(archive+'/forbidden','x',{flag:'wx'})),private:await denied(()=>fs.readFile(profile))}));`;
    const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => { const child = spawn(process.execPath, ['--input-type=module', '--eval', script, f.files[0]!, f.archiveRoot, f.profile], { cwd: f.root, uid: 1002, gid, stdio: ['ignore', 'pipe', 'pipe'] }); let output = ''; child.stdout.on('data', chunk => { output += String(chunk); }); child.stderr.on('data', chunk => { output += String(chunk); }); child.once('error', reject); child.once('close', code => resolve({ code, output })); });
    assert.equal(result.code, 0, result.output); assert.deepEqual(JSON.parse(result.output), { read: true, write: true, append: true, private: true });
  }
});

test('without an explicit runtime group existing archive privacy stays unchanged', async t => {
  const f = await fixture(t); assert.equal((await publishBackupArchiveReadAccess({ backupRoot: f.backupRoot, archiveRoot: f.archiveRoot })).published, false);
  assert.equal((await lstat(f.archiveRoot)).mode & 0o777, 0o700); for (const file of f.files) assert.equal((await lstat(file)).mode & 0o777, 0o600);
});

test('archive publication rejects credential aliases and paths outside the bound backup root', async t => {
  const f = await fixture(t), gid = process.getgid?.() ?? 0;
  await assert.rejects(publishBackupArchiveReadAccess({ backupRoot: f.backupRoot, archiveRoot: f.root, runtimeGid: gid }), { code: 'RESTORE_BACKUP_ACCESS_ROOT_INVALID' });
  if (process.platform !== 'win32') { const alias = path.join(f.archiveRoot, 'private-alias'); await symlink(f.profile, alias); await assert.rejects(publishBackupArchiveReadAccess({ backupRoot: f.backupRoot, archiveRoot: f.archiveRoot, runtimeGid: gid }), { code: 'RESTORE_BACKUP_ACCESS_UNSAFE' }); await rm(alias); await link(f.profile, alias); await assert.rejects(publishBackupArchiveReadAccess({ backupRoot: f.backupRoot, archiveRoot: f.archiveRoot, runtimeGid: gid }), { code: 'RESTORE_BACKUP_ACCESS_UNSAFE' }); }
  assert.equal((await lstat(f.profile)).mode & 0o777, 0o600); assert.equal(await readFile(f.profile, 'utf8'), 'synthetic private profile');
});

test('Docker profile binds archive readability to the actual emergency runtime GID', async () => {
  const { validateDockerRestoreRuntimeGroup } = await import(new URL('../apps/backend/scripts/runtime/validate-restore-profile-host.mjs', import.meta.url).href) as { validateDockerRestoreRuntimeGroup(profile: unknown): void };
  assert.match(await readFile(new URL('../apps/backend/Dockerfile', import.meta.url), 'utf8'), /useradd --uid 1002 --gid 1000 --no-create-home bonni-emergency/u);
  assert.doesNotThrow(() => validateDockerRestoreRuntimeGroup({ runtimeGid: 1000 }));
  for (const runtimeGid of [undefined, '1000', 1002, -1, 0]) assert.throws(() => validateDockerRestoreRuntimeGroup({ runtimeGid }), /RESTORE_DOCKER_RUNTIME_GID_REQUIRED/u);
});
