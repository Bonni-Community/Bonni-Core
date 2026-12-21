import EmbeddedPostgres from 'embedded-postgres';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = await mkdtemp(join(tmpdir(), 'bonni-mirror-tests-'));
const port = await new Promise<number>(accept => { const socket = createServer(); socket.listen(0, '127.0.0.1', () => {
  const selected = (socket.address() as { port: number }).port; socket.close(() => accept(selected));
}); });
const password = randomBytes(24).toString('hex');
const db = new EmbeddedPostgres({ databaseDir: join(workspace, 'postgres'), user: 'mirror_test', password, port,
  persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
try {
  await db.initialise(); await db.start(); await db.createDatabase('mirror_source'); await db.createDatabase('mirror_target');
  const status = await new Promise<number | null>((accept, reject) => {
    const child = spawn(process.execPath, ['--import','tsx','--test','--test-reporter=tap',join(root,'tests/mirror-journal.integration.ts'),join(root,'tests/app-maintenance-domain.integration.ts'),join(root,'tests/stueberl-maintenance-domain.integration.ts'),join(root,'tests/hub-maintenance-domain.integration.ts')], {
      cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME,
        BONNI_MIRROR_TEST_DATABASE_URL: `postgresql://mirror_test:${password}@127.0.0.1:${port}/mirror_source` }, stdio: 'inherit',
    });
    child.once('error', reject); child.once('exit', accept);
  });
  if (status !== 0) process.exitCode = 1;
} finally { await db.stop().catch(() => undefined); await rm(workspace, { recursive: true, force: true }); }
