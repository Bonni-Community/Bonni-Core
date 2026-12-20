// Actual Core52 dialog/forms/CSS; API replies and connection entries are local fixtures.
// No Webdav server, NAS, BoCo, production token or external service is contacted.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const core=fileURLToPath(new URL('../../../',import.meta.url));
const output=path.dirname(fileURLToPath(import.meta.url));
const require=createRequire(path.join(core,'package.json'));
const {build}=require('esbuild'),{chromium:playwright}=require('playwright-core'),chromium=require('@sparticuz/chromium').default;
const fixtureDir=await mkdtemp(path.join(tmpdir(),'bonni-webdav-browser-'));
const fixture=String.raw`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import MemberConnectionsDialog from './src/system/desktop/views/file-storage/MemberConnectionsDialog.jsx';
window.fixtureCalls=[];window.fixtureCallbacks=[];window.fixtureOpened=[];window.fixtureClosed=0;window.fixtureRejected=0;
const base='/api/system/explorer/workspace/webdav-connections';let attempts=0;
const publicConnection={id:'00112233-4455-6677-8899-aabbccddeeff',name:'Test-WebDAV',server:'https://dav.fixture.invalid/collections/team/',username:'testmitglied',mode:'manual',webdavUrl:'https://dav.fixture.invalid/collections/custom/',folder:'Belege/2026',readOnly:true,revision:1,hasPassword:true,credentialsConfigured:true,createdAt:'2026-12-19T10:00:00Z',updatedAt:'2026-12-19T10:00:00Z',checkedAt:'2026-12-19T10:00:00Z'};
const reply=(payload,status=200)=>new Response(JSON.stringify(payload),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async(input,init={})=>{
 const url=new URL(typeof input==='string'?input:input.url,location.href),method=init.method||'GET';
 if(url.origin!==location.origin||(url.pathname!==base&&url.pathname!==base+'/test')||method!=='POST'){window.fixtureRejected++;throw new Error('Unapproved isolated request');}
 const body=JSON.parse(init.body||'{}');window.fixtureCalls.push({path:url.pathname,method,mode:body.mode,server:body.server,webdavUrl:body.webdavUrl,folder:body.folder,readOnly:body.readOnly,hasPassword:typeof body.password==='string'&&body.password.length>0});
 if(init.signal?.aborted)throw init.signal.reason;
 if(url.pathname===base+'/test'){attempts++;if(attempts===1)return reply({error:{code:'WEBDAV_NETWORK_FAILED',message:'Isolierter erster Testversuch fehlgeschlagen.',retryWithManual:true}},502);return reply({ok:true,checkedAt:'2026-12-19T10:00:00Z'});}
 window.fixtureSaveRechecked=true;return reply({connection:publicConnection},201);
};
function Fixture(){const[open,setOpen]=useState(true),[connections,setConnections]=useState([]);
 return <main><p className="fixture-note">Lokale Testvorschau · Beispieldaten · Keine echte Webdav-Verbindung</p><button className="fixture-open" onClick={()=>setOpen(true)}>Verbindungen öffnen</button>
 {open&&<MemberConnectionsDialog token="local-fixture-session" smbConnections={[{id:'00000000-1111-2222-3333-444444444444',name:'Test-SMB',server:'nas.fixture.invalid',readOnly:true}]} webdavConnections={connections} sharedEntries={[{id:'opaque-shared-id',name:'Test-Bonni-Freigabe'}]}
 onOpenSmbConnection={connection=>window.fixtureOpened.push({provider:'smb',id:connection.id})} onOpenWebdavConnection={connection=>window.fixtureOpened.push({provider:'webdav',id:connection.id})} onOpenBonniShare={folder=>window.fixtureOpened.push({provider:'bonni',id:folder.id})}
 onClose={()=>{window.fixtureClosed++;setOpen(false);}} onWebdavConnected={connection=>{window.fixtureCallbacks.push(connection);setConnections([connection]);}}/>}</main>;
}createRoot(document.getElementById('root')).render(<Fixture/>);
`;
await build({stdin:{contents:fixture,resolveDir:path.join(core,'apps/frontend'),sourcefile:'webdav-browser-fixture.jsx',loader:'jsx'},outfile:path.join(fixtureDir,'fixture.js'),bundle:true,format:'esm',platform:'browser',jsx:'automatic',define:{'import.meta.env':'{}'},logLevel:'warning'});
await writeFile(path.join(fixtureDir,'index.html'),'<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{width:100%;height:100%;margin:0}body{background:#080908;font-family:Arial,sans-serif}.fixture-note{position:fixed;z-index:1100;bottom:2px;left:0;right:0;margin:0;text-align:center;color:#bbb39f;background:#080908dc;padding:5px;font:10px Arial,sans-serif;pointer-events:none}.fixture-open{margin:20px}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
const allowed=new Map([['/','index.html'],['/index.html','index.html'],['/fixture.js','fixture.js'],['/fixture.css','fixture.css']]);
const server=createServer(async(request,response)=>{try{const file=allowed.get(new URL(request.url,'http://fixture').pathname);if(!file){response.statusCode=404;response.end();return;}response.setHeader('Content-Type',file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript');response.end(await readFile(path.join(fixtureDir,file)));}catch{response.statusCode=404;response.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args,headless:true});
const report={ok:false,scope:'Actual Core52 connections dialog, Webdav form, API helper and CSS bundled locally. All API replies, saved connections and Bonni shares are synthetic fixture data. No real Webdav/NAS/BoCo/production session or external service is contacted.',browser:browser.version(),checks:[],pageErrors:[],blockedRequests:[],screenshots:[]};
const page=await browser.newPage({viewport:{width:1060,height:1000}});page.setDefaultTimeout(8000);page.on('pageerror',error=>report.pageErrors.push(error.message));
await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===origin&&allowed.has(url.pathname)){await route.continue();return;}report.blockedRequests.push({origin:url.origin,path:url.pathname});await route.abort('blockedbyclient');});
const step=async(label,work)=>{await work();report.checks.push(label);console.log('PASS '+label);};
const dialog=()=>page.getByRole('dialog',{name:'Verbinden',exact:true});
try{
 await page.goto(origin,{waitUntil:'load'});await dialog().waitFor();
 await step('Actual tabs have the approved order and default, and open only passed saved connections or Bonni shares',async()=>{
  assert.deepEqual(await dialog().getByRole('tab').allTextContents(),['Meine Verbindungen','Bonni-Freigaben','Neue Verbindungen']);assert.equal(await dialog().getByRole('tab',{name:'Meine Verbindungen',exact:true}).getAttribute('aria-selected'),'true');
  await dialog().getByRole('button',{name:'Test-SMB öffnen',exact:true}).click();await dialog().getByRole('tab',{name:'Bonni-Freigaben',exact:true}).click();await dialog().getByRole('button',{name:'Test-Bonni-Freigabe öffnen',exact:true}).click();assert.deepEqual((await page.evaluate(()=>window.fixtureOpened)).map(x=>x.provider),['smb','bonni']);
 });
 await step('Neue Verbindungen shows Mobilgeräte and only the upper X closes the dialog',async()=>{
  await dialog().getByRole('tab',{name:'Neue Verbindungen',exact:true}).click();await dialog().getByRole('button',{name:'Mobilgeräte',exact:true}).waitFor();assert.equal(await dialog().getByRole('button',{name:'iPad/iPhone',exact:true}).count(),0);
  assert.equal(await dialog().getByRole('button',{name:'Schließen',exact:true}).count(),0);assert.equal(await dialog().getByRole('button',{name:'Abbrechen',exact:true}).count(),0);assert.equal(await dialog().getByRole('button',{name:'Verbindungen schließen',exact:true}).count(),1);
  await dialog().getByRole('button',{name:'WebDAV',exact:true}).click();
 });
 const form=page.getByRole('form',{name:'WebDAV-Verbindung einrichten',exact:true});await form.waitFor();
 await step('Automatic failure opens a prefilled manual endpoint while preserving basic inputs and app password',async()=>{
  for(const[name,value]of[['Name','Test-WebDAV'],['Server-Adresse','https://dav.fixture.invalid/collections/team/'],['Benutzername','testmitglied'],['Passwort oder App-Passwort','fake-app-password-for-local-test']])await form.getByLabel(name,{exact:true}).fill(value);
  await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByLabel('Abweichende WebDAV-Adresse (optional)',{exact:true}).waitFor();await form.getByRole('alert').filter({hasText:'nicht erreichbar'}).waitFor();
  assert.equal(await form.getByLabel('Abweichende WebDAV-Adresse (optional)',{exact:true}).inputValue(),'https://dav.fixture.invalid/collections/team/');for(const[name,value]of[['Name','Test-WebDAV'],['Server-Adresse','https://dav.fixture.invalid/collections/team/'],['Benutzername','testmitglied'],['Passwort oder App-Passwort','fake-app-password-for-local-test']])assert.equal(await form.getByLabel(name,{exact:true}).inputValue(),value);
  assert.equal(await form.getByRole('button',{name:'Verbindung speichern',exact:true}).isDisabled(),true);
  const first=(await page.evaluate(()=>window.fixtureCalls))[0];assert.equal(first.server,'https://dav.fixture.invalid/collections/team/');assert.equal(first.webdavUrl,'');assert.ok(!first.server.includes('remote.php'));
 });
 await step('Clearing the optional manual override uses the exact server collection without a user-specific suffix',async()=>{
  await form.getByLabel('Abweichende WebDAV-Adresse (optional)',{exact:true}).fill('');await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByText('Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.',{exact:true}).waitFor();const result=(await page.evaluate(()=>window.fixtureCalls)).at(-1);assert.equal(result.mode,'manual');assert.equal(result.server,'https://dav.fixture.invalid/collections/team/');assert.equal(result.webdavUrl,'');assert.equal(await page.evaluate(()=>window.fixtureCallbacks.length),0);
 });
 await step('Explicit same-origin DAV, folder and read-only choices survive an automatic retry before explicit Save',async()=>{
  await form.getByLabel('Abweichende WebDAV-Adresse (optional)',{exact:true}).fill('https://dav.fixture.invalid/collections/custom/');await form.getByLabel('Unterordner (optional)',{exact:true}).fill('Belege/2026');await form.getByLabel('Nur lesend verwenden',{exact:true}).check();await form.getByRole('button',{name:'Automatisch versuchen',exact:true}).click();await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByText('Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.',{exact:true}).waitFor();
  const retry=(await page.evaluate(()=>window.fixtureCalls)).at(-1);assert.equal(retry.mode,'auto');assert.equal(retry.webdavUrl,'https://dav.fixture.invalid/collections/custom/');assert.equal(retry.folder,'Belege/2026');assert.equal(retry.readOnly,true);assert.equal(await page.evaluate(()=>window.fixtureCallbacks.length),0);
  await form.getByRole('button',{name:'Manuell einstellen',exact:true}).click();await form.getByRole('button',{name:'Verbindung testen',exact:true}).click();await form.getByText('Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.',{exact:true}).waitFor();assert.equal(await form.getByLabel('Passwort oder App-Passwort',{exact:true}).getAttribute('type'),'password');assert.equal(await dialog().getByRole('button',{name:'Abbrechen',exact:true}).count(),0);
 });
 await step('Save uses the separate checked API response, clears app password and publishes one Webdav-only public callback',async()=>{
  await form.getByRole('button',{name:'Verbindung speichern',exact:true}).click();await form.getByText('Die Verbindung wurde gespeichert.',{exact:true}).waitFor();assert.equal(await form.getByLabel('Passwort oder App-Passwort',{exact:true}).inputValue(),'');
  const result=await page.evaluate(()=>({callbacks:window.fixtureCallbacks,calls:window.fixtureCalls,rechecked:window.fixtureSaveRechecked,rejected:window.fixtureRejected}));assert.equal(result.callbacks.length,1);assert.equal(Object.hasOwn(result.callbacks[0],'password'),false);assert.equal(Object.hasOwn(result.callbacks[0],'credentials'),false);assert.equal(result.rechecked,true);assert.equal(result.calls.filter(x=>x.path.endsWith('/webdav-connections')).length,1);assert.equal(result.rejected,0);report.requestEvidence=result.calls;report.publicCallback={count:1,id:result.callbacks[0].id,passwordPresent:false};
  await dialog().getByRole('tab',{name:'Meine Verbindungen',exact:true}).click();await dialog().getByRole('button',{name:'Test-WebDAV öffnen',exact:true}).click();assert.equal((await page.evaluate(()=>window.fixtureOpened)).at(-1).provider,'webdav');
 });
 await step('iPad portrait and narrow layouts keep tabs and form controls reachable without horizontal overflow',async()=>{
  for(const viewport of[{width:1024,height:1366},{width:390,height:844}]){
   await page.setViewportSize(viewport);await dialog().getByRole('tab',{name:'Neue Verbindungen',exact:true}).click();await dialog().getByRole('button',{name:'WebDAV',exact:true}).click();await page.getByRole('form',{name:'WebDAV-Verbindung einrichten',exact:true}).getByRole('button',{name:'Manuell einstellen',exact:true}).click();
   const box=await dialog().boundingBox();assert.ok(box.x>=0&&box.x+box.width<=viewport.width+1&&box.y>=0&&box.y+box.height<=viewport.height+1);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);assert.equal(await dialog().evaluate(element=>element.scrollWidth<=element.clientWidth+1),true);
   const save=dialog().getByRole('button',{name:'Verbindung speichern',exact:true});await save.scrollIntoViewIfNeeded();assert.equal(await save.isVisible(),true);
   await dialog().getByRole('tab',{name:'Meine Verbindungen',exact:true}).click();
  }
 });
 await step('Top X and Escape close the real dialog and no lower close button is present',async()=>{
  await dialog().getByRole('button',{name:'Verbindungen schließen',exact:true}).click();assert.equal(await dialog().count(),0);await page.getByRole('button',{name:'Verbindungen öffnen',exact:true}).click();await dialog().waitFor();await page.keyboard.press('Escape');assert.equal(await dialog().count(),0);assert.equal(await page.evaluate(()=>window.fixtureClosed),2);
 });
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.blockedRequests,[]);report.ok=true;
}catch(error){report.error=error.stack||String(error);process.exitCode=1;}
finally{await writeFile(path.join(output,'browser-results.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));await browser.close();await new Promise(resolve=>server.close(resolve));await rm(fixtureDir,{recursive:true,force:true});}
