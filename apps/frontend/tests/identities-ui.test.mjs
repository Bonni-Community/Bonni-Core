import assert from 'node:assert/strict';
import {test,before,after,beforeEach,afterEach} from 'node:test';
import fs from 'node:fs/promises';
import {build} from 'esbuild';
import {Window} from 'happy-dom';
import React,{act} from 'react';
const window=new Window({url:'http://localhost/'});
Object.assign(globalThis,{window,document:window.document,HTMLElement:window.HTMLElement,Node:window.Node,IS_REACT_ACT_ENVIRONMENT:true});
const {createRoot}=await import('react-dom/client');
const {Simulate}=await import('react-dom/test-utils');
const bundle=new URL('./.identities-ui-test.bundle.mjs',import.meta.url);
let Panel,Registry,Input,root,host,api,calls;
const settle=work=>act(async()=>{await work?.();await new Promise(r=>setTimeout(r,5))});
const buttons=label=>[...host.querySelectorAll('button')].filter(el=>el.textContent.trim()===label);
const click=label=>settle(()=>{const el=buttons(label)[0];assert.ok(el,label);el.click()});
const change=(label,value)=>settle(()=>{const el=host.querySelector(`[aria-label="${label}"]`);assert.ok(el,label);Simulate.change(el,{target:{value}})});
const submit=()=>settle(()=>host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));
const issued={credential:{id:'code-1',personId:'person-one',label:'QR-Code',expiresAt:null,revokedAt:null},code:'BONNI:IDENTITY:v1:'+'A'.repeat(43),qrCodeDataUrl:'data:image/png;base64,iVBORw0KGgo='};
before(async()=>{
 const entry=new URL('./.identities-ui-test.entry.jsx',import.meta.url);await fs.writeFile(entry,`export {default as Panel} from '../src/platform/security/identities/IdentityCodesPanel.jsx';export {default as Registry} from '../src/platform/security/identities/IdentityRegistry.jsx';export {default as Input} from '../src/platform/security/identities/IdentityCodeInput.jsx';`);
 await build({entryPoints:[entry.pathname],outfile:bundle.pathname,bundle:true,platform:'node',format:'esm',jsx:'automatic',external:['react','react-dom'],loader:{'.css':'empty'},logLevel:'silent'});({Panel,Registry,Input}=await import(bundle.href));await fs.rm(entry);
});
beforeEach(()=>{
 host=document.createElement('div');document.body.append(host);root=createRoot(host);calls=[];
 api={async listIdentityCodes(token,id){calls.push(['list',id]);return[]},async issueIdentityCode(token,id,input){calls.push(['issue',id,input]);return structuredClone(issued)},async displayIdentityCode(token,id,codeId){calls.push(['display',id,codeId]);return structuredClone(issued)},async revokeIdentityCode(token,id,codeId){calls.push(['revoke',id,codeId]);return{revoked:true}}};
});
afterEach(async()=>{await settle(()=>root.unmount());host.remove()});
after(async()=>{await fs.rm(bundle,{force:true});window.happyDOM.abort()});
const mount=(id='person-one',extra={})=>settle(()=>root.render(React.createElement(Panel,{token:'token',identityId:id,displayName:id,api,...extra})));

