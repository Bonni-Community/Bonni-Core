// Source-only CI packaging. This file never signs or deploys a runtime.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { relative, join, resolve } from 'node:path';
import {fileURLToPath} from 'node:url';
import {readCorePublicationVersion,readCorePublicationPlan,PUBLICATION_VERSION} from './core-publication-plan.mjs';

const VERSION = await readCorePublicationVersion(fileURLToPath(new URL('../../',import.meta.url)));
const TAG = 'v' + VERSION;
const REPOSITORY = 'Bonni-Community/Bonni-Core';
const MARKER = '<!-- bonni-core-x-verified-source-draft/v1 -->';
const ARCHIVE = `Bonni-Core-v${VERSION}-Quellcode.zip`;
const RECEIPT = `Bonni-Core-v${VERSION}-CI-Pruefung.json`;
const OUTPUT = resolve('ci-output/release');
const CHECKS = ['source-metadata-and-reference', 'locked-dependencies', 'full-workspace-build',
  'workspace-and-test-types', 'unit-frontend-and-mirror', 'http-and-disposable-postgresql',
  'source-inventory', 'active-source-type-coverage'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));

export function assertOwnedDraft(release) {
  assert.equal(release.draft, true, 'An already published release cannot be changed by this workflow.');
  assert.equal(release.tag_name, TAG, 'Release tag differs from the intended version.');
  assert.ok(typeof release.body === 'string' && release.body.includes(MARKER),
    'An existing release draft belongs to another publication workflow.');
}

export async function findOwnedDraftRelease(api) {
  const matches = [];
  for (let page = 1; page <= 100; page += 1) {
    // The tag endpoint does not reliably expose unpublished drafts. The
    // authenticated release collection includes drafts visible to this job.
    const releases = await api('/releases?per_page=100&page=' + page);
    assert.ok(Array.isArray(releases), 'The authenticated release listing is unavailable.');
    matches.push(...releases.filter(release => release.tag_name === TAG));
    assert.ok(matches.length <= 1, 'Multiple releases use the intended tag; no draft will be changed.');
    if (releases.length < 100) {
      const release = matches[0] ?? null;
      if (release) assertOwnedDraft(release);
      return release;
    }
  }
  throw new Error('Release pagination limit reached; no draft will be changed.');
}

export function validateReceipt(receipt, sha, runId, runAttempt) {
  assert.equal(receipt.schema, 'bonni.core-ci-source-verification/v1');
  assert.equal(receipt.version, VERSION);
  assert.equal(receipt.repository, REPOSITORY);
  assert.equal(receipt.commit, sha);
  assert.equal(receipt.runId, runId);
  assert.equal(receipt.runAttempt, runAttempt);
  assert.equal(receipt.runtimeSigned, false);
  assert.equal(receipt.productionDeployed, false);
  assert.deepEqual(receipt.checks, CHECKS.map(name => ({ name, result: 'passed' })));
  assert.match(receipt.archiveSha256, /^[a-f0-9]{64}$/u);
}

