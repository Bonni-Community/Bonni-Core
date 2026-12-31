/** Run normal test phases in a complete separately signed temporary distribution. */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createIntegrityTestRuntime } from './integrity-test-runtime.ts';

const [mode, ...rest] = process.argv.slice(2);
if ((mode !== 'unit' && mode !== 'integration' && mode !== 'addon-probe' && mode !== 'interfaces' && mode !== 'compatibility') || rest.length) {
  console.error('Usage: node tools/test-with-integrity.ts unit|integration|addon-probe|interfaces|compatibility'); process.exitCode = 1;
} else {
  const runtime = await createIntegrityTestRuntime(mode === 'interfaces' || mode === 'compatibility' ? 'unit' : mode);
  let failure: unknown;
  const run = async (name: string, command: string, args: string[], extra: Record<string, string> = {}, expectedStatus = 0) => {
    console.info(name + ': starting');
    const chunks: Buffer[] = []; let bytes = 0;
    const log = join(runtime.root, 'docs/verification', name + '.log');
    writeFileSync(log, '', { mode: 0o600 });
    const status = await new Promise<number | null>((accept, reject) => {
      const child = spawn(command, args, { cwd: runtime.root, env: { ...runtime.environment, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
        bytes += chunk.length; if (bytes <= 64 * 1024 * 1024) {
          chunks.push(chunk);
          try { appendFileSync(log, chunk); }
          catch (error) { child.kill('SIGTERM'); reject(error); }
        }
        else child.kill('SIGTERM');
      });
      child.once('error', reject); child.once('close', accept);
    });
    const output = Buffer.concat(chunks).toString('utf8');
    await writeFile(log, output);
    console.info(name + ': ' + (status === expectedStatus ? 'passed' : 'FAILED'));
    if (status !== expectedStatus) { console.error(output.slice(-8000)); throw new Error(name + '_FAILED'); }
    return output;
  };
  try {
    await runtime.startupSmoke(); console.info('Signed runtime startup and fail-closed checks: passed');
    if (mode === 'interfaces' || mode === 'compatibility') {
      await run('public-interfaces', process.execPath, ['--import', './tools/fixtures/unit-worker-environment.mjs', '--import', 'tsx', '--test',
        'tests/core-api-preservation.test.ts', 'tests/core-x-service-contracts.test.ts', 'tests/module-service-versions.test.ts',
        'tests/published-interfaces.test.ts', 'tests/core-update-module-prisma.test.ts', 'tests/core-x-version-order.test.ts'], {
        BONNI_TEST_UNIT_LOG_ROOT: join(runtime.root, 'test-logs/public-interfaces'),
      });
      if (mode === 'compatibility') await run('public-consumer-compatibility', process.execPath, ['--import', './tools/fixtures/unit-worker-environment.mjs', '--import', 'tsx', '--test',
        'apps/backend/tests/core63-app-compatibility.test.mjs', 'apps/backend/tests/core63-local-source.test.mjs',
        'apps/backend/tests/ready-update-module-preservation.test.mjs', 'apps/backend/tests/core-update-module-probe.test.mjs',
        'apps/backend/tests/gourmet-compatibility.test.mjs', 'apps/backend/tests/gourmet-bundle-lifecycle.test.mjs',
        'apps/backend/tests/ressort-database-runtime.test.mjs', 'apps/backend/tests/x-runtime-dependencies.test.mjs'], {
        BONNI_TEST_UNIT_LOG_ROOT: join(runtime.root, 'test-logs/public-consumers'),
      });
    } else if (mode === 'unit') {
      const tests = (await readdir(join(runtime.root, 'tests'))).filter(name => name.endsWith('.test.ts')).sort();
      if (!tests.length) throw new Error('INTEGRITY_TEST_SUITE_EMPTY');
      await run('unit-tests', process.execPath, ['--import', './tools/fixtures/unit-worker-environment.mjs', '--import', 'tsx',
        '--test', '--test-concurrency=4', ...tests.map(name => 'tests/' + name)], {
        BONNI_TEST_UNIT_LOG_ROOT: join(runtime.environment.BONNI_LOG_ROOT || join(runtime.root, 'test-logs'), 'unit-files'),
      });
      await run('mirror-journal-tests', process.execPath, ['tools/test-mirror-journal.ts']);
      await run('frontend-tests', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test', '-w', '@bonni/core-frontend-x']);
    } else if (mode === 'addon-probe') {
      const { CHECKS } = await import(pathToFileURL(join(runtime.root, 'apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs')).href) as { CHECKS: readonly string[] };
      assert.equal(CHECKS.length, 17);
      // An existing directory is an invalid env file. Successful probing proves
      // that the protected CLI branches before dotenv and database startup.
      const probeEnvironment = { BONNI_ENV_FILE: runtime.root, DATABASE_URL: 'synthetic-probe://must-not-connect' };
      const entry = 'apps/api/dist/main.js';
      const output = await run('addon-runtime-probe', process.execPath, [entry, '--addon-runtime-probe'], probeEnvironment);
      const result = JSON.parse(output.trim()) as { schema: string; ready: boolean; profile: string; checks: Record<string, boolean>; failedChecks: string[] };
      assert.deepEqual(Object.keys(result).sort(), ['schema', 'ready', 'profile', 'checks', 'failedChecks'].sort());
      assert.equal(result.schema, 'bonni.addon-runtime-probe/v1'); assert.equal(result.ready, true); assert.equal(result.profile, 'native');
      assert.deepEqual(Object.keys(result.checks), [...CHECKS]); assert.deepEqual(result.failedChecks, []);
      for (const name of CHECKS) assert.equal(result.checks[name], true);
      const invalid = await run('addon-runtime-probe-invalid-profile', process.execPath, [entry, '--addon-runtime-probe'],
        { ...probeEnvironment, BONNI_ADDON_DOCKER_PROFILE: 'synthetic-invalid-profile' }, 1);
      const rejected = JSON.parse(invalid.trim()) as { ready: boolean; profile: string; checks: Record<string, boolean> };
      assert.equal(rejected.ready, false); assert.equal(rejected.profile, 'invalid');
      assert.equal(rejected.checks.parentPolicy, false); assert.equal(rejected.checks.hostBootstrap, false);
      assert.equal(invalid.includes('synthetic-invalid-profile'), false);
      const malformed = await run('addon-runtime-probe-invalid-arguments', process.execPath, [entry, '--addon-runtime-probe', 'unexpected'], probeEnvironment, 1);
      assert.equal(malformed.trim(), 'BONNI_ADDON_PROBE_ARGUMENTS_INVALID');
      await writeFile(join(runtime.root, 'docs/verification/addon-runtime-probe-result.json'), JSON.stringify({
        ...result, protectedCompiledEntry: true, invalidEnvironmentFileIgnored: true, invalidProfileBlocked: true, invalidArgumentsBlocked: true,
      }, null, 2) + '\n');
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
