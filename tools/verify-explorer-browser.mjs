import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=path.join(source,'docs/verification/archive-dev57/layout/browser');
const dependencies=source;
const require=createRequire(path.join(dependencies,'package.json'));
const {build}=require('esbuild');
const bundledChromium=require('@sparticuz/chromium').default;
const {chromium}=require('playwright-core');
const output=path.join(root,'output');await mkdir(output,{recursive:true});
const {createDocumentArchiveService}=await import(source+'/apps/backend/dist/system/routes/explorer/document-archive/document-archive.service.js');
const permissions={list:true,read:true,copy:true,write:true,deposit:true,manage:true};
const sourceFolder={id:'caaaaaaaaaaaaaaaaaaaaaaa1',name:'Meine Dateien',kind:'CUSTOM',shared:false,readOnly:false,permissions};
const copyFolder={...sourceFolder,id:'caaaaaaaaaaaaaaaaaaaaaaa2',name:'Kopien'};
const originalFiles=[['Bericht.pdf','application/pdf'],['Urlaubsfoto.jpg','image/jpeg'],['Musik.mp3','audio/mpeg'],['Film.mp4','video/mp4'],['Sicherung.zip','application/zip'],['Setup.msi','application/octet-stream'],['Unbekannt.dat','application/octet-stream']].map(([name,mimeType],index)=>({id:index===0?'3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a':'cffffffffffffffffffffff'+String(index).padStart(2,'0'),type:'file',folderId:sourceFolder.id,displayName:name,originalName:name,downloadName:name,mimeType,sizeBytes:2048+index*1024,canRename:true,createdAt:'2026-12-19T10:00:00.000Z',updatedAt:'2026-12-19T10:00:00.000Z',folder:sourceFolder}));
const archiveSnapshots=[];
for(let count=0;count<=2;count++){
 const service=createDocumentArchiveService({memberships:{async list(){return originalFiles.slice(0,count).map(file=>file.id);},registration(){throw Error('No real upload registration in browser fixtures.');}},port:{async workspace(accountId){return{accountId};},async sources(){return originalFiles.slice(0,count).map(file=>({id:file.id,folderId:sourceFolder.id}));},async folder(_accountId,id){return id===sourceFolder.id?sourceFolder:copyFolder;},async files(_accountId,id){return id===sourceFolder.id?originalFiles.slice(0,count):[];}}});
 const responses={};
 async function record(p=''){const result=await service.list('preview-member',p);responses[p]=result;for(const entry of result.entries)await record(entry.documentArchivePath);}
 await record();archiveSnapshots.push(responses);
}
const fixture=String.raw`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import Desktop from './src/system/desktop/pages/MemberDesktopPage.jsx';
import Preview from './src/system/desktop/pages/MemberStoragePreviewPage.jsx';
const ID='0c332885-63fa-4a14-8acd-6ee2b2805234';
const BASE='/api/system/explorer/workspace';
const {sourceFolder,copyFolder,originalFiles,archiveSnapshots}=ARCHIVE_FIXTURE_PLACEHOLDER;
const copiedFiles=[];const intakeFiles=[];const intakeJobs=new Map();
const connection={id:ID,name:'Vereins-USB',volumeId:'preview-usb',readOnly:false,revision:1,available:true};
const file=(name,type='file',size=0,parent='')=>({name,path:parent?parent+'/'+name:name,type,size,modifiedAt:'2026-12-19T10:00:00.000Z'});
const folders={
 '':[file('Dokumente','directory'),file('Bilder','directory'),file('Projekte','directory'),file('Vorlagen','directory'),file('Liesmich.txt','file',1458)],
 'Dokumente':[file('2026','directory',0,'Dokumente'),file('Rechnungen','directory',0,'Dokumente'),file('Protokoll.pdf','file',248832,'Dokumente'),file('Mitgliederliste.xlsx','file',32768,'Dokumente'),file('Sicherung.zip','file',18290,'Dokumente'),file('Archiv.rar','file',16384,'Dokumente'),file('Musik.mp3','file',2141234,'Dokumente'),file('Film.mp4','file',5242880,'Dokumente'),file('Foto.jpg','file',91340,'Dokumente'),file('Anschreiben.docx','file',18432,'Dokumente'),file('Vortrag.pptx','file',262144,'Dokumente'),file('Notiz.txt','file',1458,'Dokumente'),file('Beispiel.json','file',2304,'Dokumente'),file('Installation.msi','file',1048576,'Dokumente'),file('Abbild.iso','file',1474560,'Dokumente'),file('Brief.eml','file',2048,'Dokumente'),file('Schrift.ttf','file',65536,'Dokumente'),file('Daten.sqlite','file',12288,'Dokumente'),file('Unbekannt.dat','file',512,'Dokumente')],
 'Bilder':[file('Veranstaltungen','directory',0,'Bilder')],
 'Projekte':[], 'Vorlagen':[], 'Dokumente/2026':[], 'Dokumente/Rechnungen':[], 'Bilder/Veranstaltungen':[]
};
window.previewCalls=[];window.unapprovedApiRoutes=[];
window.__drivePreviewApi=async(route,options={})=>{
 window.previewCalls.push({route,method:options.method||'GET'});
 if(route.startsWith(BASE+'/document-archive/uploads/')){
   const uploadId=route.split('/').at(-1),file=intakeJobs.get(uploadId);
   return file?{ok:true,uploadId,uploaded:true,file,documentArchive:true,documentArchivePath:'documents'}:{ok:true,uploadId,uploaded:false};
 }
 if(route===BASE+'/document-archive/files'&&options.method==='POST'){
   const name=decodeURIComponent(options.headers?.['X-Archive-Original-Name']||'');
   const expected=originalFiles[intakeFiles.length];
   if(!(options.body instanceof File)||!expected||name!==expected.originalName)throw Error('Nicht erlaubter synthetischer Upload.');
   intakeFiles.push(expected);intakeJobs.set(options.headers?.['X-Archive-Upload-Id'],expected);const documentArchivePath=Object.entries(archiveSnapshots[intakeFiles.length]).find(([_path,value])=>value.files.some(file=>file.id===expected.id))?.[0];return{ok:true,file:expected,documentArchive:true,documentArchivePath};
 }
 if(route===BASE+'/file-references'&&options.method==='POST'){
   if(options.body?.sourceFileId!==originalFiles[0].id||options.body?.targetFolderId!==copyFolder.id)throw Error('Nicht erlaubte synthetische Kopie.');
   const copy={...originalFiles[0],folderId:copyFolder.id,referenceId:'1a575b8b-5238-4df2-8422-b602c219a9af',fileReference:true,canRename:false};copiedFiles.push(copy);return{ok:true,file:copy};
 }
 if(options.method&&options.method!=='GET')throw Error('Diese Bildvorschau verändert keine echten Dateien.');
 if(route===BASE)return{accountId:'preview-member',roots:[sourceFolder,copyFolder],shared:[]};
 if(route.startsWith(BASE+'/document-archive?')){const p=new URL(route,location.origin).searchParams.get('path')||'';const responses=archiveSnapshots[intakeFiles.length];if(!responses[p])throw Error('Unbekannter Beispielordner.');return responses[p];}
 if(route===BASE+'/folders/'+sourceFolder.id)return{folder:sourceFolder,entries:[],files:originalFiles};
 if(route===BASE+'/folders/'+copyFolder.id)return{folder:copyFolder,entries:[],files:copiedFiles};
 if(route===BASE+'/files/'+originalFiles[0].id+'/download')return new Blob(['Synthetic PDF fixture'],{type:'application/pdf'});
 if(route===BASE+'/usb-connections')return{connections:[connection],volumes:[{id:'preview-usb',label:'Vereins-USB',readOnly:false,available:true}],configured:true};
 if(route===BASE+'/cloud-connections')return{connections:[],providers:[],canConfigure:false};
 if(['/connections','/nextcloud-connections','/transfer-connections','/webdav-connections'].some(s=>route===BASE+s))return{connections:[],capabilities:{available:true}};
 if(route.startsWith(BASE+'/usb-connections/'+ID+'/entries?')){const p=new URL(route,location.origin).searchParams.get('path')||'';return{connection,path:p,entries:folders[p]||[],capabilities:{upload:true,rename:true,folderDelete:true,atomicNoReplace:false}};}
 if(route==='/api/addons/docker/overview')return{catalog:[],sessions:[],capabilities:{}};
 window.unapprovedApiRoutes.push(route);throw Error('Nicht freigegebene Vorschau-Anfrage: '+route);
};
window.fetch=async()=>{throw Error('Kein externer Zugriff in dieser Vorschau.');};
const adapter={async listDrives(){return[{id:'local',name:'Beispielablage',provider:'local'}];},async listEntries(){return[{id:'docs',driveId:'local',name:'Dokumente',type:'folder'},{id:'pdf',driveId:'local',name:'Plan.pdf',type:'file',sizeBytes:4096,updatedAt:'2026-12-19T10:00:00Z'}];}};
function PreviewHarness(){const[prefs,setPrefs]=useState({viewMode:'tiles',showFolderTree:true,iconSize:'small'});return <Preview adapter={adapter} initialLocation={{driveId:'local',folderId:null,trail:[]}} desktopPreferences={prefs} onDesktopPreferencesChange={setPrefs}/>;}
createRoot(document.getElementById('root')).render(location.search.includes('example')?<PreviewHarness/>:<Desktop token="preview-session" ownerKey="drive-layout-preview" user={{accountId:'preview-member',displayName:'Mario'}} shell={{menus:[],applications:[]}}/>);
`;
await build({stdin:{contents:fixture.replace('ARCHIVE_FIXTURE_PLACEHOLDER',JSON.stringify({sourceFolder,copyFolder,originalFiles,archiveSnapshots})),sourcefile:'drive-preview.jsx',loader:'jsx',resolveDir:path.join(source,'apps/frontend')},outfile:path.join(output,'preview.js'),nodePaths:[path.join(dependencies,'node_modules')],bundle:true,format:'esm',platform:'browser',jsx:'automatic',define:{'import.meta.env':'{}'},loader:{'.jpg':'file','.png':'file','.svg':'file'},plugins:[{name:'read-only-example-api',setup(b){b.onResolve({filter:/apiClient\.js$/},()=>({path:'preview-api',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export class ApiError extends Error{};export const apiRequest=(...args)=>window.__drivePreviewApi(...args);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;',loader:'js'}));}}],logLevel:'warning'});
const assetDir=path.join(source,'apps/frontend/dist/assets');
const {readdir}=await import('node:fs/promises');
const originalCss=(await readdir(assetDir)).find(name=>name.startsWith('index-')&&name.endsWith('.css'));
await writeFile(path.join(output,'base.css'),await readFile(path.join(assetDir,originalCss)));
await writeFile(path.join(output,'index.html'),'<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Laufwerk – Vorschau</title><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/preview.css"><style>html,body{margin:0;width:100%;height:100%;background:#08090b;font-family:Inter,system-ui,sans-serif;color:#f5f4f1}*{box-sizing:border-box}.preview-note{height:32px;display:flex;align-items:center;padding:0 20px;font-size:12px;color:#b8b8b8;border-bottom:1px solid #ffffff0d;letter-spacing:.02em}#root{height:calc(100vh - 32px)!important;min-height:0!important;width:100%;max-width:none!important;margin:0;padding:10px}html,body{overflow:hidden}</style><div class="preview-note">Vorschau mit Beispieldateien</div><div id="root"></div><script type="module" src="/preview.js"></script></html>');
const allowed=new Map([['/','index.html'],['/preview.js','preview.js'],['/preview.css','preview.css'],['/base.css','base.css']]);
const server=createServer(async(req,res)=>{const file=allowed.get(new URL(req.url,'http://preview').pathname);if(!file){res.writeHead(404);res.end();return;}res.setHeader('content-type',file.endsWith('html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':'text/javascript');res.end(await readFile(path.join(output,file)));});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:await bundledChromium.executablePath(),headless:true,args:bundledChromium.args});
const page=await browser.newPage({viewport:{width:1100,height:780},deviceScaleFactor:1});
page.setDefaultTimeout(10000);
const report={source:'Core DEV57 actual components; generated index fixtures and a simulated copy-reference response; no live storage',pageErrors:[],blockedRequests:[],requests:[]};
page.on('pageerror',e=>report.pageErrors.push(e.message));
await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===origin&&allowed.has(url.pathname))await route.continue();else{report.blockedRequests.push(url.origin+url.pathname);await route.abort();}});
const choose=async(label)=>{await page.getByRole('menubar').getByRole('menuitem',{name:'Ansicht',exact:true}).click();await page.getByRole('menuitemradio',{name:label,exact:true}).click();};
const assertMode=async(mode)=>{await page.locator('[data-explorer-view="'+mode+'"]').waitFor();if(mode==='tiles'){await page.locator('.member-desktop-grid, .member-storage-preview-grid').first().waitFor();}else{const row=await page.locator('.explorer-items__row').first().boundingBox();if(row&&row.height>22)throw Error('Compact rows became tile-height: '+row.height);}};
report.checks=[];
try{
 await page.goto(origin);
 await page.getByRole('button',{name:'Arbeitsplatz öffnen',exact:true}).dblclick();
 await page.getByRole('button',{name:'Vereins-USB öffnen',exact:true}).waitFor();
 for(const [label,mode]of[['Details','details'],['Liste','list'],['Kacheln','tiles']]){await choose(label);await assertMode(mode);}
 report.checks.push('Bonni-Arbeitsplatz switches all three views');
 await choose('Details');
 await page.getByRole('button',{name:'Vereins-USB öffnen',exact:true}).dblclick();
 await page.getByRole('region',{name:'USB-Dateiverwaltung',exact:true}).waitFor();await assertMode('details');
 const tree=page.getByRole('navigation',{name:'Ordner',exact:true});
 const readsBefore=await page.evaluate(()=>window.previewCalls.length);
 await tree.getByRole('button',{name:'Dokumente erweitern',exact:true}).click();
 await tree.getByRole('button',{name:'2026',exact:true}).waitFor();
 if(!await page.getByRole('button',{name:'Liesmich.txt herunterladen',exact:true}).isVisible())throw Error('Plus navigated rightpane');
 if(await page.evaluate(()=>window.previewCalls.length)!==readsBefore+1)throw Error('Expansion fetched more than one explicit branch');
 const row=await tree.locator('.member-compact-tree__row').first().boundingBox();
 const toggle=await tree.getByRole('button',{name:'Dokumente reduzieren',exact:true}).boundingBox();
 if(row.height>24||toggle.height>14||toggle.width>14)throw Error('Tree is not compact');
 report.checks.push('Compact tree expands one branch only, with small rows and toggles and unchanged rightpane');

 const callsBefore=await page.evaluate(()=>window.previewCalls.length);
 await page.getByRole('button',{name:'Liesmich.txt herunterladen',exact:true}).click();
 for(const [label,mode]of[['Liste','list'],['Kacheln','tiles'],['Details','details']]){await choose(label);await assertMode(mode);if(await page.getByRole('button',{name:'Liesmich.txt herunterladen',exact:true}).getAttribute('aria-pressed')!=='true')throw Error('Selection lost on view switch');}
 if(await page.evaluate(()=>window.previewCalls.length)!==callsBefore)throw Error('View change made a file/network operation');
 report.checks.push('USB views preserve selection without file or network changes');
 await page.getByRole('button',{name:'Dokumente öffnen',exact:true}).dblclick();await page.getByRole('button',{name:'Protokoll.pdf herunterladen',exact:true}).waitFor();await assertMode('details');
 const headers=await page.getByRole('columnheader').allTextContents();if(headers.join('|')!=='Name|Größe|Typ|Geändert am')throw Error('Detail column headers missing');
 await page.getByRole('menubar').getByRole('menuitem',{name:'Ansicht',exact:true}).click();
 if(await page.getByRole('menuitemradio',{name:'Details',exact:true}).getAttribute('aria-checked')!=='true')throw Error('Selected radio missing');
 if(await page.getByRole('menuitem',{name:'Ordner neu laden',exact:true}).count()||await page.getByRole('menuitemcheckbox',{name:'Ordnerübersicht',exact:true}).count())throw Error('Removed view menu item remained');
 const modes=await page.getByRole('menuitemradio').allTextContents();if(modes.map(v=>v.replace('✓','').trim()).join('|')!=='Kacheln|Liste|Details')throw Error('Wrong view order');
 if(await page.locator('.member-remote-storage__status span').count())throw Error('Permission label remained');
 await page.mouse.move(1050,700);
 await page.screenshot({path:path.join(output,'Bonni-DEV57-Ansicht-Details-Liste-Kacheln.png')});
 await page.keyboard.press('Escape');
 await choose('Kacheln');
 await page.getByRole('button',{name:'Arbeitsplatz maximieren',exact:true}).click();
 for(const category of ['pdf','archive','audio','video','image','document','spreadsheet','presentation','text','code','executable','disk','font','database','email','file']){if(!await page.locator('[data-file-type="'+category+'"]').count())throw Error('Missing file category icon '+category);}
 await page.mouse.move(1050,700);
 await page.screenshot({path:path.join(output,'Bonni-DEV57-Dateisymbole-und-Ordnerbaum.png')});
 report.checks.push('File categories render distinct local SVG icons in the actual file browser');
 await page.getByRole('button',{name:'Arbeitsplatz wiederherstellen',exact:true}).click();
 await choose('Liste');
 const listGeometry=await page.locator('.explorer-items__row').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height};}));
 if(listGeometry.length<10||listGeometry[1].x!==listGeometry[0].x||Math.abs(listGeometry[1].y-listGeometry[0].y-21)>1)throw Error('XP List does not flow down first');
 const nextColumn=listGeometry.find(r=>r.x>listGeometry[0].x+10);if(!nextColumn||Math.abs(nextColumn.y-listGeometry[0].y)>1)throw Error('XP List does not wrap to next column');
 report.listGeometry=listGeometry;report.checks.push('XP list arranges compact names top-to-bottom, then the next column');
 await page.screenshot({path:path.join(output,'Bonni-DEV57-XP-Liste.png')});
 await choose('Kacheln');
 const tileGeometry=await page.getByRole('button',{name:'Protokoll.pdf herunterladen',exact:true}).evaluate(node=>{const icon=node.querySelector('svg').getBoundingClientRect(),name=node.querySelector('strong').getBoundingClientRect(),button=node.getBoundingClientRect();return{icon:{x:icon.x,y:icon.y,w:icon.width,h:icon.height},name:{x:name.x,y:name.y},button:{w:button.width,h:button.height}};});
 if(tileGeometry.icon.w!==48||tileGeometry.name.x<tileGeometry.icon.x+48||tileGeometry.button.h!==68)throw Error('XP tiles need 48px icon left of text in compact horizontal blocks');
 report.tileGeometry=tileGeometry;report.checks.push('XP tiles place the icon on the left and file metadata on the right');
 await page.screenshot({path:path.join(output,'Bonni-DEV57-XP-Kacheln.png')});

 await choose('Details');
 await page.getByRole('menubar').getByRole('menuitem',{name:'Ansicht',exact:true}).focus();await page.keyboard.press('ArrowDown');
 if(await page.evaluate(()=>document.activeElement.textContent.trim())!=='Kacheln')throw Error('First view radio not keyboard accessible');
 await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await assertMode('list');
 report.checks.push('Details columns, checked radio and keyboard switching work');
 await page.reload();await page.getByRole('button',{name:'Arbeitsplatz öffnen',exact:true}).dblclick();await assertMode('list');
 report.checks.push('Account-scoped view choice survives reopening the desktop');
 await page.getByRole('navigation',{name:'Ordner',exact:true}).getByRole('button',{name:'Dokumentenablage anzeigen',exact:true}).click();
 await page.getByText('Deine Dokumentenablage ist noch leer.',{exact:true}).waitFor();
 if(await page.getByRole('button',{name:'Dokumente öffnen',exact:true}).count())throw Error('Fresh intake must not display categories before files');
 await page.mouse.move(1050,700);
 await page.screenshot({path:path.join(output,'Bonni-DEV57-Dokumentenablage-Leer.png')});
 const archiveRegion=page.getByRole('region',{name:'Dokumentenablage',exact:true});
 await archiveRegion.locator('input[type=file]').setInputFiles({name:'Bericht.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 Synthetic fixture')});
 await page.getByRole('textbox',{name:'Anzeigename',exact:true}).fill('Bericht.pdf');
 await page.getByRole('button',{name:'1 Datei hochladen',exact:true}).click();
 await page.getByRole('button',{name:'Dokumente öffnen',exact:true}).waitFor();
 if(await page.getByRole('button',{name:'Bilder öffnen',exact:true}).count())throw Error('Empty image category must remain hidden');
 const transfer=await page.evaluateHandle(()=>{const value=new DataTransfer();value.items.add(new File(['Synthetic image fixture'],'Urlaubsfoto.jpg',{type:'image/jpeg'}));return value;});
 await archiveRegion.locator('.member-file-storage__content').dispatchEvent('drop',{dataTransfer:transfer});
 await transfer.dispose();
 await page.getByRole('textbox',{name:'Anzeigename',exact:true}).fill('Urlaubsfoto.jpg');
 await page.getByRole('button',{name:'1 Datei hochladen',exact:true}).click();
 await page.getByRole('button',{name:'Bilder öffnen',exact:true}).waitFor();
 await choose('Kacheln');
 const archiveButtons=page.locator('[data-explorer-view="tiles"] .member-desktop-icon');
 if(await archiveButtons.count()!==2)throw Error('Intake should show only two populated categories');
 await page.mouse.move(1050,700);
 await page.screenshot({path:path.join(output,'Bonni-DEV57-Dokumentenablage-Sortiert.png')});
 report.checks.push('Fresh document archive is empty, picker and file drop use dedicated upload API, and generated index shows only matching populated content folders');
 await page.getByRole('button',{name:'Dokumente öffnen',exact:true}).dblclick();await page.getByRole('button',{name:'2026 öffnen',exact:true}).dblclick();
 const reportFile=page.getByRole('button',{name:'Bericht.pdf herunterladen',exact:true});await reportFile.waitFor();await reportFile.click();
 await page.getByRole('menubar').getByRole('menuitem',{name:'Bearbeiten',exact:true}).click();
 if(!await page.getByRole('menuitem',{name:'Einfügen',exact:true}).isDisabled())throw Error('Archive paste is not disabled');
 if(!await page.getByRole('menuitem',{name:'Anzeigenamen ändern …',exact:true}).isDisabled())throw Error('Archive rename is not disabled');
 await page.getByRole('menuitem',{name:'Kopieren',exact:true}).click();
 await page.getByRole('navigation',{name:'Ordner',exact:true}).getByRole('button',{name:'Arbeitsplatz anzeigen',exact:true}).click();
 await page.getByRole('button',{name:'Festplatte öffnen',exact:true}).dblclick();await page.getByRole('button',{name:'Kopien öffnen',exact:true}).dblclick();
 await page.getByRole('menubar').getByRole('menuitem',{name:'Bearbeiten',exact:true}).click();
 await page.getByRole('menuitem',{name:'Einfügen',exact:true}).click();
 await page.getByRole('button',{name:'Bericht.pdf herunterladen',exact:true}).waitFor();
 const writes=await page.evaluate(()=>window.previewCalls.filter(call=>call.method!=='GET'));
 if(writes.length!==3||writes.filter(value=>value.route.endsWith('/document-archive/files')).length!==2||writes.filter(value=>value.route.endsWith('/file-references')).length!==1)throw Error('Synthetic intake or copy generated unexpected mutation requests');
 report.checks.push('Actual archive UI blocks managed folder changes and copies an uploaded UUID file to an own Bonni folder using a synthetic reference response');
 report.requests=await page.evaluate(()=>window.previewCalls);
 report.unapprovedApiRoutes=await page.evaluate(()=>window.unapprovedApiRoutes);
 if(report.unapprovedApiRoutes.length)throw Error('Unapproved fixture API routes');

 await page.goto(origin+'/?example');await page.getByRole('button',{name:'Plan.pdf markieren',exact:true}).waitFor();
 for(const[label,mode]of[['Details','details'],['Liste','list'],['Kacheln','tiles']]){await choose(label);await assertMode(mode);}
 report.checks.push('Example storage uses the same three views with original selection controls');
 report.previewAdapterRequests=await page.evaluate(()=>window.previewCalls);
 if(await page.evaluate(()=>window.unapprovedApiRoutes.length))throw Error('Unapproved example adapter routes');
 if(report.pageErrors.length||report.blockedRequests.length)throw Error('Preview produced errors or unapproved requests.');
 report.ok=true;
}catch(error){report.error=error.stack;await page.screenshot({path:path.join(output,'preview-failure.png')});report.buttons=await page.getByRole('button').allTextContents();process.exitCode=1;}
finally{await writeFile(path.join(output,'preview-check.json'),JSON.stringify(report,null,2));await browser.close();await new Promise(resolve=>server.close(resolve));}
console.log(JSON.stringify(report,null,2));
