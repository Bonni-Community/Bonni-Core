import assert from 'node:assert/strict';
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import ts from 'typescript';
import { createIntegrityFixture } from './fixtures/core-integrity-fixture.ts';
import { createModuleExecutionAuthority, getVerifiedModuleExecutionBinding, type ModuleExecutionAuthorization } from '../apps/backend/dist/platform/module-manager/security/module-execution-policy.js';
import { prepareFirstPartyExecutionImage, assertFirstPartyExecutionImage, disposeFirstPartyExecutionImages } from '../apps/backend/dist/platform/module-manager/security/first-party-execution-image.js';
import type { ModuleManifestSummary } from '../apps/backend/dist/platform/module-manager/types.js';
import { isModulePackageRelativePath } from '../apps/backend/dist/platform/module-manager/module-entry-containment.js';
import { packageInventoryDigest } from '../apps/backend/dist/platform/module-manager/external-runtime/package-snapshot.js';
import { tmpdir } from 'node:os';
import { createModuleImageStore, sealModuleImagePreparation, disposeModuleImageLifetime } from '../apps/backend/dist/platform/module-manager/security/module-image-root.js';
const helpers = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href) as {
  inventory(root: string): Promise<{ treeSha256: string; files: { path: string; sizeBytes: number; sha256: string }[] }>;
  sha256(bytes: Buffer | string): string;
};
const helperSource = await readFile(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url));
async function fixture(t: TestContext, marker = 'approved', native = false) {
  const f = await createIntegrityFixture(t), moduleRoot = path.join(f.root, 'stable-modules'), sourcePath = 'app/kontorapp';
  const packageRoot = path.join(moduleRoot, sourcePath);
  await mkdir(path.join(packageRoot, 'database/client'), { recursive: true }); await mkdir(path.join(packageRoot, 'backend'));
  const manifest: ModuleManifestSummary = { key: 'app.kontorapp', kind: 'app', name: 'Private image fixture', version: '1.0.0', sourcePath,
    backend: { entry: 'backend/entry.mjs' }, metadata: { database: { mode: 'scoped-v1', domain: 'kontor', delegates: ['kontorImageFixture'] } } };
  const { sourcePath: ignored, ...raw } = manifest;
  await writeFile(path.join(packageRoot, 'module.manifest.json'), JSON.stringify(raw));
  await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ type: 'module', version: manifest.version }));
  await writeFile(path.join(packageRoot, 'database/client/package.json'), '{"type":"commonjs"}');
  await writeFile(path.join(packageRoot, 'database/client/dependency.cjs'), `module.exports=${JSON.stringify(marker)};`);
  await writeFile(path.join(packageRoot, 'database/client/sidecar.json'), JSON.stringify({ marker }));
  if (native) {
    const directory = new URL('../node_modules/@prisma/engines/', import.meta.url), files = await readdir(directory);
    const filename = files.find(file => process.platform === 'win32' ? file === 'query_engine-windows.dll.node'
      : process.platform === 'darwin' ? file === `libquery_engine-darwin${process.arch === 'arm64' ? '-arm64' : ''}.dylib.node`
        : /^libquery_engine-.+\.so\.node$/.test(file));
    assert.ok(filename, 'The installed platform Prisma native engine is required for this proof.');
    await copyFile(new URL(filename, directory), path.join(packageRoot, 'database/client/libquery_engine.node'));
  }
  return finishFixture(f, manifest, moduleRoot, packageRoot, marker, native);
}
async function finishFixture(f: Awaited<ReturnType<typeof createIntegrityFixture>>, manifest: ModuleManifestSummary,
  moduleRoot: string, packageRoot: string, marker: string, native: boolean) {
  await writeFile(path.join(packageRoot, 'database/client/index.js'), `const fs=require('node:fs'),path=require('node:path');
const dependency=require('./dependency.cjs');const engine=${native ? "require('./libquery_engine.node')" : '{}'};
class PrismaClient{static readSidecar(){return JSON.parse(fs.readFileSync(path.join(__dirname,'sidecar.json'),'utf8')).marker}}
module.exports={PrismaClient,dependency,engine,Prisma:{prismaVersion:{client:'6.19.3'},dmmf:{datamodel:{models:[{name:'KontorImageFixture'}]}},DbNull:{marker:${JSON.stringify(marker)}},JsonNull:{marker:${JSON.stringify(marker)}}}};`);
  const sql = '-- synthetic unused SQL', models = '// identical model hash across code generations';
  await writeFile(path.join(packageRoot, 'database/install.sql'), sql); await writeFile(path.join(packageRoot, 'database/models.prisma'), models);
  await writeFile(path.join(packageRoot, 'APP-DATABASE.json'), JSON.stringify({ schema: 'bonni.app-database/v1', appId: 'KONTORAPP', domain: 'kontor',
    prismaVersion: '6.19.3', client: 'database/client/index.js', sqlSha256: helpers.sha256(sql), modelsSha256: helpers.sha256(models) }));
  await writeFile(path.join(packageRoot, 'backend/entry.mjs'), `import client from '../database/client/index.js';import dep from 'image-core-dep';
import {coreMarker} from '../../../backend/dist/core-image-fixture.mjs';
export const result={dependency:client.dependency,sidecar:client.PrismaClient.readSidecar(),core:dep.marker,backend:coreMarker,engine:typeof client.engine.QueryEngine};`);
  await f.write('node_modules/image-core-dep/package.json', '{"main":"index.cjs"}');
  await f.write('node_modules/image-core-dep/index.cjs', 'module.exports={marker:"core-dependency"};');
  await f.write('apps/backend/dist/core-image-fixture.mjs', 'export const coreMarker="trusted-core-backend";');
  await f.write('apps/backend/scripts/apps/app-package.mjs', helperSource.toString());
  const tree = await helpers.inventory(packageRoot);
  await f.write('apps/MODULE-EXECUTION-POLICY.json', JSON.stringify({ schemaVersion: 'bonni.module-execution-policy/v1', firstPartySignerBindings: [],
    approvedBundlePins: [{ moduleKey: manifest.key, version: manifest.version, sourcePath: manifest.sourcePath, backendEntry: manifest.backend!.entry,
      execution: 'first-party', treeSha256: tree.treeSha256, files: tree.files }] }));
  await f.seal();
  const authority = await createModuleExecutionAuthority({ root: f.root, moduleRoot, stateRoot: path.join(f.root, 'state'), trustedCoreKeys: f.trustedKeys });
  const authorization = await authority.authorizeInstallation(manifest);
  return { ...f, manifest, authority, authorization, packageRoot, tree };
}

