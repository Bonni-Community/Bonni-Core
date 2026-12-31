import {sharedInventoryRemovalBlock} from "../../../core/hub/shared-inventory-removal.js";
import { createModuleLifecycleQueue, usesHubProducts } from "../../../core/hub/hub-installation-policy.js";
import { evaluateModuleCompatibility } from "../compatibility/index.js";
import { findModuleManifest, listModuleManifests, validateModuleManifest } from "../manifests/index.js";
import {
  findInstalledModule,
  listInstalledModulesStrict,
  syncInstalledModuleFromManifest,
  updateInstalledModuleStatus,
  upsertInstalledModuleFromManifest,
} from "../registry/index.js";
import { assembleModulePrisma } from "./prisma-assembly.service.js";
import { deactivateRuntimeModule, refreshRuntimeModule } from "../loader/index.js";
import { isRuntimeActivationReady } from "./runtime-activation-policy.js";
import { installModuleLegalPayload } from "./module-legal-storage.service.js";
import { authorizeModuleInstallation } from '../security/module-execution-policy.js';
import { assertExternalAddonDeclaration } from '../external-runtime/module-runtime.js';
import { resolveBonniProjectRoot } from '../project-root.js';

import type { ModuleManifestSummary, InstalledModuleSummary } from "../types.js";
import path from 'node:path';
import { env } from '../../../core/config/config.js';
import { createFinanceReceiverUpgradeGate, type FinanceUpgradeBinding } from '../../../../scripts/setup/finance-receiver-upgrade.mjs';

export function planWithHub(manifest: ModuleManifestSummary, installedModules: InstalledModuleSummary[],
    manifests: ModuleManifestSummary[], requireDependenciesEnabled = false) {
  const options = { installedModules, manifests, requireDependenciesEnabled };
  const actual = evaluateModuleCompatibility(manifest, options);
  const dependency = actual.dependencies.find(item => item.key === "addon.hub");
  if (!dependency || !usesHubProducts(manifest)) return { ...actual, automaticHub: false };
  const hub = manifests.find(m => m.key === "addon.hub" && m.kind === "addon");
  if (!hub || !hub.dependsOn?.includes("core.hub-inventory-provider") ||
      hub.installation?.installable === false || !validateModuleManifest(hub).ok ||
      !evaluateModuleCompatibility(hub, { installedModules, manifests, requireDependenciesEnabled:true }).ok) {
    return { ...actual, ok:false, automaticHub:false,
      reasons:[...actual.reasons, "Ein kompatibles Hub-Paket für das gemeinsame Lager fehlt."] };
  }
  if (dependency.enabled) return { ...actual, automaticHub:false };
  // Evaluate the complete plan, retaining all unrelated compatibility rules.
  // The actual install/activation must still re-read and check the real registry.
  const projected: InstalledModuleSummary = {
    key:hub.key, kind:hub.kind, name:hub.name, label:hub.name, version:hub.version,
    installed:true, enabled:true, status:"enabled", manifestJson:hub,
  };
  const predicted = evaluateModuleCompatibility(manifest, {
    ...options, installedModules:[...installedModules.filter(row=>row.key !== hub.key), projected],
  });
  return predicted.ok ? { ...predicted, automaticHub:true, dependencies:actual.dependencies }
    : { ...actual, automaticHub:false };
}

// Runs inside the lifecycle queue. Re-entering its public methods would deadlock.
async function ensureHub(): Promise<boolean> {
  const current = await findInstalledModule("addon.hub");
  if (current?.installed && current.enabled) return true;
  if (!current?.installed && !(await installModulePackageInternal("addon.hub")).ok) return false;
  return (await activateModulePackageInternal("addon.hub")).ok;
}

export async function prepareHubOnUpgrade(key: string) {
  return moduleLifecycle(async () => {
    const plan = await getModuleInstallPlan(key);
    return !!plan.activationCompatibility?.automaticHub && await ensureHub();
  });
}

function executionFailure(error: unknown): string {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,100}$/.test(code) ? code : 'MODULE_EXECUTION_AUTHORIZATION_FAILED';
}
async function installationExecution(manifest: ModuleManifestSummary) {
  const approval = await authorizeModuleInstallation(manifest, resolveBonniProjectRoot());
  if (approval.execution === 'external-isolated') assertExternalAddonDeclaration(manifest);
  return approval;
}

