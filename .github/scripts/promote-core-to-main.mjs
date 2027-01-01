// Publication-only mirror. Reads Git data; never checks out or executes candidate code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPOSITORY = 'Bonni-Community/Bonni-Core';
export const PRODUCT_POLICY_FILE = '.github/main-publication-product.json';
export const PUBLICATION_RECORD_FILE = '.github/bonni-main-publication.json';
export const README_START = '<!-- bonni-core-main-publication:start -->';
export const README_END = '<!-- bonni-core-main-publication:end -->';
const WORKFLOW = '.github/workflows/core-delegated-publish.yml';
const WORKFLOW_NAME = 'Bonni Core veröffentlichen';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SHA = /^[a-f0-9]{40}$/u, HASH = /^[a-f0-9]{64}$/u, ID = /^[1-9][0-9]{0,19}$/u;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stable = value => JSON.stringify(value, null, 2) + '\n';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const check = (condition, code) => { if (!condition) fail(code); };
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype;
const keys = (value, names, code) => check(plain(value) && Object.keys(value).sort().join(',') === names.slice().sort().join(','), code);
const numberId = value => Number.isSafeInteger(value) && value > 0;
const versionValid = value => typeof value === 'string' && value.length <= 100 && VERSION.test(value);
const utf8 = bytes => { const text = bytes.toString('utf8'); check(Buffer.from(text).equals(bytes), 'MAIN_PUBLICATION_UTF8_INVALID'); return text; };

export function strictJson(bytes, limit = 2 * 1024 * 1024) {
  check(Buffer.isBuffer(bytes) && bytes.length <= limit, 'MAIN_PUBLICATION_JSON_LIMIT');
  const text = utf8(bytes); let value;
  try { value = JSON.parse(text); } catch { fail('MAIN_PUBLICATION_JSON_INVALID'); }
  const stack = [];
  for (const match of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/gu)) {
    const token = match[0], parent = stack.at(-1);
    if (token === '{' || token === '[') { check(stack.length < 24, 'MAIN_PUBLICATION_JSON_DEPTH'); stack.push({ object: token === '{', key: token === '{', keys: new Set() }); }
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ',' && parent?.object) parent.key = true;
    else if (token.startsWith('"') && parent?.object && parent.key) { const key = JSON.parse(token); check(!parent.keys.has(key), 'MAIN_PUBLICATION_JSON_DUPLICATE_KEY'); parent.keys.add(key); parent.key = false; }
  }
  return value;
}

export function gitBlobHash(bytes) { return createHash('sha1').update(Buffer.from('blob ' + bytes.length + '\0')).update(bytes).digest('hex'); }
export function gitTreeHash(entries) {
  const ordered = entries.slice().sort((a, b) => Buffer.compare(Buffer.from(a.path + (a.type === 'tree' ? '/' : '')), Buffer.from(b.path + (b.type === 'tree' ? '/' : ''))));
  const bytes = Buffer.concat(ordered.flatMap(e => [Buffer.from(e.mode.replace(/^0+/u, '') + ' ' + e.path + '\0'), Buffer.from(e.sha, 'hex')]));
  return createHash('sha1').update(Buffer.from('tree ' + bytes.length + '\0')).update(bytes).digest('hex');
}

export function validateProductPolicy(policy) {
  keys(policy, ['schema', 'repository', 'name', 'shortDescription', 'keywords', 'bootstrapSystemTree'], 'MAIN_PUBLICATION_POLICY_INVALID');
  check(policy.schema === 'bonni.main-publication-product/v1' && policy.repository === REPOSITORY && policy.name === 'Bonni Core', 'MAIN_PUBLICATION_POLICY_INVALID');
  check(policy.shortDescription === 'Verbindet Apps und Add-ons zu einer gemeinsamen Arbeitsumgebung. Benutzer, Berechtigungen und der Bonni-Desktop werden zentral bereitgestellt.', 'MAIN_PUBLICATION_POLICY_INVALID');
  check(JSON.stringify(policy.keywords) === JSON.stringify(['Anmeldung', 'Benutzer', 'Rechte', 'Desktop']) && SHA.test(policy.bootstrapSystemTree), 'MAIN_PUBLICATION_POLICY_INVALID');
  return policy;
}

