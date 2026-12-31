import { assertRestoreBootAllowedSync } from "../../../../scripts/backup/restore-launch-gate.mjs";
import { isCaptureNativeBridge, createCaptureBridgeRegistration } from '../../../core/module-services/capture-native-bridge-policy.js';
import { createStagedCaptureNativeAuthority } from '../../../core/module-services/capture-native-bridge.js';
import { createModulePdfJobs } from '../../../core/background-jobs/module-pdf-jobs.js';
import { barRealtime } from '../../../core/realtime/bar-realtime.js';
import { createStagedBarRealtimeRuntime } from '../../../core/realtime/bar-realtime-provider.js';
import {createStagedCustomerAccessRuntime} from '../../../core/customer-access/module-customer-access.js';
import { identityService, createModuleIdentityRuntime } from "../../security/identities/index.js";
import {inventoryProfileGrants,syncInventoryProfileGrants} from "../../../core/hub/inventory-profile-grants.js";
import {hubInventoryRegistry} from "../../../core/hub/hub-inventory-registry.js";
import { guardModuleWrite, withErasureWriteLock, guardErasurePort, assertAccountNotErasing } from "../../auth/users/erasure-write-barrier.js";
import {moduleServicesRegistry} from '../../../core/module-services/module-services-runtime.js';
import { hubInstallationPolicy, usesHubProducts } from "../../../core/hub/hub-installation-policy.js";
import { hubTreeRegistry } from "../../../core/hub/hub-tree-registry.js";
import { hubProductsRegistry } from "../../../core/hub/hub-products-registry.js";
import { runtimeModuleIdentity } from "./module-runtime-identity.js";
import {ensureAppDatabaseRuntime} from "../distribution/app-database-runtime.js";
import {prepareFirstPartyExecutionImage} from '../security/first-party-execution-image.js';
import {createHash,randomUUID} from "node:crypto";
import { logger as coreLogger } from "../../../core/logger/logger.js";
import { logError as logRuntimeError } from "../../../core/logger/errorLogger.js";
import { recordModuleDiagnostic } from "../../../core/logger/diagnostic-context.js";
import {readFile} from "node:fs/promises";
import { Router, type HttpSurface, type NextFunction, type Request, type Response } from '@bonni/core-http';
import path from "node:path";
import { pathToFileURL } from "node:url";

import { findModuleManifest, listModuleManifests } from "../manifests/index.js";
import { resolveBonniProjectRoot } from "../project-root.js";
import { listInstalledModulesStrict } from "../registry/index.js";
import type { InstalledModuleSummary, ModuleManifestSummary } from "../types.js";
import { coreEventBus } from "../../../core/event-bus/event-bus.js";
import { createModuleDataAdapterRuntime } from "../../../core/data-adapters/index.js";
import { createModuleMediaRuntime } from "../../../core/media/index.js";
import { countryProtection } from "../../../core/http/login-protection.js";
import { createModulePublicWebRuntime } from "../../../core/http/public-web.js";
import { createModuleFilesRuntime } from "../../../core/files/module-files-runtime.js";
import { createModuleVideoConferenceRuntime } from "../../../core/video-conferencing/index.js";
import { createModuleInstanceIdentityRuntime } from "../../../core/instance-identity/index.js";
import { createStagedModuleDomainMessageRuntime } from "../../../core/domain-messages/index.js";
import { createModuleProtectedPeopleRuntime } from "../../../core/protected-people/index.js";
import { createModuleProtectedOrganizationRuntime } from "../../../core/protected-organization/index.js";
import { createModuleArchiveRuntime } from "../../../core/archive/index.js";
import { createModuleSettingsRuntime } from "../../../core/module-settings/index.js";
import { createStagedModuleNetworkRequestRuntime } from "../../../core/network-requests/index.js";
import { createModuleNetworkPolicyAuthorizer } from "../../../core/network-policy/index.js";
import { createModuleMembersRuntime } from "../../auth/members/index.js";
import { createModuleContactsRuntime } from "../../../core/modules/organization/contacts/index.js";
import { createModuleRequestIdentityRuntime } from "../../auth/request-identity/index.js";
import { createModuleServiceAccountRuntime } from "../../auth/service-accounts/index.js";
import { createModuleTerminalAccountRuntime } from "../../auth/terminal-accounts/index.js";
import { registerUsersNetworkDataAdapter } from "../../auth/users/users-network-data-adapter.js";
import {
  getDataDomainPrismaClient,
  getDataDomainJsonNulls,
  getPrismaClient,
} from "../../../core/database/database.js";
import { createModulePrivateDataRuntime } from "../../security/crypto/index.js";
import { createModuleNfcRuntime } from "../../security/nfc/index.js";
import { createModuleTwoFactorRuntime } from "../../security/two-factor/index.js";
import { createStagedModuleTwoFactorProviderRuntime } from "../../security/two-factor/two-factor-provider-registry.js";
import {
  createDynamicModuleRuntime,
  normalizeRuntimeModuleCleanup,
  type RuntimeModuleCleanup,
} from "./dynamic-module-runtime.js";
import {
  createModuleDatabaseRuntime,
  moduleDatabaseDomain,
} from "./module-database-runtime.js";
import { createModuleLoadGenerations } from "./module-load-generation.js";
import { resolveContainedRuntimeModuleEntry } from '../module-entry-containment.js';
import { authorizeModuleExecution, authorizeModuleInstallation } from '../security/module-execution-policy.js';
import { assertExternalAddonDeclaration, stageIsolatedAddonRuntime } from '../external-runtime/module-runtime.js';
import { publishModuleFrontendState } from '../external-runtime/frontend-state.js';
import { disposeExternalAddonModule } from '../external-runtime/runtime-registry.js';
import { createStagedNativeModuleRuntime } from './native-module-runtime.js';
import { currentUserMiddleware } from '../../auth/middleware/current-user.middleware.js';
import { requireAuth } from '../../security/identity/middleware/requireAuth.js';
import { bindRuntimeBundle, hasDisposedBundle, isRuntimeBundleRestartRequired } from './x-runtime-bundle.js';

export type RegisteredRuntimeModule = {
  key: string;
  kind: string;
  name: string;
  version: string;
  status: "loaded" | "skipped" | "error";
  route?: string;
  error?: string;
};