export async function getModuleInstallPlan(key: string) {
  const [manifest, installed, installedModules, manifests] = await Promise.all([
    findModuleManifest(key),
    findInstalledModule(key),
    listInstalledModulesStrict(),
    listModuleManifests(),
  ]);
  const validation = manifest ? validateModuleManifest(manifest) : { ok: false, errors: ["Manifest nicht gefunden."] };
  const compatibility = manifest
    ? planWithHub(manifest, installedModules, manifests)
    : null;
  const activationCompatibility = manifest
    ? planWithHub(manifest, installedModules, manifests, true)
    : null;
  const removalBlock = await sharedInventoryRemovalBlock(key, installedModules, manifests);
  const canInstall = Boolean(manifest && validation.ok && compatibility?.ok && manifest.installation?.installable !== false);

  let executionPolicy: { ok: boolean; execution?: string; error?: string } = { ok: false, error: 'MODULE_MANIFEST_NOT_FOUND' };
  if (manifest && validation.ok) {
    try { executionPolicy = { ok: true, execution: (await installationExecution(manifest)).execution }; }
    catch (error) { executionPolicy = { ok: false, error: executionFailure(error) }; }
  }

  return {
    ok: Boolean(manifest),
    key,
    available: Boolean(manifest),
    installed: Boolean(installed),
    manifest,
    current: installed,
    validation,
    compatibility,
    activationCompatibility,
    executionPolicy,
    blockedReasons: [
      ...validation.errors,
      ...(compatibility?.reasons || []),
      ...(manifest?.installation?.installable === false ? ["Dieses Paket ist nicht installierbar."] : []),
      ...(!executionPolicy.ok ? ['Die verifizierte Ausführungsfreigabe dieses Pakets fehlt: ' + executionPolicy.error] : []),
    ],
    removalBlock,
    actions: {
      install: canInstall && executionPolicy.ok,
      activate: Boolean(installed && !installed.enabled && activationCompatibility?.ok && executionPolicy.ok),
      deactivate: Boolean(installed && installed.enabled && !removalBlock),
      uninstall: Boolean(installed && !removalBlock),
      delete: Boolean(installed && !removalBlock),
    },
  };
}

async function installModulePackageInternal(key: string) {
  const manifest = await findModuleManifest(key);
  if (!manifest) {
    return { ok: false, error: "MODULE_MANIFEST_NOT_FOUND", key };
  }

  const validation = validateModuleManifest(manifest);
  if (!validation.ok) {
    return { ok: false, error: "MODULE_MANIFEST_INVALID", key, validation };
  }

  if (manifest.installation?.installable === false) {
    return { ok: false, error: "MODULE_NOT_INSTALLABLE", key };
  }

  let execution: Awaited<ReturnType<typeof installationExecution>>;
  try { execution = await installationExecution(manifest); }
  catch (error) { return { ok: false, error: executionFailure(error), key }; }

  const [installedModules, manifests] = await Promise.all([
    listInstalledModulesStrict(),
    listModuleManifests(),
  ]);
  const plan = planWithHub(manifest, installedModules, manifests);
  if (!plan.ok) return { ok:false, error:"MODULE_INCOMPATIBLE", key, compatibility:plan };
  if (plan.automaticHub && !(await ensureHub())) return { ok:false, error:"HUB_UNAVAILABLE", key };
  const compatibility = evaluateModuleCompatibility(manifest, {
    installedModules: plan.automaticHub ? await listInstalledModulesStrict() : installedModules, manifests,
  });
  if (!compatibility.ok) {
    return { ok: false, error: "MODULE_INCOMPATIBLE", key, compatibility };
  }

  const prismaAssembly = execution.execution === 'first-party' ? await assembleModulePrisma(manifest) : null;
  const legalPayload = await installModuleLegalPayload(manifest);
  const module = await upsertInstalledModuleFromManifest(manifest, manifest.sourcePath);
  return { ok: true, module, prismaAssembly, legalPayload, compatibility };
}

