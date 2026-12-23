// Limit allocations before decoding camera images. Reading the dimensions
// also avoids relying on the user-provided extension and content type.
export const maxSourcePixels = 32_000_000;
const maxPixels = 2_500_000;
const maxEdge = 2100;
const invalid = () => { throw new Error("DOCUMENT_IMAGE_SIZE"); };

export function scaleFor(width, height, maximum = 1) {
  if (!(width > 0 && height > 0 && Number.isFinite(width * height))) invalid();
  return Math.min(maximum, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
}

export function photoHeader(view) {
  if (view.byteLength < 24) return invalid();
  const u32 = offset => view.getUint32(offset);
  if (u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a && u32(12) === 0x49484452) {
    return ["image/png", u32(16), u32(20)];
  }
  if (u32(0) === 0x52494646 && u32(8) === 0x57454250 && view.byteLength >= 30) {
    const le = offset => view.getUint16(offset, true);
    const le24 = offset => le(offset) + 65536 * view.getUint8(offset + 2);
    if (u32(12) === 0x56503858) return ["image/webp", le24(24)+1, le24(27)+1]; // VP8X
    if (u32(12) === 0x56503820) return ["image/webp", le(26)&16383, le(28)&16383]; // VP8
    if (u32(12) === 0x5650384c) return ["image/webp", (le(21)&16383)+1, ((le24(22)>>6)&16383)+1]; // VP8L
  }
  if (view.getUint16(0) === 0xffd8) {
    // SOF markers contain the original width and height, including progressive JPEG.
    let offset = 2;
    while (offset + 9 <= view.byteLength && view.getUint8(offset++) === 0xff) {
      while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
      if (offset + 8 > view.byteLength) break;
      const marker = view.getUint8(offset++);
      if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(offset);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker) && length >= 8) {
        return ["image/jpeg", view.getUint16(offset + 5), view.getUint16(offset + 3)];
      }
      offset += length;
    }
  }
  throw new Error("DOCUMENT_IMAGE_FORMAT");
}

export function whiteCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width));
  canvas.height = Math.max(1, Math.floor(height));
  const context = canvas.getContext("2d", {alpha:false});
  if (!context) throw new Error("DOCUMENT_CANVAS");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  return {canvas, context};
}

export async function photoCanvas(file, header, wait) {
  const [mime, width, height] = photoHeader(header);
  if (width * height > maxSourcePixels || Math.max(width, height) > 32768) invalid();
  const scale = scaleFor(width, height);
  const resize = scale < 1 ? {
    resizeWidth:Math.max(1,Math.floor(width * scale)),
    resizeHeight:Math.max(1,Math.floor(height * scale)),
    resizeQuality:"high",
  } : {};
  const decode = createImageBitmap(file.slice(0, file.size, mime), {imageOrientation:"from-image", ...resize});
  let image;
  try {
    image = await wait(decode);
    const factor = scaleFor(image.width, image.height);
    const {canvas,context} = whiteCanvas(image.width * factor, image.height * factor);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    if (image) image.close();
    else decode.then(late => late.close(), () => {});
  }
}
