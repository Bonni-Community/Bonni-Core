import { maxSourcePixels, photoHeader, whiteCanvas } from "./documentPixels.js";
import { optimizeScan } from "./optimizeScan.js";
import { referencePhoto } from "./referencePhoto.js";
import { checkPdfSize, twoPagePdfParts } from "./twoPagePdf.js";
import { pdfTextLayer } from "./pdfTextLayer.js";

const maxBytes = 25 * 1024 * 1024;
const invalid = () => { throw new Error("DOCUMENT_PHOTO_INVALID"); };
const mime = { jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", webp:"image/webp" };
const format = file => mime[/\.(jpe?g|png|webp)$/iu.exec(file?.name)?.[1].toLowerCase()];

/** Quick UI eligibility. The actual format and dimensions are checked before decoding. */
export function canConvertPhoto(file) {
  const expected = format(file);
  return Boolean(expected && file.size > 0 && file.size <= maxBytes &&
    (!file.type || file.type === expected || file.type === "application/octet-stream"));
}

function checkStill(view, type) {
  if (type === "image/webp") {
    // The animation flag is part of the VP8X header.
    if (view.getUint32(12) === 0x56503858 && (view.getUint8(20) & 2)) invalid();
  } else if (type === "image/png") {
    // APNG must declare acTL before the first IDAT. Refuse an inconclusive header.
    for (let i = 8; i + 8 <= view.byteLength; i += view.getUint32(i) + 12) {
      const chunk = view.getUint32(i + 4);
      if (chunk === 0x6163544c) invalid();
      if (chunk === 0x49444154) return;
    }
    invalid();
  }
}

async function preparePages(file,signal) {
  const header = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
  signal?.throwIfAborted();
  const [type, w, h] = photoHeader(header);
  if (type !== format(file) || !w || !h || w*h > maxSourcePixels || Math.max(w,h) > 32768) invalid();
  checkStill(header, type);

  const source = file.slice(0,file.size,type);
  const bitmap = await createImageBitmap(source, {imageOrientation:"from-image"});
  let canvas, reference;
  try {
    try {
      signal?.throwIfAborted();
      const {width,height} = bitmap;
      if (!width || !height || width*height !== w*h) invalid();
      // Capture page 2 before any downscaling or adjustment; never substitute a
      // smaller photo if preserving the full resolution would exceed the limit.
      reference = await referencePhoto(source,header,w,h,bitmap,signal);
      signal?.throwIfAborted();
      const scale = Math.min(1,2800/Math.max(width,height),Math.sqrt(5_000_000/(width*height)));
      const surface = whiteCanvas(Math.round(width * scale), Math.round(height * scale));
      canvas = surface.canvas;
      surface.context.imageSmoothingQuality = "high";
      surface.context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    } finally { bitmap.close(); }
    await optimizeScan(canvas,signal);
    signal?.throwIfAborted();
    const jpeg = await new Promise(resolve => canvas.toBlob(resolve,"image/jpeg",0.86));
    signal?.throwIfAborted();
    if (!jpeg?.size || jpeg.type !== "image/jpeg") invalid();
    checkPdfSize(jpeg.size + reference.bytes.size + (reference.mask?.size || 0));
    const scan = {bytes:jpeg,width:canvas.width,height:canvas.height,space:"DeviceRGB",filter:"DCTDecode"};
    return {scan,reference,source};
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
  }
}

/** One still photo yields one file. Page 1 has the enhanced scan and its
 * invisible text layer. Page 2 is the untouched view of the full photo. */
export async function photoPdf(files, { signal, onPreview, onReference, onProgress, recognize, onTextLayer } = {}) {
  signal?.throwIfAborted();
  if (!Array.isArray(files) || files.length !== 1 || !canConvertPhoto(files[0])) invalid();
  const file = files[0];
  const {scan,reference,source} = await preparePages(file,signal);
  signal?.throwIfAborted();
  onPreview?.(scan.bytes);
  onReference?.(source);
  signal?.throwIfAborted();
  let layer = null;
  if (recognize) {
    const lines = await recognize(scan.bytes, signal);
    signal?.throwIfAborted();
    layer = pdfTextLayer(lines, scan.width, scan.height);
  }
  const stem = file.name.replace(/\.[^.]*$/u, "").replace(/[\\/\u0000-\u001f\u007f]/gu, "_")
    .slice(0, 176).replace(/[\ud800-\udbff]$/u, "").trim() || "Foto";
  const pdf = new File(twoPagePdfParts(scan,reference,layer), stem + ".pdf", { type:"application/pdf", lastModified:file.lastModified });
  onTextLayer?.(Boolean(layer));
  onProgress?.(1, 1);
  signal?.throwIfAborted();
  return pdf;
}
