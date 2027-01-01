import { publicContractIssues } from "./public-contract.js";
import { isDeepStrictEqual } from "node:util";
import { checkCoreInterfaces, reviewedCurrentBuildCoreProfile } from "./core-module-api.js";
import { gourmetCompatibilityIssues } from "./gourmet-compatibility.js";
import { hubInstallationPolicy, usesHubProducts } from "../../../core/hub/hub-installation-policy.js";
import { getSystemRuntimeConfig } from "../../../system/runtime/runtime.config.js";
import { listModuleManifests } from "../manifests/index.js";
import { listInstalledModules, listInstalledModulesStrict } from "../registry/index.js";
import type { InstalledModuleSummary, ModuleManifestSummary } from "../types.js";
import {
  compareModuleVersions,
  isValidModuleVersion,
  validateCoreVersionCompatibility,
  type VersionComparison,
} from "./module-version.js";

export type { VersionComparison } from "./module-version.js";

export type ModuleDependencyStatus = {
  key: string;
  source: "core" | "module" | "capability" | "missing";
  installed: boolean;
  enabled: boolean;
  satisfied: boolean;
  providerKey?: string;
};

export type ModuleCompatibilityResult = {
  ok: boolean;
  key: string;
  coreVersion: string;
  minimumCoreVersion: string | null;
  maximumCoreVersion: string | null;
  compatibilityProfile: string | null;
  coreVersionDeclared: boolean;
  coreVersionCompatible: boolean;
  dependenciesCompatible: boolean;
  dependencies: ModuleDependencyStatus[];
  reasons: string[];
};

const CORE_CAPABILITIES = new Set([
  "core.auth",
  "core.hub-products",
  "core.hub-tree",
  "core.hub-tree-provider",
  "core.hub-inventory",
  "core.hub-inventory-management",
  "core.hub-inventory-provider",
  "core.hub-provider",
  "core.permissions",
  "core.event-bus",
  "core.archive",
  "core.media",
  "core.files",
  "core.module-services",
  "core.processing-authority",
  "core.public-web",
  "core.members",
  "core.contacts",
  "core.realtime",
  "core.module-settings",
  "core.two-factor",
  "core.nfc",
  "core.identities",
  "core.customer-access",
  "core.two-factor-provider",
  "core.private-data",
  "core.paypal-payments",
  "core.domain-messages",
  "core.protected-people",
  "core.protected-organization",
  "core.request-identity",
  "core.service-accounts",
  "core.terminal-accounts",
  "core.data-adapters",
  "core.network-requests",
  "core.health-checks",
  "core.instance-identity",
  "core.system-monitoring",
  "core.video-conferencing",
]);

function cleanVersion(value: unknown): string | null {
  const normalized = String(value || "").trim().replace(/^v/i, "");
  return normalized || null;
}

export function compareVersions(leftValue: string, rightValue: string): VersionComparison {
  return compareModuleVersions(leftValue, rightValue);
}

function firstVersion(...values: unknown[]) {
  for (const value of values) {
    const version = cleanVersion(value);
    if (version) return version;
  }
  return null;
}

export function coreVersionRange(manifest: ModuleManifestSummary | Record<string, any>) {
  const source = manifest as Record<string, any>;
  const compatibility = source?.compatibility || source?.metadata?.compatibility || {};
  const bonniCore = compatibility?.bonniCore || {};

  return {
    minimumCoreVersion: firstVersion(
      source?.minimumCoreVersion,
      source?.metadata?.minimumCoreVersion,
      compatibility?.minimumCoreVersion,
      compatibility?.minCoreVersion,
      bonniCore?.minimumVersion,
      bonniCore?.min,
    ),
    maximumCoreVersion: firstVersion(
      source?.maximumCoreVersion,
      source?.metadata?.maximumCoreVersion,
      compatibility?.maximumCoreVersion,
      compatibility?.maxCoreVersion,
      bonniCore?.maximumVersion,
      bonniCore?.max,
    ),
  };
}

function providedCapabilities(manifest: ModuleManifestSummary | Record<string, any>) {
  return Array.isArray(manifest?.provides)
    ? manifest.provides.map((entry: unknown) => String(entry).trim()).filter(Boolean)
    : [];
}

function requiredDependencies(manifest: ModuleManifestSummary | Record<string, any>) {
  return Array.isArray(manifest?.dependsOn)
    ? [...new Set(manifest.dependsOn.map((entry: unknown) => String(entry).trim()).filter(Boolean))]
    : [];
}

function moduleStatus(module: InstalledModuleSummary | undefined) {
  return {
    installed: Boolean(module?.installed),
    enabled: Boolean(module?.enabled),
  };
}

