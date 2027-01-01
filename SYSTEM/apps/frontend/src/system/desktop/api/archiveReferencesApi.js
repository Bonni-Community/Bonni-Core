import { apiRequest } from "../../api/apiClient.js";

const BASE = "/api/system/explorer/workspace/file-references";
const CUID = /^c[a-z0-9]{24}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value, limit) => typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
const errorCodes = new Set(["UNAUTHENTICATED", "FILE_REFERENCE_INPUT_INVALID", "FILE_REFERENCE_RESPONSE_INVALID", "FILE_REFERENCE_TIMEOUT", "FILE_REFERENCE_FAILED"]);

export const isArchiveFileId = value => typeof value === "string" && (CUID.test(value) || UUID.test(value));
export const isArchiveFolderId = value => typeof value === "string" && CUID.test(value);

function failure(code, status) {
  return Object.assign(new Error(archiveReferenceError({ code, status })), {
    code, ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}),
  });
}

export function archiveReferenceError(error) {
  if (error?.name === "AbortError") return "";
  if (error?.status === 401 || error?.code === "UNAUTHENTICATED") return "Bitte melde dich erneut bei Bonni an.";
  if (error?.status === 403) return "Für das Kopieren dieser Datei fehlt die Berechtigung.";
  if (error?.status === 404) return "Die Datei oder der Zielordner ist nicht mehr verfügbar.";
  if (error?.code === "FILE_REFERENCE_INPUT_INVALID") return "Bitte wähle eine Datei und einen beschreibbaren Bonni-Ordner.";
  if (error?.code === "FILE_REFERENCE_RESPONSE_INVALID") return "Die Antwort zum Kopieren der Datei konnte nicht geprüft werden.";
  if (error?.code === "FILE_REFERENCE_TIMEOUT") return "Das Kopieren der Datei hat zu lange gedauert. Bitte prüfe den Zielordner.";
  return "Die Datei konnte nicht kopiert werden. Bitte prüfe den Zielordner und versuche es erneut.";
}

function referenceInput(value) {
  if (!object(value) || !isArchiveFileId(value.sourceFileId) || !isArchiveFolderId(value.targetFolderId)) throw failure("FILE_REFERENCE_INPUT_INVALID");
  return { sourceFileId: value.sourceFileId, targetFolderId: value.targetFolderId };
}

function referenceResult(value, input) {
  const file = value?.file;
  if (!object(value) || value.ok !== true || !object(file) || file.type !== "file"
    || file.id !== input.sourceFileId || file.folderId !== input.targetFolderId || file.fileReference !== true || file.canRename !== false
    || !text(file.displayName, 512) || !file.displayName.trim() || !text(file.originalName, 512) || !file.originalName.trim()
    || !text(file.mimeType, 150) || !file.mimeType || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0) {
    throw failure("FILE_REFERENCE_RESPONSE_INVALID");
  }
  const result = { id: file.id, type: "file", folderId: file.folderId, displayName: file.displayName,
    originalName: file.originalName, mimeType: file.mimeType, sizeBytes: file.sizeBytes, fileReference: true, canRename: false };
  for (const key of ["downloadName", "referenceId", "createdAt", "updatedAt", "modifiedAt"]) {
    if (file[key] !== undefined) {
      if (!text(file[key], key === "downloadName" ? 512 : 256)
        || (key === "referenceId" && !UUID.test(file[key]))
        || (["createdAt", "updatedAt", "modifiedAt"].includes(key) && (!/^\d{4}-\d{2}-\d{2}T/u.test(file[key]) || !Number.isFinite(Date.parse(file[key]))))) throw failure("FILE_REFERENCE_RESPONSE_INVALID");
      result[key] = file[key];
    }
  }
  for (const key of ["canCopy", "canDownload", "encrypted"]) {
    if (typeof file[key] === "boolean") result[key] = file[key];
  }
  return { ok: true, file: result };
}

export function createArchiveReferencesApi(token, { request = apiRequest } = {}) {
  return {
    async create(input, { signal } = {}) {
      const body = referenceInput(input);
      if (typeof token !== "string" || !token.trim()) throw failure("UNAUTHENTICATED");
      if (signal?.aborted) throw new DOMException("Abgebrochen", "AbortError");
      const controller = new AbortController();
      const abort = () => controller.abort(new DOMException("Abgebrochen", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
      const timeout = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), 30000);
      try {
        const value = await request(BASE, { token, method: "POST", body, signal: controller.signal,
          sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" });
        if (controller.signal.aborted) throw controller.signal.reason;
        return referenceResult(value, body);
      } catch (error) {
        if (controller.signal.aborted || error?.name === "AbortError") {
          if (controller.signal.reason?.name === "TimeoutError") throw failure("FILE_REFERENCE_TIMEOUT");
          throw new DOMException("Abgebrochen", "AbortError");
        }
        throw failure(errorCodes.has(error?.code) ? error.code : "FILE_REFERENCE_FAILED", error?.status);
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
      }
    },
  };
}

export function createFileReference(token, input, { signal } = {}) {
  return createArchiveReferencesApi(token).create(input, { signal });
}
