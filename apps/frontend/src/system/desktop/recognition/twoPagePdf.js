const maxBytes = 25 * 1024 * 1024;
const invalid = () => { throw new Error("DOCUMENT_PHOTO_INVALID"); };
const identity = [1,0,0,1,0,0];
export function checkPdfSize(size) {
  if (size > maxBytes) {
    const code = "DOCUMENT_PHOTO_PDF_TOO_LARGE";
    throw Object.assign(new Error(code),{code});
  }
}

function pageObjects(page, number, layer, object) {
  const {width,height,bytes,space,filter,mask,matrix=identity} = page;
  if (![width,height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 32768) ||
      !(bytes instanceof Blob) || !bytes.size || !["DeviceRGB","DeviceGray"].includes(space) ||
      !["DCTDecode","FlateDecode"].includes(filter) || matrix.length !== 6 ||
      !matrix.every(n => n === 0 || n === 1 || n === -1)) invalid();
  const scale = 842 / Math.max(width,height);
  const w = Number(((matrix[0] ? width : height)*scale).toFixed(4));
  const h = Number(((matrix[0] ? height : width)*scale).toFixed(4));
  const transform = matrix.map((n,i) => n * (i % 2 === 0 ? w : h)).join(" ");
  let draw = `q\n${transform} cm\n/Photo Do\nQ\n`;
  let font = "";
  if (layer) {
    // All lengths and offsets rely on single-byte ASCII syntax. The text
    // encoder represents OCR as hex strings, never as PDF operators.
    if (![layer.font,layer.content].every(value => typeof value === "string" && /^[\x09\x0a\x0d\x20-\x7e]*$/u.test(value))) invalid();
    font = ` /Font << /F1 ${layer.font} >>`;
    const sx = (w / width).toFixed(8), sy = (h / height).toFixed(8);
    draw += `q\n${sx} 0 0 ${sy} 0 0 cm\n${layer.content}\nQ\n`;
  }
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Photo ${number+1} 0 R >>${font} >> /Contents ${number+2} 0 R >>`);
  const image = `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8`;
  const alpha = mask ? " /SMask 9 0 R" : "";
  object(`<< ${image} /ColorSpace /${space} /Filter /${filter}${alpha} /Length ${bytes.size} >>\nstream\n`, bytes, "\nendstream");
  object(`<< /Length ${draw.length} >>\nstream\n${draw}endstream`);
  if (mask) {
    if (number !== 6 || !(mask instanceof Blob) || !mask.size) invalid();
    object(`<< ${image} /ColorSpace /DeviceGray /Filter /FlateDecode /Length ${mask.size} >>\nstream\n`,mask,"\nendstream");
  }
}

/** Fixed order: processed scan with optional invisible OCR, then the full photo.
 * Neither source names nor OCR text can enter PDF syntax as literal strings. */
export function twoPagePdfParts(scan, reference, layer) {
  const parts = [], offsets = [];
  let size = 0;
  function append(piece) {
    size += typeof piece === "string" ? piece.length : piece.size;
    checkPdfSize(size);
    parts.push(piece);
  }
  function object(...body) {
    offsets.push(size);
    append(`${offsets.length} 0 obj\n`);
    for (const piece of body) append(piece);
    append("\nendobj\n");
  }
  append("%PDF-1.4\n%");
  append(new Blob([new Uint8Array([0xe2,0xe3,0xcf,0xd3,10])]));
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>");
  pageObjects(scan,3,layer,object);
  pageObjects(reference,6,null,object);
  const start = size, count = offsets.length + 1;
  append(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (const offset of offsets) append(String(offset).padStart(10, "0") + " 00000 n \n");
  append(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return parts;
}
