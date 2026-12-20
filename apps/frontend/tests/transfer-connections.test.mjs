import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTransferConnectionsApi,defaultTransferPort,normalizeTransferConnection,transferConnectionConfig,transferConnectionError,transferObservedFingerprint } from "../src/system/desktop/api/transferConnectionsApi.js";
const root=fileURLToPath(new URL("../",import.meta.url));
const base="/api/system/explorer/workspace/transfer-connections",id="00112233-4455-6677-8899-aabbccddeeff";
const fp="SHA256:"+"A".repeat(43),otherFp="SHA256:"+"B".repeat(42)+"A";
const config=extra=>({name:"Test-Dateiserver",server:"files.fixture.invalid",username:"fixture-member",password:"fixture-only-password",protocol:"ftps",mode:"auto",port:null,ftpsMode:"explicit",folder:"/",readOnly:false,allowInsecure:false,hostFingerprint:"",...extra});
const publicConnection=extra=>{const{password,...fields}=config();return{...fields,port:21,id,revision:1,hasPassword:true,credentialsConfigured:true,capabilities:{upload:true,rename:true,folderDelete:true,atomicNoReplace:false},createdAt:"2026-12-19T10:00:00Z",updatedAt:"2026-12-19T10:00:00Z",checkedAt:"2026-12-19T10:00:00Z",...extra};};
const checked={ok:true,checkedAt:"2026-12-19T10:00:00Z"};
const keyError=(code="TRANSFER_HOST_KEY_REQUIRED",fingerprint=fp)=>({status:409,data:{error:{code,observedFingerprint:fingerprint,message:"Do not echo arbitrary server text."}}});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const button=(host,text)=>[...host.querySelectorAll("button")].find(node=>node.textContent===text);
function fixture(handler){const calls=[];return{calls,request:async(route,options)=>{calls.push({route,options});return handler(route,options);}};}

