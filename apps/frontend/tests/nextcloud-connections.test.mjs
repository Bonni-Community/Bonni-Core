import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createNextcloudConnectionsApi, normalizeNextcloudConnection, nextcloudAutomaticDavUrl, nextcloudConnectionConfig, nextcloudConnectionError } from "../src/system/desktop/api/nextcloudConnectionsApi.js";
const root=fileURLToPath(new URL("../",import.meta.url));
const base="/api/system/explorer/workspace/nextcloud-connections";
const id="00112233-4455-6677-8899-aabbccddeeff";
const server="https://cloud.fixture.invalid/nextcloud";
const dav=server+"/remote.php/dav/files/fixture-member/";
const customDav=server+"/custom-dav/fixture-member/";
const config=extra=>({name:"Test-Nextcloud",server,username:"fixture-member",password:"fixture-only-app-password",mode:"auto",webdavUrl:"",folder:"",readOnly:false,...extra});
const publicConnection=extra=>{const{password,...fields}=config();return{...fields,webdavUrl:dav,id,revision:1,hasPassword:true,credentialsConfigured:true,createdAt:"2026-12-19T10:00:00Z",updatedAt:"2026-12-19T10:00:00Z",checkedAt:"2026-12-19T10:00:00Z",...extra};};
const checked={ok:true,checkedAt:"2026-12-19T10:00:00Z"};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const button=(host,text)=>[...host.querySelectorAll("button")].find(node=>node.textContent===text);
function fixture(handler){const calls=[];return{calls,request:async(route,options)=>{calls.push({route,options});return handler(route,options);}};}

