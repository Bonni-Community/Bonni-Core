import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/nextcloud-connections";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FIELDS = ["name", "server", "username", "mode", "webdavUrl", "folder", "readOnly"];
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail("NEXTCLOUD_RESPONSE_INVALID", "Der Verbindungsstatus konnte nicht gelesen werden.");
const plain = value => typeof value === "string" && !/[\u0000-\u001f\u007f]/u.test(value);
function identifier(value) {
  if (typeof value !== "string" || !ID.test(value)) fail("NEXTCLOUD_INPUT_INVALID", "Die Verbindung konnte nicht zugeordnet werden.");
  return value;
}
function revisionHeader(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail("NEXTCLOUD_INPUT_INVALID", "Der Verbindungsstand muss neu geladen werden.");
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

/** Display/edit the standard endpoint without contacting the remote server. */
export function nextcloudAutomaticDavUrl(server, username) {
  if (!httpsUrl(server) || !plain(username) || !username.trim()) return "";
  return `${new URL(server).href.replace(/\/+$/, "")}/remote.php/dav/files/${encodeURIComponent(username)}/`;
}

/** A public DTO never carries an app password or stored credential object. */
export function normalizeNextcloudConnection(value) {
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
export function nextcloudConnectionConfig(value, { patch = false } = {}) {
  if (!record(value)) fail("NEXTCLOUD_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
  const result = {};
  for (const key of ["name", "server", "username", "webdavUrl", "folder"]) {
    if (patch && value[key] === undefined) continue;
    const field = value[key] ?? "";
    const limit = key === "name" ? 100 : key === "username" ? 255 : 2048;
    if (!plain(field) || field.length > limit || key === "username" && field.includes(":")) fail("NEXTCLOUD_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
    result[key] = ["username", "folder"].includes(key) ? field : field.trim();
  }
  if (!patch && ["name", "server", "username"].some(key => !result[key])) fail("NEXTCLOUD_INPUT_INVALID", "Bitte fülle Name, Server-Adresse und Benutzername aus.");
  if (result.folder !== undefined && !relativeFolder(result.folder)) fail("NEXTCLOUD_INPUT_INVALID", "Bitte gib einen relativen Unterordner an.");
  if (value.password !== undefined || !patch) {
    if (typeof value.password !== "string" || !value.password.length || value.password.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value.password)) fail("NEXTCLOUD_INPUT_INVALID", "Bitte gib das App-Passwort ein.");
    result.password = value.password;
  }
  if (!patch || value.mode !== undefined) {
    if (value.mode !== undefined && !["auto", "manual"].includes(value.mode)) fail("NEXTCLOUD_INPUT_INVALID", "Bitte wähle die automatische oder manuelle Einrichtung.");
    result.mode = value.mode === "manual" ? "manual" : "auto";
  }
  if (result.server !== undefined && !httpsUrl(result.server)) fail("NEXTCLOUD_INPUT_INVALID", "Bitte gib eine HTTPS-Adresse ohne Zugangsdaten ein.");
  if (result.webdavUrl && (!httpsUrl(result.webdavUrl) || result.server && !sameOrigin(result.server, result.webdavUrl))) fail("NEXTCLOUD_INPUT_INVALID", "Die WebDAV-Adresse muss zum selben HTTPS-Server gehören.");
  if (result.mode === "manual" && result.webdavUrl === "") fail("NEXTCLOUD_INPUT_INVALID", "Bitte gib die WebDAV-Adresse ein.");
  if (!patch || value.readOnly !== undefined) {
    if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") fail("NEXTCLOUD_INPUT_INVALID", "Bitte prüfe die Zugriffsart.");
    result.readOnly = value.readOnly === true;
  }
  return result;
}

export function nextcloudConnectionError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (["NEXTCLOUD_AUTH_FAILED", "NEXTCLOUD_AUTHENTICATION_FAILED", "NEXTCLOUD_ACCESS_DENIED"].includes(code)) return "Die Anmeldung bei Nextcloud ist fehlgeschlagen. Prüfe Benutzername und App-Passwort.";
  if (error?.status === 401 || code === "UNAUTHENTICATED") return "Bitte melde dich erneut an.";
  if (code === "NEXTCLOUD_INPUT_INVALID" || code === "NEXTCLOUD_CONFIG_INVALID") return "Bitte prüfe die Verbindungsangaben und die HTTPS-Adressen.";
  if (code === "NEXTCLOUD_CREDENTIAL_INVALID") return "Bitte prüfe Benutzername und App-Passwort.";
  if (code === "NEXTCLOUD_RESPONSE_INVALID") return "Der Verbindungsstatus konnte nicht gelesen werden.";
  if (code === "NEXTCLOUD_PASSWORD_REENTRY_REQUIRED") return "Bitte gib das App-Passwort für das geänderte Ziel oder Benutzerkonto erneut ein.";
  if (code === "NEXTCLOUD_REVISION_CONFLICT" || error?.status === 412) return "Die Verbindung wurde inzwischen geändert. Lade sie erneut und prüfe deine Angaben.";
  if (["NEXTCLOUD_HOST_FORBIDDEN", "NEXTCLOUD_TARGET_FORBIDDEN", "NEXTCLOUD_ORIGIN_INVALID"].includes(code)) return "Dieses Nextcloud-Ziel ist auf dem Bonni-Server nicht freigegeben.";
  if (["NEXTCLOUD_TLS_FAILED", "NEXTCLOUD_CERTIFICATE_INVALID"].includes(code)) return "Die sichere HTTPS-Verbindung konnte nicht geprüft werden. Prüfe das Serverzertifikat.";
  if (code === "NEXTCLOUD_REDIRECT_REJECTED") return "Nextcloud hat auf eine andere Adresse verwiesen. Prüfe die WebDAV-Adresse in deinen Nextcloud-Einstellungen.";
  if (["NEXTCLOUD_WEBDAV_FAILED", "NEXTCLOUD_WEBDAV_INVALID", "NEXTCLOUD_DAV_INVALID", "NEXTCLOUD_NOT_FOUND", "NEXTCLOUD_PATH_NOT_FOUND"].includes(code)) return "Die WebDAV-Adresse oder der Unterordner wurde nicht gefunden. Prüfe die Nextcloud-Einstellungen.";
  if (["NEXTCLOUD_TIMEOUT", "NEXTCLOUD_NETWORK_FAILED", "NEXTCLOUD_DNS_FAILED", "NEXTCLOUD_UNREACHABLE"].includes(code)) return "Der Nextcloud-Server ist nicht erreichbar. Prüfe die Server-Adresse und Netzwerkverbindung.";
  if (code === "NEXTCLOUD_STORAGE_UNAVAILABLE") return "Die Verbindung konnte momentan nicht im geschützten Speicher abgelegt werden.";
  if (code === "NEXTCLOUD_CONNECTION_LIMIT") return "Die maximale Zahl deiner gespeicherten Nextcloud-Verbindungen ist erreicht.";
  if (error?.status === 403) return "Du hast keine Freigabe für diese Verbindung.";
  if (error?.status === 404) return "Die Nextcloud-Verbindung ist nicht mehr verfügbar oder noch nicht eingerichtet.";
  return "Die Nextcloud-Verbindung konnte nicht geprüft oder gespeichert werden. Prüfe die Angaben und versuche es erneut.";
}

export function createNextcloudConnectionsApi(token, { request = apiRequest } = {}) {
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
      const items = result.connections.map(normalizeNextcloudConnection), seen = new Set();
      for (const item of items) { if (seen.has(item.id)) invalid(); seen.add(item.id); }
      return { items, connections: items, capabilities: { available: result.capabilities.available,
        client: plain(result.capabilities.client) ? result.capabilities.client : "",
        version: plain(result.capabilities.version) ? result.capabilities.version : "",
        code: plain(result.capabilities.code) ? result.capabilities.code : "", folderDelete: result.capabilities.folderDelete === true } };
    },
    async test(config, { signal } = {}) { return checked(await send(`${BASE}/test`, { method: "POST", body: nextcloudConnectionConfig(config), signal })); },
    async create(config, { signal } = {}) {
      const result = await send(BASE, { method: "POST", body: nextcloudConnectionConfig(config), signal });
      return normalizeNextcloudConnection(result?.connection);
    },
    async update(id, config, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "PATCH", body: nextcloudConnectionConfig(config, { patch: true }), headers: revisionHeader(revision), signal });
      return normalizeNextcloudConnection(result?.connection);
    },
    async testSaved(id, { signal } = {}) { return checked(await send(`${BASE}/${identifier(id)}/test`, { method: "POST", body: {}, signal })); },
    async remove(id, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "DELETE", headers: revisionHeader(revision), signal });
      if (result?.ok !== true) invalid(); return { ok: true };
    },
  };
}
