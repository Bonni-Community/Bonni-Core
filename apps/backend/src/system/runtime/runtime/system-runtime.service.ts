import { mergeRuntimeModuleItems } from "./runtime-module-items.js";
import { getSystemStatus } from "../../routes/control-api/system.service.js";
import {
  activateModulePackage,
  deactivateModulePackage,
  getModuleInstallPlan,
  installModulePackage,
  listModulePackages,
} from "../../../platform/module-manager/install/index.js";
import { listRegisteredModules } from "../../../platform/module-manager/loader/index.js";
import { listInstalledModules } from "../../../platform/module-manager/registry/index.js";
import { sanitizeModulePublicMetadata } from '../../../platform/module-manager/public-module-metadata.js';

async function safeCall<T>(label: string, fn: () => Promise<T> | T) {
  try {
    return { ok: true, label, value: sanitizeModulePublicMetadata(await fn()) };
  } catch (error) {
    return { ok: false, label, error: error instanceof Error ? error.message : String(error) };
  }
}

function asArray(value: any): any[] {
  return Array.isArray(value) ? value : [];
}

async function runtimeModuleSnapshot() {
  const packagesResult = await safeCall("module-manager.packages", () => listModulePackages());
  const runtimeResult = await safeCall("module-manager.runtime", () => listRegisteredModules());
  const installedResult = await safeCall("module-manager.installed", () => listInstalledModules());

  const packages = asArray((packagesResult as any).value);
  const runtime = asArray((runtimeResult as any).value);
  const installed = asArray((installedResult as any).value);

  const items = mergeRuntimeModuleItems(packages, installed, runtime);

  const counts = items.reduce((acc, item) => {
    acc.total += 1;
    acc.byKind[item.kind] = (acc.byKind[item.kind] || 0) + 1;
    if (item.installed) acc.installed += 1;
    if (item.enabled) acc.enabled += 1;
    return acc;
  }, { total: 0, installed: 0, enabled: 0, byKind: {} as Record<string, number> });

  return { items, counts, packagesResult, runtimeResult, installedResult };
}

export async function getSystemRuntimeStatus() {
  const [packages, runtime, installed] = await Promise.all([
    safeCall("module-manager.packages", () => listModulePackages()),
    safeCall("module-manager.runtime", () => listRegisteredModules()),
    safeCall("module-manager.installed", () => listInstalledModules()),
  ]);

  return {
    ok: true,
    system: getSystemStatus(),
    runtime: {
      canonicalApiBase: "/api/system",
      moduleApiBase: "/api/system/modules",
      aliases: ["/api/system"],
    },
    moduleManager: { packages, runtime, installed },
  };
}

export async function getSystemRuntimeModules() {
  const snapshot = await runtimeModuleSnapshot();
  return {
    ok: true,
    items: snapshot.items,
    modules: snapshot.items,
    counts: snapshot.counts,
    packages: snapshot.packagesResult,
    runtime: snapshot.runtimeResult,
    installed: snapshot.installedResult,
  };
}

export async function getSystemCompatibilityStatus() {
  return {
    ok: true,
    canonical: {
      system: "/api/system",
      modules: "/api/system/modules",
      runtimeModules: "/api/system/runtime/modules",
    },
    aliases: [],
  };
}

export async function getSystemRuntimeModuleDetails(key: string) {
  const snapshot = await runtimeModuleSnapshot();
  const item = snapshot.items.find((candidate) => candidate.key === key);

  if (!item) return { ok: false, error: "MODULE_NOT_FOUND", key };

  const [installPlan, lifecycle] = await Promise.all([
    safeCall("module-manager.install-plan", () => getModuleInstallPlan(key)),
    safeCall("module-manager.lifecycle", () => getSystemRuntimeModuleLifecycleStatus(key)),
  ]);

  return { ok: true, item, installPlan, lifecycle };
}

export async function getSystemRuntimeModuleInstallPlan(key: string) {
  return sanitizeModulePublicMetadata(await getModuleInstallPlan(key));
}

export async function applySystemRuntimeModuleInstallPlan(key: string) {
  return sanitizeModulePublicMetadata(await installModulePackage(key));
}

export async function activateSystemRuntimeModule(key: string) {
  return sanitizeModulePublicMetadata(await activateModulePackage(key));
}

export async function deactivateSystemRuntimeModule(key: string) {
  return sanitizeModulePublicMetadata(await deactivateModulePackage(key));
}

export async function getSystemRuntimeModuleLifecycleStatus(key: string) {
  return {
    ok: true,
    key,
    lifecycle: {
      install: "available",
      enable: "available",
      disable: "available",
      uninstall: "available",
      delete: "available",
    },
  };
}

export async function runSystemRuntimeModuleLifecycleAction(
  key: string,
  action: string,
  metadata?: Record<string, unknown>,
) {
  if (action === "install") return sanitizeModulePublicMetadata(await installModulePackage(key));
  if (action === "enable" || action === "activate") return sanitizeModulePublicMetadata(await activateModulePackage(key));
  if (action === "disable" || action === "deactivate") return sanitizeModulePublicMetadata(await deactivateModulePackage(key));

  return sanitizeModulePublicMetadata({
    ok: false,
    key,
    action,
    metadata,
    error: "UNSUPPORTED_MODULE_ACTION",
  });
}