async function browser(work) {
  const window=new Window({url:"https://core.fixture/dashboard"});
  const names=["window","document","navigator","HTMLElement","Node","Event","IS_REACT_ACT_ENVIRONMENT","__nextcloudRequest"];
  const saved=new Map(names.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of names.slice(0,6))Object.defineProperty(globalThis,key,{value:key==="window"?window:window[key],configurable:true});
  globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const React=await import("react"),{act}=React,{createRoot}=await import("react-dom/client");
  const temp=await mkdtemp(path.join(root,"node_modules/.nextcloud-form-")),output=path.join(temp,"view.mjs");
  const host=document.createElement("div");document.body.append(host);const mount=createRoot(host);
  async function component(entry="MemberNextcloudConnectionForm.jsx"){
    await build({entryPoints:[path.join(root,"src/system/desktop/views/file-storage",entry)],outfile:output,bundle:true,format:"esm",platform:"node",jsx:"automatic",external:["react","react-dom"],loader:{".css":"empty"},plugins:[{name:"nextcloud-api-fixture",setup(plugin){plugin.onResolve({filter:/apiClient\.js$/},()=>({path:"api",namespace:"fixture"}));plugin.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export const apiRequest=(...args)=>globalThis.__nextcloudRequest(...args);",loader:"js"}));}}]});
    return(await import(pathToFileURL(output).href)).default;
  }
  const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
  const render=(View,props)=>act(async()=>{mount.render(React.createElement(View,props));await flush();});
  const click=node=>act(async()=>{assert.ok(node);node.click();await flush();});
  const input=async(name,value)=>act(async()=>{const node=document.querySelector(`[name="${name}"]`);assert.ok(node);const proto=node.tagName==="SELECT"?window.HTMLSelectElement.prototype:window.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(node,value);node.dispatchEvent(new window.Event(node.tagName==="SELECT"?"change":"input",{bubbles:true}));await flush();});
  const fill=async()=>{for(const[name,value]of[["nextcloud-name","Test-Nextcloud"],["nextcloud-server","https://cloud.fixture.invalid/nextcloud"],["nextcloud-username","fixture-member"],["nextcloud-password","fixture-only-app-password"]])await input(name,value);};
  try{return await work({window,host,React,act,component,render,click,input,fill,flush,unmount:()=>act(()=>mount.unmount())});}
  finally{await act(()=>mount.unmount());await window.happyDOM.cancelAsync();await window.happyDOM.close();await rm(temp,{recursive:true,force:true});for(const key of names){const descriptor=saved.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}}
}


test("Nextcloud config preserves explicit HTTPS endpoints across modes and rejects credential URLs or other origins",()=>{
  const value=nextcloudConnectionConfig(config({mode:"auto",webdavUrl:customDav,folder:"Belege/2026",accountId:"forged",token:"forged"}));
  assert.equal(value.webdavUrl,customDav);assert.equal(value.folder,"Belege/2026");assert.equal(Object.hasOwn(value,"accountId"),false);assert.equal(Object.hasOwn(value,"token"),false);
  assert.equal(nextcloudConnectionConfig(config()).webdavUrl,"");assert.equal(nextcloudConnectionConfig(config({mode:"manual",webdavUrl:customDav})).webdavUrl,customDav);
  assert.deepEqual(nextcloudConnectionConfig({name:"Neuer Name"},{patch:true}),{name:"Neuer Name"});
  assert.equal(nextcloudConnectionConfig(config({username:" user ",folder:" Ordner "})).username," user ");assert.equal(nextcloudConnectionConfig(config({folder:" Ordner "})).folder," Ordner ");
  for(const extra of[{server:"http://cloud.fixture.invalid"},{server:"https://user:password@cloud.fixture.invalid"},{server:server+"?token=x"},{server:server+"#fragment"},{webdavUrl:"https://other.fixture.invalid/dav/"},{mode:"manual",webdavUrl:""},{username:"bad:name"},{password:""},{name:"x".repeat(101)}])assert.throws(()=>nextcloudConnectionConfig(config(extra)));
  for(const folder of["/absolute","ends/","a//b","../parent","a\\b","%252e%252e","%252f","%00"] )assert.throws(()=>nextcloudConnectionConfig(config({folder})));
});

test("public connection and list normalization reject secret-bearing and incomplete records",async()=>{
  const value=normalizeNextcloudConnection({...publicConnection(),ignored:"unknown"});assert.equal(Object.hasOwn(value,"ignored"),false);
  for(const extra of[{password:"unexpected-fixture-secret"},{credentials:{}},{ciphertext:"hidden"},{id:"../bad"},{revision:0},{hasPassword:false},{server:"http://cloud.fixture.invalid"},{webdavUrl:"https://other.fixture.invalid/dav/"},{name:""}])assert.throws(()=>normalizeNextcloudConnection(publicConnection(extra)));
  const{request}=fixture(()=>({connections:[publicConnection()],capabilities:{available:true,client:"nextcloud-webdav",version:null}}));
  const result=await createNextcloudConnectionsApi("fixture-token",{request}).list();assert.equal(result.items.length,1);assert.equal(result.connections,result.items);assert.equal(result.capabilities.available,true);
  await assert.rejects(createNextcloudConnectionsApi("fixture-token",{request:async()=>({connections:[publicConnection(),publicConnection()],capabilities:{available:true}})}).list());
});

test("Nextcloud credential requests use only fixed sensitive Core routes with no failover and revision checks",async()=>{
  const{calls,request}=fixture((route,options)=>options.method==="DELETE"?{ok:true}:route.endsWith("/test")?checked:{connection:publicConnection()});
  const api=createNextcloudConnectionsApi("fixture-core-token",{request});await api.test(config());await api.create(config());await api.update(id,{name:"Name"},{revision:3});await api.testSaved(id);await api.remove(id,{revision:4});
  assert.deepEqual(calls.map(x=>[x.route,x.options.method]),[[base+"/test","POST"],[base,"POST"],[base+"/"+id,"PATCH"],[base+"/"+id+"/test","POST"],[base+"/"+id,"DELETE"]]);
  for(const{options}of calls){assert.equal(options.token,"fixture-core-token");assert.equal(options.allowFailover,false);assert.equal(options.sensitive,true);assert.equal(options.cache,"no-store");assert.equal(options.credentials,"same-origin");assert.ok(options.signal instanceof AbortSignal);}
  assert.deepEqual(calls[2].options.headers,{"If-Match":'"3"'});assert.deepEqual(calls[4].options.headers,{"If-Match":'"4"'});assert.equal(Object.hasOwn(calls[2].options.body,"password"),false);assert.deepEqual(calls[3].options.body,{});
});

test("invalid identifiers, missing authentication and pre-aborted requests do not reach the API",async()=>{
  const{calls,request}=fixture(()=>checked),api=createNextcloudConnectionsApi("fixture-token",{request});
  await assert.rejects(createNextcloudConnectionsApi("",{request}).test(config()),{code:"UNAUTHENTICATED"});await assert.rejects(api.update("../bad",{},{revision:1}));await assert.rejects(api.remove(id,{revision:0}));await assert.rejects(api.test(config(),{signal:AbortSignal.abort(new DOMException("Abgebrochen","AbortError"))}),{name:"AbortError"});assert.equal(calls.length,0);
});

test("incomplete results and raw backend messages cannot claim success or expose app passwords",async()=>{
  const api=createNextcloudConnectionsApi("fixture-token",{request:async()=>({ok:true})});await assert.rejects(api.test(config()),{code:"NEXTCLOUD_RESPONSE_INVALID"});await assert.rejects(api.create(config()),{code:"NEXTCLOUD_RESPONSE_INVALID"});
  for(const status of[401,403])assert.match(nextcloudConnectionError({status,data:{error:{code:"NEXTCLOUD_AUTH_FAILED",message:"fixture app password echoed"}}}),/Anmeldung bei Nextcloud/);
  assert.ok(!nextcloudConnectionError(new Error("fixture app password echoed")).includes("echoed"));assert.match(nextcloudConnectionError({code:"NEXTCLOUD_TLS_FAILED"}),/Serverzertifikat/);
});

test("late successful credential replies remain cancelled after abort",async()=>{
  const pending=deferred(),{calls,request}=fixture(()=>pending.promise),controller=new AbortController();const task=createNextcloudConnectionsApi("fixture-token",{request}).test(config(),{signal:controller.signal});controller.abort(new DOMException("Abgebrochen","AbortError"));assert.equal(calls[0].options.signal.aborted,true);pending.resolve(checked);await assert.rejects(task,{name:"AbortError"});assert.equal(calls.length,1);
});

test("the real Core client omits the app password from request error metadata",async()=>{
  const previous=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({error:{code:"NEXTCLOUD_AUTH_FAILED",message:"Anmeldung fehlgeschlagen."}}),{status:403,headers:{"Content-Type":"application/json"}});};
  try{await assert.rejects(createNextcloudConnectionsApi("fixture-token").test(config()),error=>{assert.equal(error.request.sensitive,true);assert.equal(Object.hasOwn(error.request,"body"),false);assert.ok(!JSON.stringify(error.request).includes("fixture-only-app-password"));return true;});assert.equal(calls,1);}finally{globalThis.fetch=previous;}
});

test("automatic failure opens manual configuration and preserves the server and app password",async()=>browser(async({host,component,render,click,fill,input})=>{
  const calls=[];let fail=true;globalThis.__nextcloudRequest=async(route,options)=>{calls.push({route,options});if(fail)throw{status:403,data:{error:{code:"NEXTCLOUD_AUTH_FAILED",message:"do not echo fixture secret"}}};return checked;};
  const Form=await component();await render(Form,{token:"owner-a"});await fill();assert.equal(button(host,"Verbindung speichern").disabled,true);await click(button(host,"Verbindung testen"));assert.match(host.textContent,/Manuelle Einrichtung/);assert.match(host.textContent,/Anmeldung bei Nextcloud/);
  for(const[name,value]of[["nextcloud-name","Test-Nextcloud"],["nextcloud-server",server],["nextcloud-username","fixture-member"],["nextcloud-password","fixture-only-app-password"]])assert.equal(host.querySelector(`[name="${name}"]`).value,value);
  fail=false;await input("nextcloud-webdav",customDav);await input("nextcloud-folder","Belege/2026");await click(button(host,"Verbindung testen"));assert.equal(button(host,"Verbindung speichern").disabled,false);assert.equal(calls.length,2);assert.ok(calls.every(x=>x.route.endsWith("/test")));assert.equal(calls[1].options.body.webdavUrl,customDav);await input("nextcloud-name","Anderer Name");assert.equal(button(host,"Verbindung speichern").disabled,true);
}));

test("explicit same-server WebDAV, folder and read-only choices survive an automatic retry and failure",async()=>browser(async({host,component,render,click,fill,input})=>{
  const calls=[];globalThis.__nextcloudRequest=async(route,options)=>{calls.push({route,options});throw{code:"NEXTCLOUD_NETWORK_FAILED"};};
  const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Manuell einstellen"));await input("nextcloud-webdav",customDav);await input("nextcloud-folder","Belege/2026");await click(host.querySelector('input[type="checkbox"]'));await click(button(host,"Automatisch versuchen"));await click(button(host,"Verbindung testen"));
  assert.equal(calls[0].options.body.mode,"auto");assert.equal(calls[0].options.body.webdavUrl,customDav);assert.equal(calls[0].options.body.folder,"Belege/2026");assert.equal(calls[0].options.body.readOnly,true);assert.equal(host.querySelector('[name="nextcloud-webdav"]').value,customDav);assert.equal(host.querySelector('[name="nextcloud-folder"]').value,"Belege/2026");assert.equal(host.querySelector('input[type="checkbox"]').checked,true);
}));

test("saving requires a separate successful response, clears the app password and sends one public callback",async()=>browser(async({host,component,render,click,fill})=>{
  const calls=[];let received,changed=0;globalThis.__nextcloudRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:{connection:publicConnection()};};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:value=>{received=value;},onChanged:()=>changed++});await fill();await click(button(host,"Verbindung testen"));assert.equal(received,undefined);await click(button(host,"Verbindung speichern"));assert.equal(received.id,id);assert.equal(Object.hasOwn(received,"password"),false);assert.equal(changed,0);assert.equal(host.querySelector('[name="nextcloud-password"]').value,"");assert.equal(calls[1].route,base);assert.match(host.textContent,/wurde gespeichert/);
}));

