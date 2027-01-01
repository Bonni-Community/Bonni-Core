import { registerHooks } from "node:module";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ModuleManifestSummary } from "../types.js";
import { reviewedCurrentBuildCoreProfile } from "../compatibility/core-module-api.js";
import { CORE_X_VERSION, CORE_X_REVIEWED_PROFILE_BASE } from "@bonni/core-contracts";
import { resolveBonniProjectRoot } from "../project-root.js";

// An installed SYSTEM may sit outside both Core slots. Supply only the host
// packages used by these backends. App-private code stays in the app tree.
const nest = ["reflect-metadata", "@nestjs/common", "@nestjs/core"];
const http = [...nest, "@nestjs/platform-fastify", "@fastify/helmet"];
const feature = "backend/dist/registerFeatureModule.js";
const xVersion = /^\d+\.\d+\.\d+-x-DEV\.?\d+$/i;
const profiles = new Map([
  ["addon.hub", { domain:"hub", entry:"backend/dist/registerModule.js", dependencies:nest }],
  ["addon.capture", { domain:"capture", entry:feature, dependencies:nest }],
  ["app.kontorapp", { domain:"kontor", entry:feature, dependencies:[...http,"@napi-rs/canvas"] }],
  ["app.hocketapp", { domain:"hocket", entry:feature, dependencies:http }],
  ["app.worksapp", { domain:"works", entry:feature, dependencies:http }],
  ["app.ressortapp", { domain:"ressort", entry:"backend/dist/runtime.js", dependencies:[...http,"@fastify/rate-limit","zod"] }],
]);

export async function bindRuntimeDependencies(
  key: string, manifest: ModuleManifestSummary | null,
  resolved: { installPath: string; backendEntry: string; entryPath: string },
  version: string,
) {
  const profile = profiles.get(key);
  // The reviewed x dependencies also serve this exact stable release. Do not
  // infer future stable compatibility from the development-version format.
  const production124 = version === "0.1.24"
    || (version === CORE_X_VERSION && CORE_X_REVIEWED_PROFILE_BASE === "0.1.24");
  if (!profile || !manifest || manifest.key !== key || manifest.kind !== key.split(".")[0]
      || (!xVersion.test(version) && !production124)) return;
  const { minimumCoreVersion = null, maximumCoreVersion = null } = manifest.compatibility ?? {};
  const declared = manifest.metadata?.database;
  const prefixes = manifest.kind === "addon" ? ["addons","add-on","addon"] : ["app","apps"];
  if (declared?.mode !== "scoped-v1" || declared.domain !== profile.domain ||
      manifest.backend?.entry !== profile.entry || resolved.backendEntry !== profile.entry ||
      resolved.installPath !== manifest.sourcePath ||
      !prefixes.some(prefix => resolved.installPath === prefix + "/" + key.split(".")[1])) return;
  if (key === "app.worksapp" || key === "app.ressortapp") {
    if (!reviewedCurrentBuildCoreProfile(manifest,version,minimumCoreVersion,maximumCoreVersion)) return;
  } else if (!xVersion.test(minimumCoreVersion ?? "") && !(production124 && minimumCoreVersion === "0.1.24")) return;

  const root = path.join(await realpath(resolveBonniProjectRoot()), resolved.installPath);
  const entry = path.join(root, profile.entry);
  if (await realpath(resolved.entryPath) !== entry) throw new Error("MODULE_RUNTIME_ENTRY_OUTSIDE_PACKAGE");
  const prefix = pathToFileURL(path.join(root,"backend/dist") + path.sep).href;
  const contracts = new Map<string,string>();
  if (key === "app.worksapp") {
    for (const name of ["meter-evidence","trip-gaps","hub-inventory-v1"]) {
      const file = path.join(root,"contracts/dist",name+".js");
      if (await realpath(file) !== file || !(await stat(file)).isFile()) throw new Error("MODULE_RUNTIME_INVALID_CONTRACT");
      contracts.set("@bonni/works-contracts/" + name,pathToFileURL(file).href);
    }
  }
  return registerHooks({
    resolve(specifier,context,next) {
      if (!context.parentURL?.startsWith(prefix) || context.parentURL.slice(prefix.length).includes("node_modules/")) {
        return next(specifier,context);
      }
      const local = contracts.get(specifier);
      if (local) return { url:local, shortCircuit:true };
      if (!profile.dependencies.includes(specifier)) return next(specifier,context);
      // Keep native package resolution first. Do not mask broken exports,
      // unsupported versions or errors raised when the dependency is loaded.
      try { return next(specifier,context); }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ERR_MODULE_NOT_FOUND") throw error;
        return next(specifier,{...context,parentURL:import.meta.url});
      }
    },
  });
}
