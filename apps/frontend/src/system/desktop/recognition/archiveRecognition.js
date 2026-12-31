import { createDocumentArchiveApi, validArchiveBusiness } from "../api/documentArchiveApi.js";
import { isArchiveFileId } from "../api/archiveReferencesApi.js";
import { documentSignals } from "./documentSignals.js";

const folders = { TILL:"receipts", INVOICE:"invoices", CONTRACT:"contracts" };
const noChange = (outcome, partial = false) => ({outcome, business:null, documentArchivePath:null, partial});

function validFolder(path, kind) {
  if (path === null) return true;
  if (typeof path !== "string" || path.length > 1024) return false;
  const [root, folder, ...years] = path.split("/");
  if (root !== "documents" || folder !== folders[kind] || years.length > 22) return false;
  if (years.length === 0) return true;
  const last = years.pop();
  return /^y-(?:[1-9]\d{3}|undated)$/u.test(last) &&
    years.every(segment => /^r-(?:[1-9]\d{3}|undated)-(?:[1-9]\d{3}|undated)$/u.test(segment));
}

function confirmation(result, partial) {
  const stale = noChange("stale", partial);
  if (result?.ok !== true) return stale;
  const { outcome, business, documentArchivePath } = result;
  if (["uncertain","conflict","empty"].includes(outcome)) {
    return business === null && documentArchivePath === null ? noChange(outcome, partial) : stale;
  }
  if (outcome !== "classified" || !validArchiveBusiness(business) || !business.kind ||
      business.revision !== 1 || business.source !== "helper" || business.stueberl || business.kontor ||
      !validFolder(documentArchivePath, business.kind)) return stale;
  return {outcome, business:{kind:business.kind, revision:1, source:"helper", stueberl:false, kontor:false},
    documentArchivePath, partial};
}

async function localReader(blob, signal) {
  // Load the PDF and image readers only when the helper is available.
  const load = import.meta.glob("./readDocument.js")["./readDocument.js"];
  const {readDocument} = await load();
  signal.throwIfAborted();
  return readDocument(blob, signal);
}

async function extract(blob, signal, read) {
  const {pages, partial} = await read(blob, signal);
  try {
    signal.throwIfAborted();
    return { masks:documentSignals(pages).pages, partial:partial === true };
  } finally {
    if (Array.isArray(pages) && !Object.isFrozen(pages)) pages.fill("");
  }
}

/** Analysis is best-effort and independent of intake. Only the authenticated
 * archive service may classify an untouched private original. */
export async function analyzeArchiveFile({token, file, original, signal, onProgress},
  {request, readDocument = localReader} = {}) {
  signal?.throwIfAborted();
  const business = file?.business;
  if (!isArchiveFileId(file?.id) || !validArchiveBusiness(business) || business.revision !== 0 ||
      business.stueberl || business.kontor || (!original && file.canDownload === false)) {
    return noChange("unchanged");
  }
  const api = createDocumentArchiveApi(token, {request});
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abort, {once:true});
  const timeout = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), 55_000);
  const options = {signal:controller.signal};
  let available = false, partial = false;
  try {
    available = await api.recognitionAvailable(options);
    if (!available) return noChange("unavailable");
    controller.signal.throwIfAborted();
    onProgress?.("Bonni Helfer prüft den Inhalt …");
    const blob = original ?? await api.recognitionOriginal(file.id, options);
    controller.signal.throwIfAborted();
    const result = await extract(blob, controller.signal, readDocument);
    partial = result.partial;
    const response = await api.recognize(file.id, result.masks, options);
    controller.signal.throwIfAborted();
    return confirmation(response, partial);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.status === 409) return noChange("stale", partial);
    return noChange(available ? "failed" : "unavailable", partial);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
