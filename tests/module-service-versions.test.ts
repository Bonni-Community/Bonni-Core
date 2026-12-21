import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createModuleServicesRegistry, validateModuleServicesManifest, type ModuleServiceProvider,
} from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import {
  runWithVerifiedRequestIdentity as asActor, type RequestIdentity,
} from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

const actor: RequestIdentity = {
  accountId:'alice', loginName:'alice', personId:'person-alice', type:'MEMBER', roles:[],
  permissions:['legacy.read','modern.read'], memberId:null, allowedApps:[], credentialRevision:1,
};
const supplier = 'addon.test';
const legacy = { id:'receipt', version:'example.receipt/v1', operations:['read'] };
const modern = { id:'receipt', version:'example.receipt/v2', operations:['read','extra'] };
const v1 = { ...legacy, provider:supplier, permission:'legacy.read' };
const v2 = { ...modern, provider:supplier, permission:'modern.read' };
const error = (code:string, statusCode:number) => ({ code, statusCode });
const manifest = (key:string, provides:object[]=[], consumes:object[]=[]) => ({
  key, dependsOn:['core.module-services'], permissions:{requires:actor.permissions},
  metadata:{moduleServices:{provides,consumes}},
});
type Registry = ReturnType<typeof createModuleServicesRegistry>;
function consumer(registry:Registry, wants = [v1,v2]) {
  const key = wants.length === 1 ? 'app.legacy' : 'app.modern';
  const client = registry.stage(key,manifest(key,[],wants));
  client.activate();
  return client;
}
const oldCall = (client:ReturnType<typeof consumer>) =>
  client.runtime.invoke(supplier,'receipt','example.receipt/v1','read',{x:1});

test('same id may have two versions but each version has unambiguous grants and operations', () => {
  const valid = validateModuleServicesManifest;
  assert.deepEqual(valid(manifest(supplier,[legacy,modern],[v2,v1])),[]);
  for (const invalid of [
    manifest(supplier,[legacy,{...legacy,operations:['extra']}]),
    manifest(supplier,[],[v1,{...v1,permission:v2.permission}]),
    manifest(supplier,[],[v1,{...v2,permission:'unlisted'}]),
    manifest(supplier,[legacy,{...modern,control:true}]),
    manifest(supplier,[legacy,{...modern,version:'example.receipt/v0'}]),
    manifest(supplier,[legacy,{...modern,operations:['read','read']}]),
    manifest(supplier,Array.from({length:17},(_,i)=>({...legacy,version:'example.receipt/v'+(i+1)}))),
  ]) assert.ok(valid(invalid).length);
});

test('unchanged consumer and new consumer select exact routes and permissions in either registration order', async () => {
  for (const offered of [[modern,legacy],[legacy,modern]]) {
    const registry = createModuleServicesRegistry();
    const old = consumer(registry,[v1]);
    const client = consumer(registry);
    const provider = registry.stage(supplier,manifest(supplier,offered));
    const calls:string[] = [];
    for (const {id,version} of [...offered].reverse()) {
      provider.runtime.register(id,{version, async invoke(operation,input,context) {
        calls.push(version);
        context.assertActive();
        assert.equal(context.actorAccountId,'alice');
        return {source:context.sourceModule,operation,version,input};
      }});
    }
    provider.activate();
    const callV2 = (op='read') => client.runtime.invoke(supplier,modern.id,modern.version,op,{x:2});
    await assert.rejects(oldCall(old),error('MODULE_SERVICE_AUTHENTICATION_REQUIRED',401));
    await asActor({...actor,permissions:[v1.permission]},async()=>{
      assert.deepEqual(await oldCall(old),{source:'app.legacy',operation:'read',version:legacy.version,input:{x:1}});
      assert.equal((await oldCall(client)).version,legacy.version);
      await assert.rejects(callV2(),error('MODULE_SERVICE_PERMISSION_DENIED',403));
      await assert.rejects(client.runtime.invoke(supplier,legacy.id,legacy.version,'extra',{}),error('MODULE_SERVICE_OPERATION_DENIED',403));
    });
    await asActor({...actor,permissions:[v2.permission]},async()=>{
      assert.equal((await callV2()).version,modern.version);
      assert.equal((await callV2('extra')).operation,'extra');
      await assert.rejects(oldCall(client),error('MODULE_SERVICE_PERMISSION_DENIED',403));
      await assert.rejects(old.runtime.invoke(supplier,modern.id,modern.version,'extra',{}),error('MODULE_SERVICE_OPERATION_DENIED',403));
    });
    assert.deepEqual(calls,[legacy.version,legacy.version,modern.version,modern.version]);
  }
});

