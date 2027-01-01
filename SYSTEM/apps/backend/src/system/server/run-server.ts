import { assertRestoreBootAllowedSync } from "../../../scripts/backup/restore-launch-gate.mjs";
import { barRealtime } from '../../core/realtime/bar-realtime.js';
import { barRealtimeProvider } from '../../core/realtime/bar-realtime-provider.js';
import { disposeExternalAddonRuntimes } from '../../platform/module-manager/external-runtime/runtime-registry.js';
import { stopRuntimeModuleLoads } from '../../platform/module-manager/loader/index.js';
import { sealModuleImagePreparation, disposeModuleImageLifetime } from '../../platform/module-manager/security/module-image-root.js';
import { disposeFirstPartyExecutionImages } from '../../platform/module-manager/security/first-party-execution-image.js';
import "../integrity/core-integrity-bootstrap.js";
import {startAppUpdateChecker,stopAppUpdateChecker} from "../../platform/module-manager/distribution/app-distribution.routes.js";
import { startErasureCycleWorker } from "../../platform/auth/users/erasure-cycle.service.js";
import { startLoginDiagnosticsCleanup } from "../../platform/auth/login-diagnostics.js";
import type { Server } from "node:http";

import { createLocalSystemApp, createPlatformApp } from "../routes/create-system-app.js";
import { env } from "../../core/config/config.js";
import {
  disconnectPrismaClients,
  getDatabaseOperationStatus,
  initializeDatabaseRouting,
} from "../../core/database/database.js";
import { logger } from "../../core/logger/logger.js";
import { getSystemRuntimeConfig } from "../runtime/index.js";
import { preloadPersonalDataMasterKeyIfConfigured } from "../../platform/security/crypto/index.js";
import {
  scheduleEmergencyAutoStart,
  stopEmergencyBackend,
} from "../../platform/security/control/emergency-backend/index.js";
import { startCoreUpdateScheduler } from "../routes/control-api/update-center/index.js";
import { startSystemResourceHistory, stopSystemResourceHistory } from "../routes/control-api/monitoring/resource.service.js";
import { startWebBridgeWorker, stopWebBridgeWorker } from "../../core/web-bridge/service.js";
import { seedSystemDatabase } from "../database/seed-system.js";
import { applyHttpServerPolicy } from "./http-server-policy.js";
import {
  beginBoundedServerDrain,
  completeLocalSupervisorShutdown,
  isLocalUpdateSupervisorProcess,
  isLocalCandidateSupervisorProcess,
  allowsLocalSupervisorShutdown,
  sendIpcMessageAndWait,
} from "./local-supervisor-shutdown.js";
import { handleFinanceUpgradeMessage } from './finance-upgrade-ipc.js';
import { stopModuleLifecycle, prepareFinanceReceiverUpgrade, releaseFinanceReceiverUpgrade, recoverFinanceReceiverUpgrade } from '../../platform/module-manager/install/module-install.service.js';

function errorDetails(error: unknown) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }

  return { message: String(error) };
}

const runtime = getSystemRuntimeConfig();
const servers: Server[] = [];
let shuttingDown = false;
let startupWork: Promise<void> = Promise.resolve();
const startupListeners: Promise<void>[] = [];
let startupListenerDrainFailed = false;
const localUpdateSupervisorChild = isLocalUpdateSupervisorProcess({
  nodeEnv: env.NODE_ENV,
  slotRole: runtime.slotRole,
  supervisorFlag: process.env.BONNI_LOCAL_UPDATE_SUPERVISOR,
  connected: Boolean(process.connected),
});
const localCandidateSupervisorChild = isLocalCandidateSupervisorProcess({
  nodeEnv: env.NODE_ENV, slotRole: runtime.slotRole,
  supervisorFlag: process.env.BONNI_LOCAL_UPDATE_SUPERVISOR, connected: Boolean(process.connected),
});

function registerServer(server: Server) {
  applyHttpServerPolicy(server);
  servers.push(server);
  return server;
}

/** HttpSurface starts Nest/Fastify asynchronously after returning its raw
 * Node server. Track that work so an early close cannot be mistaken for proof
 * that a still-initializing listener will never open later. */