test("failed saving preserves credentials and opens manual settings without a connected claim",async()=>browser(async({host,component,render,click,fill})=>{
  let received=0;globalThis.__nextcloudRequest=async route=>{if(route.endsWith("/test"))return checked;throw{code:"NEXTCLOUD_NETWORK_FAILED"};};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));await click(button(host,"Verbindung speichern"));assert.equal(received,0);assert.match(host.textContent,/Manuelle Einrichtung/);assert.match(host.textContent,/nicht erreichbar/);assert.ok(!host.textContent.includes("wurde gespeichert"));assert.equal(host.querySelector('[name="nextcloud-password"]').value,"fixture-only-app-password");assert.equal(button(host,"Verbindung speichern").disabled,true);
}));

test("rapid Save clicks send one credential request",async()=>browser(async({host,component,render,click,fill,act,flush})=>{
  const pending=deferred(),calls=[];globalThis.__nextcloudRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:pending.promise;};const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Verbindung testen"));const save=button(host,"Verbindung speichern");await act(async()=>{save.click();save.click();await flush();});assert.equal(calls.filter(item=>item.route===base).length,1);await act(async()=>{pending.resolve({connection:publicConnection()});await flush();});assert.match(host.textContent,/wurde gespeichert/);
}));

test("account changes and unmount clear app passwords, abort pending work and suppress stale callbacks",async()=>browser(async({host,component,render,click,fill,act,flush,unmount})=>{
  const pending=deferred(),calls=[];let received=0;globalThis.__nextcloudRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:pending.promise;};const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));await click(button(host,"Verbindung speichern"));const signal=calls.at(-1).options.signal;await render(Form,{token:"owner-b",onConnected:()=>received++});assert.equal(signal.aborted,true);assert.equal(host.querySelector('[name="nextcloud-password"]').value,"");assert.equal(host.querySelector('[name="nextcloud-server"]').value,"");await act(async()=>{pending.resolve({connection:publicConnection()});await flush();});assert.equal(received,0);await fill();const secret=host.querySelector('[name="nextcloud-password"]');await unmount();assert.equal(secret.value,"");
}));