async function browser(work) {
  const window=new Window({url:"https://core.fixture/dashboard"});
  const names=["window","document","navigator","HTMLElement","Node","Event","IS_REACT_ACT_ENVIRONMENT","__transferRequest"];
  const saved=new Map(names.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of names.slice(0,6))Object.defineProperty(globalThis,key,{value:key==="window"?window:window[key],configurable:true});
  globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const React=await import("react"),{act}=React,{createRoot}=await import("react-dom/client");
  const temp=await mkdtemp(path.join(root,"node_modules/.transfer-form-")),output=path.join(temp,"view.mjs");
  const host=document.createElement("div");document.body.append(host);const mount=createRoot(host);
  async function component(entry="MemberTransferConnectionForm.jsx"){
    await build({entryPoints:[path.join(root,"src/system/desktop/views/file-storage",entry)],outfile:output,bundle:true,format:"esm",platform:"node",jsx:"automatic",external:["react","react-dom"],loader:{".css":"empty"},plugins:[{name:"transfer-api-fixture",setup(plugin){plugin.onResolve({filter:/apiClient\.js$/},()=>({path:"api",namespace:"fixture"}));plugin.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export const apiRequest=(...args)=>globalThis.__transferRequest(...args);",loader:"js"}));}}]});
    return(await import(pathToFileURL(output).href)).default;
  }
  const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
  const render=(View,props)=>act(async()=>{mount.render(React.createElement(View,props));await flush();});
  const click=node=>act(async()=>{assert.ok(node);node.click();await flush();});
  const input=async(name,value)=>act(async()=>{const node=document.querySelector(`[name="${name}"]`);assert.ok(node);const proto=node.tagName==="SELECT"?window.HTMLSelectElement.prototype:window.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(node,value);node.dispatchEvent(new window.Event(node.tagName==="SELECT"?"change":"input",{bubbles:true}));await flush();});
  const fill=async()=>{for(const[name,value]of[["transfer-name","Test-Dateiserver"],["transfer-server","files.fixture.invalid"],["transfer-username","fixture-member"],["transfer-password","fixture-only-password"]])await input(name,value);};
  try{return await work({window,host,React,act,component,render,click,input,fill,flush,unmount:()=>act(()=>mount.unmount())});}
  finally{await act(()=>mount.unmount());await window.happyDOM.cancelAsync();await window.happyDOM.close();await rm(temp,{recursive:true,force:true});for(const key of names){const descriptor=saved.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}}
}



test("transfer config derives protocol defaults while retaining explicit ports and security choices",()=>{
  assert.equal(transferConnectionConfig(config()).port,21);assert.equal(transferConnectionConfig(config({protocol:"sftp"})).port,22);assert.equal(transferConnectionConfig(config({ftpsMode:"implicit"})).port,990);assert.equal(transferConnectionConfig(config({protocol:"sftp",port:2022})).port,2022);assert.equal(defaultTransferPort({protocol:"ftp"}),21);
  assert.deepEqual(transferConnectionConfig({name:"Name"},{patch:true}),{name:"Name"});
  const value=transferConnectionConfig(config({accountId:"forged",token:"forged",mode:"manual",port:2021,folder:"/Belege/2026"}));assert.equal(value.port,2021);assert.equal(value.folder,"/Belege/2026");assert.equal(Object.hasOwn(value,"accountId"),false);assert.equal(Object.hasOwn(value,"token"),false);
  for(const extra of[{server:"ftp://files.fixture.invalid"},{server:"user@files.fixture.invalid"},{folder:"relative"},{folder:"/../outside"},{protocol:"smb"},{ftpsMode:"none"},{port:0},{password:""},{protocol:"ftp",allowInsecure:false},{protocol:"sftp",hostFingerprint:"MD5:old"}])assert.throws(()=>transferConnectionConfig(config(extra)));
  assert.equal(transferConnectionConfig(config({protocol:"ftp",allowInsecure:true})).allowInsecure,true);
});

test("only canonical required-key challenges expose a public fingerprint; mismatches can never become acceptance challenges",()=>{
  assert.equal(transferObservedFingerprint(keyError()),fp);assert.equal(transferObservedFingerprint(keyError("TRANSFER_HOST_KEY_MISMATCH")),"");assert.equal(transferObservedFingerprint(keyError("TRANSFER_AUTH_FAILED")),"");
  for(const value of["SHA256:"+"A".repeat(42)+"B","SHA256:"+"A".repeat(43)+"=","MD5:ab","<script>unsafe</script>","SHA256:"+"A".repeat(43)+"\n"])assert.equal(transferObservedFingerprint(keyError("TRANSFER_HOST_KEY_REQUIRED",value)),"");
});

test("public transfer DTOs reject secrets, missing trust and contradictory plaintext consent",()=>{
  assert.equal(normalizeTransferConnection(publicConnection()).port,21);assert.equal(normalizeTransferConnection(publicConnection({protocol:"sftp",port:22,hostFingerprint:fp})).hostFingerprint,fp);
  for(const extra of[{password:"unexpected-fixture-secret"},{credentials:{}},{ciphertext:"hidden"},{id:"../bad"},{revision:0},{protocol:"sftp",hostFingerprint:""},{protocol:"ftp",allowInsecure:false},{server:"user@server"}])assert.throws(()=>normalizeTransferConnection(publicConnection(extra)));
});

test("all transfer API operations use fixed sensitive non-failover routes and If-Match revisions",async()=>{
  const{calls,request}=fixture((route,options)=>options.method==="DELETE"?{ok:true}:route.endsWith("/test")?checked:route===base&&options.method==="GET"?{connections:[publicConnection()],capabilities:{available:true,client:"ftp-ftps-sftp",version:null}}:{connection:publicConnection()});
  const api=createTransferConnectionsApi("fixture-token",{request});assert.equal((await api.list()).items.length,1);await api.test(config());await api.create(config());await api.update(id,{name:"Name"},{revision:3});await api.testSaved(id);await api.remove(id,{revision:4});
  assert.deepEqual(calls.map(x=>[x.route,x.options.method]),[[base,"GET"],[base+"/test","POST"],[base,"POST"],[base+"/"+id,"PATCH"],[base+"/"+id+"/test","POST"],[base+"/"+id,"DELETE"]]);for(const{options}of calls){assert.equal(options.allowFailover,false);assert.equal(options.sensitive,true);assert.equal(options.token,"fixture-token");assert.equal(options.credentials,"same-origin");assert.equal(options.cache,"no-store");}
  assert.deepEqual(calls[3].options.headers,{"If-Match":'"3"'});assert.deepEqual(calls[5].options.headers,{"If-Match":'"4"'});assert.equal(Object.hasOwn(calls[3].options.body,"password"),false);assert.deepEqual(calls[4].options.body,{});
});

test("missing auth, invalid ids and malformed success payloads cannot claim a connection",async()=>{
  const{calls,request}=fixture(()=>({ok:true})),api=createTransferConnectionsApi("fixture-token",{request});await assert.rejects(createTransferConnectionsApi("",{request}).test(config()),{code:"UNAUTHENTICATED"});await assert.rejects(api.remove("../bad",{revision:1}));await assert.rejects(api.remove(id,{revision:0}));assert.equal(calls.length,0);await assert.rejects(api.test(config()),{code:"TRANSFER_RESPONSE_INVALID"});await assert.rejects(api.create(config()),{code:"TRANSFER_RESPONSE_INVALID"});
});

test("real Core client redacts passwords from errors and never echoes backend messages",async()=>{
  const previous=globalThis.fetch;globalThis.fetch=async()=>new Response(JSON.stringify({error:{code:"TRANSFER_AUTH_FAILED",message:"Do not echo fixture secret."}}),{status:403,headers:{"Content-Type":"application/json"}});try{await assert.rejects(createTransferConnectionsApi("fixture-token").test(config()),error=>{assert.equal(error.request.sensitive,true);assert.equal(Object.hasOwn(error.request,"body"),false);assert.match(transferConnectionError(error),/Anmeldung/);assert.ok(!transferConnectionError(error).includes("fixture secret"));return true;});}finally{globalThis.fetch=previous;}
});

test("default protocol ports change automatically, while explicitly entered ports and common inputs survive switches",async()=>browser(async({host,component,render,click,fill,input})=>{
  globalThis.__transferRequest=async()=>checked;const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Manuell einstellen"));assert.equal(host.querySelector('[name="transfer-port"]').value,"21");await input("transfer-ftps-mode","implicit");assert.equal(host.querySelector('[name="transfer-port"]').value,"990");await input("transfer-protocol","sftp");assert.equal(host.querySelector('[name="transfer-port"]').value,"22");await input("transfer-port","2022");await input("transfer-folder","/Belege");await input("transfer-protocol","ftps");assert.equal(host.querySelector('[name="transfer-port"]').value,"2022");assert.equal(host.querySelector('[name="transfer-password"]').value,"fixture-only-password");assert.equal(host.querySelector('[name="transfer-username"]').value,"fixture-member");assert.equal(host.querySelector('[name="transfer-folder"]').value,"/Belege");
}));

test("automatic failure opens manual settings without replacing entered target or credentials",async()=>browser(async({host,component,render,click,fill})=>{
  globalThis.__transferRequest=async()=>{throw{code:"TRANSFER_NETWORK_FAILED"};};const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Verbindung testen"));assert.match(host.textContent,/Manuelle Einrichtung/);assert.match(host.textContent,/nicht erreichbar/);assert.equal(host.querySelector('[name="transfer-port"]').value,"21");assert.equal(host.querySelector('[name="transfer-password"]').value,"fixture-only-password");assert.equal(button(host,"Verbindung speichern").disabled,true);
}));

test("plaintext FTP requires explicit consent and is never selected by a failed FTPS attempt",async()=>browser(async({host,component,render,click,fill,input})=>{
  const calls=[];globalThis.__transferRequest=async(route,options)=>{calls.push({route,options});return checked;};const Form=await component();await render(Form,{token:"owner-a"});await fill();await input("transfer-protocol","ftp");await click(button(host,"Verbindung testen"));assert.equal(calls.length,0);await click(host.querySelector('[name="transfer-insecure"]'));await click(button(host,"Verbindung testen"));assert.equal(calls[0].options.body.protocol,"ftp");assert.equal(calls[0].options.body.allowInsecure,true);await input("transfer-protocol","ftps");assert.equal(button(host,"Verbindung speichern").disabled,true);await input("transfer-protocol","ftp");assert.equal(host.querySelector('[name="transfer-insecure"]').checked,false);
}));

test("SFTP challenge requires independent comparison, explicit confirmation and a new test before Save",async()=>browser(async({host,component,render,click,fill,input})=>{
  const calls=[];let received;globalThis.__transferRequest=async(route,options)=>{calls.push({route,options});if(route.endsWith("/test")){if(!options.body.hostFingerprint)throw keyError();return checked;}return{connection:publicConnection({protocol:"sftp",port:22,mode:"manual",hostFingerprint:fp})};};
  const Form=await component();await render(Form,{token:"owner-a",onConnected:value=>{received=value;}});await fill();await input("transfer-protocol","sftp");await click(button(host,"Verbindung testen"));assert.ok(host.querySelector('[aria-label="SFTP-Fingerabdruck prüfen"]'));assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,"");assert.equal(button(host,"Fingerabdruck bestätigen").disabled,true);assert.equal(button(host,"Verbindung speichern").disabled,true);assert.equal(calls.length,1);
  await click(host.querySelector('.member-transfer-host-key input'));await click(button(host,"Fingerabdruck bestätigen"));assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,fp);assert.equal(calls.length,1);assert.equal(button(host,"Verbindung speichern").disabled,true);await click(button(host,"Verbindung testen"));assert.equal(calls[1].options.body.hostFingerprint,fp);assert.equal(button(host,"Verbindung speichern").disabled,false);await click(button(host,"Verbindung speichern"));assert.equal(received.hostFingerprint,fp);assert.equal(Object.hasOwn(received,"password"),false);assert.equal(host.querySelector('[name="transfer-password"]').value,"");
}));

test("pending and confirmed SFTP trust is cleared by target, port or protocol changes",async()=>browser(async({host,component,render,click,fill,input})=>{
  globalThis.__transferRequest=async()=>{throw keyError();};const Form=await component();await render(Form,{token:"owner-a"});await fill();await input("transfer-protocol","sftp");await click(button(host,"Verbindung testen"));await click(host.querySelector('.member-transfer-host-key input'));await input("transfer-server","other.fixture.invalid");assert.equal(host.querySelector('.member-transfer-host-key'),null);assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,"");
  await click(button(host,"Verbindung testen"));await click(host.querySelector('.member-transfer-host-key input'));await click(button(host,"Fingerabdruck bestätigen"));await input("transfer-port","2222");assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,"");await input("transfer-fingerprint",fp);await input("transfer-server","third.fixture.invalid");assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,"");await input("transfer-fingerprint",fp);await input("transfer-protocol","ftps");await input("transfer-protocol","sftp");assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,"");
}));

