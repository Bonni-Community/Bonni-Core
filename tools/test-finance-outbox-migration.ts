import { spawn } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chunks: Buffer[] = [];
const status = await new Promise<number | null>((resolveStatus, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', 'tests/finance-outbox-migration.integration.ts'], {
    cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = setTimeout(() => child.kill('SIGTERM'), 120_000);
  child.stdout.on('data', chunk => { chunks.push(chunk); process.stdout.write(chunk); });
  child.stderr.on('data', chunk => { chunks.push(chunk); process.stderr.write(chunk); });
  child.once('error', error => { clearTimeout(deadline); reject(error); });
  child.once('close', result => { clearTimeout(deadline); resolveStatus(result); });
});
await mkdir(join(root, 'docs/verification'), { recursive: true });
await writeFile(join(root, 'docs/verification/finance-outbox-migration.log'), Buffer.concat(chunks).toString('utf8'));
if (status !== 0) throw new Error('FINANCE_OUTBOX_MIGRATION_ACCEPTANCE_FAILED');
