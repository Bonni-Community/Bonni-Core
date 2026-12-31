import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createIntegrityFixture, FIXTURE_CORE_VERSION } from './fixtures/core-integrity-fixture.ts';
import { createModuleExecutionAuthority, MODULE_EXECUTION_POLICY_FILE, type VerifiedModuleFile } from '../apps/backend/dist/platform/module-manager/security/module-execution-policy.js';
import type { ModuleManifestSummary, ModuleRpcContract } from '../apps/backend/dist/platform/module-manager/types.js';
import { verifyCoreIntegritySync } from '../apps/backend/src/system/integrity/core-integrity.ts';
import { loadModuleRpcContract } from '../apps/backend/dist/platform/module-manager/manifests/module-rpc-contract.js';

const helpers = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href) as {
  canonical(value: unknown): string; inventory(root: string): Promise<{ treeSha256: string; files: VerifiedModuleFile[] }>;
};
const helperSource = await readFile(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url));
async function fixture(t: TestContext, options: { firstParty?: boolean; external?: boolean; backend?: boolean; pin?: boolean; pinExternal?: boolean; separateRoot?: boolean; normalized?: boolean } = {}) {
  const f = await createIntegrityFixture(t), sourcePath = 'app/alpha', moduleRoot = options.separateRoot ? path.join(f.root, 'stable-modules') : f.root;
  const packageRoot = path.join(moduleRoot, sourcePath), release = generateKeyPairSync('ed25519'), module = generateKeyPairSync('ed25519');
  const manifest: ModuleManifestSummary = { key: 'app.alpha', kind: 'app', name: 'Synthetic fixture', version: '1.0.0', sourcePath,
    ...(options.backend === false ? {} : { backend: { entry: 'entry.mjs' } }),
    ...(options.normalized ? { frontend: { integration: 'iframe', transport: 'opaque-rpc-v1', rpcContract: 'rpc.json' }, prisma: { source: 'models.prisma' } } : {}), metadata: { database: { mode: 'none' },
      ...(options.external ? { externalRuntime: { contractVersion: 'bonni.external-addon/v1', routes: [], capabilities: [] } } : {}) } };
  const { sourcePath: ignored, ...rawManifest } = manifest;
  await mkdir(packageRoot, { recursive: true });
  await writeFile(path.join(packageRoot, 'module.manifest.json'), JSON.stringify(rawManifest));
  await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ version: '1.0.0', type: 'module' }));
  await writeFile(path.join(packageRoot, 'entry.mjs'), 'globalThis.__untrustedModuleSentinel = true; export const marker = true;\n');
  await writeFile(path.join(packageRoot, 'dependency.mjs'), 'export const content = "original";\n');
  await writeFile(path.join(packageRoot, 'index.html'), '<p>unchanged application</p>');
  if (options.normalized) {
    await writeFile(path.join(packageRoot, 'rpc.json'), JSON.stringify({ schemaVersion: 'bonni.module-rpc/v1', moduleId: manifest.key, basePath: '/api/apps/alpha', routes: [{ method: 'GET', path: '/health', body: 'none', responseType: 'json' }] }));
    await writeFile(path.join(packageRoot, 'models.prisma'), '// Synthetic schema, never applied.');
    manifest.frontend = { ...manifest.frontend, rpcContractPath: 'rpc.json',
      rpcContract: await loadModuleRpcContract({ packageRoot, contractPath: 'rpc.json', moduleId: manifest.key }) };
    manifest.prisma = { source: 'models.prisma', assembled: 'backend/prisma/domains/assembled/app/alpha' };
  }
  const tree = await helpers.inventory(packageRoot);
  const signed = { schema: 'bonni.standalone-app/v1', appId: 'ALPHA', directory: 'alpha', version: '1.0.0', channel: 'stable',
    minimumCoreVersion: FIXTURE_CORE_VERSION, releaseSequence: 1, createdAt: '2026-12-25T10:00:00.000Z',
    releaseNotes: 'Synthetic local fixture only.', files: tree.files, treeSha256: tree.treeSha256 };
  const packageManifest = { signed, signatures: [{ keyId: 'fixture-release', scope: 'RELEASE', signature: sign(null,
    Buffer.from('BONNI-STANDALONE-APP/v1\n' + helpers.canonical(signed)), release.privateKey).toString('base64') },
    { keyId: 'fixture-app', scope: 'APP:ALPHA', signature: sign(null, Buffer.from('BONNI-STANDALONE-APP/v1\n' + helpers.canonical(signed)), module.privateKey).toString('base64') }] };
  await f.write('apps/backend/scripts/apps/app-package.mjs', helperSource.toString());
  await f.write('apps/APP-INSTALL-TRUST.json', JSON.stringify({ schema: 'bonni.app-install-trust/v1', keys: [
    { keyId: 'fixture-release', scopes: ['RELEASE'], publicKey: release.publicKey.export({ type: 'spki', format: 'pem' }) },
    { keyId: 'fixture-app', scopes: ['APP:ALPHA'], publicKey: module.publicKey.export({ type: 'spki', format: 'pem' }) }] }));
  const policy = { schemaVersion: 'bonni.module-execution-policy/v1', firstPartySignerBindings: options.firstParty
    ? [{ moduleKey: manifest.key, releaseKeyId: 'fixture-release', moduleKeyId: 'fixture-app', scope: 'APP:ALPHA' }] : [],
    approvedBundlePins: options.pin ? [{ moduleKey: manifest.key, version: manifest.version, sourcePath,
      backendEntry: manifest.backend?.entry ?? null, treeSha256: tree.treeSha256, files: tree.files,
      execution: options.pinExternal ? 'external-isolated' : 'first-party' }] : [] };
  await f.write(MODULE_EXECUTION_POLICY_FILE, JSON.stringify(policy)); await f.seal();
  const stateRoot = path.join(f.root, 'runtime-state');
  const makeAuthority = () => createModuleExecutionAuthority({ root: f.root, moduleRoot, stateRoot, trustedCoreKeys: f.trustedKeys });
  const authority = await makeAuthority(), checked = { appRoot: packageRoot, packageManifest, moduleKey: manifest.key };
  const prepare = () => authority.prepareInstallation(checked, { destination: packageRoot, archiveSha256: 'a'.repeat(64) });
  return { ...f, moduleRoot, manifest, packageRoot, stateRoot, makeAuthority, authority, checked, prepare, policy, tree };
}
const code = (expected: string) => (error: unknown) => { assert.equal((error as { code?: string }).code, expected); return true; };

