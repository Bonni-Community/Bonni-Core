// Isolated browser integration of the real Core source, bundled with esbuild.
// Fetch responses, installed program assignments and the viewer document are synthetic.
// No production server, credentials, Docker daemon or file storage is contacted.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const core='/workspace/scratch/3284daed1955/desktop-build-working/Bonni-Core-0.1.22-x-DEV47';
const out='/workspace/scratch/3284daed1955/desktop-integration-review';
const require=createRequire(path.join(core,'package.json'));
const { build }=require('esbuild');
const { chromium:playwright }=require('playwright-core');
const chromium=require('@sparticuz/chromium').default;
await mkdir(out,{recursive:true});
await writeFile(path.join(out,'bonni-logo-original.png'),await readFile(path.join(core,'apps/frontend/public/system/brand/bonni-logo-original.png')));
const fixture=String.raw`
import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import BonniDesktopPage from './src/system/desktop/BonniDesktopPage.jsx';
import {createProgramSessionsHost,programSessionViewerPath} from './src/system/feature-modules/programSessionsHost.js';
import './src/system/auth/AppShell.css';
window.fixtureCalls=[];window.fixtureLogout=0;window.fixtureProfile=0;window.fixtureInstalled=false;
window.fixtureUpdateSupport=true;window.fixtureNeedsUpdate=true;window.fixtureOwner='owner-a';window.fixtureProgramRunning=false;
const nativeFetch=window.fetch.bind(window);
const base='/api/system/explorer/workspace';
const permissions={read:true,list:true,write:true};
const root={id:'personal',name:'Persönlich',kind:'PERSONAL',permissions,readOnly:false};
const child={id:'child',name:'Belege',permissions,readOnly:false};
const provided={id:'provided',name:'Dokumente',kind:'DOCUMENTS',permissions:{read:true,list:true,write:false},readOnly:true};
const session={id:'fixture-session',programId:'mail',status:'running',viewerReady:true};
const response=(payload,status=200)=>new Response(JSON.stringify(payload),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async(input,init={})=>{
 const url=new URL(typeof input==='string'?input:input.url,location.href);
 if(!url.pathname.startsWith('/api/'))return nativeFetch(input,init);
 const method=init.method||'GET';const headers=Object.fromEntries(new Headers(init.headers||{}));
 window.fixtureCalls.push({path:url.pathname+url.search,method,headers,body:init.body||null});
 if(init.signal?.aborted)throw init.signal.reason;
 if(url.pathname==='/api/system/modules/packages')return response({packages:[]});
 if(url.pathname==='/api/apps/kontorapp/me/expense-submissions')return response({message:'Fixture: keine KontorApp installiert'},404);
 if(url.pathname===base)return response({accountId:window.fixtureOwner,roots:[root,provided],shared:[]});
 if(url.pathname===base+'/folders/personal')return response({folder:root,entries:[child],files:[]});
 if(url.pathname===base+'/folders/child')return response({folder:child,entries:[],files:[]});
 if(url.pathname===base+'/folders/provided')return response({folder:provided,entries:[],files:[]});
 if(url.pathname.startsWith(base+'/search'))return response({folders:[],files:[]});
 if(url.pathname==='/api/addons/docker/overview'){
  const features=window.fixtureUpdateSupport?{capabilities:{updatePrograms:true}}:{};
  const version=window.fixtureNeedsUpdate?'1.0':'2.0';
  const updateFields=window.fixtureUpdateSupport?{installedVersion:version,updateAvailable:window.fixtureNeedsUpdate,canUpdate:window.fixtureNeedsUpdate&&!window.fixtureProgramRunning}:{};
  return response({...features,runtime:{ready:true,gatewayReady:true},catalog:[{id:'mail',name:'Test-Mail',description:'Isoliertes Browser-Testprogramm',version:'2.0',installed:true,verified:true,...updateFields,...(window.fixtureProgramRunning?{session}:{})},
   {id:'notes',name:'Test-Notizen',description:'Isoliertes zweites Testprogramm',version:'1.0',installed:window.fixtureInstalled,verified:true,...(window.fixtureUpdateSupport?{installedVersion:window.fixtureInstalled?'1.0':null,updateAvailable:false,canUpdate:false}:{})}]});
 }
 if(url.pathname==='/api/addons/docker/programs/mail/update'&&method==='POST'){window.fixtureNeedsUpdate=false;return response({ok:true});}
 if(url.pathname==='/api/addons/docker/programs/notes/install'&&method==='POST'){window.fixtureInstalled=true;return response({ok:true});}
 if(url.pathname==='/api/addons/docker/programs/mail/start'&&method==='POST'){window.fixtureProgramRunning=true;return response({ok:true,session});}
 if(url.pathname==='/api/addons/docker/sessions/fixture-session/viewer')return response({url:'/api/addons/docker/viewer/fixture-session'});
 if(url.pathname==='/api/addons/docker/viewer/fixture-session')return response({url:programSessionViewerPath('fixture-session')});
 throw new Error('Unapproved isolated request '+method+' '+url.pathname);
};
function Fixture(){
 const [owner,setOwner]=useState('owner-a'),[revision,setRevision]=useState(0);
 const token=useRef('fixture-owner-a');token.current='fixture-'+owner;
 const programHost=useRef(null);
 if(!programHost.current)programHost.current=createProgramSessionsHost({moduleId:'addon.docker',getToken:()=>token.current,
  location:{href:'https://core.fixture/dashboard'},fetch:(...args)=>window.fetch(...args)});
 window.fixtureSwitchOwner=value=>{programHost.current.closeAll();window.fixtureOwner=value;setOwner(value);};
 window.fixtureRemount=()=>setRevision(value=>value+1);
 useEffect(()=>()=>programHost.current.dispose(),[]);
 const user={id:owner,accountId:owner,type:'MEMBER',displayName:'Testmitglied',allowedApps:[]};
 const shell={identity:{accountId:owner,type:'MEMBER',organizationId:'fixture-club'},permissions:{navigation:[]}};
 return <BonniDesktopPage key={revision} token={'fixture-'+owner} user={user} shell={shell} branding={{displayName:'Bonni'}}
  onOpenDashboard={()=>{}} onOpenTarget={()=>{}} onOpenMySettings={()=>window.fixtureProfile++}
  onLogout={()=>window.fixtureLogout++} onOpenProgram={(url,options)=>programHost.current.open(url,options)} programWindowsHost={programHost.current}/>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
await build({stdin:{contents:fixture,resolveDir:path.join(core,'apps/frontend'),sourcefile:'desktop-browser-fixture.jsx',loader:'jsx'},outfile:path.join(out,'fixture.js'),bundle:true,
 jsx:'automatic',format:'esm',platform:'browser',define:{'import.meta.env':'{}'},loader:{'.png':'file','.svg':'file','.woff':'file','.woff2':'file'},logLevel:'warning'});
await writeFile(path.join(out,'index.html'),'<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{width:100%;height:100%;margin:0;overflow:hidden}body{font-family:Arial,sans-serif}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
const server=createServer(async(req,res)=>{
 try{const basename=path.basename(new URL(req.url,'http://fixture').pathname)||'index.html';const file=basename==='index.html'||!path.extname(basename)?'index.html':basename;
  const body=await readFile(path.join(out,file));res.setHeader('Content-Type',file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/javascript');res.end(body);
 }catch{res.statusCode=404;res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args,headless:true});
const result={ok:false,scope:'Actual Core desktop/wrapper/program-host source bundled by esbuild. Synthetic isolated authenticated API responses and a synthetic viewer document. No production installation or backend behavior is verified.',browser:browser.version(),assertions:[],errors:[],screenshots:[]};
const assertStep=(label,fn)=>async()=>{await fn();result.assertions.push(label);console.log('PASS '+label);};
const context=await browser.newContext({viewport:{width:1365,height:900}});const page=await context.newPage();page.setDefaultTimeout(8000);
page.on('pageerror',error=>result.errors.push(error.stack||error.message));
await page.route('https://core.fixture/program-runtime/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body style="background:#152435;color:white"><label>Isolierte Programmoberfläche <input id="draft"></label></body></html>'}));
const url='http://127.0.0.1:'+server.address().port;
const dialog=name=>page.getByRole('dialog',{name,exact:true});
const start=()=>page.getByRole('button',{name:'Start',exact:true});
const menu=()=>page.getByRole('navigation',{name:'Startmenü',exact:true});
async function startItem(name){await start().click();await menu().getByRole('button',{name,exact:true}).click();}
async function drag(locator,dx,dy){const rect=await locator.boundingBox();assert.ok(rect);await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();await page.mouse.move(rect.x+rect.width/2+dx,rect.y+rect.height/2+dy,{steps:10});await page.mouse.up();}
try{
 await page.goto(url,{waitUntil:'load'});await page.getByRole('main',{name:'Bonni Dashboard'}).waitFor();
 await assertStep('Start menu is narrow and exposes Programme, Einstellungen, Store and Abmelden',async()=>{
  await start().click();assert.ok((await menu().boundingBox()).width<=260);for(const label of ['Programme','Einstellungen','Store','Abmelden'])assert.equal(await menu().getByRole('button',{name:label,exact:true}).count(),1);
  await menu().getByRole('button',{name:'Abmelden',exact:true}).click();assert.equal(await page.evaluate(()=>window.fixtureLogout),1);
 })();
 await assertStep('Settings opens as a separate draggable resizable window with the four XP icon entries',async()=>{
  await startItem('Einstellungen');const settings=dialog('Einstellungen');await settings.waitFor();
  for(const name of ['Profil','Darstellung','Sprachoption','Verbindungen'])assert.equal(await settings.getByRole('button',{name,exact:true}).count(),1);
  assert.equal(await settings.locator('.desktop-settings-hub svg').count(),4);assert.equal(await settings.locator('[data-resize-direction]').count(),8);
  const before=await settings.boundingBox();await drag(settings.locator('header'),90,70);const after=await settings.boundingBox();assert.ok(after.x>before.x+50&&after.y>before.y+30);
  await settings.getByRole('button',{name:'Einstellungen maximieren',exact:true}).click();const maximized=await settings.boundingBox(),workspace=await page.locator('.member-desktop-workspace').boundingBox();assert.ok(Math.abs(maximized.width-workspace.width)<=2&&Math.abs(maximized.height-workspace.height)<=2);
  await settings.getByRole('button',{name:'Einstellungen wiederherstellen',exact:true}).click();assert.ok(Math.abs((await settings.boundingBox()).width-after.width)<=2);
  await settings.getByRole('button',{name:'Einstellungen minimieren',exact:true}).click();assert.equal(await settings.isVisible(),false);await page.getByRole('button',{name:'Einstellungen anzeigen',exact:true}).click();assert.equal(await settings.isVisible(),true);
 })();
 await assertStep('Taskbar right-click opens its customization and commits a 32 pixel height',async()=>{
  const toolbar=page.getByRole('toolbar',{name:'Startleiste',exact:true});await toolbar.click({button:'right',position:{x:350,y:15}});
  await page.getByRole('menuitem',{name:'Startleiste anpassen …',exact:true}).click();const display=dialog('Darstellung');await display.getByLabel('Leistenhöhe').selectOption('32');await display.getByRole('button',{name:'OK',exact:true}).click();assert.ok((await toolbar.boundingBox()).height<=34);
 })();
 await assertStep('Arbeitsplatz opens multiple windows with independent navigation and folder options',async()=>{
  const icon=page.getByRole('list',{name:'Desktop-Symbole',exact:true}).getByRole('button',{name:'Arbeitsplatz öffnen',exact:true});await icon.dblclick();
  const computer=dialog('Arbeitsplatz');await computer.waitFor();await computer.getByRole('button',{name:'Festplatte öffnen',exact:true}).waitFor();
  assert.ok(await computer.getByRole('button',{name:'Papierkorb anzeigen',exact:true}).count());
  await page.screenshot({path:'/workspace/scratch/3284daed1955/desktop-review-arbeitsplatz.png'});result.screenshots.push('/workspace/scratch/3284daed1955/desktop-review-arbeitsplatz.png');
  await computer.getByRole('menuitem',{name:'Extras',exact:true}).click();await computer.getByRole('menuitem',{name:'Ordneroptionen …',exact:true}).click();
  const options=dialog('Ordneroptionen');await options.waitFor();assert.equal(await options.getByRole('tab',{name:'Suchen',exact:true}).count(),0);
  await page.screenshot({path:'/workspace/scratch/3284daed1955/desktop-review-ordneroptionen.png'});result.screenshots.push('/workspace/scratch/3284daed1955/desktop-review-ordneroptionen.png');
  assert.equal(await options.getByRole('radio').count(),6);assert.equal(await options.locator('.desktop-preferences-group__icon').count(),3);
  for(const text of ['Favoriten anzeigen','Alle Ordner anzeigen','Aktuellen Ordner automatisch erweitern','Standardwerte'])assert.ok(!(await options.textContent()).includes(text));
  await options.getByLabel('Öffnen durch Einfachklick',{exact:true}).check();await options.getByLabel('Jeden Ordner in einem eigenen Fenster öffnen',{exact:true}).check();await options.getByLabel('Backslash (\\)',{exact:true}).check();await options.getByRole('button',{name:'OK',exact:true}).click();
  await page.locator('.member-desktop-task[data-window-task="computer-1"]').click();await computer.getByRole('button',{name:'Festplatte öffnen',exact:true}).click();await dialog('Arbeitsplatz 2').waitFor();
  assert.equal(await computer.getByRole('button',{name:'Festplatte öffnen',exact:true}).count(),1);await dialog('Arbeitsplatz 2').getByRole('button',{name:'Meine Dokumente öffnen',exact:true}).click();await dialog('Arbeitsplatz 3').waitFor();
 })();
 await assertStep('Two windows can be resized, placed side by side and activated in front',async()=>{
  for(const title of ['Einstellungen','Arbeitsplatz 3','Arbeitsplatz 2']){const target=dialog(title);if(await target.count()){await page.locator('.member-desktop-task-list').getByRole('button',{name:title+' anzeigen',exact:true}).click();await target.getByRole('button',{name:title+' minimieren',exact:true}).click();}}
  const computer=dialog('Arbeitsplatz');await page.locator('.member-desktop-task[data-window-task="computer-1"]').click();
  const handle=computer.locator('[data-resize-direction="se"]');const before=await computer.boundingBox();await drag(handle,-300,-200);const after=await computer.boundingBox();assert.ok(after.width<before.width-150&&after.height<before.height-100);
  await startItem('Einstellungen');const settings=dialog('Einstellungen');await drag(settings.locator('[data-resize-direction="se"]'),-250,-150);const sr=await settings.boundingBox(),wr=await page.locator('.member-desktop-workspace').boundingBox();await drag(settings.locator('header'),wr.x+wr.width-sr.width-8-sr.x,after.y-sr.y);assert.ok((await settings.boundingBox()).x>=after.x+after.width-2);
  await computer.locator('header').click({position:{x:80,y:18}});assert.equal(await computer.getAttribute('class').then(v=>v.includes('is-active')),true);
  await settings.locator('header').click({position:{x:80,y:18}});assert.equal(await settings.getAttribute('class').then(v=>v.includes('is-active')),true);assert.ok(Number(await settings.evaluate(el=>el.style.zIndex))>Number(await computer.evaluate(el=>el.style.zIndex)));
 })();
 await assertStep('Store performs explicit real contract updates and personal installation through authenticated fixed routes',async()=>{
  await startItem('Store');const store=dialog('Store');await store.getByRole('button',{name:/^Aktualisierungen/}).click();await store.getByRole('button',{name:'Software aktualisieren',exact:true}).click();await store.getByText('Deine Programme sind aktuell.',{exact:true}).waitFor();
  await store.getByRole('button',{name:'Software installieren',exact:true}).click();await store.getByRole('button',{name:'Für mich installieren',exact:true}).click();await store.getByText('Das Programm wurde deiner Auswahl hinzugefügt.',{exact:true}).waitFor();
  const mutations=await page.evaluate(()=>window.fixtureCalls.filter(x=>x.method==='POST'));assert.equal(mutations.filter(x=>x.path.endsWith('/update')).length,1);assert.equal(mutations.filter(x=>x.path.endsWith('/install')).length,1);assert.ok(mutations.every(x=>x.headers.authorization==='Bearer fixture-owner-a'&&x.headers['idempotency-key']));
 })();
 await assertStep('Programme launches the installed application into the shared taskbar with verified Core viewer only',async()=>{
  await start().click();await menu().getByRole('button',{name:'Programme',exact:true}).click();const programs=page.locator('.member-desktop-program-menu');await programs.getByRole('button',{name:'Test-Mail',exact:true}).click();
  const program=dialog('Test-Mail');await program.waitFor();const frame=program.locator('iframe');await frame.waitFor();assert.match(await frame.getAttribute('src'),/^https:\/\/core\.fixture\/program-runtime\/sessions\/fixture-session\/vnc\.html\?/);assert.ok(!(await frame.getAttribute('src')).includes('fixture-owner-a'));
  const task=page.getByRole('button',{name:'Test-Mail anzeigen',exact:true});assert.equal(await page.locator('.member-desktop-task-list [data-program-task]').count(),1);
  await program.getByRole('button',{name:'Minimieren',exact:true}).click();assert.equal(await program.isVisible(),false);await task.click();assert.equal(await program.isVisible(),true);
  const before=await program.boundingBox();await drag(program.locator('[data-resize-direction="se"]'),-150,-100);assert.ok((await program.boundingBox()).width<before.width-80);
  await program.getByRole('button',{name:'Maximieren',exact:true}).click();assert.ok(Math.abs((await program.boundingBox()).width-(await page.locator('.member-desktop-workspace').boundingBox()).width)<=2);await program.getByRole('button',{name:'Wiederherstellen',exact:true}).click();
 })();
 await page.screenshot({path:path.join(out,'desktop-actual-core.png')});result.screenshots.push(path.join(out,'desktop-actual-core.png'));
 await assertStep('Owner changes clear windows, program viewers and local preferences from the previous member',async()=>{
  await page.evaluate(()=>window.fixtureSwitchOwner('owner-b'));await page.getByRole('button',{name:'Start',exact:true}).waitFor();assert.equal(await page.locator('.bonni-program-window').count(),0);assert.equal(await page.locator('.member-desktop-window').count(),0);
  assert.ok((await page.getByRole('toolbar',{name:'Startleiste',exact:true}).boundingBox()).height>=35);await startItem('Store');await dialog('Store').getByText('Test-Mail',{exact:true}).waitFor();
  await page.evaluate(()=>window.fixtureUpdateSupport=false);await dialog('Store').getByRole('button',{name:'Liste aktualisieren',exact:true}).click();await dialog('Store').getByRole('button',{name:/^Aktualisierungen/}).click();await dialog('Store').getByText('Softwareaktualisierungen sind für diese Programmverwaltung noch nicht verfügbar.',{exact:true}).waitFor();
 })();
 await assertStep('iPad portrait keeps folder options and the taskbar inside the viewport',async()=>{
  await page.setViewportSize({width:1024,height:1366});await page.evaluate(()=>window.fixtureRemount());await page.getByRole('main',{name:'Bonni Dashboard'}).waitFor();
  await page.getByRole('list',{name:'Desktop-Symbole',exact:true}).getByRole('button',{name:'Arbeitsplatz öffnen',exact:true}).dblclick();const computer=dialog('Arbeitsplatz');
  await computer.getByRole('menuitem',{name:'Extras',exact:true}).click();await computer.getByRole('menuitem',{name:'Ordneroptionen …',exact:true}).click();const options=dialog('Ordneroptionen');await options.waitFor();
  const r=await options.boundingBox(),taskbar=await page.getByRole('toolbar',{name:'Startleiste',exact:true}).boundingBox();assert.ok(r.y+r.height<=taskbar.y+1&&taskbar.y+taskbar.height<=1366);
  await page.screenshot({path:'/workspace/scratch/3284daed1955/desktop-review-ipad-ordneroptionen.png'});result.screenshots.push('/workspace/scratch/3284daed1955/desktop-review-ipad-ordneroptionen.png');
 })();
 assert.deepEqual(result.errors,[]);result.ok=true;
}catch(error){result.error=error.stack||String(error);await page.screenshot({path:path.join(out,'desktop-failure.png')}).catch(()=>{});result.screenshots.push(path.join(out,'desktop-failure.png'));process.exitCode=1;}
finally{await writeFile(path.join(out,'browser-review-results.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));await browser.close();await new Promise(resolve=>server.close(resolve));}
