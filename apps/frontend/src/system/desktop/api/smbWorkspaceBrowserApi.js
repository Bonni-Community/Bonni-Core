import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/connections";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_SMB_UPLOAD_BYTES = 25 * 1024 * 1024;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

export function smbConnectionId(value) {
  if (typeof value !== "string" || !UUID.test(value)) fail("SMB_CONNECTION_INVALID", "Die Netzwerkverbindung ist ungültig.");
  return value;
}

/** Canonical provider paths only. A display backslash never becomes an SMB command. */
export function smbRelativePath(value, { root = true } = {}) {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > 2048 || (!root && !value)
    || /[\\\u0000-\u001f\u007f*?\[\]"';|<>:]/u.test(value)
    || value.startsWith("/") || value.endsWith("/")
    || value && value.split("/").some(part => !part || part === "." || part === ".." || part !== part.trim()
      || /[. ]$/u.test(part) || new TextEncoder().encode(part).length > 255)) {
    fail("SMB_PATH_INVALID", "Der Netzwerkpfad ist ungültig.");
  }
  return value;
}

export function smbEntryPath(parent, name) {
  smbRelativePath(parent);
  if (typeof name !== "string" || !name.trim() || name !== name.trim() || name.includes("/")) {
    fail("SMB_PATH_INVALID", "Bitte einen gültigen Datei- oder Ordnernamen angeben.");
  }
  return smbRelativePath(parent ? `${parent}/${name}` : name, { root: false });
}

export function normalizeSmbListing(value, connectionId, requestedPath) {
  if (!object(value) || !object(value.connection) || value.connection.id !== connectionId
    || typeof value.connection.name !== "string" || !value.connection.name.trim() || value.connection.name.length > 100
    || typeof value.connection.readOnly !== "boolean"
    || !Number.isSafeInteger(value.connection.revision) || value.connection.revision < 1
    || value.path !== requestedPath || !Array.isArray(value.entries) || value.entries.length > 5000) {
    fail("SMB_RESPONSE_INVALID", "Der Inhalt der Netzwerkverbindung konnte nicht sicher gelesen werden.");
  }
  const paths = new Set();
  const entries = value.entries.map(entry => {
    if (!object(entry) || !["file", "directory"].includes(entry.type)
      || typeof entry.name !== "string" || entry.name.length > 255
      || entry.path !== smbEntryPath(requestedPath, entry.name) || paths.has(entry.path)
      || !Number.isSafeInteger(entry.size) || entry.size < 0
      || entry.modifiedAt !== null && (typeof entry.modifiedAt !== "string" || !Number.isFinite(Date.parse(entry.modifiedAt)))) {
      fail("SMB_RESPONSE_INVALID", "Die Netzwerkliste enthält einen ungültigen Eintrag.");
    }
    paths.add(entry.path);
    return { name: entry.name, path: entry.path, type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt };
  });
  return { connection: { id: connectionId, name: value.connection.name,
    ...(typeof value.connection.server === "string" ? { server: value.connection.server } : {}),
    readOnly: value.connection.readOnly, revision: value.connection.revision }, path: requestedPath, entries };
}

