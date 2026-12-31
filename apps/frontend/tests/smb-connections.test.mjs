import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createSmbConnectionsApi, normalizeSmbConnection, smbConnectionConfig, smbConnectionError } from "../src/system/desktop/api/smbConnectionsApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const base = "/api/system/explorer/workspace/connections";
const id = "00112233-4455-6677-8899-aabbccddeeff";
const config = extra => ({ name: "Testfreigabe", server: "nas.fixture.invalid", share: "Freigabe", username: "fixture-member",
  password: "fixture-only-password", domain: "", mode: "auto", port: 445, protocol: "auto", folder: "", protection: "sign", readOnly: false, ...extra });
const publicConnection = extra => { const { password, ...fields } = config(); return { ...fields, id, revision: 1,
  hasPassword: true, credentialsConfigured: true, createdAt: "2026-12-19T10:00:00Z", updatedAt: "2026-12-19T10:00:00Z", checkedAt: "2026-12-19T10:00:00Z", ...extra }; };
const checked = { ok: true, checkedAt: "2026-12-19T10:00:00Z" };
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
const button = (host, text) => [...host.querySelectorAll("button")].find(node => node.textContent === text);
function fixture(handler) { const calls=[]; return { calls, request: async (route, options) => { calls.push({route,options}); return handler(route,options); } }; }

test("SMB config uses safe initial defaults and preserves explicit choices across automatic and manual retries", () => {
  const value = smbConnectionConfig(config({ mode: "auto", port: 1445, protocol: "smb3", protection: "encrypt", accountId: "forged-owner", token: "forged-token" }));
  assert.equal(value.port,1445); assert.equal(value.protocol,"smb3"); assert.equal(value.protection,"encrypt");
  const defaults=smbConnectionConfig(config());assert.equal(defaults.port,445);assert.equal(defaults.protocol,"auto");assert.equal(defaults.protection,"sign");
  assert.equal(Object.hasOwn(value,"accountId"),false); assert.equal(Object.hasOwn(value,"token"),false);
  assert.equal(smbConnectionConfig(config({ mode: "manual", port: "1445", protocol: "smb3", protection: "encrypt" })).port,1445);
  assert.deepEqual(smbConnectionConfig({ name: "Anderer Name" },{patch:true}),{name:"Anderer Name"});
  assert.deepEqual(smbConnectionConfig({ port: 1445 },{patch:true}),{port:1445});
  assert.equal(Object.hasOwn(smbConnectionConfig({ name: "Name" },{patch:true}),"password"),false);
  for(const extra of [{ password:"" },{ username:"" },{ mode:"manual", protocol:"smb1" },{ mode:"manual", protection:"off" },{ mode:"manual", port:0 },{ server:"bad\nserver" }]) assert.throws(()=>smbConnectionConfig(config(extra)));
});

test("public connection and list normalization never return secrets or incomplete connection records", async () => {
  const publicValue=normalizeSmbConnection({...publicConnection(),unknown:"ignored"}); assert.equal(Object.hasOwn(publicValue,"unknown"),false);
  for(const extra of [{ password:"unexpected-secret" },{credentials:{}},{ciphertext:"hidden"},{id:"../bad"},{revision:0},{hasPassword:false},{username:undefined}]) assert.throws(()=>normalizeSmbConnection(publicConnection(extra)));
  const {request}=fixture(()=>({connections:[publicConnection()],capabilities:{available:true,client:"smbclient",version:"fixture"}}));
  const result=await createSmbConnectionsApi("member-token",{request}).list(); assert.equal(result.items.length,1); assert.equal(result.items,result.connections); assert.equal(result.capabilities.available,true);
  await assert.rejects(createSmbConnectionsApi("member-token",{request:async()=>({connections:[publicConnection(),publicConnection()],capabilities:{available:true}})}).list());
});

test("test, create, update and delete use fixed sensitive Core routes without failover or ownership overrides", async () => {
  const {calls,request}=fixture((route,options)=>options.method==="DELETE"?{ok:true}:route.endsWith("/test")?checked:{connection:publicConnection()});
  const api=createSmbConnectionsApi("member-secret-token",{request});
  assert.deepEqual(await api.test(config()),checked); assert.equal((await api.create(config())).id,id);
  await api.update(id,{name:"Name"},{revision:3}); await api.testSaved(id); await api.remove(id,{revision:4});
  assert.deepEqual(calls.map(x=>[x.route,x.options.method]),[[base+"/test","POST"],[base,"POST"],[base+"/"+id,"PATCH"],[base+"/"+id+"/test","POST"],[base+"/"+id,"DELETE"]]);
  for(const {options} of calls){assert.equal(options.token,"member-secret-token");assert.equal(options.allowFailover,false);assert.equal(options.sensitive,true);assert.equal(options.cache,"no-store");assert.equal(options.credentials,"same-origin");assert.ok(options.signal instanceof AbortSignal);}
  assert.deepEqual(calls[2].options.headers,{"If-Match":'"3"'});assert.deepEqual(calls[4].options.headers,{"If-Match":'"4"'});
  assert.deepEqual(calls[3].options.body,{}); assert.equal(Object.hasOwn(calls[2].options.body,"password"),false);
});