test('QR is created against selected existing identity and shown as downloadable image',async()=>{
 await mount();await submit();assert.deepEqual(calls.find(c=>c[0]==='issue'),['issue','person-one',{label:'QR-Code',expiresAt:null}]);assert.match(host.querySelector('img').src,/^data:image\/png/);assert.equal(host.querySelector('a').download,'Bonni-Identitaet-QR.png');assert.equal(buttons('QR-Code erstellen')[0].disabled,true);
 await click('Anzeige schließen');assert.equal(host.querySelector('img'),null);assert.match(host.textContent,/Aktiv/);
});
test('rapid duplicate submits create one credential',async()=>{
 let release;api.issueIdentityCode=async(...args)=>{calls.push(['issue',...args]);return new Promise(r=>release=r)};await mount();
 await settle(()=>{for(let i=0;i<2;i++)host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}))});
 assert.equal(calls.filter(c=>c[0]==='issue').length,1);await settle(()=>release(issued));
});
test('changing identity never displays an old delayed QR against the new person',async()=>{
 let release;api.issueIdentityCode=async()=>new Promise(r=>release=r);await mount();await submit();await mount('person-two');await settle(()=>release(issued));assert.equal(host.querySelector('img'),null);assert.match(host.textContent,/person-two/);
});
test('failure retains user form without fabricating a QR',async()=>{
 api.issueIdentityCode=async()=>{throw{code:'IDENTITY_EXPIRY_INVALID'}};await mount();await change('QR-Bezeichnung','Mitarbeiterausweis');await submit();assert.match(host.querySelector('[role=alert]').textContent,/Ablaufdatum/);assert.equal(host.querySelector('img'),null);assert.equal(host.querySelector('[aria-label="QR-Bezeichnung"]').value,'Mitarbeiterausweis');
});
test('revocation targets correct identity and removes its visible QR',async()=>{
 await mount();await submit();await click('Sperren');assert.equal(calls.filter(c=>c[0]==='revoke').length,0);await click('QR-Code sperren');assert.deepEqual(calls.find(c=>c[0]==='revoke'),['revoke','person-one','code-1']);assert.equal(host.querySelector('img'),null);assert.match(host.textContent,/Gesperrt/);
});
test('personal identity does not require membership or login account',async()=>{
 await mount('person-without-account');assert.ok(buttons('QR-Code erstellen')[0]);await submit();assert.equal(calls.find(c=>c[0]==='issue')[1],'person-without-account');
 await mount(undefined); // default mount identity is intentionally existing
});
test('a technical account without a Person has no code issuance',async()=>{
 await settle(()=>root.render(React.createElement(Panel,{token:'token',identityId:null,api})));assert.equal(host.querySelector('form'),null);assert.match(host.textContent,/keine persönliche Identität/);
});
test('manual or keyboard-scanner code is passed once, without interpreting a role',async()=>{
 const identified=[];await settle(()=>root.render(React.createElement(Input,{onIdentify:code=>identified.push(code)})));await change('Identitätscode','  BONNI:IDENTITY:v1:example  ');await submit();assert.deepEqual(identified,['BONNI:IDENTITY:v1:example']);
});
test('camera feature detection provides usable fallback without runtime exception',async()=>{
 await settle(()=>root.render(React.createElement(Input,{onIdentify:()=>{}})));await click('QR mit Kamera lesen');assert.match(host.querySelector('[role=status]').textContent,/Scanner verwenden/);assert.ok(host.querySelector('[aria-label="Identitätscode"]'));
});
test('registry new person remains selected after list refresh and has no exclusive category field',async()=>{
 let people=[{identityId:'person-one',personId:'person-one',displayName:'Vorhanden'}];
 const registryApi={codes:api,async listIdentities(){return{identities:people,nextCursor:null}},async createIdentity(token,displayName){calls.push(['create',displayName]);const result={identityId:'person-new',personId:'person-new',displayName};people=[...people,result];return result},async identifyPersonCode(){return people[0]}};
 await settle(()=>root.render(React.createElement(Registry,{token:'token',onClose(){},api:registryApi})));
 await change('Neue Identität','Neue Person');await settle(()=>host.querySelector('input[aria-label="Neue Identität"]').closest('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));
 assert.equal(calls.find(c=>c[0]==='create')[1],'Neue Person');assert.equal(host.querySelector('.identity-codes h3').textContent,'Neue Person');assert.ok(!host.querySelector('select'));
});

test('existing QR is retrieved rather than replaced when displayed again',async()=>{
 await mount();await submit();await click('Anzeige schließen');await click('QR anzeigen');assert.deepEqual(calls.find(c=>c[0]==='display'),['display','person-one','code-1']);assert.equal(calls.filter(c=>c[0]==='issue').length,1);assert.ok(host.querySelector('img'));
});

test('token change clears a pending creation and never reloads an old session into the new view',async()=>{
 let finish;const listed=[];
 const registryApi={codes:api,async listIdentities(token){listed.push(token);return{identities:[{identityId:'person-'+token,personId:'person-'+token,displayName:'Person '+token}],nextCursor:null}},async createIdentity(){return new Promise(resolve=>finish=resolve)},async identifyPersonCode(){throw Error('unused')}};
 await settle(()=>root.render(React.createElement(Registry,{token:'old',onClose(){},api:registryApi})));
 await change('Neue Identität','Old pending person');await settle(()=>host.querySelector('input[aria-label="Neue Identität"]').closest('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));
 await settle(()=>root.render(React.createElement(Registry,{token:'new',onClose(){},api:registryApi})));
 await settle(()=>finish({identityId:'old-created',personId:'old-created',displayName:'Old pending person'}));
 assert.deepEqual(listed,['old','new']);assert.equal(buttons('Person new')[0]?.disabled,false);assert.equal(buttons('Person old').length,0);
});
test('pagination uses the submitted filter even when a new search is still being typed',async()=>{
 const queries=[];const registryApi={codes:api,async listIdentities(token,query,after){queries.push([query,after]);return{identities:[{identityId:after?'person-two':'person-one',displayName:'Person'}],nextCursor:after?null:'cursor-one'}},async createIdentity(){throw Error('unused')},async identifyPersonCode(){throw Error('unused')}};
 await settle(()=>root.render(React.createElement(Registry,{token:'token',onClose(){},api:registryApi})));
 await change('Identität suchen','not-submitted');await click('Weitere laden');assert.deepEqual(queries.at(-1),['','cursor-one']);
});
test('QR expiry does not silently shift an impossible local clock time at the spring DST transition',async()=>{
 const previous=process.env.TZ;process.env.TZ='Europe/Berlin';
 try{await mount();await change('QR gültig bis','2027-03-28T02:30');await submit();assert.equal(calls.filter(c=>c[0]==='issue').length,0);assert.match(host.querySelector('[role=alert]')?.textContent||'',/Zeitumstellung|Uhrzeit/)}finally{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous}
});

test('a stale camera error cannot close a newer active camera session',async()=>{
 const detectorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'BarcodeDetector');
 const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const readyDescriptor=Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype,'readyState');
 const sourceDescriptor=Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype,'srcObject');
 const play=window.HTMLMediaElement.prototype.play;
 const streams=[],pending=[],sources=new WeakMap();
 Object.defineProperty(window.HTMLMediaElement.prototype,'srcObject',{configurable:true,get(){return sources.get(this)||null},set(value){sources.set(this,value)}});
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{async getUserMedia(){const stream={stopped:false,getTracks(){return[{stop(){stream.stopped=true}}]}};streams.push(stream);return stream}}}});
 Object.defineProperty(globalThis,'BarcodeDetector',{configurable:true,value:class{async detect(){return new Promise((resolve,reject)=>pending.push({resolve,reject}))}}});
 Object.defineProperty(window.HTMLMediaElement.prototype,'readyState',{configurable:true,get(){return 2}});window.HTMLMediaElement.prototype.play=async()=>{};
 const until=async predicate=>{for(let i=0;i<30&&!predicate();i++)await settle(()=>new Promise(resolve=>setTimeout(resolve,10)));assert.ok(predicate())};
 try{
  await settle(()=>root.render(React.createElement(Input,{onIdentify:()=>{}})));await click('QR mit Kamera lesen');await until(()=>pending.length===1);
  await click('Kamera schließen');await click('QR mit Kamera lesen');await until(()=>pending.length===2);
  await settle(()=>pending[0].reject(Error('previous detector failed')));
  assert.equal(streams[1].stopped,false);assert.ok(host.querySelector('video'));
  await click('Kamera schließen');assert.equal(streams[1].stopped,true);
 }finally{
  await settle(()=>root.render(null));
  if(detectorDescriptor)Object.defineProperty(globalThis,'BarcodeDetector',detectorDescriptor);else delete globalThis.BarcodeDetector;
  if(navigatorDescriptor)Object.defineProperty(globalThis,'navigator',navigatorDescriptor);else delete globalThis.navigator;
  if(readyDescriptor)Object.defineProperty(window.HTMLMediaElement.prototype,'readyState',readyDescriptor);else delete window.HTMLMediaElement.prototype.readyState;
  if(sourceDescriptor)Object.defineProperty(window.HTMLMediaElement.prototype,'srcObject',sourceDescriptor);else delete window.HTMLMediaElement.prototype.srcObject;
  window.HTMLMediaElement.prototype.play=play;
 }
});