test("the chooser routes Nextcloud to its own callback while SMB remains available and Cloud providers are configuration-gated",async()=>browser(async({component,render,click,fill})=>{
  let smb=0,nextcloud=0;globalThis.__nextcloudRequest=async route=>route.endsWith("/providers/onedrive/config")?{provider:"onedrive",configured:false,configurationRequired:true,clientId:null,hasClientSecret:false,redirectUri:null,canManageConfiguration:false,revision:0,source:"none",writable:false}:route.endsWith("/test")?checked:{connection:publicConnection()};const Dialog=await component("MemberConnectionsDialog.jsx");await render(Dialog,{token:"owner-a",onClose(){},onConnected:()=>smb++,onNextcloudConnected:()=>nextcloud++});assert.deepEqual([...document.querySelectorAll('[role="tab"]')].map(tab=>tab.textContent),["Meine Verbindungen","Bonni-Freigaben","Neue Verbindungen"]);await click(button(document.body,"Neue Verbindungen"));assert.equal(document.querySelectorAll(".member-connections-provider").length,12);assert.ok(button(document.body,"Mobilgeräte"));await click(button(document.body,"Nextcloud"));assert.ok(document.querySelector('[aria-label="Nextcloud-Verbindung einrichten"]'));await fill();await click(button(document.body,"Verbindung testen"));await click(button(document.body,"Verbindung speichern"));assert.equal(nextcloud,1);assert.equal(smb,0);assert.equal(button(document.body,"Abbrechen"),undefined);assert.equal(button(document.body,"Schließen"),undefined);
  await click(button(document.body,"← Zurück zur Auswahl"));await click(button(document.body,"Computer/Netzwerk (SMB)"));assert.ok(document.querySelector('[aria-label="SMB-Verbindung einrichten"]'));await click(button(document.body,"← Zurück zur Auswahl"));await click(button(document.body,"OneDrive"));assert.ok(document.querySelector('[aria-label="OneDrive verbinden"]'));assert.match(document.body.textContent,/noch nicht eingerichtet/);assert.equal(button(document.body,"Mit OneDrive anmelden").disabled,true);
}));