test("missing auth, invalid ids, stale revisions and already-aborted requests never leave the client", async () => {
  const {calls,request}=fixture(()=>checked); const api=createSmbConnectionsApi("member-token",{request});
  await assert.rejects(createSmbConnectionsApi("",{request}).test(config()),{code:"UNAUTHENTICATED"});
  await assert.rejects(api.update("../bad",{}, {revision:1})); await assert.rejects(api.remove(id,{revision:0}));
  await assert.rejects(api.test(config(),{signal:AbortSignal.abort(new DOMException("Abgebrochen","AbortError"))}),{name:"AbortError"});
  assert.equal(calls.length,0);
});

test("incomplete responses cannot claim success and unexpected backend text never appears in public errors", async () => {
  const api=createSmbConnectionsApi("member-token",{request:async()=>({ok:true})});
  await assert.rejects(api.test(config()),{code:"SMB_RESPONSE_INVALID"}); await assert.rejects(api.create(config()),{code:"SMB_RESPONSE_INVALID"});
  const error={status:403,data:{error:{code:"SMB_AUTH_FAILED",message:"fixture password unexpectedly echoed"}}};
  assert.match(smbConnectionError(error),/Anmeldung/); assert.ok(!smbConnectionError(error).includes("echoed"));
  assert.ok(!smbConnectionError(new Error("fixture password unexpectedly echoed")).includes("echoed"));
  assert.equal(smbConnectionError({status:503,data:{error:{code:"SMB_REFERRAL_POLICY_REQUIRED"}}}),"SMB-Zugriff ist auf dieser NAS-Installation noch nicht freigegeben.");
  assert.equal(smbConnectionError({status:403}),"Du hast keine Freigabe für diese Verbindung.");
});

test("aborting a credential request cancels it once and ignores a late successful result", async () => {
  const pending=deferred(),{calls,request}=fixture(()=>pending.promise),controller=new AbortController();
  const task=createSmbConnectionsApi("member-token",{request}).test(config(),{signal:controller.signal});
  controller.abort(new DOMException("Abgebrochen","AbortError")); assert.equal(calls[0].options.signal.aborted,true);
  pending.resolve(checked); await assert.rejects(task,{name:"AbortError"}); assert.equal(calls.length,1);
});

test("the actual Core API client redacts credential bodies from request error metadata", async () => {
  const previous=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({error:{code:"SMB_AUTH_FAILED",message:"Anmeldung fehlgeschlagen."}}),{status:403,headers:{"Content-Type":"application/json"}});};
  try{
    await assert.rejects(createSmbConnectionsApi("fixture-member-token").test(config()),error=>{
      assert.equal(error.status,403);assert.equal(error.request.sensitive,true);assert.equal(Object.hasOwn(error.request,"body"),false);
      assert.ok(!JSON.stringify(error.request).includes("fixture-only-password"));assert.match(smbConnectionError(error),/Anmeldung/);return true;
    });assert.equal(calls,1);
  }finally{globalThis.fetch=previous;}
});

