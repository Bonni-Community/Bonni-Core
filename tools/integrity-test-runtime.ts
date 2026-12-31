/** Disposable, separately signed test distributions. Production boot never imports this tool. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CoreIntegrityPayload, SignedCoreIntegrity, CoreIntegrityVerification } from '../apps/backend/src/system/integrity/core-integrity.ts';

const PREFIX = 'bonni-core-integrity-suite-';
const SCHEMA = 'bonni.core-integrity-suite/v1';
const ENGINE = 'apps/backend/dist/system/integrity/core-integrity.js';
const SOURCE_PIN = 'apps/backend/src/system/integrity/core-integrity-trust.ts';
const BUILT_PIN = 'apps/backend/dist/system/integrity/core-integrity-trust.js';
const MANIFEST = 'CORE-INTEGRITY.json';
const PENDING = 'CORE-INTEGRITY.pending.json';
const toolRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
type Mode = 'unit' | 'integration' | 'addon-probe';
interface Session {
  schema: typeof SCHEMA; mode: Mode; nonce: string; runtimeRoot: string; originalRoot: string;
  keyId: string; publicKeyPem: string; privateKeyFile: string; creatorPid: number; createdAt: number;
}
interface Descriptor { file: string; nonce: string; }
interface Engine {
  buildCoreIntegrityPayload(root: string): CoreIntegrityPayload;
  signCoreIntegrity(payload: CoreIntegrityPayload, keyId: string, key: ReturnType<typeof createPrivateKey>): SignedCoreIntegrity;
  verifyCoreIntegritySync(root: string): CoreIntegrityVerification;
}
function fail(code: string): never { throw new Error('INTEGRITY_TEST_' + code); }
function within(parent: string, value: string) {
  const rel = relative(parent, value);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}
function pinSources(session: Pick<Session, 'keyId' | 'publicKeyPem'>) {
  const record = JSON.stringify({ [session.keyId]: session.publicKeyPem }, null, 2);
  const note = '/** Ephemeral publisher for this isolated test distribution only. */\n';
  return {
    source: note + 'export const CORE_INTEGRITY_TRUSTED_KEYS: Readonly<Record<string, string>> = Object.freeze(' + record + ');\n',
    built: note + 'export const CORE_INTEGRITY_TRUSTED_KEYS = Object.freeze(' + record + ');\n',
  };
}
async function privateRead(file: string, limit: number) {
  const observed = await lstat(file);
  if (!observed.isFile() || observed.isSymbolicLink() || observed.nlink !== 1 || (observed.mode & 0o7777) !== 0o600
      || observed.uid !== process.getuid?.() || observed.size < 1 || observed.size > limit) fail('SESSION_UNSAFE');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (stat.dev !== observed.dev || stat.ino !== observed.ino || stat.size !== observed.size) fail('SESSION_UNSAFE');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length > limit || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) fail('SESSION_CHANGED');
    return bytes;
  } finally { await handle.close(); }
}
async function durableWrite(file: string, value: string) {
  const temporary = file + '.' + randomBytes(12).toString('hex') + '.tmp';
  const fd = await open(temporary, 'wx', 0o644);
  try { await fd.writeFile(value); await fd.sync(); } finally { await fd.close(); }
  await rename(temporary, file);
}
function parseDescriptor(argument: string): Descriptor {
  if (typeof argument !== 'string' || argument.length > 8192 || !/^[A-Za-z0-9_-]+$/u.test(argument)) fail('SESSION_REQUIRED');
  let value: unknown;
  try { value = JSON.parse(Buffer.from(argument, 'base64url').toString('utf8')); } catch { fail('SESSION_INVALID'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('SESSION_INVALID');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'file,nonce' || typeof record.file !== 'string'
    || !isAbsolute(record.file) || resolve(record.file) !== record.file || basename(record.file) !== 'session.json'
    || typeof record.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(record.nonce)) fail('SESSION_INVALID');
  return { file: record.file, nonce: record.nonce };
}
async function checkedSession(argument: string, expectedRuntimeRoot: string): Promise<Session> {
  const descriptor = parseDescriptor(argument), base = dirname(descriptor.file);
  const temporaryParent = await realpath(tmpdir());
  if (dirname(base) !== temporaryParent || !new RegExp('^' + PREFIX + '[A-Za-z0-9]{6,}$', 'u').test(basename(base))) fail('ROOT_INVALID');
  const baseStat = await lstat(base);
  if (!baseStat.isDirectory() || baseStat.isSymbolicLink() || baseStat.uid !== process.getuid?.() || (baseStat.mode & 0o077) !== 0
    || await realpath(base) !== base) fail('ROOT_UNSAFE');
  const raw = await privateRead(descriptor.file, 16384);
  let session: Session;
  try { session = JSON.parse(raw.toString('utf8')) as Session; } catch { fail('SESSION_INVALID'); }
  if (Object.keys(session).sort().join(',') !== 'createdAt,creatorPid,keyId,mode,nonce,originalRoot,privateKeyFile,publicKeyPem,runtimeRoot,schema'
    || session.schema !== SCHEMA || !['unit', 'integration', 'addon-probe'].includes(session.mode) || session.nonce !== descriptor.nonce
    || session.runtimeRoot !== join(base, 'runtime') || session.runtimeRoot !== resolve(expectedRuntimeRoot)
    || session.originalRoot === session.runtimeRoot || typeof session.originalRoot !== 'string' || !isAbsolute(session.originalRoot)
    || session.privateKeyFile !== join(base, 'private.pem') || within(session.runtimeRoot, session.privateKeyFile)
    || session.keyId !== 'synthetic-suite-' + descriptor.nonce.slice(0, 24)
    || typeof session.publicKeyPem !== 'string' || session.publicKeyPem.length > 1024
    || !Number.isSafeInteger(session.createdAt) || session.createdAt > Date.now() + 1000
    || !Number.isSafeInteger(session.creatorPid) || session.creatorPid < 1) fail('SESSION_INVALID');
  try { process.kill(session.creatorPid, 0); } catch { fail('SESSION_EXPIRED'); }
  const runtimeStat = await lstat(session.runtimeRoot);
  if (!runtimeStat.isDirectory() || runtimeStat.isSymbolicLink() || await realpath(session.runtimeRoot) !== session.runtimeRoot
    || within(session.runtimeRoot, session.originalRoot) || within(session.originalRoot, session.runtimeRoot)) fail('ROOT_INVALID');
  const pins = pinSources(session);
  if (await readFile(join(session.runtimeRoot, SOURCE_PIN), 'utf8') !== pins.source
      || await readFile(join(session.runtimeRoot, BUILT_PIN), 'utf8') !== pins.built) fail('PIN_CHANGED');
  const keyBytes = await privateRead(session.privateKeyFile, 16384);
  try {
    const key = createPrivateKey(keyBytes);
    if (key.asymmetricKeyType !== 'ed25519' || createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString() !== session.publicKeyPem) fail('KEY_INVALID');
  } finally { keyBytes.fill(0); }
  return session;
}
async function engine(session: Session): Promise<Engine> {
  return await import(pathToFileURL(join(session.runtimeRoot, ENGINE)).href) as Engine;
}
async function seal(argument: string, expectedRoot: string) {
  const session = await checkedSession(argument, expectedRoot), module = await engine(session);
  const bytes = await privateRead(session.privateKeyFile, 16384);
  try {
    const payload = module.buildCoreIntegrityPayload(session.runtimeRoot);
    const signed = module.signCoreIntegrity(payload, session.keyId, createPrivateKey(bytes));
    await durableWrite(join(session.runtimeRoot, MANIFEST), JSON.stringify(signed, null, 2) + '\n');
    return module.verifyCoreIntegritySync(session.runtimeRoot);
  } finally { bytes.fill(0); }
}

/** Called only after legitimate fixture preparation in a copied integration runner, with an explicit one-session argument. */
export async function resealIntegrityTestRuntime(argument: string): Promise<CoreIntegrityVerification> {
  const session = await checkedSession(argument, toolRoot);
  if (session.mode !== 'integration') fail('MODE_INVALID');
  return seal(argument, toolRoot);
}

/** Reject external links; normalize an absolute workspace link only when its copy has a corresponding internal target. */
async function localizeCopiedLinks(originalRoot: string, runtimeRoot: string) {
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await readlink(file);
        if (isAbsolute(target)) {
          if (!within(originalRoot, target)) fail('EXTERNAL_DEPENDENCY_LINK');
          const internal = join(runtimeRoot, relative(originalRoot, target));
          const replacement = relative(dirname(file), internal);
          await unlink(file); await symlink(replacement, file);
        }
        const logical = resolve(dirname(file), await readlink(file));
        if (!within(runtimeRoot, logical) || !within(runtimeRoot, await realpath(file))) fail('EXTERNAL_DEPENDENCY_LINK');
      } else if (entry.isDirectory()) await visit(file);
    }
  }
  await visit(runtimeRoot);
}