let lastLoadedModules: RegisteredRuntimeModule[] = [];
const moduleAttempts = new Map<string, { configuration: string; result: RegisteredRuntimeModule }>();
const loadingModules = new Map<string, Promise<RegisteredRuntimeModule>>();
const deactivationBarriers = new Map<string, Promise<void>>();
const loadGenerations = createModuleLoadGenerations();
const managedRuntimeKeys = new Set<string>();
// Retained across deactivation: isolated code has never entered Node's Core cache.
const isolatedRuntimeKeys = new Set<string>();
const frontendRevocations = new Map<string, () => void>();
const attachedRuntimeApps = new WeakSet<HttpSurface>();
let nativeHostSurface: HttpSurface | undefined;
const LOAD_CANCELLED = "MODULE_RUNTIME_LOAD_CANCELLED";
let moduleRuntimeStopping = false;
let runtimeDrain: Promise<void> | undefined;
// In-process packages may retain closures/ESM state after a failed cleanup.
// This fence can only be cleared by a fresh Core process.
const firstPartyCleanupFailures = new Set<string>();

function firstPartyCleanup(key: string, cleanup: RuntimeModuleCleanup): RuntimeModuleCleanup {
  return normalizeRuntimeModuleCleanup(() => {
    try {
      return Promise.resolve(cleanup()).catch(error => { firstPartyCleanupFailures.add(key); throw error; });
    } catch (error) {
      firstPartyCleanupFailures.add(key);
      throw error;
    }
  })!;
}

function runtimeDrainUnconfirmed() {
  return Object.assign(new Error("MODULE_RUNTIME_DRAIN_UNCONFIRMED"), { code: "MODULE_RUNTIME_DRAIN_UNCONFIRMED" });
}

function cleanupFencedModule(module: InstalledModuleSummary): RegisteredRuntimeModule {
  return { key: module.key, kind: module.kind, name: module.name, version: module.version,
    status: "error", error: isRuntimeBundleRestartRequired(module.key) ? 'MODULE_RUNTIME_RESTART_REQUIRED' : "MODULE_RUNTIME_DRAIN_UNCONFIRMED" };
}

function moduleConfiguration(module: InstalledModuleSummary) {
  return [
    module.version,
    module.sourcePath || "",
    module.installPath || "",
    module.backendEntry || "",
  ].join("\u0000");
}

function recordRuntimeModule(result: RegisteredRuntimeModule) {
  lastLoadedModules = [
    ...lastLoadedModules.filter((entry) => entry.key !== result.key),
    result,
  ];
  return result;
}

export type ResolvedRuntimeModuleEntry = {
  backendEntry: string;
  installPath: string;
  entryPath: string;
};

export function resolveRuntimeModuleEntry(
  module: InstalledModuleSummary,
  manifest: ModuleManifestSummary | null,
  root = resolveBonniProjectRoot(),
): ResolvedRuntimeModuleEntry | null {
  // Das gefundene Manifest beschreibt die aktuell vorhandene Paketstruktur.
  // In Prisma können nach einer Verschiebung noch alte installPath- oder
  // backendEntry-Werte stehen. Deshalb werden nur tatsächlich vorhandene
  // Kombinationen akzeptiert und die aktuellen Manifestwerte zuerst geprüft.
  return resolveContainedRuntimeModuleEntry(module, manifest, root);
}

async function activeRuntimeModuleKeys() {
  // Activation, deactivation and startup already synchronise the registry
  // with this live set. Re-reading Prisma for every business request made a
  // transient database/registry failure look like a missing HttpSurface route:
  // all slots were removed and every module request fell through to 404.
  return [...managedRuntimeKeys];
}

const dynamicRuntime = createDynamicModuleRuntime(activeRuntimeModuleKeys);

export function runtimeModuleKeyForApiPath(requestPath: string) {
  const pathname = String(requestPath || "").split("?", 1)[0];
  const match = pathname.match(/^\/api\/(apps|addons|plugins)\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\/|$)/i);
  return match ? `${match[1].toLowerCase().slice(0,-1)}.${match[2].toLowerCase()}` : null;
}

