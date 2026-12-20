import { apiRequest } from "../../api/apiClient.js";
const BASE = "/api/system/explorer/workspace/transfer-connections";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/;
const FIELDS = ["name", "server", "protocol", "mode", "port", "ftpsMode", "folder", "readOnly", "allowInsecure", "hostFingerprint", "username"];
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const record = object;
const plain = value => typeof value === "string" && !/[\u0000-\u001f\u007f]/u.test(value);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail("TRANSFER_RESPONSE_INVALID", "Der Verbindungsstatus konnte nicht gelesen werden.");
function identifier(value) {
  if (typeof value !== "string" || !ID.test(value)) fail("TRANSFER_INPUT_INVALID", "Die Verbindung konnte nicht zugeordnet werden.");
  return value;
}
function revisionHeader(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail("TRANSFER_INPUT_INVALID", "Der Verbindungsstand muss neu geladen werden.");
  return { "If-Match": `"${value}"` };
}
function serverName(value) { return plain(value) && value.trim() && value.length <= 253 && !/[\s/@?#\\]/u.test(value) && !value.includes("://"); }
function folderPath(value) {
  return plain(value) && value.startsWith("/") && new TextEncoder().encode(value).length <= 2048
    && !value.includes("\\") && !value.split("/").some(part => part === "." || part === "..");
}
export function defaultTransferPort(config) { return config?.protocol === "sftp" ? 22 : config?.protocol === "ftps" && config?.ftpsMode === "implicit" ? 990 : 21; }
export function transferObservedFingerprint(error) {
  const code = error?.code || error?.data?.error?.code;
  const candidate = error?.data?.error?.observedFingerprint;
  return code === "TRANSFER_HOST_KEY_REQUIRED" && typeof candidate === "string" && FINGERPRINT.test(candidate) ? candidate : "";
}
export function normalizeTransferConnection(value) {
  if (!object(value) || !ID.test(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1
    || value.hasPassword !== true || value.credentialsConfigured !== true
    || ["password", "credentials", "ciphertext", "encryptedPassword", "secret"].some(key => Object.hasOwn(value, key))) invalid();
  if (!plain(value.name) || !value.name.trim() || !plain(value.username) || !value.username.length || !serverName(value.server)
    || !["ftp", "ftps", "sftp"].includes(value.protocol) || !["auto", "manual"].includes(value.mode)
    || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 || !["explicit", "implicit"].includes(value.ftpsMode)
    || !folderPath(value.folder) || typeof value.readOnly !== "boolean" || typeof value.allowInsecure !== "boolean"
    || typeof value.hostFingerprint !== "string" || value.hostFingerprint && !FINGERPRINT.test(value.hostFingerprint)
    || value.protocol === "sftp" && !value.hostFingerprint || value.protocol === "ftp" && !value.allowInsecure) invalid();
  return { ...Object.fromEntries(FIELDS.map(key => [key, value[key]])), id: value.id, revision: value.revision,
    hasPassword: true, credentialsConfigured: true,
    capabilities: { upload: value.capabilities?.upload === true, rename: value.capabilities?.rename === true,
      folderDelete: value.capabilities?.folderDelete === true, atomicNoReplace: value.capabilities?.atomicNoReplace === true },
    ...Object.fromEntries(["createdAt", "updatedAt", "checkedAt"].filter(key => plain(value[key])).map(key => [key, value[key]])) };
}
export function transferConnectionConfig(value, { patch = false } = {}) {
  if (!object(value)) fail("TRANSFER_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
  const result = {};
  for (const key of ["name", "server", "username", "folder", "hostFingerprint"]) {
    if (patch && value[key] === undefined) continue;
    const field = value[key] ?? (key === "folder" ? "/" : "");
    if (!plain(field) || key === "name" && field.length > 100 || key === "username" && field.length > 255) fail("TRANSFER_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
    result[key] = ["name", "server", "hostFingerprint"].includes(key) ? field.trim() : field;
  }
  if (!patch && (!result.name || !result.username || !result.server)) fail("TRANSFER_INPUT_INVALID", "Bitte fülle Name, Server und Benutzername aus.");
  if (result.server !== undefined && !serverName(result.server) || result.folder !== undefined && !folderPath(result.folder)
    || result.hostFingerprint && !FINGERPRINT.test(result.hostFingerprint)) fail("TRANSFER_INPUT_INVALID", "Bitte prüfe Server, Ordner und Fingerabdruck.");
  for (const [key, allowed, fallback] of [["protocol", ["ftp", "ftps", "sftp"], "ftps"], ["mode", ["auto", "manual"], "auto"], ["ftpsMode", ["explicit", "implicit"], "explicit"]]) {
    if (patch && value[key] === undefined) continue;
    const field = value[key] ?? fallback;
    if (!allowed.includes(field)) fail("TRANSFER_INPUT_INVALID", "Bitte prüfe das gewählte Protokoll.");
    result[key] = field;
  }
  if (!patch || value.port !== undefined) {
    const port = value.port == null ? defaultTransferPort(result) : Number(value.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail("TRANSFER_INPUT_INVALID", "Bitte prüfe den Port.");
    result.port = port;
  }
  for (const key of ["readOnly", "allowInsecure"]) {
    if (patch && value[key] === undefined) continue;
    if (value[key] !== undefined && typeof value[key] !== "boolean") fail("TRANSFER_INPUT_INVALID", "Bitte prüfe die Verbindungsoptionen.");
    result[key] = value[key] === true;
  }
  if (result.protocol === "ftp" && result.allowInsecure !== true) fail("TRANSFER_PLAINTEXT_ACK_REQUIRED", "Bestätige die unverschlüsselte FTP-Verbindung zuerst.");
  if (value.password !== undefined || !patch) {
    if (typeof value.password !== "string" || !value.password.length || value.password.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value.password)) fail("TRANSFER_INPUT_INVALID", "Bitte gib ein gültiges Passwort ein.");
    result.password = value.password;
  }
  return result;
}
export function transferConnectionError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (["TRANSFER_AUTH_FAILED", "TRANSFER_AUTHENTICATION_FAILED"].includes(code)) return "Die Anmeldung ist fehlgeschlagen. Prüfe Benutzername und Passwort.";
  if (error?.status === 401 || code === "UNAUTHENTICATED") return "Bitte melde dich erneut an.";
  if (code === "TRANSFER_HOST_KEY_REQUIRED") return "Prüfe den SFTP-Fingerabdruck über eine vertrauenswürdige Quelle und bestätige ihn vor dem erneuten Test.";
  if (["TRANSFER_HOST_KEY_MISMATCH", "TRANSFER_HOST_KEY_CHANGED"].includes(code)) return "Der SFTP-Host-Schlüssel stimmt nicht mit dem bestätigten Fingerabdruck überein. Prüfe den Server, bevor du fortfährst.";
  if (["TRANSFER_PLAINTEXT_ACK_REQUIRED", "TRANSFER_INSECURE_NOT_CONFIRMED"].includes(code)) return "FTP überträgt Zugangsdaten und Dateien unverschlüsselt. Bestätige diese Verbindung ausdrücklich oder verwende FTPS beziehungsweise SFTP.";
  if (code === "TRANSFER_INPUT_INVALID" || code === "TRANSFER_CONFIG_INVALID") return "Bitte prüfe die Verbindungsangaben.";
  if (code === "TRANSFER_CREDENTIAL_INVALID") return "Bitte prüfe Benutzername und Passwort.";
  if (code === "TRANSFER_PROTOCOL_FAILED") return "Der Server unterstützt die gewählten Verbindungseinstellungen nicht. Prüfe Protokoll und Port.";
  if (code === "TRANSFER_BUSY") return "Die Dateiverbindungen sind ausgelastet. Versuche es gleich erneut.";
  if (code === "TRANSFER_RESPONSE_INVALID") return "Der Verbindungsstatus konnte nicht gelesen werden.";
  if (code === "TRANSFER_PASSWORD_REENTRY_REQUIRED") return "Gib das Passwort für das geänderte Ziel oder Benutzerkonto erneut ein.";
  if (code === "TRANSFER_REVISION_CONFLICT" || error?.status === 412) return "Die Verbindung wurde inzwischen geändert. Lade sie erneut und prüfe deine Angaben.";
  if (["TRANSFER_TLS_FAILED", "TRANSFER_CERTIFICATE_INVALID"].includes(code)) return "Das FTPS-Serverzertifikat konnte nicht bestätigt werden. Prüfe das Zertifikat auf dem Server.";
  if (["TRANSFER_HOST_FORBIDDEN", "TRANSFER_TARGET_FORBIDDEN"].includes(code)) return "Dieses Ziel ist auf dem Bonni-Server nicht freigegeben.";
  if (["TRANSFER_NETWORK_FAILED", "TRANSFER_TIMEOUT", "TRANSFER_DNS_FAILED"].includes(code)) return "Der Server ist nicht erreichbar. Prüfe Server, Port und Netzwerkverbindung.";
  if (code === "TRANSFER_NOT_FOUND" || code === "TRANSFER_PATH_INVALID") return "Der Ordner wurde nicht gefunden oder der Pfad ist ungültig.";
  if (code === "TRANSFER_STORAGE_UNAVAILABLE") return "Die Verbindung konnte momentan nicht im geschützten Speicher abgelegt werden.";
  if (error?.status === 403) return "Für diese Verbindung fehlt die Berechtigung.";
  return "Die Verbindung konnte nicht geprüft oder gespeichert werden. Prüfe die Angaben und versuche es erneut.";
}

export function createTransferConnectionsApi(token, { request = apiRequest } = {}) {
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
      const items = result.connections.map(normalizeTransferConnection), seen = new Set();
      for (const item of items) { if (seen.has(item.id)) invalid(); seen.add(item.id); }
      return { items, connections: items, capabilities: { available: result.capabilities.available,
        client: plain(result.capabilities.client) ? result.capabilities.client : "",
        version: plain(result.capabilities.version) ? result.capabilities.version : "",
        code: plain(result.capabilities.code) ? result.capabilities.code : "", folderDelete: result.capabilities.folderDelete === true, upload: result.capabilities.upload === true, rename: result.capabilities.rename === true, atomicNoReplace: result.capabilities.atomicNoReplace === true } };
    },
    async test(config, { signal } = {}) { return checked(await send(`${BASE}/test`, { method: "POST", body: transferConnectionConfig(config), signal })); },
    async create(config, { signal } = {}) {
      const result = await send(BASE, { method: "POST", body: transferConnectionConfig(config), signal });
      return normalizeTransferConnection(result?.connection);
    },
    async update(id, config, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "PATCH", body: transferConnectionConfig(config, { patch: true }), headers: revisionHeader(revision), signal });
      return normalizeTransferConnection(result?.connection);
    },
    async testSaved(id, { signal } = {}) { return checked(await send(`${BASE}/${identifier(id)}/test`, { method: "POST", body: {}, signal })); },
    async remove(id, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "DELETE", headers: revisionHeader(revision), signal });
      if (result?.ok !== true) invalid(); return { ok: true };
    },
  };
}
