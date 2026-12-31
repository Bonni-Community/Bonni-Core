import { assertRestoreBootAllowedSync } from "../apps/backend/scripts/backup/restore-launch-gate.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { isModulePackageRelativePath, resolveContainedRuntimeModuleEntry } from '../apps/backend/src/platform/module-manager/module-entry-containment.ts';

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-module-containment-'));
  const root = path.join(directory, 'SYSTEM'), packageRoot = path.join(root, 'addons', 'fixture');
  const outside = path.join(directory, 'outside');
  await mkdir(path.join(packageRoot, 'backend', 'dist'), { recursive: true }); await mkdir(outside);
  const marker = '__module_containment_' + randomUUID().replaceAll('-', '');
  const script = `globalThis[${JSON.stringify(marker)}]=(globalThis[${JSON.stringify(marker)}]||0)+1;export function registerModule(){}`;
  await writeFile(path.join(packageRoot, 'backend/dist/entry.mjs'), script);
  await writeFile(path.join(outside, 'entry.mjs'), script);
  const manifest = { key: 'addon.fixture', kind: 'addon', name: 'Fixture', version: '1.0.0', sourcePath: 'addons/fixture', backend: { entry: 'backend/dist/entry.mjs' } };
  const installed = { ...manifest, enabled: true, installPath: manifest.sourcePath, backendEntry: manifest.backend.entry };
  return { directory, root, packageRoot, outside, marker, manifest, installed,
    close: async () => { delete (globalThis as Record<string, unknown>)[marker]; await rm(directory, { recursive: true, force: true }); } };
}
async function productionFunction(file: string, name: string) {
  const source = await readFile(new URL(file, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node);
  return ts.transpileModule(node.getText(tree).replace(/^export\s+/, ''), { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText;
}

test('manifest package-path policy rejects traversal, absolute and portable/encoded aliases while preserving normal entries', async () => {
  const actual = await productionFunction('../apps/backend/src/platform/module-manager/manifests/manifest.service.ts', 'isPackageRelativePath');
  const validate = new Function('isModulePackageRelativePath', actual + '\nreturn isPackageRelativePath;')(isModulePackageRelativePath);
  for (const value of ['backend/dist/registerModule.js', './backend/dist/entry.mjs', 'backend runtime/entry.mjs', 'prisma/domains/app/example', 'licenses/NOTICE.txt']) {
    assert.equal(validate(value), true, value);
  }
  for (const value of ['../outside.mjs', 'backend/../../outside.mjs', '/tmp/entry.mjs', 'C:/outside.mjs', 'C:\\outside.mjs', '//host/share/file',
    '%2e%2e/entry.mjs', '%252e%252e/entry.mjs', 'backend/%2fentry.mjs', 'backend/%5centry.mjs', 'backend//entry.mjs', 'backend/./entry.mjs',
    'backend/../entry.mjs', 'backend/entry.mjs?x=1', 'backend/entry.mjs#entry', 'backend/entry.mjs:stream', 'backend./entry.mjs',
    'backend /entry.mjs', 'backend/CON.js', 'backend/entry\nmjs', 'backend/entry\0mjs', 'backend/e\u0301.mjs', 123, null]) {
    assert.equal(validate(value), false, String(value));
  }
});

test('normal bundles and safe historical registry fallbacks resolve within the actual package', async () => {
  const f = await fixture();
  try {
    const expected = path.join(f.packageRoot, 'backend/dist/entry.mjs');
    assert.equal(resolveContainedRuntimeModuleEntry(f.installed, f.manifest, f.root)?.entryPath, expected);
    assert.equal(resolveContainedRuntimeModuleEntry(f.installed, { ...f.manifest, backend: { entry: './backend/dist/entry.mjs' } }, f.root)?.backendEntry, './backend/dist/entry.mjs');
    assert.equal(resolveContainedRuntimeModuleEntry(f.installed, { ...f.manifest, backend: { entry: 'backend/dist/missing.mjs' } }, f.root)?.entryPath, expected);
    assert.equal(resolveContainedRuntimeModuleEntry({ ...f.installed, backendEntry: 'backend/dist/missing.mjs' }, { ...f.manifest, backend: { entry: 'backend/dist/missing.mjs' } }, f.root), null);
    for (const invalid of ['../outside/entry.mjs', path.join(f.outside, 'entry.mjs'), '%2e%2e/outside.mjs']) {
      assert.throws(() => resolveContainedRuntimeModuleEntry(f.installed, { ...f.manifest, backend: { entry: invalid } }, f.root), { code: 'MODULE_PACKAGE_PATH_INVALID' });
      assert.throws(() => resolveContainedRuntimeModuleEntry({ ...f.installed, installPath: invalid }, f.manifest, f.root), { code: 'MODULE_PACKAGE_PATH_INVALID' });
    }
    assert.throws(() => resolveContainedRuntimeModuleEntry(f.installed, { ...f.manifest, backend: { entry: 'backend/dist' } }, f.root), { code: 'MODULE_RUNTIME_ENTRY_UNSAFE' });
  } finally { await f.close(); }
});

for (const variant of ['file', 'directory', 'package', 'inside-link', 'hardlink'] as const) test(`real ${variant} redirection cannot become a module entry`, async () => {
  const f = await fixture();
  try {
    const entry = path.join(f.packageRoot, 'backend/dist/entry.mjs');
    if (variant === 'file') { await rm(entry); await symlink(path.join(f.outside, 'entry.mjs'), entry); }
    if (variant === 'directory') { await rm(path.dirname(entry), { recursive: true }); await symlink(f.outside, path.dirname(entry), 'dir'); }
    if (variant === 'package') { await rm(f.packageRoot, { recursive: true }); await symlink(f.outside, f.packageRoot, 'dir'); }
    if (variant === 'inside-link') { await symlink('entry.mjs', path.join(path.dirname(entry), 'alias.mjs')); f.manifest.backend.entry = 'backend/dist/alias.mjs'; }
    if (variant === 'hardlink') { await rm(entry); await link(path.join(f.outside, 'entry.mjs'), entry); }
    assert.throws(() => resolveContainedRuntimeModuleEntry(f.installed, f.manifest, f.root), { code: 'MODULE_RUNTIME_ENTRY_UNSAFE' });
    assert.equal((globalThis as Record<string, unknown>)[f.marker], undefined);
  } finally { await f.close(); }
});

/** Execute the production body with explicit unit boundaries for authorization,
 * database, registry and frontend lifecycle. The synthetic authority below is
 * NOT provenance evidence; real proofs are covered by provenance/E2E tests.
 * Containment and the top-level import sentinel use the real filesystem. */
async function loadFixture(f: Awaited<ReturnType<typeof fixture>>, duringPrepare?: () => Promise<void>, denyAuthority = false) {
  const source = (await Promise.all([
    productionFunction('../apps/backend/src/platform/module-manager/loader/dynamic-module-runtime.ts', 'onceRuntimeModuleCleanup'),
    productionFunction('../apps/backend/src/platform/module-manager/loader/dynamic-module-runtime.ts', 'normalizeRuntimeModuleCleanup'),
    productionFunction('../apps/backend/src/platform/module-manager/loader/module-runtime.service.ts', 'firstPartyCleanup'),
    productionFunction('../apps/backend/src/platform/module-manager/loader/module-runtime.service.ts', 'loadModule'),
  ])).join('\n');
  let prepared = 0;
  const approvedExecutionAuthority = async () => {
    if (denyAuthority) throw Object.assign(new Error('SYNTHETIC_AUTHORITY_DENIED'), { code: 'SYNTHETIC_AUTHORITY_DENIED' });
    return { execution: 'first-party', packageRoot: f.packageRoot, treeSha256: 'unit-boundary-only', files: [] };
  };
  const bindings = { firstPartyCleanupFailures: new Set<string>(), assertRestoreBootAllowedSync, randomUUID, createHash, readFile, path, pathToFileURL,
    authorizeModuleExecution: approvedExecutionAuthority, authorizeModuleInstallation: approvedExecutionAuthority,
    prepareFirstPartyExecutionImage: async () => ({ packageRoot: f.packageRoot, resolveFile: (relative: string) => path.join(f.packageRoot, relative) }),
    frontendRevocations: new Map<string, () => void>(), isolatedRuntimeKeys: new Set<string>(), publishModuleFrontendState: () => () => {},
    recordModuleDiagnostic() {}, logRuntimeError() {}, findModuleManifest: async () => f.manifest,
    resolveRuntimeModuleEntry: (module: typeof f.installed, manifest: typeof f.manifest) => resolveContainedRuntimeModuleEntry(module, manifest, f.root),
    runtimeModuleIdentity: () => f.manifest, usesHubProducts: () => false, isCaptureNativeBridge: () => false,
    resolveBonniProjectRoot: () => f.root,
    ensureAppDatabaseRuntime: async () => { prepared++; await duringPrepare?.(); },
    getPrismaClient: () => { throw Error('SYNTHETIC_POST_IMPORT_STOP'); },
  };

  const load = new Function(...Object.keys(bindings), source + '\nreturn loadModule;')(...Object.values(bindings));
  return { result: await load(f.installed, () => true), prepared };
}

test('a denied execution authority stops the loader before preparation or any main-process import', async () => {
  const f = await fixture();
  try {
    const result = await loadFixture(f, undefined, true);
    assert.equal(result.prepared, 0); assert.equal(result.result.error, 'SYNTHETIC_AUTHORITY_DENIED');
    assert.equal((globalThis as Record<string, unknown>)[f.marker], undefined);
  } finally { await f.close(); }
});

test('the production loader blocks an escaping entry before database preparation or top-level module execution', async () => {
  const f = await fixture();
  try {
    await rm(path.join(f.packageRoot, 'backend/dist/entry.mjs'));
    await symlink(path.join(f.outside, 'entry.mjs'), path.join(f.packageRoot, 'backend/dist/entry.mjs'));
    const result = await loadFixture(f);
    assert.equal(result.prepared, 0); assert.equal(result.result.error, 'MODULE_RUNTIME_ENTRY_UNSAFE');
    assert.equal((globalThis as Record<string, unknown>)[f.marker], undefined);
  } finally { await f.close(); }
});

test('the production loader rechecks paths after awaited preparation and never imports a newly redirected entry', async () => {
  const f = await fixture();
  try {
    const result = await loadFixture(f, async () => {
      await rm(path.join(f.packageRoot, 'backend/dist/entry.mjs'));
      await symlink(path.join(f.outside, 'entry.mjs'), path.join(f.packageRoot, 'backend/dist/entry.mjs'));
    });
    assert.equal(result.prepared, 1); assert.equal(result.result.error, 'MODULE_RUNTIME_ENTRY_UNSAFE');
    assert.equal((globalThis as Record<string, unknown>)[f.marker], undefined);
  } finally { await f.close(); }
});

test('a late fallback change is rejected, while an unchanged real backend bundle still reaches its import', async () => {
  const f = await fixture();
  try {
    const safe = await loadFixture(f); assert.equal(safe.prepared, 1);
    assert.equal(safe.result.error, 'SYNTHETIC_POST_IMPORT_STOP'); assert.equal((globalThis as Record<string, unknown>)[f.marker], 1);
    delete (globalThis as Record<string, unknown>)[f.marker];
    await writeFile(path.join(f.packageRoot, 'backend/dist/fallback.mjs'), 'throw Error("FALLBACK_MUST_NOT_IMPORT");');
    f.installed.backendEntry = 'backend/dist/fallback.mjs';
    const changed = await loadFixture(f, () => rm(path.join(f.packageRoot, 'backend/dist/entry.mjs')));
    assert.equal(changed.result.error, 'MODULE_RUNTIME_ENTRY_CHANGED'); assert.equal(changed.prepared, 1);
    assert.equal((globalThis as Record<string, unknown>)[f.marker], undefined);
  } finally { await f.close(); }
});