test("host-key mismatch is never offered as a replacement acceptance challenge",async()=>browser(async({host,component,render,click,fill,input})=>{
  globalThis.__transferRequest=async()=>{throw keyError("TRANSFER_HOST_KEY_MISMATCH",otherFp);};const Form=await component();await render(Form,{token:"owner-a"});await fill();await input("transfer-protocol","sftp");await click(button(host,"Manuell einstellen"));await input("transfer-fingerprint",fp);await click(button(host,"Verbindung testen"));assert.match(host.textContent,/stimmt nicht/);assert.equal(host.querySelector('.member-transfer-host-key'),null);assert.equal(host.querySelector('[name="transfer-fingerprint"]').value,fp);assert.equal(button(host,"Verbindung speichern").disabled,true);assert.ok(!host.textContent.includes(otherFp));
}));

test("failed Save preserves credentials and cannot claim a saved connection",async()=>browser(async({host,component,render,click,fill})=>{
  let received=0;globalThis.__transferRequest=async route=>{if(route.endsWith("/test"))return checked;throw{code:"TRANSFER_NETWORK_FAILED"};};const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));await click(button(host,"Verbindung speichern"));assert.equal(received,0);assert.match(host.textContent,/Manuelle Einrichtung/);assert.ok(!host.textContent.includes("wurde gespeichert"));assert.equal(host.querySelector('[name="transfer-password"]').value,"fixture-only-password");
}));

