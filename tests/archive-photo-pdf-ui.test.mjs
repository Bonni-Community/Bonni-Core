import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import chromiumBinary from "@sparticuz/chromium";
import { chromium } from "playwright-core";

// Exercise the archive view, API adapter and real IndexedDB queue. The converter,
// recognition service and server are replaced by fixtures with observable calls.
async function bundle() {
  const fixtures = {
    "loadPhotoPdf.js": "export const loadPhotoPdf=(file,signal)=>window.convert(file,signal);",
    "archiveRecognition.js": "export const analyzeArchiveFile=options=>window.analyze(options);",
    "apiClient.js": `export class ApiError extends Error {}
      export const apiRequest=(url,options)=>window.fixture(url,options);
      export const apiFetch=apiRequest;
      export const normalizeBrowserApiUrl=value=>value;`,
  };
  return build({
    stdin:{loader:"jsx",resolveDir:fileURLToPath(new URL("../apps/frontend/src",import.meta.url)),
      contents:`
        import {createRoot} from "react-dom/client";
        import Page from "./system/desktop/pages/MemberFileStoragePage.jsx";
        import {createDocumentArchiveUploadQueue} from "./system/desktop/api/documentArchiveUploadQueue.js";
        const root=createRoot(document.getElementById("root"));
        const queue=createDocumentArchiveUploadQueue("owner");
        window.queued=async()=>Promise.all((await queue.list()).map(async entry=>({
          id:entry.id,displayName:entry.displayName,...await window.describeFile(entry.file),
        })));
        window.mountOwner=owner=>root.render(<Page token={owner} ownerKey={owner} windowed
          initialLocation={{documentArchive:true}} desktopPreferences={{openMode:"double",showFolderTree:false,viewMode:"tiles"}}/>);
        window.mountOwner("owner");
      `},
    bundle:true,jsx:"automatic",write:false,outdir:"test",format:"iife",
    plugins:[{name:"photo-fixtures",setup(plugin) {
      plugin.onResolve({filter:/\/(loadPhotoPdf|archiveRecognition|apiClient)\.js$/},args=>({
        path:args.path.split("/").pop(),namespace:"fixture",
      }));
      plugin.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:fixtures[args.path]}));
    }}],
  });
}

function installFixtures() {
  const base="/api/system/explorer/workspace/document-archive";
  window.attempts=[];
  window.scans=[];
  window.conversions=[];
  window.describeFile=async file=>({
    name:file.name,type:file.type,size:file.size,head:await file.slice(0,4).text(),
  });
  window.convert=async (file,signal)=>{
    window.conversions.push(file.name);
    if(file.name==="large.jpg") throw Object.assign(new Error("size"),{code:"DOCUMENT_PHOTO_PDF_TOO_LARGE"});
    if(file.name==="bad.jpg") throw Error("secret OCR diagnostics");
    if(file.name==="slow.jpg") {
      return new Promise((_,reject)=>signal.addEventListener("abort",()=>{
        window.cancelled=true;
        reject(signal.reason);
      },{once:true}));
    }
    const canvas=document.createElement("canvas");
    canvas.width=90;canvas.height=120;
    const context=canvas.getContext("2d");
    context.fillStyle="red";context.fillRect(0,0,90,120);
    const preview=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg"));
    canvas.width=1024;canvas.height=768;
    context.fillStyle="blue";context.fillRect(0,0,1024,768);
    const reference=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg"));
    const larger=file.name==="tiny.jpg";
    const pdf=new File(["%PDF",new Uint8Array(larger?file.size:1020)],
      file.name.replace(/\.jpg$/u,".pdf"),{type:"application/pdf"});
    return {pdf,preview,reference,searchable:!larger};
  };
  window.analyze=async ({original})=>{
    window.scans.push(await window.describeFile(original));
    return {outcome:"uncertain"};
  };
  window.fixture=async (url,{method,headers,body})=>{
    if(url===base+"?path=")return {folder:null,entries:[],files:[],capabilities:{upload:true}};
    if(url.startsWith(base+"/uploads/"))return {ok:true,uploadId:url.split("/").pop(),uploaded:false};
    if(url===base+"/files" && method==="POST"){
      const displayName=decodeURIComponent(headers["X-Archive-Display-Name"]);
      window.attempts.push({id:headers["X-Archive-Upload-Id"],displayName,...await window.describeFile(body),
        sentName:decodeURIComponent(headers["X-Archive-Original-Name"]),sentType:decodeURIComponent(headers["X-Archive-Content-Type"])});
      if(window.offline)throw Error("offline");
      const file={id:crypto.randomUUID(),displayName,originalName:body.name,mimeType:body.type,type:"file",sizeBytes:body.size,
        business:{kind:null,revision:0,stueberl:false,kontor:false}};
      return {ok:true,documentArchive:true,documentArchivePath:"documents",file};
    }
    throw Error("Unexpected route "+url);
  };
}

