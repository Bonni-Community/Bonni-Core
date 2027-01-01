// Real reusable desktop + archive Page/View, with an explicitly synthetic secure
// transport. This is a component integration fixture, not a Core backend/server
// or an installed-account test. No memberStoragePreview adapter is provided.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));
const workspace = path.resolve(project, '../..');
const centralFrontend = process.env.CORE_FRONTEND ? path.resolve(process.env.CORE_FRONTEND) : path.join(project, 'apps/frontend');
const central = Boolean(process.env.CORE_FRONTEND) || existsSync(path.join(centralFrontend, 'package.json'));
const frontend = central ? centralFrontend : path.join(project, 'apps/module/frontend');
const requireFrontend = createRequire(path.join(frontend, 'package.json'));
const { createServer } = await import(pathToFileURL(path.join(path.dirname(requireFrontend.resolve('vite/package.json')), 'dist/node/index.js')));
const engines = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || '/opt/codex/cua_node/lib/node_modules/playwright/index.mjs'));
const selected = (process.env.BROWSER_ENGINES || 'chromium').split(',').filter(Boolean);
const browserRoot = process.env.BROWSER_ROOT || '/workspace/scratch/3284daed1955/browsers';
const outputDirectory = process.env.DESKTOP_BROWSER_OUTPUT || path.join(workspace, 'dev38-browser');
const output = process.env.DESKTOP_BROWSER_RESULTS || path.join(outputDirectory, 'desktop-browser-results.json');
const fixture = await mkdtemp(path.join(frontend, '.dev38-desktop-'));
const fixtureName = path.basename(fixture);
const result = {
  ok: false,
  scope: central
    ? 'Authoritative Core desktop/archive components in a neutral host using the real Core apiClient and explicitly synthetic fetch responses. No preview adapter, production account, installed Core host, real backend or real OS drag-out is exercised.'
    : 'Real reusable desktop/archive components in a neutral host with explicitly synthetic authenticated transport data. No preview adapter, production account, installed Core host, real backend or real OS drag-out is exercised.',
  engines: [],
};
let server;

