import { getSystemRuntimeConfig } from "../../../system/runtime/runtime.config.js";
import { planCoreUpgrade } from "../compatibility/index.js";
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
import {createHash,randomUUID} from "node:crypto";
import { logger as coreLogger } from "../../../core/logger/logger.js";
import { logError as logRuntimeError } from "../../../core/logger/errorLogger.js";
import { recordModuleDiagnostic } from "../../../core/logger/diagnostic-context.js";
import {readFile} from "node:fs/promises";
import { Router, type HttpSurface, type NextFunction, type Request, type Response } from '@bonni/core-http';
import { existsSync } from "node:fs";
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
import { bindRuntimeDependencies } from "./x-runtime-dependencies.js";
import { bindRuntimeBundle, hasDisposedBundle } from "./x-runtime-bundle.js";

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
const attachedRuntimeApps = new WeakSet<HttpSurface>();
const LOAD_CANCELLED = "MODULE_RUNTIME_LOAD_CANCELLED";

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

function uniqueStrings(values: Array<string | null | undefined>) {
  return [...new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))];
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
  const installPaths = uniqueStrings([
    manifest?.sourcePath,
    module.sourcePath,
    module.installPath,
  ]);
  const backendEntries = uniqueStrings([
    manifest?.backend?.entry,
    module.backendEntry,
  ]);

  for (const installPath of installPaths) {
    for (const backendEntry of backendEntries) {
      const entryPath = path.resolve(root, installPath, backendEntry);
      if (existsSync(entryPath)) {
        return { backendEntry, installPath, entryPath };
      }
    }
  }

  return null;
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
  const backendEntry = manifest?.backend?.entry || module.backendEntry || null;
  const installPath = manifest?.sourcePath || module.sourcePath || module.installPath || null;

  if (!module.enabled || !backendEntry || !installPath) {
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
  let dependencies: Awaited<ReturnType<typeof bindRuntimeDependencies>>;
  let published = false;
  try {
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
    phase = "check-hub-policy"; observe();
    const hubCandidate = { ...loadedModule, manifestJson: manifest || loadedModule.manifestJson };
    if (usesHubProducts(hubCandidate)) {
      const [installedModules, manifests] = await Promise.all([listInstalledModulesStrict(), listModuleManifests()]);
      const hubPolicy = hubInstallationPolicy(installedModules, hubCandidate, manifests);
      if(hubPolicy.required&&!manifest?.metadata?.hubInventory)throw Object.assign(new Error('HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED'),{code:'HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED'});
      if (hubPolicy.required && !hubPolicy.enabled) {
        throw Object.assign(new Error("HUB_REQUIRED_FOR_INVENTORY"), {
          code: "HUB_REQUIRED_FOR_INVENTORY",
          diagnostic: { phase, hubConsumerCount: hubPolicy.appKeys.length },
        });
      }
    }
    const codeHash=createHash("sha256").update(await readFile(resolvedEntry.entryPath)).digest("hex");
    phase = "prepare-database";
    observe("loading", { entrySha256: codeHash, backendEntry: resolvedEntry.backendEntry });
    await ensureAppDatabaseRuntime(path.resolve(resolveBonniProjectRoot(),resolvedEntry.installPath),module.key,manifest);
    phase = "import-entry"; observe();
    if (module.key === "app.stueberlapp" || module.key === "addon.gourmet") {
      bundle = await bindRuntimeBundle(module.key, manifest, resolvedEntry, codeHash);
    }
    dependencies = await bindRuntimeDependencies(module.key, manifest, resolvedEntry, getSystemRuntimeConfig().version);
    const entry = await import(bundle?.url ?? (pathToFileURL(resolvedEntry.entryPath).href+"?bonni="+codeHash));
    const register = entry.registerModule || entry.default;

    if (typeof register !== "function") {
      throw new Error("MODULE_ENTRY_EXPORT_NOT_FOUND");
    }
    if (!isCurrent()) return cancelledModuleLoad(module);

    phase = "create-core-services"; observe();
    const corePrisma = getPrismaClient();
    if(manifest)await syncInventoryProfileGrants(corePrisma,manifest);
    const declaredDependencies = new Set(
      (manifest?.dependsOn || []).map((dependency) => String(dependency).trim()),
    );
    const moduleServicesRuntime = declaredDependencies.has('core.module-services') && manifest ? moduleServicesRegistry.stage(module.key,manifest) : null;
    const hubRuntime = manifest ? hubProductsRegistry.stage(module.key, manifest) : null;
    const hubTreeRuntime = manifest ? hubTreeRegistry.stage(module.key, manifest) : null;
    const hubInventoryRuntime = manifest ? hubInventoryRegistry.stage(module.key, manifest) : null;
    const networkRequestRuntime = createStagedModuleNetworkRequestRuntime(
      module.key,
      createModuleNetworkPolicyAuthorizer(corePrisma),
    );
    const twoFactorProviderRuntime = createStagedModuleTwoFactorProviderRuntime(module.key);
    // This port resolves the owning application data domain immediately.
    // A provider plugin such as 2FA owns no application domain, therefore the
    // runtime must exist only when the manifest explicitly requests it.
    const domainMessageRuntime = declaredDependencies.has("core.domain-messages")
      ? createStagedModuleDomainMessageRuntime(module.key, corePrisma)
      : null;
    let customerAccessRuntime: ReturnType<typeof createStagedCustomerAccessRuntime> | undefined;
    let identityCapabilityActive = false;
    let coreCapabilitiesDisposed = false;
    const assertIdentityCapabilityActive = () => {
      if (!identityCapabilityActive || coreCapabilitiesDisposed) {
        throw Object.assign(new Error("IDENTITY_MODULE_INACTIVE"), { code: "IDENTITY_MODULE_INACTIVE", statusCode: 503 });
      }
    };
    const disposeCoreCapabilities = () => {
      identityCapabilityActive = false;
      coreCapabilitiesDisposed = true;
      let firstError: unknown;
      for (const runtime of [customerAccessRuntime, hubRuntime, hubTreeRuntime, hubInventoryRuntime, moduleServicesRuntime, domainMessageRuntime, networkRequestRuntime, twoFactorProviderRuntime]) {
        try { runtime?.dispose(); }
        catch (error) { firstError ??= error; }
      }
      if (firstError) throw firstError;
    };
    registrationCleanup = normalizeRuntimeModuleCleanup(disposeCoreCapabilities);
    const dataDomain = moduleDatabaseDomain(module.key, manifest);
    const modulePrisma = dataDomain ? getDataDomainPrismaClient(dataDomain) : null;
    const database = createModuleDatabaseRuntime(module.key, modulePrisma, manifest, dataDomain ? () => getDataDomainJsonNulls(dataDomain) : undefined, { write: async<T>(delegate:any,operation:string,args:any[],work:()=>Promise<T>):Promise<T>=>{if(manifest&&usesHubProducts(manifest)&&!manifest.metadata?.hubInventory){const [installed,all]=await Promise.all([listInstalledModulesStrict(),listModuleManifests()]);if(hubInstallationPolicy(installed,undefined,all).required)throw Object.assign(new Error('HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED'),{code:'HUB_SHARED_INVENTORY_APP_UPDATE_REQUIRED',statusCode:409});}return guardModuleWrite(delegate,operation,args,work);}, transaction: withErasureWriteLock });
    customerAccessRuntime=declaredDependencies.has('core.customer-access') ? createStagedCustomerAccessRuntime(module.key,manifest,{
      withWriteLock:withErasureWriteLock,
      async assertPersonAvailable(identityId){await assertAccountNotErasing(identityId);const person=await corePrisma.person.findUnique({where:{id:identityId},select:{id:true}});if(!person)throw Object.assign(new Error('CUSTOMER_IDENTITY_UNAVAILABLE'),{code:'CUSTOMER_IDENTITY_UNAVAILABLE',statusCode:403});},
    }) : undefined;
    const rawServices = {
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


    const moduleRouter = Router();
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
    const registrationResult = await register({
      app: moduleRouter as unknown as HttpSurface,
      module: loadedModule,
      services,
      prisma: services.prisma,
      logger,
    });
    const moduleCleanup = normalizeRuntimeModuleCleanup(registrationResult);
    registrationCleanup = normalizeRuntimeModuleCleanup(async () => {
      // Revoke every Core capability and abort in-flight work before awaiting
      // add-on cleanup. A slow disposer must not keep the module remotely
      // reachable or leave message subscriptions/retry timers alive.
      let cleanupError: unknown;
      try { disposeCoreCapabilities(); }
      catch (error) { cleanupError = error; }
      try {
        await moduleCleanup?.();
      } catch (error) {
        cleanupError ??= error;
      }
      dependencies?.deregister();
      dependencies = undefined;
      // Only a completed explicit deactivation may replace a closed x entry.
      // A failed teardown must also stay blocked on a second activation attempt.
      if (bundle) {
        if (cleanupError) bundle.close("restart");
        else if (published) bundle.close(moduleCleanup && deactivationBarriers.has(module.key) ? "disposed" : "restart");
        else bundle.close();
      }
      if (cleanupError) throw cleanupError;
    });

    if (manifest) await syncInventoryProfileGrants(corePrisma, manifest);
    // Each app checks only its own domain in a serializable transaction.
    // No product merge, stock movement or user impersonation during activation.
    if (isCurrent() && manifest?.metadata?.hubInventory && usesHubProducts(manifest)
        && typeof entry.initializeEmptyHubInventory === "function"
        && process.env.SYSTEM_UPDATE_PROBE_MODE?.trim().toLowerCase() !== "true") {
      const { getSharedInventoryMode, confirmInventorySource } = await import("../../../core/hub/shared-inventory-mode.js");
      const mode = await getSharedInventoryMode();
      if (mode.required && mode.enabled && mode.pendingApps.includes(module.key)
          && (await entry.initializeEmptyHubInventory(database.client)) === true && isCurrent()) {
        await confirmInventorySource(module.key, "CORE_EMPTY_INVENTORY");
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
        customerAccessRuntime?.activate();
        hubRuntime?.activate();
    hubTreeRuntime?.activate();
        hubInventoryRuntime?.activate();
        moduleServicesRuntime?.activate();
        domainMessageRuntime?.activate();
        networkRequestRuntime.activate();
        twoFactorProviderRuntime.activate();
      },
    );
    if (!published) return cancelledModuleLoad(module);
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
    if (!published && registrationCleanup) {
      await Promise.resolve(registrationCleanup()).catch(() => undefined);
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
    if (!published) {
      dependencies?.deregister();
      bundle?.close();
    }
  }
}

async function ensureModuleLoaded(
  module: InstalledModuleSummary,
  retryFailed = false,
  observedGeneration = loadGenerations.current(module.key),
) {
  const deactivation = deactivationBarriers.get(module.key);
  if (deactivation) await deactivation;
  if (loadGenerations.current(module.key) !== observedGeneration) return cancelledModuleLoad(module);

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
  if (previous?.configuration !== configuration && previous?.result.status === "loaded"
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
    await dynamicRuntime.deactivate(module.key).catch(() => undefined);
    managedRuntimeKeys.delete(module.key);
    return recordRuntimeModule(restartRequired);
  }

  const lease = loadGenerations.begin(module.key);
  const promise = loadModule(module, lease.isCurrent)
    .then(async (result) => {
      if (result.error === LOAD_CANCELLED) return result;
      moduleAttempts.set(module.key, { configuration, result });
      if (result.status === "loaded") {
        managedRuntimeKeys.add(module.key);
      } else {
        managedRuntimeKeys.delete(module.key);
        await dynamicRuntime.deactivate(module.key).catch(() => undefined);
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
  const previous = deactivationBarriers.get(key);
  // The first invalidation happens synchronously, before this function can
  // yield. A register() already in progress therefore observes a stale lease
  // before it can publish its router.
  const immediatelyInvalidated = previous ? null : loadGenerations.invalidate(key);
  const operation = (async () => {
    let olderLoadsSettled = immediatelyInvalidated;
    if (previous) {
      await previous.catch(() => undefined);
      olderLoadsSettled = loadGenerations.invalidate(key);
    }
    let cleanupError: unknown;
    try {
      await dynamicRuntime.deactivate(key);
    } catch (error) {
      cleanupError = error;
    }
    await olderLoadsSettled;
    try {
      await dynamicRuntime.deactivate(key);
    } catch (error) {
      cleanupError ||= error;
    }
    lastLoadedModules = lastLoadedModules.filter((entry) => entry.key !== key);
    recordModuleDiagnostic(key, { status: "unloaded", phase: "deactivate" });
    managedRuntimeKeys.delete(key);
    if (cleanupError) throw cleanupError;
  })();
  deactivationBarriers.set(key, operation);
  try {
    await operation;
  } finally {
    if (deactivationBarriers.get(key) === operation) deactivationBarriers.delete(key);
  }
}

export async function registerModules(app: HttpSurface) {
  registerUsersNetworkDataAdapter();
  attachRuntime(app);
  // A failed registry read must stop module startup with its real error. The
  // former empty-list fallback started a partial server and later exposed
  // every feature route as a misleading 404.
  const rows = await listInstalledModulesStrict();
  const runtime = getSystemRuntimeConfig();
  // Repeat the check with the candidate's actual contracts and registry,
  // including when the update was queued by a previous Core generation.
  if (runtime.updateProbeMode) {
    const plan = planCoreUpgrade(runtime.version, rows, await listModuleManifests());
    if (!plan.ok) throw new Error("CORE_MODULE_INCOMPATIBLE:" + plan.incompatible.map(m => m.key).join(","));
  }
  const modules = rows.filter(module => module.installed && module.enabled);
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
    if (runtime.updateProbeMode && (result.status === "error" || result.version !== module.version ||
        (result.status === "skipped" && module.backendEntry))) {
      throw new Error("CORE_MODULE_PROBE_FAILED:" + module.key);
    }
    if (result.status === "error") {
      console.error(
        `[module:${module.key}] Modulstart fehlgeschlagen: ${result.error || "Unbekannter Fehler"}`,
      );
    }
  }

  return lastLoadedModules;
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
