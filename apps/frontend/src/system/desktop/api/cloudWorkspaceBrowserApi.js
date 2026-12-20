import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/cloud-connections";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_CLOUD_UPLOAD_BYTES = 25 * 1024 * 1024;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

export function cloudConnectionId(value) {
  if (typeof value !== "string" || !UUID.test(value)) fail("CLOUD_CONNECTION_INVALID", "Die Cloud-Verbindung ist ungültig.");
  return value;
}

const providers = ["onedrive", "google", "dropbox", "box"];
const utf8 = value => new TextEncoder().encode(value);
const encoded = value => btoa(String.fromCharCode(...utf8(value))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
function decoded(value) {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig.");
  try {
    const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4-value.length%4)%4)), char => char.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!text || encoded(text) !== value) throw new Error("Invalid encoding"); return text;
  } catch { fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig."); }
}
function cloudName(value) {
  if (typeof value !== "string" || !value || value === "." || value === ".." || /[/\\\u0000-\u001f\u007f]/u.test(value) || utf8(value).length > 255) fail("CLOUD_PATH_INVALID", "Bitte einen gültigen Dateinamen angeben.");
  return value;
}
/** Existing IDs and new names are separate opaque path segments, never display labels. */
export function cloudRelativePath(value, { root = true, target = false } = {}) {
  if (typeof value !== "string" || value.length > 8192 || !root && !value || value.startsWith("/") || value.endsWith("/") || value.includes("\\")) fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig.");
  if (!value) return value;
  const parts = value.split("/");
  if (parts.length > 64) fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig.");
  parts.forEach((part,index) => {
    const match = /^(i|n)~([A-Za-z0-9_-]+)$/u.exec(part);
    if (!match) fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig.");
    const text = decoded(match[2]);
    if (match[1] === "n") { if (!target || index !== parts.length-1) fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig."); cloudName(text); }
    else if (utf8(text).length > 1024 || /[\u0000-\u001f\u007f]/u.test(text)) fail("CLOUD_PATH_INVALID", "Der Cloud-Pfad ist ungültig.");
  });
  if (target && !parts.at(-1).startsWith("n~")) fail("CLOUD_PATH_INVALID", "Der Cloud-Zielname ist ungültig.");
  return value;
}
export function cloudEntryPath(parent, name) { cloudRelativePath(parent); return cloudRelativePath(`${parent ? parent+"/" : ""}n~${encoded(cloudName(name))}`, { root:false, target:true }); }

export function normalizeCloudListing(value, connectionId, requestedPath) {
  if (!object(value) || !object(value.connection) || value.connection.id !== connectionId
    || typeof value.connection.name !== "string" || !value.connection.name.trim() || value.connection.name.length > 100
    || !providers.includes(value.connection.provider) || Object.keys(value.connection).some(key => /token|password|credential|secret/iu.test(key))
    || typeof value.connection.readOnly !== "boolean"
    || !Number.isSafeInteger(value.connection.revision) || value.connection.revision < 1
    || value.path !== requestedPath || !Array.isArray(value.entries) || value.entries.length > 5000) {
    fail("CLOUD_RESPONSE_INVALID", "Der Inhalt der Cloud-Verbindung konnte nicht sicher gelesen werden.");
  }
  const paths = new Set();
  const entries = value.entries.map(entry => {
    if (!object(entry) || !["file", "directory"].includes(entry.type)
      || typeof entry.name !== "string" || entry.name.length > 255
      || (cloudRelativePath(entry.path, { root:false }), entry.path.split("/").length !== (requestedPath ? requestedPath.split("/").length : 0)+1 || !entry.path.startsWith(requestedPath ? requestedPath+"/" : "")) || paths.has(entry.path)
      || !Number.isSafeInteger(entry.size) || entry.size < 0
      || entry.modifiedAt !== null && (typeof entry.modifiedAt !== "string" || !Number.isFinite(Date.parse(entry.modifiedAt)))) {
      fail("CLOUD_RESPONSE_INVALID", "Die Cloud-Ordnerliste enthält einen ungültigen Eintrag.");
    }
    paths.add(entry.path);
    if (entry.etag != null && (typeof entry.etag !== "string" || entry.etag.length > 1024 || /[\u0000-\u001f\u007f]/u.test(entry.etag))) {
      fail("CLOUD_RESPONSE_INVALID", "Der Dateistand konnte nicht sicher gelesen werden.");
    }
    return { name: entry.name, path: entry.path, type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt,
      ...(entry.etag == null ? {} : { etag: entry.etag }), ...(entry.unsupported === true ? { unsupported: true } : {}) };
  });
  if (!Array.isArray(value.trail) || value.trail.length > 65) fail("CLOUD_RESPONSE_INVALID", "Die Ordnernamen konnten nicht gelesen werden.");
  const trail = value.trail.filter(part => { if (!object(part)) fail("CLOUD_RESPONSE_INVALID", "Der Cloud-Ordnerpfad konnte nicht gelesen werden."); return part.path !== ""; }).map((part,index) => {
    const expected = requestedPath.split("/").slice(0,index+1).join("/");
    if (!object(part) || typeof part.name !== "string" || !part.name || part.path !== expected) fail("CLOUD_RESPONSE_INVALID", "Der Cloud-Ordnerpfad konnte nicht gelesen werden.");
    cloudName(part.name); return { name: part.name, path: part.path };
  });
  if (trail.length !== (requestedPath ? requestedPath.split("/").length : 0)) fail("CLOUD_RESPONSE_INVALID", "Der Cloud-Ordnerpfad ist unvollständig.");
  return { trail, connection: { id: connectionId, name: value.connection.name, provider: value.connection.provider,
    connected: true, reconnectRequired: value.connection.reconnectRequired === true, readOnly: value.connection.readOnly, revision: value.connection.revision }, path: requestedPath, entries, capabilities: { folderDelete: false } };
}

export function cloudBrowserError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (["CLOUD_AUTH_FAILED", "CLOUD_RECONNECT_REQUIRED"].includes(code)) return "Bitte verbinde dieses Cloud-Konto erneut über Extras.";
  if (code === "CLOUD_READ_ONLY") return "Diese Cloud-Verbindung ist schreibgeschützt.";
  if (code === "CLOUD_DIRECTORY_DELETE_UNSUPPORTED" || error?.status === 405) return "Ordner können über diese Cloud-Verbindung noch nicht gelöscht werden.";
  if (code === "CLOUD_TARGET_EXISTS") return "Am Ziel ist bereits eine Datei oder ein Ordner mit diesem Namen vorhanden.";
  if (code === "CLOUD_OUTPUT_LIMIT") return "Der Cloud-Ordner enthält zu viele Einträge für diese Ansicht.";
  if (code === "CLOUD_DOWNLOAD_INVALID") return "Die Datei konnte nicht vollständig heruntergeladen werden.";
  if (error?.status === 401) return "Bitte melde dich erneut an.";
  if (error?.status === 403) return "Für diese Aktion fehlt die Schreib- oder Leseberechtigung.";
  if (error?.status === 404) return "Die Verbindung oder der Eintrag ist nicht mehr verfügbar.";
  if (error?.status === 409 || error?.status === 412) return "Der Eintrag wurde inzwischen geändert oder der Zielname ist bereits belegt. Bitte lade den Ordner neu.";
  if (error?.status === 413) return "Die Datei darf höchstens 25 MiB groß sein.";
  if (error?.status === 503) return "Die Cloud-Verbindung ist derzeit nicht erreichbar. Bitte prüfe die Verbindung im Menü Extras.";
  if (["CLOUD_CONNECTION_INVALID", "CLOUD_PATH_INVALID", "CLOUD_RESPONSE_INVALID", "CLOUD_UPLOAD_INVALID"].includes(error?.code)) return error.message;
  return "Die Cloud-Aktion konnte nicht bestätigt werden. Bitte prüfe den aktuellen Ordnerinhalt.";
}

