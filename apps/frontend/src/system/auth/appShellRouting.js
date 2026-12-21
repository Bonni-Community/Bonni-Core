import {isRetiredLaunchTarget} from './accessPolicy.js';

export const SYSTEM_UPDATE_ROUTE_INTENT = "system-update";
export const SYSTEM_UPDATE_PATH = "/control-center/update";
export const DASHBOARD_PATH = "/dashboard";
export const DOCUMENT_ARCHIVE_PATH = "/dashboard/document-archive";

export function isPersonalDesktopTarget(target) {
  return target === "dashboard" || target === "my-documents" || target === "document-archive";
}

export function getInitialRouteIntent(pathname) {
  const normalized = String(pathname || "").trim().replace(/\/+$/u, "") || "/";
  return normalized === SYSTEM_UPDATE_PATH ? SYSTEM_UPDATE_ROUTE_INTENT : null;
}

export function isRetiredPortalLocation(pathname, hash = "") {
  const path = String(pathname || "").trim().replace(/\/+$/u, "") || "/";
  const fragment = String(hash || "").trim().replace(/^#\/?/u, "").split("?")[0];
  return path === "/members" || path.startsWith("/members/")
    || fragment === "members" || fragment.startsWith("members/")
    || isRetiredLaunchTarget(fragment);
}

export function getInitialActiveTarget(pathname, launchTarget, hash = "") {
  if (isRetiredPortalLocation(pathname, hash)) return "home";
  const path = String(pathname || "").trim().replace(/\/+$/u, "") || "/";
  if (path === DASHBOARD_PATH) return "dashboard";
  if (path === DOCUMENT_ARCHIVE_PATH) return "document-archive";
  if (path === "/my-documents") return "my-documents";
  if (getInitialRouteIntent(pathname) === SYSTEM_UPDATE_ROUTE_INTENT) return "control-center";
  return launchTarget;
}

export function resolveInitialRouteIntent({
  intent,
  authenticated,
  authorizationReady,
  systemUpdateAllowed,
} = {}) {
  if (intent !== SYSTEM_UPDATE_ROUTE_INTENT) return { state: "none" };
  if (!authenticated || !authorizationReady) return { state: "pending" };

  if (systemUpdateAllowed) {
    return {
      state: "allowed",
      activeTarget: "control-center",
      pathname: SYSTEM_UPDATE_PATH,
    };
  }

  return {
    state: "denied",
    activeTarget: "home",
    pathname: "/",
  };
}

