import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { isModulePackageRelativePath } from "../module-entry-containment.js";

/** Runtime installation accepts prebuilt code only. Package scripts and npm
 * lifecycle hooks belong to the separate, explicitly authorized build pipeline;
 * neither an environment flag nor an add-on manifest may run them inside Core.
 * This compatibility helper checks presence only, never grants execution trust.
 */
export async function ensureModuleBackendBuild({ moduleKey, packageRoot, backendEntry }: {
  moduleKey: string; packageRoot: string; backendEntry: string;
}): Promise<boolean> {
  const fail = (code: string): never => { throw Object.assign(new Error(code), { code, moduleKey }); };
  if (!isModulePackageRelativePath(backendEntry)) fail("MODULE_BACKEND_ENTRY_OUTSIDE_PACKAGE");
  const root = realpathSync(packageRoot), candidate = path.resolve(root, backendEntry);
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) fail("MODULE_BACKEND_ENTRY_OUTSIDE_PACKAGE");
  const parts = relative.split(path.sep); let cursor = root;
  for (const [index, segment] of parts.entries()) {
    cursor = path.join(cursor, segment);
    let state;
    try { state = lstatSync(cursor); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") fail("MODULE_PRECOMPILED_BACKEND_REQUIRED");
      throw error;
    }
    if (state.isSymbolicLink() || (index === parts.length - 1 ? !state.isFile() || state.nlink !== 1 : !state.isDirectory()))
      fail("MODULE_BACKEND_ENTRY_UNSAFE");
  }
  if (realpathSync(candidate) !== candidate) fail("MODULE_BACKEND_ENTRY_UNSAFE");
  return true;
}
