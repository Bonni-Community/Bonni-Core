import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/usb-connections";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_USB_UPLOAD_BYTES = 25 * 1024 * 1024;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

export function usbConnectionId(value) {
  if (typeof value !== "string" || !UUID.test(value)) fail("USB_CONNECTION_INVALID", "Die USB-Verbindung ist ungültig.");
  return value;
}

/** Canonical relative USB paths; server targets and credentials never enter a browser route. */
export function usbRelativePath(value, { root = true } = {}) {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > 2048 || (!root && !value)
    || /[\\\u0000-\u001f\u007f]/u.test(value)
    || value.startsWith("/") || value.endsWith("/")
    || value && value.split("/").some(part => !part || part === "." || part === ".."
      || new TextEncoder().encode(part).length > 255)) {
    fail("USB_PATH_INVALID", "Der USB-Pfad ist ungültig.");
  }
  return value;
}

export function usbEntryPath(parent, name) {
  usbRelativePath(parent);
  if (typeof name !== "string" || !name.length || name.includes("/")) {
    fail("USB_PATH_INVALID", "Bitte einen gültigen Datei- oder Ordnernamen angeben.");
  }
  return usbRelativePath(parent ? `${parent}/${name}` : name, { root: false });
}

export function normalizeUsbListing(value, connectionId, requestedPath) {
  if (!object(value) || !object(value.connection) || value.connection.id !== connectionId
    || typeof value.connection.name !== "string" || !value.connection.name.trim() || value.connection.name.length > 100
    || typeof value.connection.volumeId !== "string" || !value.connection.volumeId || typeof value.connection.available !== "boolean"
    || typeof value.connection.readOnly !== "boolean"
    || !Number.isSafeInteger(value.connection.revision) || value.connection.revision < 1
    || value.path !== requestedPath || !Array.isArray(value.entries) || value.entries.length > 5000) {
    fail("USB_RESPONSE_INVALID", "Der Inhalt der USB-Verbindung konnte nicht sicher gelesen werden.");
  }
  if (!object(value.capabilities) || ["upload", "rename", "folderDelete"].some(key => typeof value.capabilities[key] !== "boolean")) {
    fail("USB_RESPONSE_INVALID", "Die verfügbaren Serveraktionen konnten nicht geprüft werden.");
  }
  const paths = new Set();
  const entries = value.entries.map(entry => {
    if (!object(entry) || !["file", "directory", "symlink"].includes(entry.type)
      || typeof entry.name !== "string" || entry.name.length > 255
      || entry.path !== usbEntryPath(requestedPath, entry.name) || paths.has(entry.path)
      || !Number.isSafeInteger(entry.size) || entry.size < 0
      || entry.modifiedAt !== null && (typeof entry.modifiedAt !== "string" || !Number.isFinite(Date.parse(entry.modifiedAt)))) {
      fail("USB_RESPONSE_INVALID", "Die USB-Ordnerliste enthält einen ungültigen Eintrag.");
    }
    paths.add(entry.path);
    if (entry.etag != null && (typeof entry.etag !== "string" || entry.etag.length > 1024 || /[\u0000-\u001f\u007f]/u.test(entry.etag))) {
      fail("USB_RESPONSE_INVALID", "Der Dateistand konnte nicht sicher gelesen werden.");
    }
    return { name: entry.name, path: entry.path, type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt,
      ...(entry.etag == null ? {} : { etag: entry.etag }) };
  });
  return { connection: { id: connectionId, name: value.connection.name,
    volumeId: value.connection.volumeId, available: value.connection.available,
    readOnly: value.connection.readOnly, revision: value.connection.revision }, path: requestedPath, entries, capabilities: { upload: value.capabilities.upload, rename: value.capabilities.rename, folderDelete: value.capabilities.folderDelete, ...(typeof value.capabilities.atomicNoReplace === "boolean" ? { atomicNoReplace: value.capabilities.atomicNoReplace } : {}) } };
}