export async function precheck() {
  const root = await json('package.json');
  const lock = await json('package-lock.json');
  assert.equal(root.version, VERSION);
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[''].version, VERSION);
  assert.deepEqual([...root.workspaces].sort(),
    ['apps/api', 'apps/backend', 'apps/frontend', 'packages/contracts', 'packages/http', 'packages/sdk']);
  const names = new Set([root.name]);
  const manifests = [];
  for (const workspace of root.workspaces) {
    const pkg = await json(join(workspace, 'package.json'));
    assert.equal(pkg.version, VERSION, workspace);
    assert.equal(lock.packages[workspace].version, VERSION, workspace + ' lockfile');
    names.add(pkg.name); manifests.push(pkg);
  }
  for (const pkg of [root, ...manifests]) {
    for (const kind of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, version] of Object.entries(pkg[kind] ?? {})) {
        if (names.has(name)) assert.equal(version, VERSION, pkg.name + ' -> ' + name);
      }
    }
  }
  const contract = await readFile('packages/contracts/src/index.ts', 'utf8');
  const declaration=/CORE_X_VERSION\s*=\s*(['"])([^'"]+)\1/u.exec(contract);
  assert.ok(declaration);assert.equal(declaration[2],VERSION);
  assert.match(contract,/CORE_X_REVIEWED_PROFILE_BASE\s*=\s*'0\.1\.24'/u);
  assert.equal((await json('packages/sdk/openapi.json')).info.version,VERSION);
  const provenance = await json('RELEASE-PROVENANCE.json');
  assert.equal(provenance.targetVersion, VERSION);
  assert.equal(provenance.sourceVersion, '0.1.22-x-DEV57');
  const publication=await readCorePublicationPlan(process.cwd());
  const stamp=provenance.releaseVersionStamp;
  if(publication.sourceVersion!==VERSION||stamp!==undefined){
    assert.ok(stamp&&typeof stamp==='object'&&!Array.isArray(stamp));
    assert.deepEqual(Object.keys(stamp).sort(),['schema','sourceVersion','targetVersion']);
    assert.equal(stamp.schema,'bonni.core-release-version-stamp/v1');assert.equal(stamp.targetVersion,VERSION);
    assert.ok(PUBLICATION_VERSION.test(stamp.sourceVersion)&&stamp.sourceVersion.length<=100);
    if(publication.sourceVersion!==VERSION)assert.equal(stamp.sourceVersion,publication.sourceVersion);
  }
  assert.equal(provenance.productionSigningPerformed, false);
  assert.equal(provenance.historicalMainSyncAdvanced, false);
  const recovery = await json('docs/release/CORE-RECOVERY-PROVENANCE-20261230.json');
  for (const [file, expected] of Object.entries(recovery.currentNativeSourceBindings)) {
    assert.equal(sha256(await readFile(file)), expected, 'Original Native source binding: ' + file);
  }

  // Verify preserved bytes independently of unavailable historical Git ancestry.
  // This is the content check only; it does not claim main/x port completeness.
  const baseline = await json('docs/baseline.json');
  const reference = resolve('migration/typescript');
  for (const file of baseline.files) {
    const path = resolve(reference, file.path);
    assert.ok(path.startsWith(reference + '/'), 'Reference path escapes its source root.');
    const bytes = await readFile(path);
    assert.equal(bytes.length, file.size, file.path);
    assert.equal(sha256(bytes), file.sha256, file.path);
  }
  const actual = (await readdir(reference, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => relative(reference, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
  assert.deepEqual(actual, baseline.files.map(file => file.path).sort());
  assert.ok(!lock.packages['node_modules/express']);
  assert.ok(!lock.packages['node_modules/@nestjs/platform-express']);
  console.info(JSON.stringify({ version: VERSION, workspaces: manifests.length,
    preservedReferenceFiles: actual.length, referenceBytesMatch: true,
    historicalGitAncestryChecked: false, productionSigningPerformed: false }));
}

function workflowContext() {
  const { GITHUB_ACTIONS, GITHUB_REPOSITORY, GITHUB_REF, GITHUB_SHA,
    GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
  assert.equal(GITHUB_ACTIONS, 'true', 'Publication runs only inside GitHub Actions.');
  assert.equal(GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(GITHUB_REF, 'refs/heads/x');
  assert.match(GITHUB_SHA ?? '', /^[a-f0-9]{40}$/u);
  assert.match(GITHUB_RUN_ID ?? '', /^\d+$/u);
  assert.match(GITHUB_RUN_ATTEMPT ?? '', /^\d+$/u);
  return { sha: GITHUB_SHA, runId: GITHUB_RUN_ID, runAttempt: GITHUB_RUN_ATTEMPT,
    runUrl: `https://github.com/${REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` };
}

async function packageSource() {
  const context = workflowContext();
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), context.sha);
  await mkdir(OUTPUT, { recursive: true });
  execFileSync('git', ['archive', '--format=zip', `--prefix=Bonni-Core-v${VERSION}/`,
    `--output=${join(OUTPUT, ARCHIVE)}`, context.sha]);
  const archiveSha256 = sha256(await readFile(join(OUTPUT, ARCHIVE)));
  const provenance = await json('RELEASE-PROVENANCE.json');
  const receipt = { schema: 'bonni.core-ci-source-verification/v1', version: VERSION,
    repository: REPOSITORY, commit: context.sha, runId: context.runId,
    runAttempt: context.runAttempt, runUrl: context.runUrl,
    sourcePackage: provenance.sourcePackage, sourcePackageSha256: provenance.sourcePackageSha256,
    archive: ARCHIVE, archiveSha256, checks: CHECKS.map(name => ({ name, result: 'passed' })),
    historicalGitAncestryChecked: false, runtimeSigned: false, productionDeployed: false,
    packageScope: 'reviewed-source-only; excludes generated runtime and production signature' };
  await writeFile(join(OUTPUT, RECEIPT), JSON.stringify(receipt, null, 2) + '\n');
  await writeFile(join(OUTPUT, 'SHA256SUMS.txt'), `${archiveSha256}  ${ARCHIVE}\n`
    + `${sha256(await readFile(join(OUTPUT, RECEIPT)))}  ${RECEIPT}\n`);
  console.info(JSON.stringify({ archive: ARCHIVE, archiveSha256, commit: context.sha }));
}

export async function draftRelease() {
  const context = workflowContext();
  const receipt = await json(join(OUTPUT, RECEIPT));
  validateReceipt(receipt, context.sha, context.runId, context.runAttempt);
  const archive = await readFile(join(OUTPUT, ARCHIVE));
  assert.equal(sha256(archive), receipt.archiveSha256, 'Verified source artifact has changed.');
  const token = process.env.GH_TOKEN;
  assert.ok(token, 'The job-scoped GitHub token is missing.');
  const api = async (path, method = 'GET', body) => {
    const response = await fetch('https://api.github.com/repos/' + REPOSITORY + path, {
      method, headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000),
    });
    if (response.status === 404 && method === 'GET') return null;
    if (!response.ok) throw new Error('GitHub API ' + method + ' ' + path + ' returned HTTP ' + response.status);
    return response.status === 204 ? null : response.json();
  };
  const head = await api('/git/ref/heads/x');
  assert.ok(head, 'Source branch is missing.');
  if (head.object.sha !== context.sha) {
    console.info('A newer x commit exists; the superseded run will not change the release draft.');
    return;
  }
  const tag = await api('/git/ref/tags/' + TAG);
  if (tag) assert.equal(tag.object.sha, context.sha, 'An existing tag points to another commit and will not be replaced.');
  let release = await findOwnedDraftRelease(api);
  const notes = `${MARKER}\n\nBonni Core v${VERSION} verbindet den gesicherten verwalteten Core-Stand vom26.12. mit dem nativen Einkaufsanschluss vom29.12.\n\n`
    + 'Die GitHub-Vorprüfung umfasst den vollständigen Workspace-Bau, Typprüfung, Unit- und Frontendtests, '
    + 'Mirror-Journal sowie HTTP-Integration mit einer wegwerfbaren PostgreSQL-Datenbank.\n\n'
    + `Geprüfter Commit: \`${context.sha}\`. [Prüflauf](${context.runUrl}).\n\n`
    + '**Dieser Entwurf enthält ausschließlich Quellcode, Prüfnachweis und Prüfsummen.** '
    + 'Er enthält keinen installierbaren Produktionscontainer und keine Produktionssignatur. '
    + 'Die Freigabe mit dem bestehenden Release-Schlüssel und der neue Core-x-Containerbau stehen noch aus. '
    + 'Der alte main-Container und dessen stabile Downloads werden durch diesen Entwurf nicht aktualisiert.\n\n'
    + 'Die archivierte TypeScript-Herkunftsreferenz wurde byteweise geprüft. '
    + 'Ein vollständiger fachlicher main/x-Abgleich oder neuer historischer Git-Abgleich wird nicht behauptet.\n';
  const fields = { tag_name: TAG, target_commitish: context.sha, name: `Bonni Core v${VERSION}`,
    body: notes, draft: true, prerelease: true, make_latest: 'false' };
  release = release ? await api('/releases/' + release.id, 'PATCH', fields)
    : await api('/releases', 'POST', fields);
  assertOwnedDraft(release);
  const expectedAssets = new Map();
  for (const name of [ARCHIVE, RECEIPT, 'SHA256SUMS.txt']) {
    const bytes = name === ARCHIVE ? archive : await readFile(join(OUTPUT, name));
    const digest = 'sha256:' + sha256(bytes);
    expectedAssets.set(name, { size: bytes.length, digest });
    const previous = release.assets.find(asset => asset.name === name);
    if (previous?.digest === digest) continue;
    if (previous) await api('/releases/assets/' + previous.id, 'DELETE');
    const upload = await fetch(`https://uploads.github.com/repos/${REPOSITORY}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { authorization: 'Bearer ' + token,
        'content-type': name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream' },
      body: bytes, signal: AbortSignal.timeout(180000),
    });
    if (!upload.ok) throw new Error('GitHub asset upload returned HTTP ' + upload.status);
    const asset = await upload.json();
    assert.equal(asset.size, bytes.length);
    assert.equal(asset.digest, digest);
  }
  const confirmed = await api('/releases/' + release.id);
  assertOwnedDraft(confirmed);
  assert.equal(confirmed.target_commitish, context.sha);
  for (const [name, expected] of expectedAssets) {
    const asset = confirmed.assets.find(asset => asset.name === name);
    assert.ok(asset, 'An uploaded release asset is missing.');
    assert.equal(asset.state, 'uploaded');
    assert.equal(asset.size, expected.size);
    assert.equal(asset.digest, expected.digest);
  }
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,
    `## Bonni Core v${VERSION}\n\nVorprüfung bestanden. [Release-Entwurf](${confirmed.html_url}).\n\n`
    + 'Quellcode hochgeladen. Produktionssignatur und installierbarer Core-x-Container stehen aus.\n', { flag: 'a' });
  console.info(JSON.stringify({ draft: true, version: VERSION, commit: context.sha, url: confirmed.html_url,
    runtimeSigned: false, productionDeployed: false }));
}

const invoked = process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname;
if (invoked) {
  const command = process.argv[2];
  if (process.argv.length !== 3 || !['precheck', 'package', 'draft'].includes(command)) {
    throw new Error('Usage: node .github/scripts/core-x-source.mjs precheck|package|draft');
  }
  if (command === 'precheck') await precheck();
  if (command === 'package') await packageSource();
  if (command === 'draft') await draftRelease();
}
