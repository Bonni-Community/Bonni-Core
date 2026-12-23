import { getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerAsset from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { maxSourcePixels, scaleFor, whiteCanvas } from "./documentPixels.js";

const maxPages = 4;
const maxScans = 2;

async function nativeText(page, wait, maxChars) {
  // Avoid materializing an arbitrarily large page of text objects.
  const stream = page.streamTextContent().getReader();
  let text = "", previousY;
  try {
    while (true) {
      const {done, value} = await wait(stream.read());
      if (done) return {text:text.trim(), truncated:false};
      for (const item of value.items) {
        if (typeof item.str !== "string") continue;
        const y = item.transform?.[5];
        if (Number.isFinite(y) && Number.isFinite(previousY) && Math.abs(y - previousY) > 2 && !text.endsWith("\n")) {
          text = text.trimEnd() + "\n";
        }
        if (text.length + item.str.length > maxChars) {
          return {text:(text + item.str.slice(0, Math.max(0, maxChars - text.length))).slice(0, maxChars).trim(), truncated:true};
        }
        text += item.str;
        if (item.hasEOL) text = text.trimEnd() + "\n";
        else if (item.str && !text.endsWith(" ")) text += " ";
        previousY = y;
      }
    }
  } finally {
    void stream.cancel(new Error("DOCUMENT_TEXT_END")).catch(() => {});
  }
}

async function scanPage(page, scan, wait) {
  const size = page.getViewport({scale:1});
  const viewport = page.getViewport({scale:scaleFor(size.width, size.height, 3)});
  const {canvas, context} = whiteCanvas(viewport.width, viewport.height);
  let render;
  try {
    render = page.render({canvas, canvasContext:context, viewport, annotationMode:0});
    await wait(render.promise);
    render = undefined;
    return await scan(canvas);
  } finally {
    render?.cancel();
    canvas.width = canvas.height = 0;
  }
}

export async function readPdf(file, {scan, wait, signal, maxChars}) {
  const url = new URL(workerAsset, location.href);
  if (url.origin !== location.origin) throw new Error("DOCUMENT_PDF_ORIGIN");
  const bytes = new Uint8Array(await wait(file.arrayBuffer()));
  const port = new Worker(url, {type:"module", name:"Bonni PDF"});
  let worker, task;
  try {
    worker = PDFWorker.create({port, verbosity:0});
    task = getDocument({
      data:bytes, worker, verbosity:0, useWasm:false, useWorkerFetch:false, enableXfa:false,
      disableFontFace:true, useSystemFonts:true, disableWorkerRendering:true,
      maxImageSize:maxSourcePixels, canvasMaxAreaInBytes:10_000_000,
    });
    const ready = new Promise((_, reject) => {
      port.onerror = port.onmessageerror = () => reject(new Error("DOCUMENT_PDF_WORKER"));
    });
    const pdf = await wait(Promise.race([task.promise, ready]));
    const pages = [];
    let scanned = 0, hasText = false, hasOcr = false, partial = pdf.numPages > maxPages;
    for (let i = 1; i <= Math.min(pdf.numPages, maxPages); i++) {
      let page, text = "";
      try {
        page = await wait(pdf.getPage(i));
        const layer = await nativeText(page, wait, maxChars);
        text = layer.text;
        if (layer.truncated) partial = true;
        // A date, page number or very short header alone is not a text layer.
        const hasLayer = /(?:\p{L}[^\p{L}]*){6}/u.test(text);
        if (hasLayer) hasText = true;
        else if (scanned < maxScans) {
          scanned++;
          const recognized = await scanPage(page, scan, wait);
          if (recognized) {
            hasOcr = true;
            if (recognized.length > maxChars) partial = true;
            text = recognized.slice(0, maxChars);
          } else partial = true;
        } else partial = true;
      } catch {
        signal.throwIfAborted();
        partial = true;
      } finally {
        page?.cleanup();
      }
      pages.push(text);
    }
    return {pages, method:hasText && hasOcr ? "mixed" : hasOcr || scanned && !hasText ? "ocr" : "text", partial};
  } finally {
    // A worker still starting, or one that failed to start, cannot complete
    // PDF.js's shutdown handshake. Always release our actual worker as well.
    if (task) {
      let timer;
      await Promise.race([
        wait(task.destroy()).catch(() => {}),
        new Promise(resolve => {timer = setTimeout(resolve, 300);}),
      ]);
      clearTimeout(timer);
    }
    worker?.destroy();
    port.terminate();
  }
}