export function usbBrowserError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (code === "USB_SYMLINK_UNSUPPORTED") return "Verknüpfungen auf dem entfernten Server werden hier nicht geöffnet.";
  if (code === "USB_READ_ONLY") return "Diese USB-Verbindung ist schreibgeschützt.";
  if (code === "USB_DIRECTORY_NOT_EMPTY") return "Der Ordner ist nicht leer und wurde nicht gelöscht.";
  if (error?.status === 405) return "Diese Aktion ist für die Serververbindung nicht verfügbar.";
  if (code === "USB_TARGET_EXISTS") return "Am Ziel ist bereits eine Datei oder ein Ordner mit diesem Namen vorhanden.";
  if (code === "USB_OUTPUT_LIMIT") return "Der USB-Ordner enthält zu viele Einträge für diese Ansicht.";
  if (code === "USB_DOWNLOAD_INVALID") return "Die Datei konnte nicht vollständig heruntergeladen werden.";
  if (error?.status === 401) return "Bitte melde dich erneut an.";
  if (error?.status === 403) return "Für diese Aktion fehlt die Schreib- oder Leseberechtigung.";
  if (error?.status === 404) return "Die Verbindung oder der Eintrag ist nicht mehr verfügbar.";
  if (error?.status === 409 || error?.status === 412) return "Der Eintrag wurde inzwischen geändert oder der Zielname ist bereits belegt. Bitte lade den Ordner neu.";
  if (error?.status === 413) return "Die Datei darf höchstens 25 MiB groß sein.";
  if (error?.status === 503) return "Die USB-Verbindung ist derzeit nicht erreichbar. Bitte prüfe die Verbindung im Menü Extras.";
  if (["USB_CONNECTION_INVALID", "USB_PATH_INVALID", "USB_RESPONSE_INVALID", "USB_UPLOAD_INVALID"].includes(error?.code)) return error.message;
  return "Die USB-Aktion konnte nicht bestätigt werden. Bitte prüfe den aktuellen Ordnerinhalt.";
}

/** Core-owned, fixed routes; network writes never fail over or silently replay. */
export function createUsbWorkspaceBrowserApi(token, { request = apiRequest } = {}) {
  async function send(id, operation, { path, method = "GET", body, signal, responseType = "json" } = {}) {
    usbConnectionId(id);
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED", "Bitte melde dich erneut an.");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const query = path === undefined ? "" : `?path=${encodeURIComponent(usbRelativePath(path, { root: operation === "entries" }))}`;
    const result = await request(`${BASE}/${id}/${operation}${query}`, { token, method, body, signal, responseType,
      allowFailover: false, cache: "no-store", credentials: "same-origin", sensitive: true,
      headers: { Accept: responseType === "blob" ? "application/octet-stream" : "application/json",
        ...(operation === "upload" ? { "Content-Type": "application/octet-stream" } : {}) } });
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    return result;
  }
  async function mutation(id, operation, options) {
    const result = await send(id, operation, options);
    if (!object(result) || result.ok !== true) fail("USB_RESPONSE_INVALID", "Die USB-Aktion wurde nicht bestätigt.");
    return result;
  }
  return {
    async entries(id, path = "", { signal } = {}) {
      const requestedPath = usbRelativePath(path);
      return normalizeUsbListing(await send(id, "entries", { path: requestedPath, signal }), id, requestedPath);
    },
    async download(id, path, { signal } = {}) {
      const result = await send(id, "download", { path, signal, responseType: "blob" });
      if (!result || typeof result.arrayBuffer !== "function" || !Number.isFinite(result.size)) {
        fail("USB_RESPONSE_INVALID", "Die Datei konnte nicht sicher heruntergeladen werden.");
      }
      return result;
    },
    upload(id, path, file, { signal } = {}) {
      if (!file || typeof file.arrayBuffer !== "function" || !Number.isSafeInteger(file.size)
        || file.size < 0 || file.size > MAX_USB_UPLOAD_BYTES) {
        fail("USB_UPLOAD_INVALID", "Bitte eine Datei mit höchstens 25 MiB auswählen.");
      }
      return mutation(id, "upload", { path, method: "POST", body: file, signal });
    },
    mkdir(id, path, { signal } = {}) {
      return mutation(id, "folders", { method: "POST", body: { path: usbRelativePath(path, { root: false }) }, signal });
    },
    rename(id, from, to, { signal } = {}) {
      return mutation(id, "rename", { method: "POST", body: { from: usbRelativePath(from, { root: false }), to: usbRelativePath(to, { root: false }) }, signal });
    },
    remove(id, path, kind, { signal } = {}) {
      if (!["file", "directory"].includes(kind)) fail("USB_PATH_INVALID", "Die Art des Eintrags ist ungültig.");
      usbRelativePath(path, { root: false });
      // The kind is a fixed enum, never an arbitrary URL or command fragment.
      return mutation(id, `entry?kind=${kind}&path=${encodeURIComponent(path)}`, { method: "DELETE", signal });
    },
  };
}
