import type { NextFunction, Request, RequestHandler, Response, Router } from '@bonni/core-http';
import { getDiagnosticRequest, isDiagnosticModuleKey } from "../../../core/logger/diagnostic-context.js";

type EnabledModuleKeys = () => Promise<Iterable<string>>;

export type RuntimeModuleCleanup = () => void | Promise<void>;

function onceRuntimeModuleCleanup(cleanup: RuntimeModuleCleanup): RuntimeModuleCleanup {
  let result: Promise<void> | undefined;
  return () => {
    if (result) return result;
    let completed!: () => void;
    let failed!: (error: unknown) => void;
    // Publish the barrier before calling user code, including reentrant disposers.
    result = new Promise<void>((resolve, reject) => { completed = resolve; failed = reject; });
    try { Promise.resolve(cleanup()).then(completed, failed); }
    catch (error) { failed(error); }
    return result;
  };
}

export function normalizeRuntimeModuleCleanup(value: unknown): RuntimeModuleCleanup | undefined {
  if (typeof value === "function") return onceRuntimeModuleCleanup(value as RuntimeModuleCleanup);
  if (value && typeof value === "object" && typeof (value as { dispose?: unknown }).dispose === "function") {
    const disposable = value as { dispose: RuntimeModuleCleanup };
    return onceRuntimeModuleCleanup(() => disposable.dispose());
  }
  return undefined;
}

export type DynamicModuleRuntime = {
  middleware: RequestHandler;
  publish: (
    key: string,
    router: Router,
    cleanup?: RuntimeModuleCleanup,
    isCurrent?: () => boolean,
    beforeCommit?: () => void,
  ) => Promise<boolean>;
  activate: (key: string) => void;
  deactivate: (key: string) => Promise<void>;
  hasRoute: (key: string) => boolean;
};

type RuntimeSlot = {
  active: boolean;
  router: Router;
  cleanup?: RuntimeModuleCleanup;
};

/**
 * Creates one stable HttpSurface mount whose module routers can be published and
 * deactivated at runtime. The callback supplies the already validated live
 * runtime state. Registry/database synchronisation belongs to startup and the
 * explicit activation lifecycle, not to every feature request.
 */
export function createDynamicModuleRuntime(enabledModuleKeys: EnabledModuleKeys): DynamicModuleRuntime {
  const slots = new Map<string, RuntimeSlot>();

  // Retain failed cleanup callbacks even after their route has been removed.
  const retiredCleanups = new Map<string, Set<RuntimeModuleCleanup>>();
  const deactivations = new Map<string, Promise<void>>();

  function deactivateSlot(key: string): Promise<void> {
    const slot = slots.get(key);
    if (slot) {
      slots.delete(key);
      slot.active = false;
      if (slot.cleanup) {
        const callbacks = retiredCleanups.get(key) || new Set<RuntimeModuleCleanup>();
        callbacks.add(slot.cleanup);
        retiredCleanups.set(key, callbacks);
      }
    }
    const pending = deactivations.get(key);
    if (pending) return pending;
    const callbacks = retiredCleanups.get(key);
    if (!callbacks?.size) return Promise.resolve();
    let completed!: () => void;
    let failed!: (error: unknown) => void;
    const barrier = new Promise<void>((resolve, reject) => { completed = resolve; failed = reject; });
    deactivations.set(key, barrier);
    const results = [...callbacks].map(cleanup => {
      try {
        return Promise.resolve(cleanup()).then(() => { callbacks.delete(cleanup); });
      } catch (error) { return Promise.reject(error); }
    });
    void Promise.allSettled(results).then(results => {
      if (!callbacks.size) retiredCleanups.delete(key);
      deactivations.delete(key);
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') failed(failure.reason);
      else completed();
    });
    return barrier;
  }

  function disposeUnpublishedCleanup(key: string, cleanup?: RuntimeModuleCleanup): Promise<void> {
    if (!cleanup) return Promise.resolve();
    const callbacks = retiredCleanups.get(key) || new Set<RuntimeModuleCleanup>();
    callbacks.add(cleanup);
    retiredCleanups.set(key, callbacks);
    try {
      return Promise.resolve(cleanup()).then(() => {
        callbacks.delete(cleanup);
        if (!callbacks.size) retiredCleanups.delete(key);
      });
    } catch (error) { return Promise.reject(error); }
  }

  const middleware: RequestHandler = async (request: Request, response: Response, next: NextFunction) => {
    let enabled: Set<string>;
    try {
      enabled = new Set(await enabledModuleKeys());
      await Promise.all(
        [...slots.keys()].filter((key) => !enabled.has(key)).map((key) => deactivateSlot(key)),
      );
    } catch {
      // Fail closed: an unavailable registry must never leave previously
      // loaded feature routes or their background work reachable.
      await Promise.allSettled([...slots.keys()].map((key) => deactivateSlot(key)));
      next();
      return;
    }

    const candidates = [...slots.entries()].filter(([key, slot]) => slot.active && enabled.has(key));
    const diagnostic = getDiagnosticRequest();
    const originalModuleId = diagnostic?.moduleId;
    let index = 0;

    const dispatch: NextFunction = (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }

      const candidate = candidates[index];
      index += 1;
      if (!candidate) {
        next();
        return;
      }

      const [key, slot] = candidate;
      // Earlier routers may yield before calling next(). Their snapshot must
      // never revive a route that was disabled or replaced in the meantime.
      if (!slot.active || slots.get(key) !== slot) {
        dispatch();
        return;
      }
      if (diagnostic && isDiagnosticModuleKey(key)) diagnostic.moduleId = key;
      slot.router(request, response, (routeError?: unknown) => {
        if (diagnostic && !routeError) {
          if (originalModuleId === undefined) delete diagnostic.moduleId;
          else diagnostic.moduleId = originalModuleId;
        }
        dispatch(routeError);
      });
    };

    dispatch();
  };

  // Expose active route metadata for the host's native Nest controller creation.
  // Dispatch remains in the lifecycle gate above, so stale controller metadata
  // cannot reactivate a disabled or replaced module.
  Object.defineProperty(middleware, "layers", {
    get: () => [...slots.values()].filter(slot => slot.active).flatMap(slot => slot.router.layers),
  });

  return {
    middleware,
    async publish(key, router, cleanup, isCurrent = () => true, beforeCommit) {
      // Map replacement keeps exactly one dispatch slot per module even when
      // an updated package is loaded later in the same process.
      try {
        await deactivateSlot(key);
      } catch (error) {
        await disposeUnpublishedCleanup(key, cleanup).catch(() => undefined);
        throw error;
      }
      if (!isCurrent()) {
        await disposeUnpublishedCleanup(key, cleanup);
        return false;
      }
      try {
        // Capability activation and route publication happen in the same
        // synchronous commit. Add-ons never receive this callback.
        beforeCommit?.();
        slots.set(key, { active: true, router, ...(cleanup ? { cleanup } : {}) });
      } catch (error) {
        await disposeUnpublishedCleanup(key, cleanup).catch(() => undefined);
        throw error;
      }
      return true;
    },
    activate(key) {
      const slot = slots.get(key);
      if (slot) slot.active = true;
    },
    async deactivate(key) {
      await deactivateSlot(key);
    },
    hasRoute(key) {
      return slots.has(key);
    },
  };
}
