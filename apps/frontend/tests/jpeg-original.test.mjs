import { test } from "node:test";
import assert from "node:assert/strict";
import { jpegOriginal } from "../src/system/desktop/recognition/jpegOriginal.js";

const ascii = text => Array.from(Buffer.from(text,"latin1"));
const segment = (id, data) => [255, id, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
function exif(orientation, little=true) {
  const tiff = new DataView(new ArrayBuffer(26));
  tiff.setUint16(0, little ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, little);
  tiff.setUint32(4, 8, little);
  tiff.setUint16(8, 1, little);
  tiff.setUint16(10, 0x0112, little);
  tiff.setUint16(12, 3, little);
  tiff.setUint32(14, 1, little);
  tiff.setUint16(18, orientation, little);
  return [...ascii("Exif\0\0"), ...new Uint8Array(tiff.buffer)];
}
function jpeg({extra=[], sof=0xc0, bits=8, components=3}={}) {
  const channels = Array.from({length:components},(_,i)=>i+1);
  const frame = segment(sof, [bits, 0, 60, 0, 80, components, ...channels.flatMap(id=>[id,0x11,0])]);
  const start = segment(0xda, [components, ...channels.flatMap(id=>[id,0]), 0, 63, 0]);
  const b = Uint8Array.of(10,20,30, 255,216, ...extra, ...frame, ...start);
  // Real callers may pass a slice of a larger buffer.
  return new DataView(b.buffer,3,b.byteLength - 3);
}
const read = options => jpegOriginal(jpeg(options),80,60);
const withExif = payload => read({extra:segment(0xe1,payload)});

test("All EXIF orientations map each source corner correctly in PDF coordinates", () => {
  const corners = [[0,1],[1,1],[1,0],[0,0]];
  const targets = ["1234","2143","3412","4321","1432","2341","3214","4123"];
  for (const le of [true,false]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const result = withExif(exif(orientation,le));
      assert.equal(result.orientation,orientation);
      assert.equal(result.space,"DeviceRGB");
      const [a,b,c,d,e,f] = result.matrix;
      const actual = corners.map(([x,y])=>1+corners.findIndex(([u,v])=>
        u === a*x+c*y+e && v === b*x+d*y+f)).join("");
      assert.equal(actual, targets[orientation-1]);
    }
  }
  assert.deepEqual(withExif(exif(6)).matrix,[0,-1,1,0,0,1]);
});

test("Valid grayscale, baseline and progressive JPEG headers retain original streams", () => {
  assert.deepEqual(read({components:1}), {orientation:1,space:"DeviceGray",matrix:[1,0,0,1,0,0]});
  assert.equal(read({sof:0xc2,extra:[255,...segment(0xe0,ascii("JFIF\0"))]}).space,"DeviceRGB");
  assert.equal(read({extra:segment(0xe1,ascii("http://ns.adobe.com/xap/1.0/\0"))}).orientation,1);
  const unrelated = exif(6);
  unrelated[16] = 0x13;
  assert.equal(withExif(unrelated).orientation,1);
});

test("Missing bytes, invalid sizes or malformed TIFF fields fall back without crossing the APP1 boundary", () => {
  const view = jpeg({extra:segment(0xe1,exif(7))});
  for (let n=0; n<view.byteLength; n++) {
    assert.equal(jpegOriginal(new DataView(view.buffer,view.byteOffset,n),80,60),null);
  }
  assert.equal(jpegOriginal(view,60,80),null);
  for (const invalid of [exif(0),exif(9),exif(6).slice(0,20)]) assert.equal(withExif(invalid),null);
  for (const offset of [4,6,8,10,13,14,18,20]) {
    const payload=exif(6);
    payload[offset]=0xff;
    assert.equal(withExif(payload),null);
  }
  const marker=segment(0xe1,exif(6));
  assert.equal(read({extra:[...marker,...marker]}),null);
  assert.equal(read({extra:[255,225,0,1]}),null);
  assert.equal(read({extra:[255,225,255,255]}),null);
});

test("Unknown, multisplit or non-RGB profiles and unsupported encodings select raster fallback", () => {
  for (const options of [{bits:12},{components:4},{components:2},{sof:0xc3},
    {extra:segment(0xee,[...ascii("Adobe"),0,100,0,0,0,0,2])},
    {extra:segment(0xe2,ascii("ICC_PROFILE\0\x01\x02"))}]) assert.equal(read(options),null);
  const bytes = Buffer.alloc(180);
  bytes.writeUInt32BE(bytes.length);
  bytes.write("RGB ",16);
  bytes.write("acsp",36);
  bytes.writeUInt32BE(1,128);
  bytes.write("desc",132);
  bytes.writeUInt32BE(144,136);
  bytes.writeUInt32BE(36,140);
  bytes.write("mluc",144);
  bytes.writeUInt32BE(1,152);
  bytes.writeUInt32BE(12,156);
  bytes.write("enUS",160);
  bytes.writeUInt32BE(8,164);
  bytes.writeUInt32BE(28,168);
  bytes.write("\0s\0R\0G\0B",172);
  const profiled = () => read({extra:segment(0xe2,[...ascii("ICC_PROFILE\0\x01\x01"),...bytes])});
  assert.equal(profiled().space,"DeviceRGB");
  bytes.write("P3",172);
  assert.equal(profiled(),null);
  bytes.writeUInt32BE(0xfffffff0,136);
  assert.equal(profiled(),null);
});