async function activateModulePackageInternal(key: string) {
  const module = await findInstalledModule(key);
  if (!module) return { ok: false, error: "MODULE_NOT_INSTALLED", key };

  const manifest = await findModuleManifest(key);
  if (!manifest) return { ok: false, error: "MODULE_MANIFEST_NOT_FOUND", key };

  let execution: Awaited<ReturnType<typeof installationExecution>>;
  try { execution = await installationExecution(manifest); }
  catch (error) { return { ok: false, error: executionFailure(error), key }; }

  const [installedModules, manifests] = await Promise.all([
    listInstalledModulesStrict(),
    listModuleManifests(),
  ]);
  const plan = planWithHub(manifest, installedModules, manifests, true);
  if (!plan.ok) return { ok:false, error:"MODULE_INCOMPATIBLE", key, compatibility:plan };
  if (plan.automaticHub && !(await ensureHub())) return { ok:false, error:"HUB_UNAVAILABLE", key };
  const compatibility = evaluateModuleCompatibility(manifest, {
    installedModules: plan.automaticHub ? await listInstalledModulesStrict() : installedModules,
    manifests,
    requireDependenciesEnabled: true,
  });
  if (!compatibility.ok) {
    return { ok: false, error: "MODULE_INCOMPATIBLE", key, compatibility };
  }
  await syncInstalledModuleFromManifest(manifest, manifest.sourcePath);
  const prismaAssembly = execution.execution === 'first-party' ? await assembleModulePrisma(manifest) : null;
  const legalPayload = await installModuleLegalPayload(manifest);

  const enabledModule = await updateInstalledModuleStatus(key, "enabled");
  let runtime: Awaited<ReturnType<typeof refreshRuntimeModule>>;
  try { runtime = await refreshRuntimeModule(enabledModule); }
  catch (error) {
    // Close the durable gate even when a load throws before returning a status.
    // An unconfirmed drain must never leave the registry claiming ENABLED.
    const rolledBackModule = await updateInstalledModuleStatus(key, "disabled");
    await deactivateRuntimeModule(key);
    return { ok: false, error: 'MODULE_RUNTIME_LOAD_FAILED', key, module: rolledBackModule,
      cause: executionFailure(error), prismaAssembly, legalPayload, compatibility };
  }
  const expectedBackendEntry = manifest.backend?.entry || enabledModule.backendEntry;
  if (!isRuntimeActivationReady(expectedBackendEntry, runtime.status)) {
    const rolledBackModule = await updateInstalledModuleStatus(key, "disabled");
    await deactivateRuntimeModule(key);
    return {
      ok: false,
      error: "MODULE_RUNTIME_LOAD_FAILED",
      message: `Modul konnte nicht gestartet werden: ${runtime.error || "unbekannter Laufzeitfehler"}`,
      module: rolledBackModule,
      runtime,
      prismaAssembly,
      legalPayload,
      compatibility,
    };
  }

  return { ok: true, module: enabledModule, runtime, prismaAssembly, legalPayload, compatibility };
}

async function deactivateModulePackageInternal(key: string) {
  const [installedModules, manifests] = await Promise.all([listInstalledModulesStrict(), listModuleManifests()]);
  const removalBlock = await sharedInventoryRemovalBlock(key, installedModules, manifests);
  if (removalBlock) return removalBlock;
  const module = await findInstalledModule(key);
  if (!module) return { ok: false, error: "MODULE_NOT_INSTALLED", key };
  const disabledModule = await updateInstalledModuleStatus(key, "disabled");
  await deactivateRuntimeModule(key);
  return { ok: true, module: disabledModule };
}

async function uninstallModulePackageInternal(key: string) {
  const [installedModules, manifests] = await Promise.all([listInstalledModulesStrict(), listModuleManifests()]);
  const removalBlock = await sharedInventoryRemovalBlock(key, installedModules, manifests);
  if (removalBlock) return removalBlock;
  const module = await findInstalledModule(key);
  if (!module) return { ok: false, error: "MODULE_NOT_INSTALLED", key };
  const uninstalledModule = await updateInstalledModuleStatus(key, "uninstalled");
  await deactivateRuntimeModule(key);
  return { ok: true, module: uninstalledModule };
}

