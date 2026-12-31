import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), chunks: Buffer[] = [];
const status = await new Promise<number | null>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', 'tests/emergency-auth-store.test.ts', 'tests/emergency-database-access.test.ts', 'tests/emergency-auth-acl.integration.ts'], {
    cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = setTimeout(() => child.kill('SIGTERM'), 120000);
  child.stdout.on('data', (chunk: Buffer) => { chunks.push(chunk); process.stdout.write(chunk); });
  child.stderr.on('data', (chunk: Buffer) => { chunks.push(chunk); process.stderr.write(chunk); });
  child.once('error', error => { clearTimeout(deadline); reject(error); });
  child.once('close', code => { clearTimeout(deadline); resolve(code); });
});
await mkdir(path.join(root, 'docs/verification'), { recursive: true });
await writeFile(path.join(root, 'docs/verification/emergency-auth-acl.log'), Buffer.concat(chunks).toString('utf8'));
if (status !== 0) throw Error('EMERGENCY_AUTH_ACL_ACCEPTANCE_FAILED');