test("rapid Save clicks send one mutation and a protocol change invalidates a successful test",async()=>browser(async({host,component,render,click,fill,input,act,flush})=>{
  const pending=deferred(),calls=[];globalThis.__transferRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:pending.promise;};const Form=await component();await render(Form,{token:"owner-a"});await fill();await click(button(host,"Verbindung testen"));await input("transfer-protocol","sftp");assert.equal(button(host,"Verbindung speichern").disabled,true);await input("transfer-protocol","ftps");await click(button(host,"Verbindung testen"));const save=button(host,"Verbindung speichern");await act(async()=>{save.click();save.click();await flush();});assert.equal(calls.filter(item=>item.route===base).length,1);await act(async()=>{pending.resolve({connection:publicConnection()});await flush();});assert.match(host.textContent,/wurde gespeichert/);
}));

test("account change aborts credential requests, clears secrets and prevents late callbacks",async()=>browser(async({host,component,render,click,fill,act,flush,unmount})=>{
  const pending=deferred(),calls=[];let received=0;globalThis.__transferRequest=async(route,options)=>{calls.push({route,options});return route.endsWith("/test")?checked:pending.promise;};const Form=await component();await render(Form,{token:"owner-a",onConnected:()=>received++});await fill();await click(button(host,"Verbindung testen"));await click(button(host,"Verbindung speichern"));const signal=calls.at(-1).options.signal;await render(Form,{token:"owner-b",onConnected:()=>received++});assert.equal(signal.aborted,true);assert.equal(host.querySelector('[name="transfer-password"]').value,"");await act(async()=>{pending.resolve({connection:publicConnection()});await flush();});assert.equal(received,0);await fill();const secret=host.querySelector('[name="transfer-password"]');await unmount();assert.equal(secret.value,"");
}));

test("the FTP family chooser opens the real form and routes the public callback independently",async()=>browser(async({component,render,click,fill})=>{
  let transfer=0,smb=0,nc=0;globalThis.__transferRequest=async route=>route.endsWith("/test")?checked:{connection:publicConnection()};const Dialog=await component("MemberConnectionsDialog.jsx");await render(Dialog,{token:"owner-a",onClose(){},initialTab:"new",onConnected:()=>smb++,onNextcloudConnected:()=>nc++,onTransferConnected:()=>transfer++});assert.equal(document.querySelectorAll('.member-connections-provider').length,12);await click(document.querySelector('[aria-label="FTP / SFTP"]'));assert.ok(document.querySelector('[aria-label="FTP- oder SFTP-Verbindung einrichten"]'));assert.ok(!document.body.textContent.includes("Einrichtungsvorschau"));await fill();await click(button(document.body,"Verbindung testen"));assert.equal(transfer,0);await click(button(document.body,"Verbindung speichern"));assert.equal(transfer,1);assert.equal(smb,0);assert.equal(nc,0);assert.equal(button(document.body,"Abbrechen"),undefined);
}));
