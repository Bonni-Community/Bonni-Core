import * as nodeModule from "node:module";
import { realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { ModuleManifestSummary } from "../types.js";

// Only these two x packages ship a closed esbuild entry. A normal entry
// may import arbitrary sibling modules cached by Node and still needs restart.
const locations = new Map([
  ["app.stueberlapp", new Set(["app/stueberlapp"])],
  ["addon.gourmet", new Set(["addons/gourmet", "add-on/gourmet", "addon/gourmet"])],
]);
const disposed = new Map<string, string>();
const restartRequired = new Set<string>();
export function hasDisposedBundle(key: string) {
  return disposed.has(key);
}

export async function bindRuntimeBundle(
  key: string, manifest: ModuleManifestSummary | null,
  resolved: { installPath: string; backendEntry: string; entryPath: string },
  hash: string,
) {
  if (restartRequired.has(key)) throw new Error("MODULE_RUNTIME_RESTART_REQUIRED");
  const previous = disposed.get(key);
  if (!locations.has(key) || manifest?.metadata?.coreLine !== "x"
      || manifest.key !== key || manifest.kind !== key.split(".")[0]
      || !locations.get(key)?.has(resolved.installPath) || resolved.installPath !== manifest.sourcePath
      || manifest.backend?.entry !== "backend/dist/registerFeatureModule.js"
      || resolved.backendEntry !== manifest.backend.entry || typeof nodeModule.registerHooks !== "function") {
    if (previous) throw new Error("MODULE_RUNTIME_RESTART_REQUIRED");
    return undefined;
  }
  const path = pathToFileURL(await realpath(resolved.entryPath)).href;
  if (previous && previous !== path) throw new Error("MODULE_RUNTIME_RESTART_REQUIRED");
  const url = path + "?bonni=" + hash;
  // An installed add-on may be outside the Core's node_modules tree. Share
  // exactly the host's HTTP implementation. No imports from a package-local
  // dependency graph are allowed for independently replaceable entries.
  const hooks = nodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL !== url && context.parentURL !== path) return next(specifier, context);
      if (specifier === "@bonni/core-http") return next(specifier, { ...context, parentURL: import.meta.url });
      if (nodeModule.isBuiltin(specifier)) return next(specifier, context);
      throw new Error("MODULE_RUNTIME_SINGLE_FILE_REQUIRED:" + key);
    },
  });
  let closed = false;
  return {
    url,
    published() { disposed.delete(key); },
    close(state?: "disposed" | "restart") {
      if (closed) return;
      closed = true;
      hooks.deregister();
      if (state === "disposed") disposed.set(key, path);
      if (state === "restart") {
        disposed.delete(key);
        restartRequired.add(key);
      }
    },
  };
}
