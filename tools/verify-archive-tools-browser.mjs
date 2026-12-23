import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(root,'docs/verification/archive-dev61/browser');await mkdir(output,{recursive:true});
const require=createRequire(path.join(root,'package.json'));
const {build}=require('esbuild'),{chromium}=require('playwright-core'),bundledChromium=require('@sparticuz/chromium').default;
const harness=String.raw`
import React from 'react';import{createRoot}from'react-dom/client';
import Desktop from './src/system/desktop/pages/MemberDesktopPage.jsx';
const base='/api/system/explorer/workspace',owner=new URLSearchParams(location.search).get('user')||'a';
const assigned=JSON.parse(sessionStorage.getItem('synthetic-sevenzip-installed')||'{}');
const permissions={read:true,list:true,copy:true,write:true,deposit:true,manage:true};
const folder={id:'caaaaaaaaaaaaaaaaaaaaaaa1',name:'Meine Dateien',kind:'CUSTOM',permissions};
const archive={id:'3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a',folderId:folder.id,type:'file',displayName:'Unterlagen.zip',originalName:'Unterlagen.zip',mimeType:'application/zip',sizeBytes:256,createdAt:'2026-12-19T10:00:00Z',canRename:true,canCopy:true,documentArchive:true};
const node=(p,n)=>({id:'doc-archive:'+p,name:n,type:'folder',kind:'DOCUMENT_ARCHIVE',documentArchive:true,documentArchivePath:p,readOnly:true,permissions:{read:true,list:true,write:false}});
const documentRoot=node('','Dokumentenablage'),archives=node('archives','Archive'),year=node('archives/y-2026','2026');
const entries=[{id:'report',path:'Rechnungen/Bericht.pdf',size:128,type:'file'},{id:'photo',path:'Bilder/Foto.jpg',size:256,type:'file'}];
const imports=new Map();let rejectPhotoOnce=true;
window.archiveCalls=[];window.unexpectedArchiveRoutes=[];
window.__archiveBrowserApi=async(route,options={})=>{
 const method=options.method||'GET';window.archiveCalls.push({owner,method,route,body:options.body});
 if(route==='/api/addons/docker/overview')return{catalog:[{id:'sevenzip',name:'7-Zip',description:'Archive öffnen und in Bonni entpacken.',version:'26.6.0',installed:!!assigned[owner],verified:true,kind:'archive-tool',runtimeReady:true,session:null}],runtime:{ready:false,gatewayReady:false,archiveReady:true,message:'Grafische Programme sind in dieser Prüfung nicht eingerichtet.'}};
 if(route==='/api/addons/docker/programs/sevenzip/install'&&method==='POST'){assigned[owner]=true;sessionStorage.setItem('synthetic-sevenzip-installed',JSON.stringify(assigned));return{ok:true};}
 if(route===base)return{accountId:owner,roots:[folder],shared:[]};
 if(route===base+'/folders/'+folder.id)return{folder,entries:[],files:[archive]};
 if(route===base+'/files/'+archive.id+'/download')return new Blob(['Synthetic archive drag fixture'],{type:'application/zip'});
 if(route===base+'/archive-tools')return{ok:true,programId:'sevenzip',installed:!!assigned[owner],available:!!assigned[owner],message:assigned[owner]?'7-Zip ist verfügbar.':'Installiere 7-Zip für dein Benutzerkonto im Store.'};
 if(route===base+'/files/'+archive.id+'/archive'){if(!assigned[owner])throw Object.assign(new Error('not installed'),{code:'ARCHIVE_TOOLS_NOT_INSTALLED',status:403});return{ok:true,sourceFileId:archive.id,format:'zip',entries};}
 if(route===base+'/files/'+archive.id+'/archive/extract'&&method==='POST'){
  if(!assigned[owner])throw Object.assign(new Error('not installed'),{code:'ARCHIVE_TOOLS_NOT_INSTALLED',status:403});
  const completed=[],pending=[];
  for(const id of options.body.entryIds){if(id==='photo'&&rejectPhotoOnce){rejectPhotoOnce=false;pending.push(id);continue;}const fileId=imports.get(id)||('c'+(id==='report'?'d':'e').repeat(24));imports.set(id,fileId);completed.push({entryId:id,fileId});}
  return{ok:true,completed,pendingEntryIds:pending,...(pending.length?{error:{code:'ARCHIVE_TOOLS_UNAVAILABLE',message:'synthetic interruption'}}:{})};
 }
 if(route.startsWith(base+'/document-archive?')){
  const p=new URL(route,location.origin).searchParams.get('path')||'';
  const f=p==='archives/y-2026'?year:p==='archives'?archives:documentRoot;
  return{ok:true,folder:f,entries:p===''?[archives]:p==='archives'?[year]:[],files:p==='archives/y-2026'?[archive]:[],trail:p===''?[documentRoot]:p==='archives'?[documentRoot,archives]:[documentRoot,archives,year],documentArchive:true,maxFolders:7,capabilities:{upload:p===''}};
 }
 if(route.startsWith(base+'/')&&route.endsWith('connections'))return{connections:[],capabilities:{available:false}};
 window.unexpectedArchiveRoutes.push(route);throw new Error('Unsupported synthetic route');
};
window.importedArchiveCount=()=>imports.size;
createRoot(document.getElementById('root')).render(<Desktop token={'synthetic-'+owner} ownerKey={'archive-browser-'+owner} user={{accountId:owner,displayName:'Beispiel'}} shell={{menus:[],applications:[]}}/>);
`;
await build({stdin:{contents:harness,sourcefile:'archive-browser.jsx',resolveDir:path.join(root,'apps/frontend'),loader:'jsx'},outfile:path.join(output,'app.js'),bundle:true,format:'esm',platform:'browser',jsx:'automatic',define:{'import.meta.env':'{}'},loader:{'.jpg':'file','.png':'file','.svg':'file'},plugins:[{name:'synthetic-api',setup(b){b.onResolve({filter:/apiClient\.js$/},()=>({path:'archive-api',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:'export class ApiError extends Error{};export const apiRequest=(...args)=>window.__archiveBrowserApi(...args);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;'}));}}],logLevel:'warning'});
const css=(await readdir(path.join(root,'apps/frontend/dist/assets'))).find(name=>/^index-.*\.css$/u.test(name));
await writeFile(path.join(output,'base.css'),await readFile(path.join(root,'apps/frontend/dist/assets',css)));
await writeFile(path.join(output,'index.html'),'<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DEV64 Archivprüfung</title><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/app.css"><style>body{margin:0;background:#111;color:#eee}#root{height:100vh;padding:8px;box-sizing:border-box}</style><div id="root"></div><script type="module" src="/app.js"></script></html>');
const allowed=new Map([['/','index.html'],['/app.js','app.js'],['/app.css','app.css'],['/base.css','base.css']]);
const server=createServer(async(req,res)=>{const f=allowed.get(new URL(req.url,'http://fixture').pathname);if(!f){res.writeHead(404);res.end();return;}res.setHeader('content-type',f.endsWith('html')?'text/html':f.endsWith('css')?'text/css':'text/javascript');res.end(await readFile(path.join(output,f)));});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:await bundledChromium.executablePath(),headless:true,args:bundledChromium.args});
const page=await browser.newPage({viewport:{width:1100,height:800},hasTouch:true});page.setDefaultTimeout(15000);
const report={source:'Actual Core React components; synthetic personal Store/worker responses; no Docker daemon or production catalog',checks:[],pageErrors:[]};
page.on('pageerror',error=>report.pageErrors.push(error.message));
try{
 await page.goto(origin);
 await page.getByRole('button',{name:'Arbeitsplatz öffnen',exact:true}).dblclick();
 await page.getByRole('button',{name:'Festplatte öffnen',exact:true}).dblclick();
 await page.getByRole('button',{name:'Meine Dateien öffnen',exact:true}).dblclick();
 await page.getByRole('button',{name:'Unterlagen.zip öffnen',exact:true}).dblclick();
 const dialog=page.getByRole('dialog',{name:'Archiv mit 7-Zip',exact:true});
 await dialog.getByText('7-Zip ist für dich noch nicht installiert.',{exact:true}).waitFor();
 assert.equal((await page.evaluate(()=>window.archiveCalls)).filter(call=>/\/archive$/u.test(call.route)).length,0);
 await dialog.getByRole('button',{name:'7-Zip im Store installieren',exact:true}).click();
 const store=page.getByRole('region',{name:'Store',exact:true});
 const card=store.getByRole('article',{name:'7-Zip',exact:true});
 await card.getByRole('button',{name:'Für mich installieren',exact:true}).waitFor();
 assert.equal(await card.getByRole('button',{name:'Für mich installieren',exact:true}).isEnabled(),true,'headless archive tool does not depend on VNC');
 assert.equal((await page.evaluate(()=>window.archiveCalls)).filter(call=>call.method==='POST').length,0);
 await card.getByRole('button',{name:'Für mich installieren',exact:true}).click();
 await card.getByRole('button',{name:'Öffnen',exact:true}).click();
 const archiveRegion=page.getByRole('region',{name:'Dokumentenablage',exact:true});
 await archiveRegion.getByRole('button',{name:'Archive öffnen',exact:true}).dblclick();
 await archiveRegion.getByRole('button',{name:'2026 öffnen',exact:true}).dblclick();
 await archiveRegion.getByRole('button',{name:'Unterlagen.zip öffnen',exact:true}).dblclick();
 await dialog.getByRole('checkbox',{name:'Rechnungen/Bericht.pdf auswählen',exact:true}).waitFor();
 const bounds=await dialog.boundingBox();assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=1100&&bounds.y+bounds.height<=800);
 report.checks.push('Archive opens an installation offer without invoking archive inspection or auto-installing; personal Store install works without VNC and native Open navigates to the archive');
 await dialog.getByRole('button',{name:'Alles entpacken',exact:true}).click();
 await dialog.getByRole('alert').waitFor();
 assert.equal(await dialog.getByRole('checkbox',{name:'Rechnungen/Bericht.pdf auswählen',exact:true}).isDisabled(),true);
 await dialog.getByRole('button',{name:'Auswahl entpacken',exact:true}).click();
 await page.waitForFunction(()=>window.importedArchiveCount()===2);
 await page.waitForFunction(()=>document.querySelectorAll('.archive-tools-list td small').length===2);
 const calls=await page.evaluate(()=>window.archiveCalls),extracts=calls.filter(call=>call.route.endsWith('/archive/extract'));
 assert.equal(extracts.length,2);assert.equal(extracts[0].body.operationId,extracts[1].body.operationId);
 assert.deepEqual(extracts[1].body.entryIds,['photo']);
 assert.equal(calls.some(call=>/\/(?:start|viewer)\b/u.test(call.route)),false,'native tools never enter the VNC launch protocol');
 report.checks.push('Selected files remain inert; partial extraction confirms the saved prefix and retries only pending files with the same operation ID');
 assert.equal(await dialog.getByRole('button',{name:'Alles entpacken',exact:true}).isDisabled(),true);
 await dialog.getByRole('button',{name:'Archiv schließen',exact:true}).click();
 assert.deepEqual(await page.evaluate(()=>window.unexpectedArchiveRoutes),[]);
 report.calls=calls;
 await page.goto(origin+'/?user=b');
 await page.getByRole('button',{name:'Start',exact:true}).click();
 await page.getByRole('button',{name:'Store',exact:true}).click();
 await page.getByRole('region',{name:'Store',exact:true}).getByRole('article',{name:'7-Zip',exact:true}).getByRole('button',{name:'Für mich installieren',exact:true}).waitFor();
 assert.equal((await page.evaluate(()=>window.archiveCalls)).filter(call=>call.method==='POST').length,0);
 report.checks.push('A second personal account still has an uninstalled 7-Zip card after the first account installs it');
 assert.deepEqual(report.pageErrors,[]);report.ok=true;
}catch(error){report.error=error.stack;report.buttons=await page.getByRole('button').allTextContents();process.exitCode=1;}
finally{await writeFile(path.join(output,'browser-result.json'),JSON.stringify(report,null,2));await browser.close();await new Promise(resolve=>server.close(resolve));}
console.log(JSON.stringify(report,null,2));
