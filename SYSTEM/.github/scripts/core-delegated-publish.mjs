// Autonomous certified-device publication. No long-term private key enters CI.
import assert from 'node:assert/strict';
import { hostProof } from '../../apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs';
import { createHash, randomBytes, createPublicKey, createPrivateKey, verify as verifySignature } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { readFile, writeFile, mkdir, copyFile, readdir, mkdtemp, rm, stat, cp, lstat } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPOSITORY, OUT, SIGNER_FINGERPRINT, TRUST_SOURCE, TRUST_SHA256, fileDigest } from './core-x-container.mjs';
import { canonicalAuthorization, verifyBuildAuthorization, verifyRuntimeAuthorization } from '../../apps/backend/src/system/integrity/core-build-authorization.ts';
import { CORE_INTEGRITY_TRUSTED_KEYS } from '../../apps/backend/src/system/integrity/core-integrity-trust.ts';
import {readCorePublicationPlan,PUBLICATION_VERSION,publicationImageVersion} from './core-publication-plan.mjs';
import {platformDescriptor,canonicalPlatforms} from '../../apps/backend/scripts/deployment/core-x-container/platform-contract.mjs';
const PLAN=await readCorePublicationPlan(fileURLToPath(new URL('../../',import.meta.url)));
export const VERSION=PLAN.version;
const TARGET=platformDescriptor(process.env.BONNI_CONTAINER_PLATFORM??'linux/amd64');
const IMAGE_VERSION=publicationImageVersion(VERSION);
const SIGNED_TAG=`bonni-core:${IMAGE_VERSION}-${TARGET.architecture}`;