export function compareVersions(a, b) {
  check(versionValid(a) && versionValid(b), 'MAIN_PUBLICATION_VERSION_INVALID');
  const x = VERSION.exec(a), y = VERSION.exec(b);
  for (let i = 1; i <= 3; i++) { const left = BigInt(x[i]), right = BigInt(y[i]); if (left !== right) return left > right ? 1 : -1; }
  if (x[4] === y[4]) return 0;
  if (!x[4]) return 1; if (!y[4]) return -1;
  const left = x[4].split('.'), right = y[4].split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i] === undefined) return -1; if (right[i] === undefined) return 1; if (left[i] === right[i]) continue;
    const ln = /^[0-9]+$/u.test(left[i]), rn = /^[0-9]+$/u.test(right[i]);
    if (ln && rn) { const l = BigInt(left[i]), r = BigInt(right[i]); if (l !== r) return l > r ? 1 : -1; continue; }
    if (ln !== rn) return ln ? -1 : 1;
    return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function validateRun(run, runId) {
  check(numberId(run?.id) && String(run.id) === runId && numberId(run.run_attempt), 'MAIN_PUBLICATION_RUN_INVALID');
  check(run.repository?.full_name === REPOSITORY && run.head_repository?.full_name === REPOSITORY, 'MAIN_PUBLICATION_FOREIGN_RUN');
  check(run.status === 'completed' && run.conclusion === 'success', 'MAIN_PUBLICATION_RUN_NOT_SUCCESSFUL');
  check(run.path === WORKFLOW && run.event === 'workflow_dispatch' && run.head_branch === 'x' && SHA.test(run.head_sha), 'MAIN_PUBLICATION_RUN_INVALID');
  check(numberId(run.workflow_id) && run.html_url === `https://github.com/${REPOSITORY}/actions/runs/${runId}`, 'MAIN_PUBLICATION_RUN_INVALID');
  const title = /^Bonni Core ([^ /]+) \/ ([a-f0-9-]+) \/ ([a-f0-9]{40})$/u.exec(run.display_title ?? '');
  check(title && versionValid(title[1]) && UUID.test(title[2]) && title[3] === run.head_sha, 'MAIN_PUBLICATION_RUN_TITLE_INVALID');
  return { version: title[1], sourceCommit: run.head_sha, requestId: title[2], runId, runAttempt: String(run.run_attempt) };
}
function readReleaseProof(body) {
  check(typeof body === 'string' && Buffer.byteLength(body) <= 128 * 1024, 'MAIN_PUBLICATION_RELEASE_PROOF_INVALID');
  check(body.split('<!-- bonni-core-delegated-publication/v1 -->').length === 2, 'MAIN_PUBLICATION_RELEASE_PROOF_INVALID');
  const matches = [...body.matchAll(/<!-- bonni-core-delegated-proof:([A-Za-z0-9+/=]+) -->/gu)];
  check(matches.length === 1, 'MAIN_PUBLICATION_RELEASE_PROOF_INVALID');
  const bytes = Buffer.from(matches[0][1], 'base64'); check(bytes.toString('base64') === matches[0][1], 'MAIN_PUBLICATION_RELEASE_PROOF_INVALID');
  const proof = strictJson(bytes, 4096);
  keys(proof, ['version', 'sourceCommit', 'sourceInventorySha256', 'requestId', 'runId', 'runAttempt'], 'MAIN_PUBLICATION_RELEASE_PROOF_INVALID');
  check(versionValid(proof.version) && SHA.test(proof.sourceCommit) && HASH.test(proof.sourceInventorySha256) && UUID.test(proof.requestId) && ID.test(proof.runId) && ID.test(proof.runAttempt), 'MAIN_PUBLICATION_RELEASE_PROOF_INVALID');
  return proof;
}
function validateRelease(release, claim) {
  check(numberId(release?.id) && release.draft === false && release.prerelease === false, 'MAIN_PUBLICATION_RELEASE_NOT_PUBLISHED');
  check(release.tag_name === 'v' + claim.version && release.name === 'Bonni Core v' + claim.version && release.target_commitish === claim.sourceCommit, 'MAIN_PUBLICATION_RELEASE_INVALID');
  check(release.html_url === `https://github.com/${REPOSITORY}/releases/tag/v${claim.version}`, 'MAIN_PUBLICATION_RELEASE_INVALID');
  check(typeof release.published_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(release.published_at) && Number.isFinite(Date.parse(release.published_at)), 'MAIN_PUBLICATION_RELEASE_DATE_INVALID');
  const proof = readReleaseProof(release.body);
  check(Object.entries(claim).every(([key, value]) => proof[key] === value), 'MAIN_PUBLICATION_RELEASE_PROOF_MISMATCH');
  check(Array.isArray(release.assets) && release.assets.length <= 100, 'MAIN_PUBLICATION_RELEASE_ASSETS_INVALID');
  return proof;
}
function requiredAsset(release, name) {
  const matches = release.assets.filter(a => a.name === name), a = matches[0];
  check(matches.length === 1 && a.state === 'uploaded' && numberId(a.id) && Number.isSafeInteger(a.size) && a.size > 0 && /^sha256:[a-f0-9]{64}$/u.test(a.digest ?? ''), 'MAIN_PUBLICATION_RELEASE_ASSETS_INVALID');
  check(a.browser_download_url === `https://github.com/${REPOSITORY}/releases/download/v${release.tag_name.slice(1)}/${name}`, 'MAIN_PUBLICATION_RELEASE_ASSETS_INVALID');
  return { id: a.id, name: a.name, state: a.state, size: a.size, digest: a.digest, url: a.browser_download_url };
}
function validatePlan(plan, version) {
  const v2 = plan?.schema === 'bonni.core-publication-plan/v2';
  keys(plan, v2 ? ['schema', 'version', 'sourceVersion', 'platforms', 'releaseNotes', 'containerInstructions'] : ['schema', 'version', 'sourceVersion', 'platforms', 'releaseNotes'], 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
  check(['bonni.core-publication-plan/v1', 'bonni.core-publication-plan/v2'].includes(plan.schema) && plan.version === version && versionValid(plan.sourceVersion), 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
  check(Array.isArray(plan.platforms) && plan.platforms.length > 0 && JSON.stringify(plan.platforms) === JSON.stringify(['linux/amd64', 'linux/arm64'].filter(p => plan.platforms.includes(p))), 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
  check(typeof plan.releaseNotes === 'string' && plan.releaseNotes.trim() && plan.releaseNotes.length <= 16384 && Buffer.byteLength(plan.releaseNotes) <= 32768 && plan.releaseNotes === plan.releaseNotes.normalize('NFC') && !/[\x00-\x08\x0b-\x1f\x7f]/u.test(plan.releaseNotes), 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
  check(!plan.releaseNotes.includes(README_START) && !plan.releaseNotes.includes(README_END), 'MAIN_PUBLICATION_README_RESERVED_MARKER');
  if (v2) {
    keys(plan.containerInstructions, ['armv7', 'amd64', 'arm64', 'raspi'], 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
    for (const [key, text] of Object.entries(plan.containerInstructions)) {
      check(typeof text === 'string' && Buffer.byteLength(text) <= 65536 && !/[\x00-\x08\x0b-\x1f\x7f]/u.test(text), 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
      if (!plan.platforms.includes('linux/' + key)) check(text === '', 'MAIN_PUBLICATION_SOURCE_PLAN_INVALID');
    }
  }
  return plan;
}

export function renderManagedReadme({ policy, claim, release, plan, releaseDocument }) {
  const date = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'long', timeStyle: 'short' }).format(new Date(release.published_at));
  return `${README_START}\n# ${policy.name}\n\n${policy.shortDescription}\n\n**Suchbegriffe:** ${policy.keywords.join(", ")}\n\n**Veröffentlichte Version:** ${claim.version}  \n**Veröffentlicht:** ${date} Uhr (Europe/Berlin)\n\n## Änderungen dieser Version\n\n${plan.releaseNotes}\n\n## Quellcode und Dokumentation\n\n- [Release und Installationspakete](${release.html_url})\n- [Unveränderlicher freigegebener Quellstand](https://github.com/${REPOSITORY}/tree/${claim.sourceCommit})\n- [Quellcode auf main](SYSTEM/)\n- [Versionsdokumentation](${releaseDocument})\n- [Dokumentation](SYSTEM/docs/)\n\nDer veröffentlichte Core-Quellstand liegt vollständig unter \`SYSTEM/\`. Die neue Architektur mit \`apps/\` und \`packages/\` bleibt darin erhalten. Root-Dateien und GitHub-Workflows dienen der Repository-Verwaltung.\n${README_END}`;
}
function managedBlock(text) {
  check(typeof text === 'string' && text.split(README_START).length === 2 && text.split(README_END).length === 2, 'MAIN_PUBLICATION_README_MARKERS_CHANGED');
  const start = text.indexOf(README_START), end = text.indexOf(README_END) + README_END.length;
  check(end > start + README_START.length, 'MAIN_PUBLICATION_README_MARKERS_CHANGED');
  return { prefix: text.slice(0, start), block: text.slice(start, end), suffix: text.slice(end) };
}
function validateRecord(value) {
  keys(value, ['schema', 'repository', 'version', 'sourceCommit', 'sourceTree', 'sourceInventorySha256', 'publicationRunId', 'publicationRunAttempt', 'releaseId', 'releasePublishedAt', 'releaseUrl', 'sourceRoot', 'destinationRoot', 'previousMainCommit', 'readmeManagedSha256'], 'MAIN_PUBLICATION_RECORD_INVALID');
  check(value.schema === 'bonni.core-main-publication/v1' && value.repository === REPOSITORY && versionValid(value.version) && SHA.test(value.sourceCommit) && SHA.test(value.sourceTree) && SHA.test(value.previousMainCommit) && HASH.test(value.sourceInventorySha256) && HASH.test(value.readmeManagedSha256), 'MAIN_PUBLICATION_RECORD_INVALID');
  check(ID.test(value.publicationRunId) && ID.test(value.publicationRunAttempt) && numberId(value.releaseId) && value.sourceRoot === '/' && value.destinationRoot === 'SYSTEM/', 'MAIN_PUBLICATION_RECORD_INVALID');
  check(value.releaseUrl === `https://github.com/${REPOSITORY}/releases/tag/v${value.version}` && typeof value.releasePublishedAt === 'string' && Number.isFinite(Date.parse(value.releasePublishedAt)), 'MAIN_PUBLICATION_RECORD_INVALID');
  return value;
}
const entryList = entries => entries.map(({ path, mode, type, sha }) => ({ path, mode, type, sha })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const equalEntries = (a, b) => JSON.stringify(entryList(a)) === JSON.stringify(entryList(b));

/** Dependencies are GitHub GET/POST and an exact-parent GraphQL ref mutation, not candidate code. */
export async function promoteCoreToMain({ runId, policy, event, readOnly = false, api, graph }) {
  validateProductPolicy(policy);
  check(typeof runId === 'string' && ID.test(runId) && typeof readOnly === 'boolean' && typeof api === 'function' && (readOnly || typeof graph === 'function'), 'MAIN_PUBLICATION_REQUEST_INVALID');
  if (event) check(event.repository?.full_name === REPOSITORY && (!event.workflow_run || (String(event.workflow_run.id) === runId && event.action === 'completed')), 'MAIN_PUBLICATION_EVENT_INVALID');
  const trees = new Map(), blobs = new Map();
  async function tree(sha) {
    check(SHA.test(sha), 'MAIN_PUBLICATION_TREE_INVALID'); if (trees.has(sha)) return trees.get(sha);
    const result = await api('/git/trees/' + sha);
    check(result?.sha === sha && result.truncated !== true && Array.isArray(result.tree) && result.tree.length <= 100000, 'MAIN_PUBLICATION_TREE_INVALID');
    const names = new Set();
    for (const e of result.tree) {
      check(typeof e.path === 'string' && e.path && !e.path.includes('/') && !/[\0-\x1f\x7f]/u.test(e.path) && !['.', '..'].includes(e.path) && !names.has(e.path) && SHA.test(e.sha), 'MAIN_PUBLICATION_TREE_INVALID'); names.add(e.path);
      check((e.type === 'tree' && e.mode === '040000') || (e.type === 'blob' && ['100644', '100755', '120000'].includes(e.mode)) || (e.type === 'commit' && e.mode === '160000'), 'MAIN_PUBLICATION_TREE_INVALID');
    }
    check(gitTreeHash(result.tree) === sha, 'MAIN_PUBLICATION_TREE_HASH_MISMATCH'); trees.set(sha, result.tree); return result.tree;
  }
  async function find(root, name, optional = false) {
    let rows = await tree(root); const parts = name.split('/'); let result;
    for (let i = 0; i < parts.length; i++) { result = rows.find(e => e.path === parts[i]); if (!result && optional) return null; check(result, 'MAIN_PUBLICATION_REQUIRED_SOURCE_MISSING'); if (i < parts.length - 1) { check(result.type === 'tree', 'MAIN_PUBLICATION_SOURCE_PATH_INVALID'); rows = await tree(result.sha); } }
    return result;
  }
  async function bytes(entry, limit) {
    check(entry?.type === 'blob' && ['100644', '100755'].includes(entry.mode), 'MAIN_PUBLICATION_SOURCE_PATH_INVALID');
    if (!blobs.has(entry.sha)) {
      const value = await api('/git/blobs/' + entry.sha); check(value?.sha === entry.sha && value.encoding === 'base64' && Number.isSafeInteger(value.size) && value.size >= 0 && value.size <= limit && typeof value.content === 'string', 'MAIN_PUBLICATION_BLOB_INVALID');
      const encoded = value.content.replace(/[\r\n]/gu, ''), decoded = Buffer.from(encoded, 'base64');
      check(decoded.toString('base64') === encoded && decoded.length === value.size && gitBlobHash(decoded) === entry.sha, 'MAIN_PUBLICATION_BLOB_INVALID'); blobs.set(entry.sha, decoded);
    }
    const value = blobs.get(entry.sha); check(value.length <= limit, 'MAIN_PUBLICATION_BLOB_LIMIT'); return value;
  }
  async function commit(sha) { const c = await api('/git/commits/' + sha); check(c?.sha === sha && SHA.test(c.tree?.sha), 'MAIN_PUBLICATION_COMMIT_INVALID'); return c; }
  async function head() { const h = await api('/git/ref/heads/main'); check(h?.ref === 'refs/heads/main' && h.object?.type === 'commit' && SHA.test(h.object.sha), 'MAIN_PUBLICATION_HEAD_INVALID'); return h.object.sha; }
  async function assertTag() {
    const tag = await api('/git/ref/tags/v' + encodeURIComponent(claim.version)); check(tag?.ref === 'refs/tags/v' + claim.version, 'MAIN_PUBLICATION_TAG_INVALID');
    let object = tag.object; const visited = new Set();
    for (let i = 0; object?.type === 'tag'; i++) { check(i < 8 && SHA.test(object.sha) && !visited.has(object.sha), 'MAIN_PUBLICATION_TAG_INVALID'); visited.add(object.sha); const annotated = await api('/git/tags/' + object.sha); check(annotated?.sha === object.sha, 'MAIN_PUBLICATION_TAG_INVALID'); object = annotated.object; }
    check(object?.type === 'commit' && object.sha === claim.sourceCommit, 'MAIN_PUBLICATION_TAG_MISMATCH');
  }
  const repository = await api(''); check(repository?.full_name === REPOSITORY && repository.default_branch === 'main' && !repository.archived && !repository.disabled && typeof repository.node_id === 'string' && repository.node_id, 'MAIN_PUBLICATION_REPOSITORY_INVALID');
  const actualRun = await api('/actions/runs/' + runId), claim = validateRun(actualRun, runId);
  const workflow = await api('/actions/workflows/' + actualRun.workflow_id);
  check(workflow?.id === actualRun.workflow_id && workflow.path === WORKFLOW && workflow.name === WORKFLOW_NAME && workflow.state === 'active', 'MAIN_PUBLICATION_WORKFLOW_INVALID');
  const releaseEndpoint = '/releases/tags/v' + encodeURIComponent(claim.version), release = await api(releaseEndpoint), proof = validateRelease(release, claim);
  await assertTag();
  const source = await commit(claim.sourceCommit), sourceTree = source.tree.sha;
  const sourcePackage = strictJson(await bytes(await find(sourceTree, 'package.json'), 1024 * 1024));
  check(sourcePackage.name === '@bonni/core-x' && sourcePackage.version === claim.version && (await find(sourceTree, 'apps')).type === 'tree' && (await find(sourceTree, 'packages')).type === 'tree', 'MAIN_PUBLICATION_SOURCE_PACKAGE_INVALID');
  const plan = validatePlan(strictJson(await bytes(await find(sourceTree, '.release/core-x/PUBLICATION.json'), 2 * 1024 * 1024)), claim.version);
  const requiredNames = [`Bonni-Core-v${claim.version}-Quellcode.zip`, `Bonni-Core-v${claim.version}-CI-Pruefung.json`, `Bonni-Core-v${claim.version}-Installationen.json`, ...plan.platforms.map(p => `64-Bit-Bonni-Core-v${claim.version}-${p === 'linux/amd64' ? 'AMD64' : 'ARM64'}.zip`)];
  const initialAssets = requiredNames.map(name => requiredAsset(release, name));
  const mainBefore = await head(), mainCommit = await commit(mainBefore), mainRows = await tree(mainCommit.tree.sha);
  const mainPolicy = strictJson(await bytes(await find(mainCommit.tree.sha, PRODUCT_POLICY_FILE), 8192));
  check(JSON.stringify(validateProductPolicy(mainPolicy)) === JSON.stringify(policy), 'MAIN_PUBLICATION_POLICY_CHANGED');
  const sourceWorkflow = await find(sourceTree, WORKFLOW), registeredWorkflow = await find(mainCommit.tree.sha, WORKFLOW);
  check(sourceWorkflow.type === 'blob' && sourceWorkflow.mode === '100644' && registeredWorkflow.type === 'blob' && sourceWorkflow.mode === registeredWorkflow.mode && sourceWorkflow.sha === registeredWorkflow.sha, 'MAIN_PUBLICATION_WORKFLOW_NOT_REGISTERED');
  const system = mainRows.find(e => e.path === 'SYSTEM'), github = mainRows.find(e => e.path === '.github'), readme = mainRows.find(e => e.path === 'README.md');
  check(system?.type === 'tree' && github?.type === 'tree', 'MAIN_PUBLICATION_MAIN_LAYOUT_INVALID');
  const priorEntry = await find(mainCommit.tree.sha, PUBLICATION_RECORD_FILE, true), prior = priorEntry ? validateRecord(strictJson(await bytes(priorEntry, 8192))) : null;
  const existingReadme = readme ? utf8(await bytes(readme, 2 * 1024 * 1024)) : '';
  let sections;
  if (prior) {
    check(system.sha === prior.sourceTree, 'MAIN_PUBLICATION_SYSTEM_CHANGED');
    check(readme, 'MAIN_PUBLICATION_README_MISSING'); sections = managedBlock(existingReadme);
    check(hash(Buffer.from(sections.block)) === prior.readmeManagedSha256, 'MAIN_PUBLICATION_README_CHANGED');
    const order = compareVersions(claim.version, prior.version);
    check(order >= 0, 'MAIN_PUBLICATION_OLDER_VERSION');
    if (order === 0) {
      if (claim.version === prior.version) check(claim.sourceCommit === prior.sourceCommit && sourceTree === prior.sourceTree && proof.sourceInventorySha256 === prior.sourceInventorySha256 && claim.runId === prior.publicationRunId && claim.runAttempt === prior.publicationRunAttempt, 'MAIN_PUBLICATION_SAME_VERSION_CONFLICT');
      else check(claim.version.split('+')[0] === prior.version.split('+')[0] && Date.parse(release.published_at) > Date.parse(prior.releasePublishedAt), 'MAIN_PUBLICATION_BUILD_METADATA_ORDER');
    }
    if (order > 0 || claim.version !== prior.version) { const comparison = await api('/compare/' + prior.sourceCommit + '...' + claim.sourceCommit); check(comparison.status === 'ahead' && comparison.merge_base_commit?.sha === prior.sourceCommit, 'MAIN_PUBLICATION_SOURCE_NOT_FORWARD'); }
  } else {
    check(system.sha === policy.bootstrapSystemTree, 'MAIN_PUBLICATION_BOOTSTRAP_SYSTEM_CHANGED');
    check(!existingReadme.includes(README_START) && !existingReadme.includes(README_END), 'MAIN_PUBLICATION_UNTRACKED_README_MARKER');
    sections = { prefix: existingReadme ? existingReadme + (existingReadme.endsWith('\n') ? '\n' : '\n\n') : '', block: '', suffix: '\n' };
  }
  const docs = await find(sourceTree, 'docs', true); check(docs?.type === 'tree', 'MAIN_PUBLICATION_DOCUMENTATION_MISSING');
  const releaseDoc = await find(sourceTree, `docs/RELEASE-${claim.version}.md`, true), releaseDocument = releaseDoc?.type === 'blob' ? `SYSTEM/docs/RELEASE-${claim.version}.md` : 'SYSTEM/docs/';
  const managed = renderManagedReadme({ policy, claim, release, plan, releaseDocument }), readmeText = sections.prefix + managed + sections.suffix;
  const readmeBytes = Buffer.from(readmeText), readmeManagedSha256 = hash(Buffer.from(managed));
  const resultBase = { schema: 'bonni.core-main-promotion-result/v1', ok: true, repository: REPOSITORY, version: claim.version, sourceCommit: claim.sourceCommit, sourceTree, sourceInventorySha256: proof.sourceInventorySha256, destination: 'main:SYSTEM/', publicationRunId: runId, publicationRunAttempt: claim.runAttempt, releaseUrl: release.html_url, mainBefore };
  if (prior?.version === claim.version) {
    check(prior.readmeManagedSha256 === readmeManagedSha256 && prior.releaseId === release.id && prior.releasePublishedAt === release.published_at, 'MAIN_PUBLICATION_EXISTING_METADATA_CHANGED');
    return { ...resultBase, status: 'unchanged', mainCommit: mainBefore, readOnly };
  }
  const record = { schema: 'bonni.core-main-publication/v1', repository: REPOSITORY, version: claim.version, sourceCommit: claim.sourceCommit, sourceTree, sourceInventorySha256: proof.sourceInventorySha256, publicationRunId: runId, publicationRunAttempt: claim.runAttempt, releaseId: release.id, releasePublishedAt: release.published_at, releaseUrl: release.html_url, sourceRoot: '/', destinationRoot: 'SYSTEM/', previousMainCommit: mainBefore, readmeManagedSha256 };
  if (readOnly) return { ...resultBase, status: 'ready', readOnly: true, record, readme: readmeText };
  async function blob(value) { const made = await api('/git/blobs', 'POST', { encoding: 'base64', content: value.toString('base64') }); check(made?.sha === gitBlobHash(value), 'MAIN_PUBLICATION_STAGED_BLOB_MISMATCH'); return made.sha; }
  const readmeSha = await blob(readmeBytes), recordSha = await blob(Buffer.from(stable(record)));
  const githubRows = await tree(github.sha), expectedGithub = [...githubRows.filter(e => e.path !== 'bonni-main-publication.json'), { path: 'bonni-main-publication.json', mode: '100644', type: 'blob', sha: recordSha }];
  const madeGithub = await api('/git/trees', 'POST', { base_tree: github.sha, tree: [{ path: 'bonni-main-publication.json', mode: '100644', type: 'blob', sha: recordSha }] });
  check(madeGithub?.sha === gitTreeHash(expectedGithub) && equalEntries(await tree(madeGithub.sha), expectedGithub), 'MAIN_PUBLICATION_STAGED_TREE_MISMATCH');
  const replacement = [{ path: 'SYSTEM', mode: '040000', type: 'tree', sha: sourceTree }, { path: 'README.md', mode: '100644', type: 'blob', sha: readmeSha }, { path: '.github', mode: '040000', type: 'tree', sha: madeGithub.sha }];
  const expectedRoot = [...mainRows.filter(e => !replacement.some(r => r.path === e.path)), ...replacement];
  const madeTree = await api('/git/trees', 'POST', { base_tree: mainCommit.tree.sha, tree: replacement });
  check(madeTree?.sha === gitTreeHash(expectedRoot) && equalEntries(await tree(madeTree.sha), expectedRoot), 'MAIN_PUBLICATION_STAGED_TREE_MISMATCH');
  const madeCommit = await api('/git/commits', 'POST', { tree: madeTree.sha, parents: [mainBefore, claim.sourceCommit], message: `Bonni Core ${claim.version}: veröffentlichten Quellstand unter SYSTEM übernehmen\n\nQuelle: ${claim.sourceCommit}\nVeröffentlichung: ${release.html_url}\nPrüflauf: ${runId}/${claim.runAttempt}` });
  check(SHA.test(madeCommit?.sha) && madeCommit.tree?.sha === madeTree.sha && JSON.stringify(madeCommit.parents?.map(p => p.sha)) === JSON.stringify([mainBefore, claim.sourceCommit]), 'MAIN_PUBLICATION_STAGED_COMMIT_MISMATCH');
  check(await head() === mainBefore, 'MAIN_PUBLICATION_HEAD_CHANGED');
  const freshRun = validateRun(await api('/actions/runs/' + runId), runId); check(JSON.stringify(freshRun) === JSON.stringify(claim), 'MAIN_PUBLICATION_RUN_CHANGED');
  const freshRelease = await api(releaseEndpoint), freshProof = validateRelease(freshRelease, claim);
  check(JSON.stringify(freshProof) === JSON.stringify(proof) && freshRelease.id === release.id && freshRelease.published_at === release.published_at, 'MAIN_PUBLICATION_RELEASE_CHANGED');
  check(JSON.stringify(requiredNames.map(name => requiredAsset(freshRelease, name))) === JSON.stringify(initialAssets), 'MAIN_PUBLICATION_RELEASE_ASSETS_CHANGED');
  await assertTag();
  let recovered = false;
  try { await graph({ repositoryId: repository.node_id, refUpdates: [{ name: 'refs/heads/main', beforeOid: mainBefore, afterOid: madeCommit.sha, force: false }] }); }
  catch { check(await head() === madeCommit.sha, 'MAIN_PUBLICATION_REF_UPDATE_UNCONFIRMED'); recovered = true; }
  check(await head() === madeCommit.sha, 'MAIN_PUBLICATION_HEAD_CHANGED');
  const finalCommit = await commit(madeCommit.sha); check(finalCommit.tree.sha === madeTree.sha, 'MAIN_PUBLICATION_FINAL_TREE_MISMATCH');
  return { ...resultBase, status: 'promoted', mainCommit: madeCommit.sha, mainTree: madeTree.sha, readmeManagedSha256, recoveredAfterUnconfirmedMutation: recovered };
}

async function cli() {
  check(process.env.GITHUB_REPOSITORY === REPOSITORY, 'MAIN_PUBLICATION_REPOSITORY_INVALID');
  check(process.env.GITHUB_REF === 'refs/heads/main', 'MAIN_PUBLICATION_REF_INVALID');
  check(['workflow_run', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME), 'MAIN_PUBLICATION_EVENT_INVALID');
  const event = strictJson(await readFile(process.env.GITHUB_EVENT_PATH), 2 * 1024 * 1024);
  let runId = process.env.MAIN_PUBLICATION_RUN_ID;
  if (process.env.GITHUB_EVENT_NAME === 'workflow_run') { check(event.action === 'completed' && event.workflow_run, 'MAIN_PUBLICATION_EVENT_INVALID'); runId ??= String(event.workflow_run.id); check(runId === String(event.workflow_run.id), 'MAIN_PUBLICATION_EVENT_INVALID'); }
  else { runId ??= event.inputs?.publication_run_id; check(event.inputs?.publication_run_id === runId, 'MAIN_PUBLICATION_EVENT_INVALID'); }
  const policy = strictJson(await readFile(resolve(ROOT, PRODUCT_POLICY_FILE)), 8192), token = process.env.GH_TOKEN;
  check(typeof token === 'string' && token.length > 0 && token.length <= 4096 && !/[\0\r\n]/u.test(token), 'MAIN_PUBLICATION_TOKEN_INVALID');
  check([undefined, 'true', 'false'].includes(process.env.MAIN_PUBLICATION_READ_ONLY) && [undefined, 'true', 'false'].includes(process.env.MAIN_PUBLICATION_DRY_RUN), 'MAIN_PUBLICATION_REQUEST_INVALID');
  const readOnly = process.env.MAIN_PUBLICATION_DRY_RUN === 'true' || process.env.MAIN_PUBLICATION_READ_ONLY === 'true';
  const headers = { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  async function request(url, method, body, optional) {
    const response = await fetch(url, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (optional && response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok) { await response.body?.cancel(); fail('MAIN_PUBLICATION_HTTP_' + response.status); }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; check(size <= 32 * 1024 * 1024, 'MAIN_PUBLICATION_RESPONSE_LIMIT'); chunks.push(Buffer.from(chunk)); }
    return size ? strictJson(Buffer.concat(chunks, size), 32 * 1024 * 1024) : null;
  }
  const api = (endpoint, method = 'GET', body, optional = false) => request('https://api.github.com/repos/' + REPOSITORY + endpoint, method, body, optional);
  const graph = async input => { const value = await request('https://api.github.com/graphql', 'POST', { query: 'mutation MainPublication($input: UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}', variables: { input } }); check(!value.errors?.length && value.data?.updateRefs, 'MAIN_PUBLICATION_REF_REJECTED'); };
  const result = await promoteCoreToMain({ runId, policy, event, readOnly, api, graph });
  console.info(JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, `status=${result.status}\nsource_commit=${result.sourceCommit}\nmain_commit=${result.mainCommit ?? ''}\n`, { flag: 'a' });
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `## Bonni Core ${result.version}\n\nErgebnis: **${result.status}**. Quellstand [${result.sourceCommit}](https://github.com/${REPOSITORY}/tree/${result.sourceCommit}) → \`main:SYSTEM/\`.\n\n[Veröffentlichung](${result.releaseUrl}).\n`, { flag: 'a' });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => { console.error(JSON.stringify({ ok: false, code: error.code ?? 'MAIN_PUBLICATION_FAILED' })); process.exitCode = 1; });
