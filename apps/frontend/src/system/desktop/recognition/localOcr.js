import germanData from "@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz?url";

// Core ships these Tesseract.js 7 assets with Capture. Only this worker's
// response is allowed to compile WebAssembly. Do not start a blob worker or
// weaken the page policy to enable OCR.
const asset = "/capture-addon/dev41/capture/ocr/";

// Keep only plausible line boxes and text. Discard word/symbol diagnostics
// and reject low-confidence noise as the sole content of a search layer.
function layoutLines(blocks) {
  const lines = [];
  let length = 0, letters = 0, confident = false;
  for (const block of blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        if (!Number.isFinite(line.confidence) || line.confidence < 30 ||
            typeof line.text !== "string" || line.text.length > 1024) continue;
        const {x0,y0,x1,y1} = line.bbox ?? {};
        if (![x0,y0,x1,y1].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 32768) ||
            x1 <= x0 || y1 <= y0) continue;
        const text = line.text.normalize("NFC").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
        if (!/[\p{L}\d]/u.test(text)) continue;
        length += text.length + 1;
        // Avoid producing an apparently complete but truncated text layer.
        if (lines.length >= 256 || length > 16_384) return [];
        letters += (text.match(/[A-Za-zÄÖÜäöüß]/gu) ?? []).length;
        if (line.confidence >= 50 && /\p{L}{2}/u.test(text)) confident = true;
        lines.push({text, x0, y0, x1, y1});
      }
    }
  }
  return confident && letters >= 6 ? lines : [];
}

function command(worker, action, payload, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function finish(error, value) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(value);
    }
    const cancel = () => finish(signal.reason);
    const failed = () => finish(new Error("DOCUMENT_OCR_FAILED"));
    worker.onerror = worker.onmessageerror = failed;
    worker.onmessage = ({ data }) => {
      if (data?.jobId !== action || data.status === "progress") return;
      if (data.status !== "resolve") return failed();
      if (payload.output?.blocks) return finish(null, data.data?.blocks);
      finish(null, typeof data.data?.text === "string" ? data.data.text : "");
    };
    signal.addEventListener("abort", cancel, {once:true});
    try {
      worker.postMessage({ action, payload, workerId:"document", jobId:action });
    } catch { failed(); }
  });
}

export async function openGermanReader(signal) {
  signal.throwIfAborted();
  const url = new URL(germanData, location.href);
  if (url.origin !== location.origin) throw new Error("DOCUMENT_OCR_ORIGIN");
  const language = await fetch(url, { signal, mode:"same-origin", credentials:"omit", redirect:"error" });
  if (!language.ok) throw new Error("DOCUMENT_OCR_LANGUAGE");
  const data = new Uint8Array(await language.arrayBuffer());
  signal.throwIfAborted();
  // Create the worker before loading the engine so that cancellation works
  // during initialization as well as recognition. Never use a CDN fallback.
  const worker = new Worker(new URL(asset + "worker.min.js", location.origin), {name:"Bonni OCR"});
  const run = (action, payload) => command(worker, action, payload, signal);
  try {
    const corePath = new URL(asset + "tesseract-core-lstm.wasm.js", location.origin).href;
    await run("load", { options:{ corePath, lstmOnly:true } });
    await run("loadLanguage", {
      langs:[{code:"deu", data}], options:{ lstmOnly:true, cacheMethod:"none" },
    });
    await run("initialize", { langs:["deu"], oem:1, config:{} });
    const recognize = (image, output) => run("recognize", {
      image, options:{ tessedit_pageseg_mode:"3", user_defined_dpi:"300" }, output,
    });
    return {
      recognize: image => recognize(image, { text:true }),
      recognizeLayout: async image => layoutLines(await recognize(image, { text:false, blocks:true })),
      close: () => worker.terminate(),
    };
  } catch (error) {
    worker.terminate();
    throw error;
  }
}
