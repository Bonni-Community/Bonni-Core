import type { ModuleServicesPort } from './module-services-runtime.js';
import type { createCaptureProcessingAuthority } from './processing-authority-runtime.js';
import type { ProcessingAuthorityStore } from './processing-authority-runtime.js';
const denied = (code: string) => Object.assign(new Error(code), { code, statusCode: 503 });
const prefix = 'capture-authority:v1:';
/** No schema migration: Core's existing private SystemSetting JSON storage is
 * part of the routed transaction/mirror/backup domain, never granted to Capture. */
export function createProcessingAuthorityStore(database: { $transaction<T>(work: (transaction: any) => Promise<T>): Promise<T>; systemSetting: any }): ProcessingAuthorityStore {
  return {
    async create(id, value) { await database.$transaction(async tx => { await tx.systemSetting.create({ data: { key: prefix + id, value } }); }); },
    async read(id) { return (await database.systemSetting.findUnique({ where: { key: prefix + id } }))?.value; },
    async remove(id) { await database.$transaction(async tx => { await tx.systemSetting.deleteMany({ where: { key: prefix + id } }); }); },
    async prune(now) { await database.$transaction(async tx => { await tx.systemSetting.deleteMany({ where: { key: { startsWith: prefix }, value: { path: ['expiresAt'], lte: now } } }); }); },
  };
}
export function isCaptureNativeBridge(moduleKey: string, manifest: any): boolean {
  const requested = manifest?.dependsOn?.includes('core.processing-authority');
  const declaration = manifest?.metadata?.captureNativeBridge;
  if (!requested && declaration === undefined) return false;
  if (moduleKey !== 'addon.capture' || declaration !== 'bonni.capture.bridge/v1' || !requested
    || !manifest.dependsOn.includes('core.module-services') || manifest.metadata?.database?.mode !== 'none') throw denied('CAPTURE_NATIVE_BRIDGE_MANIFEST_REQUIRED');
  return true;
}

/** The native bridge receives transport registration and opaque authority only. */
export function createCaptureBridgeRegistration(moduleServices: ModuleServicesPort, authority: ReturnType<typeof createCaptureProcessingAuthority>['runtime']) {
  return Object.freeze({ services: Object.freeze({
    moduleServices: Object.freeze({contractVersion: moduleServices.contractVersion, register: moduleServices.register,
      ...(moduleServices.helfer ? {helfer:moduleServices.helfer} : {})}),
    processingAuthority: authority,
  }) });
}

/** The existing external Capture host has no Core mirror/Agent fence yet. */
export function assertCaptureNativeRouteSupported(route: {
  mode: string; primary: string; configured: {normal:boolean}; writeTargets:{normal:boolean;redundant:boolean};
  degraded:boolean; lastFailure: unknown; maintenance: unknown;
}) {
  if (route.mode !== 'normal' || route.primary !== 'normal' || !route.configured.normal || !route.writeTargets.normal || route.writeTargets.redundant
    || route.degraded || route.lastFailure !== null || route.maintenance !== null) throw denied('CAPTURE_NATIVE_DATABASE_ROUTE_UNSUPPORTED');
}