const allowedEnvironment = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LD_LIBRARY_PATH', 'BONNI_TEST_CHROMIUM']);
export function integrityTestEnvironment(root: string, emptyEnvFile: string): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowedEnvironment.has(key))),
    NODE_ENV: 'test', CHECKPOINT_DISABLE: '1', DOTENV_CONFIG_PATH: emptyEnvFile, BONNI_ENV_FILE: emptyEnvFile,
    BONNI_PROGRAM_ROOT: root, BONNI_PROJECT_ROOT: root, FRONTEND_DIST_ROOT: join(root, 'apps/backend/public') };
}
async function boot(root: string, env: NodeJS.ProcessEnv) {
  return new Promise<{ status: number | null; output: string }>((accept, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval',
      'await import("./apps/backend/dist/system/integrity/core-integrity-bootstrap.js");console.log("CORE_SIGNED_BOOT_OK")'],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = []; let size = 0;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (value: Buffer) => {
      size += value.length; if (size > 1024 * 1024) child.kill('SIGTERM'); else chunks.push(value);
    });
    child.once('error', reject); child.once('close', status => accept({ status, output: Buffer.concat(chunks).toString('utf8') }));
  });
}

export interface IntegrityTestRuntime {
  root: string; originalRoot: string; sessionArgument: string; environment: NodeJS.ProcessEnv;
  startupSmoke(): Promise<void>;
  exportVerification(): Promise<void>;
  dispose(): Promise<void>;
}

