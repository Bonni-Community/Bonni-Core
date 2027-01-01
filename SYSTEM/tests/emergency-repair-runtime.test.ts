import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('emergency repair ports retain pure reads and bind the prepared program rollback to a real local receiver', { timeout: 60_000 }, async () => {
  const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const environment = { ...process.env };
    // This is a separate disposable test process, not another worker inside
    // the parent's Node runner. Inheriting its marker silently skips all cases.
    delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', '--test',
      fileURLToPath(new URL('./fixtures/emergency-repair-runtime.mjs', import.meta.url))], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const collect = (chunk: Buffer) => { if (output.length < 128 * 1024) output += chunk.toString('utf8'); };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const timer = setTimeout(() => child.kill('SIGTERM'), 55_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, output }); });
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /# fail 0|ℹ fail 0/u);
  assert.match(result.output, /# pass 8\b|ℹ pass 8\b/u);
});
