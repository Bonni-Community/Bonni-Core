import { apiRequest } from "../../api/apiClient.js";
import { isArchiveFileId } from "./archiveReferencesApi.js";

const BASE = "/api/system/explorer/workspace/document-archive";
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const validPath = value => typeof value === "string" && value.length <= 2048 &&
  /^(documents|images|audio|video|archives|programs|other)(?:\/[a-z0-9_-]+)*$/u.test(value);

const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const fail = code => { throw Object.assign(new Error(documentArchiveError({ code })), { code }); };

export function validArchiveBusiness(value) {
  return object(value) && [null, "TILL", "INVOICE", "CONTRACT"].includes(value.kind)
    && Number.isSafeInteger(value.revision) && value.revision >= 0
    && typeof value.stueberl === "boolean" && typeof value.kontor === "boolean"
    && (value.kind !== null || (!value.stueberl && !value.kontor));
}

function uploadFileResult(file) {
  const result = { id: file.id, type: "file" };
  if (typeof file.originalName === "string" && file.originalName.length <= 255 && file.originalName.trim()
    && !/[\\/\u0000-\u001f\u007f]/u.test(file.originalName)) result.originalName = file.originalName;
  if (validArchiveBusiness(file.business)) {
    const { kind, revision, stueberl, kontor, suggested } = file.business;
    result.business = { kind, revision, stueberl, kontor, suggested: suggested === true,
      ...(file.business.source === "helper" ? { source:"helper" } : {}) };
  }
  return result;
}

export function documentArchiveError(error) {
  if (error?.name === "AbortError") return "";
  if (error?.status === 401 || error?.code === "UNAUTHENTICATED") return "Bitte melde dich erneut bei Bonni an.";
  if (error?.status === 403) return "Für diese Dokumentenablage fehlt die Berechtigung.";
  if (error?.code === "DOCUMENT_ARCHIVE_LIMIT") return "Die Dokumentenablage hat ihre aktuelle Kapazitätsgrenze erreicht.";
  if (error?.status === 413) return "Diese Datei ist für den Upload zu groß.";
  if (error?.code === "DOCUMENT_ARCHIVE_INPUT_INVALID") return "Bitte wähle eine gültige Datei für die Dokumentenablage.";
  if (error?.code === "DOCUMENT_ARCHIVE_RESPONSE_INVALID") return "Der Upload konnte nicht bestätigt werden. Bitte prüfe die Dokumentenablage.";
  if (error?.code === "DOCUMENT_ARCHIVE_UPLOAD_CONFLICT") return "Dieser Uploadauftrag stimmt nicht mehr mit der ausgewählten Datei überein.";
  if (error?.code === "DOCUMENT_ARCHIVE_UPLOAD_STALE") return "Die bereits gespeicherte Datei ist nicht mehr verfügbar. Bitte prüfe die Ablage, bevor du den Uploadauftrag verwirfst.";
  return "Die Dokumentenablage konnte nicht aktualisiert werden. Bitte versuche es erneut.";
}

function archivePath(path) {
  if (typeof path !== "string" || path.length > 2048 || /[\\\u0000-\u001f]/u.test(path)) {
    fail("DOCUMENT_ARCHIVE_INPUT_INVALID");
  }
  return path;
}

function uploadInput(value) {
  const file = value?.file;
  const displayName = value?.displayName || file?.name;
  const label = (name, limit) => typeof name === "string" && Boolean(name.trim()) && name.length <= limit && !/[\u0000-\u001f\u007f]/u.test(name);
  if (!object(value) || !file || typeof file.arrayBuffer !== "function" || typeof file.slice !== "function"
    || !Number.isSafeInteger(file.size) || file.size < 0 || !label(file.name, 255) || !label(displayName, 180)
    || (value.uploadId !== undefined && !UPLOAD_ID.test(value.uploadId))
    || (file.type && (typeof file.type !== "string" || file.type.length > 150 || /[\u0000-\u001f\u007f]/u.test(file.type)))) fail("DOCUMENT_ARCHIVE_INPUT_INVALID");
  try {
    return { body: file, headers: { "Content-Type": "application/octet-stream",
      "X-Archive-Original-Name": encodeURIComponent(file.name), "X-Archive-Display-Name": encodeURIComponent(displayName.trim()),
      "X-Archive-Content-Type": encodeURIComponent(file.type || "application/octet-stream"),
      ...(value.uploadId ? { "X-Archive-Upload-Id": value.uploadId } : {}) } };
  } catch { return fail("DOCUMENT_ARCHIVE_INPUT_INVALID"); }
}