/** Core-owned, fixed routes; network writes never fail over or silently replay. */
export function createCloudWorkspaceBrowserApi(token, { request = apiRequest } = {}) {
  async function send(id, operation, { path, method = "GET", body, signal, responseType = "json" } = {}) {
    cloudConnectionId(id);
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED", "Bitte melde dich erneut an.");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const query = path === undefined ? "" : `?path=${encodeURIComponent(cloudRelativePath(path, { root: operation === "entries", target: operation === "upload" }))}`;
    const result = await request(`${BASE}/${id}/${operation}${query}`, { token, method, body, signal, responseType,
      allowFailover: false, cache: "no-store", credentials: "same-origin", sensitive: true,
      headers: { Accept: responseType === "blob" ? "application/octet-stream" : "application/json",
        ...(operation === "upload" ? { "Content-Type": "application/octet-stream" } : {}) } });
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    return result;
  }
  async function mutation(id, operation, options) {
    const result = await send(id, operation, options);
    if (!object(result) || result.ok !== true) fail("CLOUD_RESPONSE_INVALID", "Die Cloud-Aktion wurde nicht bestätigt.");
    return result;
  }
  return {
    async entries(id, path = "", { signal } = {}) {
      const requestedPath = cloudRelativePath(path);
      return normalizeCloudListing(await send(id, "entries", { path: requestedPath, signal }), id, requestedPath);
    },
    async download(id, path, { signal } = {}) {
      const result = await send(id, "download", { path, signal, responseType: "blob" });
      if (!result || typeof result.arrayBuffer !== "function" || !Number.isFinite(result.size)) {
        fail("CLOUD_RESPONSE_INVALID", "Die Datei konnte nicht sicher heruntergeladen werden.");
      }
      return result;
    },
    upload(id, path, file, { signal } = {}) {
      if (!file || typeof file.arrayBuffer !== "function" || !Number.isSafeInteger(file.size)
        || file.size < 0 || file.size > MAX_CLOUD_UPLOAD_BYTES) {
        fail("CLOUD_UPLOAD_INVALID", "Bitte eine Datei mit höchstens 25 MiB auswählen.");
      }
      return mutation(id, "upload", { path, method: "POST", body: file, signal });
    },
    mkdir(id, path, { signal } = {}) {
      return mutation(id, "folders", { method: "POST", body: { path: cloudRelativePath(path, { root: false, target: true }) }, signal });
    },
    rename(id, from, to, { signal } = {}) {
      return mutation(id, "rename", { method: "POST", body: { from: cloudRelativePath(from, { root: false }), to: cloudRelativePath(to, { root: false, target: true }) }, signal });
    },
    remove(id, path, kind, { signal } = {}) {
      if (kind === "directory") fail("CLOUD_DIRECTORY_DELETE_UNSUPPORTED", "Ordner können über diese Cloud-Verbindung noch nicht gelöscht werden.");
      if (kind !== "file") fail("CLOUD_PATH_INVALID", "Die Art des Eintrags ist ungültig.");
      cloudRelativePath(path, { root: false });
      // The kind is a fixed enum, never an arbitrary URL or command fragment.
      return mutation(id, `entry?kind=${kind}&path=${encodeURIComponent(path)}`, { method: "DELETE", signal });
    },
  };
}
