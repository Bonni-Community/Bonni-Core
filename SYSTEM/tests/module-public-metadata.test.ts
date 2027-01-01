import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { sanitizeModulePublicMetadata } from '../apps/backend/dist/platform/module-manager/public-module-metadata.js';
import { publishModuleFrontendState } from '../apps/backend/dist/platform/module-manager/external-runtime/frontend-state.js';
import type { ModuleManifestSummary } from '../apps/backend/dist/platform/module-manager/types.js';

const manifest = (key = 'addon.metadata-test'): ModuleManifestSummary => ({ key, kind: 'addon', name: 'Synthetic catalog package',
  version: '1.0.0', sourcePath: 'addons/metadata-test', frontend: { integration: 'iframe', runtimeEntry: '/unverified/index.html', route: '/synthetic' } });
const publish = (value: ModuleManifestSummary) => publishModuleFrontendState({ key: value.key, version: value.version,
  sourcePath: value.sourcePath!, execution: 'first-party' });

test('installed/enabled/discovered metadata never makes an unpublished frontend executable', () => {
  const raw = manifest(), installed = { ...raw, installed: true, enabled: true, frontendEntry: raw.frontend!.runtimeEntry,
    manifest: structuredClone(raw), manifestJson: structuredClone(raw) };
  const output = sanitizeModulePublicMetadata({ packages: [{ ...raw, installation: installed }], modules: [installed], manifests: [raw] });
  assert.equal(output.packages[0]!.frontend, null); assert.equal(output.packages[0]!.installation.frontendEntry, null);
  assert.equal(output.modules[0]!.frontend, null); assert.equal(output.modules[0]!.frontendEntry, null);
  assert.equal(output.modules[0]!.manifest.frontend, null); assert.equal(output.modules[0]!.manifestJson.frontend, null);
  assert.equal(output.manifests[0]!.frontend, null); assert.equal(output.modules[0]!.installed, true); assert.equal(output.modules[0]!.enabled, true);
  assert.equal(raw.frontend!.runtimeEntry, '/unverified/index.html', 'internal manifests must remain unmodified');
});

test('unchanged frontend consumers cannot open unpublished packages or shell contributions', async () => {
  const { featureModuleRuntimeEntry, featureModuleFrontend } = await import(new URL('../apps/frontend/src/system/feature-modules/featureModuleApi.js', import.meta.url).href);
  const { getShellAddonForSlot } = await import(new URL('../apps/frontend/src/system/addons/shellAddonUtils.js', import.meta.url).href);
  const raw = { ...manifest('addon.metadata-ui-consumer'), installed: true, enabled: true,
    metadata: { shellContribution: { slot: 'synthetic-slot' } } };
  const unverified = sanitizeModulePublicMetadata(raw);
  assert.equal(featureModuleRuntimeEntry(unverified), ''); assert.deepEqual(featureModuleFrontend(unverified), {});
  assert.equal(getShellAddonForSlot([unverified], 'synthetic-slot'), null);
  const revoke = publish(raw);
  try {
    const verified = sanitizeModulePublicMetadata(raw);
    assert.equal(featureModuleRuntimeEntry(verified), raw.frontend!.runtimeEntry);
    assert.deepEqual(getShellAddonForSlot([verified], 'synthetic-slot'), raw);
  } finally { revoke(); }
});

test('verified first-party catalog fields and public response structure remain unchanged', () => {
  const value = manifest('app.metadata-first-party'), revoke = publish(value);
  const payload = { ok: true, items: [{ ...value, installed: true, enabled: true, installedAt: new Date('2026-12-25T10:00:00Z'),
    frontendEntry: value.frontend!.runtimeEntry, manifest: structuredClone(value), manifestJson: structuredClone(value) }], counts: { total: 1, enabled: 1 } };
  try { assert.deepEqual(sanitizeModulePublicMetadata(payload), payload); } finally { revoke(); }
});

test('key, version and source path mismatches each withhold every frontend representation', () => {
  const value = manifest('app.metadata-binding'), revoke = publish(value);
  try {
    for (const mismatch of [{ key: 'app.metadata-other' }, { version: '2.0.0' }, { sourcePath: 'apps/foreign-copy' }, { sourcePath: null }]) {
      const stale = { ...value, ...mismatch, installed: true, enabled: true, frontendEntry: '/stale.js', manifestJson: value };
      const result = sanitizeModulePublicMetadata(stale);
      assert.equal(result.frontend, null); assert.equal(result.frontendEntry, null); assert.equal(result.manifestJson.frontend, null);
    }
  } finally { revoke(); }
});

test('a nested approved manifest cannot lend its authority to a foreign catalog row', () => {
  const approved = manifest('app.metadata-approved'), revoke = publish(approved);
  try {
    const result = sanitizeModulePublicMetadata({ ...manifest('addon.metadata-foreign'), frontendEntry: '/foreign.js', manifest: approved, manifestJson: approved });
    assert.equal(result.frontend, null); assert.equal(result.frontendEntry, null);
    assert.equal(result.manifest.frontend, null); assert.equal(result.manifestJson.frontend, null);
  } finally { revoke(); }
});

