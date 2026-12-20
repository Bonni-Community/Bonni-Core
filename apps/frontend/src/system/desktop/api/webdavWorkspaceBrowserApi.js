import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/webdav-connections";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_WEBDAV_UPLOAD_BYTES = 25 * 1024 * 1024;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

export function webdavConnectionId(value) {
  if (typeof value !== "string" || !UUID.test(value)) fail("WEBDAV_CONNECTION_INVALID", "Die WebDAV-Verbindung ist ungültig.");
  return value;
}

/** Canonical relative WebDAV paths. Punctuation is encoded, never interpreted as an endpoint. */
export function webdavRelativePath(value, { root = true } = {}) {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > 2048 || (!root && !value)
    || /[\\\u0000-\u001f\u007f]/u.test(value)
    || /%(?:25)*(?:2e|2f|5c|00|0a|0d)/iu.test(value)
    || value.startsWith("/") || value.endsWith("/")
    || value && value.split("/").some(part => !part || part === "." || part === ".."
      || new TextEncoder().encode(part).length > 255)) {
    fail("WEBDAV_PATH_INVALID", "Der WebDAV-Pfad ist ungültig.");
  }
  return value;
}

export function webdavEntryPath(parent, name) {
  webdavRelativePath(parent);
  if (typeof name !== "string" || !name.length || name.includes("/")) {
    fail("WEBDAV_PATH_INVALID", "Bitte einen gültigen Datei- oder Ordnernamen angeben.");
  }
  return webdavRelativePath(parent ? `${parent}/${name}` : name, { root: false });
}

export function normalizeWebdavListing(value, connectionId, requestedPath) {
  if (!object(value) || !object(value.connection) || value.connection.id !== connectionId
    || typeof value.connection.name !== "string" || !value.connection.name.trim() || value.connection.name.length > 100
    || typeof value.connection.readOnly !== "boolean"
    || !Number.isSafeInteger(value.connection.revision) || value.connection.revision < 1
    || value.path !== requestedPath || !Array.isArray(value.entries) || value.entries.length > 5000) {
    fail("WEBDAV_RESPONSE_INVALID", "Der Inhalt der WebDAV-Verbindung konnte nicht sicher gelesen werden.");
  }
  const paths = new Set();
  const entries = value.entries.map(entry => {
    if (!object(entry) || !["file", "directory"].includes(entry.type)
      || typeof entry.name !== "string" || entry.name.length > 255
      || entry.path !== webdavEntryPath(requestedPath, entry.name) || paths.has(entry.path)
      || !Number.isSafeInteger(entry.size) || entry.size < 0
      || entry.modifiedAt !== null && (typeof entry.modifiedAt !== "string" || !Number.isFinite(Date.parse(entry.modifiedAt)))) {
      fail("WEBDAV_RESPONSE_INVALID", "Die WebDAV-Ordnerliste enthält einen ungültigen Eintrag.");
    }
    paths.add(entry.path);
    if (entry.etag != null && (typeof entry.etag !== "string" || entry.etag.length > 1024 || /[\u0000-\u001f\u007f]/u.test(entry.etag))) {
      fail("WEBDAV_RESPONSE_INVALID", "Der Dateistand konnte nicht sicher gelesen werden.");
    }
    return { name: entry.name, path: entry.path, type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt,
      ...(entry.etag == null ? {} : { etag: entry.etag }) };
  });
  return { connection: { id: connectionId, name: value.connection.name,
    ...(typeof value.connection.server === "string" ? { server: value.connection.server } : {}),
    readOnly: value.connection.readOnly, revision: value.connection.revision }, path: requestedPath, entries, capabilities: { folderDelete: false } };
}