export function evaluateModuleCompatibility(
  manifest: ModuleManifestSummary | Record<string, any>,
  options: {
    coreVersion?: string;
    installedModules?: InstalledModuleSummary[];
    manifests?: ModuleManifestSummary[];
    requireDependenciesEnabled?: boolean;
  } = {},
): ModuleCompatibilityResult {
  const source = manifest as Record<string, any>;
  const coreVersion = cleanVersion(options.coreVersion) || getSystemRuntimeConfig().version;
  const installedModules = options.installedModules || [];
  const manifests = options.manifests || [];
  const installedByKey = new Map(installedModules.map((module) => [module.key, module]));
  const manifestByKey = new Map(manifests.map((entry) => [entry.key, entry]));
  const { minimumCoreVersion, maximumCoreVersion } = coreVersionRange(manifest);
  const reasons = checkCoreInterfaces(source);
  const prior = installedByKey.get(source.key);
  const published = prior?.manifestJson ?? prior?.manifest;
  if (prior?.installed && published && published !== source) {
    reasons.push(...publicContractIssues(published, source).slice(0, 12));
  }
  const compatibilityProfile = reviewedCurrentBuildCoreProfile(source, coreVersion, minimumCoreVersion, maximumCoreVersion);
  if (source?.key === 'app.stueberlapp' && source?.metadata?.coreLine !== 'x') {
    reasons.push('Bonni-Core-x benötigt StüberlApp-x (metadata.coreLine=x); die reguläre TS-StüberlApp ist kein Kompatibilitätsziel.');
  }

  const canonicalCompatibility = validateCoreVersionCompatibility(source?.compatibility);
  let coreVersionCompatible = canonicalCompatibility.ok && isValidModuleVersion(coreVersion.replace(/^v/i, ""));
  if (!canonicalCompatibility.ok) {
    reasons.push(...canonicalCompatibility.errors);
  }
  if (!isValidModuleVersion(coreVersion.replace(/^v/i, ""))) {
    reasons.push("Die laufende Bonni-Core-Version ist ungültig und kann nicht sicher verglichen werden.");
  }
  if (coreVersionCompatible && !compatibilityProfile && minimumCoreVersion && compareVersions(coreVersion, minimumCoreVersion) < 0) {
    coreVersionCompatible = false;
    reasons.push(`Bonni Core ${minimumCoreVersion} oder neuer wird benötigt.`);
  }
  if (coreVersionCompatible && !compatibilityProfile && maximumCoreVersion && compareVersions(coreVersion, maximumCoreVersion) > 0) {
    coreVersionCompatible = false;
    reasons.push(`Bonni Core ${coreVersion} ist neuer als die unterstützte Version ${maximumCoreVersion}.`);
  }

  const required = requiredDependencies(manifest);
  const hubCandidate = {
    key: source.key, kind: source.kind, installed: true,
    enabled: Boolean(options.requireDependenciesEnabled || installedByKey.get(source.key)?.enabled),
    manifestJson: source,
  };
  const hubPolicy = hubInstallationPolicy(installedModules, hubCandidate, manifests);
  const requiresHub = usesHubProducts(hubCandidate) && hubPolicy.required;
  if (requiresHub && !required.includes("addon.hub")) required.push("addon.hub");
  const dependencies = required.map<ModuleDependencyStatus>((key) => {
    if (CORE_CAPABILITIES.has(key)) {
      return { key, source: "core", installed: true, enabled: true, satisfied: true };
    }

    const direct = installedByKey.get(key);
    if (direct) {
      const status = moduleStatus(direct);
      return {
        key,
        source: "module",
        ...status,
        satisfied: status.installed && (!options.requireDependenciesEnabled || status.enabled),
        providerKey: direct.key,
      };
    }

    const providers = manifests.filter(candidate => providedCapabilities(candidate).includes(key));
    const providerManifest = providers.find(candidate => {
      const row = installedByKey.get(candidate.key);
      return row?.installed && row.enabled;
    }) ?? providers.find(candidate => installedByKey.get(candidate.key)?.installed) ?? providers[0];
    if (providerManifest) {
      const provider = installedByKey.get(providerManifest.key);
      const status = moduleStatus(provider);
      return {
        key,
        source: "capability",
        ...status,
        satisfied: status.installed && (!options.requireDependenciesEnabled || status.enabled),
        providerKey: providerManifest.key,
      };
    }

    const discovered = manifestByKey.get(key);
    return {
      key,
      source: discovered ? "module" : "missing",
      installed: false,
      enabled: false,
      satisfied: false,
      providerKey: discovered?.key,
    };
  });

  if (requiresHub && (!hubPolicy.installed || (options.requireDependenciesEnabled && !hubPolicy.enabled))) {
    reasons.push("Für diese Lager-App wird das Hub-Add-on benötigt. Bitte das vollständige Paket mit Hub bereitstellen.");
  }
  const extensionIssues = gourmetCompatibilityIssues(manifest as ModuleManifestSummary, installedByKey, manifestByKey);
  reasons.push(...extensionIssues);
  const dependenciesCompatible = !extensionIssues.length && dependencies.every((dependency) => dependency.satisfied);
  for (const dependency of dependencies.filter((entry) => !entry.satisfied)) {
    reasons.push(
      dependency.installed
        ? `Abhängigkeit ${dependency.key} ist nicht aktiviert.`
        : `Abhängigkeit ${dependency.key} ist nicht installiert.`,
    );
  }

  return {
    ok: coreVersionCompatible && dependenciesCompatible && !reasons.length,
    key: String(source?.key || source?.id || "unknown"),
    coreVersion,
    minimumCoreVersion,
    maximumCoreVersion,
    compatibilityProfile,
    coreVersionDeclared: Boolean(minimumCoreVersion || maximumCoreVersion),
    coreVersionCompatible,
    dependenciesCompatible,
    dependencies,
    reasons,
  };
}

