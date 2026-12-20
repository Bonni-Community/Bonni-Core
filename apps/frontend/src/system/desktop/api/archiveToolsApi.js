import { apiRequest } from "../../api/apiClient.js";
import { isArchiveFileId } from "./archiveReferencesApi.js";

const BASE = "/api/system/explorer/workspace";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const MESSAGES = Object.freeze({
  ARCHIVE_TOOLS_NOT_INSTALLED: "Installiere 7-Zip zuerst für dein Benutzerkonto im Store.",
  ARCHIVE_TOOLS_UNAVAILABLE: "7-Zip ist momentan nicht verfügbar. Bitte prüfe den Programmstatus im Store.",
  ARCHIVE_TOOLS_SOURCE_DENIED: "Für dieses Archiv fehlt die Berechtigung.",
  ARCHIVE_TOOLS_INPUT_INVALID: "Bitte wähle ein ZIP-, RAR- oder 7z-Archiv und gültige Dateien aus.",
  ARCHIVE_TOOLS_RESULT_INVALID: "Die Antwort zum Archiv konnte nicht geprüft werden. Du kannst denselben Vorgang erneut versuchen.",
  ARCHIVE_TOOLS_LIMIT: "Das Archiv oder die ausgewählten Dateien überschreiten die erlaubte Größe oder Anzahl.",
  ARCHIVE_TOOLS_UNSAFE_PATH: "Dieses Archiv enthält nicht unterstützte Dateipfade und kann nicht übernommen werden.",
  ARCHIVE_TOOLS_UNSUPPORTED: "Dieses Archivformat wird hier nicht unterstützt. Verwende ZIP, RAR oder 7z.",
  ARCHIVE_TOOLS_ENCRYPTED: "Passwortgeschützte Archive können hier noch nicht entpackt werden.",
  ARCHIVE_TOOLS_BUSY: "7-Zip bearbeitet gerade andere Archive. Bitte versuche es gleich erneut.",
  ARCHIVE_TOOLS_TIMEOUT: "Der Entpackauftrag hat sein Zeitlimit erreicht. Du kannst die offenen Dateien fortsetzen.",
  ARCHIVE_TOOLS_FAILED: "Das Archiv konnte nicht verarbeitet werden. Du kannst denselben Vorgang erneut versuchen.",
});

export function archiveToolsError(error) {
  if (error?.name === "AbortError") return "";
  if (error?.status === 401 || error?.code === "UNAUTHENTICATED") return "Bitte melde dich erneut bei Bonni an.";
  if (Object.hasOwn(MESSAGES, error?.code)) return MESSAGES[error.code];
  if (error?.status === 403) return MESSAGES.ARCHIVE_TOOLS_SOURCE_DENIED;
  if (error?.status === 413) return MESSAGES.ARCHIVE_TOOLS_LIMIT;
  return MESSAGES.ARCHIVE_TOOLS_FAILED;
}
function failure(code, status) {
  return Object.assign(new Error(archiveToolsError({ code, status })), { code, ...(status ? { status } : {}) });
}

export function isSupportedArchive(file) {
  const name = file?.originalName || file?.name || file?.displayName || "";
  return /\.(?:zip|rar|7z)$/iu.test(name)
    || /^(?:application\/(?:zip|x-zip-compressed|x-rar-compressed|vnd\.rar|x-7z-compressed))$/iu.test(file?.mimeType || "");
}

function safePath(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 2048 && !CONTROL.test(value)
    && !value.startsWith("/") && !value.includes("\\") && !/^[A-Za-z]:/u.test(value)
    && value.split("/").every(segment => segment && segment !== "." && segment !== "..");
}
function inspectResult(value, sourceFileId) {
  if (!object(value) || value.ok !== true || value.sourceFileId !== sourceFileId || !["zip", "rar", "7z"].includes(value.format)
    || !Array.isArray(value.entries) || value.entries.length > 500) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
  const ids = new Set(), paths = new Set();
  const entries = value.entries.map(entry => {
    if (!object(entry) || typeof entry.id !== "string" || !ENTRY_ID.test(entry.id) || ids.has(entry.id)
      || !safePath(entry.path) || paths.has(entry.path.normalize("NFC")) || !["file", "directory"].includes(entry.type)
      || !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > 100 * 1024 * 1024) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
    ids.add(entry.id); paths.add(entry.path.normalize("NFC"));
    return { id: entry.id, path: entry.path, size: entry.size, type: entry.type };
  });
  return { ok: true, sourceFileId, format: value.format, entries };
}