async function browser(work) {
  const window=new Window({url:"https://core.fixture/dashboard"});
  const names=["window","document","navigator","HTMLElement","Node","Event","IS_REACT_ACT_ENVIRONMENT","__smbRequest"];
  const saved=new Map(names.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of names.slice(0,6))Object.defineProperty(globalThis,key,{value:key==="window"?window:window[key],configurable:true});
  globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const React=await import("react"),{act}=React,{createRoot}=await import("react-dom/client");
  const temp=await mkdtemp(path.join(root,"node_modules/.smb-form-")),output=path.join(temp,"view.mjs");
  const host=document.createElement("div");document.body.append(host);const mount=createRoot(host);
  async function component(entry="MemberSmbConnectionForm.jsx"){
    await build({entryPoints:[path.join(root,"src/system/desktop/views/file-storage",entry)],outfile:output,bundle:true,format:"esm",platform:"node",jsx:"automatic",external:["react","react-dom"],loader:{".css":"empty"},plugins:[{name:"smb-api-fixture",setup(plugin){plugin.onResolve({filter:/apiClient\.js$/},()=>({path:"api",namespace:"fixture"}));plugin.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export const apiRequest=(...args)=>globalThis.__smbRequest(...args);",loader:"js"}));}}]});
    return(await import(pathToFileURL(output).href)).default;
  }
  const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
  const render=(View,props)=>act(async()=>{mount.render(React.createElement(View,props));await flush();});
  const click=node=>act(async()=>{assert.ok(node);node.click();await flush();});
  const input=async(name,value)=>act(async()=>{const node=document.querySelector(`[name="${name}"]`);assert.ok(node);const proto=node.tagName==="SELECT"?window.HTMLSelectElement.prototype:window.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(node,value);node.dispatchEvent(new window.Event(node.tagName==="SELECT"?"change":"input",{bubbles:true}));await flush();});
  const fill=async()=>{for(const[name,value]of[["smb-name","Testfreigabe"],["smb-server","nas.fixture.invalid"],["smb-share","Freigabe"],["smb-username","fixture-member"],["smb-password","fixture-only-password"]])await input(name,value);};
  try{return await work({window,host,React,act,component,render,click,input,fill,flush,unmount:()=>act(()=>mount.unmount())});}
  finally{await act(()=>mount.unmount());await window.happyDOM.cancelAsync();await window.happyDOM.close();await rm(temp,{recursive:true,force:true});for(const key of names){const descriptor=saved.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}}
}

test("an automatic failure opens manual settings while preserving all fields, and a successful test alone does not save",async()=>browser(async({host,component,render,click,fill,input})=>{
  const calls=[];let fail=true;globalThis.__smbRequest=async(route,options)=>{calls.push({route,options});if(fail)throw{status:403,data:{error:{code:"SMB_AUTH_FAILED",message:"do not echo fixture secret"}}};return checked;};
  const Form=await component();await render(Form,{token:"owner-a"});await fill();assert.equal(button(host,"Verbindung speichern").disabled,true);
  await click(button(host,"Verbindung testen"));assert.match(host.textContent,/Manuelle Einrichtung/);assert.match(host.textContent,/Anmeldung/);assert.equal(host.querySelector('[name="smb-password"]').value,"fixture-only-password");
  for(const[name,value]of[["smb-name","Testfreigabe"],["smb-server","nas.fixture.invalid"],["smb-share","Freigabe"],["smb-username","fixture-member"]])assert.equal(host.querySelector(`[name="${name}"]`).value,value);
  fail=false;await input("smb-port","1445");await input("smb-domain","FIXTURE");await input("smb-folder","Belege/2026");await input("smb-protocol","smb3");await input("smb-protection","encrypt");
  assert.deepEqual([...host.querySelector('[name="smb-protocol"]').options].map(option=>option.value),["auto","smb2","smb3"]);
  assert.deepEqual([...host.querySelector('[name="smb-protection"]').options].map(option=>option.value),["sign","encrypt"]);
  await click(button(host,"Verbindung testen"));assert.equal(button(host,"Verbindung speichern").disabled,false);assert.equal(calls.length,2);assert.ok(calls.every(x=>x.route.endsWith("/test")));
  assert.equal(calls[1].options.body.port,1445);assert.equal(calls[1].options.body.protocol,"smb3");assert.equal(calls[1].options.body.domain,"FIXTURE");
  await input("smb-share","Andere Freigabe");assert.equal(button(host,"Verbindung speichern").disabled,true);
}));

test("manual security, port and path choices survive an automatic retry and its failure unchanged",async()=>browser(async({host,component,render,click,fill,input})=>{
  const calls=[];globalThis.__smbRequest=async(route,options)=>{calls.push({route,options});throw{code:"SMB_NETWORK_FAILED"};};
  const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Manuell einstellen"));
  await input("smb-port","1445");await input("smb-domain","FIXTURE");await input("smb-folder","Belege/2026");await input("smb-protocol","smb3");await input("smb-protection","encrypt");
  await click(button(host,"Automatisch versuchen"));assert.equal(host.querySelector('[name="smb-port"]'),null);await click(button(host,"Verbindung testen"));
  assert.equal(calls[0].options.body.mode,"auto");for(const[key,value]of[["port",1445],["domain","FIXTURE"],["folder","Belege/2026"],["protocol","smb3"],["protection","encrypt"]])assert.equal(calls[0].options.body[key],value);
  for(const[name,value]of[["smb-port","1445"],["smb-domain","FIXTURE"],["smb-folder","Belege/2026"],["smb-protocol","smb3"],["smb-protection","encrypt"]])assert.equal(host.querySelector(`[name="${name}"]`).value,value);
  assert.equal(host.querySelector('[name="smb-password"]').value,"fixture-only-password");
}));

test("an unavailable NAS policy is reported explicitly without claiming a successful connection",async()=>browser(async({host,component,render,click,fill})=>{
  let received=0;globalThis.__smbRequest=async()=>{throw{status:503,data:{error:{code:"SMB_REFERRAL_POLICY_REQUIRED"}}};};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));
  assert.match(host.textContent,/SMB-Zugriff ist auf dieser NAS-Installation noch nicht freigegeben/);assert.match(host.textContent,/Manuelle Einrichtung/);assert.equal(received,0);assert.equal(button(host,"Verbindung speichern").disabled,true);assert.equal(host.querySelector('[name="smb-password"]').value,"fixture-only-password");
}));

test("Save reprobes through the actual API, publishes only the public connection and clears the password",async()=>browser(async({host,component,render,click,fill})=>{
  const calls=[];let received,changed=0;globalThis.__smbRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:{connection:publicConnection()};};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:value=>{received=value;},onChanged:()=>changed++});await fill();await click(button(host,"Verbindung testen"));assert.equal(received,undefined);
  await click(button(host,"Verbindung speichern"));assert.equal(received.id,id);assert.equal(Object.hasOwn(received,"password"),false);assert.equal(changed,0);assert.equal(host.querySelector('[name="smb-password"]').value,"");assert.match(host.textContent,/wurde gespeichert/);assert.equal(calls[1].route,base);
}));

