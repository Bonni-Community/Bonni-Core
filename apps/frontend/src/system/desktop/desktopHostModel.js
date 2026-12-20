import { canOpenLaunchTarget, getAssignedTargets, normalizeLaunchTarget } from "../auth/accessPolicy.js";
import { featureModuleDisplayName, featureModuleId, isFeatureModuleActive } from "../feature-modules/featureModuleApi.js";

/** Local desktop preferences belong to one account on one Core, never to an app. */
export function desktopOwnerKey(user, shell, origin = globalThis.location?.origin || "") {
  const account = String(user?.accountId || user?.id || "");
  if (!account) return "";
  const core = shell?.system?.id || shell?.core?.id || shell?.coreId || "";
  const organization = shell?.desktopScope?.organizationId || shell?.identity?.organizationId || user?.organizationId || user?.tenantId
    || shell?.organization?.id || shell?.tenantId || "";
  return JSON.stringify([String(origin), String(core), String(organization), account]);
}

/** Assignment alone cannot turn an unavailable or disabled app into a program. */
export function desktopApplications(user, shell, modules, onOpenTarget, documentTargets = []) {
  const assigned = new Set(getAssignedTargets(user, shell)
    .filter((target) => target.startsWith("app.") && canOpenLaunchTarget(target, user, shell)));
  const navigation = [...(Array.isArray(shell?.permissions?.navigation) ? shell.permissions.navigation : []),
    ...(Array.isArray(shell?.navigation) ? shell.navigation : [])];
  const seen = new Set();
  return (Array.isArray(modules) ? modules : []).flatMap((module) => {
    const id = featureModuleId(module);
    if (!assigned.has(id) || seen.has(id) || !isFeatureModuleActive(module)) return [];
    seen.add(id);
    const entry = navigation.find((item) => normalizeLaunchTarget(item?.appRoute || item?.route || item?.key) === id);
    const mappedTarget = { "app.stueberlapp": "stueberl", "app.kontorapp": "kontor" }[id];
    const documentTarget = mappedTarget && documentTargets.some((target) => target.id === mappedTarget && target.available === true)
      ? mappedTarget : undefined;
    return [{ id, title: entry?.label || entry?.name || featureModuleDisplayName(module),
      ...(documentTarget ? { documentTarget } : {}),
      onOpen: () => onOpenTarget?.(id) }];
  });
}
