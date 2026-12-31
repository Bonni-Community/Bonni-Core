import { withDiagnosticRequest } from '../apps/backend/dist/core/logger/diagnostic-context.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createBarRealtimeProviderBroker } from '../apps/backend/dist/core/realtime/bar-realtime-provider.js';
import { createBarRealtime } from '../apps/backend/dist/core/realtime/bar-realtime.js';
const scope = 'stueberl.bar.open-tabs';
const streamId = 'c69a8182-e350-4ce8-806d-f0872fca6cce';
function fixture(now=Date.now()) {
  const identity: any={accountId:'member',loginName:'test',type:'MEMBER',roles:['module.app-stueberlapp.barkeeper'],permissions:[],allowedApps:['app.stueberlapp'],credentialRevision:1};
  const session: any={accountId:'member',sessionId:'session',credentialRevision:1,expiresAt:new Date(now+20000).toISOString()};
  const provider: any={scope,contractVersion:'bonni.bar-open-tabs/v2',generationReady:async()=>true,cursor:async()=>({scope,streamId,revision:'0'}),snapshot:async()=>({scope,streamId,revision:'0',type:'snapshot',generatedAt:new Date().toISOString(),validUntil:new Date(Date.now()+30000).toISOString(),data:{openBierdeckelByMember:{}}}),delta:async(q:any)=>({scope,streamId,revision:'0',type:'delta',afterRevision:q.afterRevision,reset:false,events:[],hasMore:false}),outbox:{pending:async()=>[],claim:async()=>null,delivered:async()=>true,retry:async()=>true,monitor:async()=>({pending:0,oldestAgeMs:0,warning:false})}};
  return {identity,session,provider};
}
test('provider is owner-scoped, staged, grant-checked, restore-gated and revoked on dispose', async()=>{
  const broker=createBarRealtimeProviderBroker({admitGeneration:async()=>true}), f=fixture();
  assert.throws(()=>broker.stage('app.kontorapp'),/OWNER_INVALID/);
  const runtime=broker.stage('app.stueberlapp'); runtime.runtime.register(f.provider);
  await assert.rejects(()=>broker.snapshot(f.identity,f.session),/MODULE_INACTIVE/); runtime.activate();
  await assert.rejects(()=>broker.snapshot({...f.identity,permissions:[],roles:[]},f.session),/FORBIDDEN/);
  await assert.rejects(()=>broker.snapshot(f.identity,{...f.session,credentialRevision:2}),/UNAUTHORIZED/);
  f.provider.generationReady=async()=>false; await assert.rejects(()=>broker.snapshot(f.identity,f.session),/GENERATION_UNCONFIRMED/);
  f.provider.generationReady=async()=>true; assert.equal((await broker.snapshot(f.identity,f.session)).revision,'0');
  await runtime.dispose(); await assert.rejects(()=>broker.snapshot(f.identity,f.session),/MODULE_INACTIVE/); await broker.dispose();
});
test('V2 delayed ticket upgrade uses remaining absolute session lease, not another full lease', async t=>{
  let time=Date.now(); const f=fixture(time),broker=createBarRealtimeProviderBroker({now:()=>time,admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp');
  runtime.runtime.register(f.provider); runtime.activate(); const server=createServer(),detach=broker.attach(server); server.listen(0,'127.0.0.1'); await once(server,'listening');
  const ticket=await broker.issue(f.identity,f.session,'https://bonni.test'); time+=14990;
  const durations:number[]=[],nativeTimeout=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',((handler:any,ms:any,...args:any[])=>{durations.push(ms);return nativeTimeout(handler,ms,...args);}) as any);
  const client=new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}${ticket.path}`,['bonni.v2','ticket.'+ticket.ticket],{origin:'https://bonni.test'});
  try { await once(client,'open'); assert.ok(durations.includes(5010),String(durations)); assert.ok(!durations.includes(20000),String(durations)); }
  finally {client.terminate();detach();server.close();await runtime.dispose();await broker.dispose();}
});
test('V2 generation check crossing the absolute lease deadline refuses upgrade',async()=>{
  let time=Date.now(); const f=fixture(time),broker=createBarRealtimeProviderBroker({now:()=>time,admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp'); runtime.runtime.register(f.provider);runtime.activate();
  const server=createServer(),detach=broker.attach(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  const ticket=await broker.issue(f.identity,f.session,'https://bonni.test'); f.provider.generationReady=async()=>{time+=21000;return true;};
  const client=new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}${ticket.path}`,['bonni.v2','ticket.'+ticket.ticket],{origin:'https://bonni.test'});
  try {await assert.rejects(once(client,'open'),/403/);}finally{client.terminate();detach();server.close();await runtime.dispose();await broker.dispose();}
});
test('V1 keeps its wire format while delayed upgrade no longer extends its 30s authorization lease',async t=>{
  let time=Date.now();t.mock.method(Date,'now',()=>time);const realtime=createBarRealtime(),server=createServer(),detach=realtime.attach(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  const ticket=realtime.issue('https://bonni.test');time+=14990;const durations:number[]=[],nativeTimeout=globalThis.setTimeout;t.mock.method(globalThis,'setTimeout',((handler:any,ms:any,...args:any[])=>{durations.push(ms);return nativeTimeout(handler,ms,...args);}) as any);
  const client=new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}${ticket.path}`,['bonni.v1','ticket.'+ticket.ticket],{origin:'https://bonni.test'});
  const first=once(client,'message');try{await once(client,'open');assert.deepEqual(JSON.parse(String((await first)[0])),{type:'invalidate',topic:'stueberl.bar',revision:0});assert.ok(durations.includes(15010),String(durations));}finally{client.terminate();detach();server.close();}
});

test('generation-readiness delays past session end cannot mint a fresh ticket or return snapshot data',async()=>{
  let time=Date.now();const f=fixture(time),broker=createBarRealtimeProviderBroker({now:()=>time,admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp');runtime.runtime.register(f.provider);runtime.activate();
  f.provider.generationReady=async()=>{time+=21000;return true;};
  try {await assert.rejects(()=>broker.issue(f.identity,f.session,'https://bonni.test'),/UNAUTHORIZED/);time-=21000;await assert.rejects(()=>broker.snapshot(f.identity,f.session),/UNAUTHORIZED/);}finally{await runtime.dispose();await broker.dispose();}
});

test('origin capability reads only server ALS UUID and returns null before activation or after dispose', async()=>{
  const broker=createBarRealtimeProviderBroker({admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp'),id='26599e24-64de-49e1-9795-5347b2c74d36';
  const context={requestId:id,method:'POST',path:'/api/apps/stueberlapp/bar/orders'};
  assert.equal(withDiagnosticRequest(context,()=>runtime.runtime.originRequestId()),null);runtime.activate();
  assert.equal((runtime.runtime.originRequestId as any)({headers:{'x-request-id':id},body:{originRequestId:id}}),null);
  assert.equal(withDiagnosticRequest(context,()=>(runtime.runtime.originRequestId as any)({originRequestId:'forged'})),id);
  assert.equal(withDiagnosticRequest({...context,requestId:'private forged value'},()=>runtime.runtime.originRequestId()),null);
  await runtime.dispose();assert.equal(withDiagnosticRequest(context,()=>runtime.runtime.originRequestId()),null);await broker.dispose();
});
test('provider throwing null during shared-engine delivery becomes RETRY with a fixed private-safe code', async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});const f=fixture(),broker=createBarRealtimeProviderBroker({admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp');
  const event:any={eventId:'26599e24-64de-49e1-9795-5347b2c74d36',sourceModule:'app.stueberlapp',domain:'stueberl',channel:'REALTIME',target:scope,contractVersion:'bonni.bar-open-tabs/v2',streamId,revision:1n,attemptCount:1,status:'PENDING'};
  let retried:any;f.provider.cursor=async()=>{throw null;};f.provider.outbox.pending=async()=>[event];f.provider.outbox.claim=async(_id:any,token:any)=>({...event,leaseToken:token,status:'LEASED'});
  f.provider.outbox.retry=async(...values:any[])=>{retried=values;event.status='RETRY';return true;};runtime.runtime.register(f.provider);runtime.activate();
  try {t.mock.timers.tick(1000);for(let i=0;i<4;i++)await new Promise<void>(done=>setImmediate(done));assert.equal(event.status,'RETRY');assert.equal(retried[3],'REALTIME_DELIVERY_FAILED');assert.equal(retried[4],false);}
  finally{await runtime.dispose();await broker.dispose();}
});
test('closed generation gate revokes V2 clients while valid transient metadata drains and V2 reads stay closed',async()=>{
  const f=fixture(),broker=createBarRealtimeProviderBroker({admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp');
  const event:any={eventId:'26599e24-64de-49e1-9795-5347b2c74d36',sourceModule:'app.stueberlapp',domain:'stueberl',channel:'REALTIME',target:scope,contractVersion:'bonni.bar-open-tabs/v2',streamId,revision:1n,attemptCount:1,status:'PENDING'};
  let finish!:()=>void;const delivered=new Promise<void>(done=>{finish=done;});let timeout:ReturnType<typeof setTimeout>|undefined;
  f.provider.cursor=async()=>({scope,streamId,revision:'1'});f.provider.outbox.pending=async()=>event.status==='PENDING'?[event]:[];
  f.provider.outbox.claim=async(_id:any,token:any)=>{event.status='LEASED';return{...event,leaseToken:token};};f.provider.outbox.delivered=async()=>{event.status='DELIVERED';finish();return true;};
  runtime.runtime.register(f.provider);runtime.activate();const server=createServer(),detach=broker.attach(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  const ticket=await broker.issue(f.identity,f.session,'https://bonni.test'),client=new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}${ticket.path}`,['bonni.v2','ticket.'+ticket.ticket],{origin:'https://bonni.test'});
  const notices:string[]=[];client.on('message',data=>notices.push(JSON.parse(String(data)).type));
  try {await once(client,'open');const closed=once(client,'close');f.provider.generationReady=async()=>false;
    await assert.rejects(()=>broker.issue(f.identity,f.session,'https://bonni.test'),/GENERATION_UNCONFIRMED/);
    await assert.rejects(()=>broker.snapshot(f.identity,f.session),/GENERATION_UNCONFIRMED/);await closed;
    await Promise.race([delivered,new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(Error('delivery timeout')),3000);})]);clearTimeout(timeout);
    assert.equal(event.status,'DELIVERED');assert.deepEqual(await f.provider.outbox.pending(),[]);assert.ok(!notices.includes('invalidate'));
    await assert.rejects(()=>broker.delta(f.identity,f.session,{streamId,afterRevision:'0',limit:1000}),/GENERATION_UNCONFIRMED/);
  }finally{clearTimeout(timeout);client.terminate();detach();server.close();await runtime.dispose();await broker.dispose();}
});
test('closed V2 cannot silently ACK a future revision or an event belonging to another app',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});const f=fixture(),broker=createBarRealtimeProviderBroker({admitGeneration:async()=>true}),runtime=broker.stage('app.stueberlapp');
  const base:any={eventId:'26599e24-64de-49e1-9795-5347b2c74d36',sourceModule:'app.stueberlapp',domain:'stueberl',channel:'REALTIME',target:scope,contractVersion:'bonni.bar-open-tabs/v2',streamId,revision:1n,attemptCount:1,status:'PENDING'};
  const events=[{...base},{...base,eventId:'bffb04e6-7417-47f3-9359-5b63f7040900',sourceModule:'app.kontorapp',revision:0n}];
  f.provider.generationReady=async()=>false;f.provider.outbox.pending=async()=>events;f.provider.outbox.claim=async(id:string,token:string)=>({...events.find(e=>e.eventId===id),leaseToken:token,status:'LEASED'});
  const rejected:any[]=[];f.provider.outbox.retry=async(...values:any[])=>{rejected.push(values);return true;};runtime.runtime.register(f.provider);runtime.activate();
  try{t.mock.timers.tick(1000);for(let i=0;i<4;i++)await new Promise<void>(done=>setImmediate(done));assert.deepEqual(rejected.map(v=>[v[3],v[4]]),[['REALTIME_EVENT_REVISION_INVALID',true],['REALTIME_EVENT_INVALID',true]]);}finally{await runtime.dispose();await broker.dispose();}
});
