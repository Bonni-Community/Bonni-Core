import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/webdav-connections";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FIELDS = ["name", "server", "username", "mode", "webdavUrl", "folder", "readOnly"];
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail("WEBDAV_RESPONSE_INVALID", "Der Verbindungsstatus konnte nicht gelesen werden.");
const plain = value => typeof value === "string" && !/[\u0000-\u001f\u007f]/u.test(value);
function identifier(value) {
  if (typeof value !== "string" || !ID.test(value)) fail("WEBDAV_INPUT_INVALID", "Die Verbindung konnte nicht zugeordnet werden.");
  return value;
}
function revisionHeader(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail("WEBDAV_INPUT_INVALID", "Der Verbindungsstand muss neu geladen werden.");
  return { "If-Match": `"${value}"` };
}

function httpsUrl(value, required = true) {
  if (!plain(value) || !value.trim()) return !required && value === "";
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash; }
  catch { return false; }
}
function sameOrigin(server, webdavUrl) {
  try { return new URL(server).origin === new URL(webdavUrl).origin; } catch { return false; }
}
function relativeFolder(value) {
  return plain(value) && new TextEncoder().encode(value).length <= 2048 && !value.includes("\\")
    && !value.startsWith("/") && !value.endsWith("/") && !/%(?:25)*(?:2e|2f|5c|00|0a|0d)/iu.test(value)
    && (!value || value.split("/").every(part => part && part !== "." && part !== ".." && new TextEncoder().encode(part).length <= 255));
}

/** Use the exact configured collection URL without a provider-specific suffix. */
export function webdavAutomaticUrl(server) {
  if (!httpsUrl(server)) return "";
  return server.trim();
}

