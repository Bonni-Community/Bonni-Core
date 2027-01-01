// Disposable CI proof only. The production image and its pending inventory stay unsigned.
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, readdir, writeFile, mkdir, mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDelegatedPreflightFixture, VERIFICATION_REF } from './core-delegated-preflight.mjs';
import { publicationImageVersion, readCorePublicationVersion } from './core-publication-plan.mjs';
const VERSION = await readCorePublicationVersion(fileURLToPath(new URL('../../', import.meta.url)));
const IMAGE_VERSION = publicationImageVersion(VERSION);
import { verifyExistingOfflineInstaller } from './core-installer-preflight.mjs';
import { platformDescriptor } from '../../apps/backend/scripts/deployment/core-x-container/platform-contract.mjs';

export const SOURCE_TRUST = 'apps/backend/src/system/integrity/core-integrity-trust.ts';
export const BUILT_TRUST = 'apps/backend/dist/system/integrity/core-integrity-trust.js';
const ENGINE = 'apps/backend/dist/system/integrity/core-integrity.js';
const PENDING = 'CORE-INTEGRITY.pending.json';
const MANIFEST = 'CORE-INTEGRITY.json';
const LABEL = 'org.bonni.synthetic-preflight';
const ID = /^sha256:[a-f0-9]{64}$/u;
const NONCE = /^[a-f0-9]{32}$/u;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTEXT_FILES = ['CORE-INTEGRITY.json', 'Dockerfile', 'trust-built.js', 'trust-source.ts'];
const PHASES = ['context', 'daemon', 'source', 'fixture', 'build', 'integrity', 'host-policy', 'smoke', 'installer', 'unchanged', 'cleanup'];
export const SMOKE_PHASES = Object.freeze(['daemon', 'host-policy', 'workspace', 'integrity', 'unsigned-rejection', 'mutation-build', 'mutation-rejection', 'compose-config', 'compose-host-policy', 'database', 'bootstrap', 'start', 'probe', 'restart', 'resume', 'cleanup']);
const ENV_KEYS = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'LD_LIBRARY_PATH']);
const PRIVATE_PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u;
const digest = value => createHash('sha256').update(value).digest('hex');
const reject = code => { const error = new Error(code); error.code = code; throw error; };

export function validatePreflightContext(env, platform = process.platform, arch = process.arch, nodeMajor = Number(process.versions.node.split('.')[0]), approvedRef = 'refs/heads/x') {
  const target = platformDescriptor(env.BONNI_CONTAINER_PLATFORM ?? 'linux/amd64');
  assert.equal(platform, 'linux'); assert.equal(arch, target.nodeArch); assert.equal(nodeMajor, 24);
  assert.equal(env.GITHUB_ACTIONS, 'true'); assert.equal(env.GITHUB_REPOSITORY, 'Bonni-Community/Bonni-Core');
  assert.ok(['refs/heads/x', VERIFICATION_REF].includes(approvedRef));
  assert.equal(env.GITHUB_REF, approvedRef); assert.match(env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/u);
  assert.match(env.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/u); assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/u);
  for (const [field, repository] of [['DATABASE_IMAGE', 'postgres'], ['PROXY_IMAGE', 'nginx']]) {
    assert.match(env[field] ?? '', new RegExp('^(?:docker\\.io/library/)?' + repository + '@sha256:[a-f0-9]{64}$', 'u'));
  }
  return { unsigned: 'bonni-core-unsigned:' + IMAGE_VERSION + '-' + env.GITHUB_SHA, database: env.DATABASE_IMAGE, proxy: env.PROXY_IMAGE };
}