async function browserOptions(name) {
  if (name === 'chromium') return {
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || path.join(browserRoot, 'chrome159/chrome-headless-shell-linux64/chrome-headless-shell'),
    args: ['--no-sandbox'],
  };
  if (process.env.WEBKIT_PATH) return { headless: true, executablePath: process.env.WEBKIT_PATH };
  const dir = path.join(browserRoot, 'webkit-2227/minibrowser-wpe');
  const executablePath = path.join(dir, 'bin/MiniBrowser');
  await access(executablePath);
  return {
    headless: true, executablePath,
    env: { ...process.env,
      WEBKIT_EXEC_PATH: path.join(dir, 'bin'),
      WEBKIT_INJECTED_BUNDLE_PATH: path.join(dir, 'lib'),
      WEBKIT_INSPECTOR_RESOURCES_PATH: path.join(dir, 'share'),
      LD_LIBRARY_PATH: [path.join(dir, 'lib'), path.join(dir, 'sys/lib'), path.join(browserRoot, 'webkit-libs/usr/lib/x86_64-linux-gnu'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
    },
  };
}

try {
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(path.join(fixture, 'index.html'), `<!doctype html><html lang="de"><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden}.fixture-neutral-host{height:100dvh;padding:12px;box-sizing:border-box;display:flex;flex-direction:column;background:#070707}.fixture-neutral-host>.member-desktop-page{flex:1;min-height:0}</style></head><body><div id="root"></div><script type="module" src="/${fixtureName}/fixture.jsx"></script></body></html>`);
  let fixtureSource = String.raw`
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import '/src/styles.css';
import GlobalLayout from '/src/stueberlapp/Global/visuell/layout/GlobalLayout.jsx';
import Desktop from '/src/stueberlapp/WorkSpace/Member/WorkArea/member/pages/MemberDesktopPage.jsx';
import {configureBonniRequestTransport} from '/src/system/api/apiClient.js';

// Test-only document values. Only the existing secure request-transport seam is
// replaced; the production archive Page, View, menus and desktop are rendered.
window.fixtureCalls=[];
window.fixtureCentralMode=false;
window.fixtureOpenedApps=[];
window.fixtureSubmissionCalls=[];
window.fixturePendingSubmissions=[];
window.fixtureResolveSubmission=response=>window.fixturePendingSubmissions.shift()?.(response);
window.fixtureAccount='owner-a';
window.fixtureHoldUploads=false;
window.fixturePendingUploads=[];
window.fixtureReleaseUploads=()=>{for(const pending of window.fixturePendingUploads.splice(0))pending();};
const base='/api/system/explorer/workspace';
const rw={id:'personal',name:'Eigene Unterlagen',kind:'PERSONAL',permissions:{read:true,list:true,write:true},readOnly:false};
const ro={id:'provided',name:'Bereitgestellte Dokumente',kind:'DOCUMENTS',permissions:{read:true,list:true,write:false},readOnly:true};
const purchases={id:'purchases',name:'Einkäufe',permissions:{read:true,list:true,write:true},readOnly:false};
const appFolder={id:'app-files',name:'Vereinsunterlagen',kind:'APP',permissions:{read:true,list:true,write:false},readOnly:true};
const file=(id,name,folder=rw)=>({id,type:'file',displayName:name,downloadName:name+'.txt',originalName:name+'.txt',storageName:'synthetic-2026-Q4-'+id,sizeBytes:52,mimeType:'text/plain',canRename:!folder.readOnly,encrypted:true,folder});
const personalFile=file('personal-file','Eigener Beleg');
const providedFile=file('provided-file','Bereitgestelltes Dokument',ro);
const purchaseFile=file('purchase-file','Kassenbon',purchases);
const folders={personal:rw,provided:ro,purchases,'app-files':appFolder};
const listings={personal:{entries:[purchases],files:[personalFile]},provided:{entries:[],files:[providedFile]},purchases:{entries:[],files:[purchaseFile]},'app-files':{entries:[],files:[]}};
const contents={'personal-file':'Synthetic personal archive document.','provided-file':'Synthetic provided archive document.','purchase-file':'Synthetic purchase archive document.'};
const ok=payload=>({ok:true,status:200,payload});
const forbidden=message=>({ok:false,status:403,payload:{message}});
window.fixtureInspect=()=>structuredClone({folders,listings});
configureBonniRequestTransport(async request=>{
  const {path,method='GET',body,headers={}}=request;
  window.fixtureCalls.push({path,method,body:body instanceof Blob?{blob:true,size:body.size,type:body.type}:body,headers});
  if(path==='/api/system/modules/packages'&&method==='GET')return ok({packages:[]});
  if(path==='/api/apps/kontorapp/me/expense-submissions'&&method==='GET')return {ok:false,status:404,payload:{message:'Synthetic fixture: Kontor not installed'}};
  if(path===base&&method==='GET')return ok({accountId:window.fixtureAccount,roots:[rw,ro,appFolder],shared:[]});
  if(path.startsWith(base+'/search?')&&method==='GET')return ok({folders:[purchases],files:[personalFile,providedFile]});
  let match=path.match(new RegExp('/folders/([^/]+)$'));
  if(match&&method==='GET'){
    const id=decodeURIComponent(match[1]);
    if(!folders[id])return {ok:false,status:404,payload:{message:'Synthetic fixture: unknown folder'}};
    return ok(structuredClone({folder:folders[id],...listings[id]}));
  }
  if(path===base+'/folders'&&method==='POST'){
    const parent=folders[body.parentId];
    if(!parent?.permissions.write||parent.readOnly)return forbidden('Synthetic fixture: create denied');
    const created={id:'created-'+Object.keys(folders).length,name:body.name,permissions:{read:true,list:true,write:true},readOnly:false};
    folders[created.id]=created;listings[created.id]={entries:[],files:[]};listings[parent.id].entries.push(created);
    return ok({folder:created});
  }
  match=path.match(new RegExp('/folders/([^/]+)/files$'));
  if(match&&method==='POST'){
    const parent=folders[decodeURIComponent(match[1])];
    if(!parent||parent.readOnly||!parent.permissions.write)return forbidden('Synthetic fixture: upload denied');
    if(window.fixtureHoldUploads)await new Promise(resolve=>window.fixturePendingUploads.push(resolve));
    const id='uploaded-'+Object.values(listings).reduce((n,entry)=>n+entry.files.length,0);
    const name=decodeURIComponent(headers['X-Archive-Display-Name']||'Synthetic upload');
    const uploaded={...file(id,name,parent),originalName:decodeURIComponent(headers['X-Archive-Original-Name']||'upload.txt'),mimeType:body.type,sizeBytes:body.size};
    contents[id]=await body.text();listings[parent.id].files.push(uploaded);
    return ok({file:uploaded});
  }
  match=path.match(new RegExp('/files/([^/]+)$'));
  if(match&&method==='PATCH'){
    const found=Object.values(listings).flatMap(entry=>entry.files).find(file=>file.id===decodeURIComponent(match[1]));
    if(!found?.canRename)return forbidden('Synthetic fixture: rename denied');
    found.displayName=body.displayName;return ok({file:found});
  }
  match=path.match(new RegExp('/files/([^/]+)/download$'));
  if(match&&method==='GET'){
    const id=decodeURIComponent(match[1]);
    if(!Object.hasOwn(contents,id))return forbidden('Synthetic fixture: download denied');
    return ok(new Blob([contents[id]],{type:'text/plain'}));
  }
  throw new Error('Unapproved synthetic fixture request: '+method+' '+path);
});
function Fixture(){
  const [account,setAccount]=useState('owner-a'),[revision,setRevision]=useState(0);
  window.fixtureSetAccount=value=>{window.fixtureAccount=value;setAccount(value);};
  window.fixtureRemount=()=>setRevision(value=>value+1);
  useEffect(()=>{window.fixtureRenderedAccount=account;window.fixtureRenderedRevision=revision;},[account,revision]);
  // No Stüberl permission or installation is required by this neutral host.
  const user={id:account,accountId:account,displayName:'Testmitglied',permissionKeys:[]};
  // Explicit synthetic host registry entries, not claims about installed apps.
  const shell={desktopApplications:[
    {id:'kontorapp',title:'KontorApp',documentTarget:'kontor',onOpen:()=>window.fixtureOpenedApps.push('kontorapp')},
    {id:'worksapp',title:'WorksApp',onOpen:()=>window.fixtureOpenedApps.push('worksapp')},
    {id:'unavailable',title:'Nicht freigegeben',available:false,onOpen:()=>window.fixtureOpenedApps.push('unavailable')},
  ],desktopDocumentProvider:{
    loadTargets:async()=>[
      {id:'kontor',label:'KontorApp',available:true},
      {id:'stueberl',label:'StüberlApp',available:false},
    ],
    submitDocument:async(file,target,payload)=>{
      window.fixtureSubmissionCalls.push(structuredClone({fileId:file.id,target,payload}));
      return await new Promise(resolve=>window.fixturePendingSubmissions.push(resolve));
    },
  }};
  return <GlobalLayout><main className="fixture-neutral-host" data-fixture-synthetic="true"><Desktop key={revision} token={'synthetic-'+account} user={user} shell={shell}/></main></GlobalLayout>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
  if (central) {
    fixtureSource = fixtureSource
      .replace('window.fixtureCentralMode=false;', 'window.fixtureCentralMode=true;')
      .replace("import '/src/styles.css';", "import '/src/system/auth/AppShell.css';")
      .replace("import GlobalLayout from '/src/stueberlapp/Global/visuell/layout/GlobalLayout.jsx';", 'const GlobalLayout=({children})=><>{children}</>;')
      .replace("import Desktop from '/src/stueberlapp/WorkSpace/Member/WorkArea/member/pages/MemberDesktopPage.jsx';", "import Desktop from '/src/system/desktop/pages/MemberDesktopPage.jsx';")
      .replace("import {configureBonniRequestTransport} from '/src/system/api/apiClient.js';", String.raw`
// Test-only fetch boundary. Core's real apiClient builds authenticated requests
// and parses actual Response objects, including responseType:'blob'. No API
// implementation is aliased and no response is sent to a real server.
function configureBonniRequestTransport(transport){
  const nativeFetch=window.fetch.bind(window);
  window.fetch=async(input,init={})=>{
    const url=new URL(typeof input==='string'?input:input.url,location.href);
    if(!url.pathname.startsWith('/api/'))return nativeFetch(input,init);
    const headers=Object.fromEntries(new Headers(init.headers||{}));
    // Keep archive header case for the shared synthetic transport implementation.
    for(const name of ['X-Archive-Original-Name','X-Archive-Display-Name','X-Archive-Content-Type']){
      const value=new Headers(init.headers||{}).get(name);if(value!==null)headers[name]=value;
    }
    let body=init.body;
    if(typeof body==='string'&&/application\/json/i.test(headers['content-type']||''))body=JSON.parse(body);
    const response=await transport({path:url.pathname+url.search,method:init.method||'GET',body,headers,signal:init.signal});
    const payload=response.payload;
    return new Response(payload instanceof Blob?payload:JSON.stringify(payload),{status:response.status||200,
      headers:{'Content-Type':payload instanceof Blob?payload.type||'application/octet-stream':'application/json'}});
  };
}
`);
  }
  await writeFile(path.join(fixture, 'fixture.jsx'), fixtureSource);
  if (central) {
    const hostSource = fixtureSource
      .replace("import Desktop from '/src/system/desktop/pages/MemberDesktopPage.jsx';", "import Desktop from '/src/system/desktop/BonniDesktopPage.jsx';")
      .replace('<main className="fixture-neutral-host" data-fixture-synthetic="true">', '')
      .replace('</main></GlobalLayout>', '</GlobalLayout>');
    await writeFile(path.join(fixture, 'host.jsx'), hostSource);
    await writeFile(path.join(fixture, 'host.html'), `<!doctype html><html lang="de"><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden}body{font-family:Arial,sans-serif}</style></head><body><div id="root"></div><script type="module" src="/${fixtureName}/host.jsx"></script></body></html>`);
  }
  server = await createServer({ root: frontend, configFile: path.join(frontend, 'vite.config.js'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, cors: true, fs: { allow: [frontend, path.resolve(frontend, '../storage')] } } });
  await server.listen();
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  for (const name of selected) {
    const entry = { engine: name, ok: false, assertions: [] };
    result.engines.push(entry);
    let browser;
    try {
      browser = await engines[name].launch(await browserOptions(name));
      entry.version = browser.version();
      const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, acceptDownloads: true });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      entry.pageErrors = errors;
      const open = async () => {
        await page.goto(base + '/' + fixtureName + '/index.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.getByRole('button', { name: 'Computer öffnen', exact: true }).waitFor();
        return page;
      };
      const target = await open();
      const verification = await import(process.env.DESKTOP_BROWSER_ASSERTIONS || './desktop-browser-assertions.mjs');
      await verification.run({ assert, page, target, context, entry, open, engine: name, outputDirectory, readFile });
      if (central) {
        // Actual Core wrapper, real module-registry/API clients and an empty
        // synthetic installed-app registry: the desktop remains independent.
        await page.goto(base + '/' + fixtureName + '/host.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.getByRole('main', { name: 'Bonni Dashboard', exact: true }).waitFor();
        await page.getByRole('list', { name: 'Desktop-Symbole', exact: true }).getByRole('button', { name: 'Computer öffnen', exact: true }).click();
        const computer = page.getByRole('dialog', { name: 'Computer', exact: true });
        const content = computer.locator('.member-file-storage__content');
        await content.getByRole('button', { name: 'Meine Dokumente öffnen', exact: true }).waitFor();
        assert.equal(await content.getByRole('button', { name: 'Festplatte öffnen', exact: true }).count(), 1);
        assert.equal(await content.getByRole('button', { name: 'Meine Dokumente öffnen', exact: true }).count(), 1);
        await page.waitForFunction(() => window.fixtureCalls.some(call => call.path === '/api/system/modules/packages'));
        assert.equal(await page.locator('.member-storage-preview').count(), 0);
        assert(!(await page.evaluate(() => window.fixtureCalls)).some(call => /^\/api\/apps\/stueberlapp\//.test(call.path)), 'An actual Core wrapper works with no installed Stüberl app');
        await page.mouse.move(1330, 800);
        const screenshot = path.join(outputDirectory, 'bonni-core-dashboard-' + name + '.png');
        await page.screenshot({ path: screenshot });
        entry.screenshots.push({ file: screenshot, scope: 'Actual BonniDesktopPage wrapper, actual registry/API clients, empty synthetic app registry and synthetic authorized archive data' });
        entry.assertions.push({ name: 'Actual Core wrapper loads the registry and opens Computer/documents without any installed Stüberl app' });
      }
      assert.deepEqual(errors, [], 'No uncaught errors from real desktop/archive components');
      entry.ok = true;
    } catch (error) {
      entry.error = error.stack || String(error);
      process.exitCode = 1;
    } finally { await browser?.close(); }
  }
  result.ok = result.engines.length > 0 && result.engines.every(entry => entry.ok);
} catch (error) {
  result.error = error.stack || String(error);
  process.exitCode = 1;
} finally {
  await server?.close();
  await rm(fixture, { recursive: true, force: true });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
}
process.exit(process.exitCode || (result.ok ? 0 : 1));