export function webdavBrowserError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (code === "WEBDAV_READ_ONLY") return "Diese WebDAV-Verbindung ist schreibgeschützt.";
  if (code === "WEBDAV_DIRECTORY_DELETE_UNSUPPORTED" || error?.status === 405) return "Ordner können über diese WebDAV-Verbindung noch nicht gelöscht werden.";
  if (code === "WEBDAV_TARGET_EXISTS") return "Am Ziel ist bereits eine Datei oder ein Ordner mit diesem Namen vorhanden.";
  if (code === "WEBDAV_OUTPUT_LIMIT") return "Der WebDAV-Ordner enthält zu viele Einträge für diese Ansicht.";
  if (code === "WEBDAV_DOWNLOAD_INVALID") return "Die Datei konnte nicht vollständig heruntergeladen werden.";
  if (error?.status === 401) return "Bitte melde dich erneut an.";
  if (error?.status === 403) return "Für diese Aktion fehlt die Schreib- oder Leseberechtigung.";
  if (error?.status === 404) return "Die Verbindung oder der Eintrag ist nicht mehr verfügbar.";
  if (error?.status === 409 || error?.status === 412) return "Der Eintrag wurde inzwischen geändert oder der Zielname ist bereits belegt. Bitte lade den Ordner neu.";
  if (error?.status === 413) return "Die Datei darf höchstens 25 MiB groß sein.";
  if (error?.status === 503) return "Die WebDAV-Verbindung ist derzeit nicht erreichbar. Bitte prüfe die Verbindung im Menü Extras.";
  if (["WEBDAV_CONNECTION_INVALID", "WEBDAV_PATH_INVALID", "WEBDAV_RESPONSE_INVALID", "WEBDAV_UPLOAD_INVALID"].includes(error?.code)) return error.message;
  return "Die WebDAV-Aktion konnte nicht bestätigt werden. Bitte prüfe den aktuellen Ordnerinhalt.";
}

/** Core-owned, fixed routes; network writes never fail over or silently replay. */
export function createWebdavWorkspaceBrowserApi(token, { request = apiRequest } = {}) {
  async function send(id, operation, { path, method = "GET", body, signal, responseType = "json" } = {}) {
    webdavConnectionId(id);
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED", "Bitte melde dich erneut an.");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const query = path === undefined ? "" : `?path=${encodeURIComponent(webdavRelativePath(path, { root: operation === "entries" }))}`;
    const result = await request(`${BASE}/${id}/${operation}${query}`, { token, method, body, signal, responseType,
      allowFailover: false, cache: "no-store", credentials: "same-origin", sensitive: true,
      headers: { Accept: responseType === "blob" ? "application/octet-stream" : "application/json",
        ...(operation === "upload" ? { "Content-Type": "application/octet-stream" } : {}) } });
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    return result;
  }
  async function mutation(id, operation, options) {
    const result = await send(id, operation, options);
    if (!object(result) || result.ok !== true) fail("WEBDAV_RESPONSE_INVALID", "Die WebDAV-Aktion wurde nicht bestätigt.");
    return result;
  }
  return {
    async entries(id, path = "", { signal } = {}) {
      const requestedPath = webdavRelativePath(path);
      return normalizeWebdavListing(await send(id, "entries", { path: requestedPath, signal }), id, requestedPath);
    },
    async download(id, path, { signal } = {}) {
      const result = await send(id, "download", { path, signal, responseType: "blob" });
      if (!result || typeof result.arrayBuffer !== "function" || !Number.isFinite(result.size)) {
        fail("WEBDAV_RESPONSE_INVALID", "Die Datei konnte nicht sicher heruntergeladen werden.");
      }
      return result;
    },
    upload(id, path, file, { signal } = {}) {
      if (!file || typeof file.arrayBuffer !== "function" || !Number.isSafeInteger(file.size)
        || file.size < 0 || file.size > MAX_WEBDAV_UPLOAD_BYTES) {
        fail("WEBDAV_UPLOAD_INVALID", "Bitte eine Datei mit höchstens 25 MiB auswählen.");
      }
      return mutation(id, "upload", { path, method: "POST", body: file, signal });
    },
    mkdir(id, path, { signal } = {}) {
      return mutation(id, "folders", { method: "POST", body: { path: webdavRelativePath(path, { root: false }) }, signal });
    },
    rename(id, from, to, { signal } = {}) {
      return mutation(id, "rename", { method: "POST", body: { from: webdavRelativePath(from, { root: false }), to: webdavRelativePath(to, { root: false }) }, signal });
    },
    remove(id, path, kind, { signal } = {}) {
      if (kind === "directory") fail("WEBDAV_DIRECTORY_DELETE_UNSUPPORTED", "Ordner können über diese WebDAV-Verbindung noch nicht gelöscht werden.");
      if (kind !== "file") fail("WEBDAV_PATH_INVALID", "Die Art des Eintrags ist ungültig.");
      webdavRelativePath(path, { root: false });
      // The kind is a fixed enum, never an arbitrary URL or command fragment.
      return mutation(id, `entry?kind=${kind}&path=${encodeURIComponent(path)}`, { method: "DELETE", signal });
    },
  };
}