export function assertRuntimePayloadIsolation(original, synthetic, platform = 'linux/amd64') {
  const target = platformDescriptor(platform);
  const keys = ['arch', 'files', 'line', 'nodeMajor', 'platform', 'product', 'schema', 'version'];
  for (const payload of [original, synthetic]) {
    assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload));
    assert.deepEqual(Object.keys(payload).sort(), keys);
    assert.equal(payload.schema, 'bonni.core-integrity/v1'); assert.equal(payload.product, 'bonni-core');
    assert.equal(payload.line, 'x'); assert.equal(payload.version, VERSION);
    assert.equal(payload.platform, 'linux'); assert.equal(payload.arch, target.nodeArch); assert.equal(payload.nodeMajor, 24);
    assert.ok(Array.isArray(payload.files) && payload.files.length > 2);
    assert.equal(new Set(payload.files.map(file => file.path)).size, payload.files.length);
  }
  assert.equal(original.files.length, synthetic.files.length);
  const changes = [];
  for (let index = 0; index < original.files.length; index++) {
    const before = original.files[index], after = synthetic.files[index];
    assert.equal(before.path, after.path);
    if ([SOURCE_TRUST, BUILT_TRUST].includes(before.path)) {
      assert.equal(before.type, 'file'); assert.equal(after.type, 'file');
      assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
      assert.equal(before.executable, after.executable);
      assert.equal(before.executable, false);
      assert.ok(Number.isSafeInteger(after.size) && after.size > 0);
      assert.match(after.sha256, /^[a-f0-9]{64}$/u); assert.notEqual(after.sha256, before.sha256);
      changes.push(before.path);
    } else assert.deepEqual(after, before);
  }
  assert.deepEqual(changes.sort(), [SOURCE_TRUST, BUILT_TRUST].sort());
  return original.files.length;
}

export async function publicFile(file, maximum = 32 * 1024 * 1024) {
  const stat = await lstat(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size > 0 && stat.size <= maximum);
  const bytes = await readFile(file), after = await lstat(file);
  assert.equal(bytes.length, stat.size);
  assert.equal(after.ino, stat.ino); assert.equal(after.dev, stat.dev);
  assert.equal(after.size, stat.size); assert.equal(after.mtimeMs, stat.mtimeMs); assert.equal(after.ctimeMs, stat.ctimeMs);
  if (PRIVATE_PEM.test(bytes.toString('utf8'))) reject('PRIVATE_INPUT_REJECTED');
  return bytes;
}

export function syntheticDockerfile(unsigned) {
  assert.ok(unsigned.startsWith('bonni-core-unsigned:' + IMAGE_VERSION + '-'));
  assert.match(unsigned.slice(('bonni-core-unsigned:' + IMAGE_VERSION + '-').length), /^[a-f0-9]{40}$/u);
  return `FROM ${unsigned}\nCOPY trust-source.ts /opt/bonni/core/${SOURCE_TRUST}\nCOPY trust-built.js /opt/bonni/core/${BUILT_TRUST}\nCOPY CORE-INTEGRITY.json /opt/bonni/core/${MANIFEST}\n`;
}

export async function writeSyntheticContext(runtime, context, unsigned) {
  await mkdir(context, { mode: 0o700 });
  const inputs = [[SOURCE_TRUST, 'trust-source.ts'], [BUILT_TRUST, 'trust-built.js'], [MANIFEST, MANIFEST]];
  const expected = { Dockerfile: Buffer.from(syntheticDockerfile(unsigned)) };
  for (const [source, target] of inputs) expected[target] = await publicFile(join(runtime, source));
  for (const [name, bytes] of Object.entries(expected)) await writeFile(join(context, name), bytes, { flag: 'wx', mode: 0o644 });
  return await validateSyntheticContext(context, Object.fromEntries(Object.entries(expected).map(([name, bytes]) => [name, digest(bytes)])));
}

export async function validateSyntheticContext(context, expected) {
  const stat = await lstat(context);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink()); assert.equal(await realpath(context), resolve(context));
  assert.deepEqual((await readdir(context)).sort(), CONTEXT_FILES);
  assert.deepEqual(Object.keys(expected).sort(), CONTEXT_FILES);
  for (const name of CONTEXT_FILES) {
    const bytes = await publicFile(join(context, name));
    assert.equal(digest(bytes), expected[name]);
  }
  return expected;
}

export function assertOwnedExport(value, image, name, nonce) {
  assert.match(image, ID); assert.match(nonce, NONCE);
  assert.match(value?.Id ?? '', /^[a-f0-9]{64}$/u); assert.equal(value.Name, '/' + name);
  assert.equal(value.Image, image); assert.equal(value.Config?.Labels?.[LABEL], nonce);
  return value.Id;
}

export function assertOwnedSyntheticImage(value, tag, nonce, platform = 'linux/amd64') {
  const target = platformDescriptor(platform);
  assert.match(nonce, NONCE); assert.equal(tag, 'bonni-core-synthetic-ci-test:' + nonce);
  assert.match(value?.Id ?? '', ID); assert.equal(value.Os, 'linux'); assert.equal(value.Architecture, target.architecture);
  assert.equal(value.Config?.Labels?.[LABEL], nonce); assert.ok(value.RepoTags?.includes(tag));
  return value.Id;
}