export function smbBrowserError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (code === "SMB_READ_ONLY") return "Diese Netzwerkfestplatte ist schreibgeschützt.";
  if (code === "SMB_DIRECTORY_NOT_EMPTY") return "Der Ordner ist nicht leer und wurde nicht gelöscht.";
  if (code === "SMB_TARGET_EXISTS") return "Am Ziel ist bereits eine Datei oder ein Ordner mit diesem Namen vorhanden.";
  if (code === "SMB_OUTPUT_LIMIT") return "Der Netzwerkordner enthält zu viele Einträge für diese Ansicht.";
  if (code === "SMB_DOWNLOAD_INVALID") return "Die Datei konnte nicht vollständig heruntergeladen werden.";
  if (error?.status === 401) return "Bitte melde dich erneut an.";
  if (error?.status === 403) return "Für diese Aktion fehlt die Schreib- oder Leseberechtigung.";
  if (error?.status === 404) return "Die Verbindung oder der Eintrag ist nicht mehr verfügbar.";
  if (error?.status === 409) return "Der Eintrag wurde inzwischen geändert oder der Zielname ist bereits belegt. Bitte lade den Ordner neu.";
  if (error?.status === 413) return "Die Datei darf höchstens 25 MiB groß sein.";
  if (error?.status === 503) return "Die Netzwerkverbindung ist derzeit nicht erreichbar. Bitte prüfe die Verbindung im Menü Extras.";
  if (["SMB_CONNECTION_INVALID", "SMB_PATH_INVALID", "SMB_RESPONSE_INVALID", "SMB_UPLOAD_INVALID"].includes(error?.code)) return error.message;
  return "Die Netzwerkaktion konnte nicht bestätigt werden. Bitte prüfe den aktuellen Ordnerinhalt.";
}

/** Core-owned, fixed routes; network writes never fail over or silently replay. */
export function createSmbWorkspaceBrowserApi(token, { request = apiRequest } = {}) {
  async function send(id, operation, { path, method = "GET", body, signal, responseType = "json" } = {}) {
    smbConnectionId(id);
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED", "Bitte melde dich erneut an.");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const query = path === undefined ? "" : `?path=${encodeURIComponent(smbRelativePath(path, { root: operation === "entries" }))}`;
    const result = await request(`${BASE}/${id}/${operation}${query}`, { token, method, body, signal, responseType,
      allowFailover: false, cache: "no-store", credentials: "same-origin", sensitive: true,
      headers: { Accept: responseType === "blob" ? "application/octet-stream" : "application/json",
        ...(operation === "upload" ? { "Content-Type": "application/octet-stream" } : {}) } });
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    return result;
  }
  async function mutation(id, operation, options) {
    const result = await send(id, operation, options);
    if (!object(result) || result.ok !== true) fail("SMB_RESPONSE_INVALID", "Die Netzwerkaktion wurde nicht bestätigt.");
    return result;
  }
  return {
    async entries(id, path = "", { signal } = {}) {
      const requestedPath = smbRelativePath(path);
      return normalizeSmbListing(await send(id, "entries", { path: requestedPath, signal }), id, requestedPath);
    },
    async download(id, path, { signal } = {}) {
      const result = await send(id, "download", { path, signal, responseType: "blob" });
      if (!result || typeof result.arrayBuffer !== "function" || !Number.isFinite(result.size)) {
        fail("SMB_RESPONSE_INVALID", "Die Datei konnte nicht sicher heruntergeladen werden.");
      }
      return result;
    },
    upload(id, path, file, { signal } = {}) {
      if (!file || typeof file.arrayBuffer !== "function" || !Number.isSafeInteger(file.size)
        || file.size < 0 || file.size > MAX_SMB_UPLOAD_BYTES) {
        fail("SMB_UPLOAD_INVALID", "Bitte eine Datei mit höchstens 25 MiB auswählen.");
      }
      return mutation(id, "upload", { path, method: "POST", body: file, signal });
    },
    mkdir(id, path, { signal } = {}) {
      return mutation(id, "folders", { method: "POST", body: { path: smbRelativePath(path, { root: false }) }, signal });
    },
    rename(id, from, to, { signal } = {}) {
      return mutation(id, "rename", { method: "POST", body: { from: smbRelativePath(from, { root: false }), to: smbRelativePath(to, { root: false }) }, signal });
    },
    remove(id, path, kind, { signal } = {}) {
      if (!["file", "directory"].includes(kind)) fail("SMB_PATH_INVALID", "Die Art des Eintrags ist ungültig.");
      smbRelativePath(path, { root: false });
      // The kind is a fixed enum, never an arbitrary URL or command fragment.
      return mutation(id, `entry?kind=${kind}&path=${encodeURIComponent(path)}`, { method: "DELETE", signal });
    },
  };
}