test("manual endpoint autofill follows generated sources but never overwrites an explicit WebDAV address",async()=>browser(async({host,component,render,click,fill,input})=>{
  globalThis.__nextcloudRequest=async()=>checked;const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Manuell einstellen"));assert.equal(host.querySelector('[name="nextcloud-webdav"]').value,dav);
  await input("nextcloud-username","zweiter@verein");assert.equal(host.querySelector('[name="nextcloud-webdav"]').value,server+"/remote.php/dav/files/zweiter%40verein/");
  await input("nextcloud-server","https://other.fixture.invalid/cloud/");assert.equal(host.querySelector('[name="nextcloud-webdav"]').value,"https://other.fixture.invalid/cloud/remote.php/dav/files/zweiter%40verein/");
  const explicit="https://other.fixture.invalid/custom-dav/";await input("nextcloud-webdav",explicit);await input("nextcloud-username","dritter");assert.equal(host.querySelector('[name="nextcloud-webdav"]').value,explicit);await input("nextcloud-server",server);assert.equal(host.querySelector('[name="nextcloud-webdav"]').value,explicit);
  assert.equal(nextcloudAutomaticDavUrl(server+"/","fixture-member"),dav);assert.equal(nextcloudAutomaticDavUrl("http://cloud.fixture.invalid","fixture-member"),"");
}));

test("the default connection tabs open only real passed connections and Bonni shares",async()=>browser(async({component,render,click})=>{
  globalThis.__nextcloudRequest=async()=>{throw new Error("Tab switching must not fetch.");};const Dialog=await component("MemberConnectionsDialog.jsx");let opened,shared;
  const connection=publicConnection(),folder={id:"opaque-shared-id",name:"Vereinsunterlagen"};
  await render(Dialog,{token:"owner-a",onClose(){},nextcloudConnections:[connection],sharedEntries:[folder],onOpenNextcloudConnection:value=>{opened=value;},onOpenBonniShare:value=>{shared=value;}});
  assert.equal(document.querySelector('[role="tab"][aria-selected="true"]').textContent,"Meine Verbindungen");
  const saved=document.querySelector('[aria-label="Test-Nextcloud öffnen"]');assert.ok(saved);await click(saved);assert.equal(opened.id,id);await click(button(document.body,"Bonni-Freigaben"));await click(document.querySelector('[aria-label="Vereinsunterlagen öffnen"]'));assert.equal(shared,folder);
  await render(Dialog,{token:"owner-a",onClose(){},sharedLoaded:false});assert.match(document.body.textContent,/hier noch nicht geladen/);assert.ok(!document.body.textContent.includes("keine Bonni-Freigaben vorhanden"));
}));
