const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const AUTH_READS = new Set(["status", "me", "shell"]);
const AUTH_POSTS = new Set(["login", "login/2fa", "logout", "heartbeat"]);
const REPAIR_POSTS = new Set([
  "/api/system/diagnostics/test",
  "/api/system/system/diagnostics/test",
  "/api/system/system/database/ping",
  "/api/system/system/system/database/ping",
  "/api/system/update-center/deployment-lifecycle/rollback",
  "/api/system/system/update-center/deployment-lifecycle/rollback",
]);

function requestPath(req) {
  // Match the same case/trailing-slash compatibility as the HTTP router. Do
  // not decode an encoded path into a privileged administrative operation.
  const raw = String(req.originalUrl || req.url || req.path || "").split("?", 1)[0];
  if (!raw.startsWith("/") || raw.includes("%") || raw.includes("\\") || raw.includes("//")) return null;
  return raw.toLowerCase().replace(/\/+$/u, "") || "/";
}

export function isEmergencyRepairRequest(req) {
  if (String(req.method || "").toUpperCase() !== "POST") return false;
  const pathname = requestPath(req);
  return pathname !== null && (REPAIR_POSTS.has(pathname)
    || /^\/api\/system\/(?:system\/)?backup\/[a-z0-9][a-z0-9._-]{0,127}\/(?:validate|restore)$/u.test(pathname));
}

export function emergencyReadOnlyMethodGuard(req, res, next) {
  const method = String(req.method || "").toUpperCase();
  const pathname = requestPath(req);
  const auth = pathname?.match(/^\/api\/(?:identity\/)?auth(?:\/(login\/2fa|[^/]+))?$/u);
  let decodedPath;
  try { decodedPath = decodeURIComponent(String(req.originalUrl || req.url || req.path || "").split("?", 1)[0]).toLowerCase(); }
  catch { decodedPath = ""; }
  // Decoding is only used to reject disguised auth paths, never to grant one.
  const authPrefix = /^\/api\/(?:identity\/)?auth(?:\/|$)/u.test(pathname || decodedPath);
  const allowed = method === "OPTIONS" || (authPrefix
    ? Boolean(auth && ((["GET", "HEAD"].includes(method) && AUTH_READS.has(auth[1]))
      || (method === "POST" && AUTH_POSTS.has(auth[1]))))
    : SAFE_METHODS.has(method) || isEmergencyRepairRequest(req));
  if (allowed) {
    next();
    return;
  }
  res.status(405).json({
    ok: false,
    error: "EMERGENCY_BACKEND_READ_ONLY",
    message: "Fachänderungen sind im Notlauf gesperrt. Nur die freigegebenen Verwaltungsprüfungen und gesicherten Wiederherstellungsaufträge sind verfügbar.",
  });
}
