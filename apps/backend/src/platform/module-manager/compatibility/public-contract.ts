/**
 * Used both by the host and by standalone project checks. Keep this module
 * portable. Inputs are manifest data, never executable provider code.
 */
import { isDeepStrictEqual as equal } from "node:util";

type Fields = Record<string, unknown>;
function obj(value: unknown): Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function contains(previous: unknown, next: unknown): boolean {
  if (!Array.isArray(previous)) return previous === undefined || equal(previous, next);
  return previous.every(item => list(next).some(candidate => equal(item, candidate)));
}

// An old request must still be valid. Permit extra optional properties on a
// previously closed object. Unknown validation changes require a separate route.
function acceptsSchema(previous: unknown, next: unknown): boolean {
  if (equal(previous, next)) return true;
  if (!previous || !next) return false;
  const {properties: before, required: oldRequired, items: oldItems, ...oldRules} = obj(previous);
  const {properties: after, required, items, ...rules} = obj(next);
  if (!equal(oldRules, rules) || !contains(required, oldRequired) ||
      !acceptsSchema(oldItems, items)) return false;
  if (oldRules.additionalProperties !== false &&
      Object.keys(obj(after)).some(name => !Object.hasOwn(obj(before), name))) return false;
  return Object.entries(obj(before)).every(([name, schema]) =>
    Object.hasOwn(obj(after), name) && acceptsSchema(schema, obj(after)[name]));
}

function acceptsBody(previous: unknown, next: unknown): boolean {
  if (equal(previous, next)) return true;
  if (!previous || !next || typeof previous !== "object" || typeof next !== "object") return false;
  const {maxBytes: oldLimit, schema: oldSchema, ...oldShape} = obj(previous);
  const {maxBytes: limit, schema, ...shape} = obj(next);
  return equal(oldShape, shape) && (equal(oldLimit, limit) ||
    (typeof oldLimit === "number" && typeof limit === "number" && limit >= oldLimit)) &&
    acceptsSchema(oldSchema, schema);
}

function routeKey(route: Fields) { return String(route.method) + " " + String(route.path); }

function compareRpc(oldRpc: unknown, newRpc: unknown, issues: string[]) {
  if (oldRpc === undefined) return;
  // Some older registries stored only the contract path. Never read a path
  // from that database row. The development check uses the complete snapshot.
  if (typeof oldRpc === "string") {
    if (!newRpc) issues.push("Die bisherige RPC-Schnittstelle fehlt.");
    return;
  }
  const old = obj(oldRpc), next = obj(newRpc);
  if (old.schemaVersion !== next.schemaVersion || old.moduleId !== next.moduleId ||
      old.basePath !== next.basePath || Number(next.maxBodyBytes ?? 262144) < Number(old.maxBodyBytes ?? 262144)) {
    issues.push("RPC-Version, Modul, Basispfad oder Größenlimit sind nicht abwärtskompatibel.");
    return;
  }
  const routes = new Map<string, Fields>();
  for (const route of list(next.routes).map(obj)) {
    const key = routeKey(route);
    if (routes.has(key)) issues.push("Ein RPC-Aufruf ist doppelt deklariert.");
    routes.set(key, route);
  }
  for (const route of list(old.routes).map(obj)) {
    const key = routeKey(route), candidate = routes.get(key);
    if (!candidate || route.idempotency !== candidate.idempotency ||
        route.responseType !== candidate.responseType || !contains(route.query, candidate.query) ||
        !contains(route.headers, candidate.headers) || !acceptsBody(route.body, candidate.body)) {
      issues.push("Bisherigen RPC-Aufruf erhalten: " + key.slice(0, 180));
    }
  }
}

function serviceKey(service: Fields) {
  return JSON.stringify([service.provider, service.id, service.version, service.permission]);
}

/** Compare in the direction released consumer -> new provider. Only published
 * interfaces are pinned. File names, private implementation, release counters,
 * unrelated settings and the ordering of declarations can change. */
export function publicContractIssues(previous: unknown, next: unknown): string[] {
  const old = obj(previous), candidate = obj(next);
  if (!old.key || old.key !== candidate.key || old.kind !== candidate.kind) {
    return ["Die bisherige Modulkennung und der Modultyp müssen erhalten bleiben."];
  }
  const issues: string[] = [];
  const before = obj(old.metadata), after = obj(candidate.metadata);
  const front = obj(old.frontend), nextFront = obj(candidate.frontend);
  if (!contains(old.provides, candidate.provides)) issues.push("Eine bisher angebotene Funktion fehlt.");
  const offeredRights = (m: Fields) => Array.isArray(m.permissions) ? m.permissions : obj(m.permissions).provides;
  if (!contains(offeredRights(old), offeredRights(candidate))) issues.push("Eine öffentliche Berechtigung fehlt.");
  for (const profile of list(before.accessProfiles).map(obj)) {
    if (!list(after.accessProfiles).map(obj).some(p => p.key === profile.key && p.usage === profile.usage)) {
      issues.push("Ein bisheriges Zugriffsprofil fehlt oder hat seinen Geltungsbereich geändert.");
    }
  }
  if ((before.requiresAuth === true && after.requiresAuth !== true) ||
      (obj(old.security).requiresAuth === true && obj(candidate.security).requiresAuth !== true))
    issues.push("Die Anmeldepflicht des bisherigen Pakets muss erhalten bleiben.");
  for (const name of ["mountPath", "route", "integration", "transport", "publicEntry", "memberEntry"]) {
    if (front[name] !== undefined && front[name] !== nextFront[name]) issues.push("Frontend-Anbindung geändert: " + name);
  }
  if (!contains(obj(before.moduleServices).connections, obj(after.moduleServices).connections))
    issues.push("Eine bisherige Modulverbindung fehlt.");
  if (before.moduleServices && !list(candidate.dependsOn).includes("core.module-services"))
    issues.push("Die bisherigen Moduldienste sind nicht mehr angebunden.");
  for (const name of ["provides", "consumes"]) {
    const offered = new Map<string, Fields>();
    for (const service of list(obj(after.moduleServices)[name]).map(obj)) {
      const key = serviceKey(service);
      if (offered.has(key)) issues.push("Ein Dienst ist mit derselben Version doppelt deklariert.");
      offered.set(key, service);
    }
    for (const original of list(obj(before.moduleServices)[name]).map(obj)) {
      const replacement = offered.get(serviceKey(original));
      if (!replacement || replacement.control !== original.control ||
          !contains(original.operations, replacement.operations)) {
        issues.push("Dienst mit bisherigen Operationen und Rechten erhalten: " +
          String(original.id).slice(0, 80) + " " + String(original.version).slice(0, 100));
      }
    }
  }
  if (!contains(before.extensionContracts, after.extensionContracts))
    issues.push("Eine veröffentlichte Erweiterungsschnittstelle fehlt.");
  for (const [field, value] of Object.entries(obj(before.extensionTarget))) {
    if (!equal(value, obj(after.extensionTarget)[field])) issues.push("Das bisherige Erweiterungsziel fehlt: " + field);
  }
  for (const field of ["hubProducts", "hubTree", "hubInventory", "customerAccess", "accessContract"]) {
    const a = obj(before[field]), b = obj(after[field]);
    if ((a.contractVersion && a.contractVersion !== b.contractVersion) || !contains(a.operations, b.operations))
      issues.push("Bisherige Schnittstelle und Operationen erhalten: " + field);
  }
  compareRpc(front.rpcContract, nextFront.rpcContract, issues);
  return [...new Set(issues)];
}
