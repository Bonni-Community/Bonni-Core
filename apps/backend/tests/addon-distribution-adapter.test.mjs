import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {isGourmetDatabase} from '../dist/platform/module-manager/compatibility/gourmet-compatibility.js';
import {isHubDatabase} from '../dist/platform/module-manager/compatibility/hub-database.js';
import {loadModuleRpcContract} from '../dist/platform/module-manager/manifests/module-rpc-contract.js';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Execute the actual route adapter functions. External registry, backup and
// lifecycle boundaries are fixtures; the package verifier is tested separately.
async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-addon-distribution-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source=await fs.readFile(new URL('../src/platform/module-manager/distribution/app-distribution.routes.ts',import.meta.url),'utf8');
  const tree=ts.createSourceFile('routes.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const names=['checkedModuleKind','readModule','readCheckedModule','createLocalAppDescriber','preflight','rollback','createCoreAppInstaller','service'];
  const functions=names.map(name=>{
    const node=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
    assert.ok(node,'Production function missing: '+name);return node.getText(tree).replace(/^export\s+/u,'');
  }).join('\n');
  const compiled=ts.transpileModule(functions,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
  const state={databaseCalls:0,backups:0,prepared:[],rows:[{key:'app.stueberlapp',version:'1.0.0'},{key:'addon.docker',version:'1.0.0'},{key:'plugin.other',version:'1.0.0'}]};
  const db={installedModule:{findUnique:async()=>null,findMany:async({where})=>state.rows.filter(row=>(where.OR||[{key:where.key}]).some(clause=>row.key.startsWith(clause.key.startsWith)))}};
  await fs.mkdir(path.join(root,'scripts/apps'),{recursive:true});
  await fs.writeFile(path.join(root,'scripts/apps/app-installer.mjs'),'export function createAppInstaller(options){return options;}');
  const bindings={fs,path,pathToFileURL,backendRoot:root,isGourmetDatabase,isHubDatabase,loadModuleRpcContract,
    appIdError:code=>Object.assign(new Error(code),{code}),
    parseStaticTypeScriptManifest:()=>{throw Error('Unexpected non-JSON fixture');},
    readCompatibilityContext:async()=>({installedModules:[],manifests:[]}),
    planWithHub:()=>({ok:true}),getPrismaClient:()=>{state.databaseCalls++;return db;},
    compareModuleVersions:()=>{throw Error('Unexpected version comparison');},
    createSystemBackup:async()=>{state.backups++;return {ok:true};},
    deactivateRuntimeModule:async()=>{},forgetAppDatabaseRuntime:async()=>{},
    findModuleManifest:async()=>null,assembleModulePrisma:async()=>{},
    activateModulePackage:async()=>({ok:true}),deactivateModulePackage:async()=>({ok:true}),
    ensureAppDatabaseRuntime:async()=>{},installModulePackage:async()=>({ok:true}),
    prepareInstalledAppDatabase:async(...args)=>{state.prepared.push(args);},
    getProductRoot:()=>root,resolveBonniProjectRoot:()=>root,getRuntimeStateRoot:()=>root,
  };
  const adapter=new Function(...Object.keys(bindings),'let servicePromise=null;\n'+compiled+'\nreturn {readCheckedModule,preflight,rollback,service};')(...Object.values(bindings));
  const moduleRoot=path.join(root,'payload');await fs.mkdir(moduleRoot);
  const manifest={key:'addon.docker',kind:'addon',version:'0.0.1+a-DEV.6',metadata:{database:{mode:'none'}}};
  async function writeModule(value=manifest){await fs.writeFile(path.join(moduleRoot,'module.manifest.json'),JSON.stringify(value));}
  await writeModule();
  const checked={moduleKind:'addon',moduleKey:'addon.docker',appRoot:moduleRoot,manifest:{addonId:'DOCKER',directory:'docker',version:manifest.version}};
  return {root,state,manifest,checked,writeModule,...adapter};
}

test('verified addon uses addon identity and registry listing includes apps plus addons only',async t=>{
  const f=await fixture(t);
  assert.equal((await f.readCheckedModule(f.checked)).key,'addon.docker');
  const context=await f.preflight(f.checked);
  assert.equal(context.key,'addon.docker');assert.deepEqual(context.database,{mode:'none'});
  assert.equal(f.state.backups,1);
  const installer=await f.service();
  assert.deepEqual((await installer.getInstalled()).map(row=>row.key),['app.stueberlapp','addon.docker']);
});

test('legacy checked apps default to app while unrelated addons cannot prepare a database',async t=>{
  const f=await fixture(t);
  const app={key:'app.stueberlapp',kind:'app',version:'0.2.2+a-DEV.38'};
  await f.writeModule(app);
  const checked={appRoot:f.checked.appRoot,manifest:{appId:'STUEBERLAPP',directory:'stueberlapp',version:app.version}};
  assert.equal((await f.readCheckedModule(checked)).key,'app.stueberlapp');
  const installer=await f.service(),database={mode:'scoped-v1',delegates:['account']};
  await installer.beforeReplace(checked,{database,manifest:app});
  assert.equal(f.state.prepared.length,1);
  await installer.beforeReplace(f.checked,{database,manifest:f.manifest});
  assert.equal(f.state.prepared.length,1,'Addon cannot enter app database preparation');
});

test('cross-kind, changed version, wrong signed identity and mismatched module key are rejected',async t=>{
  const f=await fixture(t);
  for(const module of [{...f.manifest,kind:'app'},{...f.manifest,key:'app.docker'},{...f.manifest,version:'9.0.0'}]) {
    await f.writeModule(module);
    await assert.rejects(f.readCheckedModule(f.checked),{code:'APP_MODULE_MANIFEST_MISMATCH'});
  }
  await f.writeModule();
  for(const checked of [{...f.checked,moduleKind:'plugin'},{...f.checked,moduleKind:null},{...f.checked,moduleKey:'addon.other'},
    {...f.checked,manifest:{...f.checked.manifest,addonId:'OTHER'}},
    {...f.checked,manifest:{directory:'docker',version:f.manifest.version,appId:'DOCKER'}}]) {
    await assert.rejects(f.readCheckedModule(checked),{code:'APP_MODULE_MANIFEST_MISMATCH'});
  }
});

test('unrelated addon scoped database declaration is rejected before registry or backup access',async t=>{
  const f=await fixture(t);
  await f.writeModule({...f.manifest,metadata:{database:{mode:'scoped-v1',domain:'stueberl',delegates:['account']}}});
  await assert.rejects(f.preflight(f.checked),{code:'APP_DATABASE_DECLARATION_INVALID'});
  assert.equal(f.state.databaseCalls,0);assert.equal(f.state.backups,0);
});

test('failed new addon cleanup targets add-on assembly and preserves same-named app assembly',async t=>{
  const f=await fixture(t),assembly=path.join(f.root,'backend/prisma/domains/assembled');
  for(const kind of ['app','add-on']){
    await fs.mkdir(path.join(assembly,kind,'docker'),{recursive:true});
    await fs.writeFile(path.join(assembly,kind,'docker/marker'),'fixture');
  }
  await f.rollback(f.checked,{key:'addon.docker',before:null});
  assert.equal(await fs.readFile(path.join(assembly,'app/docker/marker'),'utf8'),'fixture');
  await assert.rejects(fs.stat(path.join(assembly,'add-on/docker')),{code:'ENOENT'});
});

test('Gourmet receives just its five delegates and no access to the Stüberl database',async t=>{
  const f=await fixture(t),version='0.1.1-x-DEV37+a';
  const database={mode:'scoped-v1',domain:'gourmet',
    delegates:['gourmetActivity','gourmetSettings','gourmetRecipe','gourmetFood','gourmetCookbook'],
    schemaUpgrade:{schema:'bonni.app-schema-upgrade/v1',file:'database/migrations/runtime-v3.json',sha256:'f'.repeat(64)}};
  const module={key:'addon.gourmet',kind:'addon',version,metadata:{database}};
  const checked={...f.checked,moduleKey:module.key,manifest:{directory:'gourmet',addonId:'GOURMET',version}};
  for(const override of [{domain:'stueberl'},{delegates:[...database.delegates,'account']},
    {schemaUpgrade:null},{coreDelegates:['account']},{delegates:database.delegates.slice(1)}]){
    await f.writeModule({...module,metadata:{database:{...database,...override}}});
    await assert.rejects(f.preflight(checked),{code:'APP_DATABASE_DECLARATION_INVALID'});
  }
  assert.equal(f.state.backups,0);
  await f.writeModule(module);
  const context=await f.preflight(checked);
  await (await f.service()).beforeReplace(checked,context);
  assert.deepEqual(f.state.prepared,[[checked.appRoot,'GOURMET',database.delegates,module]]);
  assert.equal(f.state.backups,1);
});

test('certified Hub adapter accepts exactly its six delegates and no alternate schema or kind',async t=>{
  const f=await fixture(t),version='0.0.1';
  const database={mode:'scoped-v1',domain:'hub',delegates:['product','productComponent','stockItem','mutation','treeRecord','inventoryRecord']};
  const module={key:'addon.hub',kind:'addon',version,metadata:{database}};
  const checked={...f.checked,moduleKey:module.key,manifest:{directory:'hub',addonId:'HUB',version}};
  for(const override of [{mode:'none'},{domain:'core'},{domain:'stueberl'},
    {delegates:[...database.delegates,'account']},{delegates:database.delegates.slice(1)},
    {delegates:[...database.delegates.slice(1),database.delegates[1]]},{coreDelegates:['account']},{appDelegates:['tab']}]){
    await f.writeModule({...module,metadata:{database:{...database,...override}}});
    await assert.rejects(f.preflight(checked),{code:'APP_DATABASE_DECLARATION_INVALID'});
  }
  assert.equal(f.state.databaseCalls,0);assert.equal(f.state.backups,0);
  await f.writeModule(module);
  const context=await f.preflight(checked);
  await (await f.service()).beforeReplace(checked,context);
  assert.deepEqual(f.state.prepared,[[checked.appRoot,'HUB',database.delegates,module]]);
  assert.equal(f.state.backups,1);
  await assert.rejects(f.readCheckedModule({...checked,moduleKind:'app'}),{code:'APP_MODULE_MANIFEST_MISMATCH'});
});
