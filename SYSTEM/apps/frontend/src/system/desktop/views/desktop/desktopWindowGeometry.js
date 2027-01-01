/** Geometry for desktop windows, in workspace CSS pixels (the taskbar is excluded). */
const DEFAULT_MINIMUM = Object.freeze({ width: 280, height: 160 });
const DIRECTIONS = new Set(["n", "ne", "e", "se", "s", "sw", "w", "nw"]);

const finite = (value, fallback = 0) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const between = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));

function limits(bounds, minimum = DEFAULT_MINIMUM) {
  const width = Math.max(0, finite(bounds?.width));
  const height = Math.max(0, finite(bounds?.height));
  return {
    width,
    height,
    minimumWidth: Math.min(width, Math.max(0, finite(minimum?.width, DEFAULT_MINIMUM.width))),
    minimumHeight: Math.min(height, Math.max(0, finite(minimum?.height, DEFAULT_MINIMUM.height))),
  };
}

/** Adapt the minimum to tiny viewports and keep the entire window inside its workspace. */
export function clampWindowRect(rect, bounds, minSize = DEFAULT_MINIMUM) {
  const limit = limits(bounds, minSize);
  const width = between(finite(rect?.width, limit.minimumWidth), limit.minimumWidth, limit.width);
  const height = between(finite(rect?.height, limit.minimumHeight), limit.minimumHeight, limit.height);
  return {
    x: between(finite(rect?.x), 0, Math.max(0, limit.width - width)),
    y: between(finite(rect?.y), 0, Math.max(0, limit.height - height)),
    width,
    height,
  };
}

/** Resizing a north/west edge preserves the opposing edge, including at the minimum size. */
export function resizeWindowRect(startRect, direction, dx, dy, bounds, minSize = DEFAULT_MINIMUM) {
  const start = clampWindowRect(startRect, bounds, minSize);
  if (!DIRECTIONS.has(direction)) return start;
  const limit = limits(bounds, minSize);
  const horizontal = finite(dx), vertical = finite(dy);
  let left = start.x, right = start.x + start.width;
  let top = start.y, bottom = start.y + start.height;
  if (direction.includes("w")) left = between(left + horizontal, 0, right - limit.minimumWidth);
  if (direction.includes("e")) right = between(right + horizontal, left + limit.minimumWidth, limit.width);
  if (direction.includes("n")) top = between(top + vertical, 0, bottom - limit.minimumHeight);
  if (direction.includes("s")) bottom = between(bottom + vertical, top + limit.minimumHeight, limit.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Moving never silently enlarges a deliberately small window. */
export function moveWindowRect(startRect, dx, dy, bounds) {
  const start = clampWindowRect(startRect, bounds, { width: 0, height: 0 });
  return clampWindowRect({ ...start, x: start.x + finite(dx), y: start.y + finite(dy) }, bounds,
    { width: 0, height: 0 });
}

const INITIAL_SIZES = Object.freeze({
  computer: { width: 900, height: 560 },
  trash: { width: 460, height: 330 },
  settings: { width: 460, height: 330 },
  "folder-options": { width: 600, height: 510 },
  folderoptions: { width: 600, height: 510 },
  display: { width: 420, height: 330 },
  store: { width: 760, height: 550 },
});

/** Index is zero-based; cascades retain room to find the desktop icons and titlebars. */
export function defaultWindowRect(type, index, bounds) {
  const limit = limits(bounds);
  const size = INITIAL_SIZES[type] || INITIAL_SIZES.computer;
  const cascade = Math.max(0, Math.floor(finite(index))) % 6;
  return clampWindowRect({
    x: 24 + cascade * 24,
    y: 20 + cascade * 24,
    width: Math.min(size.width, Math.max(limit.minimumWidth, limit.width * 0.85)),
    height: Math.min(size.height, Math.max(limit.minimumHeight, limit.height * 0.85)),
  }, bounds);
}
