// Actual Core48 chooser/form/CSS. API responses below are local synthetic fixtures.
// This test never connects to a NAS, BoCo, or another external service.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const core='/workspace/scratch/3284daed1955/smb-build-working-Core48';
const output='/workspace/scratch/3284daed1955/smb-browser-review';
const screenshot='/workspace/scratch/3284daed1955/smb-manual-ui-preview.png';
const require=createRequire(path.join(core,'package.json'));
const { build }=require('esbuild');const { chromium:playwright }=require('playwright-core');const chromium=require('@sparticuz/chromium').default;
await mkdir(output,{recursive:true});
const fixture=String.raw`
import React from 'react';
import {createRoot} from 'react-dom/client';
import MemberConnectionsDialog from './src/system/desktop/views/file-storage/MemberConnectionsDialog.jsx';
window.fixtureCalls=[];window.fixtureCallbacks=[];window.fixtureRejectedRequests=0;
const base='/api/system/explorer/workspace/connections';
let testAttempt=0;
const publicConnection={id:'00112233-4455-6677-8899-aabbccddeeff',revision:1,name:'Test-NAS',server:'nas.fixture.invalid',share:'Testfreigabe',username:'testmitglied',domain:'TEST',mode:'manual',port:1445,protocol:'smb3',folder:'Belege/2026',protection:'encrypt',readOnly:false,hasPassword:true,credentialsConfigured:true,createdAt:'2026-12-19T10:00:00Z',updatedAt:'2026-12-19T10:00:00Z',checkedAt:'2026-12-19T10:00:00Z'};
const response=(payload,status=200)=>new Response(JSON.stringify(payload),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async(input,init={})=>{
 const url=new URL(typeof input==='string'?input:input.url,location.href),method=init.method||'GET';
 if(url.origin!==location.origin||(url.pathname!==base&&url.pathname!==base+'/test')||method!=='POST'){
  window.fixtureRejectedRequests++;throw new Error('Unapproved isolated request');
 }
 const body=JSON.parse(init.body||'{}');
 // Deliberately omit credentials from retained request evidence.
 window.fixtureCalls.push({path:url.pathname,method,mode:body.mode,port:body.port,protocol:body.protocol,protection:body.protection,folder:body.folder,domain:body.domain,hasPassword:typeof body.password==='string'&&body.password.length>0,username:body.username});
 if(init.signal?.aborted)throw init.signal.reason;
 if(url.pathname===base+'/test'){
  testAttempt++;
  if(testAttempt===1)return response({error:{code:'SMB_NETWORK_FAILED',message:'Der Testserver ist im ersten isolierten Versuch nicht erreichbar.',retryWithManual:true}},502);
  return response({ok:true,checkedAt:'2026-12-19T10:00:00Z'});
 }
 // Synthetic save represents a successful server-side recheck before saving.
 window.fixtureSaveRechecked=true;return response({connection:publicConnection},201);
};
createRoot(document.getElementById('root')).render(<main><p className="fixture-note">Lokale Testvorschau · Beispieldaten · Keine echte NAS-Verbindung</p><MemberConnectionsDialog token="local-fixture-session" onClose={()=>{}} onConnected={connection=>window.fixtureCallbacks.push(connection)}/></main>);
`;
await build({stdin:{contents:fixture,resolveDir:path.join(core,'apps/frontend'),sourcefile:'smb-browser-fixture.jsx',loader:'jsx'},outfile:path.join(output,'fixture.js'),bundle:true,format:'esm',platform:'browser',jsx:'automatic',define:{'import.meta.env':'{}'},logLevel:'warning'});
await writeFile(path.join(output,'index.html'),'<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{width:100%;height:100%;margin:0}body{background:#080908;font-family:Arial,sans-serif}.fixture-note{position:fixed;z-index:1100;bottom:3px;left:0;right:0;margin:0;text-align:center;color:#bbb39f;background:#080908dc;padding:7px;font:11px Arial,sans-serif;pointer-events:none}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
const allowed=new Map([['/','index.html'],['/index.html','index.html'],['/fixture.js','fixture.js'],['/fixture.css','fixture.css']]);
const server=createServer(async(request,response)=>{try{const file=allowed.get(new URL(request.url,'http://fixture').pathname);if(!file){response.statusCode=404;response.end();return;}response.setHeader('Content-Type',file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript');response.end(await readFile(path.join(output,file)));}catch{response.statusCode=404;response.end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args,headless:true});
const report={ok:false,scope:'Actual Core48 SMB form, provider chooser and CSS bundled locally. Every API response is a synthetic fixture; no real NAS, BoCo, production token or external service is contacted.',browser:browser.version(),checks:[],pageErrors:[],blockedRequests:[],screenshot};
const page=await browser.newPage({viewport:{width:1060,height:1000}});page.setDefaultTimeout(8000);
page.on('pageerror',error=>report.pageErrors.push(error.message));
await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===origin&&allowed.has(url.pathname)){await route.continue();return;}report.blockedRequests.push({origin:url.origin,path:url.pathname});await route.abort('blockedbyclient');});
const step=async(label,work)=>{await work();report.checks.push(label);console.log('PASS '+label);};
try{
 await page.goto(origin,{waitUntil:'load'});await page.getByRole('button',{name:'Computer/Netzwerk (SMB)',exact:true}).click();
 const form=page.getByRole('form',{name:'SMB-Verbindung einrichten',exact:true});await form.waitFor();
 await step('The real chooser opens the SMB setup form with initial automatic settings',async()=>{
  for(const[name,value]of[['Name','Test-NAS'],['Server','nas.fixture.invalid'],['Freigabe','Testfreigabe'],['Benutzername','testmitglied'],['Passwort','fake-password-for-local-test']])await form.getByLabel(name,{exact:true}).fill(value);
  assert.equal(await form.getByRole('button',{name:'Verbindung speichern',exact:true}).isDisabled(),true);assert.equal(await form.getByLabel('Port',{exact:true}).count(),0);
 });
 await step('An automatic test failure opens manual settings and preserves every basic input',async()=>{
  await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByLabel('Port',{exact:true}).waitFor();await form.getByRole('alert').filter({hasText:'nicht erreichbar'}).waitFor();
  for(const[name,value]of[['Name','Test-NAS'],['Server','nas.fixture.invalid'],['Freigabe','Testfreigabe'],['Benutzername','testmitglied'],['Passwort','fake-password-for-local-test']])assert.equal(await form.getByLabel(name,{exact:true}).inputValue(),value);
  const first=(await page.evaluate(()=>window.fixtureCalls))[0];assert.equal(first.port,445);assert.equal(first.protocol,'auto');assert.equal(first.protection,'sign');assert.equal(first.mode,'auto');
 });
 await step('Manual port, SMB3, encryption and path constraints survive an automatic retry on the wire',async()=>{
  await form.getByLabel('Port',{exact:true}).fill('1445');await form.getByLabel('Domäne (optional)',{exact:true}).fill('TEST');await form.getByLabel('Unterordner (optional)',{exact:true}).fill('Belege/2026');await form.locator('[name="smb-protocol"]').selectOption('smb3');await form.locator('[name="smb-protection"]').selectOption('encrypt');
  await form.getByRole('button',{name:'Automatisch versuchen',exact:true}).click();await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByText('Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.',{exact:true}).waitFor();
  const retry=(await page.evaluate(()=>window.fixtureCalls))[1];for(const[key,value]of[['mode','auto'],['port',1445],['protocol','smb3'],['protection','encrypt'],['folder','Belege/2026'],['domain','TEST']])assert.equal(retry[key],value);
  assert.equal(await page.evaluate(()=>window.fixtureCallbacks.length),0);
 });
 await step('A successful manual test leaves Save explicit and the screenshot shows only masked fixture credentials',async()=>{
  await form.getByRole('button',{name:'Manuell einstellen',exact:true}).click();assert.equal(await form.getByRole('button',{name:'Verbindung speichern',exact:true}).isDisabled(),true);
  for(const[name,value]of[['Port','1445'],['Domäne (optional)','TEST'],['Unterordner (optional)','Belege/2026'],['SMB-Version','smb3'],['Verbindungsschutz','encrypt']])assert.equal(await form.locator(name==='SMB-Version'?'[name="smb-protocol"]':name==='Verbindungsschutz'?'[name="smb-protection"]':name==='Port'?'[name="smb-port"]':name==='Domäne (optional)'?'[name="smb-domain"]':'[name="smb-folder"]').inputValue(),value);
  await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByText('Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.',{exact:true}).waitFor();assert.equal(await form.getByLabel('Passwort',{exact:true}).getAttribute('type'),'password');assert.equal(await page.evaluate(()=>window.fixtureCallbacks.length),0);
  await page.screenshot({path:screenshot});
 });
 await step('Save runs the separate server check, clears the password and publishes exactly one public connection',async()=>{
  await form.getByRole('button',{name:'Verbindung speichern',exact:true}).click();await form.getByText('Die Verbindung wurde gespeichert.',{exact:true}).waitFor();assert.equal(await form.getByLabel('Passwort',{exact:true}).inputValue(),'');
  const saved=await page.evaluate(()=>({callbacks:window.fixtureCallbacks,rechecked:window.fixtureSaveRechecked,calls:window.fixtureCalls,rejected:window.fixtureRejectedRequests}));assert.equal(saved.rechecked,true);assert.equal(saved.callbacks.length,1);assert.equal(Object.hasOwn(saved.callbacks[0],'password'),false);assert.equal(Object.hasOwn(saved.callbacks[0],'credentials'),false);assert.equal(saved.calls.filter(call=>call.path==='/api/system/explorer/workspace/connections').length,1);assert.equal(saved.rejected,0);
  report.requestEvidence=saved.calls.map(({username,...safe})=>safe);report.publicCallback={count:1,id:saved.callbacks[0].id,revision:saved.callbacks[0].revision,passwordPresent:false};
 });
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.blockedRequests,[]);report.ok=true;
}catch(error){report.error=error.stack||String(error);await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{await writeFile(path.join(output,'browser-review-results.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));await browser.close();await new Promise(resolve=>server.close(resolve));}
