import { apiRequest } from "../../api/apiClient.js";
const BASE = "/api/system/explorer/workspace/usb-connections";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const VOLUME = /^[A-Za-z0-9_-]{1,64}$/;
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value, limit) => typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
const fail = code => { throw Object.assign(new Error("Die USB-Anfrage konnte nicht geprüft werden."), { code }); };
const invalid = () => fail("USB_RESPONSE_INVALID");
export function usbConnectionConfig(value) {
  if (!object(value) || !text(value.name, 100) || !value.name.trim() || !text(value.volumeId, 64) || !VOLUME.test(value.volumeId) || typeof value.readOnly !== "boolean") fail("USB_CONFIG_INVALID");
  return { name: value.name.trim(), volumeId: value.volumeId, readOnly: value.readOnly };
}
function normalizeVolume(value) {
  if (!object(value) || !text(value.id, 64) || !VOLUME.test(value.id) || !text(value.label, 100) || !value.label.trim()
    || typeof value.readOnly !== "boolean" || typeof value.available !== "boolean") invalid();
  return { id: value.id, label: value.label, readOnly: value.readOnly, available: value.available };
}
function normalizeVolumes(value) {
  if (!object(value) || !Array.isArray(value.volumes) || value.volumes.length > 1000 || typeof value.configured !== "boolean") invalid();
  const volumes = value.volumes.map(normalizeVolume); if (new Set(volumes.map(item => item.id)).size !== volumes.length) invalid();
  return { volumes, configured: value.configured };
}
export function normalizeUsbConnection(value) {
  if (!object(value) || !UUID.test(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1
    || typeof value.available !== "boolean" || Object.keys(value).some(key => /password|secret|token|path|mount/i.test(key))) invalid();
  let config; try { config = usbConnectionConfig(value); } catch { invalid(); }
  return { id: value.id, ...config, revision: value.revision, available: value.available,
    ...Object.fromEntries(["createdAt", "updatedAt", "checkedAt"].filter(key => text(value[key], 100)).map(key => [key, value[key]])) };
}
export function usbConnectionError(error) {
  if (error?.name === "AbortError") return "";
  const code = error?.code || error?.data?.error?.code;
  if (code === "USB_CONFIG_INVALID") return "Bitte wähle ein freigegebenes USB-Laufwerk und einen Namen.";
  if (["USB_NOT_CONFIGURED", "USB_VOLUME_NOT_PUBLISHED", "USB_VOLUME_NOT_FOUND"].includes(code)) return "Dieses USB-Laufwerk ist für dein Bonni-Konto nicht freigegeben.";
  if (["USB_UNAVAILABLE", "USB_VOLUME_UNAVAILABLE", "USB_NOT_MOUNTED"].includes(code)) return "Das USB-Laufwerk ist am Bonni-Server derzeit nicht verfügbar.";
  if (["USB_READ_ONLY", "USB_WRITE_DENIED"].includes(code)) return "Dieses USB-Laufwerk kann nur lesend verwendet werden.";
  if (code === "USB_RESPONSE_INVALID") return "Die Antwort zum USB-Laufwerk konnte nicht geprüft werden.";
  if (error?.status === 401 || code === "UNAUTHENTICATED") return "Bitte melde dich erneut bei Bonni an.";
  if (error?.status === 403) return "Für dieses USB-Laufwerk fehlt die Berechtigung.";
  return "Die Verbindung zum USB-Laufwerk konnte nicht geprüft werden. Versuche es erneut.";
}
export function createUsbConnectionsApi(token, { request = apiRequest } = {}) {
  async function send(path, { method = "GET", body, signal } = {}) {
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const controller = new AbortController(), abort = () => controller.abort(signal.reason); signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), 30000);
    try { const result = await request(path, { token, method, body, signal: controller.signal, sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" });
      if (controller.signal.aborted) throw controller.signal.reason || new DOMException("Abgebrochen", "AbortError"); return result;
    } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); }
  }
  return {
    async list({ signal } = {}) {
      const value = await send(BASE, { signal }), published = normalizeVolumes(value);
      if (!Array.isArray(value.connections) || value.connections.length > 1000) invalid();
      const items = value.connections.map(normalizeUsbConnection); if (new Set(items.map(item => item.id)).size !== items.length) invalid();
      return { items, connections: items, ...published };
    },
    async volumes({ signal } = {}) { return normalizeVolumes(await send(`${BASE}/volumes`, { signal })); },
    async test(config, { signal } = {}) {
      const value = await send(`${BASE}/test`, { method: "POST", body: usbConnectionConfig(config), signal });
      if (!object(value) || value.ok !== true || !text(value.checkedAt, 100) || !Number.isFinite(Date.parse(value.checkedAt))) invalid(); return { ok: true, checkedAt: value.checkedAt };
    },
    async create(config, { signal } = {}) { const connection = normalizeUsbConnection((await send(BASE, { method: "POST", body: usbConnectionConfig(config), signal }))?.connection); if (!connection.available) invalid(); return connection; },
  };
}