test('all versions publish atomically and an older partner remains usable through v1', async () => {
  const registry = createModuleServicesRegistry();
  const client = consumer(registry);
  const old = registry.stage(supplier,manifest(supplier,[legacy]));
  old.runtime.register(legacy.id,{version:legacy.version,async invoke(){return 'original'}});
  old.activate();
  const pending = registry.stage(supplier,manifest(supplier,[modern,legacy]));
  const next = {version:modern.version,async invoke(){return 'next'}};
  assert.throws(()=>pending.runtime.register(legacy.id,{...next,version:'example.receipt/v3'}),error('MODULE_SERVICE_DECLARATION_REQUIRED',403));
  pending.runtime.register(modern.id,next);
  assert.throws(()=>pending.runtime.register(modern.id,next),error('MODULE_SERVICE_REGISTRATION_CLOSED',409));
  assert.throws(()=>pending.activate(),error('MODULE_SERVICE_PROVIDER_MISSING',500));
  await asActor(actor,async()=>{
    const callV2 = () => client.runtime.invoke(supplier,modern.id,modern.version,'read',{});
    await assert.rejects(callV2(),error('MODULE_SERVICE_VERSION_UNSUPPORTED',409));
    assert.equal(await oldCall(client),'original');
    pending.runtime.register(legacy.id,{version:legacy.version,async invoke(){return 'compatible'}});
    assert.throws(()=>pending.activate(),error('MODULE_SERVICE_PROVIDER_ALREADY_ACTIVE',409));
    await assert.rejects(callV2(),error('MODULE_SERVICE_VERSION_UNSUPPORTED',409));
    assert.equal(await oldCall(client),'original');
    old.dispose();
    await assert.rejects(oldCall(client),error('MODULE_SERVICE_UNAVAILABLE',503));
    pending.activate();
    old.dispose(); // repeated cleanup of the previous owner cannot remove a new owner
    assert.equal(await callV2(),'next');
    assert.equal(await oldCall(client),'compatible');
    pending.dispose();
    await assert.rejects(callV2(),error('MODULE_SERVICE_UNAVAILABLE',503));
    await assert.rejects(oldCall(client),error('MODULE_SERVICE_UNAVAILABLE',503));
  });
});

test('deactivation cancels in-flight calls to both versions even after a new owner has activated', async () => {
  const registry = createModuleServicesRegistry();
  const client = consumer(registry);
  const offers = [legacy,modern];
  const before = registry.stage(supplier,manifest(supplier,offers));
  const after = registry.stage(supplier,manifest(supplier,offers));
  const releases:Array<()=>void> = [];
  for (const {id,version} of offers) {
    before.runtime.register(id,{version,async invoke(){await new Promise<void>(resolve=>releases.push(resolve));return 'stale'}});
    after.runtime.register(id,{version,async invoke(){return version}});
  }
  before.activate();
  await asActor(actor,async()=>{
    const rejected = offers.map(({id,version})=>assert.rejects(
      client.runtime.invoke(supplier,id,version,'read',{}),error('MODULE_SERVICE_CALL_CANCELLED',503)));
    assert.equal(releases.length,2);
    before.dispose();
    after.activate();
    for (const resolve of releases) resolve();
    await Promise.all(rejected);
    assert.equal(await oldCall(client),legacy.version);
    client.dispose();
    await assert.rejects(oldCall(client),error('MODULE_SERVICE_CALLER_INACTIVE',503));
  });
});

test('privileged Core bridges call only their pinned versions and deny ordinary consumer access', async () => {
  const registry = createModuleServicesRegistry();
  const calls:string[] = [];
  function publish(key:string,id:string,name:string,operation:string,result:unknown) {
    const pinned = {id,version:name+'/v1',operations:[operation],...(id==='maintenance'?{control:true}:{})};
    const newer = {id,version:name+'/v2',operations:[operation]};
    const stage = registry.stage(key,manifest(key,[newer,pinned]));
    stage.runtime.register(id,{version:newer.version,async invoke(){throw Error('wrong service version')}});
    stage.runtime.register(id,{version:pinned.version,async invoke(_operation,_input,ctx){
      calls.push(ctx.sourceModule);
      ctx.assertActive();
      return result;
    }});
    stage.activate();
    return {provider:key,id,version:pinned.version,operations:[operation],permission:v1.permission};
  }
  const wants = [
    publish('addon.bonni-helfer','documentClassification','bonni.document-classification','classify',{kind:'TILL',reason:'clear'}),
    publish('addon.docker','archiveTools','bonni.archive-tools','capability',{installed:true,available:true}),
    publish('app.member','memberArea','bonni.member-area','status',{enabled:false}),
    publish('addon.capture','maintenance','bonni.module-maintenance','status',{ok:true}),
  ];
  const client = consumer(registry,wants);
  await asActor(actor,async()=>{
    for (const {provider,id,version,operations} of wants) {
      await assert.rejects(client.runtime.invoke(provider,id,version,operations[0]!,{}),error('MODULE_SERVICE_OPERATION_DENIED',403));
    }
    assert.deepEqual(await registry.invokeDocumentClassification('alice',{pages:[1]}),{kind:'TILL',reason:'clear'});
    assert.deepEqual(await registry.invokeArchiveTools('alice','capability'),{installed:true,available:true});
    assert.deepEqual(await registry.invokeMemberArea('app.member','alice','status'),{enabled:false});
    await assert.rejects(registry.invokeControl('addon.capture','status'),error('MODULE_SERVICE_PERMISSION_DENIED',403));
  });
  await asActor({...actor,roles:['ADMIN']},async()=>{
    assert.deepEqual(await registry.invokeControl('addon.capture','status'),{ok:true});
  });
  assert.deepEqual(calls,['core.document-archive','core.archive-tools','core.member-area','core.control-center']);
});

test('erasure host selects a supported version before checking operations and never retries a denied operation on v2', async () => {
  const registry = createModuleServicesRegistry();
  const offers = [2,3,4].map(n=>({id:'accountErasure',version:'bonni.account-erasure/v'+n,
    operations:n===3?['inspect']:['inspect','erase']}));
  const stage = registry.stage(supplier,manifest(supplier,offers));
  const calls:string[] = [];
  for (const {id,version} of offers) {
    const provider:ModuleServiceProvider = {version, async invoke() {calls.push(version);return version}};
    stage.runtime.register(id,provider);
  }
  stage.activate();
  assert.equal(await registry.cycleAccountErasure(supplier,'inspect',{},'admin'),'bonni.account-erasure/v3');
  await assert.rejects(registry.cycleAccountErasure(supplier,'erase',{},'admin'),error('ERASURE_PARTICIPANT_UNAVAILABLE',503));
  assert.deepEqual(calls,['bonni.account-erasure/v3']);
});
