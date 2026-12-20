import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/cloud-connections";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const STATE = /^[A-Za-z0-9_-]{43}$/;
export const CLOUD_PROVIDER_LABELS = Object.freeze({ onedrive: "OneDrive", google: "Google Drive", dropbox: "Dropbox", box: "Box" });
const AUTH = { onedrive: ["login.microsoftonline.com", "/common/oauth2/v2.0/authorize"], google: ["accounts.google.com", "/o/oauth2/v2/auth"], dropbox: ["www.dropbox.com", "/oauth2/authorize"], box: ["account.box.com", "/api/oauth2/authorize"] };
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value, limit = 2048) => typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
const fail = code => { throw Object.assign(new Error("Die Cloud-Anfrage konnte nicht geprüft werden."), { code }); };
const invalid = () => fail("CLOUD_RESPONSE_INVALID");
const providerId = value => { if (!Object.hasOwn(CLOUD_PROVIDER_LABELS, value)) fail("CLOUD_CONFIG_INVALID"); return value; };
const identifier = value => { if (typeof value !== "string" || !UUID.test(value)) fail("CLOUD_CONFIG_INVALID"); return value; };

export function normalizeCloudConnection(value) {
  if (!object(value) || !UUID.test(value.id) || !Object.hasOwn(CLOUD_PROVIDER_LABELS, value.provider)
    || !text(value.name, 100) || !value.name.trim() || !text(value.folder) || typeof value.readOnly !== "boolean"
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.connected !== "boolean" || typeof value.reconnectRequired !== "boolean" || value.connected === value.reconnectRequired
    || Object.keys(value).some(key => /token|secret|verifier|password|credentials/i.test(key))) invalid();
  return { id: value.id, name: value.name, provider: value.provider, folder: value.folder, readOnly: value.readOnly,
    revision: value.revision, connected: value.connected, reconnectRequired: value.reconnectRequired,
    ...Object.fromEntries(["createdAt", "updatedAt", "checkedAt"].filter(key => text(value[key], 100)).map(key => [key, value[key]])) };
}
export function normalizeCloudProviderConfiguration(value, expectedProvider) {
  if (!object(value) || !Object.hasOwn(CLOUD_PROVIDER_LABELS, value.provider) || expectedProvider && value.provider !== expectedProvider
    || typeof value.configured !== "boolean" || typeof value.configurationRequired !== "boolean" || value.configurationRequired === value.configured
    || value.clientId !== null && !text(value.clientId, 1024) || value.redirectUri !== null && !text(value.redirectUri, 4096)
    || typeof value.canManageConfiguration !== "boolean" || typeof value.hasClientSecret !== "boolean"
    || !Number.isSafeInteger(value.revision) || value.revision < 0 || !["none", "database", "environment"].includes(value.source)
    || typeof value.writable !== "boolean" || ["clientSecret", "accessToken", "refreshToken", "tokens"].some(key => Object.hasOwn(value, key))) invalid();
  return { provider: value.provider, configured: value.configured, configurationRequired: value.configurationRequired,
    clientId: value.clientId, redirectUri: value.redirectUri, canManageConfiguration: value.canManageConfiguration,
    hasClientSecret: value.hasClientSecret, revision: value.revision, source: value.source, writable: value.writable };
}
export function cloudConnectionConfig(value) {
  if (!object(value) || !text(value.name, 100) || !value.name.trim() || !text(value.folder ?? "")
    || value.readOnly !== undefined && typeof value.readOnly !== "boolean") fail("CLOUD_CONFIG_INVALID");
  return { name: value.name.trim(), provider: providerId(value.provider), folder: value.folder ?? "", readOnly: value.readOnly !== false };
}
export function validateCloudAuthorization(value, expectedProvider) {
  if (!object(value) || value.provider !== expectedProvider || !UUID.test(value.grantId) || !STATE.test(value.state)
    || !text(value.authorizationUrl, 12000) || !text(value.expiresAt, 100) || !Number.isFinite(Date.parse(value.expiresAt))) invalid();
  let url; try { url = new URL(value.authorizationUrl); } catch { invalid(); }
  const expected = AUTH[providerId(expectedProvider)];
  if (url.protocol !== "https:" || url.hostname !== expected[0] || url.port || url.pathname !== expected[1]
    || url.username || url.password || url.hash || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== value.state
    || url.searchParams.getAll("response_type").length !== 1 || url.searchParams.get("response_type") !== "code"
    || url.searchParams.getAll("client_id").length !== 1 || !url.searchParams.get("client_id")
    || url.searchParams.getAll("redirect_uri").length !== 1 || !url.searchParams.get("redirect_uri")) invalid();
  return { grantId: value.grantId, provider: value.provider, state: value.state, authorizationUrl: url.href, expiresAt: value.expiresAt };
}
export function cloudConnectionError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (code === "CLOUD_CONFIGURATION_REQUIRED") return "Die Anbieter-App muss in Bonni noch eingerichtet werden.";
  if (code === "CLOUD_PROVIDER_UNAVAILABLE") return "Dieser Cloud-Anbieter ist derzeit nicht verfügbar.";
  if (code === "CLOUD_RECONNECT_REQUIRED") return "Bitte melde diese Cloud-Verbindung erneut beim Anbieter an.";
  if (code === "CLOUD_AUTH_FAILED") return "Die Anmeldung wurde abgewiesen oder ist abgelaufen. Verbinde das Konto erneut.";
  if (["CLOUD_GRANT_EXPIRED", "CLOUD_OAUTH_EXPIRED", "CLOUD_STATE_INVALID", "CLOUD_GRANT_INVALID"].includes(code)) return "Diese Anmeldung ist abgelaufen oder nicht mehr gültig. Starte sie erneut.";
  if (code === "CLOUD_CONFIG_INVALID") return "Bitte prüfe Name und Anbieter-Konfiguration.";
  if (code === "CLOUD_RESPONSE_INVALID") return "Die Antwort zur Cloud-Verbindung konnte nicht geprüft werden.";
  if (code === "CLOUD_CONFIGURATION_CONFLICT" || code === "CLOUD_REVISION_CONFLICT" || error?.status === 412) return "Die Konfiguration wurde inzwischen geändert. Lade sie erneut.";
  if (code === "CLOUD_CLIENT_SECRET_REQUIRED") return "Bitte gib für diese Client-ID auch das Client-Secret ein.";
  if (code === "CLOUD_CONFIGURATION_READ_ONLY" || code === "CLOUD_CONFIG_ENV_MANAGED") return "Die Anbieter-Konfiguration wird durch die Serverumgebung festgelegt.";
  if (code === "CLOUD_REDIRECT_UNAVAILABLE" || code === "CLOUD_PUBLIC_ORIGIN_REQUIRED") return "Die öffentliche Bonni-Adresse für die Anmeldung muss auf dem Server eingerichtet werden.";
  if (error?.status === 401 || code === "UNAUTHENTICATED") return "Bitte melde dich erneut bei Bonni an.";
  if (error?.status === 403) return "Für diese Aktion fehlt die Berechtigung.";
  if (["CLOUD_NETWORK_FAILED", "CLOUD_TIMEOUT", "CLOUD_RATE_LIMITED", "CLOUD_BUSY"].includes(code)) return "Der Cloud-Anbieter ist momentan nicht erreichbar. Versuche es später erneut.";
  return "Die Cloud-Anfrage konnte nicht abgeschlossen werden. Bitte prüfe den aktuellen Status.";
}

