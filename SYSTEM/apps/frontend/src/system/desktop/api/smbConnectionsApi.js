import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/connections";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FIELDS = ["name", "server", "share", "username", "domain", "mode", "port", "protocol", "folder", "protection", "readOnly"];
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail("SMB_RESPONSE_INVALID", "Der Verbindungsstatus konnte nicht gelesen werden.");
const plain = value => typeof value === "string" && !/[\u0000-\u001f\u007f]/u.test(value);
function identifier(value) {
  if (typeof value !== "string" || !ID.test(value)) fail("SMB_INPUT_INVALID", "Die Verbindung konnte nicht zugeordnet werden.");
  return value;
}
function revisionHeader(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail("SMB_INPUT_INVALID", "Der Verbindungsstand muss neu geladen werden.");
  return { "If-Match": `"${value}"` };
}

/** A public DTO never carries a password or stored credential object. */
export function normalizeSmbConnection(value) {
  if (!record(value) || !ID.test(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1
    || value.credentialsConfigured !== true || value.hasPassword !== true
    || ["password", "credentials", "ciphertext", "encryptedPassword", "secret"].some(key => Object.hasOwn(value, key))) invalid();
  for (const key of ["name", "server", "share", "username", "domain", "folder"]) if (!plain(value[key])) invalid();
  if (!["auto", "manual"].includes(value.mode) || !["auto", "smb2", "smb3"].includes(value.protocol)
    || !["sign", "encrypt"].includes(value.protection) || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535
    || typeof value.readOnly !== "boolean") invalid();
  const result = Object.fromEntries(FIELDS.map(key => [key, value[key]]));
  return { ...result, id: value.id, revision: value.revision, credentialsConfigured: true, hasPassword: true,
    ...Object.fromEntries(["createdAt", "updatedAt", "checkedAt"].filter(key => plain(value[key])).map(key => [key, value[key]])) };
}

/** Only connection fields are sent; account and storage ownership stay in Core. */
export function smbConnectionConfig(value, { patch = false } = {}) {
  if (!record(value)) fail("SMB_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
  if (value.mode !== undefined && !["auto", "manual"].includes(value.mode)) fail("SMB_INPUT_INVALID", "Bitte wähle die automatische oder manuelle Einrichtung.");
  const mode = patch && value.mode === undefined ? null : value.mode === "manual" ? "manual" : "auto";
  const result = {};
  for (const key of ["name", "server", "share", "username", "domain", "folder"]) {
    if (patch && value[key] === undefined) continue;
    const field = value[key] ?? "";
    if (!plain(field)) fail("SMB_INPUT_INVALID", "Bitte prüfe die Verbindungsangaben.");
    result[key] = field.trim();
  }
  if (!patch && ["name", "server", "share", "username"].some(key => !result[key])) fail("SMB_INPUT_INVALID", "Bitte fülle Name, Server, Freigabe und Benutzername aus.");
  if (value.password !== undefined || !patch) {
    if (typeof value.password !== "string" || !value.password.length || /[\u0000\r\n]/u.test(value.password)) fail("SMB_INPUT_INVALID", "Bitte gib das Passwort für die Freigabe ein.");
    result.password = value.password;
  }
  if (!patch || value.mode !== undefined) result.mode = mode;
  if (!patch || value.port !== undefined) {
    const port = Number(value.port ?? 445);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail("SMB_INPUT_INVALID", "Der Port muss zwischen 1 und 65535 liegen.");
    result.port = port;
  }
  if (!patch || value.protocol !== undefined) {
    const protocol = value.protocol ?? "auto";
    if (!["auto", "smb2", "smb3"].includes(protocol)) fail("SMB_INPUT_INVALID", "Bitte wähle SMB 2 oder SMB 3.");
    result.protocol = protocol;
  }
  if (!patch || value.protection !== undefined) {
    const protection = value.protection ?? "sign";
    if (!["sign", "encrypt"].includes(protection)) fail("SMB_INPUT_INVALID", "Bitte wähle Signierung oder Verschlüsselung.");
    result.protection = protection;
  }
  if (!patch || value.readOnly !== undefined) {
    if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") fail("SMB_INPUT_INVALID", "Bitte prüfe die Zugriffsart.");
    result.readOnly = value.readOnly === true;
  }
  return result;
}

export function smbConnectionError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (error?.status === 401 || code === "UNAUTHENTICATED") return "Bitte melde dich erneut an.";
  if (code === "SMB_INPUT_INVALID") return "Bitte prüfe die Verbindungsangaben.";
  if (code === "SMB_RESPONSE_INVALID") return "Der Verbindungsstatus konnte nicht gelesen werden.";
  if (["SMB_PASSWORD_REENTRY_REQUIRED"].includes(code)) return "Bitte gib das Passwort für die geänderten Zugangsdaten erneut ein.";
  if (["SMB_REVISION_CONFLICT", "SMB_CONNECTION_CONFLICT", "SMB_STALE_REVISION"].includes(code) || error?.status === 412) return "Die Verbindung wurde inzwischen geändert. Lade sie erneut und prüfe deine Angaben.";
  if (["SMB_AUTH_FAILED", "SMB_AUTHENTICATION_FAILED", "SMB_ACCESS_DENIED", "SMB_LOGON_FAILED"].includes(code)) return "Die Anmeldung ist fehlgeschlagen. Prüfe Benutzername, Passwort und Domäne.";
  if (code === "SMB_REFERRAL_POLICY_REQUIRED") return "SMB-Zugriff ist auf dieser NAS-Installation noch nicht freigegeben.";
  if (code === "SMB_HOST_FORBIDDEN") return "Dieses SMB-Ziel ist auf dem Bonni-Server nicht freigegeben.";
  if (code === "SMB_PROTOCOL_FAILED") return "Die Verbindung konnte mit der gewählten SMB-Version oder dem Verbindungsschutz nicht hergestellt werden.";
  if (code === "SMB_DNS_FAILED") return "Der Servername konnte nicht aufgelöst werden. Prüfe den Hostnamen oder die IP-Adresse.";
  if (code === "SMB_CONFIG_INVALID" || code === "SMB_CREDENTIAL_UNSUPPORTED") return "Bitte prüfe die Verbindungsangaben und Zugangsdaten.";
  if (code === "SMB_CONNECTION_LIMIT") return "Die maximale Zahl deiner gespeicherten SMB-Verbindungen ist erreicht.";
  if (code === "SMB_STORAGE_UNAVAILABLE") return "Die Verbindung konnte momentan nicht im geschützten Speicher abgelegt werden.";
  if (["SMB_SHARE_NOT_FOUND", "SMB_BAD_NETWORK_NAME", "SMB_PATH_NOT_FOUND"].includes(code)) return "Die Freigabe oder der Unterordner wurde nicht gefunden. Prüfe die Namen.";
  if (["SMB_TIMEOUT", "SMB_UNREACHABLE", "SMB_CONNECTION_FAILED", "SMB_HOST_UNREACHABLE", "SMB_NETWORK_FAILED"].includes(code)) return "Der Server ist nicht erreichbar. Prüfe Server, Port und Netzwerkverbindung.";
  if (["SMB_CLIENT_UNAVAILABLE", "SMB_CLIENT_NOT_FOUND", "SMB_UNAVAILABLE"].includes(code)) return "Die Verbindung zu SMB-Freigaben ist auf diesem Bonni-Server noch nicht verfügbar.";
  if (error?.status === 403) return "Du hast keine Freigabe für diese Verbindung.";
  if (error?.status === 404) return "Die Verbindung ist nicht mehr verfügbar oder noch nicht eingerichtet.";
  return "Die Verbindung konnte nicht geprüft oder gespeichert werden. Prüfe die Angaben und versuche es erneut.";
}

export function createSmbConnectionsApi(token, { request = apiRequest } = {}) {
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
      const items = result.connections.map(normalizeSmbConnection), seen = new Set();
      for (const item of items) { if (seen.has(item.id)) invalid(); seen.add(item.id); }
      return { items, connections: items, capabilities: { available: result.capabilities.available,
        client: plain(result.capabilities.client) ? result.capabilities.client : "",
        version: plain(result.capabilities.version) ? result.capabilities.version : "",
        code: plain(result.capabilities.code) ? result.capabilities.code : "" } };
    },
    async test(config, { signal } = {}) { return checked(await send(`${BASE}/test`, { method: "POST", body: smbConnectionConfig(config), signal })); },
    async create(config, { signal } = {}) {
      const result = await send(BASE, { method: "POST", body: smbConnectionConfig(config), signal });
      return normalizeSmbConnection(result?.connection);
    },
    async update(id, config, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "PATCH", body: smbConnectionConfig(config, { patch: true }), headers: revisionHeader(revision), signal });
      return normalizeSmbConnection(result?.connection);
    },
    async testSaved(id, { signal } = {}) { return checked(await send(`${BASE}/${identifier(id)}/test`, { method: "POST", body: {}, signal })); },
    async remove(id, { revision, signal } = {}) {
      const result = await send(`${BASE}/${identifier(id)}`, { method: "DELETE", headers: revisionHeader(revision), signal });
      if (result?.ok !== true) invalid(); return { ok: true };
    },
  };
}
