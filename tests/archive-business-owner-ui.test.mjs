import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import chromiumBinary from "@sparticuz/chromium";
import { chromium } from "playwright-core";
import { createDocumentArchiveApi } from "../apps/frontend/src/system/desktop/api/documentArchiveApi.js";

const id = "3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a";
const base = "/api/system/explorer/workspace/document-archive";
const state = { kind: "INVOICE", revision: 0, stueberl: false, kontor: true };
test("Only revision, category and role flags are sent. Malformed or stale confirmations cannot succeed.", async () => {
  const calls = [];
  const api = createDocumentArchiveApi("owner-a", { request: async (route, options) => {
    calls.push({route,options});
    return { ok:true, business:{...state,revision:1}, documentArchivePath:"documents/invoices" };
  } });
  for (const patch of [{kind:null},{revision:-1},{kontor:"yes"},{kind:"SICK_NOTE"},{stueberl:1}]) {
    await assert.rejects(api.updateBusiness(id,{...state,...patch}),{code:"DOCUMENT_ARCHIVE_INPUT_INVALID"});
  }
  await assert.rejects(api.updateBusiness("../",state),{code:"DOCUMENT_ARCHIVE_INPUT_INVALID"});
  await assert.rejects(api.updateBusiness(id,state,{signal:AbortSignal.abort()}),{name:"AbortError"});
  const updated=await api.updateBusiness(id,{...state,ownerAccountId:"forged",name:"hidden.pdf"});
  assert.equal(calls.length,1);
  assert.equal(calls[0].route,base+"/files/"+id+"/business");
  assert.deepEqual(calls[0].options.body,state);
  assert.equal(calls[0].options.sensitive,true);
  assert.equal(calls[0].options.allowFailover,false);
  assert.equal(updated.documentArchivePath,"documents/invoices");
  await assert.rejects(api.updateBusiness(id,{...state,revision:1}),{code:"DOCUMENT_ARCHIVE_RESPONSE_INVALID"});
  await assert.rejects(api.updateBusiness(id,{...state,stueberl:true}),{code:"DOCUMENT_ARCHIVE_RESPONSE_INVALID"});
});