test("Archive photo preview, format choice, one-file persistence, resume and safe fallbacks",async t=>{
  const result=await bundle();
  const browser=await chromium.launch({executablePath:await chromiumBinary.executablePath(),args:chromiumBinary.args});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:720}});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*",route=>route.fulfill({contentType:"text/html",
    body:'<!doctype html><style>body{margin:0;color:white;background:#121212;font:14px sans-serif}#root{height:100vh}</style><div id="root"></div>'}));
  async function open(){
    await page.goto("https://bonni.test/");
    await page.evaluate(installFixtures);
    for(const entry of result.outputFiles.filter(entry=>entry.path.endsWith(".css"))) await page.addStyleTag({content:entry.text});
    await page.addScriptTag({content:result.outputFiles.find(entry=>entry.path.endsWith(".js")).text});
  }
  const button=name=>page.getByRole("button",{name,exact:typeof name==="string"});
  const choosePDF=button(/^PDF\s/u), chooseOriginal=button(/^Original\s/u);
  const camera=page.locator('input[capture="environment"]');
  const select=name=>camera.setInputFiles({name,mimeType:"image/jpeg",buffer:Buffer.alloc(64*1024,65)});
  const stored=async name=>{
    await page.waitForFunction(async name=>{
      const rows=await window.queued();
      return name ? rows.length===1 && rows[0].name===name : !rows.length;
    },name);
    return page.evaluate(()=>window.queued());
  };
  await open();
  await select("Beleg.jpg");
  await choosePDF.waitFor();
  assert.equal(await chooseOriginal.getAttribute("aria-pressed"),"true");
  await page.getByText(/kleiner.*Text durchsuchbar/u).waitFor();
  await page.getByText(/Seite 2.*Standortdaten/u).waitFor();
  assert.match(await choosePDF.innerText(),/2 Seiten/u);
  const [first]=await stored("Beleg.jpg");
  assert.equal(first.head,"AAAA");
  await button("Vorschau").click();
  const preview=page.getByRole("dialog",{name:"PDF-Vorschau"});
  const scanButton=preview.getByRole("button",{name:"1 · Scan"});
  const originalButton=preview.getByRole("button",{name:"2 · Originalfoto"});
  const checkPage=async (number,width,height,channel) => {
    const canvas=preview.getByRole("img",{name:new RegExp("Seite "+number)});
    await canvas.waitFor();
    assert.deepEqual(await canvas.evaluate((element,c)=>[
      element.width,element.height,element.getContext("2d").getImageData(5,5,1,1).data[c] > 240
    ],channel),[width,height,true]);
    assert.equal(await scanButton.getAttribute("aria-pressed"),String(number===1));
    assert.equal(await originalButton.getAttribute("aria-pressed"),String(number===2));
    assert.ok(await preview.evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth));
  };
  await checkPage(1,90,120,0);
  await button("100 %").click();
  await button("Einpassen").waitFor();
  await originalButton.click();
  await checkPage(2,1024,768,2);
  await preview.getByText(/Originalauflösung/u).waitFor();
  await button("100 %").click();
  await button("Einpassen").waitFor();
  assert.ok(await preview.getByRole("region").evaluate(region=>region.scrollWidth>region.clientWidth));
  await scanButton.click();
  await checkPage(1,90,120,0);
  await page.keyboard.press("Escape");
  await preview.waitFor({state:"detached"});
  await choosePDF.click();
  await stored("Beleg.pdf");
  await chooseOriginal.click();
  assert.deepEqual(await stored("Beleg.jpg"),[first]);
  await page.getByLabel("Anzeigename",{exact:true}).fill("Einkauf");
  await choosePDF.click();
  const selected={id:first.id,displayName:"Einkauf",name:"Beleg.pdf",type:"application/pdf",head:"%PDF",size:1024};
  assert.deepEqual(await stored("Beleg.pdf"),[selected]);
  assert.equal(await choosePDF.getAttribute("aria-pressed"),"true");
  assert.deepEqual(await page.evaluate(()=>window.attempts),[]);

  // The chosen file survives a real navigation. No re-encoding on resume or retry.
  await open();
  await button("Fortsetzen").waitFor();
  assert.deepEqual(await stored("Beleg.pdf"),[selected]);
  assert.equal(await chooseOriginal.count(),0);
  await page.evaluate(()=>{window.offline=true;});
  await button("Fortsetzen").click();
  await page.getByText(/Dokumentenablage konnte nicht aktualisiert/u).waitFor();
  assert.deepEqual(await stored("Beleg.pdf"),[selected]);
  assert.equal(await chooseOriginal.count(),0);
  await page.evaluate(()=>{window.offline=false;});
  await button("Fortsetzen").click();
  await stored(null);
  const attempt={...selected,sentName:selected.name,sentType:selected.type};
  assert.deepEqual(await page.evaluate(()=>window.attempts),[attempt,attempt]);
  assert.deepEqual(await page.evaluate(()=>window.scans),[{name:selected.name,type:selected.type,head:"%PDF",size:1024}]);
  assert.deepEqual(await page.evaluate(()=>window.conversions),[]);

  await page.setViewportSize({width:980,height:740});
  await select("tiny.jpg");
  await page.getByText(/größer.*Nur Bild/u).waitFor();
  assert.equal(await chooseOriginal.getAttribute("aria-pressed"),"true");
  await choosePDF.click();
  const larger=await stored("tiny.pdf");
  // A lost response locks this live selection, even before a reload.
  await page.evaluate(()=>{window.offline=true;});
  await button("1 Datei hochladen").click();
  await page.getByText(/Dokumentenablage konnte nicht aktualisiert/u).waitFor();
  assert.equal(await chooseOriginal.count(),0);
  assert.equal(await choosePDF.count(),0);
  assert.deepEqual(await stored("tiny.pdf"),larger);
  assert.equal(await page.evaluate(()=>window.attempts.at(-1).name),"tiny.pdf");
  await page.evaluate(()=>{window.offline=false;});
  await button("Verwerfen").click();
  await stored(null);

  await select("bad.jpg");
  await page.getByText(/konnte nicht umgewandelt/u).waitFor();
  assert.equal((await page.locator("body").innerText()).includes("secret OCR"),false);
  assert.equal(await choosePDF.count(),0);
  await button("1 Datei hochladen").click();
  await stored(null);
  assert.deepEqual(await page.evaluate(()=>window.attempts.slice(3).map(row=>[row.name,row.type,row.head])),[["bad.jpg","image/jpeg","AAAA"]]);

  await page.locator('input[type="file"][multiple]').setInputFiles({name:"Original.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF")});
  await stored("Original.pdf");
  assert.deepEqual(await page.evaluate(()=>window.conversions),["tiny.jpg","bad.jpg"]);
  await button("Verwerfen").click();
  await stored(null);

  await select("large.jpg");
  await page.getByText(/größer als 25 MB/u).waitFor();
  assert.equal(await choosePDF.count(),0);
  assert.equal((await stored("large.jpg"))[0].name,"large.jpg");
  await button("Verwerfen").click();
  await stored(null);

  await select("slow.jpg");
  await page.waitForFunction(()=>window.conversions.includes("slow.jpg"));
  await page.evaluate(()=>window.mountOwner("other"));
  await page.waitForFunction(()=>window.cancelled);
  await page.getByText("Deine Dokumentenablage ist noch leer.").waitFor();
  assert.equal((await page.locator("body").innerText()).includes("slow.jpg"),false);
  assert.deepEqual(errors,[]);
});
