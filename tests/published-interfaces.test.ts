import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import type { InstalledModuleSummary, ModuleManifestSummary } from '../apps/backend/dist/platform/module-manager/types.js';
import { publicContractIssues } from '../apps/backend/dist/platform/module-manager/compatibility/public-contract.js';
import { validateModuleRpcContract } from '../apps/backend/dist/platform/module-manager/manifests/module-rpc-contract.js';
import { CORE_X_VERSION } from '../packages/contracts/dist/index.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@127.0.0.1:1/test';
process.env.MASTER_KEY ??= randomBytes(32).toString('hex');
const { evaluateModuleCompatibility, planCoreUpgrade } = await import('../apps/backend/dist/platform/module-manager/compatibility/index.js');
const { validateModuleManifest } = await import('../apps/backend/dist/platform/module-manager/manifests/index.js');
const file = (name:string) => readFile(new URL(name,import.meta.url),'utf8');
const data = await file('./fixtures/core-api-preservation/modules-dev64.json');
const modules: ModuleManifestSummary[] = JSON.parse(data);
const registry: InstalledModuleSummary[] = modules.map(m=>({
  key:m.key, kind:m.kind, name:m.name, label:m.name, version:m.version, status:'enabled',
  installed:true, enabled:true, manifestJson:structuredClone(m),
}));

test('the actual candidate must still support the independent DEV64 reference installations', async () => {
  // Historical data is not regenerated during a build. Add new consumer fixtures separately.
  assert.equal(createHash('sha256').update(data.replaceAll('\r\n','\n')).digest('hex'),'7893eac7bb343d32f2b6be947854957f4c46c33ca91b001ee88d7b27a309695c');
  assert.equal(modules.length,13);
  assert.equal(CORE_X_VERSION,JSON.parse(await file('../package.json')).version);
  let routes=0;
  for (const m of modules) {
    const validation=validateModuleManifest(m);
    assert.ok(validation.ok,m.key+' '+validation.errors.join(' '));
    if (m.frontend?.rpcContract) routes += validateModuleRpcContract(m.frontend.rpcContract,m.key).routes.length;
  }
  assert.equal(routes,1019);
  const check=planCoreUpgrade(CORE_X_VERSION,registry,modules);
  assert.ok(check.ok,JSON.stringify(check.incompatible));
  assert.deepEqual(check.modules.map(x=>[x.key,x.state,x.version]),modules.map(x=>[x.key,'unchanged',x.version]));
  const messenger=JSON.parse(await file('../apps/backend/bundled-modules/messenger/module.manifest.json'));
  assert.deepEqual(publicContractIssues(modules.find(m=>m.key==='addon.messenger'),messenger),[]);
});

test('every legacy module route and every offered operation still participates in the comparison',()=>{
  let operations=0;
  for (const m of modules) {
    const rpc=m.frontend?.rpcContract;
    if(rpc && typeof rpc!=='string') {
      const dropped={...m,frontend:{...m.frontend,rpcContract:{...rpc,routes:[]}}};
      assert.equal(publicContractIssues(m,dropped).length,rpc.routes.length,m.key);
      const evolved={...m,version:'1.0.0',frontend:{...m.frontend,rpcContract:{...rpc,
        routes:[...rpc.routes].reverse().concat({...rpc.routes[0]!,path:'/extra-v2'})}}};
      assert.deepEqual(publicContractIssues(m,evolved),[],m.key);
    }
    const services=m.metadata?.moduleServices as {provides?:{id:string;version:string;operations:string[]}[]}|undefined;
    for(const offered of services?.provides??[]) {
      operations+=offered.operations.length;
      const keep=(ops:string[])=>({...m,metadata:{...m.metadata,moduleServices:{...services,
        provides:services?.provides?.map(v=>v===offered?{...v,operations:ops}:v)}}});
      assert.ok(publicContractIssues(m,keep(offered.operations.slice(1))).length,m.key+offered.id);
      assert.deepEqual(publicContractIssues(m,keep([...offered.operations,'newCall'])),[]);
    }
  }
  assert.ok(operations>30);
});

test('a provider update cannot overwrite the registered contract, including for disabled consumers',()=>{
  const helper=modules.find(m=>m.key==='addon.bonni-helfer')!;
  const change={...helper,version:'0.0.2',metadata:{...helper.metadata,moduleServices:{provides:[]}}};
  const check=evaluateModuleCompatibility(change,{
    coreVersion:CORE_X_VERSION,installedModules:registry.map(m=>({...m,enabled:false})),manifests:modules,
  });
  assert.equal(check.ok,false);
  assert.match(check.reasons.join(' '),/documentClassification/);
});

test('old calls keep their inputs, authentication, operation grants, limits and result types',()=>{
  const previous={key:'app.old',kind:'app',dependsOn:['core.module-services'],metadata:{requiresAuth:true,moduleServices:{consumes:[
    {provider:'addon.example',id:'read',version:'example/v1',permission:'example.read',operations:['lookup']},
  ]}},frontend:{rpcContract:{moduleId:'app.old',basePath:'/api/apps/old',schemaVersion:'bonni.module-rpc/v1',
      maxBodyBytes:4000,routes:[{method:'POST',path:'/records',idempotency:'required',headers:['x-test'],query:['item'],
      responseType:'json',body:{type:'json',maxBytes:2000,schema:{type:'object',additionalProperties:false,
      required:['name'],properties:{name:{type:'string'}}}}}]}}};
  const route=previous.frontend.rpcContract.routes[0]!;
  const check=(patch:object)=>publicContractIssues(previous,{...previous,frontend:{rpcContract:{
    ...previous.frontend.rpcContract,routes:[{...route,...patch}]}}});
  for(const patch of [{method:'PUT'},{path:'/changed'},{query:[]},{headers:[]},{responseType:'text'},
    {idempotency:'optional'},{body:{...route.body,maxBytes:1000}},
    {body:{...route.body,schema:{...route.body.schema,required:['name','date']}}},
    {body:{...route.body,schema:{...route.body.schema,properties:{name:{type:'integer'}}}}}]) {
    assert.ok(check(patch).length, JSON.stringify(patch));
  }
  assert.deepEqual(check({query:['item','other'],body:{...route.body,maxBytes:3000,schema:{...route.body.schema,
    properties:{...route.body.schema.properties,optional:{type:'number'}}}}}),[]);
  const weaker=structuredClone(previous);
  weaker.metadata.moduleServices.consumes[0]!.permission='guest';
  weaker.metadata.requiresAuth=false;
  assert.equal(publicContractIssues(previous,weaker).length,2);
});
