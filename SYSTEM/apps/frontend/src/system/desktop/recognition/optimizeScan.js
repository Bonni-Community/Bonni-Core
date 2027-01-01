// Estimate paper brightness from the lighter pixels in each tile. Expand the
// estimate across neighboring ink, then interpolate it to avoid tile seams.
function paperLevels(data, width, height, cols, rows) {
  const tiles = new Uint8Array(cols * rows);
  const levels = new Uint8Array(tiles.length);
  const histogram = new Uint32Array(256);
  for (let row = 0; row < rows; row++) {
    const top = Math.floor(row * height / rows), bottom = Math.floor((row + 1) * height / rows);
    for (let col = 0; col < cols; col++) {
      const left = Math.floor(col * width / cols), right = Math.floor((col + 1) * width / cols);
      histogram.fill(0);
      for (let y = top; y < bottom; y += 2) {
        for (let x = left; x < right; x += 2) {
          const i = (y * width + x) * 4;
          histogram[luminance(data[i], data[i + 1], data[i + 2])]++;
        }
      }
      const samples = Math.ceil((bottom - top) / 2) * Math.ceil((right - left) / 2);
      let value = 255, skip = Math.floor(samples * 0.2);
      while (value > 0 && skip >= histogram[value]) skip -= histogram[value--];
      tiles[row * cols + col] = value;
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      // Cap brightening in dark regions, such as a table around a receipt.
      let level = 155;
      for (let j = Math.max(0, y - 1); j <= Math.min(y + 1, rows - 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(x + 1, cols - 1); i++) {
          level = Math.max(level, tiles[j * cols + i]);
        }
      }
      levels[y * cols + x] = level;
    }
  }
  return levels;
}

const luminance = (r,g,b) => (77 * r + 150 * g + 29 * b + 128) >> 8;

// A continuous tone curve deepens ink, keeps light grey strokes and rolls
// off paper grain gently. No hard black-and-white threshold or resampling.
function tone(t) {
  if (t <= 0.15) return t * (20 / 0.15);
  if (t <= 0.5) return 20 + (t - 0.15) * (75 / 0.35);
  if (t <= 0.90) return 95 + (t - 0.5) * 315;
  if (t <= 0.965) return 221 + (t - 0.90) * 400;
  if (t <= 0.985) return 247 + (t - 0.965) * 200;
  return Math.min(255, 251 + (t - 0.985) * 60);
}

const pause = () => new Promise(resolve => setTimeout(resolve, 0));

/** Enhance only the working scan. Commit once, after a final cancellation check. */
export async function optimizeScan(canvas, signal) {
  signal?.throwIfAborted();
  const {width, height} = canvas;
  if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 32768) ||
      width * height > 5_010_000) throw new Error("DOCUMENT_SCAN_SIZE");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("DOCUMENT_SCAN_CANVAS");
  const image = ctx.getImageData(0, 0, width, height);
  const {data} = image;
  const tile = Math.max(24, Math.min(96, Math.round(Math.min(width, height) / 22)));
  const cols = Math.ceil(width / tile), rows = Math.ceil(height / tile);
  const levels = paperLevels(data, width, height, cols, rows);
  const row = new Float32Array(cols);
  const chunk = Math.max(1, Math.ceil(450_000 / width));
  for (let y = 0; y < height; y++) {
    if (y % chunk === 0) {
      await pause();
      signal?.throwIfAborted();
    }
    const v = Math.max(0, (y + 0.5) * rows / height - 0.5);
    const top = Math.floor(v), bottom = Math.min(rows - 1, top + 1);
    for (let x = 0; x < cols; x++) {
      const a = levels[top * cols + x], b = levels[bottom * cols + x];
      row[x] = a + (b - a) * (v - top);
    }
    for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
      const r = data[i], g = data[i+1], b = data[i+2];
      const spread = Math.max(r,g,b) - Math.min(r,g,b);
      if (spread >= 60) continue; // Preserve colored stamps, markings and logos.
      const u = Math.max(0, (x + 0.5) * cols / width - 0.5);
      const left = Math.floor(u), right = Math.min(cols - 1, left + 1);
      const paper = row[left] + (row[right] - row[left]) * (u - left);
      const value = luminance(r,g,b);
      const weight = 1 - spread / 60;
      const adjusted = value + weight * (tone(value / paper) - value);
      const chroma = 1 - 0.65 * weight * Math.max(0, (value - 180) / 75);
      data[i]   = adjusted + chroma * (r - value);
      data[i+1] = adjusted + chroma * (g - value);
      data[i+2] = adjusted + chroma * (b - value);
    }
  }
  signal?.throwIfAborted();
  ctx.putImageData(image, 0, 0);
}
