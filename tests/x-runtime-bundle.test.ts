import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createIntegrityFixture } from './fixtures/core-integrity-fixture.ts';
import { createModuleExecutionAuthority } from '../apps/backend/dist/platform/module-manager/security/module-execution-policy.js';
import { prepareFirstPartyExecutionImage, disposeFirstPartyExecutionImages } from '../apps/backend/dist/platform/module-manager/security/first-party-execution-image.js';
import { sealModuleImagePreparation, disposeModuleImageLifetime } from '../apps/backend/dist/platform/module-manager/security/module-image-root.js';
import { bindRuntimeBundle, hasDisposedBundle, isClosedRuntimeBundleSource } from '../apps/backend/dist/platform/module-manager/loader/x-runtime-bundle.js';
import type { ModuleManifestSummary } from '../apps/backend/dist/platform/module-manager/types.js';

const helpers = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href);
const source = await readFile(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url), 'utf8');
const backendEntry = 'backend/dist/registerFeatureModule.js';
after(async () => { await sealModuleImagePreparation();await disposeFirstPartyExecutionImages();await disposeModuleImageLifetime(); });

async function fixture(t: TestContext, key = 'app.stueberlapp') {
  const f = await createIntegrityFixture(t), sourcePath = key.startsWith('app.') ? 'app/stueberlapp' : 'add-on/gourmet',
    moduleRoot = path.join(f.root, 'independent-modules'), packageRoot = path.join(moduleRoot, sourcePath);
  await mkdir(path.join(packageRoot, 'backend/dist'), { recursive: true });
  await f.write('apps/backend/scripts/apps/app-package.mjs', source);
  const versions = [
    { version: '1.0.0', code: 'export const marker="closed-v1";export function registerModule(){}' },
    { version: '1.0.1', code: 'import {randomUUID} from "node:crypto";export const marker="closed-v2";export const id=randomUUID();export function registerModule(){}' },
    { version: '1.0.2', code: 'import "./dep.cjs";export function registerModule(){}' },
  ];
  const pins: unknown[] = [];
  async function put(index: number) {
    const item = versions[index]!, manifest: ModuleManifestSummary = { key, kind: key.startsWith('app.') ? 'app' : 'addon', name: 'Closed bundle fixture',
      version: item.version, sourcePath, backend: { entry: backendEntry }, metadata: { coreLine: 'x', database: { mode: 'none' } } };
    const { sourcePath: ignored, ...raw } = manifest;
    await writeFile(path.join(packageRoot, 'module.manifest.json'), JSON.stringify(raw));
    await writeFile(path.join(packageRoot, 'package.json'), '{"type":"module"}');
    await writeFile(path.join(packageRoot, backendEntry), item.code);
    await writeFile(path.join(packageRoot, 'backend/dist/dep.cjs'), 'globalThis.__closedBundleDependencyExecuted=true;');
    return manifest;
  }
  for (let index = 0; index < versions.length; index++) {
    const manifest = await put(index), tree = await helpers.inventory(packageRoot);
    pins.push({ moduleKey: key, version: manifest.version, sourcePath, backendEntry, execution: 'first-party', ...tree });
  }
  const first = await put(0);
  await f.write('apps/MODULE-EXECUTION-POLICY.json', JSON.stringify({ schemaVersion: 'bonni.module-execution-policy/v1', firstPartySignerBindings: [], approvedBundlePins: pins }));
  await f.seal();
  const authority = await createModuleExecutionAuthority({ root: f.root, moduleRoot, stateRoot: path.join(f.root, 'state'), trustedCoreKeys: f.trustedKeys });
  const resolved = { installPath: sourcePath, backendEntry, entryPath: path.join(packageRoot, backendEntry) };
  return { ...f, key, first, packageRoot, sourcePath, authority, resolved, put,
    async admit(manifest: ModuleManifestSummary) { const authorization = await authority.authorizeInstallation(manifest), image = await prepareFirstPartyExecutionImage(authorization);return { authorization, image }; } };
}

