import { photoCanvas } from "./documentPixels.js";

const maxBytes = 25 * 1024 * 1024;
const maxChars = 16_384;
const timeoutMs = 35_000;

// File reads and canvas conversion do not take a signal. Abandon them on
// cancellation and consume their eventual settled promises without side effects.
function cancellable(work, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, {once:true});
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

/**
 * Read a local document. Neither the file nor the returned page text is sent
 * to a service. Callers must discard the text when classification finishes.
 * @param {Blob} file
 * @param {AbortSignal} [signal]
 * @returns {Promise<{pages:string[], method:'text'|'ocr'|'mixed', partial:boolean}>}
 */
export async function readDocument(file, signal) {
  signal?.throwIfAborted();
  if (!file?.size || file.size > maxBytes) throw new Error("DOCUMENT_READ_SIZE");
  const limit = new AbortController();
  const cancel = () => limit.abort(signal.reason);
  signal?.addEventListener("abort", cancel, {once:true});
  const timer = setTimeout(() => limit.abort(new Error("DOCUMENT_READ_TIMEOUT")), timeoutMs);
  const wait = work => cancellable(work, limit.signal);
  let reader;
  async function scan(canvas) {
    try {
      limit.signal.throwIfAborted();
      if (!reader) {
        const {openGermanReader} = await wait(import("./localOcr.js"));
        reader = await openGermanReader(limit.signal);
      }
      const blob = await wait(new Promise(resolve => canvas.toBlob(resolve, "image/png")));
      if (!blob) throw new Error("DOCUMENT_OCR_IMAGE");
      const bytes = new Uint8Array(await wait(blob.arrayBuffer()));
      return (await reader.recognize(bytes)).trim();
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  try {
    const header = new DataView(await wait(file.slice(0, 256 * 1024).arrayBuffer()));
    if (header.byteLength >= 5 && header.getUint32(0) === 0x25504446 && header.getUint8(4) === 45) {
      const {readPdf} = await wait(import("./readPdf.js"));
      return await readPdf(file, {scan, wait, signal:limit.signal, maxChars});
    }
    const text = await scan(await photoCanvas(file, header, wait));
    return {pages:[text.slice(0, maxChars)], method:"ocr", partial:!text || text.length > maxChars};
  } catch {
    // Third-party exceptions may contain PDF metadata or arbitrary text.
    limit.signal.throwIfAborted();
    throw new Error("DOCUMENT_READ_FAILED");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    reader?.close();
  }
}
