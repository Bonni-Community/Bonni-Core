/** Run normal test phases in a complete separately signed temporary distribution. */
import { spawn } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createIntegrityTestRuntime } from './integrity-test-runtime.ts';

const [mode, ...rest] = process.argv.slice(2);
if ((mode !== 'unit' && mode !== 'integration') || rest.length) {
  console.error('Usage: node tools/test-with-integrity.ts unit|integration'); process.exitCode = 1;
} else {
  const runtime = await createIntegrityTestRuntime(mode);
  let failure: unknown;
  const run = async (name: string, command: string, args: string[]) => {
    console.info(name + ': starting');
    const chunks: Buffer[] = []; let bytes = 0;
    const status = await new Promise<number | null>((accept, reject) => {
      const child = spawn(command, args, { cwd: runtime.root, env: runtime.environment, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
        bytes += chunk.length; if (bytes <= 64 * 1024 * 1024) chunks.push(chunk);
        else child.kill('SIGTERM');
      });
      child.once('error', reject); child.once('close', accept);
    });
    const output = Buffer.concat(chunks).toString('utf8');
    await writeFile(join(runtime.root, 'docs/verification', name + '.log'), output);
    console.info(name + ': ' + (status === 0 ? 'passed' : 'FAILED'));
    if (status !== 0) { console.error(output.slice(-8000)); throw new Error(name + '_FAILED'); }
  };
  try {
    await runtime.startupSmoke(); console.info('Signed runtime startup and fail-closed checks: passed');
    if (mode === 'unit') {
      const tests = (await readdir(join(runtime.root, 'tests'))).filter(name => name.endsWith('.test.ts')).sort();
      if (!tests.length) throw new Error('INTEGRITY_TEST_SUITE_EMPTY');
      await run('unit-tests', process.execPath, ['--import', 'tsx', '--test', ...tests.map(name => 'tests/' + name)]);
      await run('hub-installation-tests', process.execPath, ['--import', 'tsx', '--test',
        'apps/backend/tests/hub-addon-signature.test.mjs', 'apps/backend/tests/hub-database-runtime.test.mjs',
        'apps/backend/tests/certified-hub-prepare.test.mjs',
        'apps/backend/tests/addon-distribution-adapter.test.mjs', 'apps/backend/tests/standalone-addon-package.test.mjs',
        'apps/backend/tests/ressort-database-runtime.test.mjs']);
      await run('mirror-journal-tests', process.execPath, ['tools/test-mirror-journal.ts']);
      await run('frontend-tests', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test', '-w', '@bonni/core-frontend-x']);
    } else {
      await run('integration-tests', process.execPath, ['tools/test-integration.ts', '--integrity-test-session', runtime.sessionArgument]);
    }
  } catch (error) { failure = error; process.exitCode = 1; }
  finally {
    try { await runtime.exportVerification(); }
    finally { await runtime.dispose(); }
  }
  if (failure) console.error(failure instanceof Error ? failure.message : 'INTEGRITY_TEST_SUITE_FAILED');
}
