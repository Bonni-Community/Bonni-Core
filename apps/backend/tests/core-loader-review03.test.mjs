import {isCaptureNativeBridge,createCaptureBridgeRegistration} from '../dist/core/module-services/capture-native-bridge-policy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {normalizeRuntimeModuleCleanup} from '../dist/platform/module-manager/loader/dynamic-module-runtime.js';
import {createStagedCustomerAccessRuntime} from '../dist/core/customer-access/module-customer-access.js';
import {createModuleIdentityRuntime} from '../dist/platform/security/identities/module-runtime.js';
import {assertRestoreBootAllowedSync} from '../scripts/backup/restore-launch-gate.mjs';

// Exercise the compiled production loader. Authorization and frontend lifecycle
// are explicit unit boundaries, alongside database/runtime registries. The
// synthetic authority is NOT a provenance proof; signed provenance and actual
// external isolation have separate tests. These fixtures retain their original
// cleanup/port-revocation purpose and intentionally synthetic IDs/paths.
async function fixture({databaseFailure=false,cleanupFailure=false,nativeCapture=false,authorityDenied=false}={}){
 const source=await readFile(new URL('../dist/platform/module-manager/loader/module-runtime.service.js',import.meta.url),'utf8');
 const tree=ts.createSourceFile('loader.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const functions=['firstPartyCleanup','loadModule'].map(name=>{const node=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert.ok(node);return node.getText(tree)});
 const dir=await mkdtemp(path.join(os.tmpdir(),'bonni-core-loader-review-'));
 const state={services:null,cleanup:null,disposed:[],errors:[],appCleanupCalled:false,prepared:0,mainMarker:0};
 const globalKey='__core_review_'+randomUUID().replaceAll('-','');globalThis[globalKey]=state;
 let release;state.appCleanupGate=new Promise(resolve=>release=resolve);
 const entryPath=path.join(dir,'entry.mjs');await writeFile(entryPath,`globalThis[${JSON.stringify(globalKey)}].mainMarker++;export function registerModule(registration){const {services}=registration;const state=globalThis[${JSON.stringify(globalKey)}];state.services=services;state.registrationKeys=Object.keys(registration);return async()=>{state.appCleanupCalled=true;await state.appCleanupGate;${cleanupFailure?"throw Error('cleanup failed');":''}}}`);
 const manifest={key:'app.worksapp',kind:'app',name:'Works',version:'test',sourcePath:dir,backend:{entry:'entry.mjs'},dependsOn:['core.identities','core.customer-access'],metadata:{identitiesAccessProfiles:['manager'],accessProfiles:[{key:'manager',usage:'local'}],customerAccess:{contractVersion:'bonni.customer-access/v1'}}};
 if(nativeCapture){manifest.key='addon.capture';manifest.dependsOn=['core.module-services','core.processing-authority'];manifest.metadata={captureNativeBridge:'bonni.capture.bridge/v1',database:{mode:'none'}};}
 const fakeRuntime=name=>({runtime:{},activate(){},dispose(){state.disposed.push(name)}});
 const db={person:{findUnique:async({where})=>({id:where.id})}};
 const approvedExecutionAuthority=async()=>{if(authorityDenied)throw Object.assign(new Error('SYNTHETIC_AUTHORITY_DENIED'),{code:'SYNTHETIC_AUTHORITY_DENIED'});return{execution:'first-party',packageRoot:dir,treeSha256:'unit-boundary-only',files:[]}};
 const firstPartyCleanupFailures=new Set();
 const bindings={nativeHostSurface:undefined,firstPartyCleanupFailures,prepareFirstPartyExecutionImage:async()=>({packageRoot:dir,resolveFile:()=>entryPath}),authorizeModuleExecution:approvedExecutionAuthority,authorizeModuleInstallation:approvedExecutionAuthority,frontendRevocations:new Map(),isolatedRuntimeKeys:new Set(),publishModuleFrontendState:()=>()=>{},assertRestoreBootAllowedSync,isCaptureNativeBridge,createCaptureBridgeRegistration,createStagedCaptureNativeAuthority:async()=>({runtime:{contractVersion:'bonni.processing-authority/v1'},activate(){},dispose(){state.disposed.push('capture-authority')},async close(){state.callbackClosed=true}}),moduleServicesRegistry:{stage:()=>({runtime:{contractVersion:'bonni.module-services/v1',register(){}},activate(){},dispose(){state.disposed.push('module-services')}})},randomUUID,recordModuleDiagnostic(){},logRuntimeError(error){state.errors.push(error)},findModuleManifest:async()=>manifest,resolveRuntimeModuleEntry:()=>({entryPath,installPath:dir,backendEntry:'entry.mjs'}),runtimeModuleIdentity:()=>manifest,usesHubProducts:()=>false,createHash,readFile,path,resolveBonniProjectRoot:()=>dir,ensureAppDatabaseRuntime:async()=>{state.prepared++},pathToFileURL,getPrismaClient:()=>db,syncInventoryProfileGrants:async()=>{},
 hubProductsRegistry:{stage:()=>fakeRuntime('products')},hubTreeRegistry:{stage:()=>fakeRuntime('tree')},hubInventoryRegistry:{stage:()=>fakeRuntime('inventory')},createStagedModuleNetworkRequestRuntime:()=>fakeRuntime('network'),createModuleNetworkPolicyAuthorizer:()=>({}),createStagedModuleTwoFactorProviderRuntime:()=>fakeRuntime('two-factor'),normalizeRuntimeModuleCleanup,moduleDatabaseDomain(){if(databaseFailure)throw Error('database scope failed');return'works'},getDataDomainPrismaClient:()=>db,getDataDomainJsonNulls:()=>({}),createModuleDatabaseRuntime:()=>({client:db}),createStagedCustomerAccessRuntime,assertAccountNotErasing:async()=>{},withErasureWriteLock:work=>work(),coreEventBus:{},createModuleDataAdapterRuntime:()=>({}),createModuleServiceAccountRuntime:()=>({}),createModuleIdentityRuntime,identityService:{get:async id=>({identityId:id}),identify:async()=>({identityId:'person'})},createModuleRequestIdentityRuntime:()=>({requireProfiles:()=>({accountId:'operator',roles:['access:app:app-worksapp:manager'],permissions:['module.app-worksapp.manager']})}),guardErasurePort:port=>port,Router:()=>({}),coreLogger:{info(){},log(){}},dynamicRuntime:{async publish(key,router,cleanup,isCurrent,beforeCommit){state.cleanup=cleanup;beforeCommit();return true}},cancelledModuleLoad:()=>({status:'skipped'})};
 const load=new Function(...Object.keys(bindings),`${functions.join("\n")}\nreturn loadModule;`)(...Object.values(bindings));
 return{state,release,firstPartyCleanupFailures,load:()=>load({...manifest,enabled:true},()=>true),async close(){release();delete globalThis[globalKey];await rm(dir,{recursive:true,force:true})}};
}

test('successful module unload revokes customer access before awaiting slow app cleanup',async()=>{
 const f=await fixture();try{
  assert.equal((await f.load()).status,'loaded');assert.equal(await f.state.services.customerAccess.run({identityId:'person',rentalId:'rental'},async()=>1),1);
  const cleanup=f.state.cleanup();try{await assert.rejects(f.state.services.customerAccess.run({identityId:'person',rentalId:'rental'},async()=>1),{code:'CUSTOMER_ACCESS_INACTIVE'})}finally{f.release();await cleanup}
  assert.equal(f.state.appCleanupCalled,true);
 }finally{await f.close()}
});
test('denied execution authority stops database preparation and main-process entry execution',async()=>{
 const f=await fixture({authorityDenied:true});try{
  const result=await f.load();assert.equal(result.status,'error');assert.equal(result.error,'SYNTHETIC_AUTHORITY_DENIED');
  assert.equal(f.state.prepared,0);assert.equal(f.state.mainMarker,0);assert.equal(f.state.services,null);
 }finally{await f.close()}
});
test('failed database scope setup still disposes every previously staged Core port',async()=>{
 const f=await fixture({databaseFailure:true});try{const result=await f.load();assert.equal(result.status,'error');assert.match(result.error,/database scope failed/);assert.deepEqual(f.state.disposed.sort(),['inventory','network','products','tree','two-factor'])}finally{await f.close()}
});
test('retained identity port is inactive immediately after module unload',async()=>{
 const f=await fixture();try{assert.equal((await f.load()).status,'loaded');assert.equal((await f.state.services.identities.get('person')).identityId,'person');const cleanup=f.state.cleanup();try{await assert.rejects(f.state.services.identities.get('person'),{code:'IDENTITY_MODULE_INACTIVE'})}finally{f.release();await cleanup}}finally{await f.close()}
});

test('native Capture receives only registration/authority ports and revokes before add-on cleanup',async()=>{
 const f=await fixture({nativeCapture:true});try{
  assert.equal((await f.load()).status,'loaded');assert.deepEqual(f.state.registrationKeys,['services']);
  assert.deepEqual(Object.keys(f.state.services).sort(),['moduleServices','processingAuthority']);
  assert.deepEqual(Object.keys(f.state.services.moduleServices).sort(),['contractVersion','register']);
  const cleanup=f.state.cleanup();assert.ok(f.state.disposed.includes('capture-authority'));f.release();await cleanup;
  assert.equal(f.state.callbackClosed,true);assert.equal(f.state.appCleanupCalled,true);
 }finally{await f.close()}
});

test('failed FirstParty cleanup permanently retains its module fence and shared rejection',async()=>{
 const f=await fixture({cleanupFailure:true});try{
  assert.equal((await f.load()).status,'loaded');
  const first=f.state.cleanup();const repeated=f.state.cleanup();assert.equal(repeated,first);
  f.release();await assert.rejects(first,/cleanup failed/);
  assert.equal(f.firstPartyCleanupFailures.has('app.worksapp'),true);
  await assert.rejects(f.state.cleanup(),/cleanup failed/);
 }finally{await f.close()}
});
