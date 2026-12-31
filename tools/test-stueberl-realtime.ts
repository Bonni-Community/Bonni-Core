import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = path.resolve(process.env.BONNI_STUEBERL_REALTIME_APP_ROOT || path.join(root, '../stueberlapp/apps/app/stueberlapp'));
const fixture = await mkdtemp(path.join(tmpdir(), 'bonni-stueberl-realtime-client-'));
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
async function command(args: string[], environment: NodeJS.ProcessEnv, timeoutMs: number, stream = false) {
  return new Promise<{ status: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = []; let bytes = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    for (const output of [child.stdout, child.stderr]) output.on('data', chunk => {
      bytes += chunk.length; if (bytes > 32 * 1024 * 1024) child.kill('SIGKILL'); else chunks.push(chunk);
      if (stream) process.stdout.write(chunk);
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', status => { clearTimeout(timer); resolve({ status, output: Buffer.concat(chunks).toString('utf8') }); });
  });
}
try {
  const { default: manifest } = await import(pathToFileURL(path.join(appRoot, 'manifest.ts')).href);
  const { readAppSchemaUpgrade } = await import(new URL('../apps/backend/scripts/apps/app-schema-contract.mjs', import.meta.url).href);
  // The actual installation contract blocks stale descriptor/source hashes
  // before generation or any database connection.
  const migration = await readAppSchemaUpgrade(appRoot, 'app.stueberlapp', manifest.metadata.database);
  if (!migration || !migration.contract.tables.some((table: { name: string }) => table.name === 'StueberlRealtimeState')) throw Error('STUEBERL_REALTIME_INSTALLATION_CONTRACT_NOT_READY');
  const directory = path.join(appRoot, 'prisma/domains/stueberlapp'), sources: Array<[string, string]> = [];
  async function visit(current: string) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw Error('STUEBERL_REALTIME_SCHEMA_SYMLINK');
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile() && entry.name.endsWith('.prisma')) sources.push([path.relative(directory, file).split(path.sep).join('/'), await readFile(file, 'utf8')]);
    }
  }
  await visit(directory); sources.sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
  if (hash(JSON.stringify(sources)) !== migration.plan.source.sha256) throw Error('STUEBERL_REALTIME_SCHEMA_CHANGED');
  const models = sources.map(([name, text]) => '// ' + name + '\n' + text).join('\n\n');
  await symlink(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  const schema = path.join(fixture, 'schema.prisma');
  await writeFile(schema, 'generator client {\n provider = "prisma-client-js"\n output = "./client"\n}\ndatasource db {\n provider = "postgresql"\n url = env("DATABASE_URL")\n}\n' + models);
  console.info('Preparing a disposable client from the complete, installation-validated Stüberl schema.');
  const generated = await command([path.join(root, 'node_modules/prisma/build/index.js'), 'generate', '--schema', schema], {
    ...process.env, DATABASE_URL: 'postgresql://unused@127.0.0.1:1/not_used', PRISMA_GENERATE_SKIP_AUTOINSTALL: '1',
  }, 120_000);
  if (generated.status !== 0) throw Error('STUEBERL_REALTIME_TEMP_CLIENT_FAILED\n' + generated.output);
  // Bundle the actual shared V1/V2 projection without modifying the App tree.
  // No Core runtime, database or Hub port is instantiated by this projection.
  await build({ entryPoints: [path.join(appRoot, 'backend/src/core/modules/bar/bar.repository.ts')], outfile: path.join(fixture, 'projection.mjs'),
    bundle: true, platform: 'node', format: 'esm', packages: 'external', nodePaths: [path.join(root, 'node_modules')],
    alias: { '@prisma/client': path.join(fixture, 'client/index.js') },
    banner: { js: 'import {createRequire as testRequire} from "node:module";import {fileURLToPath as testFile} from "node:url";import {dirname as testDir} from "node:path";const require=testRequire(import.meta.url);const __filename=testFile(import.meta.url);const __dirname=testDir(__filename);' },
    plugins: [{ name: 'actual-app-workspaces', setup(builder) {
      builder.onResolve({ filter: /^@bonni\/(?:stueberl-domain-x|stueberl-contracts-x|core-http)(?:\/|$)/ }, async args => {
        const [, name, ...subpath] = args.path.split('/');
        const local = name === 'stueberl-domain-x' ? 'domain' : name === 'stueberl-contracts-x' ? 'contracts' : 'core-http';
        const packageRoot = path.resolve(appRoot, '../../../packages', local);
        const metadata = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
        const entry = metadata.exports[subpath.length ? './' + subpath.join('/') : '.'];
        const file = (typeof entry === 'string' ? entry : entry.import || entry.default).replace('./dist/', './src/').replace(/\.js$/, '.ts');
        return { path: path.resolve(packageRoot, file) };
      });
    } }], logLevel: 'silent' });
  const products = await Promise.all(['open-tabs-database.ts', 'open-tabs-provider.ts'].map(async name => ({ name,
    sha256: hash(await readFile(path.join(appRoot, 'backend/src/system/realtime', name))) })));
  await writeFile(path.join(fixture, 'source.json'), JSON.stringify({ schema: 'bonni.stueberl-realtime-test/v1', appRoot,
    sourceSha256: migration.plan.source.sha256, modelsSha256: hash(models), installationSha256: migration.sha256, products }) + '\n');
  console.info('Running real PostgreSQL acceptance using the App runtime role.');
  const result = await command(['--import', 'tsx', '--test', '--test-reporter=tap', 'tests/stueberl-realtime.integration.ts'], {
    ...process.env, BONNI_STUEBERL_REALTIME_APP_ROOT: appRoot, BONNI_STUEBERL_REALTIME_FIXTURE: fixture,
  }, 240_000, true);
  await mkdir(path.join(root, 'docs/verification'), { recursive: true });
  await writeFile(path.join(root, 'docs/verification/stueberl-realtime.log'), result.output);
  await writeFile(path.join(root, 'docs/verification/stueberl-realtime-fixture.json'), JSON.stringify({ schema: 'bonni.stueberl-realtime-test/v1',
    fullAppSchema: true, realInstallationContract: true, ownRuntimeRole: true, generatedClientIsDisposable: true,
    generationGateConfirmed: false, transportAcceptance: 'native-nest-fastify-sdk-live-websocket',
    transportAcceptancePassed: result.status === 0, authenticationLookups: 'synthetic-only',
    actualAppRegistrationAndBookingPassed: result.status === 0,
    registrationHostServices: 'actual-scoped-database-and-module-services;synthetic-member-and-terminal-lookups',
    stocklessBookingWithMandatoryUnadoptedHub: result.status === 0,
    sourceSha256: migration.plan.source.sha256, installationSha256: migration.sha256, status: result.status }, null, 2) + '\n');
  if (result.status !== 0) throw Error('STUEBERL_REALTIME_ACCEPTANCE_FAILED');
} finally { await rm(fixture, { recursive: true, force: true }); }