function registerStartupServer(start: (ready: () => void) => Server, onStarted: () => void): Server {
  if (shuttingDown) throw Object.assign(new Error('SERVER_STARTUP_STOPPING'), { code: 'SERVER_STARTUP_STOPPING' });
  let completed!: () => void, failed!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => { completed = resolve; failed = reject; });
  startupListeners.push(ready);
  void ready.catch(() => undefined);
  let server: Server | undefined, callbackBeforeReturn = false;
  const onError = (error: Error) => { failed(error); };
  const complete = () => {
    if (!server) { callbackBeforeReturn = true; return; }
    server.removeListener('error', onError);
    if (shuttingDown) {
      // A close issued before native app.listen() completed may have reported
      // ERR_SERVER_NOT_RUNNING. Close the now-real listener before settling.
      void beginBoundedServerDrain([server]).then(() => completed(), error => {
        startupListenerDrainFailed = true; failed(error);
      });
      return;
    }
    try { onStarted(); completed(); } catch (error) { failed(error); }
  };
  try {
    server = registerServer(start(complete));
    server.once('error', onError);
    if (callbackBeforeReturn) complete();
    return server;
  } catch (error) { failed(error); throw error; }
}

type ShutdownTrigger = NodeJS.Signals | "SUPERVISOR_UPDATE" | "SUPERVISOR_DISCONNECT";

function requiresLocalProcessTreeShutdown(signal: ShutdownTrigger) {
  return localUpdateSupervisorChild
    && (signal === "SUPERVISOR_UPDATE" || signal === "SUPERVISOR_DISCONNECT");
}

async function sendSupervisorShutdownMessage(
  type: "BONNI_BACKEND_SHUTDOWN_ACCEPTED" | "BONNI_BACKEND_SHUTDOWN_COMPLETE",
  requestId?: string,
) {
  if (!process.connected || typeof process.send !== "function") {
    throw new Error(`SUPERVISOR_IPC_UNAVAILABLE:${type}`);
  }
  await sendIpcMessageAndWait(
    (message, callback) => process.send!(message, callback),
    { type, requestId },
  );
}

async function shutdown(signal: ShutdownTrigger, requestId?: string) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  // Every admission gate closes before the first await. Rejected drains are
  // collected immediately, so no early cleanup rejection becomes unhandled.
  const admissionDrains = Promise.allSettled([
    stopModuleLifecycle(), stopRuntimeModuleLoads(), sealModuleImagePreparation(),
  ]);
  const disconnectRuntime = async () => {
    // Seed, bundled provisioning and native listener startup are not module
    // loads. Their complete continuations must end before disconnect/ACK.
    await Promise.allSettled([startupWork]);
    if (startupListenerDrainFailed) throw new Error('SERVER_STARTUP_DRAIN_UNCONFIRMED');
    await beginBoundedServerDrain(servers);
    const results = await admissionDrains;
    if (results.some(result => result.status === 'rejected')) throw new Error('MODULE_RUNTIME_DRAIN_UNCONFIRMED');
    await disposeExternalAddonRuntimes();
    await disconnectPrismaClients();
    // ESM graphs and lazy native database readers retain their private images
    // until runtime work and every database client have ended.
    await disposeFirstPartyExecutionImages();
    await disposeModuleImageLifetime();
  };
  stopSystemResourceHistory();
  await stopAppUpdateChecker();
  barRealtime.dispose();
  await barRealtimeProvider.dispose();
  await stopWebBridgeWorker();

  const metadata = {
    signal,
    runtime: {
      slotName: runtime.slotName,
      slotRole: runtime.slotRole,
      version: runtime.version,
    },
    openServers: servers.length,
  };

  logger.info("Backend graceful shutdown requested", {
    module: "server",
    ...metadata,
  });

  let serverDrain;
  if (requiresLocalProcessTreeShutdown(signal)) {
    const completed = await completeLocalSupervisorShutdown({
      servers,
      stopEmergency: () => stopEmergencyBackend(
        signal === "SUPERVISOR_UPDATE"
          ? "local-source-update"
          : "local-source-supervisor-disconnected",
      ),
      verifyEmergency: (result) => {
        const emergency = result as Awaited<ReturnType<typeof stopEmergencyBackend>>;
        if (emergency.health?.reachable !== false) {
          throw new Error("LOCAL_EMERGENCY_BACKEND_STOP_NOT_VERIFIED");
        }
      },
      disconnectPrisma: disconnectRuntime,
    });
    serverDrain = completed.serverDrain;
    const emergency = completed.emergencyResult as Awaited<ReturnType<typeof stopEmergencyBackend>>;
    logger.info("Lokal verwaltetes Emergency-Backend vor Core-Stopp beendet", {
      module: "emergency-control",
      signal,
      stopped: emergency.stopped,
      reason: emergency.reason,
    });
  } else {
    serverDrain = await beginBoundedServerDrain(servers);
    await disconnectRuntime();
  }

  logger.info("Backend graceful shutdown completed", {
    module: "server",
    runtime: metadata.runtime,
    serverDrain,
  });

  if (signal === "SUPERVISOR_UPDATE") {
    // ACK und COMPLETE werden erst nach Listener-Drain, nachgewiesenem Ende
    // des Emergency-Prozessbaums und Prisma-Disconnect bestätigt versendet.
    // Der send-Callback ist die letzte Barriere vor process.exit(), damit die
    // Supervisor-Nachricht nicht im IPC-Puffer verloren geht.
    await sendSupervisorShutdownMessage("BONNI_BACKEND_SHUTDOWN_ACCEPTED", requestId);
    await sendSupervisorShutdownMessage("BONNI_BACKEND_SHUTDOWN_COMPLETE", requestId);
  }

  process.exit(0);
}

