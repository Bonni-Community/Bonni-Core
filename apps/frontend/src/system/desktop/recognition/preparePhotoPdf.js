import { photoPdf } from "./photoPdf.js";
import { openGermanReader } from "./localOcr.js";

// Use the very same pixels as the preview and PDF. Tesseract coordinates
// therefore already reflect orientation and downscaling.
async function recognize(jpeg, signal) {
  signal?.throwIfAborted();
  const limit = new AbortController();
  const cancel = () => limit.abort();
  const timeout = setTimeout(cancel, 25_000);
  signal?.addEventListener("abort", cancel, {once:true});
  let reader;
  try {
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    limit.signal.throwIfAborted();
    reader = await openGermanReader(limit.signal);
    return await reader.recognizeLayout(bytes);
  } catch {
    // Failed or timed-out text recognition still permits an image PDF.
    // A user cancellation or account change always cancels the entire job.
    signal?.throwIfAborted();
    return [];
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    reader?.close();
  }
}

export async function preparePhotoPdf(file, signal) {
  let preview, reference, searchable = false;
  const pdf = await photoPdf([file], {
    signal, recognize,
    onPreview(jpeg) { preview = jpeg; },
    onReference(source) { reference = source; },
    onTextLayer(embedded) { searchable = embedded === true; },
  });
  signal?.throwIfAborted();
  return {pdf, preview, reference, searchable};
}