export async function getModuleCompatibility(
  manifest: ModuleManifestSummary | Record<string, any>,
  options: { coreVersion?: string; requireDependenciesEnabled?: boolean } = {},
) {
  const [installedModules, manifests] = await Promise.all([
    listInstalledModules(),
    listModuleManifests(),
  ]);

  return evaluateModuleCompatibility(manifest, {
    ...options,
    installedModules,
    manifests,
  });
}

type CheckedModule = {
  key: string;
  name: string;
  version: string;
  enabled: boolean;
  ok: boolean;
  state: "unchanged" | "inactive" | "blocked";
  reasons: string[];
  compatibility: ModuleCompatibilityResult | null;
};

function report(targetCoreVersion: string, modules: CheckedModule[]) {
  const incompatible = modules.filter(entry => !entry.ok);
  return { ok: !incompatible.length, targetCoreVersion, checkedAt: new Date().toISOString(), modules, incompatible };
}

// Compare the registered contract, not paths derived on different hosts or
// timestamps. Raw manifests can still reference their RPC table by filename.
function requirements(m: ModuleManifestSummary) {
  return JSON.parse(JSON.stringify({
    key: m.key, version: m.version, kind: m.kind, backend: m.backend,
    range: coreVersionRange(m), dependsOn: m.dependsOn, provides: m.provides,
    metadata: m.metadata, permissions: m.permissions,
  }));
}

/** A read-only join of the installed inventory with the packages actually
 * selected by the loader. Never infer an installed dependency from the Store.
 * Mixed local updates validate the managed component in the candidate. */
export function planCoreUpgrade(
  targetCoreVersion: string, rows: InstalledModuleSummary[], available: ModuleManifestSummary[],
  options: { replacesKontor?: boolean } = {},
) {
  const installedModules = rows.filter(row => row.installed);
  const installedKeys = new Set(installedModules.map(row => row.key));
  const manifests = available.filter(manifest => installedKeys.has(manifest.key));
  const modules: CheckedModule[] = [];
  for (const row of installedModules) {
    if (options.replacesKontor && row.key === "app.kontorapp") continue;
    const { key, name, version, enabled } = row;
    const identity = { key, name, version, enabled };
    if (!enabled) {
      // The package stays disabled. Installation/activation checks its own
      // contract again, including all providers, if re-enabled later.
      modules.push({ ...identity, state: "inactive", ok: true, reasons: [], compatibility: null });
      continue;
    }
    const matches = manifests.filter(m => m.key === key);
    const current = matches[0];
    const stored = (row.manifestJson ?? row.manifest) as ModuleManifestSummary | undefined;
    let compatibility: ModuleCompatibilityResult | null = null;
    let reasons: string[];
    if (matches.length !== 1 || !current) {
      reasons = ["Das aktive Paket fehlt oder kann nicht eindeutig zugeordnet werden."];
    } else if (current.version !== version || current.kind !== row.kind ||
        (stored != null && !isDeepStrictEqual(requirements(stored), requirements(current)))) {
      reasons = ["Paketversion oder Schnittstellen stimmen nicht mit der installierten Fassung überein."];
    } else {
      compatibility = evaluateModuleCompatibility(current, {
        coreVersion: targetCoreVersion, installedModules, manifests, requireDependenciesEnabled: true,
      });
      reasons = compatibility.reasons;
    }
    const ok = compatibility?.ok === true;
    modules.push({ ...identity, state: ok ? "unchanged" : "blocked", ok, reasons, compatibility });
  }
  return report(targetCoreVersion, modules);
}

export async function getInstalledModulesCompatibilityForCoreVersion(
  targetCoreVersion: string, options: { replacesKontor?: boolean } = {},
) {
  try {
    const [rows, manifests] = await Promise.all([listInstalledModulesStrict(), listModuleManifests()]);
    return planCoreUpgrade(targetCoreVersion, rows, manifests, options);
  } catch {
    // An unreadable registry is never evidence for an empty installation.
    // Avoid leaking database paths, credentials, or manifest contents.
    return report(targetCoreVersion, [{
      key: "core.module-registry", name: "Modulverwaltung", version: "", enabled: false,
      ok: false, state: "blocked", compatibility: null,
      reasons: ["Installierte Apps und Add-ons konnten nicht zuverlässig geprüft werden."],
    }]);
  }
}
