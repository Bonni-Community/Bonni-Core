import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, lstat, rm, symlink, link, access } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createIsolatedPackageSnapshot, packageInventoryDigest, type VerifiedPackageFile } from '../apps/backend/src/platform/module-manager/external-runtime/package-snapshot.js';
import { ensureModuleBackendBuild } from '../apps/backend/src/platform/module-manager/loader/module-backend-build.js';
import { trackExternalAddonRuntime, disposeExternalAddonRuntimes, disposeExternalAddonModule, externalAddonRuntimeCount } from '../apps/backend/src/platform/module-manager/external-runtime/runtime-registry.js';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-addon-snapshot-test-'));
  const packageRoot = path.join(root, 'package'); await mkdir(path.join(packageRoot, 'backend'), { recursive: true });
  const contents = new Map([
    ['backend/entry.mjs', 'globalThis.ADDON_SNAPSHOT_MUST_NOT_EXECUTE = true; export const value=1;\n'],
    ['backend/dependency.mjs', 'export const content="approved";\n'], ['package.json', '{"type":"module"}\n'],
  ]);
  const files: VerifiedPackageFile[] = [];
  for (const [name, content] of contents) {
    await writeFile(path.join(packageRoot, name), content);
    files.push({ path: name, sizeBytes: Buffer.byteLength(content), sha256: digest(content) });
  }
  const input = { packageRoot, entry: 'backend/entry.mjs', files, treeSha256: packageInventoryDigest(files) };
  return { root, packageRoot, contents, input, close: () => rm(root, { recursive: true, force: true }) };
}
test('approved inventory is copied privately without evaluating code; later source changes cannot change the image', async () => {
  const f = await fixture(); let snapshot: Awaited<ReturnType<typeof createIsolatedPackageSnapshot>> | undefined;
  try {
    const canonical = '[' + [...f.input.files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
      .map(file => JSON.stringify({ path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes })).join(',') + ']';
    assert.equal(f.input.treeSha256, digest(canonical)); snapshot = await createIsolatedPackageSnapshot(f.input);
    assert.notEqual(snapshot.root, f.packageRoot); assert.equal(snapshot.entry, f.input.entry);
    assert.equal((globalThis as Record<string, unknown>).ADDON_SNAPSHOT_MUST_NOT_EXECUTE, undefined);
    assert.equal((await lstat(snapshot.root)).mode & 0o777, 0o500);
    assert.equal((await lstat(path.join(snapshot.root, snapshot.entry))).mode & 0o777, 0o400);
    await writeFile(path.join(f.packageRoot, 'backend/dependency.mjs'), 'changed after activation');
    assert.equal(await readFile(path.join(snapshot.root, 'backend/dependency.mjs'), 'utf8'), f.contents.get('backend/dependency.mjs'));
    await snapshot.dispose(); await snapshot.dispose(); await assert.rejects(access(snapshot.root), { code: 'ENOENT' });
  } finally { await snapshot?.dispose(); await f.close(); }
});
test('an unchanged entry never hides a changed imported dependency', async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.packageRoot, 'backend/dependency.mjs'), 'export const content="tampered";\n');
    await assert.rejects(createIsolatedPackageSnapshot(f.input), { code: 'MODULE_ISOLATED_SNAPSHOT_INVALID' });
  } finally { await f.close(); }
});
for (const kind of ['file-symlink', 'directory-symlink', 'hardlink'] as const) test(`snapshot refuses actual ${kind} redirection`, async () => {
  const f = await fixture();
  try {
    const external = path.join(f.root, 'external.mjs'); await writeFile(external, f.contents.get('backend/dependency.mjs')!);
    const target = path.join(f.packageRoot, 'backend/dependency.mjs');
    if (kind === 'directory-symlink') {
      await rm(path.join(f.packageRoot, 'backend'), { recursive: true }); await mkdir(path.join(f.root, 'external'));
      for (const name of ['entry.mjs', 'dependency.mjs']) await writeFile(path.join(f.root, 'external', name), f.contents.get('backend/' + name)!);
      await symlink(path.join(f.root, 'external'), path.join(f.packageRoot, 'backend'), 'dir');
    } else { await rm(target); if (kind === 'hardlink') await link(external, target); else await symlink(external, target); }
    await assert.rejects(createIsolatedPackageSnapshot(f.input), { code: 'MODULE_ISOLATED_SNAPSHOT_INVALID' });
  } finally { await f.close(); }
});
test('forged inventories, aliases, duplicate files, missing entry and oversized files fail before execution', async () => {
  const f = await fixture();
  try {
    for (const files of [
      [...f.input.files, f.input.files[0]!], f.input.files.filter(file => file.path !== f.input.entry),
      [{ path: '../escape.mjs', sizeBytes: 0, sha256: digest('') }],
      [{ path: './backend/entry.mjs', sizeBytes: 0, sha256: digest('') }],
      [{ path: 'backend/entry.mjs', sizeBytes: 17 * 1024 * 1024, sha256: digest('') }],
    ]) await assert.rejects(createIsolatedPackageSnapshot({ ...f.input, files, treeSha256: packageInventoryDigest(files) }), { code: 'MODULE_ISOLATED_SNAPSHOT_INVALID' });
    await assert.rejects(createIsolatedPackageSnapshot({ ...f.input, treeSha256: '0'.repeat(64) }), { code: 'MODULE_ISOLATED_SNAPSHOT_INVALID' });
  } finally { await f.close(); }
});
test('runtime build helper cannot execute package scripts, including with the old auto-build flag', async () => {
  const f = await fixture(), old = process.env.BONNI_AUTO_BUILD_MODULE_BACKENDS;
  try {
    process.env.BONNI_AUTO_BUILD_MODULE_BACKENDS = 'true'; const marker = path.join(f.root, 'npm-must-not-run');
    await writeFile(path.join(f.packageRoot, 'package.json'), JSON.stringify({ scripts: { build: `touch ${marker}` } }));
    assert.equal(await ensureModuleBackendBuild({ moduleKey: 'addon.synthetic', packageRoot: f.packageRoot, backendEntry: f.input.entry }), true);
    await assert.rejects(access(marker), { code: 'ENOENT' }); await rm(path.join(f.packageRoot, f.input.entry));
    await assert.rejects(ensureModuleBackendBuild({ moduleKey: 'addon.synthetic', packageRoot: f.packageRoot, backendEntry: f.input.entry }), { code: 'MODULE_PRECOMPILED_BACKEND_REQUIRED' });
    await assert.rejects(access(marker), { code: 'ENOENT' });
  } finally { if (old === undefined) delete process.env.BONNI_AUTO_BUILD_MODULE_BACKENDS; else process.env.BONNI_AUTO_BUILD_MODULE_BACKENDS = old; await f.close(); }
});
test('shutdown seals new hosts immediately, retries failed disposal and refuses an unverified drain', async () => {
  let retained = true;
  trackExternalAddonRuntime('addon.unpublished', async () => { if (retained) throw new Error('unpublished host retained'); });
  await assert.rejects(disposeExternalAddonModule('addon.unpublished'), { code: 'MODULE_ISOLATED_DRAIN_UNVERIFIED' });
  assert.equal(externalAddonRuntimeCount(), 1);
  retained = false; await disposeExternalAddonModule('addon.unpublished');
  assert.equal(externalAddonRuntimeCount(), 0);
  let calls = 0, fail = true;
  const close = trackExternalAddonRuntime('addon.synthetic', async () => { calls++; if (fail) throw new Error('synthetic process still alive'); });
  assert.equal(externalAddonRuntimeCount(), 1);
  await assert.rejects(disposeExternalAddonRuntimes(), { code: 'MODULE_ISOLATED_DRAIN_UNVERIFIED' });
  assert.equal(externalAddonRuntimeCount(), 1);
  assert.throws(() => trackExternalAddonRuntime('addon.late', async () => undefined), { code: 'MODULE_ISOLATED_HOST_STOPPING' });
  fail = false; await Promise.all([close(), close()]); assert.equal(calls, 2); assert.equal(externalAddonRuntimeCount(), 0);
  await disposeExternalAddonRuntimes();
});
