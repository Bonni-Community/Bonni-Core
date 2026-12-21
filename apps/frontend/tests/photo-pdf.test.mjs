import { test } from "node:test";
import assert from "node:assert/strict";
import { canConvertPhoto, photoPdf } from "../src/system/desktop/recognition/photoPdf.js";
import { pdfTextLayer, sanitizePdfLine } from "../src/system/desktop/recognition/pdfTextLayer.js";
import { twoPagePdfParts, checkPdfSize } from "../src/system/desktop/recognition/twoPagePdf.js";

const line = {x0:15,x1:500,y0:20,y1:40,text:"München · Rückgeld 2,50 €"};
test("Only still image candidates qualify, files are validated before decoding", async () => {
  for (const [name,type] of [["a.JPG","image/jpeg"],["scan.png",""],["a.webp","image/webp"]]) {
    const file = new File(["not an image"],name,{type});
    assert.equal(canConvertPhoto(file),true);
    await assert.rejects(photoPdf([file]),/DOCUMENT_/u);
    await assert.rejects(photoPdf([file],{signal:AbortSignal.abort()}),{name:"AbortError"});
  }
  assert.equal(canConvertPhoto(new File(["test"],"bill.pdf",{type:"application/pdf"})),false);
  assert.equal(canConvertPhoto(new File(["test"],"file.jpg",{type:"image/png"})),false);
  assert.equal(canConvertPhoto(new File([],"file.jpg")),false);
  assert.equal(canConvertPhoto({name:"file.png",size:25*1024*1024+1}),false);
  await assert.rejects(photoPdf([]),/DOCUMENT_/u);
});

test("The invisible PDF layer preserves German text and encodes arbitrary characters as data", () => {
  assert.equal(sanitizePdfLine("  München\t\u202e \n 19,90 €  "), "München 19,90 €");
  const extra = "ß „Einkauf“ ) Tj ET /OpenAction (";
  const {font,content} = pdfTextLayer([line,{...line,y0:90,y1:110,text:extra}],1180,2000);
  assert.ok(font.includes("WinAnsiEncoding"));
  assert.match(content,/^BT\n\/F1 1 Tf\n3 Tr\n/u);
  assert.doesNotMatch(content,/OpenAction|NaN|Infinity/u);
  const bytes = Array.from(content.matchAll(/<([0-9a-f]+)> Tj/gu),m=>Buffer.from(m[1],"hex"));
  assert.equal(bytes.length,2);
  assert.deepEqual(bytes[0],Buffer.from(line.text.replace("€","\x80"),"latin1"));
  assert.deepEqual(bytes[1],Buffer.from(extra.replace("„","\x84").replace("“","\x93"),"latin1"));
  for (const patch of [{x0:-1},{x1:Infinity},{y0:NaN},{y1:10},{x1:1201},{text:"  —  "}]) {
    assert.equal(pdfTextLayer([{...line,...patch}],1180,2000),null);
  }
  assert.equal(pdfTextLayer([],0,0),null);
});

test("Two-page PDF places the scan first, confines text to page 1 and preserves the exact JPEG stream", async () => {
  const scan = {width:600,height:800,filter:"DCTDecode",space:"DeviceRGB",bytes:new Blob(["synthetic scan"])};
  const source = new Uint8Array([255,216,255,225,0,9,69,120,105,102,0,0,1,255,217]);
  const reference = {width:4032,height:3024,filter:"DCTDecode",space:"DeviceRGB",
    bytes:new Blob([source]),matrix:[0,-1,1,0,0,1]};
  const layer = pdfTextLayer([line],600,800);
  const bytes = Buffer.from(await new Blob(twoPagePdfParts(scan,reference,layer)).arrayBuffer());
  const text = bytes.toString("latin1");
  assert.match(text,/\/Count 2 \/Kids \[3 0 R 6 0 R\]/u);
  const objects = text.split(/\n\d+ 0 obj\n/u);
  assert.match(objects[3], /\/Photo 4 0 R.*\/Contents 5 0 R/u);
  assert.ok(objects[5].includes("3 Tr"));
  assert.match(objects[6],/\/Photo 7 0 R.*\/Contents 8 0 R/u);
  assert.ok(objects[7].includes("/Width 4032 /Height 3024"));
  assert.ok(objects[7].includes(Buffer.from(source).toString("latin1")));
  assert.match(objects[8],/0 -842 631.5 0 0 842 cm/u);
  assert.doesNotMatch(objects[8],/\bBT\b|\bTj\b/u);
  const start = Number(text.match(/startxref\n(\d+)/u)[1]);
  assert.equal(bytes.subarray(start,start+4).toString(),"xref");
  const rows = text.slice(start).split("\n");
  assert.equal(rows[1],"0 9");
  for (let n=1;n<9;n++) {
    const pos = Number(rows[n+2].slice(0,10));
    assert.ok(text.startsWith(n+" 0 obj\n",pos));
  }
});

test("Lossless original supports a separate alpha channel, keeps both pages without OCR and rejects oversize", async () => {
  const scan = {width:600,height:800,filter:"DCTDecode",space:"DeviceRGB",bytes:new Blob(["scan"])};
  const ref = {...scan, filter:"FlateDecode",bytes:new Blob(["lossless"]),mask:new Blob(["alpha"])};
  const text = await new Blob(twoPagePdfParts(scan,ref,null)).text();
  assert.match(text,/\/Count 2/u);
  assert.match(text,/\/Filter \/FlateDecode \/SMask 9 0 R/u);
  assert.match(text,/9 0 obj\n.*\/ColorSpace \/DeviceGray/u);
  assert.doesNotMatch(text,/\bBT\b/u);
  checkPdfSize(25*1024*1024);
  assert.throws(()=>checkPdfSize(25*1024*1024+1),{code:"DOCUMENT_PHOTO_PDF_TOO_LARGE"});
});
