import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIntegrityTestRuntime } from './integrity-test-runtime.ts';

const binary = process.env.BONNI_TEST_REDIS_BINARY;
if (!binary || !path.isAbsolute(binary)) throw Error('BONNI_TEST_REDIS_BINARY_REQUIRED');
console.info('Preparing the signed disposable queue acceptance runtime.');
const runtime = await createIntegrityTestRuntime('integration');
try {
  await runtime.startupSmoke();
  console.info('Running real PostgreSQL/Redis queue acceptance.');
  const chunks: Buffer[] = [];
  const status = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', 'tests/registered-pdf-queue.integration.ts'], {
      cwd: runtime.root, env: { ...runtime.environment, BONNI_TEST_REDIS_BINARY: binary }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), 240_000);
    child.stdout.on('data', chunk => { chunks.push(chunk); process.stdout.write(chunk); });
    child.stderr.on('data', chunk => { chunks.push(chunk); process.stderr.write(chunk); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', status => { clearTimeout(timer); resolve(status); });
  });
  const output = Buffer.concat(chunks).toString('utf8');
  await writeFile(path.join(runtime.root, 'docs/verification/registered-pdf-queue.log'), output);
  if (status !== 0) throw Error('REGISTERED_PDF_QUEUE_ACCEPTANCE_FAILED');
} finally {
  try { await runtime.exportVerification(); }
  finally { await runtime.dispose(); }
}