async function recoverMissingModuleRoute(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const key = runtimeModuleKeyForApiPath(request.path || request.originalUrl);
  if (!key || dynamicRuntime.hasRoute(key)) return next();

  try {
    const module = (await listInstalledModulesStrict()).find((entry) => entry.key === key) || null;
    if (!module?.enabled) return next();

    const result = await ensureModuleLoaded(module, true);
    if (result.status === "loaded" && dynamicRuntime.hasRoute(key)) return next();

    console.error(
      `[module:${key}] Fachroute konnte nicht wiederhergestellt werden: ${result.error || result.status}`,
    );
    return response.status(503).json({
      ok: false,
      error: "MODULE_RUNTIME_LOAD_FAILED",
      module: key,
      message: result.error || "Das Modul konnte nicht vollständig gestartet werden.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[module:${key}] Wiederherstellung der Fachroute fehlgeschlagen.`, error);
    return response.status(503).json({
      ok: false,
      error: "MODULE_RUNTIME_RECOVERY_FAILED",
      module: key,
      message,
    });
  }
}

function attachRuntime(app: HttpSurface) {
  if (attachedRuntimeApps.has(app)) return;
  if (app.locals.nativeIngress && Array.isArray(app.locals.nativeModules)) nativeHostSurface = app;
  // If an enabled module failed during boot, retry it on its first business
  // request. Previously the dynamic router simply fell through to the global
  // 404 handler, hiding the real startup error behind dozens of misleading
  // "Route not found" messages in the feature UI.
  app.use(recoverMissingModuleRoute);
  app.use(dynamicRuntime.middleware);
  attachedRuntimeApps.add(app);
}

function cancelledModuleLoad(module: InstalledModuleSummary): RegisteredRuntimeModule {
  return {
    key: module.key,
    kind: module.kind,
    name: module.name,
    version: module.version,
    status: "skipped",
    route: module.backendEntry || undefined,
    error: LOAD_CANCELLED,
  };
}

async function loadModule(
  module: InstalledModuleSummary,
  isCurrent: () => boolean,
): Promise<RegisteredRuntimeModule> {
  // A retry must not retain an earlier live-file grant while authorization,
  // preparation and registration can still fail.
  frontendRevocations.get(module.key)?.(); frontendRevocations.delete(module.key);
  let loadFrontendRevocation: (() => void) | undefined;
  const revokeLoadFrontend = () => {
    const revoke = loadFrontendRevocation; loadFrontendRevocation = undefined;
    revoke?.();
    if (revoke && frontendRevocations.get(module.key) === revoke) frontendRevocations.delete(module.key);
  };
  assertRestoreBootAllowedSync();
  const loadAttemptId = randomUUID();
  const startedAt = performance.now();
  let phase = "discover-manifest";
  let loadedVersion = module.version;
  const observe = (status = "loading", extra: Record<string, unknown> = {}) => recordModuleDiagnostic(module.key, {
    loadAttemptId, registryVersion: module.version, selectedVersion: loadedVersion, phase, status, ...extra,
  });
  observe();
  let manifest: ModuleManifestSummary | null;
  try { manifest = await findModuleManifest(module.key); }
  catch (error) {
    observe("error");
    logRuntimeError(error, { module: "module-manager", moduleId: module.key, phase, loadAttemptId });
    throw error;
  }
  if (!isCurrent()) return cancelledModuleLoad(module);
  const backendEntry = manifest?.backend?.entry || module.backendEntry || null;
  const installPath = manifest?.sourcePath || module.sourcePath || module.installPath || null;

  if (!module.enabled || !installPath || (!backendEntry && !manifest?.frontend)) {
    observe("skipped");
    return {
      key: module.key,
      kind: module.kind,
      name: module.name,
      version: module.version,
      status: "skipped",
      route: backendEntry || undefined,
    };
  }

  let registrationCleanup: RuntimeModuleCleanup | undefined;
  let bundle: Awaited<ReturnType<typeof bindRuntimeBundle>>;
  let bundleImportStarted = false;
  let published = false;
  let firstPartyExecution = false;
  try {
    if (!backendEntry) {
      if (!manifest) throw new Error('MODULE_MANIFEST_REQUIRED');
      phase = 'authorize-frontend-package'; observe();
      const approval = await authorizeModuleInstallation(manifest, resolveBonniProjectRoot());
      if (approval.execution !== 'first-party') throw new Error('EXTERNAL_ADDON_BACKEND_REQUIRED');
      if (!isCurrent()) return cancelledModuleLoad(module);
      loadFrontendRevocation = publishModuleFrontendState({ key: module.key, version: manifest.version,
        sourcePath: manifest.sourcePath || installPath, execution: 'first-party' });
      frontendRevocations.set(module.key, loadFrontendRevocation);
      observe('skipped');
      return { key: module.key, kind: module.kind, name: manifest.name, version: manifest.version, status: 'skipped' };
    }
    if (module.key === 'app.stueberlapp' && manifest?.metadata?.coreLine !== 'x') {
      throw Object.assign(new Error('CORE_X_STUEBERLAPP_X_REQUIRED'), { code: 'CORE_X_STUEBERLAPP_X_REQUIRED' });
    }
    phase = "resolve-entry"; observe();
    const resolvedEntry = resolveRuntimeModuleEntry(module, manifest);
    if (!resolvedEntry) {
      throw new Error(
        `MODULE_ENTRY_NOT_FOUND:${installPath}/${backendEntry}`,
      );
    }

    const loadedModule = runtimeModuleIdentity(module, manifest, resolvedEntry);
    loadedVersion = loadedModule.version;
    phase = 'authorize-package'; observe();
    const execution = await authorizeModuleExecution(loadedModule, manifest, resolvedEntry, resolveBonniProjectRoot());
    firstPartyExecution = execution.execution === 'first-party';
    if (!isCurrent()) return cancelledModuleLoad(module);
    if (execution.execution === 'external-isolated') {
      if (!manifest) throw new Error('MODULE_MANIFEST_REQUIRED');
      assertExternalAddonDeclaration(manifest);
      phase = 'start-isolated-host'; observe();
      const isolated = await stageIsolatedAddonRuntime({ manifest, packageRoot: execution.packageRoot,
        entry: resolvedEntry.backendEntry, files: execution.files, treeSha256: execution.treeSha256 });
      // The isolated host owns a retryable drain barrier. Do not memoize a
      // failed OS cleanup forever as an in-process package disposer would.
      registrationCleanup = isolated.dispose;
      if (!isCurrent()) return cancelledModuleLoad(module);
      published = await dynamicRuntime.publish(module.key, isolated.router, registrationCleanup, isCurrent, isolated.activate);
      if (!published) return cancelledModuleLoad(module);
      isolatedRuntimeKeys.add(module.key);
      phase = 'ready'; observe('loaded');
      coreLogger.info('Isoliertes Fachmodul geladen', { module: 'module-manager', moduleId: module.key,
        selectedVersion: loadedVersion, loadAttemptId, phase, durationMs: Math.round(performance.now() - startedAt) });
      return { key: module.key, kind: module.kind, name: loadedModule.name, version: loadedVersion,
        status: 'loaded', route: resolvedEntry.backendEntry };
    }
    isolatedRuntimeKeys.delete(module.key);
    phase = "check-hub-policy"; observe();
    const hubCandidate = { ...loadedModule, manifestJson: manifest || loadedModule.manifestJson };
    if (usesHubProducts(hubCandidate)) {
      const [installedModules, manifests] = await Promise.all([listInstalledModulesStrict(), listModuleManifests()]);
      if (!isCurrent()) return cancelledModuleLoad(module);
      const hubPolicy = hubInstallationPolicy(installedModules, hubCandidate, manifests);
      if(hubPolicy.required&&!manifest?.metadata?.hubInventory)throw Object.assign(new Error('HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED'),{code:'HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED'});
      if (hubPolicy.required && !hubPolicy.enabled) {
        throw Object.assign(new Error("HUB_REQUIRED_FOR_INVENTORY"), {
          code: "HUB_REQUIRED_FOR_INVENTORY",
          diagnostic: { phase, hubConsumerCount: hubPolicy.appKeys.length },
        });
      }
    }
    const executionImage = await prepareFirstPartyExecutionImage(execution);
    if (!isCurrent()) return cancelledModuleLoad(module);
    const code = await readFile(executionImage.resolveFile(resolvedEntry.backendEntry));
    if (!isCurrent()) return cancelledModuleLoad(module);
    const codeHash = createHash("sha256").update(code).digest("hex");
    const nativeCapture = isCaptureNativeBridge(module.key, manifest);
    phase = "prepare-database";
    observe("loading", { entrySha256: codeHash, backendEntry: resolvedEntry.backendEntry });
    if (!nativeCapture) await ensureAppDatabaseRuntime(executionImage,module.key,manifest);
    if (!isCurrent()) return cancelledModuleLoad(module);
    // Database preparation can await owner-side work. Recheck mutable module
    // paths afterwards; a replacement must not redirect the eventual import.
    const importEntry = resolveRuntimeModuleEntry(module, manifest);
    if (!importEntry || importEntry.entryPath !== resolvedEntry.entryPath
      || importEntry.installPath !== resolvedEntry.installPath || importEntry.backendEntry !== resolvedEntry.backendEntry) {
      throw Object.assign(new Error('MODULE_RUNTIME_ENTRY_CHANGED'), { code: 'MODULE_RUNTIME_ENTRY_CHANGED' });
    }
    const repeatedApproval = await authorizeModuleExecution(loadedModule, manifest, importEntry, resolveBonniProjectRoot());
    if (repeatedApproval.execution !== 'first-party' || repeatedApproval.treeSha256 !== execution.treeSha256) {
      throw Object.assign(new Error('MODULE_RUNTIME_PACKAGE_CHANGED'), { code: 'MODULE_RUNTIME_PACKAGE_CHANGED' });
    }
    if (!isCurrent()) return cancelledModuleLoad(module);
    phase = "import-entry"; observe();
    if (module.key === 'app.stueberlapp' || module.key === 'addon.gourmet')
      bundle = await bindRuntimeBundle(module.key, manifest, resolvedEntry, codeHash, executionImage, repeatedApproval);
    if (!isCurrent()) return cancelledModuleLoad(module);
    bundleImportStarted = Boolean(bundle);
    const entry = await import(bundle?.url ?? (pathToFileURL(executionImage.resolveFile(resolvedEntry.backendEntry)).href+"?bonni="+codeHash));
    const register = entry.registerModule || entry.default;

    if (typeof register !== "function") {
      throw new Error("MODULE_ENTRY_EXPORT_NOT_FOUND");
    }
    if (!isCurrent()) return cancelledModuleLoad(module);

    phase = "create-core-services"; observe();
    const corePrisma = getPrismaClient();
    if(manifest)await syncInventoryProfileGrants(corePrisma,manifest);
    if (!isCurrent()) return cancelledModuleLoad(module);
    const declaredDependencies = new Set(
      (manifest?.dependsOn || []).map((dependency) => String(dependency).trim()),
    );
    const stagedRuntimes: Array<{ dispose(): unknown }> = [];
    const stageRuntime = <T extends { dispose(): unknown }>(runtime: T): T => { stagedRuntimes.push(runtime); return runtime; };
    let pdfJobs: ReturnType<typeof createModulePdfJobs> | null = null;
    let customerAccessRuntime: ReturnType<typeof createStagedCustomerAccessRuntime> | undefined;
    let identityCapabilityActive = false;
    let coreCapabilitiesDisposed = false;
    let nativeCaptureRuntime: Awaited<ReturnType<typeof createStagedCaptureNativeAuthority>> | null = null;
    const assertIdentityCapabilityActive = () => {
      if (!identityCapabilityActive || coreCapabilitiesDisposed) {
        throw Object.assign(new Error("IDENTITY_MODULE_INACTIVE"), { code: "IDENTITY_MODULE_INACTIVE", statusCode: 503 });
      }
    };
    const disposeCoreCapabilities = () => {
      if (module.key === 'app.stueberlapp') barRealtime.setEnabled(false);
      identityCapabilityActive = false;
      coreCapabilitiesDisposed = true;
      const cleanupErrors: unknown[] = [];
      try { nativeCaptureRuntime?.dispose(); } catch (error) { cleanupErrors.push(error); }
      const shutdown: Promise<unknown>[] = [];
      for (const runtime of [pdfJobs, customerAccessRuntime, ...stagedRuntimes]) {
        try { shutdown.push(Promise.resolve(runtime?.dispose()).catch(error => { cleanupErrors.push(error); })); }
        catch (error) { cleanupErrors.push(error); }
      }
      return Promise.all(shutdown).then(() => { if (cleanupErrors.length) throw cleanupErrors[0]; });
    };
    registrationCleanup = firstPartyCleanup(module.key, async () => { revokeLoadFrontend(); try { await disposeCoreCapabilities(); } finally { await nativeCaptureRuntime?.close(); } });
    const moduleServicesRuntime = declaredDependencies.has('core.module-services') && manifest ? stageRuntime(moduleServicesRegistry.stage(module.key,manifest)) : null;
    const hubRuntime = manifest ? stageRuntime(hubProductsRegistry.stage(module.key, manifest)) : null;
    const hubTreeRuntime = manifest ? stageRuntime(hubTreeRegistry.stage(module.key, manifest)) : null;
    const hubInventoryRuntime = manifest ? stageRuntime(hubInventoryRegistry.stage(module.key, manifest)) : null;
    const networkRequestRuntime = stageRuntime(createStagedModuleNetworkRequestRuntime(
      module.key,
      createModuleNetworkPolicyAuthorizer(corePrisma),
    ));
    const twoFactorProviderRuntime = stageRuntime(createStagedModuleTwoFactorProviderRuntime(module.key));
    // This port resolves the owning application data domain immediately.
    // A provider plugin such as 2FA owns no application domain, therefore the
    // runtime must exist only when the manifest explicitly requests it.
    const domainMessageRuntime = declaredDependencies.has("core.domain-messages")
      ? stageRuntime(createStagedModuleDomainMessageRuntime(module.key, corePrisma))
      : null;
    const realtimeRuntime = declaredDependencies.has('core.realtime')
      ? stageRuntime(createStagedBarRealtimeRuntime(module.key)) : null;
    if (module.key === 'app.kontorapp') pdfJobs = createModulePdfJobs(module.key, corePrisma, undefined, undefined, {
      moduleServices: moduleServicesRuntime?.runtime,
      manifest,
    });
    if (nativeCapture) {
      if (!moduleServicesRuntime) throw new Error("CAPTURE_CORE_PORTS_REQUIRED");
      nativeCaptureRuntime = await createStagedCaptureNativeAuthority(moduleServicesRuntime.runtime);
      if (!isCurrent()) return cancelledModuleLoad(module);
    }
    const dataDomain = moduleDatabaseDomain(module.key, manifest);
    const modulePrisma = dataDomain ? getDataDomainPrismaClient(dataDomain) : null;
    const database = createModuleDatabaseRuntime(module.key, modulePrisma, manifest, dataDomain ? () => getDataDomainJsonNulls(dataDomain) : undefined, { write: async<T>(delegate:any,operation:string,args:any[],work:()=>Promise<T>):Promise<T>=>{if(manifest&&usesHubProducts(manifest)&&!manifest.metadata?.hubInventory){const [installed,all]=await Promise.all([listInstalledModulesStrict(),listModuleManifests()]);if(hubInstallationPolicy(installed,undefined,all).required)throw Object.assign(new Error('HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED'),{code:'HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED',statusCode:409});}return guardModuleWrite(delegate,operation,args,work);}, transaction: withErasureWriteLock });
    customerAccessRuntime=declaredDependencies.has('core.customer-access') ? createStagedCustomerAccessRuntime(module.key,manifest,{
      withWriteLock:withErasureWriteLock,
      async assertPersonAvailable(identityId){await assertAccountNotErasing(identityId);const person=await corePrisma.person.findUnique({where:{id:identityId},select:{id:true}});if(!person)throw Object.assign(new Error('CUSTOMER_IDENTITY_UNAVAILABLE'),{code:'CUSTOMER_IDENTITY_UNAVAILABLE',statusCode:403});},
    }) : undefined;
    const moduleRouter = Router();
    // This branch is reached only after authenticated First-Party execution
    // approval and immutable image preparation. External runtimes return above.
    const nativeModulesRuntime = nativeHostSurface && !nativeCapture && /^(app|addon|plugin)\.[a-z0-9][a-z0-9-]*$/.test(module.key)
      ? (() => {
        const nativeAdmission = Router();nativeAdmission.use(currentUserMiddleware, requireAuth);
        return stageRuntime(createStagedNativeModuleRuntime(nativeHostSurface, module.key, moduleRouter, nativeAdmission));
      })() : null;
    const nativeModulesPort = nativeModulesRuntime ? bundle ? Object.freeze({
      contractVersion: nativeModulesRuntime.runtime.contractVersion,
      register(input: Parameters<typeof nativeModulesRuntime.runtime.register>[0]) {
        bundle?.nativeRegistered();
        return nativeModulesRuntime.runtime.register(input);
      },
    }) : nativeModulesRuntime.runtime : null;
    const rawServices = {
      ...(nativeModulesPort ? { nativeModules: nativeModulesPort } : {}),
      ...(realtimeRuntime ? { realtime: realtimeRuntime.runtime } : {}),
      ...(pdfJobs ? { backgroundPdfJobs: pdfJobs.runtime } : {}),
      ...(customerAccessRuntime?{customerAccess:customerAccessRuntime.runtime}:{}),
      ...(declaredDependencies.has("core.contacts") ? { contacts: createModuleContactsRuntime() } : {}),
      ...(moduleServicesRuntime ? {moduleServices:moduleServicesRuntime.runtime} : {}),
      ...(declaredDependencies.has('core.files') ? {files:createModuleFilesRuntime(module.key)} : {}),
      ...(declaredDependencies.has('core.public-web') ? {publicWeb:createModulePublicWebRuntime()} : {}),
      ...(hubRuntime?.providerRuntime ? { hubProvider: hubRuntime.providerRuntime } : {}),
      ...(hubRuntime?.client ? { hubProducts: hubRuntime.client } : {}),
      ...(hubTreeRuntime?.providerRuntime ? { hubTreeProvider: hubTreeRuntime.providerRuntime } : {}),
      ...(hubTreeRuntime?.client ? { hubTree: hubTreeRuntime.client } : {}),
      ...(hubInventoryRuntime?.providerRuntime ? { hubInventoryProvider: hubInventoryRuntime.providerRuntime } : {}),
      ...(hubInventoryRuntime?.client ? { hubInventory: hubInventoryRuntime.client } : {}),
      eventBus: coreEventBus,
      dataAdapters: createModuleDataAdapterRuntime(module.key),
      networkRequests: networkRequestRuntime.runtime,
      ...(domainMessageRuntime
        ? { domainMessages: domainMessageRuntime.runtime }
        : {}),
      ...(declaredDependencies.has("core.protected-people")
        ? {
            protectedPeople: createModuleProtectedPeopleRuntime(
              module.key,
              corePrisma,
              getDataDomainPrismaClient("people"),
              getDataDomainPrismaClient("privacy"),
            ),
          }
        : {}),
      ...(declaredDependencies.has("core.protected-organization")
        ? {
            protectedOrganization: createModuleProtectedOrganizationRuntime(
              module.key,
              getDataDomainPrismaClient("organization"),
              getDataDomainPrismaClient("privacy"),
              createModuleInstanceIdentityRuntime(corePrisma),
            ),
          }
        : {}),
      serviceAccounts: createModuleServiceAccountRuntime(module.key),
      ...(declaredDependencies.has("core.terminal-accounts")
        ? {
            terminalAccounts: createModuleTerminalAccountRuntime(
              module.key,
              manifest?.name || module.name,
              manifest?.metadata?.technicalAccounts,
              Object.fromEntries((manifest?.metadata?.accessProfiles || []).map(profile => [profile.key, inventoryProfileGrants(manifest, profile.key)])),
            ),
          }
        : {}),
      ...(declaredDependencies.has("core.media")
        ? { media: createModuleMediaRuntime(module.key, corePrisma) }
        : {}),
      ...(declaredDependencies.has("core.video-conferencing")
        ? { videoConferencing: createModuleVideoConferenceRuntime(module.key) }
        : {}),
      ...(declaredDependencies.has("core.instance-identity")
        ? { instanceIdentity: createModuleInstanceIdentityRuntime(corePrisma) }
        : {}),
      ...(declaredDependencies.has("core.request-identity")
        ? {
            ...(module.key === "addon.bonni-network" ? {countryProtection} : {}),
            requestIdentity: createModuleRequestIdentityRuntime(
              module.key,
              manifest?.metadata?.accessProfiles,
            ),
          }
        : {}),
      ...(declaredDependencies.has("core.members")
        ? {
            members: createModuleMembersRuntime(
              module.key,
              manifest?.metadata?.accessProfiles,
              manifest?.metadata?.legacyAccessMappings,
              {
                prisma: corePrisma,
                memberDevicesEnabled: (manifest?.metadata?.memberDevices as { contractVersion?: string } | undefined)?.contractVersion === "bonni.member-devices/v1",
                moduleLabel: manifest?.name || module.name,
                autoAssignDefaultProfile: manifest?.metadata?.autoAssignMemberAccess !== false,
                technicalAccounts: manifest?.metadata?.technicalAccounts,
                inventoryProfilePermissions: Object.fromEntries((manifest?.metadata?.accessProfiles || []).map(profile => [profile.key, inventoryProfileGrants(manifest, profile.key)])),
              },
            ),
          }
        : {}),
      ...(declaredDependencies.has("core.archive")
        ? { archive: createModuleArchiveRuntime(module.key, corePrisma) }
        : {}),
      ...(declaredDependencies.has("core.module-settings")
        ? { moduleSettings: createModuleSettingsRuntime(module.key, corePrisma) }
        : {}),
      ...(declaredDependencies.has("core.two-factor")
        ? { twoFactor: createModuleTwoFactorRuntime(module.key) }
        : {}),
      ...(declaredDependencies.has("core.identities")
        ? { identities: createModuleIdentityRuntime(module.key, manifest?.metadata?.identitiesAccessProfiles, identityService,
            createModuleRequestIdentityRuntime(module.key, manifest?.metadata?.accessProfiles), withErasureWriteLock, assertIdentityCapabilityActive) }
        : {}),
      ...(declaredDependencies.has("core.nfc")
        ? {
            nfc: createModuleNfcRuntime(
              module.key,
              manifest?.metadata?.nfcAccessProfiles,
            ),
          }
        : {}),
      ...(declaredDependencies.has("core.two-factor-provider")
        ? { twoFactorProvider: twoFactorProviderRuntime.runtime }
        : {}),
      ...(declaredDependencies.has("core.private-data")
        ? { privateData: createModulePrivateDataRuntime(module.key) }
        : {}),
      database,
      // Compatibility alias. It is either the delegate-restricted client or
      // a fail-closed proxy for explicitly database-less modules.
      prisma: database.client,
    };
    const guarded = ["members", "protectedPeople", "archive", "files", "media", "nfc", "identities", "moduleSettings"];
    const services = Object.freeze(Object.fromEntries(Object.entries(rawServices).map(([key, value]) =>
      [key, guarded.includes(key) && value && typeof value === "object" ? guardErasurePort(value) : value])) as typeof rawServices);


    if (module.key === 'app.stueberlapp') moduleRouter.use((req, res, next) => {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.path.startsWith('/api/apps/stueberlapp/')) {
        res.once('finish', () => { if (res.statusCode >= 200 && res.statusCode < 300) barRealtime.invalidate(); });
      }
      next();
    });
    const logModule = (level: string, message: string, metadata?: unknown) => {
      coreLogger.log(level, message, {
        module: module.key,
        moduleId: module.key,
        appVersion: loadedVersion,
        consoleArguments: metadata === undefined ? undefined : [metadata],
      });
    };
    const logger = Object.freeze({
      info(message: string, metadata?: unknown) {
        logModule("info", message, metadata);
      },
      warn(message: string, metadata?: unknown) {
        logModule("warn", message, metadata);
      },
      error(message: string, metadata?: unknown) {
        logModule("error", message, metadata);
      },
    });
    phase = "register-module"; observe();
    const registrationResult = await register(nativeCaptureRuntime ? createCaptureBridgeRegistration(moduleServicesRuntime!.runtime,nativeCaptureRuntime.runtime) : {
      app: moduleRouter as unknown as HttpSurface,
      module: loadedModule,
      services,
      prisma: services.prisma,
      logger,
    });
    const moduleCleanup = normalizeRuntimeModuleCleanup(registrationResult);
    registrationCleanup = firstPartyCleanup(module.key, async () => {
      revokeLoadFrontend();
      // Revoke every Core capability and abort in-flight work before awaiting
      // add-on cleanup. A slow disposer must not keep the module remotely
      // reachable or leave message subscriptions/retry timers alive.
      const cleanupErrors: unknown[] = [];
      try { await disposeCoreCapabilities(); }
      catch (error) { cleanupErrors.push(error); }
      try { await nativeCaptureRuntime?.close(); } catch (error) { cleanupErrors.push(error); }
      try {
        await moduleCleanup?.();
      } catch (error) {
        cleanupErrors.push(error);
      }
      if (bundle) {
        if (cleanupErrors.length) bundle.close('restart');
        else if (published) bundle.close(moduleCleanup && deactivationBarriers.has(module.key) ? 'disposed' : 'restart');
        else bundle.close(bundleImportStarted ? 'restart' : undefined);
      }
      if (cleanupErrors.length) throw cleanupErrors[0];
    });

    if (!isCurrent()) return cancelledModuleLoad(module);
    if (manifest) await syncInventoryProfileGrants(corePrisma, manifest);
    if (!isCurrent()) return cancelledModuleLoad(module);
    // Each app checks only its own domain in a serializable transaction.
    // No product merge, stock movement or user impersonation during activation.
    if (isCurrent() && manifest?.metadata?.hubInventory && usesHubProducts(manifest)
        && typeof entry.initializeEmptyHubInventory === "function"
        && process.env.SYSTEM_UPDATE_PROBE_MODE?.trim().toLowerCase() !== "true") {
      const { getSharedInventoryMode, confirmInventorySource } = await import("../../../core/hub/shared-inventory-mode.js");
      if (!isCurrent()) return cancelledModuleLoad(module);
      const mode = await getSharedInventoryMode();
      if (!isCurrent()) return cancelledModuleLoad(module);
      if (mode.required && mode.enabled && mode.pendingApps.includes(module.key)) {
        const initialized = await entry.initializeEmptyHubInventory(database.client);
        if (!isCurrent()) return cancelledModuleLoad(module);
        if (initialized === true) await confirmInventorySource(module.key, "CORE_EMPTY_INVENTORY");
        if (!isCurrent()) return cancelledModuleLoad(module);
      }
    }
    phase = "publish-routes"; observe();
    published = await dynamicRuntime.publish(
      module.key,
      moduleRouter,
      registrationCleanup,
      isCurrent,
      () => {
        if (coreCapabilitiesDisposed) throw Object.assign(new Error("IDENTITY_MODULE_INACTIVE"), { code: "IDENTITY_MODULE_INACTIVE", statusCode: 503 });
        identityCapabilityActive = true;
        nativeModulesRuntime?.activate();
        if (module.key === 'app.stueberlapp') barRealtime.setEnabled(true);
        pdfJobs?.activate();
        customerAccessRuntime?.activate();
        hubRuntime?.activate();
    hubTreeRuntime?.activate();
        hubInventoryRuntime?.activate();
        nativeCaptureRuntime?.activate();
        moduleServicesRuntime?.activate();
        domainMessageRuntime?.activate();
        realtimeRuntime?.activate();
        networkRequestRuntime.activate();
        twoFactorProviderRuntime.activate();
        loadFrontendRevocation = publishModuleFrontendState({ key: module.key, version: loadedVersion,
          sourcePath: resolvedEntry.installPath, execution: 'first-party' });
        frontendRevocations.set(module.key, loadFrontendRevocation);
      },
    );
    if (!published) { revokeLoadFrontend(); return cancelledModuleLoad(module); }
    bundle?.published();

    phase = "ready";
    observe("loaded");
    coreLogger.info("Fachmodul geladen", { module: "module-manager", moduleId: module.key, selectedVersion: loadedVersion, registryVersion: module.version, loadAttemptId, phase, durationMs: Math.round(performance.now() - startedAt) });

    const result: RegisteredRuntimeModule = {
      key: module.key,
      kind: module.kind,
      name: loadedModule.name,
      version: loadedModule.version,
      status: "loaded",
      route: resolvedEntry.backendEntry,
    };
    return result;
  } catch (error) {
    revokeLoadFrontend();
    // Registration may create a Nest context and then fail before returning
    // its disposer. Only an authenticated in-process package can fence this
    // key when it reports that its own cleanup could not be confirmed.
    if (firstPartyExecution && error !== null && typeof error === 'object'
      && 'code' in error && error.code === 'MODULE_RUNTIME_CLEANUP_UNCONFIRMED') {
      firstPartyCleanupFailures.add(module.key);
    }
    const result: RegisteredRuntimeModule = {
      key: module.key,
      kind: module.kind,
      name: module.name,
      version: loadedVersion,
      status: "error",
      route: backendEntry || undefined,
      error: error instanceof Error ? error.message : String(error),
    };
    observe("error");
    logRuntimeError(error, { module: "module-manager", moduleId: module.key, phase, loadAttemptId,
      selectedVersion: loadedVersion, registryVersion: module.version, durationMs: Math.round(performance.now() - startedAt) });
    return result;
  } finally {
    // Also cover every cancellation return after an unpublished start.
    // The generation lease is not settled until these resources have drained.
    if (!published && registrationCleanup) {
      try { await registrationCleanup(); } catch { /* retained by the cleanup fence / isolated registry */ }
    }
    if (!published) bundle?.close(bundleImportStarted ? 'restart' : undefined);
  }
}

async function ensureModuleLoaded(
  module: InstalledModuleSummary,
  retryFailed = false,
  observedGeneration = loadGenerations.current(module.key),
) {
  if (moduleRuntimeStopping) return cancelledModuleLoad(module);
  if (isRuntimeBundleRestartRequired(module.key)) return cleanupFencedModule(module);
  if (firstPartyCleanupFailures.has(module.key)) return cleanupFencedModule(module);
  const deactivation = deactivationBarriers.get(module.key);
  if (deactivation) await deactivation;
  if (firstPartyCleanupFailures.has(module.key)) return cleanupFencedModule(module);
  if (moduleRuntimeStopping || loadGenerations.current(module.key) !== observedGeneration) return cancelledModuleLoad(module);

  const loading = loadingModules.get(module.key);
  if (loading) return loading;

  const configuration = moduleConfiguration(module);
  const previous = moduleAttempts.get(module.key);
  if (previous?.configuration === configuration) {
    if (previous.result.status === "loaded" && dynamicRuntime.hasRoute(module.key)) {
      dynamicRuntime.activate(module.key);
      managedRuntimeKeys.add(module.key);
      return recordRuntimeModule(previous.result);
    }
    if (previous.result.status === "skipped" || (!retryFailed && previous.result.status === "error")) {
      managedRuntimeKeys.delete(module.key);
      return recordRuntimeModule(previous.result);
    }
  }
  if (previous?.configuration !== configuration && previous?.result.status === "loaded" && !isolatedRuntimeKeys.has(module.key)
    && !(hasDisposedBundle(module.key) && !dynamicRuntime.hasRoute(module.key))) {
    // Node caches the complete imported dependency graph. Re-importing only
    // the entry file would silently mix old and new package code, therefore a
    // version/path change is closed until the process starts with a clean
    // module cache.
    const restartRequired: RegisteredRuntimeModule = {
      key: module.key,
      kind: module.kind,
      name: module.name,
      version: module.version,
      status: "error",
      route: module.backendEntry || undefined,
      error: "MODULE_RUNTIME_RESTART_REQUIRED",
    };
    moduleAttempts.set(module.key, { configuration, result: restartRequired });
    await dynamicRuntime.deactivate(module.key);
    managedRuntimeKeys.delete(module.key);
    return recordRuntimeModule(restartRequired);
  }

  const lease = loadGenerations.begin(module.key);
  const promise = loadModule(module, () => !moduleRuntimeStopping && lease.isCurrent())
    .then(async (result) => {
      if (moduleRuntimeStopping || !lease.isCurrent()) {
        managedRuntimeKeys.delete(module.key);
        await dynamicRuntime.deactivate(module.key);
        return cancelledModuleLoad(module);
      }
      if (result.error === LOAD_CANCELLED) return result;
      moduleAttempts.set(module.key, { configuration, result });
      if (result.status === "loaded") {
        managedRuntimeKeys.add(module.key);
      } else {
        managedRuntimeKeys.delete(module.key);
        await dynamicRuntime.deactivate(module.key);
      }
      return recordRuntimeModule(result);
    })
    .finally(() => {
      loadingModules.delete(module.key);
      lease.settle();
    });
  loadingModules.set(module.key, promise);
  return promise;
}

export async function refreshRuntimeModule(
  keyOrModule: string | InstalledModuleSummary,
): Promise<RegisteredRuntimeModule> {
  const key = typeof keyOrModule === "string" ? keyOrModule : keyOrModule.key;
  if (moduleRuntimeStopping) throw Object.assign(new Error("MODULE_RUNTIME_STOPPING"), { code: "MODULE_RUNTIME_STOPPING" });
  const module = typeof keyOrModule === "string"
    ? (await listInstalledModulesStrict()).find((entry) => entry.key === key) || null
    : keyOrModule;
  if (!module || !module.enabled) {
    await deactivateRuntimeModule(key);
    return recordRuntimeModule({
      key,
      kind: module?.kind || "app",
      name: module?.name || key,
      version: module?.version || "0.0.0",
      status: "skipped",
      route: module?.backendEntry || undefined,
    });
  }
  return ensureModuleLoaded(module, true);
}

export async function deactivateRuntimeModule(key: string) {
  frontendRevocations.get(key)?.(); frontendRevocations.delete(key);
  const previous = deactivationBarriers.get(key);
  // The first invalidation happens synchronously, before this function can
  // yield. A register() already in progress therefore observes a stale lease
  // before it can publish its router.
  const immediatelyInvalidated = previous ? null : loadGenerations.invalidate(key);
  const operation = (async () => {
    let olderLoadsSettled = immediatelyInvalidated;
    let cleanupFailed = false;
    let cleanupError: unknown;
    if (previous) {
      try { await previous; } catch { cleanupFailed = true; }
      olderLoadsSettled = loadGenerations.invalidate(key);
    }
    const drain = async () => {
      const results = await Promise.allSettled([dynamicRuntime.deactivate(key), disposeExternalAddonModule(key)]);
      const failed = results.find(result => result.status === 'rejected');
      if (failed?.status === 'rejected') { cleanupFailed = true; cleanupError ??= failed.reason; }
    };
    await drain();
    await olderLoadsSettled;
    await drain();
    managedRuntimeKeys.delete(key);
    if (cleanupFailed || firstPartyCleanupFailures.has(key)) {
      recordModuleDiagnostic(key, { status: "error", phase: "deactivate", errorCode: "MODULE_RUNTIME_DRAIN_UNCONFIRMED" });
      if (isRuntimeBundleRestartRequired(key) && cleanupError instanceof Error)
        throw Object.assign(new Error(cleanupError.message, { cause: cleanupError }), { code: 'MODULE_RUNTIME_DRAIN_UNCONFIRMED' });
      throw runtimeDrainUnconfirmed();
    }
    lastLoadedModules = lastLoadedModules.filter((entry) => entry.key !== key);
    recordModuleDiagnostic(key, { status: "unloaded", phase: "deactivate" });
  })();
  deactivationBarriers.set(key, operation);
  try {
    await operation;
  } finally {
    if (deactivationBarriers.get(key) === operation) deactivationBarriers.delete(key);
  }
}

export async function registerModules(app: HttpSurface) {
  if (moduleRuntimeStopping) throw Object.assign(new Error("MODULE_RUNTIME_STOPPING"), { code: "MODULE_RUNTIME_STOPPING" });
  registerUsersNetworkDataAdapter();
  attachRuntime(app);
  // A failed registry read must stop module startup with its real error. The
  // former empty-list fallback started a partial server and later exposed
  // every feature route as a misleading 404.
  const modules = (await listInstalledModulesStrict()).filter((module) => module.enabled);
  lastLoadedModules = [];

  if (!modules.some(m => m.key === "addon.hub") && process.env.SYSTEM_UPDATE_PROBE_MODE?.trim().toLowerCase() !== "true") {
    for (const app of modules.filter(m => usesHubProducts(m))) {
      const { prepareHubOnUpgrade } = await import("../install/module-install.service.js");
      if (await prepareHubOnUpgrade(app.key)) break;
    }
  }

  // Providers are published before consumers; clients also resolve Hub on every call.
  modules.sort((a, b) => Number(b.key === "addon.hub") - Number(a.key === "addon.hub"));
  for (const module of modules) {
    const result = await ensureModuleLoaded(module, true);
    if (result.status === "error") {
      console.error(
        `[module:${module.key}] Modulstart fehlgeschlagen: ${result.error || "Unbekannter Fehler"}`,
      );
    }
  }

  return lastLoadedModules;
}

/** Synchronously revoke admission/frontend grants, then prove all admitted work is drained. */
export function stopRuntimeModuleLoads(): Promise<void> {
  if (runtimeDrain) return runtimeDrain;
  moduleRuntimeStopping = true;
  for (const revoke of frontendRevocations.values()) revoke();
  frontendRevocations.clear();
  const keys = new Set([...managedRuntimeKeys, ...isolatedRuntimeKeys, ...loadingModules.keys(),
    ...deactivationBarriers.keys(), ...moduleAttempts.keys(), ...firstPartyCleanupFailures]);
  managedRuntimeKeys.clear();
  const admittedLoads = [...loadingModules.values()];
  const invalidated = loadGenerations.invalidateAll();
  runtimeDrain = (async () => {
    const results = await Promise.allSettled([
      invalidated,
      ...admittedLoads,
      ...[...keys].map(deactivateRuntimeModule),
    ]);
    if (results.some(result => result.status === 'rejected') || firstPartyCleanupFailures.size
      || loadingModules.size || deactivationBarriers.size) throw runtimeDrainUnconfirmed();
  })();
  return runtimeDrain;
}

export async function listRegisteredModules() {
  return lastLoadedModules;
}

export async function getRuntimeModuleSummary() {
  return {
    ok: true,
    modules: lastLoadedModules,
    counts: {
      total: lastLoadedModules.length,
      loaded: lastLoadedModules.filter((module) => module.status === "loaded").length,
      skipped: lastLoadedModules.filter((module) => module.status === "skipped").length,
      error: lastLoadedModules.filter((module) => module.status === "error").length,
    },
  };
}

export async function getRuntimeModuleSummaryByManifestId(key: string) {
  return lastLoadedModules.find((module) => module.key === key) || null;
}