test("Existing archive handles private photo, classification, sharing, stale edits and revocation without copying the file", async () => {
  const source = fileURLToPath(new URL("../apps/frontend/src", import.meta.url));
  const result = await build({ stdin: { loader:"jsx", resolveDir:source,
    contents:`
      import {createRoot} from "react-dom/client";
      import Page from "./system/desktop/pages/MemberFileStoragePage.jsx";
      const root=createRoot(document.getElementById("root"));
      window.mountOwner=owner=>root.render(<Page token={owner} ownerKey={owner} windowed
        initialLocation={{documentArchive:true}} desktopPreferences={{openMode:"double",showFolderTree:false,viewMode:"tiles"}}/>);
      window.mountOwner("test-a");
    `}, bundle:true, jsx:"automatic", write:false, outdir:"test", format:"iife",
    plugins: [{ name:"archive-owner-fixture", setup(plugin) {
      plugin.onResolve({ filter:/archiveRecognition\.js$/ },()=>({path:"recognition",namespace:"helper-fixture"}));
      plugin.onLoad({filter:/.*/,namespace:"helper-fixture"},()=>({contents:
        "export const analyzeArchiveFile=options=>window.analyze(options);"}));
      plugin.onResolve({ filter:/apiClient\.js$/ },()=>({path:"api",namespace:"fixture"}));
      plugin.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:
        "export class ApiError extends Error{};export const apiRequest=(url,options)=>window.fixture(url,options);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;"}));
    }}]});
  const browser=await chromium.launch({executablePath:await chromiumBinary.executablePath(),args:chromiumBinary.args});
  const page=await browser.newPage({viewport:{width:375,height:720}});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  try {
    await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:'<!doctype html><style>body{margin:0;color:white;background:#121212;font:14px sans-serif}#root{height:100vh}</style><div id="root"></div>'}));
    await page.goto("https://bonni.test/");
    await page.evaluate(({id,base})=>{
      const file={id,displayName:"Foto",originalName:"Foto.jpg",mimeType:"image/jpeg",type:"file",sizeBytes:4,
        business:{kind:null,revision:0,stueberl:false,kontor:false}};
      window.writes=[];
      window.scans=[];
      window.resetDocument=()=>{file.business={kind:null,revision:0,stueberl:false,kontor:false};};
      window.analyze=async ({token,file:requestFile,original,signal,onProgress})=>{
        window.scans.push([token,requestFile.id,original?.name || "existing",signal instanceof AbortSignal]);
        onProgress("private OCR text");
        if(original && !window.autoClassify) return {outcome:"uncertain",partial:true};
        if(window.classify){
          file.business={kind:"INVOICE",revision:1,source:"helper",stueberl:false,kontor:false};
          return {outcome:"classified",business:file.business,documentArchivePath:"documents/invoices",partial:true};
        }
        await new Promise(resolve=>{window.finish=resolve;signal.addEventListener("abort",()=>{window.aborted=true; resolve();});});
        return {outcome:"empty",partial:false};
      };
      const folder={id:"doc-archive:documents/invoices",name:"Rechnungen",documentArchivePath:"documents/invoices",permissions:{read:true}};
      window.fixture=async (url,{method,body,token})=>{
        if(url.startsWith(base+"/uploads/")) return window.resume
          ? {ok:true,uploadId:url.split("/").at(-1),uploaded:true,file,documentArchive:true,documentArchivePath:"images"}
          : {ok:true,uploadId:url.split("/").at(-1),uploaded:false};
        if(url===base+"/files" && method==="POST"){
          window.writes.push("upload"); return {ok:true,documentArchive:true,documentArchivePath:"images",file};
        }
        if(url===base+"/files/"+id+"/business" && method==="POST"){
          window.writes.push(body);
          if(window.conflict) {window.conflict=false;throw Object.assign(Error("sensitive"),{status:409});}
          file.business={...body,revision:body.revision+1};
          return {ok:true,business:file.business,documentArchivePath:"documents/invoices"};
        }
        if(url===base+"?path=")return {folder:null,entries:token==="test-a" && window.writes.length?[folder]:[],files:[],capabilities:{upload:true}};
        if(url===base+"?path=documents%2Finvoices")return {folder,entries:[],files:[structuredClone(file)],trail:[folder]};
        if(url.endsWith("/download"))return new Blob(["fixture"]);
        throw Error("Unexpected route "+url);
      };
    },{id,base});
    for(const entry of result.outputFiles.filter(entry=>entry.path.endsWith(".css"))) await page.addStyleTag({content:entry.text});
    await page.addScriptTag({content:result.outputFiles.find(entry=>entry.path.endsWith(".js")).text});
    const button=name=>page.getByRole("button",{name,exact:true});
    const dialog=page.getByRole("dialog",{name:"Dokumentart und Freigabe"});
    const choices=dialog.getByRole("checkbox");
    await page.locator('input[capture="environment"]').setInputFiles({name:"Foto.jpg",mimeType:"image/jpeg",buffer:Buffer.from([255,216,255,217])});
    await button("1 Datei hochladen").click();
    await page.getByText(/nur teilweise gelesen/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.scans),[["test-a",id,"Foto.jpg",true]]);
    await button("Dokumentart und Freigabe").click();
    await button("Inhalt prüfen").click();
    await dialog.getByText(/Bonni Helfer prüft den Inhalt/).waitFor();
    assert.ok(!(await page.locator("body").innerText()).includes("private OCR text"));
    assert.deepEqual(await page.evaluate(()=>window.scans.at(-1)),["test-a",id,"existing",true]);
    await page.evaluate(()=>window.finish());
    await dialog.getByText(/Kein lesbarer Text/).waitFor();
    assert.equal(await choices.first().isEnabled(),false);
    assert.deepEqual(await page.evaluate(()=>window.writes),["upload"]);
    await dialog.locator("select").selectOption("INVOICE");
    assert.equal(await choices.first().isChecked(),false);
    assert.equal(await choices.last().isChecked(),false);
    await choices.last().check();
    assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth && node.getBoundingClientRect().right<=innerWidth));
    await button("Jetzt freigeben").click();
    await page.locator(".member-file-storage-message.is-success").filter({hasText:"Freigegeben für Kontor"}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.writes),["upload",state]);
    await page.setViewportSize({width:980,height:700});
    const fileButton=button("Foto herunterladen");
    await fileButton.click({button:"right"});
    await page.getByRole("menuitem",{name:"Dokumentart und Freigabe …"}).click();
    assert.equal(await choices.last().isChecked(),true);
    assert.equal(await button("Inhalt prüfen").count(),0);
    await choices.last().uncheck();
    await button("Freigabe beenden").click();
    await page.locator(".member-file-storage-message.is-success").filter({hasText:"Nur für dich"}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.writes.at(-1)),{...state,revision:1,kontor:false});
    await fileButton.click();
    await button("Dokumentart und Freigabe").click();
    await choices.first().check();
    await page.evaluate(()=>window.conflict=true);
    await button("Jetzt freigeben").click();
    await page.getByRole("alert").filter({hasText:"nicht bestätigt"}).waitFor();
    assert.equal((await page.locator("body").innerText()).includes("sensitive"),false);
    await button("Rechnungen öffnen").dblclick();
    await fileButton.click();
    await button("Dokumentart und Freigabe").click();
    await page.evaluate(()=>window.mountOwner("test-b"));
    await dialog.waitFor({state:"detached"});
    await page.getByText("Deine Dokumentenablage ist noch leer.").waitFor();
    await page.evaluate(()=>{window.mountOwner("test-a");window.classify=true;});
    await page.locator('input[capture="environment"]').setInputFiles({name:"Foto.jpg",mimeType:"image/jpeg",buffer:Buffer.from([255,216,255,217])});
    await button("1 Datei hochladen").click();
    await button("Dokumentart und Freigabe").click();
    assert.equal(await button("Inhalt prüfen").count(),0,"a receipt with a saved revision cannot be analysed again");
    await button("Abbrechen").click();
    assert.equal((await page.evaluate(()=>window.scans)).length,2);
    const openFromFolder=async ()=>{
      await button("Rechnungen öffnen").dblclick();
      await fileButton.click();
      await button("Dokumentart und Freigabe").click();
      await button("Inhalt prüfen").click();
    };
    await page.evaluate(()=>window.resetDocument());
    await openFromFolder();
    await page.locator(".member-file-storage-message.is-success").filter({hasText:"Bonni Helfer"}).waitFor();
    assert.equal((await page.evaluate(()=>window.scans)).length,3);
    await page.evaluate(()=>{window.resetDocument();window.classify=false;window.mountOwner("test-a");});
    await openFromFolder();
    await dialog.getByText(/Bonni Helfer prüft den Inhalt/).waitFor();
    await page.evaluate(()=>window.mountOwner("test-b"));
    await dialog.waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>window.aborted),true);
    const before=await page.evaluate(()=>window.writes.length);
    await page.evaluate(()=>{window.mountOwner("test-a");window.resume=true;window.classify=true;window.autoClassify=true;});
    await page.locator('input[capture="environment"]').setInputFiles({name:"Foto.jpg",mimeType:"image/jpeg",buffer:Buffer.from([255,216,255,217])});
    await button("1 Datei hochladen").click();
    await page.locator(".member-file-storage-message.is-success").filter({hasText:"nur teilweise gelesen"}).waitFor();
    await button("Dokumentart und Freigabe").click();
    assert.equal(await dialog.locator("select").inputValue(),"INVOICE");
    assert.equal(await choices.last().isChecked(),false);
    assert.equal(await choices.first().isChecked(),false);
    assert.equal(await page.evaluate(()=>window.writes.length),before);
    assert.deepEqual(errors,[]);
  } catch(error) {
    console.error((await page.locator("body").innerText()).slice(0,1000),errors);
    throw error;
  } finally {await browser.close();}
});
