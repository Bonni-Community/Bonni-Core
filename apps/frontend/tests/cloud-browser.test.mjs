import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCloudWorkspaceBrowserApi, MAX_CLOUD_UPLOAD_BYTES, normalizeCloudListing, cloudEntryPath, cloudRelativePath } from "../src/system/desktop/api/cloudWorkspaceBrowserApi.js";
const root=fileURLToPath(new URL('../',import.meta.url));
const ID='0c332885-63fa-4a14-8acd-6ee2b2805234', BASE='/api/system/explorer/workspace/cloud-connections';
const item=id=>'i~'+Buffer.from(id).toString('base64url');
const FOLDER=item('opaque-folder-id'), FILE=item('opaque-file-id'),OTHER=item('opaque-different-file-id');
const connection=(extra={})=>({id:ID,name:'Meine Cloud',provider:'google',folder:'',readOnly:false,revision:1,connected:true,reconnectRequired:false,...extra});
const entry=(name,path,type='file',extra={})=>({name,path,type,size:type==='file'?123:0,modifiedAt:null,...extra});
const listing=(entries=[],path='',extra={})=>({connection:connection(extra),path,entries,trail:path?[{name:'Fotos',path:FOLDER}]:[],capabilities:{folderDelete:false}});
const prefs={folderMode:'same',openMode:'double',pathSeparator:'/',showFolderTree:true,iconSize:'small',locale:'de-DE'};
async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__cloudRequest", "fetch"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External network is disabled in this isolated CLOUD fixture."); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const directory = await mkdtemp(path.join(root, "node_modules/.cloud-browser-"));
  const output = path.join(directory, "browser.mjs");
  await build({ stdin: { contents: `export {default as Archive} from './src/system/desktop/pages/MemberFileStoragePage.jsx';export {default as Cloud} from './src/system/desktop/pages/MemberCloudStoragePage.jsx';export {default as Local} from './src/system/desktop/pages/MemberLocalFolderStoragePage.jsx';export {default as LocalForm} from './src/system/desktop/views/file-storage/MemberLocalFolderConnectionForm.jsx';`, resolveDir: root },
    outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "owned-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const apiRequest = (...args) => globalThis.__cloudRequest(...args);", loader: "js" }));
    } }] });
  const components = await import(pathToFileURL(output).href);
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const settle = fn => act(async () => { await fn?.(); await Promise.resolve(); await Promise.resolve(); });
  const render = (View, props) => settle(() => mount.render(React.createElement(View, { token: "owner-a", ownerKey: "scope-a", user: { accountId: "member-a" }, desktopPreferences: prefs, connectionId: ID, ...props })));
  const pointer = (node, type = "click", extra = {}) => settle(() => { assert.ok(node, `Missing ${type} target`); node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, detail: type === "dblclick" ? 2 : 1, ...extra })); });
  const menu = async (label, item) => {
    await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === label));
    await pointer([...host.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')].find(node => node.textContent.replace(/^[✓\s]+/u, "") === item));
  };
  const input = (node, value) => settle(() => {
    const previous = node.value;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(node, value);
    node._valueTracker?.setValue(previous);
    node.dispatchEvent(new window.Event("input", { bubbles: true })); node.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  try { return await work({ window, host, React, act, ...components, render, settle, pointer, menu, input }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(directory, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test('cloud paths separate opaque IDs from new UTF-8 names, preserve duplicate names and reject malformed paths',async()=>{
 assert.equal(cloudEntryPath(FOLDER,'Sommer 100% #1.jpg'),FOLDER+'/n~'+Buffer.from('Sommer 100% #1.jpg').toString('base64url'));
 for(const path of['Fotos','../escape','/absolute',FOLDER+'//'+FILE,'n~'+Buffer.from('new').toString('base64url'),'i~_w','i~'+Buffer.from('bad\nID').toString('base64url')])assert.throws(()=>cloudRelativePath(path));
 const result=normalizeCloudListing(listing([entry('gleicher Name.txt',FILE),entry('gleicher Name.txt',OTHER)]),ID,'');assert.equal(result.entries.length,2);assert.notEqual(result.entries[0].path,result.entries[1].path);
 assert.throws(()=>normalizeCloudListing(listing([entry('same',FILE),entry('same',FILE)]),ID,''));assert.throws(()=>normalizeCloudListing({...listing(),connection:connection({accessToken:'must-not-exist'})},ID,''));assert.throws(()=>normalizeCloudListing({...listing([],FOLDER),trail:[null]},ID,FOLDER));
 let calls=0;const api=createCloudWorkspaceBrowserApi('fixture',{request:async()=>{calls++;return listing();}});await assert.rejects(api.entries(ID,'friendly/folder'));assert.throws(()=>api.mkdir(ID,FILE));assert.throws(()=>api.remove(ID,FOLDER,'directory'));assert.equal(calls,0);
});
test('cloud fixed routes use opaque source IDs and explicit name targets, raw bounded bytes and no failover',async()=>{
 const calls=[],blob=new Blob(['fixture']);const api=createCloudWorkspaceBrowserApi('fixture',{request:async(route,options)=>{calls.push({route,options});return route.includes('/entries?')?listing():route.includes('/download?')?blob:{ok:true};}});
 const target=cloudEntryPath('', 'neu.txt');await api.entries(ID);await api.download(ID,FILE);await api.upload(ID,target,blob);await api.mkdir(ID,cloudEntryPath('','Ordner'));await api.rename(ID,FILE,target);await api.remove(ID,FILE,'file');
 assert.equal(calls[2].route,`${BASE}/${ID}/upload?path=${encodeURIComponent(target)}`);assert.deepEqual(calls[4].options.body,{from:FILE,to:target});assert.equal(calls[2].options.body,blob);for(const call of calls){assert.equal(call.options.allowFailover,false);assert.equal(call.options.sensitive,true);assert.equal(call.options.cache,'no-store');}
 assert.throws(()=>api.upload(ID,target,{arrayBuffer(){},size:MAX_CLOUD_UPLOAD_BYTES+1}));assert.throws(()=>api.remove(ID,FOLDER,'directory'));assert.equal(calls.length,6);
});
test('cloud browser presents friendly breadcrumbs and duplicate items without displaying opaque provider IDs',async()=>browser(async({Cloud,host,render,pointer,menu})=>{
 globalThis.__cloudRequest=async(route)=>{if(route===`${BASE}/${ID}/entries?path=`)return listing([entry('Fotos',FOLDER,'directory'),entry('gleich.txt',FILE),entry('gleich.txt',OTHER),entry('Nicht unterstützt',item('unsupported'),'file',{unsupported:true})]);if(route===`${BASE}/${ID}/entries?path=${encodeURIComponent(FOLDER)}`)return listing([entry('Sommer.jpg',FOLDER+'/'+FILE)],FOLDER);throw Error('Unapproved fixture route '+route);};
 await render(Cloud);assert.equal(host.querySelectorAll('button[aria-label="gleich.txt herunterladen"]').length,2);assert.equal(host.textContent.includes(FILE),false);const unsupported=host.querySelector('button[aria-label*="Nicht unterstützt"]');assert.equal(unsupported.disabled,true);
 await pointer(host.querySelector('button[aria-label="Fotos öffnen"]'),'dblclick');assert.match(host.querySelector('[aria-label="Netzwerkpfad"]').textContent,/Meine Cloud.*Fotos/);assert.equal(host.textContent.includes(FOLDER),false);await menu('Datei','Neues Fenster');
}));
test('cloud saved drives open actual cloud storage and account changes abort pending reads',async()=>browser(async({Archive,Cloud,host,render,settle,pointer})=>{
 const pending=[],calls=[];globalThis.__cloudRequest=async(route,options)=>{calls.push({route,options});if(route===BASE)return{connections:[connection()],providers:[],capabilities:{folderDelete:false}};if(['/api/system/explorer/workspace/connections','/api/system/explorer/workspace/nextcloud-connections','/api/system/explorer/workspace/transfer-connections','/api/system/explorer/workspace/webdav-connections','/api/system/explorer/workspace/usb-connections'].includes(route))return{connections:[],capabilities:{available:true}};if(route==='/api/system/explorer/workspace')return{accountId:'member-a',roots:[],shared:[]};if(route.includes('/entries?'))return new Promise(resolve=>pending.push({resolve,signal:options.signal}));throw Error('Unapproved fixture '+route);};
 await render(Archive,{windowed:true,initialLocation:{computer:true}});await pointer(host.querySelector('button[aria-label="Meine Cloud öffnen"]'),'dblclick');assert.ok(host.querySelector('[data-cloud-connection]'));assert.equal(pending.length,1);await render(Cloud,{token:'owner-b',ownerKey:'scope-b'});assert.equal(pending[0].signal.aborted,true);await settle(()=>pending[0].resolve(listing([entry('Previous owner secret',FILE)])));assert.equal(host.textContent.includes('Previous owner secret'),false);await settle(()=>pending[1].resolve(listing([entry('Current file',FILE)])));assert.match(host.textContent,/Current file/);
}));
test('unsupported iCloud picker offers actionable import without creating a fake live connection',async()=>browser(async({LocalForm,host,render,pointer})=>{
 let imports=0,connected=0;await render(LocalForm,{kind:'icloud',sessionKey:'owner-a',onImport:()=>imports++,onConnected:()=>connected++});assert.match(host.textContent,/iCloud-Ordner/);assert.equal(host.querySelector('button')?.textContent,'Dateien in Bonni hochladen');await pointer(host.querySelector('button'));assert.equal(imports,1);assert.equal(connected,0);assert.equal(host.querySelector('input[type="password"]'),null);
}));

test('unsupported iCloud import opens the existing authorized Bonni upload flow rather than a pretend drive',async()=>browser(async({Archive,host,window,render,pointer,menu})=>{
 const personal={id:'personal-root',name:'Persönlich',kind:'PERSONAL',readOnly:false,permissions:{read:true,write:true}};
 globalThis.__cloudRequest=async(route)=>{if(route===BASE)return{connections:[],providers:[],capabilities:{folderDelete:false}};if(route==='/api/system/explorer/workspace/usb-connections')return{connections:[],volumes:[],configured:false};if(['/api/system/explorer/workspace/connections','/api/system/explorer/workspace/nextcloud-connections','/api/system/explorer/workspace/transfer-connections','/api/system/explorer/workspace/webdav-connections'].includes(route))return{connections:[],capabilities:{available:true}};if(route==='/api/system/explorer/workspace')return{accountId:'member-a',roots:[personal],shared:[]};if(route==='/api/system/explorer/workspace/folders/personal-root')return{folder:personal,entries:[],files:[]};throw Error('Unapproved fixture route '+route);};
 await render(Archive,{windowed:true,initialLocation:{computer:true}});await menu('Extras','Verbinden');await pointer([...window.document.querySelectorAll('[role="tab"]')].find(x=>x.textContent==='Neue Verbindungen'));await pointer([...window.document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='iCloud Folder'));await pointer([...window.document.querySelectorAll('button')].find(x=>x.textContent==='Dateien in Bonni hochladen'));assert.ok(host.querySelector('form.member-file-storage-upload'));assert.equal(host.querySelector('[data-local-connection]'),null);assert.match(host.textContent,/Meine Dokumente/);
}));

test('cloud UI writes use distinct name targets and a failed mutation keeps the draft with writes blocked',async()=>browser(async({Cloud,host,render,pointer,menu,input,settle,window})=>{
 const writes=[];let name='Original.txt',failRename=false;
 globalThis.__cloudRequest=async(route,options)=>{if(route.includes('/entries?'))return listing([entry(name,FILE),entry('Fotos',FOLDER,'directory')]);writes.push({route,options});if(route.endsWith('/rename')){if(failRename)throw{status:412};name='Neu.txt';}return{ok:true};};
 await render(Cloud);await pointer(host.querySelector('button[aria-label="Original.txt herunterladen"]'));await menu('Bearbeiten','Umbenennen …');await input(host.querySelector('form input'),'Neu.txt');await settle(()=>host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));assert.deepEqual(writes[0].options.body,{from:FILE,to:cloudEntryPath('','Neu.txt')});assert.ok(host.querySelector('button[aria-label="Neu.txt herunterladen"]'));
 await pointer(host.querySelector('button[aria-label="Fotos öffnen"]'),'contextmenu',{clientX:40,clientY:40});assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(x=>x.textContent==='Löschen …').disabled,true);await pointer(host.querySelector('button[aria-label="Neu.txt herunterladen"]'));await menu('Bearbeiten','Umbenennen …');await input(host.querySelector('form input'),'Keep draft.txt');failRename=true;await settle(()=>host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));assert.equal(host.querySelector('form input').value,'Keep draft.txt');assert.equal(host.querySelector('form button[type="submit"]').disabled,true);assert.match(host.textContent,/inzwischen geändert/);assert.equal(writes.length,2);
}));