test('real ESM/CJS graph keeps verified dependencies, sidecars and trusted Core ancestors after source replacement', async t => {
  const f = await fixture(t), image = await prepareFirstPartyExecutionImage(f.authorization);
  assertFirstPartyExecutionImage(image); assert.notEqual(image.packageRoot, f.packageRoot);
  await writeFile(path.join(f.packageRoot, 'backend/entry.mjs'), 'globalThis.__fpImageUnsigned = true;throw Error("UNSIGNED_ENTRY");');
  await writeFile(path.join(f.packageRoot, 'database/client/dependency.cjs'), 'globalThis.__fpImageUnsigned = true;throw Error("UNSIGNED_DEPENDENCY");');
  await writeFile(path.join(f.packageRoot, 'database/client/sidecar.json'), '{"marker":"unsigned"}');
  const loaded = await import(pathToFileURL(image.entryPath!).href) as { result: Record<string, unknown> };
  assert.deepEqual(loaded.result, { dependency: 'approved', sidecar: 'approved', core: 'core-dependency', backend: 'trusted-core-backend', engine: 'undefined' });
  assert.equal(Reflect.get(globalThis, '__fpImageUnsigned'), undefined);
  assert.equal(await prepareFirstPartyExecutionImage(f.authorization), image);
  await rm(f.packageRoot, { recursive: true });
  const dbHelper = await import(new URL('../apps/backend/scripts/apps/app-database.mjs', import.meta.url).href);
  const data = await dbHelper.readAppDatabase(image.packageRoot, 'KONTORAPP'), client = await dbHelper.loadAppClient(image.packageRoot, data);
  assert.equal(client.PrismaClient.readSidecar(), 'approved');
});