/** A public DTO never carries an app password or stored credential object. */
export function normalizeWebdavConnection(value) {
  if (!record(value) || !ID.test(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1
    || value.credentialsConfigured !== true || value.hasPassword !== true
    || ["password", "credentials", "ciphertext", "encryptedPassword", "secret"].some(key => Object.hasOwn(value, key))) invalid();
  for (const key of ["name", "username", "folder"]) if (!plain(value[key])) invalid();
  if (!value.name.trim() || !value.username.trim() || !["auto", "manual"].includes(value.mode)
    || !httpsUrl(value.server) || !httpsUrl(value.webdavUrl) || !sameOrigin(value.server, value.webdavUrl) || !relativeFolder(value.folder)
    || typeof value.readOnly !== "boolean") invalid();
  return { ...Object.fromEntries(FIELDS.map(key => [key, value[key]])), id: value.id, revision: value.revision,
    credentialsConfigured: true, hasPassword: true,
    ...Object.fromEntries(["createdAt", "updatedAt", "checkedAt"].filter(key => plain(value[key])).map(key => [key, value[key]])) };
}

/** Only connection fields are sent; account and storage ownership stay in Core. */
export function webdavConnectionConfig(value, { patch = false } = {}) {
  if (!record(value)) fail("WEBDAV_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
  const result = {};
  for (const key of ["name", "server", "username", "webdavUrl", "folder"]) {
    if (patch && value[key] === undefined) continue;
    const field = value[key] ?? "";
    const limit = key === "name" ? 100 : key === "username" ? 255 : 2048;
    if (!plain(field) || field.length > limit || key === "username" && field.includes(":")) fail("WEBDAV_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
    result[key] = ["username", "folder"].includes(key) ? field : field.trim();
  }
  if (!patch && ["name", "server", "username"].some(key => !result[key])) fail("WEBDAV_INPUT_INVALID", "Bitte fülle Name, Server-Adresse und Benutzername aus.");
  if (result.folder !== undefined && !relativeFolder(result.folder)) fail("WEBDAV_INPUT_INVALID", "Bitte gib einen relativen Unterordner an.");
  if (value.password !== undefined || !patch) {
    if (typeof value.password !== "string" || !value.password.length || value.password.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value.password)) fail("WEBDAV_INPUT_INVALID", "Bitte gib das Passwort oder App-Passwort ein.");
    result.password = value.password;
  }
  if (!patch || value.mode !== undefined) {
    if (value.mode !== undefined && !["auto", "manual"].includes(value.mode)) fail("WEBDAV_INPUT_INVALID", "Bitte wähle die automatische oder manuelle Einrichtung.");
    result.mode = value.mode === "manual" ? "manual" : "auto";
  }
  if (result.server !== undefined && !httpsUrl(result.server)) fail("WEBDAV_INPUT_INVALID", "Bitte gib eine HTTPS-Adresse ohne Zugangsdaten ein.");
  if (result.webdavUrl && (!httpsUrl(result.webdavUrl) || result.server && !sameOrigin(result.server, result.webdavUrl))) fail("WEBDAV_INPUT_INVALID", "Die WebDAV-Adresse muss zum selben HTTPS-Server gehören.");
  if (!patch || value.readOnly !== undefined) {
    if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") fail("WEBDAV_INPUT_INVALID", "Bitte prüfe die Zugriffsart.");
    result.readOnly = value.readOnly === true;
  }
  return result;
}

export function webdavConnectionError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (["WEBDAV_AUTH_FAILED", "WEBDAV_AUTHENTICATION_FAILED", "WEBDAV_ACCESS_DENIED"].includes(code)) return "Die Anmeldung beim WebDAV-Server ist fehlgeschlagen. Prüfe Benutzername und Passwort oder App-Passwort.";
  if (error?.status === 401 || code === "UNAUTHENTICATED") return "Bitte melde dich erneut an.";
  if (code === "WEBDAV_INPUT_INVALID" || code === "WEBDAV_CONFIG_INVALID") return "Bitte prüfe die Verbindungsangaben und die HTTPS-Adressen.";
  if (code === "WEBDAV_CREDENTIAL_INVALID") return "Bitte prüfe Benutzername und Passwort oder App-Passwort.";
  if (code === "WEBDAV_RESPONSE_INVALID") return "Der Verbindungsstatus konnte nicht gelesen werden.";
  if (code === "WEBDAV_PASSWORD_REENTRY_REQUIRED") return "Bitte gib das Passwort oder App-Passwort für das geänderte Ziel oder Benutzerkonto erneut ein.";
  if (code === "WEBDAV_REVISION_CONFLICT" || error?.status === 412) return "Die Verbindung wurde inzwischen geändert. Lade sie erneut und prüfe deine Angaben.";
  if (["WEBDAV_HOST_FORBIDDEN", "WEBDAV_TARGET_FORBIDDEN", "WEBDAV_ORIGIN_INVALID"].includes(code)) return "Dieses WebDAV-Ziel ist auf dem Bonni-Server nicht freigegeben.";
  if (["WEBDAV_TLS_FAILED", "WEBDAV_CERTIFICATE_INVALID"].includes(code)) return "Die sichere HTTPS-Verbindung konnte nicht geprüft werden. Prüfe das Serverzertifikat.";
  if (code === "WEBDAV_REDIRECT_REJECTED") return "Der WebDAV-Server hat auf eine andere Adresse verwiesen. Prüfe die WebDAV-Adresse in deinen WebDAV-Einstellungen.";
  if (["WEBDAV_DAV_INVALID", "WEBDAV_NOT_FOUND", "WEBDAV_PATH_NOT_FOUND"].includes(code)) return "Die WebDAV-Adresse oder der Unterordner wurde nicht gefunden. Prüfe die WebDAV-Einstellungen.";
  if (["WEBDAV_TIMEOUT", "WEBDAV_NETWORK_FAILED", "WEBDAV_DNS_FAILED", "WEBDAV_UNREACHABLE"].includes(code)) return "Der WebDAV-Server ist nicht erreichbar. Prüfe die Server-Adresse und Netzwerkverbindung.";
  if (code === "WEBDAV_STORAGE_UNAVAILABLE") return "Die Verbindung konnte momentan nicht im geschützten Speicher abgelegt werden.";
  if (code === "WEBDAV_CONNECTION_LIMIT") return "Die maximale Zahl deiner gespeicherten WebDAV-Verbindungen ist erreicht.";
  if (error?.status === 403) return "Du hast keine Freigabe für diese Verbindung.";
  if (error?.status === 404) return "Die WebDAV-Verbindung ist nicht mehr verfügbar oder noch nicht eingerichtet.";
  return "Die WebDAV-Verbindung konnte nicht geprüft oder gespeichert werden. Prüfe die Angaben und versuche es erneut.";
}

export function createWebdavConnectionsApi(token, { request = apiRequest } = {}) {
  async function send(path, { method = "GET", body, headers, signal } = {}) {
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED", "Bitte melde dich erneut an.");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), 90000);
    try {
      const result = await request(path, { token, method, body, headers, signal: controller.signal,
        allowFailover: false, sensitive: true, credentials: "same-origin", cache: "no-store" });
      if (controller.signal.aborted) throw controller.signal.reason || new DOMException("Abgebrochen", "AbortError");
      return result;
    } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); }
  }
  function checked(value) {
    if (!record(value) || value.ok !== true || !plain(value.checkedAt)) invalid();
    return { ok: true, checkedAt: value.checkedAt };
  }
  return {
    async list({ signal } = {}) {
      const result = await send(BASE, { signal });
      if (!record(result) || !Array.isArray(result.connections) || result.connections.length > 1000
        || !record(result.capabilities) || typeof result.capabilities.available !== "boolean") invalid();
      const items = result.connections.map(normalizeWebdavConnection), seen = new Set();
      for (const item of items) { if (seen.has(item.id)) invalid(); seen.add(item.id); }
      return { items, connections: items, capabilities: { available: result.capabilities.available,
        client: plain(result.capabilities.client) ? result.capabilities.client : "",
        version: plain(result.capabilities.version) ? result.capabilities.version : "",
        code: plain(result.capabilities.code) ? result.capabilities.code : "", folderDelete: result.capabilities.folderDelete === true } };
    },
    async test(config, { signal } = {}) { return checked(await send(`${BASE}/test`, { method: "POST", body: webdavConnectionConfig(config), signal })); },
    async create(config, { signal } = {}) {
      const result = await send(BASE, { method: "POST", body: webdavConnectionConfig(config), signal });
      return normalizeWebdavConnection(result?.connection);
    },
    async update(id, config, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "PATCH", body: webdavConnectionConfig(config, { patch: true }), headers: revisionHeader(revision), signal });
      return normalizeWebdavConnection(result?.connection);
    },
    async testSaved(id, { signal } = {}) { return checked(await send(`${BASE}/${identifier(id)}/test`, { method: "POST", body: {}, signal })); },
    async remove(id, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "DELETE", headers: revisionHeader(revision), signal });
      if (result?.ok !== true) invalid(); return { ok: true };
    },
  };
}
