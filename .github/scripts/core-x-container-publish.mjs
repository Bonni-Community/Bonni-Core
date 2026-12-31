// Runs only after the existing root signature and actual Compose smoke pass.
import assert from 'node:assert/strict';
import { hostProof } from '../../apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { readFile, writeFile, mkdir, copyFile, readdir, mkdtemp, rm, stat, cp } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION, REPOSITORY, OUT, SIGNER, SIGNER_FINGERPRINT, APPROVAL_FILE,
  SIGNATURE_FILE, validatePrepared, validateApproval, fileDigest } from './core-x-container.mjs';

const IMAGE_REPOSITORY = 'ghcr.io/bonni-community/bonni-core';
const MARKER = '<!-- bonni-core-x-installable-release/v1 -->';
const SOURCE_MARKER = '<!-- bonni-core-x-verified-source-draft/v1 -->';
const BUNDLE = `64-Bit-Bonni-Core-v${VERSION}-AMD64`;
const ZIP = BUNDLE + '.zip';
const RECEIPT = `Bonni-Core-v${VERSION}-AMD64-Installation.json`;
const RELEASE_DIRECTORY = join(OUT, 'release');
const SHA = /^[a-f0-9]{40}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u;
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const stableJson = value => JSON.stringify(value, null, 2) + '\n';
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', ...options }).trim();
const digest = value => createHash('sha256').update(value).digest('hex');
function context() {
  const e = process.env;
  assert.equal(e.GITHUB_ACTIONS, 'true'); assert.equal(e.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(e.GITHUB_REF, 'refs/heads/x'); assert.match(e.GITHUB_SHA ?? '', SHA);
  assert.match(e.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/u); assert.match(e.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/u);
  return { commit: e.GITHUB_SHA, runId: e.GITHUB_RUN_ID, attempt: e.GITHUB_RUN_ATTEMPT,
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
export function validateInstallationReceipt(receipt, c, requireOffline = true) {
  assert.equal(receipt.schema, 'bonni.core-installable-release/v1'); assert.equal(receipt.version, VERSION);
  assert.equal(receipt.repository, REPOSITORY); assert.equal(receipt.approvalCommit, c.commit);
  assert.equal(receipt.runId, c.runId); assert.equal(receipt.runAttempt, c.attempt);
  assert.match(receipt.preparedCommit, SHA); assert.equal(receipt.keyId, SIGNER);
  assert.equal(receipt.signerFingerprintSha256, SIGNER_FINGERPRINT);
  assert.equal(receipt.runtimeIntegrityVerified, true); assert.equal(receipt.containerComposeSmokePassed, true);
  assert.equal(typeof receipt.offlineInstallerSmokePassed, 'boolean');
  if (requireOffline) assert.equal(receipt.offlineInstallerSmokePassed, true);
  assert.equal(receipt.productionDeployed, false);
  assert.equal(receipt.addonDockerIsolationSmokePassed, true);
  assert.match(receipt.protectedProbeSha256, HASH);
  hostProof(receipt.addonDockerIsolation, receipt.images.core.id);
  assert.equal(receipt.archive.name, ZIP); assert.match(receipt.archive.sha256, HASH);
  assert.ok(Number.isSafeInteger(receipt.archive.size) && receipt.archive.size > 0);
  for (const component of ['core', 'database', 'proxy']) {
    assert.match(receipt.images[component].id, IMAGE_ID);
    const repository = { core: 'ghcr\\.io/bonni-community/bonni-core',
      database: '(?:docker\\.io/library/)?postgres', proxy: '(?:docker\\.io/library/)?nginx' }[component];
    assert.match(receipt.images[component].reference, new RegExp('^' + repository + '@sha256:[a-f0-9]{64}$', 'u'));
  }
}
async function packageInstallation() {
  const c = context();
  const prepared = validatePrepared(await json(join(OUT, 'image/PREPARED.json')));
  const approval = validateApproval(await json(APPROVAL_FILE));
  assert.equal(prepared.sourceCommit, approval.preparedCommit);
  assert.equal((await fileDigest(join(OUT, 'image/PREPARED.json'))).sha256, approval.preparedMetadataSha256);
  assert.equal((await fileDigest(SIGNATURE_FILE)).sha256, approval.signedManifestSha256);
  const unsignedName = `bonni-core-unsigned:${VERSION}-${prepared.sourceCommit}`;
  assert.equal(imageId(unsignedName), prepared.unsignedImageId);
  // Repeat the actual final-image verification at the last packaging boundary.
  execFileSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--entrypoint', 'node',
    `bonni-core:${VERSION}-amd64`, 'tools/core-integrity.ts', 'verify'], { stdio: 'inherit' });
  const finalId = imageId(`bonni-core:${VERSION}-amd64`);
  const isolation = hostProof(JSON.parse(run('sudo', ['--preserve-env=DOCKER_CONTEXT,DOCKER_HOST', 'bash',
    'deploy/core-x/addon-isolation/host-policy.sh', 'check', finalId, '4'])), finalId);
  const protectedProbeSha256 = run('docker', ['run', '--rm', '--pull', 'never', '--network', 'none',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--entrypoint', 'sha256sum',
    finalId, '/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/addon-probe.mjs']).split(/\s+/u)[0];
  assert.match(protectedProbeSha256, HASH);
  const tag = `${IMAGE_REPOSITORY}:${VERSION}-x-${prepared.sourceCommit.slice(0, 12)}-${c.runId}-${c.attempt}`;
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
    database: { reference: prepared.images.database, id: imageId(prepared.images.database) },
    proxy: { reference: prepared.images.proxy, id: imageId(prepared.images.proxy) },
  };
  const directory = resolve(OUT, 'bundle', BUNDLE);
  await mkdir(join(directory, 'images'), { recursive: true }); await mkdir(RELEASE_DIRECTORY, { recursive: true });
  for (const name of ['compose.yaml', 'nginx.conf', 'settings.env.example', 'install.sh', 'install-app.sh', 'README-DE.md']) {
    await copyFile(join('deploy/core-x', name), join(directory, name));
  }
  await cp('deploy/core-x/addon-isolation', join(directory, 'addon-isolation'), { recursive: true, force: false, errorOnExist: true });
  await copyFile(SIGNATURE_FILE, join(directory, 'CORE-INTEGRITY.json'));
  const receiptBase = { schema: 'bonni.core-installable-release/v1', version: VERSION, repository: REPOSITORY,
    preparedCommit: prepared.sourceCommit, preparedRunId: prepared.runId,
    approvalCommit: c.commit, runId: c.runId, runAttempt: c.attempt, runUrl: c.runUrl,
    keyId: SIGNER, signerFingerprintSha256: SIGNER_FINGERPRINT,
    signedManifestSha256: approval.signedManifestSha256, preparedMetadataSha256: approval.preparedMetadataSha256,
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
  await writeFile(join(RELEASE_DIRECTORY, ZIP + '.sha256'), `${archive.sha256}  ${ZIP}\n`);
  console.info(JSON.stringify({ package: ZIP, sha256: archive.sha256, image: coreReference,
    sourceCommit: prepared.sourceCommit, publicKeyId: SIGNER, productionDeployed: false }));
}
async function smokeOffline() {
  const c = context();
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
async function github(path, method = 'GET', body) {
  assert.ok(process.env.GH_TOKEN);
  const response = await fetch('https://api.github.com/repos/' + REPOSITORY + path, {
    method, headers: { authorization: 'Bearer ' + process.env.GH_TOKEN, accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error('GitHub release request returned HTTP ' + response.status);
  return response.status === 204 ? null : response.json();
}
async function releaseInstallation() {
  const c = context();
  const receipt = await json(join(RELEASE_DIRECTORY, RECEIPT)); validateInstallationReceipt(receipt, c);
  assert.deepEqual(await fileDigest(join(RELEASE_DIRECTORY, ZIP)), { size: receipt.archive.size, sha256: receipt.archive.sha256 });
  const matches = [];
  for (let page = 1; page <= 100; page++) {
    const list = await github('/releases?per_page=100&page=' + page);
    assert.ok(Array.isArray(list)); matches.push(...list.filter(item => item.tag_name === 'v' + VERSION));
    assert.ok(matches.length <= 1, 'Multiple releases use this version.');
    if (list.length < 100) break;
    assert.ok(page < 100, 'Incomplete release listing.');
  }
  // The prepare workflow creates this version's owned, verified source draft.
  // Existing published v0.1.23 assets are never changed.
  assert.equal(matches.length, 1, 'The existing v0.1.24 source release must be present.');
  let release = matches[0]; assertReleaseOwner(release);
  const alreadyInstallable = !release.draft && !release.prerelease && release.body.includes(MARKER);
  for (const name of [ZIP, ZIP + '.sha256', RECEIPT]) {
    const file = join(RELEASE_DIRECTORY, name), expected = await fileDigest(file);
    const hash = 'sha256:' + expected.sha256;
    const prior = release.assets.find(asset => asset.name === name);
    if (prior?.digest === hash) continue;
    assert.ok(!alreadyInstallable, 'An already published installable release is immutable for differing artifacts.');
    assert.ok(!prior || release.draft, 'A published asset with this name differs and will not be overwritten.');
    if (prior) await github('/releases/assets/' + prior.id, 'DELETE');
    const upload = await fetch(`https://uploads.github.com/repos/${REPOSITORY}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { authorization: 'Bearer ' + process.env.GH_TOKEN,
        'content-type': name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream' },
      body: await openAsBlob(file), signal: AbortSignal.timeout(300000) });
    if (!upload.ok) throw new Error('Installable asset upload returned HTTP ' + upload.status);
    const asset = await upload.json(); assert.equal(asset.size, expected.size); assert.equal(asset.digest, hash);
  }
  const notes = `${MARKER}\n\nBonni Core v${VERSION} enthält jetzt den installierbaren, signierten Linux-AMD64-Container mit Node.js 24.\n\n`
    + `- Installation: [${ZIP}](https://github.com/${REPOSITORY}/releases/download/v${VERSION}/${ZIP}) entpacken und \`bash install.sh\` ausführen; \`bash install.sh offline\` verwendet die drei enthaltenen Images.\n`
    + `- Signatur: vorhandener Release-Schlüssel \`${SIGNER}\`; der vollständige Runtimebestand wird vor Bootstrap und Start geprüft.\n`
    + `- Container: \`${receipt.images.core.reference}\`.\n`
    + '- Abnahme: vollständige Vorprüfung, tatsächlicher signierter Containerstart, PostgreSQL-Bootstrap, Anmeldung, API-Version, persistenter Neustart, Sperre veränderter Laufzeiten und tatsächliche Offline-ZIP-Installation.\n\n'
    + `Vorbereiteter Baucommit: [${receipt.preparedCommit}](https://github.com/${REPOSITORY}/tree/${receipt.preparedCommit}). `
    + `Öffentliche Signaturfreigabe: [${receipt.approvalCommit}](https://github.com/${REPOSITORY}/tree/${receipt.approvalCommit}). `
    + `[GitHub-Abnahme](${receipt.runUrl}).\n\n`
    + 'Der v0.1.24-Tag und das Quellpaket gehören zum geprüften Vorbereitungscommit. Die veröffentlichten Dateien von v0.1.23 bleiben unverändert. '
    + 'Der neue Baucommit ist in diesem Nachweis ausdrücklich angegeben. Eine bestehende Installation wurde nicht verändert. '
    + 'Dieser Installer richtet eine eigene Core-x-Installation ein; eine Migration älterer Datenbanken ist eine getrennte Aufgabe.\n';
  release = await github('/releases/' + release.id, 'PATCH', { name: 'Bonni Core v' + VERSION,
    body: notes, draft: false, prerelease: false, make_latest: 'true' });
  assertReleaseOwner(release); assert.equal(release.draft, false); assert.equal(release.prerelease, false);
  const confirmed = await github('/releases/' + release.id); assertReleaseOwner(confirmed);
  for (const name of [ZIP, ZIP + '.sha256', RECEIPT]) {
    const asset = confirmed.assets.find(item => item.name === name); assert.ok(asset);
    const expected = await fileDigest(join(RELEASE_DIRECTORY, name));
    assert.equal(asset.state, 'uploaded'); assert.equal(asset.size, expected.size);
    assert.equal(asset.digest, 'sha256:' + expected.sha256);
  }
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,
    `## Bonni Core v${VERSION} installierbar bereitgestellt\n\n[Release](${confirmed.html_url}). `
    + 'Vorhandene Root-Signatur, echte Compose- und Offline-Installationsabnahme bestanden. Produktionssysteme wurden nicht verändert.\n', { flag: 'a' });
  console.info(JSON.stringify({ version: VERSION, url: confirmed.html_url, installer: ZIP,
    signed: true, installedInDisposableTests: true, productionDeployed: false }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3);
  if (process.argv[2] === 'package') await packageInstallation();
  else if (process.argv[2] === 'smoke-offline') await smokeOffline();
  else if (process.argv[2] === 'release') await releaseInstallation();
  else throw new Error('Usage: core-x-container-publish.mjs package|smoke-offline|release');
}
