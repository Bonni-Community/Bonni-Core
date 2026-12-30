import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createIntegrityTestRuntime } from './integrity-test-runtime.ts';

// The same signed full-Core distribution and real bootstrap, without rerunning
// unrelated browser/rights phases while developing the new recovery contract.
const runtime = await createIntegrityTestRuntime('integration');
let failure: unknown;
try {
  await runtime.startupSmoke();
  const chunks: Buffer[] = []; let bytes = 0;
  const status = await new Promise<number | null>((accept, reject) => {
    const child = spawn(process.execPath, ['tools/test-integration.ts', '--emergency-only', '--integrity-test-session', runtime.sessionArgument], {
      cwd: runtime.root, env: runtime.environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const deadline = setTimeout(() => child.kill('SIGTERM'), 180_000);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= 64 * 1024 * 1024) { chunks.push(chunk); process.stdout.write(chunk); }
      else child.kill('SIGTERM');
    });
    child.once('error', error => { clearTimeout(deadline); reject(error); });
    child.once('close', result => { clearTimeout(deadline); accept(result); });
  });
  await writeFile(join(runtime.root, 'docs/verification/emergency-admin-acceptance.log'), Buffer.concat(chunks).toString('utf8'));
  if (status !== 0) throw new Error('EMERGENCY_ADMIN_ACCEPTANCE_FAILED');
} catch (error) { failure = error; process.exitCode = 1; }
finally { try { await runtime.exportVerification(); } finally { await runtime.dispose(); } }
if (failure) console.error(failure instanceof Error ? failure.message : 'EMERGENCY_ADMIN_ACCEPTANCE_FAILED');