test('revocation and a newer published generation immediately close stale API metadata', () => {
  const first = manifest('app.metadata-generation'), revokeFirst = publish(first);
  assert.deepEqual(sanitizeModulePublicMetadata(first).frontend, first.frontend); revokeFirst();
  assert.equal(sanitizeModulePublicMetadata(first).frontend, null);
  const second = { ...first, version: '2.0.0' }, revokeSecond = publish(second);
  try { revokeFirst(); assert.deepEqual(sanitizeModulePublicMetadata(second).frontend, second.frontend); assert.equal(sanitizeModulePublicMetadata(first).frontend, null); }
  finally { revokeSecond(); }
});

async function externalFixture() {
  const snapshotRoot = await mkdtemp(path.join(tmpdir(), 'bonni-metadata-external-')); await chmod(snapshotRoot, 0o500);
  const value: ModuleManifestSummary = { ...manifest('addon.metadata-external'), frontend: {
    integration: 'iframe', transport: 'opaque-rpc-v1', publicRoot: 'frontend/dist', runtimeEntry: '/feature-modules/addon-metadata-external/index.html?v=1.0.0',
    rpcContract: { schemaVersion: 'bonni.module-rpc/v1', moduleId: 'addon.metadata-external', basePath: '/api/addons/metadata-external',
      routes: [{ method: 'GET', path: '/ping', body: 'none', responseType: 'json' }] },
  }, metadata: { externalRuntime: { contractVersion: 'bonni.external-addon/v1', routes: [{ method: 'GET', path: '/ping', body: 'none', response: 'json' }] } } };
  const revoke = publishModuleFrontendState({ key: value.key, version: value.version, sourcePath: value.sourcePath!, execution: 'external-isolated', snapshotRoot });
  return { value, close: async () => { revoke(); await chmod(snapshotRoot, 0o700); await rm(snapshotRoot, { recursive: true, force: true }); } };
}
test('approved external metadata exports only its canonical opaque iframe frontend and aliases', async () => {
  const f = await externalFixture();
  try {
    const result = sanitizeModulePublicMetadata({ ...f.value, frontendEntry: '/unreviewed.js', runtimeEntry: '/unreviewed.js', transport: 'legacy', manifestJson: f.value });
    assert.equal(result.frontend!.integration, 'iframe'); assert.equal(result.frontend!.transport, 'opaque-rpc-v1');
    assert.equal(result.frontend!.runtimeEntry, '/feature-modules/addon-metadata-external/index.html');
    assert.equal(result.frontendEntry, result.frontend!.runtimeEntry); assert.equal(result.runtimeEntry, result.frontend!.runtimeEntry);
    assert.equal(result.transport, 'opaque-rpc-v1'); assert.equal(result.manifestJson.frontend!.runtimeEntry, result.frontend!.runtimeEntry);
  } finally { await f.close(); }
});

test('published external identity still cannot expose legacy token transport or privileged frontend declarations', async () => {
  const f = await externalFixture();
  try {
    for (const frontend of [{ ...f.value.frontend!, integration: 'module' as const }, { ...f.value.frontend!, transport: undefined },
      { ...f.value.frontend!, publicEntry: '/public-token-host' }, { ...f.value.frontend!, localProcessing: true },
      { ...f.value.frontend!, sandboxCapabilities: ['popups' as const] }]) {
      const result = sanitizeModulePublicMetadata({ ...f.value, frontend, frontendEntry: '/unsafe.js' });
      assert.equal(result.frontend, null); assert.equal(result.frontendEntry, null);
    }
  } finally { await f.close(); }
});

test('malformed manifest strings, null-prototype records and prototype keys cannot leak execution metadata', () => {
  const raw = Object.assign(Object.create(null), manifest('addon.metadata-null-prototype')) as ModuleManifestSummary;
  assert.equal(sanitizeModulePublicMetadata(raw).frontend, null);
  const result = sanitizeModulePublicMetadata({ ...manifest(), manifestJson: JSON.stringify(manifest()), frontendEntry: '/unsafe.js' });
  assert.equal(result.manifestJson, null); assert.equal(result.frontendEntry, null);
  const special = JSON.parse('{"__proto__":{"frontend":{"runtimeEntry":"/unsafe.js"}},"safe":true}') as Record<string, unknown>;
  const clean = sanitizeModulePublicMetadata(special);
  assert.equal(Object.getPrototypeOf(clean), Object.prototype); assert.equal(Object.hasOwn(clean, '__proto__'), true);
});

test('every module HTTP serializer invokes the shared public metadata gate', async () => {
  const text = await readFile(new URL('../apps/backend/src/platform/module-manager/routes/modules.routes.ts', import.meta.url), 'utf8');
  const source = ts.createSourceFile('modules.routes.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const gated = new Set<string>(); let responses = 0;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)
      && node.initializer.expression.getText(source) === 'sanitizeModulePublicMetadata') gated.add(node.name.text);
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'res.json') {
      responses++; const value = node.arguments[0]; assert.ok(value);
      if (ts.isCallExpression(value)) assert.equal(value.expression.getText(source), 'sanitizeModulePublicMetadata');
      else { assert.ok(ts.isObjectLiteralExpression(value)); for (const property of value.properties) {
        if (ts.isShorthandPropertyAssignment(property)) assert.ok(gated.has(property.name.text));
        else if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer)) assert.ok(gated.has(property.initializer.text));
        else assert.equal(property.name?.getText(source), 'ok');
      } }
    }
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(responses > 0);
});
