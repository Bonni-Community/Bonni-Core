import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chunks: Buffer[] = [];
const status = await new Promise<number | null>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', 'tests/finance-upgrade.test.ts', 'tests/finance-upgrade.integration.ts'], {
    cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const timer = setTimeout(() => child.kill('SIGTERM'), 120_000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { chunks.push(chunk); process.stdout.write(chunk); });
  child.once('error', error => { clearTimeout(timer); reject(error); });
  child.once('close', code => { clearTimeout(timer); resolve(code); });
});
await mkdir(path.join(root, 'docs/verification'), { recursive: true });
await writeFile(path.join(root, 'docs/verification/finance-upgrade.log'), Buffer.concat(chunks).toString('utf8'));
if (status !== 0) throw new Error('FINANCE_UPGRADE_ACCEPTANCE_FAILED');