export function createDocumentArchiveApi(token, { request = apiRequest } = {}) {
  async function send(path, { method = "GET", body, headers, signal, responseType } = {}) {
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED");
    if (signal?.aborted) throw new DOMException("Abgebrochen", "AbortError");
    const controller = new AbortController();
    const abort = () => controller.abort(new DOMException("Abgebrochen", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), method === "POST" ? 120000 : 30000);
    try {
      const value = await request(path, { token, method, body, headers, signal: controller.signal, ...(responseType ? {responseType} : {}),
        sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" });
      if (controller.signal.aborted) throw controller.signal.reason;
      return value;
    } catch (error) {
      if ((controller.signal.aborted && controller.signal.reason?.name !== "TimeoutError") || error?.name === "AbortError" && !controller.signal.aborted) throw new DOMException("Abgebrochen", "AbortError");
      const code = ["UNAUTHENTICATED", "DOCUMENT_ARCHIVE_LIMIT", "DOCUMENT_ARCHIVE_UPLOAD_CONFLICT", "DOCUMENT_ARCHIVE_UPLOAD_STALE"].includes(error?.code) ? error.code : "DOCUMENT_ARCHIVE_FAILED";
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined;
      throw Object.assign(new Error(documentArchiveError({ code, status })), { code, ...(status ? { status } : {}) });
    } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); }
  }
  return {
    list(path = "", { signal } = {}) { return send(`${BASE}?path=${encodeURIComponent(archivePath(path))}`, { signal }); },
    async recognitionAvailable({signal} = {}) {
      const result = await send(BASE + "/recognition", {signal});
      return result?.ok === true && result.available === true;
    },
    async recognitionOriginal(fileId, {signal} = {}) {
      if (!isArchiveFileId(fileId)) fail("DOCUMENT_ARCHIVE_INPUT_INVALID");
      return send(`/api/system/explorer/workspace/files/${encodeURIComponent(fileId)}/download`, {signal, responseType:"blob"});
    },
    async recognize(fileId, pages, {signal} = {}) {
      if (!isArchiveFileId(fileId) || !Array.isArray(pages) || pages.length < 1 || pages.length > 4
        || ![...pages].every(mask => Number.isSafeInteger(mask) && mask >= 0 && mask < 2 ** 30)) {
        fail("DOCUMENT_ARCHIVE_INPUT_INVALID");
      }
      // Never forward extracted strings, the filename or any permissions.
      return send(`${BASE}/files/${encodeURIComponent(fileId)}/recognition`, {
        method:"POST", body:{revision:0, pages:[...pages]}, signal,
      });
    },
    async updateBusiness(fileId, input, { signal } = {}) {
      if (!isArchiveFileId(fileId) || !validArchiveBusiness(input)) fail("DOCUMENT_ARCHIVE_INPUT_INVALID");
      const { kind, revision, stueberl, kontor } = input;
      const result = await send(`${BASE}/files/${encodeURIComponent(fileId)}/business`, {
        method: "POST", body: { kind, revision, stueberl, kontor }, signal,
      });
      const value = result?.business;
      if (result?.ok !== true || !validArchiveBusiness(value) || value.revision !== revision + 1
        || value.kind !== kind || value.stueberl !== stueberl || value.kontor !== kontor) fail("DOCUMENT_ARCHIVE_RESPONSE_INVALID");
      return { business: { kind, revision: value.revision, stueberl, kontor,
        ...(value.source === "helper" ? {source:"helper"} : {}) },
        documentArchivePath: validPath(result.documentArchivePath) ? result.documentArchivePath : null };
    },
    async uploadStatus(uploadId, { signal } = {}) {
      if (typeof uploadId !== "string" || !UPLOAD_ID.test(uploadId)) fail("DOCUMENT_ARCHIVE_INPUT_INVALID");
      const value = await send(`${BASE}/uploads/${encodeURIComponent(uploadId)}`, { signal });
      if (!object(value) || value.ok !== true || value.uploadId !== uploadId || typeof value.uploaded !== "boolean") fail("DOCUMENT_ARCHIVE_RESPONSE_INVALID");
      if (!value.uploaded) return { ok: true, uploadId, uploaded: false };
      if (value.documentArchive !== true || !object(value.file) || !isArchiveFileId(value.file.id) || value.file.type !== "file"
        || !validPath(value.documentArchivePath)) fail("DOCUMENT_ARCHIVE_RESPONSE_INVALID");
      return { ok: true, uploadId, uploaded: true, file: uploadFileResult(value.file), documentArchive: true, documentArchivePath: value.documentArchivePath };
    },
    async upload(input, { signal } = {}) {
      const value = await send(`${BASE}/files`, { method: "POST", ...uploadInput(input), signal });
      const path = value?.documentArchivePath;
      if (!object(value) || value.ok !== true || value.documentArchive !== true || !object(value.file) || !isArchiveFileId(value.file.id) || value.file.type !== "file"
        || !validPath(path)) fail("DOCUMENT_ARCHIVE_RESPONSE_INVALID");
      return { ok: true, file: uploadFileResult(value.file), documentArchive: true, documentArchivePath: path };
    },
  };
}

/** Reads the authorized virtual index; root intake never accepts a destination folder. */
export function fetchDocumentArchive(token, path = "", { signal } = {}) {
  return createDocumentArchiveApi(token).list(path, { signal });
}

export function uploadDocumentArchiveFile(token, input, { signal } = {}) {
  return createDocumentArchiveApi(token).upload(input, { signal });
}

export function getDocumentArchiveUploadStatus(token, uploadId, { signal } = {}) {
  return createDocumentArchiveApi(token).uploadStatus(uploadId, { signal });
}
