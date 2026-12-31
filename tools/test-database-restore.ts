import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.BONNI_RESTORE_TEST_PG_BIN || !path.isAbsolute(process.env.BONNI_RESTORE_TEST_PG_BIN))
  throw new Error('BONNI_RESTORE_TEST_PG_BIN_REQUIRED: PostgreSQL 17 postgres/initdb/pg_dump/pg_restore/psql');
const owningAppRoot = process.env.BONNI_RESTORE_TEST_STUEBERL_ROOT;
if (owningAppRoot !== undefined && (!owningAppRoot || !path.isAbsolute(owningAppRoot)))
  throw new Error('BONNI_RESTORE_TEST_STUEBERL_ROOT_REQUIRED: matching owning StueberlApp repository');
const files = [
  'postgres-restore-driver.integration.ts',
  'full-cohort-cutover.integration.ts',
  'restore-host.integration.ts', 'restore-files.test.ts', 'restore-operation.test.ts',
  'postgres-cohort-driver.test.ts', 'restore-launch-gate.test.ts', 'restore-host-profile.test.ts',
  'restore-receiver.test.ts', 'pending-restore-start-gate.test.ts', 'docker-restore-bridge.test.ts',
  'backup-archive-access.test.ts',
  'app-realtime-admission-publication.test.ts', 'app-realtime-initial-reader.test.ts',
];
if (owningAppRoot) files.push('restore-app-participants.integration.ts', 'app-realtime-host-admission.integration.ts');
const chunks: Buffer[] = [];
let bytes = 0;
if (!owningAppRoot) {
  const notice = Buffer.from('owning Stueberl host integration not requested\n');
  chunks.push(notice); bytes += notice.length; process.stdout.write(notice);
}
const status = await new Promise<number | null>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1', ...files.map(file => `tests/${file}`)], {
    cwd: root, env: { ...process.env, CHECKPOINT_DISABLE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let killDeadline: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { child.kill('SIGTERM'); killDeadline ??= setTimeout(() => child.kill('SIGKILL'), 5_000); };
  const deadline = setTimeout(stop, 600_000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes <= 64 * 1024 * 1024) { chunks.push(chunk); process.stdout.write(chunk); }
    else stop();
  });
  child.once('error', error => { clearTimeout(deadline); clearTimeout(killDeadline); reject(error); });
  child.once('close', code => { clearTimeout(deadline); clearTimeout(killDeadline); resolve(code); });
});
const directory = path.join(root, 'docs/verification');
await mkdir(directory, { recursive: true });
await writeFile(path.join(directory, 'database-restore-acceptance.log'), Buffer.concat(chunks).toString('utf8'));
if (status !== 0 || bytes > 64 * 1024 * 1024) throw new Error('DATABASE_RESTORE_ACCEPTANCE_FAILED');