export function createCloudConnectionsApi(token, { request = apiRequest } = {}) {
  async function send(path, { method = "GET", body, headers, signal, timeoutMs = 90000 } = {}) {
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const controller = new AbortController(), abort = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), timeoutMs);
    try {
      const value = await request(path, { token, method, body, headers, signal: controller.signal,
        allowFailover: false, sensitive: true, cache: "no-store", credentials: "same-origin" });
      if (controller.signal.aborted) throw controller.signal.reason || new DOMException("Abgebrochen", "AbortError");
      return value;
    } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); }
  }
  return {
    async list({ signal } = {}) {
      const value = await send(BASE, { signal });
      if (!object(value) || !Array.isArray(value.connections) || value.connections.length > 1000 || !Array.isArray(value.providers)) invalid();
      const items = value.connections.map(normalizeCloudConnection), seen = new Set();
      for (const item of items) { if (seen.has(item.id)) invalid(); seen.add(item.id); }
      const providers = value.providers.map(item => normalizeCloudProviderConfiguration(item));
      if (new Set(providers.map(item => item.provider)).size !== providers.length) invalid();
      return { items, connections: items, providers, capabilities: { folderDelete: false } };
    },
    async providerConfig(provider, { signal } = {}) { return normalizeCloudProviderConfiguration(await send(`${BASE}/providers/${providerId(provider)}/config`, { signal }), provider); },
    async configureProvider(provider, config, { revision, signal } = {}) {
      if (!object(config) || !text(config.clientId, 1024) || !config.clientId.trim() || !Number.isSafeInteger(revision) || revision < 0
        || config.clientSecret !== undefined && (!text(config.clientSecret, 4096) || !config.clientSecret.length)) fail("CLOUD_CONFIG_INVALID");
      const body = { clientId: config.clientId.trim(), ...(config.clientSecret === undefined ? {} : { clientSecret: config.clientSecret }) };
      const value = await send(`${BASE}/providers/${providerId(provider)}/config`, { method: "PUT", body, headers: { "If-Match": `"${revision}"` }, signal });
      return normalizeCloudProviderConfiguration(value?.configuration, provider);
    },
    async start(config, { signal } = {}) {
      const body = cloudConnectionConfig(config); return validateCloudAuthorization(await send(`${BASE}/oauth/start`, { method: "POST", body, signal }), body.provider);
    },
    async complete(value, { signal } = {}) {
      if (!object(value) || !UUID.test(value.grantId) || !STATE.test(value.state) || !text(value.code, 8192) || !value.code.length) fail("CLOUD_CONFIG_INVALID");
      const body = { grantId: value.grantId, provider: providerId(value.provider), state: value.state, code: value.code };
      const result = normalizeCloudConnection((await send(`${BASE}/oauth/complete`, { method: "POST", body, signal }))?.connection);
      if (result.provider !== body.provider || result.reconnectRequired) invalid(); return result;
    },
    async cancel(grantId, { signal } = {}) {
      const value = await send(`${BASE}/oauth/grants/${identifier(grantId)}`, { method: "DELETE", signal, timeoutMs: 15000 });
      if (value != null && value.ok !== true) invalid(); return { ok: true };
    },
  };
}