test("a failed Save opens manual settings, preserves inputs and never claims the connection was saved",async()=>browser(async({host,component,render,click,fill})=>{
  let received=0;globalThis.__smbRequest=async(route)=>{if(route.endsWith("/test"))return checked;throw{code:"SMB_UNREACHABLE"};};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));await click(button(host,"Verbindung speichern"));
  assert.equal(received,0);assert.match(host.textContent,/Manuelle Einrichtung/);assert.match(host.textContent,/nicht erreichbar/);assert.ok(!host.textContent.includes("wurde gespeichert"));assert.equal(host.querySelector('[name="smb-password"]').value,"fixture-only-password");assert.equal(button(host,"Verbindung speichern").disabled,true);
}));

test("rapid Save clicks issue only one credential-bearing mutation",async()=>browser(async({host,component,render,click,fill,act,flush})=>{
  const pending=deferred(),calls=[];globalThis.__smbRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:pending.promise;};
  const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Verbindung testen"));const save=button(host,"Verbindung speichern");
  await act(async()=>{save.click();save.click();await flush();});assert.equal(calls.filter(item=>item.route===base).length,1);
  await act(async()=>{pending.resolve({connection:publicConnection()});await flush();});assert.match(host.textContent,/wurde gespeichert/);
}));

test("owner changes and unmount abort pending credentials, clear passwords and ignore late save callbacks",async()=>browser(async({host,component,render,click,fill,act,flush,unmount})=>{
  const pending=deferred(),calls=[];let received=0;globalThis.__smbRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:pending.promise;};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));await click(button(host,"Verbindung speichern"));const signal=calls.at(-1).options.signal;
  await render(Form,{token:"owner-b",onConnected:()=>received++});assert.equal(signal.aborted,true);assert.equal(host.querySelector('[name="smb-password"]').value,"");assert.equal(host.querySelector('[name="smb-server"]').value,"");
  await act(async()=>{pending.resolve({connection:publicConnection()});await flush();});assert.equal(received,0);
  await fill();const secret=host.querySelector('[name="smb-password"]');await unmount();assert.equal(secret.value,"");
}));

test("the connections dialog uses real SMB setup and a configured-gated OneDrive form",async()=>browser(async({component,render,click})=>{
  globalThis.__smbRequest=async route=>{if(route.endsWith("/providers/onedrive/config"))return {provider:"onedrive",configured:false,configurationRequired:true,clientId:null,hasClientSecret:false,redirectUri:null,canManageConfiguration:false,revision:0,source:"none",writable:false};throw new Error("This selection must not request the network.");};
  const Dialog=await component("MemberConnectionsDialog.jsx");await render(Dialog,{token:"owner-a",onClose(){},initialTab:"new"});
  assert.equal(document.querySelectorAll(".member-connections-provider").length,12);await click(button(document.body,"Computer/Netzwerk (SMB)"));assert.ok(document.querySelector('[aria-label="SMB-Verbindung einrichten"]'));assert.match(document.body.textContent,/kein Samba-Server installiert/);
  await click(button(document.body,"← Zurück zur Auswahl"));await click(button(document.body,"OneDrive"));assert.ok(!document.querySelector('[aria-label="SMB-Verbindung einrichten"]'));assert.ok(document.querySelector('[aria-label="OneDrive verbinden"]'));assert.match(document.body.textContent,/noch nicht eingerichtet/);assert.equal(button(document.body,"Mit OneDrive anmelden").disabled,true);
}));
