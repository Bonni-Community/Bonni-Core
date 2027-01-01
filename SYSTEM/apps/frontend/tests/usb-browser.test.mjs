import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {createUsbWorkspaceBrowserApi,normalizeUsbListing,usbRelativePath,MAX_USB_UPLOAD_BYTES}from'../src/system/desktop/api/usbWorkspaceBrowserApi.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const ID='0c332885-63fa-4a14-8acd-6ee2b2805234',BASE='/api/system/explorer/workspace/usb-connections';
const connection=(extra={})=>({id:ID,name:'Server-USB',volumeId:'approved-volume',readOnly:false,revision:1,available:true,...extra});
const listing=(entries=[],extra={})=>({connection:connection(extra),path:'',entries,capabilities:{upload:true,rename:true,folderDelete:true}});
const entry=(name,type='file')=>({name,path:name,type,size:type==='file'?10:0,modifiedAt:null});
const prefs={folderMode:'same',openMode:'double',pathSeparator:'/',showFolderTree:true,iconSize:'small',locale:'de-DE'};
async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__usbRequest", "fetch"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External network is disabled in this isolated USB fixture."); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const directory = await mkdtemp(path.join(root, "node_modules/.usb-browser-"));
  const output = path.join(directory, "browser.mjs");
  await build({ stdin: { contents: `export {default as Archive} from './src/system/desktop/pages/MemberFileStoragePage.jsx';export {default as Usb} from './src/system/desktop/pages/MemberUsbStoragePage.jsx';export {default as Local} from './src/system/desktop/pages/MemberLocalFolderStoragePage.jsx';export {default as LocalForm} from './src/system/desktop/views/file-storage/MemberLocalFolderConnectionForm.jsx';`, resolveDir: root },
    outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "owned-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const apiRequest = (...args) => globalThis.__usbRequest(...args);", loader: "js" }));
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

test('USB browser validates server volume projections and relative paths without exposing a host mount path',async()=>{
 for(const path of['/mnt/server','../escape','x/../y','a\\b','a//b','bad\nname'])assert.throws(()=>usbRelativePath(path));assert.equal(usbRelativePath('ordinary [name] % #.txt'),'ordinary [name] % #.txt');
 const result=normalizeUsbListing(listing([entry('ordinary.txt'),entry('link','symlink')]),ID,'');assert.equal(result.entries[1].type,'symlink');assert.equal(JSON.stringify(result).includes('mount'),false);assert.equal(result.connection.volumeId,'approved-volume');assert.throws(()=>normalizeUsbListing({...listing(),connection:connection({id:'another-member'})},ID,''));assert.throws(()=>normalizeUsbListing(listing([{...entry('outside'),path:'../outside'}]),ID,''));
 let calls=0;const api=createUsbWorkspaceBrowserApi('fixture',{request:async()=>{calls++;return listing();}});await assert.rejects(api.entries(ID,'/host/path'));assert.throws(()=>api.remove(ID,'link','symlink'));assert.throws(()=>api.upload(ID,'huge',{arrayBuffer(){},size:MAX_USB_UPLOAD_BYTES+1}));assert.equal(calls,0);
});
test('USB content operations use only fixed Core routes and raw bytes, with no silent failover',async()=>{
 const calls=[],blob=new Blob(['fixture']);const api=createUsbWorkspaceBrowserApi('fixture',{request:async(route,options)=>{calls.push({route,options});return route.includes('/entries?')?listing():route.includes('/download?')?blob:{ok:true};}});await api.entries(ID);await api.download(ID,'file.txt');await api.upload(ID,'new.txt',blob);await api.mkdir(ID,'Empty');await api.rename(ID,'file.txt','renamed.txt');await api.remove(ID,'Empty','directory');
 assert.equal(calls[2].route,`${BASE}/${ID}/upload?path=new.txt`);assert.equal(calls[2].options.body,blob);assert.deepEqual(calls[4].options.body,{from:'file.txt',to:'renamed.txt'});assert.equal(calls[5].route,`${BASE}/${ID}/entry?kind=directory&path=Empty`);for(const call of calls){assert.equal(call.options.allowFailover,false);assert.equal(call.options.sensitive,true);assert.equal(call.options.cache,'no-store');}
});
test('Arbeitsplatz opens the real server USB provider and symlinks are visible but disabled',async()=>browser(async({Archive,host,render,pointer})=>{
 globalThis.__usbRequest=async(route)=>{if(route===BASE)return{connections:[connection()],volumes:[{id:'approved-volume',label:'USB am Server',readOnly:false,available:true}],configured:true};if(route==='/api/system/explorer/workspace/cloud-connections')return{connections:[],providers:[],capabilities:{folderDelete:false}};if(['/api/system/explorer/workspace/connections','/api/system/explorer/workspace/nextcloud-connections','/api/system/explorer/workspace/transfer-connections','/api/system/explorer/workspace/webdav-connections'].includes(route))return{connections:[],capabilities:{available:true}};if(route==='/api/system/explorer/workspace')return{accountId:'member-a',roots:[],shared:[]};if(route===`${BASE}/${ID}/entries?path=`)return listing([entry('server.txt'),entry('not-followed','symlink')]);throw Error('Unapproved fixture route '+route);};
 await render(Archive,{windowed:true,initialLocation:{computer:true}});await pointer(host.querySelector('button[aria-label="Server-USB öffnen"]'),'dblclick');assert.ok(host.querySelector('[data-usb-connection]'));assert.match(host.textContent,/server.txt/);assert.equal(host.querySelector('button[aria-label*="not-followed"]').disabled,true);assert.equal(host.textContent.includes('/mnt/'),false);
}));
test('USB failures preserve drafts, block further writes and abort obsolete owner reads',async()=>browser(async({Usb,host,render,pointer,menu,input,settle})=>{
 let mutation=0;const calls=[];globalThis.__usbRequest=async(route,options)=>{calls.push({route,options});if(route.includes('/entries?'))return listing();if(route.endsWith('/folders')){mutation++;throw{status:403,code:'USB_READ_ONLY'};}throw Error('Unapproved route');};await render(Usb);await menu('Datei','Neuer Ordner …');await input(host.querySelector('form input'),'Keep draft');await settle(()=>host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));assert.equal(host.querySelector('form input').value,'Keep draft');assert.equal(mutation,1);assert.match(host.textContent,/schreibgeschützt/);assert.equal([...host.querySelectorAll('form button')].find(x=>x.type==='submit').disabled,true);
 let resolve;globalThis.__usbRequest=(route,options)=>{calls.push({route,options});return new Promise(done=>{resolve=done;});};await render(Usb,{ownerKey:'scope-B',token:'owner-B'});const pending=calls.at(-1);await render(Usb,{ownerKey:'scope-C',token:'owner-C'});assert.equal(pending.options.signal.aborted,true);
}));
