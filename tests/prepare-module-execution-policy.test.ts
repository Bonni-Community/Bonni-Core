import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { prepareModuleExecutionPolicy, parseModuleExecutionPolicyArgs } from '../tools/prepare-module-execution-policy.ts';

const helpers = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href) as {
  inventory(root: string): Promise<{ treeSha256: string; files: { path: string; sizeBytes: number; sha256: string }[] }>;
};
async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-policy-review-')); t.after(() => rm(root, { recursive: true, force: true }));
  const moduleRoot = path.join(root, 'SYSTEM'), reviewRoot = path.join(root, 'review');
  await mkdir(moduleRoot); await mkdir(reviewRoot);
  const basePolicyFile = path.join(reviewRoot, 'MODULE-EXECUTION-POLICY.json'), outputFile = path.join(reviewRoot, 'selected.candidate.json');
  const policy = { schemaVersion: 'bonni.module-execution-policy/v1', firstPartySignerBindings: [
    { moduleKey: 'app.example', releaseKeyId: 'existing-release', moduleKeyId: 'existing-app', scope: 'APP:EXAMPLE' }], approvedBundlePins: [] };
  await writeFile(basePolicyFile, JSON.stringify(policy));
  async function add(slug = 'alpha', extra: Record<string, unknown> = {}) {
    const sourcePath = 'addons/' + slug, packageRoot = path.join(moduleRoot, sourcePath);
    await mkdir(path.join(packageRoot, 'backend'), { recursive: true });
    const manifest = { key: 'addon.' + slug, kind: 'addon', name: 'Named review fixture', version: '1.0.0',
      backend: { entry: 'backend/entry.mjs' }, metadata: { database: { mode: 'none' } }, ...extra };
    await writeFile(path.join(packageRoot, 'module.manifest.json'), JSON.stringify(manifest));
    await writeFile(path.join(packageRoot, 'backend/entry.mjs'), 'globalThis.__modulePinToolExecuted = true; export function registerModule() {}');
    await writeFile(path.join(packageRoot, 'dependency.mjs'), 'export const original = true;');
    await writeFile(path.join(packageRoot, 'index.html'), '<p>unchanged UI</p>');
    return { sourcePath, packageRoot, manifest };
  }
  return { root, moduleRoot, reviewRoot, basePolicyFile, outputFile, policy, add };
}
const code = (expected: string) => (error: unknown) => { assert.equal((error as { code?: string }).code, expected); return true; };

test('only explicitly named package trees produce a separate unsigned candidate and never execute code', async t => {
  const f = await fixture(t), first = await f.add(), second = await f.add('beta'), ignored = await f.add('unselected');
  await symlink('/missing-unselected-fixture', path.join(ignored.packageRoot, 'must-not-be-scanned'));
  const before = await readFile(f.basePolicyFile), result = await prepareModuleExecutionPolicy({ ...f, packages: [
    { sourcePath: first.sourcePath, execution: 'first-party' }, { sourcePath: second.sourcePath, execution: 'first-party' }] });
  assert.equal(result.productionSigned, false); assert.equal(result.trustEnrolled, false); assert.equal(result.reviewRequired, true);
  assert.deepEqual(await readFile(f.basePolicyFile), before); assert.equal(Reflect.get(globalThis, '__modulePinToolExecuted'), undefined);
  const candidate = JSON.parse(await readFile(f.outputFile, 'utf8'));
  assert.deepEqual(candidate.firstPartySignerBindings, f.policy.firstPartySignerBindings);
  assert.deepEqual(candidate.approvedBundlePins.map((pin: { moduleKey: string }) => pin.moduleKey), ['addon.alpha', 'addon.beta']);
  const inventory = await helpers.inventory(first.packageRoot), pin = candidate.approvedBundlePins[0];
  assert.equal(pin.sourcePath, first.sourcePath); assert.equal(pin.version, '1.0.0'); assert.equal(pin.backendEntry, 'backend/entry.mjs');
  assert.equal(pin.treeSha256, inventory.treeSha256); assert.deepEqual(pin.files, inventory.files);
});

test('frontend-only named packages retain a null backend entry', async t => {
  const f = await fixture(t), pkg = await f.add('frontend', { backend: undefined, frontend: { entry: 'index.html' } });
  await prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' }] });
  assert.equal(JSON.parse(await readFile(f.outputFile, 'utf8')).approvedBundlePins[0].backendEntry, null);
});

test('external candidates must use the isolated contract and have no database, Prisma or service-provider declaration', async t => {
  const f = await fixture(t), metadata = { database: { mode: 'none' }, externalRuntime: { contractVersion: 'bonni.external-addon/v1', routes: [], capabilities: [] } };
  const safe = await f.add('external', { metadata });
  await prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath: safe.sourcePath, execution: 'external-isolated' }] });
  assert.equal(JSON.parse(await readFile(f.outputFile, 'utf8')).approvedBundlePins[0].execution, 'external-isolated');
  const unsafe = await f.add('unsafe', { metadata: { ...metadata, database: { mode: 'scoped-v1' } } });
  await assert.rejects(prepareModuleExecutionPolicy({ ...f, outputFile: path.join(f.reviewRoot, 'unsafe.candidate.json'), packages: [{ sourcePath: unsafe.sourcePath, execution: 'external-isolated' }] }), code('MODULE_PIN_EXTERNAL_CAPABILITY_DENIED'));
});

