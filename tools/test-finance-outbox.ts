import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIntegrityTestRuntime } from './integrity-test-runtime.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kontorRoot = path.resolve(process.env.BONNI_FINANCE_TEST_KONTOR_ROOT || path.join(root, '../queue-work/KontorApp'));
const fixture = await mkdtemp(path.join(tmpdir(), 'bonni-finance-client-'));
let runtime: Awaited<ReturnType<typeof createIntegrityTestRuntime>> | undefined;
async function command(args: string[], cwd: string, environment: NodeJS.ProcessEnv, timeoutMs: number, stream = false) {
  return new Promise<{ status: number | null; output: string; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [], stdout: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', chunk => { chunks.push(chunk); stdout.push(chunk); if (stream) process.stdout.write(chunk); }); child.stderr.on('data', chunk => { chunks.push(chunk); if (stream) process.stderr.write(chunk); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', status => { clearTimeout(timer); resolve({ status, output: Buffer.concat(chunks).toString('utf8'), stdout: Buffer.concat(stdout).toString('utf8') }); });
  });
}
try {
  const models = await readFile(path.join(kontorRoot, 'prisma/domains/kontorapp/kontorapp.prisma'), 'utf8');
  const modelsSha256 = createHash('sha256').update(models).digest('hex');
  // Only this disposable directory receives a generated runtime client. Neither
  // Core's generated client nor Kontor's declaration-only client is modified.
  await symlink(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  const schema = path.join(fixture, 'schema.prisma');
  await writeFile(schema, 'generator client {\n provider = "prisma-client-js"\n output = "./client"\n}\ndatasource db {\n provider = "postgresql"\n url = env("DATABASE_URL")\n}\n' + models);
  const cli = path.join(root, 'node_modules/prisma/build/index.js');
  const setupEnvironment = { ...process.env, DATABASE_URL: 'postgresql://unused@127.0.0.1:1/finance_fixture', PRISMA_GENERATE_SKIP_AUTOINSTALL: '1' };
  console.info('Preparing the disposable Kontor client from its unchanged application schema.');
  const generated = await command([cli, 'generate', '--schema', schema], root, setupEnvironment, 120_000);
  if (generated.status !== 0) throw Error('FINANCE_TEST_KONTOR_CLIENT_GENERATION_FAILED\n' + generated.output);
  const migration = await command([cli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'], root, setupEnvironment, 60_000);
  if (migration.status !== 0) throw Error('FINANCE_TEST_KONTOR_INSTALL_SQL_FAILED\n' + migration.output);
  // Prisma's default-schema prelude is outside an app's authority. The real
  // installer creates its fixed kontor schema and validates all remaining DDL.
  // Remove only this exact, known Prisma prelude, never arbitrary SQL commands.
  const installSql = migration.stdout.replace(/^-- CreateSchema\r?\nCREATE SCHEMA IF NOT EXISTS "public";\r?\n(?:\r?\n)?/, '');
  await writeFile(path.join(fixture, 'install.sql'), installSql);
  await writeFile(path.join(fixture, 'source.json'), JSON.stringify({ schema: 'bonni.finance-test-kontor/v1', modelsSha256, kontorRoot }) + '\n');

  runtime = await createIntegrityTestRuntime('integration');
  await runtime.startupSmoke();
  console.info('Running shared-engine finance acceptance against separate Core and Kontor databases.');
  const result = await command(['--import', 'tsx', '--test', '--test-reporter=tap', 'tests/finance-outbox.integration.ts', 'tests/finance-hospitality.integration.ts'], runtime.root, {
    ...runtime.environment, BONNI_FINANCE_TEST_KONTOR_ROOT: kontorRoot, BONNI_FINANCE_TEST_KONTOR_FIXTURE: fixture,
  }, 300_000, true);
  await writeFile(path.join(runtime.root, 'docs/verification/finance-outbox.log'), result.output);
  await writeFile(path.join(runtime.root, 'docs/verification/finance-outbox-fixture.json'), JSON.stringify({ schema: 'bonni.finance-test-fixture/v1', modelsSha256,
    separateDatabases: true, separateRuntimeRoles: true, generatedClientIsDisposable: true, status: result.status }, null, 2) + '\n');
  if (result.status !== 0) throw Error('FINANCE_OUTBOX_ACCEPTANCE_FAILED');
} finally {
  try { if (runtime) { try { await runtime.exportVerification(); } finally { await runtime.dispose(); } } }
  finally { await rm(fixture, { recursive: true, force: true }); }
}