test('manifest claims and a registry identity cannot authorize backend or frontend code', async t => {
  const f = await fixture(t, { firstParty: true });
  await assert.rejects(f.authority.authorizeInstallation(f.manifest), code('MODULE_PROVENANCE_REQUIRED'));
  await assert.rejects(f.authority.authorizeInstallation({ ...f.manifest, metadata: { ...f.manifest.metadata, firstParty: true, verified: true } }), code('MODULE_PROVENANCE_REQUIRED'));
  assert.equal(Reflect.get(globalThis, '__untrustedModuleSentinel'), undefined);
});

test('an internally issued installation context admits the first activation and rollback revokes it', async t => {
  const f = await fixture(t, { firstParty: true }), transaction = await f.prepare();
  await assert.rejects(f.authority.authorizeInstallation(f.manifest), code('MODULE_PROVENANCE_REQUIRED'));
  const proof = await transaction.run(() => f.authority.authorizeInstallation(f.manifest));
  assert.equal(proof.execution, 'first-party'); assert.equal(proof.treeSha256, f.tree.treeSha256); assert.deepEqual(proof.files, f.tree.files);
  await transaction.rollback();
  await assert.rejects(transaction.run(() => f.authority.authorizeInstallation(f.manifest)), code('MODULE_INSTALLATION_CONTEXT_REVOKED'));
  await assert.rejects(f.authority.authorizeInstallation(f.manifest), code('MODULE_PROVENANCE_REQUIRED'));
});

