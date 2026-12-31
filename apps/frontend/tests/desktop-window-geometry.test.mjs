import assert from "node:assert/strict";
import test from "node:test";
import { clampWindowRect, defaultWindowRect, moveWindowRect, resizeWindowRect }
  from "../src/system/desktop/views/desktop/desktopWindowGeometry.js";

const bounds = { width: 1000, height: 800 };
const start = Object.freeze({ x: 100, y: 80, width: 400, height: 300 });

test("each of eight resize handles moves only its own edges", () => {
  const expected = {
    n: { x: 100, y: 110, width: 400, height: 270 },
    ne: { x: 100, y: 110, width: 440, height: 270 },
    e: { x: 100, y: 80, width: 440, height: 300 },
    se: { x: 100, y: 80, width: 440, height: 330 },
    s: { x: 100, y: 80, width: 400, height: 330 },
    sw: { x: 140, y: 80, width: 360, height: 330 },
    w: { x: 140, y: 80, width: 360, height: 300 },
    nw: { x: 140, y: 110, width: 360, height: 270 },
  };
  for (const [direction, rect] of Object.entries(expected)) {
    assert.deepEqual(resizeWindowRect(start, direction, 40, 30, bounds), rect, direction);
  }
  assert.deepEqual(start, { x: 100, y: 80, width: 400, height: 300 });
});

test("north and west shrinking stop at the minimum while the opposite corner remains anchored", () => {
  assert.deepEqual(resizeWindowRect(start, "nw", 9000, 9000, bounds),
    { x: 220, y: 220, width: 280, height: 160 });
  assert.deepEqual(resizeWindowRect(start, "nw", -9000, -9000, bounds),
    { x: 0, y: 0, width: 500, height: 380 });
});

test("south and east growing stop at workspace boundaries and custom minima are respected", () => {
  assert.deepEqual(resizeWindowRect(start, "se", Number.MAX_VALUE, Number.MAX_VALUE, bounds),
    { x: 100, y: 80, width: 900, height: 720 });
  assert.deepEqual(resizeWindowRect(start, "se", -9000, -9000, bounds, { width: 320, height: 200 }),
    { x: 100, y: 80, width: 320, height: 200 });
});

test("moving preserves deliberately resized dimensions and retains the complete titlebar", () => {
  assert.deepEqual(moveWindowRect(start, 9000, -9000, bounds),
    { x: 600, y: 0, width: 400, height: 300 });
  assert.deepEqual(moveWindowRect({ x: 10, y: 10, width: 120, height: 90 }, 20, 30, bounds),
    { x: 30, y: 40, width: 120, height: 90 });
});

test("tiny and hidden workspaces adapt minimum dimensions without overflow", () => {
  const tiny = { width: 120, height: 70 };
  assert.deepEqual(clampWindowRect(start, tiny), { x: 0, y: 0, width: 120, height: 70 });
  assert.deepEqual(resizeWindowRect(start, "nw", 10, 10, tiny), { x: 0, y: 0, width: 120, height: 70 });
  assert.deepEqual(defaultWindowRect("settings", 10, { width: 0, height: 0 }),
    { x: 0, y: 0, width: 0, height: 0 });
});

test("non-finite and malformed measurements never escape as NaN or Infinity", () => {
  for (const rect of [null, {}, { x: NaN, y: Infinity, width: -100, height: -100 }]) {
    const result = clampWindowRect(rect, bounds);
    assert.deepEqual(result, { x: 0, y: 0, width: 280, height: 160 });
    assert.ok(Object.values(result).every(Number.isFinite));
  }
  assert.deepEqual(resizeWindowRect(start, "se", NaN, Infinity, bounds), start);
  assert.deepEqual(resizeWindowRect(start, "unknown", 50, 50, bounds), start);
  assert.deepEqual(clampWindowRect(start, { width: NaN, height: -20 }),
    { x: 0, y: 0, width: 0, height: 0 });
});

test("compact panel defaults and cascading explorer windows fit their measured workspace", () => {
  assert.deepEqual(defaultWindowRect("settings", 0, bounds), { x: 24, y: 20, width: 460, height: 330 });
  assert.deepEqual(defaultWindowRect("folder-options", 1, bounds), { x: 48, y: 44, width: 600, height: 510 });
  assert.deepEqual(defaultWindowRect("computer", 0, bounds), { x: 24, y: 20, width: 850, height: 560 });
});

test("two independently resized windows can occupy adjacent desktop halves", () => {
  const desktop = { width: 800, height: 600 };
  const half = resizeWindowRect({ x: 0, y: 0, width: 680, height: 510 }, "e", -280, 0, desktop);
  const adjacent = moveWindowRect(half, 400, 0, desktop);
  assert.deepEqual(half, { x: 0, y: 0, width: 400, height: 510 });
  assert.deepEqual(adjacent, { x: 400, y: 0, width: 400, height: 510 });
  assert.equal(half.x + half.width, adjacent.x);
});