test('a genuine Prisma native engine above the external snapshot cap loads from the private CJS client', async t => {
  const f = await fixture(t, 'native-approved', true);
  assert.ok((await stat(path.join(f.packageRoot, 'database/client/libquery_engine.node'))).size > 16 * 1024 * 1024);
  const image = await prepareFirstPartyExecutionImage(f.authorization);
  await rm(f.packageRoot, { recursive: true });
  const loaded = await import(pathToFileURL(image.entryPath!).href) as { result: Record<string, unknown> };
  assert.equal(loaded.result.engine, 'function'); assert.equal(loaded.result.sidecar, 'native-approved');
});

test('source changes between authorization and image copy fail before unsigned package evaluation', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.packageRoot, 'database/client/index.js'), 'globalThis.__fpImageUnsigned=true;');
  await assert.rejects(prepareFirstPartyExecutionImage(f.authorization));
  assert.equal(Reflect.get(globalThis, '__fpImageUnsigned'), undefined);
});

test('plain JSON authorization and image claims never mint a First-Party execution image', async () => {
  assert.throws(() => prepareFirstPartyExecutionImage({ execution: 'first-party', packageRoot: '/tmp/forged', treeSha256: 'a'.repeat(64),
    files: [], moduleKey: 'app.forged', version: '1.0.0', backendEntry: null } as ModuleExecutionAuthorization), { code: 'MODULE_EXECUTION_AUTHORIZATION_REQUIRED' });
  assert.throws(() => assertFirstPartyExecutionImage({} as Parameters<typeof assertFirstPartyExecutionImage>[0]), { code: 'MODULE_FIRST_PARTY_IMAGE_REQUIRED' });
});

test('image copies retain source spelling while resolving only authenticated package files', async t => {
  const f = await fixture(t), image = await prepareFirstPartyExecutionImage(f.authorization);
  assert.equal(image.sourcePath, 'app/kontorapp'); assert.equal(image.resolveFile('./backend/entry.mjs'), image.entryPath);
  assert.throws(() => image.resolveFile('../backend/dist/core-image-fixture.mjs'));
  assert.throws(() => image.resolveFile('unlisted.mjs'));
});

test('real database-runtime client registration uses image generations even when model hashes stay identical', async t => {
  process.env.MASTER_KEY ??= 'synthetic-first-party-image-key-32';
  process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/first_party_image_unit';
  const runtime = await import('../apps/backend/dist/platform/module-manager/distribution/app-database-runtime.js');
  const database = await import('../apps/backend/dist/core/database/prisma.js');
  const first = await fixture(t, 'first-client'), second = await fixture(t, 'second-client');
  const firstImage = await prepareFirstPartyExecutionImage(first.authorization), secondImage = await prepareFirstPartyExecutionImage(second.authorization);
  await writeFile(path.join(first.packageRoot, 'database/client/index.js'), 'globalThis.__fpImageUnsigned=true;throw Error("UNSIGNED_DB_CLIENT");');
  await runtime.ensureAppDatabaseRuntime(firstImage, first.manifest.key, first.manifest);
  assert.equal((database.getDataDomainJsonNulls('kontor').json as { marker: string }).marker, 'first-client');
  await runtime.ensureAppDatabaseRuntime(secondImage, second.manifest.key, second.manifest);
  assert.equal((database.getDataDomainJsonNulls('kontor').json as { marker: string }).marker, 'second-client');
  assert.equal(Reflect.get(globalThis, '__fpImageUnsigned'), undefined);
  await runtime.forgetAppDatabaseRuntime(first.manifest.key);
  assert.equal(await readFile(firstImage.resolveFile('database/client/sidecar.json'), 'utf8'), '{"marker":"first-client"}');
});