test('empty or implicit package selections, traversal and absolute package aliases fail closed', async t => {
  const f = await fixture(t);
  await assert.rejects(prepareModuleExecutionPolicy({ ...f, packages: [] }), code('MODULE_PIN_EXPLICIT_PACKAGES_REQUIRED'));
  for (const sourcePath of ['../elsewhere', '/tmp/package', 'addons/%2e%2e', 'addons\\alpha', ' addons/alpha'])
    await assert.rejects(prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath, execution: 'first-party' }] }), code('MODULE_PIN_PACKAGE_PATH_INVALID'));
  await assert.rejects(prepareModuleExecutionPolicy({ ...f, moduleRoot: 'relative', packages: [{ sourcePath: 'addons/alpha', execution: 'first-party' }] }), code('MODULE_PIN_ABSOLUTE_PATH_REQUIRED'));
});

test('symlinked package roots, dependency links and hardlinks cannot be proposed as approved inventory', async t => {
  for (const variant of ['package', 'dependency', 'hardlink']) {
    const f = await fixture(t), pkg = await f.add();
    if (variant === 'package') { await rm(pkg.packageRoot, { recursive: true }); await symlink(f.reviewRoot, pkg.packageRoot, 'dir'); }
    if (variant === 'dependency') await symlink('entry.mjs', path.join(pkg.packageRoot, 'backend/alias.mjs'));
    if (variant === 'hardlink') await link(path.join(pkg.packageRoot, 'dependency.mjs'), path.join(pkg.packageRoot, 'linked.mjs'));
    await assert.rejects(prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' }] }));
    await assert.rejects(readFile(f.outputFile), { code: 'ENOENT' });
  }
});

test('existing pins are preserved only when identical and conflicts require independent manual review', async t => {
  const f = await fixture(t), pkg = await f.add(), input = { ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' as const }] };
  await prepareModuleExecutionPolicy(input);
  const duplicate = path.join(f.reviewRoot, 'identical.candidate.json');
  await prepareModuleExecutionPolicy({ ...input, basePolicyFile: f.outputFile, outputFile: duplicate });
  assert.equal(JSON.parse(await readFile(duplicate, 'utf8')).approvedBundlePins.length, 1);
  await writeFile(path.join(pkg.packageRoot, 'dependency.mjs'), 'export const replacement = true;');
  await assert.rejects(prepareModuleExecutionPolicy({ ...input, basePolicyFile: f.outputFile, outputFile: path.join(f.reviewRoot, 'conflict.candidate.json') }), code('MODULE_PIN_EXISTING_CONFLICT'));
});

test('the tool never overwrites an existing file or writes a candidate into a selected package', async t => {
  const f = await fixture(t), pkg = await f.add(), input = { ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' as const }] };
  await writeFile(f.outputFile, 'existing review'); await assert.rejects(prepareModuleExecutionPolicy(input), { code: 'EEXIST' });
  assert.equal(await readFile(f.outputFile, 'utf8'), 'existing review');
  await assert.rejects(prepareModuleExecutionPolicy({ ...input, outputFile: f.basePolicyFile }), code('MODULE_PIN_CANDIDATE_PATH_REQUIRED'));
  await assert.rejects(prepareModuleExecutionPolicy({ ...input, outputFile: path.join(pkg.packageRoot, 'unsafe.candidate.json') }), code('MODULE_PIN_CANDIDATE_INSIDE_PACKAGE'));
});

test('malformed manifests and executable TypeScript expressions are never evaluated', async t => {
  const f = await fixture(t), pkg = await f.add();
  await rm(path.join(pkg.packageRoot, 'module.manifest.json'));
  await writeFile(path.join(pkg.packageRoot, 'manifest.ts'), 'globalThis.__modulePinToolExecuted=true; export default (()=>({key:"addon.alpha"}))();');
  await assert.rejects(prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' }] }));
  assert.equal(Reflect.get(globalThis, '__modulePinToolExecuted'), undefined);
});

test('CLI parsing requires explicit roots, output and a class for every named package', () => {
  const parsed = parseModuleExecutionPolicyArgs(['--module-root', '/review/SYSTEM', '--base-policy', '/review/policy.json', '--output', '/review/new.candidate.json',
    '--package', 'first-party:addons/hub', '--package', 'external-isolated:addons/external']);
  assert.deepEqual(parsed.packages, [{ execution: 'first-party', sourcePath: 'addons/hub' }, { execution: 'external-isolated', sourcePath: 'addons/external' }]);
  for (const argv of [[], ['--all'], ['--module-root', '/review'], ['--package', 'auto:addons/hub'], ['--package', 'addons/hub']]) assert.throws(() => parseModuleExecutionPolicyArgs(argv));
});

test('a broken preferred manifest cannot fall through to a different lower-priority manifest', async t => {
  const f = await fixture(t), pkg = await f.add();
  await writeFile(path.join(pkg.packageRoot, 'module.manifest.json'), JSON.stringify({ ...pkg.manifest, backend: { entry: 'missing-entry.mjs' } }));
  await writeFile(path.join(pkg.packageRoot, 'addon.manifest.json'), JSON.stringify(pkg.manifest));
  await assert.rejects(prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' }] }), { code: 'ENOENT' });
  await assert.rejects(readFile(f.outputFile), { code: 'ENOENT' });
});

test('a permitted leading dot in the backend entry remains exactly bound to the manifest', async t => {
  const f = await fixture(t), pkg = await f.add('dotentry', { backend: { entry: './backend/entry.mjs' } });
  await prepareModuleExecutionPolicy({ ...f, packages: [{ sourcePath: pkg.sourcePath, execution: 'first-party' }] });
  assert.equal(JSON.parse(await readFile(f.outputFile, 'utf8')).approvedBundlePins[0].backendEntry, './backend/entry.mjs');
});
