import {bindRuntimeDependencies} from '../dist/platform/module-manager/loader/x-runtime-dependencies.js';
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

// Exercise the compiled production loader. Only external module, filesystem,
// database and runtime-registry boundaries are replaced by isolated fixtures.
async function fixture({databaseFailure=false,cleanupFailure=false}={}){
 const source=await readFile(new URL('../dist/platform/module-manager/loader/module-runtime.service.js',import.meta.url),'utf8');
 const tree=ts.createSourceFile('loader.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const node=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='loadModule');assert.ok(node);
 const dir=await mkdtemp(path.join(os.tmpdir(),'bonni-core-loader-review-'));
 const state={services:null,cleanup:null,disposed:[],errors:[],appCleanupCalled:false};
 const globalKey='__core_review_'+randomUUID().replaceAll('-','');globalThis[globalKey]=state;
 let release;state.appCleanupGate=new Promise(resolve=>release=resolve);
 const entryPath=path.join(dir,'entry.mjs');await writeFile(entryPath,`export function registerModule({services}){const state=globalThis[${JSON.stringify(globalKey)}];state.services=services;return async()=>{state.appCleanupCalled=true;await state.appCleanupGate;${cleanupFailure?"throw Error('cleanup failed');":''}}}`);
 const manifest={key:'app.worksapp',kind:'app',name:'Works',version:'test',sourcePath:dir,backend:{entry:'entry.mjs'},dependsOn:['core.identities','core.customer-access'],metadata:{identitiesAccessProfiles:['manager'],accessProfiles:[{key:'manager',usage:'local'}],customerAccess:{contractVersion:'bonni.customer-access/v1'}}};
 const fakeRuntime=name=>({runtime:{},activate(){},dispose(){state.disposed.push(name)}});
 const db={person:{findUnique:async({where})=>({id:where.id})}};
 const bindings={bindRuntimeDependencies,getSystemRuntimeConfig:()=>({version:"0.1.22-x-DEV63"}),randomUUID,recordModuleDiagnostic(){},logRuntimeError(error){state.errors.push(error)},findModuleManifest:async()=>manifest,resolveRuntimeModuleEntry:()=>({entryPath,installPath:dir,backendEntry:'entry.mjs'}),runtimeModuleIdentity:()=>manifest,usesHubProducts:()=>false,createHash,readFile,path,resolveBonniProjectRoot:()=>dir,ensureAppDatabaseRuntime:async()=>{},pathToFileURL,getPrismaClient:()=>db,syncInventoryProfileGrants:async()=>{},
 hubProductsRegistry:{stage:()=>fakeRuntime('products')},hubTreeRegistry:{stage:()=>fakeRuntime('tree')},hubInventoryRegistry:{stage:()=>fakeRuntime('inventory')},createStagedModuleNetworkRequestRuntime:()=>fakeRuntime('network'),createModuleNetworkPolicyAuthorizer:()=>({}),createStagedModuleTwoFactorProviderRuntime:()=>fakeRuntime('two-factor'),normalizeRuntimeModuleCleanup,moduleDatabaseDomain(){if(databaseFailure)throw Error('database scope failed');return'works'},getDataDomainPrismaClient:()=>db,getDataDomainJsonNulls:()=>({}),createModuleDatabaseRuntime:()=>({client:db}),createStagedCustomerAccessRuntime,assertAccountNotErasing:async()=>{},withErasureWriteLock:work=>work(),coreEventBus:{},createModuleDataAdapterRuntime:()=>({}),createModuleServiceAccountRuntime:()=>({}),createModuleIdentityRuntime,identityService:{get:async id=>({identityId:id}),identify:async()=>({identityId:'person'})},createModuleRequestIdentityRuntime:()=>({requireProfiles:()=>({accountId:'operator',roles:['access:app:app-worksapp:manager'],permissions:['module.app-worksapp.manager']})}),guardErasurePort:port=>port,Router:()=>({}),coreLogger:{info(){},log(){}},dynamicRuntime:{async publish(key,router,cleanup,isCurrent,beforeCommit){state.cleanup=cleanup;beforeCommit();return true}},cancelledModuleLoad:()=>({status:'skipped'})};
 const load=new Function(...Object.keys(bindings),`return (${node.getText(tree)});`)(...Object.values(bindings));
 return{state,release,load:()=>load({...manifest,enabled:true},()=>true),async close(){release();delete globalThis[globalKey];await rm(dir,{recursive:true,force:true})}};
}

test('successful module unload revokes customer access before awaiting slow app cleanup',async()=>{
 const f=await fixture();try{
  assert.equal((await f.load()).status,'loaded');assert.equal(await f.state.services.customerAccess.run({identityId:'person',rentalId:'rental'},async()=>1),1);
  const cleanup=f.state.cleanup();try{await assert.rejects(f.state.services.customerAccess.run({identityId:'person',rentalId:'rental'},async()=>1),{code:'CUSTOMER_ACCESS_INACTIVE'})}finally{f.release();await cleanup}
  assert.equal(f.state.appCleanupCalled,true);
 }finally{await f.close()}
});
test('failed database scope setup still disposes every previously staged Core port',async()=>{
 const f=await fixture({databaseFailure:true});try{const result=await f.load();assert.equal(result.status,'error');assert.match(result.error,/database scope failed/);assert.deepEqual(f.state.disposed.sort(),['inventory','network','products','tree','two-factor'])}finally{await f.close()}
});
test('retained identity port is inactive immediately after module unload',async()=>{
 const f=await fixture();try{assert.equal((await f.load()).status,'loaded');assert.equal((await f.state.services.identities.get('person')).identityId,'person');const cleanup=f.state.cleanup();try{await assert.rejects(f.state.services.identities.get('person'),{code:'IDENTITY_MODULE_INACTIVE'})}finally{f.release();await cleanup}}finally{await f.close()}
});
