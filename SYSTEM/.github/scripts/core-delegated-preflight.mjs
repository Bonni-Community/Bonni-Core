// Isolated synthetic Master -> device -> build proof; never a production identity.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { cp, writeFile, rm, mkdir, lstat, realpath, readdir } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { platformDescriptor } from '../../apps/backend/scripts/deployment/core-x-container/platform-contract.mjs';
import { signCoreCertificate } from '../../apps/backend/src/system/integrity/core-build-authorization.ts';

export const VERIFICATION_REF = 'refs/heads/verification/core-publication-20270101';
const ENGINE = 'apps/backend/dist/system/integrity/core-integrity.js';
const SOURCE = 'apps/backend/src/system/integrity/core-integrity-trust.ts', BUILT = 'apps/backend/dist/system/integrity/core-integrity-trust.js';
const hash = value => createHash('sha256').update(value).digest('hex');
const pem = key => key.export({ type: 'spki', format: 'pem' }).toString();
const keyId = (key, prefix) => prefix + hash(key.export({ type: 'spki', format: 'der' })).slice(0, 48);
export async function createDelegatedPreflightFixture(originalRoot, destination, input, deps = {}) {
  assert.match(input.sourceSha256, /^[a-f0-9]{64}$/u); assert.match(input.sourceCommit, /^[a-f0-9]{40}$/u);
  assert.match(input.runId, /^[1-9][0-9]*$/u); assert.match(input.runAttempt, /^[1-9][0-9]*$/u);
  originalRoot=resolve(originalRoot);destination=resolve(destination);
  const within=(a,b)=>a===b||b.startsWith(a+'/');
  assert.ok(!within(originalRoot,destination)&&!within(destination,originalRoot));
  assert.equal(await realpath(originalRoot),originalRoot);assert.equal(await realpath(dirname(destination)),dirname(destination));
  const sourceState=await lstat(originalRoot);assert.ok(sourceState.isDirectory()&&!sourceState.isSymbolicLink());
  await mkdir(destination,{mode:0o700});const owner=await lstat(destination);
  const dispose=async()=>{let observed;try{observed=await lstat(destination);}catch(e){if(e.code==='ENOENT')return;throw e;}assert.ok(observed.isDirectory()&&!observed.isSymbolicLink()&&observed.ino===owner.ino&&observed.dev===owner.dev);await rm(destination,{recursive:true,force:true});};
  try {
  for(const entry of await readdir(originalRoot)){await cp(join(originalRoot,entry),join(destination,entry), { recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false });}
  const master = generateKeyPairSync('ed25519'), device = generateKeyPairSync('ed25519'), build = generateKeyPairSync('ed25519');
  const masterId = 'synthetic-master-' + randomBytes(12).toString('hex'), deviceId = keyId(device.publicKey, 'bonni-core-'), buildId = keyId(build.publicKey, 'bonni-build-');
  const trustedKeys = { [masterId]: pem(master.publicKey) }, encoded = JSON.stringify(trustedKeys, null, 2);
  const note = '/** Disposable synthetic Master for this CI fixture only. */\n';
  await writeFile(join(destination, SOURCE), note + 'export const CORE_INTEGRITY_TRUSTED_KEYS: Readonly<Record<string, string>> = Object.freeze(' + encoded + ');\n');
  await writeFile(join(destination, BUILT), note + 'export const CORE_INTEGRITY_TRUSTED_KEYS = Object.freeze(' + encoded + ');\n');
  await rm(join(destination, 'CORE-INTEGRITY.json'), { force: true });
  const engine = deps.loadEngine ? await deps.loadEngine(destination, trustedKeys)
    : await import(pathToFileURL(join(destination, ENGINE)).href);
  const payload = engine.buildCoreIntegrityPayload(destination), now = new Date(), issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 6 * 3600000).toISOString();
  const deviceCertificate = signCoreCertificate({ schema: 'bonni.core-signer-certificate/v1', product: 'bonni-core', keyId: deviceId,
    publicKey: pem(device.publicKey), issuerKeyId: masterId, issuedAt, expiresAt: new Date(now.getTime() + 86400000).toISOString() }, master.privateKey);
  const common = { product: 'bonni-core', keyId: buildId, publicKey: pem(build.publicKey), issuerKeyId: deviceId,
    issuedAt, version: payload.version, channel: 'stable', sourceSha256: input.sourceSha256 };
  const buildCertificate = signCoreCertificate({ ...common, schema: 'bonni.core-build-certificate/v1', expiresAt }, device.privateKey);
  const runtimeCertificate = signCoreCertificate({ ...common, schema: 'bonni.core-runtime-certificate/v1', purpose: 'immutable-core-runtime', buildBefore: expiresAt }, device.privateKey);
  const live = { schema: 'bonni.core-build-authorization/v1', coreCertificates: [deviceCertificate], buildCertificate };
  const authorization = { schema: 'bonni.core-runtime-authorization/v1', coreCertificates: [deviceCertificate], runtimeCertificate };
  const delegation = { schema: 'bonni.core-runtime-delegation/v1', authorization, repository: 'Bonni-Community/Bonni-Core',
    workflow: '.github/workflows/core-delegated-publish.yml', sourceCommit: input.sourceCommit,
    sourceInventorySha256: input.sourceSha256, runId: input.runId, runAttempt: input.runAttempt,
    requestId: '00000000-0000-4000-8000-000000000001' };
  const signed = engine.signDelegatedCoreIntegrity(payload, buildId, build.privateKey, delegation, live);
  await writeFile(join(destination, 'CORE-INTEGRITY.json'), JSON.stringify(signed, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
  const verification = engine.verifyCoreIntegritySync(destination);
  return { root: destination, originalRoot, payload: signed.payload, verification, dispose };
  } catch(error) { await dispose(); throw error; }
}

export async function resolveVerificationImages(e = process.env, deps = {}) {
  assert.equal(e.GITHUB_ACTIONS, 'true'); assert.equal(e.GITHUB_REPOSITORY, 'Bonni-Community/Bonni-Core'); assert.equal(e.GITHUB_REF, VERIFICATION_REF);
  const clean = Object.fromEntries(Object.entries(e).filter(([key]) => ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'DOCKER_HOST', 'DOCKER_CONTEXT'].includes(key)));
  const local=async()=>{const env={...clean};delete env.DOCKER_CONTEXT;delete env.DOCKER_HOST;const command=args=>execFileSync('docker',args,{env,encoding:'utf8',timeout:60000,maxBuffer:524288}).trim();let endpoint;if(e.DOCKER_CONTEXT)endpoint=command(['context','inspect',e.DOCKER_CONTEXT,'--format','{{.Endpoints.docker.Host}}']);else if(e.DOCKER_HOST)endpoint=e.DOCKER_HOST;else{const name=command(['context','show']);endpoint=command(['context','inspect',name,'--format','{{.Endpoints.docker.Host}}']);}assert.match(endpoint,/^unix:\/\/\/[^\r\n\0]+$/u);assert.ok((await lstat(endpoint.slice(7))).isSocket());return endpoint;};
  clean.DOCKER_HOST=await(deps.resolveLocalDocker??local)();delete clean.DOCKER_CONTEXT;
  const run = deps.run??(args => execFileSync('docker', args, { env: clean, encoding: 'utf8' }).trim());
  const target=platformDescriptor(e.BONNI_CONTAINER_PLATFORM??'linux/amd64');
  const images = {};
  for (const [component, tag, repository] of [['node', 'node:24.24.0-bookworm-slim', 'node'], ['database', 'postgres:16.14-bookworm', 'postgres'], ['proxy', 'nginx:stable-bookworm', 'nginx']]) {
    run(['pull', '--platform='+target.platform, tag]);
    assert.equal(run(['image','inspect','--format','{{.Os}}/{{.Architecture}}',tag]),'linux/'+target.architecture);
    const refs = JSON.parse(run(['image', 'inspect', '--format', '{{json .RepoDigests}}', tag]));
    const actual = refs.find(ref => new RegExp('^(?:docker\\.io/library/)?' + repository + '@sha256:[a-f0-9]{64}$', 'u').test(ref)); assert.ok(actual); images[component] = actual;
  }
  const output=deps.outputDirectory??'ci-core';await mkdir(output, { recursive: true }); await writeFile(join(output,'base-images.json'), JSON.stringify(images, null, 2) + '\n');
  if (e.GITHUB_OUTPUT) await writeFile(e.GITHUB_OUTPUT, Object.entries(images).map(([name, value]) => name + '_image=' + value + '\n').join(''), { flag: 'a' });
  return images;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { assert.equal(process.argv.length, 3); assert.equal(process.argv[2], 'resolve-images'); await resolveVerificationImages(); }
  catch { console.error('SYNTHETIC_PUBLIC_IMAGE_RESOLUTION_FAILED'); process.exitCode = 1; }
}
