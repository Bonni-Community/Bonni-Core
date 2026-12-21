import { jpegOriginal } from "./jpegOriginal.js";
import { checkPdfSize } from "./twoPagePdf.js";

// PNG, WebP and unusual JPEG color spaces cannot be used directly as JPEG
// XObjects. Deflate the full, oriented browser pixels without a JPEG pass.
// Stream narrow strips instead of allocating a second full-resolution canvas.
async function rasterPhoto(bitmap,signal) {
  const {width,height} = bitmap;
  const tile = document.createElement("canvas");
  tile.width = width;
  tile.height = Math.min(height, Math.max(1,Math.floor(262144/width)));
  const ctx = tile.getContext("2d",{willReadFrequently:true});
  if (!ctx || !globalThis.CompressionStream) throw new Error("DOCUMENT_PHOTO_DEFLATE");
  let hasAlpha = false, compressedSize = 0;
  async function encode(alpha) {
    let y = 0;
    const source = new ReadableStream({
      async pull(control) {
        signal?.throwIfAborted();
        if (y === height) { control.close(); return; }
        const rows = Math.min(tile.height,height-y);
        ctx.clearRect(0,0,width,rows);
        ctx.drawImage(bitmap,0,y,width,rows,0,0,width,rows);
        const rgba = ctx.getImageData(0,0,width,rows).data;
        const out = new Uint8Array(width*rows*(alpha ? 1 : 3));
        if (alpha) {
          for (let i=3,j=0; i<rgba.length; i+=4) out[j++]=rgba[i];
        } else {
          for (let i=0,j=0; i<rgba.length; i+=4) {
            out[j++]=rgba[i]; out[j++]=rgba[i+1]; out[j++]=rgba[i+2];
            if (rgba[i+3] !== 255) hasAlpha = true;
          }
        }
        y += rows;
        control.enqueue(out);
        if (y < height) await new Promise(resolve=>setTimeout(resolve,0));
      },
    });
    const chunks = [];
    const output = new WritableStream({
      write(chunk) {
        signal?.throwIfAborted();
        compressedSize += chunk.byteLength;
        checkPdfSize(compressedSize);
        chunks.push(chunk);
      },
    });
    await source.pipeThrough(new CompressionStream("deflate")).pipeTo(output, {signal});
    return new Blob(chunks);
  }
  try {
    const bytes = await encode(false);
    const mask = hasAlpha ? await encode(true) : null;
    return {width,height,bytes,mask,space:"DeviceRGB",filter:"FlateDecode"};
  } finally { tile.width = tile.height = 0; }
}

export function referencePhoto(source,header,width,height,bitmap,signal) {
  signal?.throwIfAborted();
  if (source.type === "image/jpeg") {
    const info = jpegOriginal(header,width,height);
    if (info) {
      const swapped = info.orientation >= 5;
      if (bitmap.width === (swapped ? height : width) && bitmap.height === (swapped ? width : height)) {
        return {width,height,bytes:source,space:info.space,filter:"DCTDecode",matrix:info.matrix};
      }
    }
  }
  // An 8-bit browser canvas cannot guarantee all samples of a 16-bit PNG.
  // Leave such a file as an original upload instead of silently quantizing it.
  if (source.type === "image/png" && header.getUint8(24)>8) throw new Error("DOCUMENT_PHOTO_DEPTH");
  return rasterPhoto(bitmap,signal);
}
