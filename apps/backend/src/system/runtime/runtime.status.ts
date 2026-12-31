import { getManagedEmergencyReadiness } from '../../../scripts/runtime/core-x-emergency-lib.mjs';
import { getSystemRuntimeConfig } from "./runtime.config.js";
import { getDatabaseOperationStatus, getServerPrismaClient } from "../../core/database/database.js";
import { getRuntimeJsonFallbackStatus } from "./runtime-json-fallback.service.js";

export type RuntimeHealthState = "live" | "ready" | "degraded" | "unready";

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function checkDatabaseReady() {
  try {
    const prisma = getServerPrismaClient();
    await withTimeout(prisma.$queryRaw`SELECT 1`, 2_000, "database readiness check");

    return {
      ok: true,
      message: "Database connection is ready.",
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export function getRuntimeLiveStatus() {
  const runtime = getSystemRuntimeConfig();
  const now = new Date();

  return {
    ok: true,
    state: "live" satisfies RuntimeHealthState,
    runtime: {
      slotName: runtime.slotName,
      slotRole: runtime.slotRole,
      version: runtime.version,
      imageVersion: runtime.imageVersion,
      updateProbeMode: runtime.updateProbeMode,
      emergencyHoldDays: runtime.emergencyHoldDays,
      bootKeyRequired: runtime.bootKeyRequired,
      startedAt: runtime.startedAt.toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      pid: runtime.pid,
    },
    checkedAt: now.toISOString(),
  };
}

export async function getRuntimeReadyStatus() {
  const live = getRuntimeLiveStatus();
  const [databaseProbe, runtimeJsonFallback, emergency] = await Promise.all([
    checkDatabaseReady(),
    getRuntimeJsonFallbackStatus(),
    getManagedEmergencyReadiness(),
  ]);
  const database = emergency && !emergency.ready ? {ok:false,message:emergency.code || 'EMERGENCY_DATABASE_UNAVAILABLE'} : databaseProbe;
  const notlaufReady = !emergency?.securityDenied && runtimeJsonFallback.active && runtimeJsonFallback.json.ok;
  const ok = database.ok || notlaufReady;

  return {
    ...live,
    ok,
    state: database.ok
      ? ("ready" satisfies RuntimeHealthState)
      : notlaufReady
        ? ("degraded" satisfies RuntimeHealthState)
        : ("unready" satisfies RuntimeHealthState),
    database: {
      ...getDatabaseOperationStatus(),
      ready: database.ok,
      message: database.message,
    },
    runtimeFallback: runtimeJsonFallback,
    notlauf: {
      active: runtimeJsonFallback.active,
      source: runtimeJsonFallback.runtimeSource,
      reason: runtimeJsonFallback.reason,
      restrictions: runtimeJsonFallback.restrictions,
    },
  };
}