async function deleteModulePackageInternal(key: string) {
  const removalBlock = await sharedInventoryRemovalBlock(key, await listInstalledModulesStrict(), await listModuleManifests());
  if (removalBlock) return removalBlock;
  const module = await findInstalledModule(key);
  if (!module) return { ok: false, error: "MODULE_NOT_INSTALLED", key };
  const deletedModule = await updateInstalledModuleStatus(key, "deleted");
  await deactivateRuntimeModule(key);
  return { ok: true, module: deletedModule };
}

const REPLACED_PACKAGE_KEYS = new Map([
  ["app.vereinsapp", "app.kontorapp"],
]);

function isReplacedPackage(key: string, manifestKeys: Set<string>) {
  const replacement = REPLACED_PACKAGE_KEYS.get(key);
  return Boolean(replacement && manifestKeys.has(replacement));
}

export function mergeModulePackages(manifests: any[], installed: any[]) {
  const allManifestKeys = new Set(manifests.map((manifest) => manifest.key));
  const visibleManifests = manifests.filter((manifest) => !isReplacedPackage(manifest.key, allManifestKeys));

  const installedByKey = new Map(installed.map((module) => [module.key, module]));
  const discovered = visibleManifests.map((manifest) => {
    const installation = installedByKey.get(manifest.key) as any;
    const compatibility = planWithHub(manifest, installed, visibleManifests);
    return {
      ...manifest,
      installation: installation || manifest.installation || null,
      installationPolicy: manifest.installation || null,
      installed: Boolean(installation?.installed),
      enabled: Boolean(installation?.enabled),
      status: installation?.status || "discovered",
      compatibility,
      compatible: compatibility.ok,
    };
  });

  const manifestKeys = new Set(visibleManifests.map((manifest) => manifest.key));
  const installedOnly = installed
    .filter((module) => !manifestKeys.has(module.key))
    .filter((module) => module.installed)
    .filter((module) => !isReplacedPackage(module.key, allManifestKeys))
    .map((module) => ({
      ...module,
      compatibility: {
        ok: false,
        key: module.key,
        reasons: ["Installiertes Paket besitzt kein auffindbares Manifest."],
      },
      compatible: false,
    }));

  return [...discovered, ...installedOnly];
}

export async function listModulePackages() {
  const [manifests, installed] = await Promise.all([
    listModuleManifests(),
    listInstalledModulesStrict(),
  ]);
  return mergeModulePackages(manifests, installed);
}

const moduleLifecycle = createModuleLifecycleQueue();
/** Closing admission is synchronous; every previously admitted mutation settles before this resolves. */
export const stopModuleLifecycle = () => moduleLifecycle.seal();
const financeUpgrade = createFinanceReceiverUpgradeGate({
  file: path.join(env.BONNI_RUNTIME_STATE_ROOT, 'system', 'finance-receiver-upgrade.json'),
  listModules: listInstalledModulesStrict,
  setStatus: updateInstalledModuleStatus,
  deactivate: deactivateRuntimeModule,
  activate: activateModulePackageInternal,
});
const lifecycleMutation = <T>(key: string, operation: () => Promise<T>) => moduleLifecycle(async () => {
  await financeUpgrade.assertMutable(key);
  return operation();
});
export const installModulePackage = (key: string) => lifecycleMutation(key, () => installModulePackageInternal(key));
export const activateModulePackage = (key: string) => lifecycleMutation(key, () => activateModulePackageInternal(key));
export const deactivateModulePackage = (key: string) => lifecycleMutation(key, () => deactivateModulePackageInternal(key));
export const uninstallModulePackage = (key: string) => lifecycleMutation(key, () => uninstallModulePackageInternal(key));
export const deleteModulePackage = (key: string) => lifecycleMutation(key, () => deleteModulePackageInternal(key));
// Internal process-bound supervisor capability, deliberately absent from HTTP
// routes and the public module-manager barrel.
export const recoverFinanceReceiverUpgrade = () => moduleLifecycle(() => financeUpgrade.recover());
export const prepareFinanceReceiverUpgrade = (binding: FinanceUpgradeBinding) => moduleLifecycle(() => financeUpgrade.prepare(binding));
export const releaseFinanceReceiverUpgrade = (binding: FinanceUpgradeBinding) => moduleLifecycle(() => financeUpgrade.release(binding));