function requestShutdown(signal: ShutdownTrigger, requestId?: string) {
  void shutdown(signal, requestId).catch((error) => {
    logger.error("Backend graceful shutdown failed; process remains fail-closed", {
      module: "server",
      signal,
      requestId,
      error: errorDetails(error),
    });
    // Insbesondere bei einem fehlgeschlagenen Emergency-Stopp werden weder
    // Prisma/npm-ci freigegeben noch COMPLETE oder ein erfolgreicher Exit
    // signalisiert. Der Supervisor muss den Auftrag damit sicher abbrechen.
    process.exitCode = 1;
  });
}

process.on("message", (message: unknown) => {
  void handleFinanceUpgradeMessage(message, {
    authorized: () => localUpdateSupervisorChild && Boolean(process.connected) && !shuttingDown,
    prepare: prepareFinanceReceiverUpgrade,
    release: releaseFinanceReceiverUpgrade,
    send: (reply) => sendIpcMessageAndWait((value, callback) => process.send!(value as Parameters<NonNullable<typeof process.send>>[0], callback), reply),
  }).catch(() => {
    // A missing IPC reply cannot authorize a cutover. The durable module gate
    // remains in place for an exact retry or startup recovery.
    process.exitCode = 1;
  });
  if (
    !message
    || typeof message !== "object"
    || !("type" in message)
    || message.type !== "BONNI_SUPERVISOR_SHUTDOWN"
    || !("reason" in message)
    || !allowsLocalSupervisorShutdown({
      nodeEnv: env.NODE_ENV, slotRole: runtime.slotRole,
      supervisorFlag: process.env.BONNI_LOCAL_UPDATE_SUPERVISOR, connected: Boolean(process.connected),
    }, message.reason)
  ) {
    return;
  }

  const requestId = "requestId" in message && typeof message.requestId === "string"
    ? message.requestId
    : undefined;
  requestShutdown("SUPERVISOR_UPDATE", requestId);
});

process.once("SIGTERM", (signal) => {
  requestShutdown(signal);
});

process.once("SIGINT", (signal) => {
  requestShutdown(signal);
});

if (localUpdateSupervisorChild || localCandidateSupervisorChild) {
  process.once("disconnect", () => {
    logger.warn("Supervisor-Verbindung unerwartet getrennt; Core wird kontrolliert beendet", {
      module: "server",
      runtime,
    });
    requestShutdown("SUPERVISOR_DISCONNECT");
  });
}

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception", {
    module: "server",
    runtime,
    error: errorDetails(error),
  });
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", {
    module: "server",
    runtime,
    error: errorDetails(reason),
  });
});

