import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Invoke the actual activation function with deterministic boundary failures;
// package authority and OS isolation have separate real integration proofs.
async function activationFixture(mode: 'throw' | 'status', drainFails: boolean) {
  const file = '../apps/backend/src/platform/module-manager/install/module-install.service.ts';
  const source = await readFile(new URL(file, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const node = tree.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === 'activateModulePackageInternal');
  assert.ok(node);
  const body = ts.transpileModule(node.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText;
  const transitions: string[] = []; let status = 'disabled', drains = 0;
  const manifest = { key: 'addon.synthetic', backend: { entry: 'backend/entry.mjs' } };
  const bindings = {
    findInstalledModule: async () => ({ ...manifest, installed: true, enabled: false }),
    findModuleManifest: async () => manifest,
    installationExecution: async () => ({ execution: 'first-party' }),
    executionFailure: () => 'SYNTHETIC_LOAD_FAILURE',
    listInstalledModulesStrict: async () => [], listModuleManifests: async () => [],
    planWithHub: () => ({ ok: true, automaticHub: false }), ensureHub: async () => true,
    evaluateModuleCompatibility: () => ({ ok: true }),
    syncInstalledModuleFromManifest: async () => undefined, assembleModulePrisma: async () => null,
    installModuleLegalPayload: async () => null,
    updateInstalledModuleStatus: async (_key: string, value: string) => {
      transitions.push(value); status = value; return { ...manifest, status: value };
    },
    refreshRuntimeModule: async () => {
      if (mode === 'throw') throw new Error('SYNTHETIC_LOAD_FAILURE');
      return { status: 'error', error: 'SYNTHETIC_LOAD_FAILURE' };
    },
    isRuntimeActivationReady: (_entry: string, state: string) => state === 'loaded',
    deactivateRuntimeModule: async () => {
      assert.equal(status, 'disabled', 'durable activation gate must close before a possibly failing drain');
      drains++; if (drainFails) throw new Error('SYNTHETIC_DRAIN_UNCONFIRMED');
    },
  };
  const invoke = new Function(...Object.keys(bindings), body + '\nreturn activateModulePackageInternal;')(...Object.values(bindings)) as
    (key: string) => Promise<{ ok: boolean; error: string }>;
  return { invoke: () => invoke(manifest.key), transitions, status: () => status, drains: () => drains };
}

for (const mode of ['throw', 'status'] as const) for (const drainFails of [false, true]) {
  test(`activation closes the registry after ${mode} failure, including drain failure=${drainFails}`, async () => {
    const f = await activationFixture(mode, drainFails);
    if (drainFails) await assert.rejects(f.invoke(), /SYNTHETIC_DRAIN_UNCONFIRMED/);
    else { const result = await f.invoke(); assert.equal(result.ok, false); assert.equal(result.error, 'MODULE_RUNTIME_LOAD_FAILED'); }
    assert.deepEqual(f.transitions, ['enabled', 'disabled']); assert.equal(f.status(), 'disabled'); assert.equal(f.drains(), 1);
  });
}