const IMAGE_REPOSITORY = 'ghcr.io/bonni-community/bonni-core';
export const MARKER = '<!-- bonni-core-delegated-publication/v1 -->';
export const WORKFLOW = '.github/workflows/core-delegated-publish.yml';
const SIGNATURE_FILE = join(OUT, 'signed-context/CORE-INTEGRITY.json');
const AUTHORIZATION_FILE = join(OUT, 'delegated/PUBLIC-AUTHORIZATION.json');
const PUBLICATION_FILE = join(OUT, 'delegated/PUBLICATION.json');
const SOURCE_MARKER = '<!-- bonni-core-x-verified-source-draft/v1 -->';
const BUNDLE = `64-Bit-Bonni-Core-v${VERSION}-${TARGET.suffix}`;
const ZIP = BUNDLE + '.zip';
const RECEIPT = `Bonni-Core-v${VERSION}-${TARGET.suffix}-Installation.json`;
const MANIFEST_NAME=`Bonni-Core-v${VERSION}-${TARGET.suffix}-Manifest.json`;
const PUBLICATION_NAME=`Bonni-Core-v${VERSION}-${TARGET.suffix}-Runtime.json`;
const AGGREGATE_NAME=`Bonni-Core-v${VERSION}-Installationen.json`;
const RELEASE_DIRECTORY = join(OUT, 'release');
const SHA = /^[a-f0-9]{40}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u;
const json = async file => {const before=await lstat(file);assert.ok(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size<=32*1024*1024);const bytes=await readFile(file),after=await lstat(file);for(const field of ['dev','ino','size','mode','mtimeMs','ctimeMs'])assert.equal(before[field],after[field]);return strictJson(bytes.toString('utf8'),32*1024*1024);};
let capturedSigningInput;
export function captureSigningInput(environment = process.env) {
  const value = environment.BUILD_SIGNING_BUNDLE;
  delete environment.BUILD_SIGNING_BUNDLE;
  return value;
}
const stableJson = value => JSON.stringify(value, null, 2) + '\n';
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', ...options }).trim();
const digest = value => createHash('sha256').update(value).digest('hex');
async function publicationPlan(){
 const c=context();await verifyCheckoutSource(c);
 const matrix={include:PLAN.platforms.map(platform=>{const t=platformDescriptor(platform);return {platform:t.platform,runner:t.runner,suffix:t.suffix,architecture:t.architecture};})};
 if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,'matrix='+JSON.stringify(matrix)+'\nimage_version='+IMAGE_VERSION+'\n',{flag:'a'});
 console.info(JSON.stringify({version:VERSION,platforms:PLAN.platforms,matrix}));
}
function nativeImageId(name){const value=JSON.parse(run('docker',['image','inspect','--format','{{json .}}',name]));assert.equal(value.Os,'linux');assert.equal(value.Architecture,TARGET.architecture);assert.match(value.Id,IMAGE_ID);return value.Id;}
async function resolveTargetImages(){
 const c=context();assertNativeTarget();await verifyCheckoutSource(c);const images={};
 for(const [name,tag,repository]of [['node','node:24.24.0-bookworm-slim','node'],['database','postgres:16.14-bookworm','postgres'],['proxy','nginx:stable-bookworm','nginx']]){
  execFileSync('docker',['pull','--platform='+TARGET.dockerPlatform,tag],{stdio:'inherit'});nativeImageId(tag);
  const refs=JSON.parse(run('docker',['image','inspect','--format','{{json .RepoDigests}}',tag]));
  const ref=refs.find(value=>new RegExp('^(?:docker\\.io/library/)?'+repository+'@sha256:[a-f0-9]{64}$','u').test(value));assert.ok(ref);images[name]=ref;
 }
 await mkdir(OUT,{recursive:true});await writeFile(join(OUT,'base-images.json'),stableJson(images));
 if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,Object.entries(images).map(([name,value])=>name+'_image='+value+'\n').join(''),{flag:'a'});
}
export function context(e = process.env) {
  assert.equal(e.GITHUB_ACTIONS, 'true'); assert.equal(e.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(e.GITHUB_EVENT_NAME, 'workflow_dispatch'); assert.equal(e.GITHUB_REF, 'refs/heads/x');
  assert.match(e.INPUT_SOURCE_COMMIT ?? '', SHA); assert.equal(e.GITHUB_SHA, e.INPUT_SOURCE_COMMIT);
  assert.equal(e.BONNI_WORKFLOW_SHA, e.INPUT_SOURCE_COMMIT);
  assert.equal(e.INPUT_VERSION, VERSION); assert.match(e.INPUT_SOURCE_INVENTORY_SHA256 ?? '', HASH);
  assert.match(e.INPUT_REQUEST_ID ?? '', /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.match(e.INPUT_BUILD_SECRET ?? '', /^BONNI_CORE_BUILD_[A-F0-9]{48}$/u);
  assert.match(e.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/u); assert.match(e.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/u);
  return { commit: e.INPUT_SOURCE_COMMIT, sourceInventorySha256: e.INPUT_SOURCE_INVENTORY_SHA256,
    requestId: e.INPUT_REQUEST_ID, runId: e.GITHUB_RUN_ID, attempt: e.GITHUB_RUN_ATTEMPT,
    runUrl: `https://github.com/${REPOSITORY}/actions/runs/${e.GITHUB_RUN_ID}` };
}

const imageId = name => {
  const id = run('docker', ['image', 'inspect', '--format', '{{.Id}}', name]);
  assert.match(id, IMAGE_ID); return id;
};
async function saveImage(id, target) {
  const child = spawn('docker', ['save', id], { stdio: ['ignore', 'pipe', 'inherit'] });
  const status = new Promise((accept, reject) => {
    child.once('error', reject); child.once('exit', code => code === 0 ? accept() : reject(new Error('Docker image export failed.')));
  });
  await Promise.all([pipeline(child.stdout, createGzip({ level: 1 }), createWriteStream(target, { flags: 'wx' })), status]);
}
async function listFiles(directory, prefix = '') {
  const entries = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) entries.push(...await listFiles(join(directory, entry.name), path));
    else { assert.ok(entry.isFile(), 'Bundle cannot contain links or special files.'); entries.push(path); }
  }
  return entries.sort();
}
export function assertReleaseOwner(release) {
  assert.equal(release.tag_name, 'v' + VERSION);
  assert.equal(release.name, 'Bonni Core v' + VERSION);
  assert.ok(typeof release.body === 'string'
    && (release.body.includes(MARKER) || release.body.includes(SOURCE_MARKER)),
  'Existing release does not belong to this Core publication.');
}
export function validateInstallationReceipt(receipt,c,requireOffline=true,options={}) {
  const target=platformDescriptor(receipt.schema==='bonni.core-delegated-installable-release/v1'?'linux/amd64':receipt.platform);
  assert.equal(receipt.schema,target.platform==='linux/amd64'?'bonni.core-delegated-installable-release/v1':'bonni.core-delegated-installable-release/v2');assert.equal(receipt.version,VERSION);
  assert.ok((options.plan??PLAN).platforms.includes(target.platform));
  assert.equal(receipt.repository, REPOSITORY); assert.equal(receipt.sourceCommit, c.commit);
  assert.equal(receipt.sourceInventorySha256, c.sourceInventorySha256); assert.equal(receipt.requestId, c.requestId);
  assert.equal(receipt.runId, c.runId); assert.equal(receipt.runAttempt, c.attempt);
  assert.match(receipt.sourceCommit, SHA); assert.match(receipt.keyId, /^bonni-build-[a-f0-9]{48}$/u);
  assert.equal(receipt.rootFingerprintSha256, SIGNER_FINGERPRINT); assert.match(receipt.signerFingerprintSha256, HASH);
  validatePublicAuthorization(receipt.authorization,c,options);
  assert.equal(receipt.runtimeIntegrityVerified, true); assert.equal(receipt.containerComposeSmokePassed, true);
  assert.equal(typeof receipt.offlineInstallerSmokePassed, 'boolean');
  if (requireOffline) assert.equal(receipt.offlineInstallerSmokePassed, true);
  assert.equal(receipt.productionDeployed, false);
  assert.equal(receipt.addonDockerIsolationSmokePassed, true);
  assert.match(receipt.protectedProbeSha256, HASH);
  hostProof(receipt.addonDockerIsolation, receipt.images.core.id);
  assert.equal(receipt.archive.name,`64-Bit-Bonni-Core-v${VERSION}-${target.suffix}.zip`); assert.match(receipt.archive.sha256, HASH);
  assert.ok(Number.isSafeInteger(receipt.archive.size) && receipt.archive.size > 0);
  for (const component of ['core', 'database', 'proxy']) {
    assert.match(receipt.images[component].id, IMAGE_ID);
    const repository = { core: 'ghcr\\.io/bonni-community/bonni-core',
      database: '(?:docker\\.io/library/)?postgres', proxy: '(?:docker\\.io/library/)?nginx' }[component];
    assert.match(receipt.images[component].reference, new RegExp('^' + repository + '@sha256:[a-f0-9]{64}$', 'u'));
  }
}
async function packageInstallation() {
  const c = context();assertNativeTarget();
  const prepared = await validatePublication(c);
  const unsignedName = `bonni-core-unsigned:${IMAGE_VERSION}-${c.commit}`;
  assert.equal(imageId(unsignedName), prepared.unsignedImageId);
  // Repeat the actual final-image verification at the last packaging boundary.
  execFileSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--entrypoint', 'node',
    SIGNED_TAG, 'tools/core-integrity.ts', 'verify'], { stdio: 'inherit' });
  const finalId = nativeImageId(SIGNED_TAG);
  const isolation = hostProof(JSON.parse(run('sudo', ['--preserve-env=DOCKER_CONTEXT,DOCKER_HOST', 'bash',
    'deploy/core-x/addon-isolation/host-policy.sh', 'check', finalId, '4'])), finalId);
  const protectedProbeSha256 = run('docker', ['run', '--rm', '--pull', 'never', '--network', 'none',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--entrypoint', 'sha256sum',
    finalId, '/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/addon-probe.mjs']).split(/\s+/u)[0];
  assert.match(protectedProbeSha256, HASH);
  const tag = `${IMAGE_REPOSITORY}:${IMAGE_VERSION}-${TARGET.architecture}-${c.commit.slice(0, 12)}-${c.runId}-${c.attempt}`;
  run('docker', ['tag', finalId, tag]);
  assert.ok(process.env.GH_TOKEN && process.env.GITHUB_ACTOR);
  run('docker', ['login', 'ghcr.io', '--username', process.env.GITHUB_ACTOR, '--password-stdin'],
    { input: process.env.GH_TOKEN + '\n' });
  let coreReference;
  try {
    execFileSync('docker', ['push', tag], { stdio: 'inherit' });
    const refs = JSON.parse(run('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', tag]));
    coreReference = refs.find(ref => ref.startsWith(IMAGE_REPOSITORY + '@sha256:'));
    assert.match(coreReference ?? '', /^ghcr\.io\/bonni-community\/bonni-core@sha256:[a-f0-9]{64}$/u);
  } finally { run('docker', ['logout', 'ghcr.io']); }
  const images = {
    core: { reference: coreReference, id: finalId },
    database: { reference: prepared.images.database, id: nativeImageId(prepared.images.database) },
    proxy: { reference: prepared.images.proxy, id: nativeImageId(prepared.images.proxy) },
  };
  const directory = resolve(OUT, 'bundle', BUNDLE);
  await mkdir(join(directory, 'images'), { recursive: true }); await mkdir(RELEASE_DIRECTORY, { recursive: true });
  for (const name of ['compose.yaml', 'nginx.conf', 'settings.env.example', 'install.sh', 'install-app.sh', 'README-DE.md']) {
    await copyFile(join('deploy/core-x', name), join(directory, name));
  }
  await cp('deploy/core-x/addon-isolation', join(directory, 'addon-isolation'), { recursive: true, force: false, errorOnExist: true });
  await copyFile(SIGNATURE_FILE, join(directory, 'CORE-INTEGRITY.json'));
  const receiptBase = { schema: TARGET.platform==='linux/amd64'?'bonni.core-delegated-installable-release/v1':'bonni.core-delegated-installable-release/v2',...(TARGET.platform==='linux/amd64'?{}:{platform:TARGET.platform}), version: VERSION, repository: REPOSITORY,
    sourceCommit: c.commit, sourceInventorySha256: c.sourceInventorySha256, requestId: c.requestId,
    runId: c.runId, runAttempt: c.attempt, runUrl: c.runUrl,
    keyId: prepared.keyId, signerFingerprintSha256: prepared.signerFingerprintSha256, rootFingerprintSha256: SIGNER_FINGERPRINT,
    authorization: prepared.authorization, signedManifestSha256: prepared.signedManifestSha256,
    runtimeIntegrityVerified: true, containerComposeSmokePassed: true, productionDeployed: false, images,
    addonDockerIsolationSmokePassed: true, addonDockerIsolation: isolation, protectedProbeSha256 };
  await writeFile(join(directory, 'INSTALLATION-PRUEFUNG.json'), stableJson(receiptBase));
  await writeFile(join(directory, 'release.env'),
    `BONNI_CORE_IMAGE=${images.core.reference}\nBONNI_DATABASE_IMAGE=${images.database.reference}\nBONNI_PROXY_IMAGE=${images.proxy.reference}\n`
    + `BONNI_CORE_IMAGE_ID=${images.core.id}\nBONNI_DATABASE_IMAGE_ID=${images.database.id}\nBONNI_PROXY_IMAGE_ID=${images.proxy.id}\n`);
  for (const [component, image] of Object.entries(images)) await saveImage(image.id, join(directory, 'images', component + '.tar.gz'));
  const sums = [];
  for (const file of await listFiles(directory)) sums.push((await fileDigest(join(directory, file))).sha256 + '  ' + file);
  await writeFile(join(directory, 'SHA256SUMS'), sums.join('\n') + '\n');
  run('python3', ['-c',
    'import pathlib,sys,zipfile\nroot=pathlib.Path(sys.argv[1]); target=pathlib.Path(sys.argv[2])\n'
    + 'with zipfile.ZipFile(target,"x") as archive:\n'
    + ' for file in sorted(root.rglob("*")):\n'
    + '  if file.is_file(): archive.write(file,root.name+"/"+str(file.relative_to(root)),compress_type=zipfile.ZIP_STORED if file.suffix==".gz" else zipfile.ZIP_DEFLATED)\n',
    directory, resolve(RELEASE_DIRECTORY, ZIP)]);
  const archive = { name: ZIP, ...await fileDigest(join(RELEASE_DIRECTORY, ZIP)) };
  const receipt = { ...receiptBase, archive, offlineInstallerSmokePassed: false };
  validateInstallationReceipt(receipt, c, false);
  await writeFile(join(RELEASE_DIRECTORY, RECEIPT), stableJson(receipt));
  await copyFile(SIGNATURE_FILE,join(RELEASE_DIRECTORY,MANIFEST_NAME));
  await copyFile(PUBLICATION_FILE,join(RELEASE_DIRECTORY,PUBLICATION_NAME));
  await writeFile(join(RELEASE_DIRECTORY, ZIP + '.sha256'), `${archive.sha256}  ${ZIP}\n`);
  console.info(JSON.stringify({ package: ZIP, sha256: archive.sha256, image: coreReference,
    sourceCommit: c.commit, publicKeyId: prepared.keyId, productionDeployed: false }));
}
async function smokeOffline() {
  const c = context();assertNativeTarget();
  const receipt = await json(join(RELEASE_DIRECTORY, RECEIPT)); validateInstallationReceipt(receipt, c, false);
  assert.deepEqual(await fileDigest(join(RELEASE_DIRECTORY, ZIP)), { size: receipt.archive.size, sha256: receipt.archive.sha256 });
  const temporary = await mkdtemp(resolve(OUT, 'offline-smoke-'));
  const project = 'bonni-offline-smoke-' + c.runId + '-' + c.attempt;
  const directory = join(temporary, BUNDLE);
  const compose = ['compose', '--project-name', project, '--project-directory', directory,
    '--env-file', join(directory, '.env'), '--env-file', join(directory, 'release.env'),
    '--env-file', join(directory, '.resolved-images.env'), '-f', join(directory, 'compose.yaml'),
    '-f', join(directory, 'addon-isolation/compose-abi4.yaml')];
  try {
    run('python3', ['-c', 'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: z.extractall(sys.argv[2])',
      resolve(RELEASE_DIRECTORY, ZIP), temporary]);
    await mkdir(join(directory, '.secrets'), { mode: 0o700 });
    await writeFile(join(directory, '.secrets/admin-password'), 'Synthetic!Offline-' + randomBytes(24).toString('hex'), { mode: 0o600 });
    await writeFile(join(directory, '.env'), 'BONNI_HTTP_BIND=127.0.0.1\nBONNI_HTTP_PORT=0\nBONNI_SYSTEM_NAME=Synthetic-Offline-Smoke\nBONNI_ADDON_ISOLATION_ABI=4\n');
    execFileSync('sudo', ['--preserve-env=DOCKER_CONTEXT,DOCKER_HOST,COMPOSE_PROJECT_NAME', 'bash', 'install.sh', 'offline'], { cwd: directory,
      env: { ...process.env, COMPOSE_PROJECT_NAME: project }, stdio: 'inherit' });
    run('sudo', ['chown', `${process.getuid()}:${process.getgid()}`, join(directory, '.resolved-images.env'), join(directory, '.addon-host-policy.json')]);
    const address = run('docker', [...compose, 'port', 'core', '8080']);
    execFileSync(process.execPath, [resolve('deploy/core-x/smoke-probe.mjs'), 'http://' + address,
      join(directory, '.secrets/admin-password'), join(temporary, 'probe.json'), 'create'], { stdio: 'inherit' });
    const resolved = await readFile(join(directory, '.resolved-images.env'), 'utf8');
    assert.ok(resolved.includes('BONNI_PULL_POLICY=never'));
    receipt.offlineInstallerSmokePassed = true;
    await writeFile(join(RELEASE_DIRECTORY, RECEIPT), stableJson(receipt));
    console.info('Actual offline ZIP installer passed using its bundled images, ID checks and real login.');
  } finally {
    try { run('docker', [...compose, 'down', '-v', '--remove-orphans'], { stdio: 'ignore' }); } catch { /* only this disposable test project */ }
    await rm(temporary, { recursive: true, force: true });
  }
}
async function github(path, method = 'GET', body, optional = false) {
  if (method !== 'GET') validatePublicAuthorization(await json(AUTHORIZATION_FILE), context());
  assert.ok(process.env.GH_TOKEN);
  const response = await fetch('https://api.github.com/repos/' + REPOSITORY + path, {
    method, redirect: 'error', headers: { authorization: 'Bearer ' + process.env.GH_TOKEN, accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000) });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub release request returned HTTP ' + response.status);
  return response.status === 204 ? null : response.json();
}
export function installerFiles(platform,version=VERSION){
  const t=platformDescriptor(platform),base=`Bonni-Core-v${version}-${t.suffix}`;
  return {platform:t.platform,name:`64-Bit-${base}.zip`,receiptName:base+'-Installation.json',manifestName:base+'-Manifest.json',publicationName:base+'-Runtime.json'};
}
let sourceIntegrityEngine;
export async function verifyTargetProof(receipt,c,target,manifest,metadata,signatureBytes,options={}){
  validateInstallationReceipt(receipt,c,true,options);validatePublicAuthorization(metadata.authorization,c,options);
  exact(metadata,['schema','version','repository','sourceCommit','sourceInventorySha256','requestId','runId','runAttempt','keyId','signerFingerprintSha256','rootFingerprintSha256','unsignedImageId','images','protectedFiles','pendingManifestSha256','signedManifestSha256','authorization']);
  assert.equal(metadata.repository,REPOSITORY);assert.match(metadata.unsignedImageId,IMAGE_ID);assert.match(metadata.pendingManifestSha256,HASH);
  assert.equal(metadata.schema,'bonni.core-delegated-runtime-publication/v1');assert.equal(metadata.version,VERSION);
  for(const key of ['sourceCommit','sourceInventorySha256','requestId','runId','runAttempt'])assert.equal(metadata[key],receipt[key]);
  assert.equal(metadata.rootFingerprintSha256,SIGNER_FINGERPRINT);assert.equal(metadata.keyId,receipt.keyId);
  assert.equal(metadata.signedManifestSha256,digest(signatureBytes));assert.equal(receipt.signedManifestSha256,digest(signatureBytes));
  assert.equal(canonicalAuthorization(metadata.authorization),canonicalAuthorization(receipt.authorization));
  assert.equal(metadata.images.database,receipt.images.database.reference);assert.equal(metadata.images.proxy,receipt.images.proxy.reference);
  exact(manifest,['payload','keyId','signature','delegation']);assert.equal(manifest.keyId,receipt.keyId);
  assert.equal(manifest.payload.version,VERSION);assert.equal(manifest.payload.platform,'linux');assert.equal(manifest.payload.arch,target.nodeArch);assert.equal(manifest.payload.nodeMajor,24);
  assert.equal(manifest.payload.files.length,metadata.protectedFiles);assert.ok(metadata.protectedFiles>0);
  const delegation=manifest.delegation;assert.equal(delegation.repository,REPOSITORY);assert.equal(delegation.workflow,WORKFLOW);
  for(const key of ['sourceCommit','sourceInventorySha256','requestId','runId','runAttempt'])assert.equal(delegation[key],c[key==='sourceCommit'?'commit':key==='runAttempt'?'attempt':key]);
  assert.equal(canonicalAuthorization(delegation.authorization),canonicalAuthorization(receipt.authorization.runtimeAuthorization));
  const key=validatePublicAuthorization(receipt.authorization,c,options);assert.equal(receipt.signerFingerprintSha256,digest(key.export({type:'spki',format:'der'})));
  sourceIntegrityEngine??=await import(new URL('../../apps/backend/src/system/integrity/core-integrity.ts',import.meta.url));
  assert.equal(typeof manifest.signature,'string');const signature=Buffer.from(manifest.signature,'base64');assert.equal(signature.length,64);assert.equal(signature.toString('base64'),manifest.signature);
  assert.ok(verifySignature(null,sourceIntegrityEngine.coreDelegatedIntegritySignatureBytes(manifest.payload,delegation),key,signature));
}
export function aggregateInstallationRecord(c,installers,plan=PLAN){
  assert.equal(plan.version,VERSION);assert.deepEqual(plan.platforms,canonicalPlatforms(plan.platforms));
  assert.deepEqual(installers.map(i=>i.platform),plan.platforms);
  for(const entry of installers){const names=installerFiles(entry.platform);exact(entry,['platform','name','sha256','sizeBytes','receiptName']);assert.equal(entry.name,names.name);assert.equal(entry.receiptName,names.receiptName);assert.match(entry.sha256,HASH);assert.ok(Number.isSafeInteger(entry.sizeBytes)&&entry.sizeBytes>0);}
  return {schema:'bonni.core-delegated-installable-release/v2',version:VERSION,repository:REPOSITORY,sourceCommit:c.commit,sourceInventorySha256:c.sourceInventorySha256,requestId:c.requestId,runId:c.runId,runAttempt:c.attempt,platforms:[...plan.platforms],installers};
}
async function validateReleaseSet(c){
  const installers=[],receipts=[],assets=[];
  for(const platform of PLAN.platforms){
    const names=installerFiles(platform),receipt=await json(join(RELEASE_DIRECTORY,names.receiptName));
    validateInstallationReceipt(receipt,c);const archive=await fileDigest(join(RELEASE_DIRECTORY,names.name));assert.deepEqual(archive,{size:receipt.archive.size,sha256:receipt.archive.sha256});
    const signature=await readFile(join(RELEASE_DIRECTORY,names.manifestName));
    await verifyTargetProof(receipt,c,platformDescriptor(platform),strictJson(signature.toString('utf8'),32*1024*1024),await json(join(RELEASE_DIRECTORY,names.publicationName)),signature);
    assert.equal(await readFile(join(RELEASE_DIRECTORY,names.name+'.sha256'),'utf8'),archive.sha256+'  '+names.name+'\n');
    installers.push({platform,name:names.name,sha256:archive.sha256,sizeBytes:archive.size,receiptName:names.receiptName});receipts.push(receipt);
    assets.push(names.name,names.name+'.sha256',names.receiptName,names.manifestName,names.publicationName);
  }
  return {record:aggregateInstallationRecord(c,installers),receipts,assets};
}
async function aggregateInstallations(){const c=context();await verifyCheckoutSource(c);const set=await validateReleaseSet(c);await writeFile(join(RELEASE_DIRECTORY,AGGREGATE_NAME),stableJson(set.record));console.info(JSON.stringify(set.record));}
async function releaseInstallation() {
  const c=context();await verifyCheckoutSource(c);const set=await validateReleaseSet(c);
  await mkdir(join(OUT,'delegated'),{recursive:true});await writeFile(AUTHORIZATION_FILE,stableJson(set.receipts[0].authorization),{mode:0o600,flag:'wx'});
  assert.equal(canonicalAuthorization(await json(join(RELEASE_DIRECTORY,AGGREGATE_NAME))),canonicalAuthorization(set.record));
  const matches=[];
  for(let page=1;page<=100;page++){const list=await github('/releases?per_page=100&page='+page);assert.ok(Array.isArray(list));matches.push(...list.filter(item=>item.tag_name==='v'+VERSION));assert.ok(matches.length<=1);if(list.length<100)break;assert.ok(page<100);}
  let release=matches[0];if(release){assertReleaseOwner(release);assert.equal(release.draft,true,'An already published version will not be overwritten.');}
  if(!release)release=await github('/releases','POST',{tag_name:'v'+VERSION,target_commitish:c.commit,name:'Bonni Core v'+VERSION,body:MARKER+'\n'+releaseProof(c)+'\n',draft:true,prerelease:false});
  assertReleaseOwner(release);assert.equal(release.draft,true);
  const sourceNames=[`Bonni-Core-v${VERSION}-Quellcode.zip`,`Bonni-Core-v${VERSION}-CI-Pruefung.json`],sourceReceipt=await json(join('ci-output/release',sourceNames[1]));
  assert.equal(sourceReceipt.version,VERSION);assert.equal(sourceReceipt.commit,c.commit);assert.equal(sourceReceipt.runId,c.runId);assert.equal(sourceReceipt.runAttempt,c.attempt);assert.equal(sourceReceipt.runtimeSigned,false);assert.equal(sourceReceipt.productionDeployed,false);assert.equal(sourceReceipt.archiveSha256,(await fileDigest(join('ci-output/release',sourceNames[0]))).sha256);
  const releaseAssets=[...set.assets,AGGREGATE_NAME],files=[...releaseAssets.map(name=>[RELEASE_DIRECTORY,name]),...sourceNames.map(name=>['ci-output/release',name])];
  for(const [directory,name]of files){
    for(const receipt of set.receipts)validatePublicAuthorization(receipt.authorization,c);
    const file=join(directory,name),expected=await fileDigest(file),hash='sha256:'+expected.sha256;
    release=await currentOwnedDraft(release.id);const prior=release.assets.find(asset=>asset.name===name);if(prior?.digest===hash)continue;if(prior)await github('/releases/assets/'+prior.id,'DELETE');
    const upload=await fetch(`https://uploads.github.com/repos/${REPOSITORY}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,{method:'POST',headers:{authorization:'Bearer '+process.env.GH_TOKEN,'content-type':name.endsWith('.zip')?'application/zip':'application/octet-stream'},body:await openAsBlob(file),redirect:'error',signal:AbortSignal.timeout(300000)});
    assert.ok(upload.ok);const asset=await upload.json();assert.equal(asset.size,expected.size);assert.equal(asset.digest,hash);
  }
  await verifyCheckoutSource(c);await validateReleaseSet(c);await bindUnpublishedTag(c,release.id);
  const downloads=set.record.installers.map(i=>`- ${i.platform}: [${i.name}](https://github.com/${REPOSITORY}/releases/download/v${VERSION}/${i.name})`).join('\n');
  const notes=`${MARKER}\n${releaseProof(c)}\n\n${PLAN.releaseNotes}\n\n`
    +`Bonni Core v${VERSION}: installierbare, signierte Linux-Container mit Node.js 24.\n\n${downloads}\n\n`
    +'Das vorhandene Installationspaket enthält Installer, Web-Einrichtung, Datenbank-Bootstrap, Lizenzdateien und die gebündelten Images. Nach Entpacken `bash install.sh` beziehungsweise `bash install.sh offline` verwenden.\n\n'
    +'- Freigabe: vorhandene Master-Vertrauensbasis → zertifiziertes Entwicklergerät → quell- und versionsgebundene CI-Baufreigabe.\n'
    +'- Abnahme je Ziel: vollständige Vorprüfung, signierter Containerstart, PostgreSQL-Bootstrap, Anmeldung, API-Version, persistenter Neustart, Manipulationssperre, Add-on-Isolation und tatsächliche Offline-ZIP-Installation.\n\n'
    +`Quellstand: [${c.commit}](https://github.com/${REPOSITORY}/tree/${c.commit}). [GitHub-Abnahme](${c.runUrl}).\n\n`
    +'Die getrennte dauerhafte Laufzeitberechtigung ist keine vertrauenswürdige Zeitstempelbestätigung. Bestehende Datenbanken und Produktionssysteme wurden nicht verändert.\n';
  for(const receipt of set.receipts)validatePublicAuthorization(receipt.authorization,c);await currentOwnedDraft(release.id);
  release=await github('/releases/'+release.id,'PATCH',{name:'Bonni Core v'+VERSION,body:notes,target_commitish:c.commit,draft:false,prerelease:false,make_latest:'true'});
  assertReleaseOwner(release);assert.equal(release.draft,false);assert.equal(release.prerelease,false);const confirmed=await github('/releases/'+release.id);assertReleaseOwner(confirmed);assert.ok(confirmed.body.includes(releaseProof(c)));
  for(const name of releaseAssets){const asset=confirmed.assets.find(item=>item.name===name);assert.ok(asset);const expected=await fileDigest(join(RELEASE_DIRECTORY,name));assert.equal(asset.state,'uploaded');assert.equal(asset.size,expected.size);assert.equal(asset.digest,'sha256:'+expected.sha256);}
  console.info(JSON.stringify({version:VERSION,url:confirmed.html_url,installers:set.record.installers,sourceCommit:c.commit,sourceInventorySha256:c.sourceInventorySha256,requestId:c.requestId,signed:true,installedInDisposableTests:true,productionDeployed:false}));
}

function assertNativeTarget(){assert.ok(PLAN.platforms.includes(TARGET.platform));assert.equal(process.platform,'linux');assert.equal(process.arch,TARGET.nodeArch);assert.equal(Number(process.versions.node.split('.')[0]),24);}

function exact(value, fields) {
  assert.ok(value && Object.getPrototypeOf(value) === Object.prototype);
  assert.deepEqual(Object.keys(value).sort(), fields.slice().sort());
}
function strictJson(raw,maxBytes=128*1024) {
  assert.equal(typeof raw, 'string'); assert.ok(Buffer.byteLength(raw)<=maxBytes);
  const parsed = JSON.parse(raw), stack = [];
  for (const match of raw.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/gu)) {
    const token = match[0], parent = stack.at(-1);
    if (token === '{' || token === '[') { assert.ok(stack.length < 32); stack.push({ object: token === '{', key: token === '{', keys: new Set() }); }
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ',' && parent?.object) parent.key = true;
    else if (token.startsWith('"') && parent?.object && parent.key) { const key = JSON.parse(token); assert.ok(!parent.keys.has(key)); parent.keys.add(key); parent.key = false; }
  }
  return parsed;
}
const ignoredSource = name => name.split('/').some(part => /^(?:node_modules|\.git|dist|coverage|\.cache|\.next|\.turbo|test-results|playwright-report|verification|Pruefung|__MACOSX)$/iu.test(part))
  || /(?:^|\/)\.DS_Store$/u.test(name) || /\.tsbuildinfo$/u.test(name)
  || /(?:^|\/)(?:src\/generated\/prisma|database\/client)(?:\/|$)/u.test(name)
  || ['.release/core-x/approval.json', '.release/core-x/CORE-INTEGRITY.json'].includes(name);
export async function inspectCheckoutSource(commit, root = process.cwd()) {
  assert.match(commit, SHA); assert.equal(run('git', ['rev-parse', 'HEAD'], { cwd: root }), commit);
  const tree = execFileSync('git', ['ls-tree', '-r', '-z', commit], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const files = [], aliases = new Set(); let total = 0;
  for (const line of tree.split('\0').filter(Boolean)) {
    const match = /^([0-9]{6}) (blob|commit) ([a-f0-9]{40})\t([^\0]+)$/u.exec(line); assert.ok(match);
    const [, mode, kind, object, name] = match;
    assert.ok(name === name.normalize('NFC') && !/[\\\x00-\x1f\x7f]/u.test(name) && !name.startsWith('/') && name.split('/').every(part => part && part !== '.' && part !== '..'));
    if (ignoredSource(name)) continue;
    assert.ok(!aliases.has(name.toLowerCase())); aliases.add(name.toLowerCase());
    assert.equal(kind, 'blob'); assert.ok(['100644', '100755'].includes(mode));
    const file = resolve(root, name); assert.ok(file.startsWith(resolve(root) + '/'));
    const before = await lstat(file); assert.ok(before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size <= 8 * 1024 * 1024);
    const bytes = await readFile(file), after = await lstat(file); assert.equal(bytes.length, before.size);
    for (const key of ['dev', 'ino', 'size', 'mode', 'mtimeMs', 'ctimeMs']) assert.equal(before[key], after[key]);
    assert.equal(createHash('sha1').update(Buffer.from('blob ' + bytes.length + '\0')).update(bytes).digest('hex'), object);
    assert.equal((before.mode & 0o111) !== 0, mode === '100755');
    total += bytes.length; assert.ok(total <= 192 * 1024 * 1024); assert.ok(files.length < 20000);
    files.push({ path: name, sha256: digest(bytes), sizeBytes: bytes.length, mode });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files, sha256: digest(JSON.stringify(files)) };
}
async function verifyCheckoutSource(c) {
  const result = await inspectCheckoutSource(c.commit); assert.equal(result.sha256, c.sourceInventorySha256);
  assert.equal((await json('package.json')).version, VERSION);
  assert.equal(digest(await readFile(TRUST_SOURCE)), TRUST_SHA256);
  const anchor = createPublicKey(CORE_INTEGRITY_TRUSTED_KEYS['bonni-release-set-01']);
  assert.equal(digest(anchor.export({ type: 'spki', format: 'der' })), SIGNER_FINGERPRINT);
  return result;
}
export function validatePublicAuthorization(value, c, options = {}) {
  exact(value, ['schema', 'version', 'repository', 'sourceCommit', 'sourceInventorySha256', 'requestId', 'runId', 'runAttempt', 'keyId', 'buildAuthorization', 'runtimeAuthorization']);
  assert.equal(value.schema, 'bonni.core-delegated-ci-authorization/v1'); assert.equal(value.version, VERSION);
  assert.equal(value.repository, REPOSITORY); assert.equal(value.sourceCommit, c.commit);
  assert.equal(value.sourceInventorySha256, c.sourceInventorySha256); assert.equal(value.requestId, c.requestId);
  assert.equal(value.runId, c.runId); assert.equal(value.runAttempt, c.attempt);
  assert.match(value.keyId, /^bonni-build-[a-f0-9]{48}$/u);
  const target = { trustedKeys: options.trustedKeys ?? CORE_INTEGRITY_TRUSTED_KEYS, version: VERSION,
    keyId: value.keyId, sourceSha256: c.sourceInventorySha256, now: options.now };
  const live = verifyBuildAuthorization(value.buildAuthorization, target);
  const durable = verifyRuntimeAuthorization(value.runtimeAuthorization, { ...target, mode: 'live' });
  assert.ok(live.equals(durable));
  const buildCertificate = value.buildAuthorization.buildCertificate, runtimeCertificate = value.runtimeAuthorization.runtimeCertificate;
  assert.equal(buildCertificate.issuerKeyId, runtimeCertificate.issuerKeyId);
  assert.equal(canonicalAuthorization(value.buildAuthorization.coreCertificates), canonicalAuthorization(value.runtimeAuthorization.coreCertificates));
  assert.equal(buildCertificate.issuedAt, runtimeCertificate.issuedAt);
  assert.ok(Date.parse(buildCertificate.expiresAt) - Date.parse(buildCertificate.issuedAt) <= 6 * 3600000);
  assert.ok(Date.parse(runtimeCertificate.buildBefore) <= Date.parse(buildCertificate.expiresAt));
  assert.equal(value.keyId, 'bonni-build-' + digest(live.export({ type: 'spki', format: 'der' })).slice(0, 48));
  return live;
}
export function readSigningBundle(raw, c, options = {}) {
  const bundle = strictJson(raw); exact(bundle, ['keyId', 'privateKey', 'authorization', 'runtimeAuthorization']);
  assert.equal(typeof bundle.privateKey, 'string'); assert.ok(bundle.privateKey.length < 4096);
  const publicRecord = { schema: 'bonni.core-delegated-ci-authorization/v1', version: VERSION, repository: REPOSITORY,
    sourceCommit: c.commit, sourceInventorySha256: c.sourceInventorySha256, requestId: c.requestId,
    runId: c.runId, runAttempt: c.attempt, keyId: bundle.keyId, buildAuthorization: bundle.authorization,
    runtimeAuthorization: bundle.runtimeAuthorization };
  let key;
  try { key = createPrivateKey(bundle.privateKey); }
  finally { bundle.privateKey = ''; }
  assert.equal(key.type, 'private'); assert.equal(key.asymmetricKeyType, 'ed25519');
  const authorized = validatePublicAuthorization(publicRecord, c, options); assert.ok(authorized.equals(createPublicKey(key)));
  if (options.secretName !== undefined) assert.equal(options.secretName, 'BONNI_CORE_BUILD_' + publicRecord.keyId.slice(12).toUpperCase());
  return { privateKey: key, publicRecord };
}
async function withSecretBundle(c, callback) {
  let raw = capturedSigningInput, bundle;
  capturedSigningInput = undefined;
  try { assert.ok(raw); bundle = readSigningBundle(raw, c, { secretName: process.env.INPUT_BUILD_SECRET }); raw = ''; return await callback(bundle); }
  finally { raw = ''; bundle = undefined; }
}
async function authorizeBuild() {
  const c = context();assertNativeTarget();await verifyCheckoutSource(c);
  await withSecretBundle(c, async ({ publicRecord }) => {
    await mkdir(join(OUT, 'delegated'), { recursive: true });
    await writeFile(AUTHORIZATION_FILE, stableJson(publicRecord), { mode: 0o600, flag: 'wx' });
  });
  console.info('Vorhandene Master-/Gerätefreigabe und aktuell gültige quellgebundene CI-Baufreigabe bestätigt.');
}
export function releaseProof(c) {
  const proof = { version: VERSION, sourceCommit: c.commit, sourceInventorySha256: c.sourceInventorySha256,
    requestId: c.requestId, runId: c.runId, runAttempt: c.attempt };
  return '<!-- bonni-core-delegated-proof:' + Buffer.from(JSON.stringify(proof)).toString('base64') + ' -->';
}
async function runtimeEngine() {
  const directory = resolve(OUT, 'runtime');
  const { pathToFileURL } = await import('node:url');
  const trust = await import(pathToFileURL(join(directory, 'apps/backend/dist/system/integrity/core-integrity-trust.js')).href);
  assert.deepEqual(trust.CORE_INTEGRITY_TRUSTED_KEYS, CORE_INTEGRITY_TRUSTED_KEYS);
  const engine = await import(pathToFileURL(join(directory, 'apps/backend/dist/system/integrity/core-integrity.js')).href);
  return { directory, engine };
}
function compareRuntimeSource(payload, source, engine) {
  const entries = new Map(payload.files.map(file => [file.path, file]));
  for (const file of source.files) {
    const entry = entries.get(file.path), required = engine.CORE_INTEGRITY_FIXED_FILES.includes(file.path)
      || engine.CORE_INTEGRITY_ROOTS.some(root => file.path === root || file.path.startsWith(root + '/'));
    if (required || entry) { assert.ok(entry && entry.type === 'file'); assert.equal(entry.sha256, file.sha256);
      assert.equal(entry.size, file.sizeBytes); assert.equal(entry.executable, file.mode === '100755'); }
  }
}
async function signRuntime() {
  const c = context();assertNativeTarget();const source = await verifyCheckoutSource(c);
  const publicRecord = await json(AUTHORIZATION_FILE); validatePublicAuthorization(publicRecord, c);
  const { directory, engine } = await runtimeEngine();
  const pending = await readFile(join(directory, 'CORE-INTEGRITY.pending.json'));
  const payload = engine.buildCoreIntegrityPayload(directory); assert.equal(pending.toString('utf8'), stableJson(payload));
  assert.equal(payload.version, VERSION); assert.equal(payload.platform, 'linux'); assert.equal(payload.arch,TARGET.nodeArch); assert.equal(payload.nodeMajor, 24);
  assert.equal(digest(await readFile(join(directory, TRUST_SOURCE))), TRUST_SHA256); compareRuntimeSource(payload, source, engine);
  const unsigned = `bonni-core-unsigned:${IMAGE_VERSION}-${c.commit}`, unsignedImageId = (await readFile(join(OUT, 'unsigned-image-id'), 'utf8')).trim();
  assert.match(unsignedImageId, IMAGE_ID); assert.equal(imageId(unsigned), unsignedImageId);
  const images = await json(join(OUT, 'base-images.json'));
  for (const [component, repository] of [['node', 'node'], ['database', 'postgres'], ['proxy', 'nginx']]) assert.match(images[component], new RegExp('^(?:docker\\.io/library/)?' + repository + '@sha256:[a-f0-9]{64}$', 'u'));
  await withSecretBundle(c, async ({ privateKey, publicRecord: current }) => {
    assert.equal(canonicalAuthorization(current), canonicalAuthorization(publicRecord));
    const delegation = { schema: 'bonni.core-runtime-delegation/v1', authorization: current.runtimeAuthorization,
      repository: REPOSITORY, workflow: WORKFLOW, sourceCommit: c.commit, sourceInventorySha256: c.sourceInventorySha256,
      runId: c.runId, runAttempt: c.attempt, requestId: c.requestId };
    const manifest = engine.signDelegatedCoreIntegrity(payload, current.keyId, privateKey, delegation, current.buildAuthorization);
    await mkdir(join(OUT, 'signed-context'), { recursive: true });
    await copyFile('deploy/core-x/Dockerfile.signed', join(OUT, 'signed-context/Dockerfile'));
    const signature = stableJson(manifest); await writeFile(SIGNATURE_FILE, signature, { mode: 0o644, flag: 'wx' });
    await writeFile(join(directory, 'CORE-INTEGRITY.json'), signature, { mode: 0o644, flag: 'wx' });
    engine.verifyCoreIntegritySync(directory, { expectedVersion: VERSION });
    const metadata = { schema: 'bonni.core-delegated-runtime-publication/v1', version: VERSION, repository: REPOSITORY,
      sourceCommit: c.commit, sourceInventorySha256: c.sourceInventorySha256, requestId: c.requestId,
      runId: c.runId, runAttempt: c.attempt, keyId: current.keyId,
      signerFingerprintSha256: digest(createPublicKey(privateKey).export({ type: 'spki', format: 'der' })),
      rootFingerprintSha256: SIGNER_FINGERPRINT, unsignedImageId, images, protectedFiles: payload.files.length,
      pendingManifestSha256: digest(pending), signedManifestSha256: digest(signature), authorization: current };
    await writeFile(PUBLICATION_FILE, stableJson(metadata), { mode: 0o644, flag: 'wx' });
  });
  assert.equal(imageId(unsigned), unsignedImageId);
  console.info('Unveränderte finale Runtime mit der zertifizierten kurzlebigen CI-Bauberechtigung signiert.');
}
async function validatePublication(c) {
  assertNativeTarget();
  const value = await json(PUBLICATION_FILE);
  exact(value, ['schema', 'version', 'repository', 'sourceCommit', 'sourceInventorySha256', 'requestId', 'runId', 'runAttempt',
    'keyId', 'signerFingerprintSha256', 'rootFingerprintSha256', 'unsignedImageId', 'images', 'protectedFiles',
    'pendingManifestSha256', 'signedManifestSha256', 'authorization']);
  assert.equal(value.schema, 'bonni.core-delegated-runtime-publication/v1'); assert.equal(value.version, VERSION); assert.equal(value.repository, REPOSITORY);
  assert.equal(value.sourceCommit, c.commit); assert.equal(value.sourceInventorySha256, c.sourceInventorySha256);
  assert.equal(value.requestId, c.requestId); assert.equal(value.runId, c.runId); assert.equal(value.runAttempt, c.attempt);
  assert.equal(value.rootFingerprintSha256, SIGNER_FINGERPRINT); assert.match(value.unsignedImageId, IMAGE_ID);
  const key = validatePublicAuthorization(value.authorization, c);
  assert.equal(value.signerFingerprintSha256, digest(key.export({ type: 'spki', format: 'der' })));
  assert.equal(value.keyId, value.authorization.keyId); assert.match(value.pendingManifestSha256, HASH); assert.match(value.signedManifestSha256, HASH);
  assert.equal((await fileDigest(SIGNATURE_FILE)).sha256, value.signedManifestSha256);
  const manifest = await json(SIGNATURE_FILE); assert.equal(manifest.keyId, value.keyId); assert.equal(manifest.payload.files.length, value.protectedFiles);
  assert.equal(manifest.delegation.sourceCommit, c.commit); assert.equal(manifest.delegation.sourceInventorySha256, c.sourceInventorySha256);
  assert.equal(manifest.delegation.runId, c.runId); assert.equal(manifest.delegation.runAttempt, c.attempt); assert.equal(manifest.delegation.requestId, c.requestId);
  const { directory, engine } = await runtimeEngine(); engine.verifyCoreIntegritySync(directory, { expectedVersion: VERSION });
  return value;
}
async function currentOwnedDraft(id) {
  assert.ok(Number.isSafeInteger(id) && id > 0);
  const release = await github('/releases/' + id); assertReleaseOwner(release);
  assert.equal(release.draft, true, 'An already published release cannot be changed.');
  return release;
}
export async function bindUnpublishedTag(c, releaseId, deps = {}) {
  const api = deps.api ?? github, transport = deps.fetch ?? fetch;
  const assertDraft = deps.assertDraft ?? currentOwnedDraft;
  await assertDraft(releaseId);
  const tag = await api('/git/ref/tags/v' + VERSION, 'GET', undefined, true);
  if (!tag) return; assert.equal(tag.object.type, 'commit'); assert.match(tag.object.sha, SHA);
  if (tag.object.sha === c.commit) return;
  const repository = await api(''); assert.ok(repository.node_id);
  await assertDraft(releaseId);
  if (deps.authorize) await deps.authorize(); else validatePublicAuthorization(await json(AUTHORIZATION_FILE), c);
  const response = await transport('https://api.github.com/graphql', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: { authorization: 'Bearer ' + process.env.GH_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'mutation PublicationTag($input: UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}',
      variables: { input: { repositoryId: repository.node_id, refUpdates: [{ name: 'refs/tags/v' + VERSION, beforeOid: tag.object.sha, afterOid: c.commit, force: false }] } } }) });
  assert.ok(response.ok); const result = await response.json(); assert.ok(!result.errors?.length);
  const actual = await api('/git/ref/tags/v' + VERSION); assert.equal(actual.object.type, 'commit'); assert.equal(actual.object.sha, c.commit);
  await assertDraft(releaseId);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  capturedSigningInput = captureSigningInput(); // Before context checks, Git, runtime imports or Docker children.
  try {
    assert.equal(process.argv.length, 3);
    const command = process.argv[2];
    if (command === 'plan') await publicationPlan();
    else if (command === 'resolve-images') await resolveTargetImages();
    else if (command === 'source-check') await verifyCheckoutSource(context());
    else if (command === 'authorize') await authorizeBuild();
    else if (command === 'sign') await signRuntime();
    else if (command === 'package') await packageInstallation();
    else if (command === 'smoke-offline') await smokeOffline();
    else if (command === 'aggregate') await aggregateInstallations();
    else if (command === 'release') await releaseInstallation();
    else throw new Error('COMMAND_INVALID');
  } catch {
    // Never print a caught crypto/child error, secret bundle, environment or raw request.
    console.error(JSON.stringify({ ok: false, code: 'CORE_DELEGATED_PUBLICATION_FAILED',
      message: 'Core-Veröffentlichung angehalten. Den fehlgeschlagenen Prüfschritt prüfen; keine automatische Wiederholung.' }));
    process.exitCode = 1;
  } finally { capturedSigningInput = undefined; delete process.env.BUILD_SIGNING_BUNDLE; }
}