async function startServer(): Promise<void> {
  try {
    assertRestoreBootAllowedSync();
    await initializeDatabaseRouting();
    if (shuttingDown) return;
    await recoverFinanceReceiverUpgrade();
    if (shuttingDown) return;

    const localSystemApp = await createLocalSystemApp();
    if (shuttingDown) return;

    registerStartupServer(
      ready => localSystemApp.listen(env.LOCAL_AUTH_PORT, env.LOCAL_AUTH_BIND, ready), () => {
        if (!shuttingDown) startSystemResourceHistory();
        const metadata = {
          surface: "local-system",
          bind: env.LOCAL_AUTH_BIND,
          port: env.LOCAL_AUTH_PORT,
          localAlwaysAvailable: true,
          runtime,
          database: getDatabaseOperationStatus(),
        };

        logger.info("Local System started", {
          module: "server",
          ...metadata,
        });
      },
    );

    try {
      const personalDataMasterKey = preloadPersonalDataMasterKeyIfConfigured();
      if (personalDataMasterKey.loaded) {
        logger.info("Personal-data master key loaded into process memory", {
          module: "security.crypto",
          source: personalDataMasterKey.source,
          sourceHint: personalDataMasterKey.sourceHint,
          fingerprint: personalDataMasterKey.fingerprint,
          runtime,
        });
      }

      // `npm start` must never expose the platform login before the central Core
      // database is actually ready. This idempotent bootstrap uses the very same
      // routed Core client as /api/identity/auth/login: it creates a missing
      // `admin` account, repairs its technical role/provider links and verifies
      // that the login path can read it. Existing passwords and business data are
      // deliberately preserved.
      logger.info("Central login bootstrap started", {
        module: "auth.bootstrap",
        loginName: "admin",
        runtime,
      });
      await seedSystemDatabase();
      if (shuttingDown) return;
      logger.info("Central login bootstrap completed", {
        module: "auth.bootstrap",
        loginName: "admin",
        runtime,
      });

      const app = await createPlatformApp();
      if (shuttingDown) return;

      const onPlatformStarted = () => {
        if (shuttingDown) return;
        const metadata = {
          surface: "platform",
          bind: env.SYSTEM_SERVER_BIND || null,
          port: env.PORT,
          authMode: env.AUTH_MODE,
          oidcEnabled: env.OIDC_ENABLED,
          runtime,
          database: getDatabaseOperationStatus(),
        };

        logger.info("Backend started", {
          module: "server",
          ...metadata,
        });

        if (process.connected && typeof process.send === "function") {
          process.send({
            type: "BONNI_BACKEND_READY",
            runtime: metadata.runtime,
            port: metadata.port,
          });
        }

        if (runtime.slotRole === "active") {
          startLoginDiagnosticsCleanup();
          startErasureCycleWorker();
          startWebBridgeWorker();
          void startAppUpdateChecker().catch(error=>logger.warn("App-Updateprüfung konnte nicht gestartet werden", {module:"app-update",error:errorDetails(error)}));
          const updateScheduler = startCoreUpdateScheduler();
          logger.info("Bonni-Core-Updateprüfung geplant", {
            module: "core-update",
            updateScheduler,
          });
          void scheduleEmergencyAutoStart("active-platform-started")
            .then((schedule) => {
              if (schedule.scheduled || schedule.reason !== "EMERGENCY_DISABLED") {
                logger.info("Emergency-Backend Autostart geprüft", {
                  module: "emergency-control",
                  schedule,
                });
              }
            })
            .catch((error) => {
              logger.warn("Emergency-Backend Autostart konnte nicht geplant werden", {
                module: "emergency-control",
                error: errorDetails(error),
              });
            });
        }
      };

      const platformServer = registerStartupServer(
        ready => env.SYSTEM_SERVER_BIND
          ? app.listen(env.PORT, env.SYSTEM_SERVER_BIND, ready)
          : app.listen(env.PORT, ready),
        onPlatformStarted,
      );
      barRealtime.attach(platformServer);
      barRealtimeProvider.attach(platformServer);
    } catch (error) {
      if (shuttingDown) return;
      const metadata = {
        surface: "platform",
        localSystem: {
          available: true,
          bind: env.LOCAL_AUTH_BIND,
          port: env.LOCAL_AUTH_PORT,
        },
        runtime,
        error: errorDetails(error),
        database: getDatabaseOperationStatus(),
      };

      logger.error("Platform startup failed; local System remains available", {
        module: "server",
        ...metadata,
      });
    }
  } finally {
    // Wait every admitted native startup even if another startup phase failed.
    const results = await Promise.allSettled(startupListeners);
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
}

startupWork = startServer();
await startupWork;