test('the original envelope verifies every live dependency after restart with separate Core and module roots', async t => {
  const f = await fixture(t, { firstParty: true, separateRoot: true }), transaction = await f.prepare(); await transaction.commit();
  const restarted = await f.makeAuthority(), proof = await restarted.authorizeInstallation(f.manifest);
  assert.equal(proof.execution, 'first-party'); assert.equal(proof.packageRoot, f.packageRoot);
  const saved = JSON.parse(await readFile(path.join(f.stateRoot, 'module-provenance/app.alpha.json'), 'utf8'));
  assert.deepEqual(saved.packageManifest, f.checked.packageManifest); assert.equal(Reflect.get(globalThis, '__untrustedModuleSentinel'), undefined);
  await writeFile(path.join(f.packageRoot, 'dependency.mjs'), 'export const content = "modified";\n');
  await assert.rejects(restarted.authorizeInstallation(f.manifest), code('APP_PAYLOAD_CHANGED'));
});

test('publisher provenance alone grants only the external isolated class', async t => {
  const f = await fixture(t, { external: true }), transaction = await f.prepare();
  assert.equal((await transaction.run(() => f.authority.authorizeInstallation(f.manifest))).execution, 'external-isolated');
  await transaction.commit(); assert.equal((await f.authority.authorizeInstallation(f.manifest)).execution, 'external-isolated');
});

test('legacy external code without an isolated contract is rejected before install or import', async t => {
  const f = await fixture(t); await assert.rejects(f.prepare(), code('EXTERNAL_ADDON_CONTRACT_REQUIRED'));
  assert.equal(Reflect.get(globalThis, '__untrustedModuleSentinel'), undefined);
});

test('a signature alteration cannot issue an installation context', async t => {
  const f = await fixture(t, { firstParty: true }); f.checked.packageManifest.signatures[0]!.signature = Buffer.alloc(64).toString('base64');
  await assert.rejects(f.prepare(), code('APP_SIGNATURE_INVALID'));
});

test('installed version, source, backend entry and exact destination are bound', async t => {
  const f = await fixture(t, { firstParty: true }), transaction = await f.prepare(); await transaction.commit();
  const resolved = { installPath: f.manifest.sourcePath!, backendEntry: 'entry.mjs', entryPath: path.join(f.packageRoot, 'entry.mjs') };
  assert.equal((await f.authority.authorizeExecution(f.manifest, f.manifest, resolved)).execution, 'first-party');
  await assert.rejects(f.authority.authorizeExecution({ ...f.manifest, version: '0.9.0' }, f.manifest, resolved), code('MODULE_PROVENANCE_BINDING_INVALID'));
  await assert.rejects(f.authority.authorizeExecution(f.manifest, f.manifest, { ...resolved, backendEntry: 'dependency.mjs' }), code('MODULE_PROVENANCE_BINDING_INVALID'));
  await assert.rejects(f.authority.prepareInstallation(f.checked, { destination: path.join(f.moduleRoot, 'app/other'), archiveSha256: 'a'.repeat(64) }), code('MODULE_PROVENANCE_BINDING_INVALID'));
  await cp(f.packageRoot, path.join(f.moduleRoot, 'app/other'), { recursive: true });
  await assert.rejects(f.authority.authorizeInstallation({ ...f.manifest, sourcePath: 'app/other' }), code('MODULE_PROVENANCE_BINDING_INVALID'));
});

test('Core-approved bundle pins bind the full tree, including frontend-only modules', async t => {
  const f = await fixture(t, { pin: true, backend: false }); assert.equal((await f.authority.authorizeInstallation(f.manifest)).backendEntry, null);
  await writeFile(path.join(f.packageRoot, 'index.html'), '<script>changed</script>');
  await assert.rejects(f.authority.authorizeInstallation(f.manifest), code('MODULE_PROVENANCE_PAYLOAD_CHANGED'));
});

