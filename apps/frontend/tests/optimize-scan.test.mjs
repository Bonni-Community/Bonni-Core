import { test } from "node:test";
import assert from "node:assert/strict";
import { optimizeScan } from "../src/system/desktop/recognition/optimizeScan.js";

function fixture(width, height, paint) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4);
  }
  const canvas = {
    width, height, writes:0,
    getContext() {
      return {
        getImageData: () => ({data:data.slice()}),
        putImageData(image, x, y) {
          assert.deepEqual([x,y], [0,0]);
          data.set(image.data);
          canvas.writes++;
        },
      };
    },
    pixel(x,y) {
      const i = (y * width + x) * 4;
      return [...data.slice(i,i+4)];
    },
  };
  return canvas;
}

const grey = n => [n,n,n,255];

test("The scan reduces uneven light without losing thin or faint marks", async () => {
  const page = fixture(576, 150, (x,y) => {
    const paper = 165 + Math.floor(x / 7);
    if (y === 74) return grey(paper - 12);
    if (y === 75) return grey(28);
    return grey(paper);
  });
  const shade = page.pixel(60,70)[0];
  const bright = page.pixel(516,70)[0];
  await optimizeScan(page);
  assert.equal(page.writes,1);
  assert.ok(page.pixel(60,70)[0] > shade + 35);
  assert.ok(page.pixel(516,70)[0] - page.pixel(60,70)[0] < (bright - shade) * 0.4);
  for (const x of [60, 170, 390, 516]) {
    const light = page.pixel(x,70)[0];
    assert.ok(page.pixel(x,74)[0] < light - 8);
    assert.ok(page.pixel(x,75)[0] < 28);
    assert.ok(page.pixel(x,74)[0] > page.pixel(x,75)[0]);
  }
});

test("Edges, stamp colors and alpha remain intact on a non-square scan", async () => {
  const red = [210,41,31,255];
  const blue = [18,60,215,221];
  const page = fixture(191,127,(x,y) =>
    !x || !y || x === 190 || y === 126 ? red : x === 56 ? blue : grey(210));
  await optimizeScan(page);
  assert.deepEqual([page.width,page.height],[191,127]);
  for (const [x,y] of [[0,0],[190,0],[0,126],[190,126]]) assert.deepEqual(page.pixel(x,y),red);
  assert.deepEqual(page.pixel(56,44),blue);
  assert.deepEqual(page.pixel(55,44),grey(252));
});

test("Cancellation before and during processing leaves the working copy untouched",async()=>{
  const canvas=fixture(101,65,()=>grey(227));
  await assert.rejects(optimizeScan(canvas,AbortSignal.abort()),{name:"AbortError"});
  const controller = new AbortController();
  const task = optimizeScan(canvas,controller.signal);
  controller.abort();
  await assert.rejects(task,{name:"AbortError"});
  assert.equal(canvas.writes,0);
  assert.deepEqual(canvas.pixel(10,10),grey(227));
  for (const width of [0, -2, Infinity, 123.5, 32800, 3000]) {
    await assert.rejects(optimizeScan({width,height:2000}),/DOCUMENT_SCAN_SIZE/u);
  }
});
