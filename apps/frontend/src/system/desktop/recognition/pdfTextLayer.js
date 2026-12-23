// PDF's built-in Helvetica uses WinAnsi (Windows-1252). Encode text as hex,
// keeping OCR output completely outside the PDF content stream grammar.
const special = "€\u0000‚ƒ„…†‡ˆ‰Š‹Œ\u0000Ž\u0000\u0000‘’“”•–—˜™š›œ\u0000žŸ";

export function sanitizePdfLine(text) {
  if (typeof text !== "string") return "";
  return Array.from(text.slice(0, 2048).normalize("NFKC"), char => {
    const n = char.codePointAt(0);
    if ((n >= 32 && n <= 126) || (n >= 161 && n <= 255) || (n && special.includes(char))) return char;
    return " ";
  }).join("").replace(/ +/gu, " ").trim();
}

// Standard Helvetica advances in 1/1000 em. Approximate extended glyphs
// where needed. Fitting each line independently prevents accumulated drift.
const widths = [
  278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
  556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,
  1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,
  667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,
  333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,
  556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,
];
const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
const decimal = n => Number(n.toFixed(5)).toString();

export function pdfTextLayer(lines, width, height) {
  if (!Array.isArray(lines) || ![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 32768)) return null;
  const content = [];
  let remaining = 16384;
  for (const line of lines.slice(0, 512)) {
    if (!line || !remaining) break;
    const {x0,y0,x1,y1} = line;
    if (![x0,y0,x1,y1].every(Number.isFinite) || x0 < 0 || y0 < 0 || x1 > width || y1 > height ||
        x1 - x0 < 1 || y1 - y0 < 1) continue;
    const text = sanitizePdfLine(line.text).slice(0, remaining);
    if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
    let hex = "", advance = 0;
    for (const char of text) {
      const offset = special.indexOf(char);
      const byte = offset < 0 ? char.charCodeAt(0) : 128 + offset;
      hex += byte.toString(16).padStart(2, "0");
      advance += widths[char.normalize("NFD").charCodeAt(0) - 32] ?? 556;
    }
    const scaleX = 1000 * (x1 - x0) / advance;
    const scaleY = (y1 - y0) / 0.925;
    const baseline = height - y1 + 0.207 * scaleY;
    content.push(`${decimal(scaleX)} 0 0 ${decimal(scaleY)} ${decimal(x0)} ${decimal(baseline)} Tm <${hex}> Tj`);
    remaining -= text.length;
  }
  // Rendering mode 3 is invisible, while still supporting search and copy.
  return content.length ? {font,content:"BT\n/F1 1 Tf\n3 Tr\n" + content.join("\n") + "\nET\n"} : null;
}