export function createArchiveToolsApi(token, { request = apiRequest } = {}) {
  async function send(path, { method = "GET", body, signal } = {}) {
    if (typeof token !== "string" || !token.trim()) throw failure("UNAUTHENTICATED", 401);
    if (signal?.aborted) throw new DOMException("Abgebrochen", "AbortError");
    const controller = new AbortController();
    const abort = () => controller.abort(new DOMException("Abgebrochen", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), method === "POST" ? 300000 : 60000);
    try {
      const value = await request(path, { token, method, body, signal: controller.signal,
        sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" });
      if (controller.signal.aborted) throw controller.signal.reason;
      return value;
    } catch (error) {
      if (controller.signal.aborted && controller.signal.reason?.name === "AbortError" || error?.name === "AbortError" && !controller.signal.aborted) throw new DOMException("Abgebrochen", "AbortError");
      const code = error?.code === "UNAUTHENTICATED" || Object.hasOwn(MESSAGES, error?.code) ? error.code : "ARCHIVE_TOOLS_FAILED";
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined;
      throw failure(code, status);
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  }
  const sourcePath = fileId => {
    if (!isArchiveFileId(fileId)) throw failure("ARCHIVE_TOOLS_INPUT_INVALID");
    return `${BASE}/files/${encodeURIComponent(fileId)}/archive`;
  };
  return {
    async capability({ signal } = {}) {
      const value = await send(`${BASE}/archive-tools`, { signal });
      if (!object(value) || value.ok !== true || value.programId !== "sevenzip" || typeof value.installed !== "boolean"
        || typeof value.available !== "boolean" || typeof value.message !== "string" || value.message.length > 1000 || CONTROL.test(value.message)) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
      return { ok: true, programId: "sevenzip", installed: value.installed, available: value.available, message: value.message };
    },
    async inspect(fileId, { signal } = {}) {
      const value = await send(sourcePath(fileId), { signal });
      return inspectResult(value, fileId);
    },
    async extract(fileId, input, { signal } = {}) {
      const path = sourcePath(fileId);
      if (!object(input) || typeof input.operationId !== "string" || !UUID.test(input.operationId) || !Array.isArray(input.entryIds)
        || input.entryIds.length < 1 || input.entryIds.length > 100 || input.entryIds.some(id => typeof id !== "string" || !ENTRY_ID.test(id))
        || new Set(input.entryIds).size !== input.entryIds.length) throw failure("ARCHIVE_TOOLS_INPUT_INVALID");
      const entryIds = [...input.entryIds];
      const value = await send(`${path}/extract`, { method: "POST", body: { operationId: input.operationId, entryIds }, signal });
      if (!object(value) || value.ok !== true || !Array.isArray(value.completed) || !Array.isArray(value.pendingEntryIds)) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
      const expected = new Set(entryIds), seen = new Set();
      const completed = value.completed.map(item => {
        if (!object(item) || !expected.has(item.entryId) || seen.has(item.entryId) || !isArchiveFileId(item.fileId)) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
        seen.add(item.entryId); return { entryId: item.entryId, fileId: item.fileId };
      });
      const pendingEntryIds = value.pendingEntryIds.map(id => {
        if (!expected.has(id) || seen.has(id)) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
        seen.add(id); return id;
      });
      if (seen.size !== expected.size || pendingEntryIds.length && (!object(value.error) || typeof value.error.code !== "string")) throw failure("ARCHIVE_TOOLS_RESULT_INVALID");
      return { ok: true, completed, pendingEntryIds, ...(pendingEntryIds.length ? { error: { code: Object.hasOwn(MESSAGES, value.error.code) ? value.error.code : "ARCHIVE_TOOLS_FAILED", message: archiveToolsError(value.error) } } : {}) };
    },
  };
}

const OPERATION_PREFIX = "bonni.archive-tools.operation:";
/** A request number contains no file contents or credentials; it survives a page reload in this tab. */
export function archiveToolsOperationId(ownerKey, fileId) {
  const key = OPERATION_PREFIX + JSON.stringify([String(ownerKey || ""), fileId]);
  let storage;
  try { storage = globalThis.sessionStorage; } catch {}
  try {
    const previous = JSON.parse(storage?.getItem(key) || "null");
    if (previous && UUID.test(previous.id) && Number.isSafeInteger(previous.createdAt) && previous.createdAt <= Date.now() && Date.now() - previous.createdAt < 24 * 60 * 60 * 1000) return previous.id;
  } catch {}
  const id = crypto.randomUUID();
  try { storage?.setItem(key, JSON.stringify({ id, createdAt: Date.now() })); } catch {}
  return id;
}
export function clearArchiveToolsOperation(ownerKey, fileId) {
  try { globalThis.sessionStorage?.removeItem(OPERATION_PREFIX + JSON.stringify([String(ownerKey || ""), fileId])); } catch {}
}