export function extractSmokePhase(stderr) {
  if (!Buffer.isBuffer(stderr) && typeof stderr !== 'string') return undefined;
  const text = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : stderr;
  let phase;
  for (const match of text.matchAll(/^BONNI_CORE_SMOKE_PHASE:([a-z-]+)\r?$/gmu)) {
    if (SMOKE_PHASES.includes(match[1])) phase = match[1];
  }
  return phase;
}

export function publicFailure(phase, error) {
  // Assertion messages, child output and paths can contain synthetic signing material.
  const result = { schema: 'bonni.core-container-preflight/v1', passed: false,
    phase: PHASES.includes(phase) ? phase : 'context', error: 'PREFLIGHT_FAILED' };
  if (['PRIVATE_INPUT_REJECTED', 'COMMAND_FAILED', 'LOCAL_DAEMON_REQUIRED', 'CLEANUP_UNCONFIRMED'].includes(error?.code)) result.error = error.code;
  if (['Error', 'AssertionError', 'TypeError', 'SyntaxError'].includes(error?.name)) result.name = error.name;
  if (Number.isSafeInteger(error?.status) && error.status >= 0 && error.status <= 255) result.status = error.status;
  if (phase === 'smoke' && SMOKE_PHASES.includes(error?.smokePhase)) result.smokePhase = error.smokePhase;
  if (phase === 'installer' && ['bundle','image-export','archive','unpack','configuration','install','ownership','probe','restart','resume'].includes(error?.installerStep)) result.installerStep = error.installerStep;
  return result;
}

export function command(binary, args, env, timeout = 120000, smokeDiagnostics = false) {
  try { return execFileSync(binary, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024, timeout }).trim(); }
  catch (cause) {
    const error = new Error('COMMAND_FAILED'); error.code = 'COMMAND_FAILED';
    if (Number.isSafeInteger(cause.status)) error.status = cause.status;
    if (smokeDiagnostics === true) {
      const phase = extractSmokePhase(cause.stderr);
      if (phase) error.smokePhase = phase;
    }
    throw error;
  }
}

async function localDocker(env) {
  let endpoint;
  const clean = { ...env }; delete clean.DOCKER_CONTEXT; delete clean.DOCKER_HOST;
  if (process.env.DOCKER_CONTEXT) endpoint = command('docker', ['context', 'inspect', process.env.DOCKER_CONTEXT, '--format', '{{.Endpoints.docker.Host}}'], clean);
  else if (process.env.DOCKER_HOST) endpoint = process.env.DOCKER_HOST;
  else {
    const context = command('docker', ['context', 'show'], clean);
    endpoint = command('docker', ['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}'], clean);
  }
  if (!/^unix:\/\/\/[^\r\n\0]+$/u.test(endpoint ?? '') || !(await lstat(endpoint.slice(7))).isSocket()) reject('LOCAL_DAEMON_REQUIRED');
  return endpoint;
}