test('only conservative closed entries qualify; dependency and executable-code mechanisms require restart', () => {
  assert.equal(isClosedRuntimeBundleSource('import {Router} from "@bonni/core-http";import {randomUUID} from "node:crypto";export function registerModule(){return ()=>{}}'), true);
  for (const code of ['import "./dep.js";', 'export * from "./dep.js";', 'import("node:crypto")', 'import(name)',
    'require("./dep.cjs")', 'import {createRequire} from "node:module";', 'import * as vm from "node:vm";',
    'import * as inspector from "node:inspector";', 'const graph=`${import("./dep.js")}`;', 'const graph=/import/;',
    'Reflect.get(x,y)', 'const fn=(()=>{}).constructor;', 'const fn=x["constructor"]', 'process.getBuiltinModule("module")',
    String.raw`Funct\u0069on("return 1")`, String.raw`import "node\x3acrypto";`, '// comment' + String.fromCharCode(0x2028) + 'import "./dep.js";'])
    assert.equal(isClosedRuntimeBundleSource(code), false, code);
});

test('unapproved bytes and JSON image claims cannot mint closed-bundle authority', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.packageRoot, backendEntry), 'globalThis.__unapprovedBundleExecuted=true;');
  await assert.rejects(f.authority.authorizeInstallation(f.first), { code: 'MODULE_PROVENANCE_PAYLOAD_CHANGED' });
  await assert.rejects(bindRuntimeBundle(f.key, f.first, f.resolved, 'a'.repeat(64), {} as never, {} as never), { code: 'MODULE_FIRST_PARTY_IMAGE_REQUIRED' });
  assert.equal(Reflect.get(globalThis, '__unapprovedBundleExecuted'), undefined);
});

test('real signed pins and private images permit explicit disposal/replacement while stale grants and dependency graphs stay closed', async t => {
  const f = await fixture(t), first = await f.admit(f.first), hash = helpers.sha256(await readFile(first.image.entryPath!));
  await writeFile(path.join(f.packageRoot, backendEntry), 'globalThis.__unapprovedBundleExecuted=true;');
  const bound = await bindRuntimeBundle(f.key, f.first, f.resolved, hash, first.image, first.authorization);
  assert.ok(bound); assert.notEqual(new URL(bound.url).pathname, f.resolved.entryPath);
  assert.equal((await import(bound.url)).marker, 'closed-v1'); assert.equal(Reflect.get(globalThis, '__unapprovedBundleExecuted'), undefined);
  bound.published(); bound.close('disposed'); assert.equal(hasDisposedBundle(f.key), true);
  assert.throws(() => bound.published(), { code: 'MODULE_RUNTIME_BUNDLE_AUTHORITY_REUSED' });
  await assert.rejects(bindRuntimeBundle(f.key, f.first, f.resolved, hash, first.image, first.authorization), { code: 'MODULE_RUNTIME_BUNDLE_AUTHORITY_REUSED' });
  // The actual Node resolver guard remains after disposal of the old image.
  assert.throws(() => createRequire(first.image.entryPath!)('./dep.cjs'), { code: 'MODULE_RUNTIME_SINGLE_FILE_REQUIRED:' + f.key });
  assert.equal(Reflect.get(globalThis, '__closedBundleDependencyExecuted'), undefined);
  const manifest = await f.put(1), next = await f.admit(manifest), nextHash = helpers.sha256(await readFile(next.image.entryPath!));
  const replacement = await bindRuntimeBundle(f.key, manifest, f.resolved, nextHash, next.image, next.authorization);
  assert.ok(replacement);assert.notEqual(replacement.url, bound.url);assert.equal((await import(replacement.url)).marker, 'closed-v2');
  replacement.published();replacement.close('disposed');
  const richManifest = await f.put(2), rich = await f.admit(richManifest);
  await assert.rejects(bindRuntimeBundle(f.key, richManifest, f.resolved, helpers.sha256(await readFile(rich.image.entryPath!)), rich.image, rich.authorization), { code: 'MODULE_RUNTIME_SINGLE_FILE_REQUIRED:' + f.key });
  assert.equal(Reflect.get(globalThis, '__closedBundleDependencyExecuted'), undefined);
});

test('native registration never creates a hot-replacement receipt', async t => {
  const f = await fixture(t, 'addon.gourmet'), { image, authorization } = await f.admit(f.first);
  const bound = await bindRuntimeBundle(f.key, f.first, f.resolved, helpers.sha256(await readFile(image.entryPath!)), image, authorization);
  assert.ok(bound);bound.published();bound.nativeRegistered();bound.close('disposed');
  assert.equal(hasDisposedBundle(f.key), false);
  const fresh = await f.authority.authorizeInstallation(f.first);
  await assert.rejects(bindRuntimeBundle(f.key, f.first, f.resolved, helpers.sha256(await readFile(image.entryPath!)), image, fresh), { code: 'MODULE_RUNTIME_RESTART_REQUIRED' });
});
