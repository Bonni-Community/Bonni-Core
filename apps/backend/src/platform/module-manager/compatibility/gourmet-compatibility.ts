import { isDeepStrictEqual } from "node:util";
import type { InstalledModuleSummary, ModuleManifestSummary, ModuleRpcContract, ModuleRpcRoute } from "../types.js";

const HOST = "app.stueberlapp";
const ADDON = "addon.gourmet";
const UI = "stueberl.extension/v1";
const WAREHOUSE = "stueberl.warehouse.gourmet/v1";
const DELEGATES = ["gourmetRecipe", "gourmetFood", "gourmetCookbook", "gourmetSettings", "gourmetActivity"];

export function isGourmetDatabase(module: ModuleManifestSummary): boolean {
  const db = module.metadata?.database;
  return module.key === ADDON && module.kind === "addon" && db?.mode === "scoped-v1"
    && db.domain === "gourmet" && db.schemaUpgrade?.schema === "bonni.app-schema-upgrade/v1"
    && Array.isArray(db.delegates) && db.delegates.length === DELEGATES.length
    && DELEGATES.every(name => db.delegates.includes(name))
    && !db.coreDelegates?.length && !db.appDelegates?.length;
}

function rpc(module: ModuleManifestSummary): ModuleRpcContract | undefined {
  const f = module.frontend;
  if (f?.integration !== "iframe" || f.transport !== "opaque-rpc-v1") return;
  const c = f.rpcContract;
  if (c && typeof c === "object" && c.moduleId === module.key && c.schemaVersion === "bonni.module-rpc/v1"
      && Array.isArray(c.routes) && c.routes.length) return c;
}

function forwards(host: ModuleRpcRoute | undefined, required: ModuleRpcRoute, path: string): boolean {
  if (!host) return false;
  const expected = { ...required, path };
  // A larger transport limit in the host is additive. The add-on still
  // enforces its original limit. Never relax the verb, body schema or headers.
  if (typeof host.body === "object" && typeof required.body === "object" &&
      host.body?.maxBytes && required.body?.maxBytes && host.body.maxBytes >= required.body.maxBytes) {
    expected.body = { ...required.body, maxBytes: host.body.maxBytes };
  }
  return isDeepStrictEqual(host, expected);
}

/** Check the candidate against the OTHER installed module. Never require
 * equal package versions or replace the other module during an update. */
export function gourmetCompatibilityIssues(
  candidate: ModuleManifestSummary,
  installed: ReadonlyMap<string, InstalledModuleSummary>,
  manifests: ReadonlyMap<string, ModuleManifestSummary>,
): string[] {
  if (candidate.key !== HOST && candidate.key !== ADDON) return [];
  const hostUpdate = candidate.key === HOST;
  if (hostUpdate && !installed.get(ADDON)?.enabled) return [];
  const host = hostUpdate ? candidate : manifests.get(HOST);
  const gourmet = hostUpdate ? manifests.get(ADDON) : candidate;
  if (!host || !gourmet || !installed.get(hostUpdate ? ADDON : HOST)?.installed)
    return ["Gourmet benötigt die installierte StüberlApp x und beide prüfbaren Paketbeschreibungen."];
  const target = gourmet.metadata?.extensionTarget as Record<string, unknown> | undefined;
  if (gourmet.metadata?.coreLine !== "x" || host.metadata?.coreLine !== "x" ||
      !isGourmetDatabase(gourmet) || target?.moduleKey !== HOST || target.area !== "gourmet" ||
      target.contract !== UI || target.warehouseContract !== WAREHOUSE || !gourmet.dependsOn?.includes(HOST))
    return ["Gourmet und StüberlApp benötigen die x-Linie sowie die Erweiterungs- und Lagerschnittstellen v1."];
  // Initial Stüberl x packages publish their v1 forwarding table directly.
  // If an explicit contract list exists, v1 must still be among the supported versions.
  const offered = host.metadata?.extensionContracts;
  if (offered !== undefined && (!Array.isArray(offered) || !offered.includes(UI) || !offered.includes(WAREHOUSE)))
    return ["Die StüberlApp bietet die von Gourmet benötigten Schnittstellen v1 nicht mehr an."];
  const permissions = host.permissions;
  if (!host.provides?.includes("stueberl.warehouse") || !permissions || Array.isArray(permissions)
    || !["member", "manager"].every(role => permissions.provides?.includes("module.app-stueberlapp." + role)))
    return ["Gourmet benötigt das Stüberl-Lager und die Mitglieder- und Managerrechte."];
  const required = rpc(gourmet), available = rpc(host);
  if (!required || !available || required.basePath !== "/api/addons/gourmet" ||
      available.basePath !== "/api/apps/stueberlapp" || (available.maxBodyBytes ?? 0) < (required.maxBodyBytes ?? 0))
    return ["Die freigegebenen Gourmet-Aufrufe oder die Größenlimits der StüberlApp passen nicht zusammen."];
  const routes = new Map(available.routes.map(r => [r.method + " " + r.path, r]));
  for (const route of required.routes) {
    const path = required.basePath + route.path;
    if (!forwards(routes.get(route.method + " " + path), route, path))
      return ["Die StüberlApp unterstützt den Gourmet-Aufruf " + route.method + " " + path + " nicht in der benötigten Form."];
  }
  return [];
}