export async function preflight(options = {}) {
  let phase = 'context', failure, temporary, fixture, originalId, exportName, nonce, syntheticTag, docker, env, target;
  let exportPending = false, imagePending = false;
  let success, offlineInstallerProof;
  try {
    target = platformDescriptor(process.env.BONNI_CONTAINER_PLATFORM ?? 'linux/amd64');
    const references = validatePreflightContext(process.env, process.platform, process.arch, Number(process.versions.node.split('.')[0]), options.verification === true ? VERIFICATION_REF : 'refs/heads/x');
    assert.ok(options.delegated === undefined || typeof options.delegated === 'boolean');
    if(options.verification === true && process.env.BONNI_VERIFICATION_BASE_COMMIT){
      const base=process.env.BONNI_VERIFICATION_BASE_COMMIT;assert.match(base,/^[a-f0-9]{40}$/u);
      if(base!==process.env.GITHUB_SHA)assert.equal(command('git',['rev-parse','HEAD^'],Object.fromEntries(Object.entries(process.env).filter(([key])=>ENV_KEYS.has(key)))),base);
    }
    env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ENV_KEYS.has(key)));
    env.BONNI_CONTAINER_PLATFORM = target.platform;
    phase = 'daemon'; env.DOCKER_HOST = await localDocker(env);
    docker = (args, timeout) => command('docker', ['--host', env.DOCKER_HOST, ...args], env, timeout);
    const inspect = reference => JSON.parse(docker(['image', 'inspect', reference]))[0];
    const original = inspect(references.unsigned);
    assert.match(original.Id, ID); assert.equal(original.Os, 'linux'); assert.equal(original.Architecture, target.architecture);
    originalId = original.Id;
    nonce = randomBytes(16).toString('hex');
    exportName = 'bonni-synthetic-export-' + nonce; syntheticTag = 'bonni-core-synthetic-ci-test:' + nonce;
    assert.equal(docker(['container', 'ls', '-aq', '--no-trunc', '--filter', 'name=^/' + exportName + '$']), '');
    assert.equal(docker(['image', 'ls', '-q', '--filter', 'reference=' + syntheticTag]), '');
    temporary = await mkdtemp(join(tmpdir(), 'bonni-core-preflight-'));
    const originalRoot = join(temporary, 'original'); await mkdir(originalRoot, { mode: 0o700 });
    phase = 'source'; exportPending = true;
    const container = docker(['create', '--name', exportName, '--label', LABEL + '=' + nonce, originalId]);
    const observed = JSON.parse(docker(['container', 'inspect', exportName]))[0];
    assert.equal(assertOwnedExport(observed, originalId, exportName, nonce), container);
    docker(['cp', container + ':/opt/bonni/core/.', originalRoot], 10 * 60000);
    const pendingBytes = await publicFile(join(originalRoot, PENDING));
    const originalSource = await publicFile(join(originalRoot, SOURCE_TRUST));
    const originalBuilt = await publicFile(join(originalRoot, BUILT_TRUST));
    const pending = JSON.parse(pendingBytes.toString('utf8'));
    const engine = await import(pathToFileURL(join(originalRoot, ENGINE)).href);
    assert.deepEqual(engine.buildCoreIntegrityPayload(originalRoot), pending);
    phase = 'fixture';
    if (options.delegated === true) {
      const { inspectCheckoutSource } = await import('./core-delegated-publish.mjs');
      const source = await inspectCheckoutSource(process.env.GITHUB_SHA, ROOT);
      fixture = await createDelegatedPreflightFixture(originalRoot, join(temporary, 'delegated-runtime'), {
        sourceSha256: source.sha256, sourceCommit: process.env.GITHUB_SHA,
        runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT });
    } else {
      const helper = await import(pathToFileURL(join(originalRoot, 'tools/integrity-test-runtime.ts')).href);
      fixture = await helper.createIntegrityTestRuntime('addon-probe');
      await fixture.startupSmoke();
    }
    assert.equal(fixture.originalRoot, await realpath(originalRoot));
    const signed = JSON.parse((await publicFile(join(fixture.root, MANIFEST))).toString('utf8'));
    assert.match(signed.keyId ?? '', options.delegated === true ? /^bonni-build-[a-f0-9]{48}$/u : /^synthetic-suite-[a-f0-9]{24}$/u);
    if (options.delegated === true) assert.equal(signed.delegation.authorization.schema, 'bonni.core-runtime-authorization/v1');
    const protectedFiles = assertRuntimePayloadIsolation(pending, signed.payload, target.platform);
    const context = join(temporary, 'context'), expected = await writeSyntheticContext(fixture.root, context, references.unsigned);
    phase = 'build'; assert.equal(inspect(references.unsigned).Id, originalId);
    await validateSyntheticContext(context, expected); imagePending = true;
    docker(['build', '--platform=' + target.platform, '--pull=false', '--network=none', '--label', LABEL + '=' + nonce,
      '--tag', syntheticTag, context], 15 * 60000);
    const syntheticId = assertOwnedSyntheticImage(inspect(syntheticTag), syntheticTag, nonce, target.platform);
    assert.notEqual(syntheticId, originalId);
    phase = 'integrity';
    docker(['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true', '--entrypoint=node', syntheticId, 'tools/core-integrity.ts', 'verify']);
    phase = 'host-policy';
    const receipt = JSON.parse(command('sudo', ['--preserve-env=DOCKER_HOST', 'bash', join(ROOT, 'deploy/core-x/addon-isolation/host-policy.sh'), 'check', syntheticId, '4'], env, 10 * 60000));
    assert.equal(receipt.ready, true); assert.equal(receipt.imageId, syntheticId); assert.equal(receipt.abi, 4);
    phase = 'smoke';
    for (const image of [references.database, references.proxy]) docker(['pull', '--platform=' + target.platform, image], 10 * 60000);
    command('sudo', ['--preserve-env=DOCKER_HOST', 'env', 'BONNI_ADDON_ISOLATION_ABI=4', 'bash',
      join(ROOT, 'deploy/core-x/smoke.sh'), syntheticId, references.database, references.proxy, originalId], env, 30 * 60000, true);
    if(options.verification === true && options.delegated === true){
      phase='installer';
      offlineInstallerProof=await verifyExistingOfflineInstaller({verification:true,platform:target.platform,version:VERSION,signedImage:syntheticId,databaseImage:references.database,proxyImage:references.proxy,signedManifest:join(fixture.root,MANIFEST),env});
    }
    phase = 'unchanged';
    assert.equal(inspect(references.unsigned).Id, originalId);
    assert.deepEqual(await publicFile(join(originalRoot, PENDING)), pendingBytes);
    assert.deepEqual(await publicFile(join(originalRoot, SOURCE_TRUST)), originalSource);
    assert.deepEqual(await publicFile(join(originalRoot, BUILT_TRUST)), originalBuilt);
    assert.deepEqual(engine.buildCoreIntegrityPayload(originalRoot), pending);
    success = { schema: 'bonni.core-container-preflight/v1', passed: true, protectedFiles, containerPlatform: target.platform,
      originalUnsignedImageUnchanged: true, syntheticPublicTrustEntries: options.delegated === true ? 1 : 2, productionKeyUsed: false,
      productionPublished: false, dockerIsolationPassed: true, containerSmokePassed: true,
      ...(offlineInstallerProof?{offlineInstallerSmokePassed:true,offlineInstallerProof}:{}),
      ...(options.delegated === true ? { authorizationProfile: 'synthetic-Master-device-build-durable/v1', productionSigned: false } : {}) };
  } catch (error) { failure = publicFailure(phase, error); }
  finally {
    let cleanup = true;
    if (exportPending && docker) {
      try {
        const found = docker(['container', 'ls', '-aq', '--no-trunc', '--filter', 'name=^/' + exportName + '$']);
        if (found) {
          const value = JSON.parse(docker(['container', 'inspect', exportName]))[0];
          const id = assertOwnedExport(value, originalId, exportName, nonce);
          assert.equal(found, id); docker(['container', 'rm', '--force', id]);
        }
        assert.equal(docker(['container', 'ls', '-aq', '--no-trunc', '--filter', 'name=^/' + exportName + '$']), '');
      } catch { cleanup = false; }
    }
    if (imagePending && docker) {
      try {
        const found = docker(['image', 'ls', '-q', '--no-trunc', '--filter', 'reference=' + syntheticTag]);
        if (found) {
          const value = JSON.parse(docker(['image', 'inspect', syntheticTag]))[0];
          const id = assertOwnedSyntheticImage(value, syntheticTag, nonce, target.platform);
          assert.equal(found, id); docker(['image', 'rm', syntheticTag]);
        }
        assert.equal(docker(['image', 'ls', '-q', '--filter', 'reference=' + syntheticTag]), '');
      } catch { cleanup = false; }
    }
    try { if (fixture) await fixture.dispose(); } catch { cleanup = false; }
    try { if (temporary) await rm(temporary, { recursive: true, force: true }); } catch { cleanup = false; }
    if (!cleanup) failure = publicFailure('cleanup', { code: 'CLEANUP_UNCONFIRMED' });
  }
  if (failure) { console.error(JSON.stringify(failure)); return false; }
  console.info(JSON.stringify(success)); return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const flags = process.argv.slice(2); assert.equal(new Set(flags).size, flags.length); assert.ok(flags.every(flag => ['--delegated', '--verification'].includes(flag)));
    if (!await preflight({ delegated: flags.includes('--delegated'), verification: flags.includes('--verification') })) process.exitCode = 1;
  }
  catch (error) { console.error(JSON.stringify(publicFailure('context', error))); process.exitCode = 1; }
}
