import EmbeddedPostgres from 'embedded-postgres';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { CORE_X_VERSION } from '../packages/contracts/dist/index.js';
import { resealIntegrityTestRuntime } from './integrity-test-runtime.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rightsOnly = process.argv.includes('--rights-only');
const sessionIndex = process.argv.indexOf('--integrity-test-session');
const integrityTestSession = sessionIndex < 0 ? undefined : process.argv[sessionIndex + 1];
if (sessionIndex >= 0 && (!integrityTestSession || process.argv.filter(value => value === '--integrity-test-session').length !== 1)) {
  throw new Error('INTEGRITY_TEST_SESSION_INVALID');
}
const workspace = await mkdtemp(join(tmpdir(), 'bonni-core-x-integration-'));
const port = await new Promise<number>(accept => {
  const server = createServer(); server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port; server.close(() => accept(port));
  });
});
const password = randomBytes(24).toString('base64url');
const db = new EmbeddedPostgres({ databaseDir: join(workspace, 'postgres'), user: 'core_x_test', password,
  port, persistent: false, autoRehydrateSymlinks: true,
  postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
const database = `postgresql://core_x_test:${password}@127.0.0.1:${port}/core_x_test?schema=core`;
const allowedHostKeys = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LD_LIBRARY_PATH', 'BONNI_TEST_CHROMIUM']);
const hostEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowedHostKeys.has(key)));
const testEnvFile = join(workspace, 'test.env');
await writeFile(testEnvFile, '');
const env: NodeJS.ProcessEnv = { ...hostEnvironment, MASTER_KEY: randomBytes(32).toString('hex'), MODULE_PRIVATE_DATA_SECRET: randomBytes(32).toString('hex'), DATABASE_URL: database,
  SERVER_DATABASE_URL: database, LOCAL_DATABASE_URL: database,
  BONNI_TEST_ADMIN_DATABASE_URL: database,
  DOTENV_CONFIG_PATH: testEnvFile, BONNI_ENV_FILE: testEnvFile,
  BONNI_MODULE_PACKAGE_ROOT: join(workspace, 'modules'), BONNI_PROGRAM_ROOT: root, BONNI_PROJECT_ROOT: root,
  BONNI_PRODUCT_ROOT: join(workspace, 'product'), BONNI_RUNTIME_STATE_ROOT: join(workspace, 'state'),
  BONNI_LOG_ROOT: join(workspace, 'logs'), BONNI_BOOTSTRAP_ADMIN_PASSWORD: 'Synthetic!CoreX2026',
  CONTACTS_TEST_DATABASE_URL: database.replace('/core_x_test?', '/contacts_test?'),
  FRONTEND_DIST_ROOT: join(root, 'apps/backend/public'), LOG_LEVEL: 'error' };
env.SYSTEM_VERSION = CORE_X_VERSION;
env.BONNI_SYSTEM_NAME = 'BoCo-Test';
await mkdir(join(root, 'docs/verification'), { recursive: true });
async function run(name: string, args: string[], cwd: string, extra: Record<string, string> = {}) {
  const log = join(root, 'docs/verification', name + '.log');
  const chunks: Buffer[] = [];
  const resultName = name === 'full-core-http' ? 'full-core-http-result.json' : name === 'rights-integrations-http' ? 'rights-integrations-result.json' : null;
  if (resultName) await rm(join(root, 'docs/verification', resultName), { force: true });
  const status = await new Promise<number | null>((accept, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => chunks.push(chunk)); child.stderr.on('data', chunk => chunks.push(chunk));
    child.once('error', reject); child.once('exit', accept);
  });
  const output = Buffer.concat(chunks).toString().replaceAll(password, '[synthetic-test-secret]');
  await writeFile(log, output);
  console.info(`${name}: ${status === 0 ? 'passed' : 'FAILED'}`);
  if (status !== 0) { console.error(output.slice(-8000)); throw new Error(name + '_FAILED'); }
  if (resultName) {
    const result = JSON.parse(await readFile(join(root, 'docs/verification', resultName), 'utf8'));
    if (name === 'rights-integrations-http' && result.redundancyDiagnostic?.consistent !== true) throw new Error('MIRROR_CONSISTENCY_CHECK_FAILED');
  }
  return output;
}
try {
  await db.initialise(); await db.start(); await db.createDatabase('core_x_test'); await db.createDatabase('contacts_test');
  console.info('Disposable PostgreSQL ready.');
  await run('database-bootstrap', ['--import', 'tsx', 'scripts/database/bootstrap-isolated-databases.ts'], join(root, 'apps/backend'));
  // Database fixture preparation may generate Prisma runtime files. Re-seal only
  // the explicitly authorized disposable test distribution, never this source checkout.
  if (integrityTestSession) await resealIntegrityTestRuntime(integrityTestSession);
  if (!rightsOnly) {
    await run('backend-regressions', ['--import', 'tsx', '--test', ...['contacts', 'core-loader-review03', 'core-review03', 'core-runtime-review04', 'customer-access.review02', 'customer-access', 'identities-http', 'identities', 'ressort-domain-isolation'].map(name => `tests/${name}.test.mjs`)], join(root, 'apps/backend'));
    await run('full-core-http', ['--import', 'tsx', 'tests/full-core.integration.ts'], root);
  }
  await run('rights-integrations-http', ['--import', 'tsx', 'tests/rights-and-integrations.integration.ts'], root);
  await run('mirror-prepare-existing', ['--import', 'tsx', 'tests/mirror-prepare.integration.ts'], root);
  await writeFile(join(root, 'docs/verification/integration-result.json'), JSON.stringify({ database: 'disposable-local-postgresql', bootstrap: true, backendRegressions: !rightsOnly, fullCoreHttp: !rightsOnly, rightsAndIntegrations: true, productionDataAccessed: false }, null, 2) + '\n');
} finally {
  await db.stop().catch(() => undefined); await rm(workspace, { recursive: true, force: true });
}