async function compiledFunction(name: string) {
  const source = await readFile(new URL('../apps/backend/dist/platform/module-manager/security/first-party-execution-image.js', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('image.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node); return node.getText(tree).replace(/^export\s+/, '');
}
// Explicit filesystem-failure unit boundaries below are not provenance proof.
// The tests above exercise the real verifier, complete copy and actual imports.
test('a target mkdir failure opens no source descriptor', async t => {
  const f = await fixture(t), handles: Awaited<ReturnType<typeof open>>[] = [];
  let directories = 0, opened = 0;
  const store = createModuleImageStore();
  const bindings = { realpath, path, lstat, isModulePackageRelativePath, chmod,
    allocateModuleImage: (kind: 'first-party', bytes: number) => store.allocate(kind, bytes),
    mkdir: async (...args: Parameters<typeof mkdir>) => { if (++directories === 2) throw Error('CONTROLLED_MKDIR_FAILURE'); return mkdir(...args); },
    open: async (...args: Parameters<typeof open>) => { opened++; const handle = await open(...args); handles.push(handle); return handle; },
    fail: () => { throw Error('UNEXPECTED'); } };
  const copy = new Function(...Object.keys(bindings), await compiledFunction('copyImage') + '\nreturn copyImage;')(...Object.values(bindings));
  try { await assert.rejects(copy(f.authorization, getVerifiedModuleExecutionBinding(f.authorization), f.tree.files.reduce((sum, file) => sum + file.sizeBytes, 0)), /CONTROLLED_MKDIR_FAILURE/); assert.equal(opened, 0); }
  finally { await Promise.allSettled(handles.map(handle => handle.close())); await store.seal(); await store.dispose(); }
});

test('unconfirmed image cleanup retains its process budget and rejects a retry without creating another image', async t => {
  const f = await fixture(t), cache = new Map<string, Promise<unknown>>(); let copies = 0;
  const store = createModuleImageStore();
  const bindings = { getVerifiedModuleExecutionBinding, isModulePackageRelativePath, packageInventoryDigest, images: cache, assertModuleImagePreparationOpen: store.assertOpen,
    MAX_FILES: 10000, MAX_FILE_BYTES: 512 * 1024 * 1024, MAX_IMAGE_BYTES: 1024 * 1024 * 1024, MAX_PROCESS_BYTES: 2 * 1024 * 1024 * 1024, MAX_IMAGES: 64,
    copyImage: async () => { copies++; throw Object.assign(new Error('cleanup unconfirmed'), { code: 'MODULE_FIRST_PARTY_IMAGE_CLEANUP_UNCONFIRMED' }); },
    fail: (code: string) => { throw Object.assign(new Error(code), { code }); } };
  const runtime = new Function(...Object.keys(bindings), 'let retainedBytes=0;\n' + await compiledFunction('prepareFirstPartyExecutionImage')
    + '\nreturn {prepare:prepareFirstPartyExecutionImage,retained:()=>retainedBytes};')(...Object.values(bindings));
  await assert.rejects(runtime.prepare(f.authorization), { code: 'MODULE_FIRST_PARTY_IMAGE_CLEANUP_UNCONFIRMED' });
  assert.equal(cache.size, 1); assert.equal(runtime.retained(), f.tree.files.reduce((sum, file) => sum + file.sizeBytes, 0));
  await assert.rejects(runtime.prepare(f.authorization), { code: 'MODULE_FIRST_PARTY_IMAGE_CLEANUP_UNCONFIRMED' }); assert.equal(copies, 1);
});

test('sealed images retain lazy ESM/CJS readers until final drain and reject cached admission afterwards', async t => {
  const f = await fixture(t), image = await prepareFirstPartyExecutionImage(f.authorization);
  const loaded = await import(pathToFileURL(image.resolveFile('database/client/index.js')).href) as { default: { PrismaClient: { readSidecar(): string } } };
  await sealModuleImagePreparation();
  assert.equal(loaded.default.PrismaClient.readSidecar(), 'approved');
  assert.throws(() => prepareFirstPartyExecutionImage(f.authorization), { code: 'MODULE_IMAGE_PREPARATION_CLOSED' });
  await disposeFirstPartyExecutionImages();
  assert.throws(() => assertFirstPartyExecutionImage(image), { code: 'MODULE_FIRST_PARTY_IMAGE_REQUIRED' });
  await assert.rejects(readFile(image.resolveFile('database/client/sidecar.json')), { code: 'ENOENT' });
  await disposeModuleImageLifetime();
});