/** This builds a disposable signed distribution, never a production signing identity or a guard exception. */
export async function createIntegrityTestRuntime(mode: Mode): Promise<IntegrityTestRuntime> {
  if (!['unit', 'integration', 'addon-probe'].includes(mode)) fail('MODE_INVALID');
  const originalRoot = await realpath(toolRoot), temporaryParent = await realpath(tmpdir());
  if (within(originalRoot, temporaryParent)) fail('ROOT_INVALID');
  const base = await mkdtemp(join(temporaryParent, PREFIX)), runtimeRoot = join(base, 'runtime');
  try {
    const pair = generateKeyPairSync('ed25519'), nonce = randomBytes(32).toString('hex');
    const privateBytes = Buffer.from(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    try { await writeFile(join(base, 'private.pem'), privateBytes, { flag: 'wx', mode: 0o600 }); }
    finally { privateBytes.fill(0); }
    const session: Session = { schema: SCHEMA, mode, nonce, runtimeRoot, originalRoot,
      keyId: 'synthetic-suite-' + nonce.slice(0, 24), publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      privateKeyFile: join(base, 'private.pem'), creatorPid: process.pid, createdAt: Date.now() };
    await writeFile(join(base, 'session.json'), JSON.stringify(session) + '\n', { flag: 'wx', mode: 0o600 });
    await writeFile(join(base, 'empty.env'), '', { flag: 'wx', mode: 0o600 });
    await cp(originalRoot, runtimeRoot, { recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true,
      filter: file => !relative(originalRoot, file).split(sep).includes('.git') });
    await localizeCopiedLinks(originalRoot, runtimeRoot);
    const pins = pinSources(session);
    await writeFile(join(runtimeRoot, SOURCE_PIN), pins.source); await writeFile(join(runtimeRoot, BUILT_PIN), pins.built);
    await rm(join(runtimeRoot, MANIFEST), { force: true }); await rm(join(runtimeRoot, PENDING), { force: true });
    if (mode === 'unit') {
      const { preparePublicConsumerCompatibilityFixtures } = await import('./fixtures/public-consumer-compatibility.ts');
      await preparePublicConsumerCompatibilityFixtures({ coreRoot: runtimeRoot });
    }
    await rm(join(runtimeRoot, 'docs/verification'), { recursive: true, force: true });
    await mkdir(join(runtimeRoot, 'docs/verification'), { recursive: true });
    const argument = Buffer.from(JSON.stringify({ file: join(base, 'session.json'), nonce })).toString('base64url');
    await seal(argument, runtimeRoot);
    const environment = integrityTestEnvironment(runtimeRoot, join(base, 'empty.env'));
    let disposed = false;
    const ensure = async () => { if (disposed) fail('SESSION_EXPIRED'); return checkedSession(argument, runtimeRoot); };
    return { root: runtimeRoot, originalRoot, sessionArgument: argument, environment,
      async startupSmoke() {
        await ensure();
        const results: Record<string, boolean> = {}, output: string[] = [];
        const run = async (name: string, expected: RegExp, succeeds: boolean, extra: NodeJS.ProcessEnv = {}) => {
          const result = await boot(runtimeRoot, { ...environment, ...extra });
          output.push(name + '\n' + result.output);
          if ((result.status === 0) !== succeeds || !expected.test(result.output)) fail('STARTUP_' + name.toUpperCase());
          results[name] = true;
        };
        await run('signed', /CORE_SIGNED_BOOT_OK/u, true, { NODE_ENV: 'production' });
        const file = join(runtimeRoot, 'packages/contracts/dist/index.js'), original = await readFile(file);
        if (!original.length) fail('SMOKE_FIXTURE_EMPTY');
        const changed = Buffer.from(original); changed[0] = changed[0]! ^ 1;
        try {
          await writeFile(file, changed);
          await run('changedDistBlocked', /INTEGRITY_MISMATCH/u, false);
          await run('testEnvironmentBlocked', /INTEGRITY_MISMATCH/u, false, { NODE_ENV: 'test', BONNI_INTEGRITY_SKIP: '1' });
        } finally { await writeFile(file, original); }
        await run('restored', /CORE_SIGNED_BOOT_OK/u, true);
        const managedCompose = join(runtimeRoot, 'deploy/core-x/update/compose.yaml');
        const managedOriginal = await readFile(managedCompose);
        try {
          await writeFile(managedCompose, Buffer.concat([managedOriginal, Buffer.from('\n ')]));
          await run('managedComposeTamperBlocked', /INTEGRITY_MISMATCH/u, false);
        } finally { await writeFile(managedCompose, managedOriginal); }
        await run('restoredManagedCompose', /CORE_SIGNED_BOOT_OK/u, true);
        const manifestFile = join(runtimeRoot, MANIFEST), manifest = await readFile(manifestFile), module = await engine(session);
        try {
          await unlink(manifestFile);
          await writeFile(join(runtimeRoot, PENDING), JSON.stringify(module.buildCoreIntegrityPayload(runtimeRoot)) + '\n');
          await run('unsignedPendingBlocked', /INTEGRITY_MANIFEST_MISSING/u, false);
        } finally { await writeFile(manifestFile, manifest); await rm(join(runtimeRoot, PENDING), { force: true }); }
        await run('restoredAfterUnsigned', /CORE_SIGNED_BOOT_OK/u, true);
        await writeFile(join(runtimeRoot, 'docs/verification/integrity-startup-result.json'), JSON.stringify({
          mode, ...results, disposableRuntime: true, productionKeyUsed: false, originalRuntimeModified: false,
          publicKeyFingerprint: createHash('sha256').update(session.publicKeyPem).digest('hex') }, null, 2) + '\n');
        await writeFile(join(runtimeRoot, 'docs/verification/integrity-startup.log'), output.join('\n'));
      },
      async exportVerification() {
        await ensure();
        const source = join(runtimeRoot, 'docs/verification'), target = join(originalRoot, 'docs/verification');
        await mkdir(target, { recursive: true });
        for (const entry of await readdir(source, { withFileTypes: true })) {
          if (!entry.isFile() || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:json|log|txt|md)$/u.test(entry.name)) continue;
          const file = join(source, entry.name), stat = await lstat(file);
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024) fail('REPORT_INVALID');
          const text = (await readFile(file, 'utf8')).replaceAll(runtimeRoot, '[integrity-test-runtime]')
            .replaceAll(base, '[integrity-test-session]').replaceAll(nonce, '[test-session-token]');
          await writeFile(join(target, entry.name), text);
        }
      },
      async dispose() { if (disposed) return; disposed = true; await rm(base, { recursive: true, force: true }); },
    };
  } catch (error) { await rm(base, { recursive: true, force: true }); throw error; }
}