test('a Core-approved external pin still requires database-less isolated contracts', async t => {
  const unsafe = await fixture(t, { pin: true, pinExternal: true }); await assert.rejects(unsafe.authority.authorizeInstallation(unsafe.manifest), code('EXTERNAL_ADDON_CONTRACT_REQUIRED'));
  const safe = await fixture(t, { pin: true, pinExternal: true, external: true }); assert.equal((await safe.authority.authorizeInstallation(safe.manifest)).execution, 'external-isolated');
});

test('durable proof rollback restores previous bytes before old runtime activation', async t => {
  const f = await fixture(t, { firstParty: true }), first = await f.prepare(); await first.commit();
  const file = path.join(f.stateRoot, 'module-provenance/app.alpha.json'), previous = await readFile(file);
  const next = await f.prepare(); await next.commit(); await next.rollback(); assert.deepEqual(await readFile(file), previous);
  const forged = JSON.parse(previous.toString()); forged.packageManifest.signatures[0].signature = Buffer.alloc(64).toString('base64');
  await writeFile(file, JSON.stringify(forged)); await assert.rejects(f.authority.authorizeInstallation(f.manifest), code('APP_SIGNATURE_INVALID'));
});

test('privileged manifest fields cannot be substituted after authenticating the same code tree', async t => {
  const f = await fixture(t, { pin: true });
  for (const changed of [{ frontend: { entry: 'evil.html' } }, { prisma: { source: 'evil.prisma' } }, { permissions: ['SYSTEM_ADMIN'] }, { installation: { autoInstall: true } }])
    await assert.rejects(f.authority.authorizeInstallation({ ...f.manifest, ...changed }), code('MODULE_PROVENANCE_MANIFEST_CHANGED'));
});

test('Core integrity requires the policy and authority rejects subsequent policy changes', async t => {
  const f = await fixture(t, { pin: true }); await writeFile(path.join(f.root, MODULE_EXECUTION_POLICY_FILE), JSON.stringify(f.policy) + '\n');
  await assert.rejects(f.authority.authorizeInstallation(f.manifest), code('MODULE_EXECUTION_POLICY_CHANGED'));
  assert.throws(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), /INTEGRITY_/);
  await rm(path.join(f.root, MODULE_EXECUTION_POLICY_FILE)); assert.throws(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), /INTEGRITY_/);
});

test('discovery-normalized RPC documents and default Prisma assembly bind to their signed source files', async t => {
  const f = await fixture(t, { pin: true, normalized: true });
  assert.equal((await f.authority.authorizeInstallation(f.manifest)).execution, 'first-party');
  const contract = f.manifest.frontend!.rpcContract as ModuleRpcContract;
  const frontend = { ...f.manifest.frontend!, rpcContract: { ...contract, basePath: '/api/other' } };
  await assert.rejects(f.authority.authorizeInstallation({ ...f.manifest, frontend }), code('MODULE_PROVENANCE_MANIFEST_CHANGED'));
});

test('staging rechecks source files and cannot be inherited by a different Core authority instance', async t => {
  const f = await fixture(t, { firstParty: true }), transaction = await f.prepare(), other = await f.makeAuthority();
  await transaction.run(async () => {
    assert.equal((await f.authority.authorizeStagedInstallation(f.checked)).execution, 'first-party');
    await assert.rejects(other.authorizeStagedInstallation(f.checked), code('MODULE_INSTALLATION_CONTEXT_REQUIRED'));
    await writeFile(path.join(f.packageRoot, 'dependency.mjs'), 'changed before database client preparation');
    await assert.rejects(f.authority.authorizeStagedInstallation(f.checked), code('APP_PAYLOAD_CHANGED'));
  });
  await transaction.rollback();
});
