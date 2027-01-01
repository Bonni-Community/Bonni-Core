import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function productionFunctions(relativePath, names) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const functions = names.map(name => {
    const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node, `Production function ${name} is present`);
    return node.getText(tree).replace(/^export\s+/, '');
  });
  return ts.transpileModule(functions.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  }).outputText;
}

// Execute the production loader and cleanup normalizer. Replace only external
// module, database and staged-port boundaries; no Redis or user data is used.
async function fixture({ pdfFactoryFailure = false, networkFactoryFailure = false } = {}) {
  const loader = await productionFunctions('../src/platform/module-manager/loader/module-runtime.service.ts', ['firstPartyCleanup', 'loadModule']);
  const cleanup = await productionFunctions('../src/platform/module-manager/loader/dynamic-module-runtime.ts',
    ['onceRuntimeModuleCleanup', 'normalizeRuntimeModuleCleanup']);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bonni-loader-pdf-cleanup-'));
  const entryPath = path.join(dir, 'entry.mjs');
  await writeFile(entryPath, "export function registerModule() { throw Error('registration failed'); }\n");
  const manifest = { key: 'app.kontorapp', kind: 'app', name: 'Kontor', version: 'test',
    sourcePath: dir, backend: { entry: 'entry.mjs' }, dependsOn: [], metadata: {} };
  let release, reject, started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const gate = new Promise((resolve, fail) => { release = resolve; reject = fail; });
  const state = { disposed: [], errors: [], settled: false };
  const staged = name => ({ runtime: {}, activate() {}, dispose() { state.disposed.push(name); } });
  const firstPartyCleanupFailures = new Set();
  const bindings = {
    firstPartyCleanupFailures,
    frontendRevocations: new Map(), isolatedRuntimeKeys: new Set(), publishModuleFrontendState: () => () => {},
    assertRestoreBootAllowedSync() {}, authorizeModuleExecution: async () => ({ execution: 'first-party', packageRoot: dir, treeSha256: 'synthetic-only', files: [] }),
    prepareFirstPartyExecutionImage: async () => ({ packageRoot: dir, resolveFile: () => entryPath }),
    randomUUID, createHash, readFile, path, pathToFileURL,
    recordModuleDiagnostic() {}, logRuntimeError(error) { state.errors.push(error); },
    findModuleManifest: async () => manifest,
    resolveRuntimeModuleEntry: () => ({ entryPath, installPath: dir, backendEntry: 'entry.mjs' }),
    runtimeModuleIdentity: () => manifest,
    usesHubProducts: () => false, isCaptureNativeBridge: () => false,
    ensureAppDatabaseRuntime: async () => {}, resolveBonniProjectRoot: () => dir,
    getPrismaClient: () => ({}), syncInventoryProfileGrants: async () => {},
    hubProductsRegistry: { stage: () => staged('products') },
    hubTreeRegistry: { stage: () => staged('tree') },
    hubInventoryRegistry: { stage: () => staged('inventory') },
    createStagedModuleNetworkRequestRuntime: () => { if (networkFactoryFailure) throw Error('NETWORK_FACTORY_FAILED'); return staged('network'); },
    createModuleNetworkPolicyAuthorizer: () => ({}),
    createStagedModuleTwoFactorProviderRuntime: () => staged('two-factor'),
    createModulePdfJobs: () => {
      if (pdfFactoryFailure) throw Error('PDF_REDIS_URL_INVALID');
      return { runtime: {}, dispose() { state.disposed.push('pdf'); started(); return gate; } };
    },
    moduleDatabaseDomain: () => null,
    createModuleDatabaseRuntime: () => ({ client: {} }),
    withErasureWriteLock: work => work(),
    coreEventBus: {}, createModuleDataAdapterRuntime: () => ({}),
    createModuleServiceAccountRuntime: () => ({}), guardErasurePort: value => value,
    Router: () => ({}), coreLogger: { info() {}, log() {} },
  };
  const load = new Function(...Object.keys(bindings), `${cleanup}\n${loader}\nreturn loadModule;`)(...Object.values(bindings));
  const result = load({ ...manifest, enabled: true }, () => true).then(value => { state.settled = true; return value; });
  const waitStarted = () => Promise.race([startedPromise, result.then(value => { throw Error(`Loader settled before PDF cleanup: ${value.error || value.status}`); })]);
  return { state, firstPartyCleanupFailures, waitStarted, result, release, reject,
    async close() { release(); await result; await rm(dir, { recursive: true, force: true }); } };
}

test('failed module registration waits for pending PDF disposal and revokes other staged ports', async () => {
  const f = await fixture();
  try {
    await f.waitStarted();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.state.settled, false, 'The failed load cannot finish before PDF shutdown');
    assert.deepEqual(f.state.disposed.sort(), ['inventory', 'network', 'pdf', 'products', 'tree', 'two-factor']);
    f.release();
    const result = await f.result;
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'registration failed');
  } finally { await f.close(); }
});

test('failed PDF disposal is consumed by the registration error path without losing the original failure', async () => {
  const f = await fixture();
  try {
    await f.waitStarted();
    f.reject(Error('PDF_SHUTDOWN_FAILED'));
    const result = await f.result;
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'registration failed');
    assert.equal(f.state.errors.length, 1);
    assert.equal(f.state.errors[0].message, 'registration failed');
    assert.equal(f.firstPartyCleanupFailures.has('app.kontorapp'), true);
  } finally { await f.close(); }
});

test('PDF initialization failure still disposes every previously staged Core port', async () => {
  const f = await fixture({ pdfFactoryFailure: true });
  try {
    const result = await f.result;
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'PDF_REDIS_URL_INVALID');
    assert.deepEqual(f.state.disposed.sort(), ['inventory', 'network', 'products', 'tree', 'two-factor']);
  } finally { await f.close(); }
});

test('an early staged-port factory failure drains all already-created capabilities', async () => {
  const f = await fixture({ networkFactoryFailure: true });
  try {
    const result = await f.result;
    assert.equal(result.status, 'error'); assert.equal(result.error, 'NETWORK_FACTORY_FAILED');
    assert.deepEqual(f.state.disposed.sort(), ['inventory', 'products', 'tree']);
  } finally { await f.close(); }
});
