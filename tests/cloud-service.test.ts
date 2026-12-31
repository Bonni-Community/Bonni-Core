import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {cloudFixture,ALICE,BOB,INPUT,ACCESS,REFRESH} from './cloud-fixture.js';
import {createCloudConnectionService} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-service.js';
import {createCloudRepository,erasePersonalCloudConnections,verifyPersonalCloudConnectionsErased} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-repository.js';
import {CloudClientError} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-contracts.js';
import {cloudItemPath,cloudNamePath} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-paths.js';

test('OAuth grant and connected token records are sealed, CUID-scoped and absent from every public DTO',async t=>{
 const f=cloudFixture(t),grant=await f.service.start(ALICE,INPUT),pending=f.rows.get(`personal-cloud-grant:${ALICE}:${grant.grantId}`);
 assert.match(pending.secretEncrypted,/^mpd1\./);assert.ok(!JSON.stringify(pending).includes(grant.state));
 const own=(await f.service.complete(ALICE,{grantId:grant.grantId,provider:'google',state:grant.state,code:'fixture-code'})).connection;
 assert.equal(f.rows.has(`personal-cloud-grant:${ALICE}:${grant.grantId}`),false);
 const stored=f.rows.get(`personal-cloud:${ALICE}:${own.id}`);assert.match(stored.tokensEncrypted,/^mpd1\./);
 assert.ok(!JSON.stringify(stored).includes(ACCESS)&&!JSON.stringify(stored).includes(REFRESH));
 await f.connect(BOB);const listing=await f.service.list(ALICE);assert.deepEqual(listing.connections.map(v=>v.id),[own.id]);
 for(const value of [grant,own,listing]){assert.ok(!JSON.stringify(value).includes(ACCESS));assert.ok(!JSON.stringify(value).includes('mpd1.'));assert.ok(!JSON.stringify(value).includes('fixture-client-secret'));}
 const before=f.calls.length;await assert.rejects(()=>f.service.listEntries(BOB,own.id,''),{code:'CLOUD_CONNECTION_NOT_FOUND'});assert.equal(f.calls.length,before);
});
test('wrong state/provider/owner and expired grants fail before exchange; cancellation is owner scoped',async t=>{
 const f=cloudFixture(t),g=await f.service.start(ALICE,INPUT);
 for(const change of [{state:'B'.repeat(43)},{provider:'box'},{grantId:randomUUID()}])await assert.rejects(()=>f.service.complete(ALICE,{grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code',...change}));
 await assert.rejects(()=>f.service.complete(BOB,{grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code'}));
 await f.service.cancel(BOB,g.grantId);assert.ok(f.rows.has(`personal-cloud-grant:${ALICE}:${g.grantId}`));
 f.setTime('2026-12-19T10:10:01Z');await assert.rejects(()=>f.service.complete(ALICE,{grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code'}),{code:'CLOUD_GRANT_INVALID'});
 assert.equal(f.calls.length,0);await f.service.cancel(ALICE,g.grantId);assert.equal(f.rows.size,0);
});
test('competing completion consumes grant once before exchange; failed exchange/probe never creates a drive',async t=>{
 const f=cloudFixture(t),g=await f.service.start(ALICE,INPUT),input={grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code'};
 const outcomes=await Promise.allSettled([f.service.complete(ALICE,input),createCloudConnectionService(f.options).complete(ALICE,input)]);
 assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1);assert.equal(f.calls.filter(v=>v==='exchange').length,1);
 const h=cloudFixture(t),g2=await h.service.start(ALICE,INPUT);h.oauth.exchange=async()=>{throw new Error('private provider response');};
 await assert.rejects(()=>h.service.complete(ALICE,{grantId:g2.grantId,provider:g2.provider,state:g2.state,code:'fixture-code'}));assert.equal(h.rows.size,0);
 const j=cloudFixture(t),g3=await j.service.start(ALICE,INPUT);j.transport.probe=async()=>{throw new CloudClientError('CLOUD_AUTH_FAILED');};
 await assert.rejects(()=>j.service.complete(ALICE,{grantId:g3.grantId,provider:g3.provider,state:g3.state,code:'fixture-code'}));assert.equal(j.rows.size,0);
});
test('operator config changes invalidate pending grants and missing config never returns fake connected state',async t=>{
 const f=cloudFixture(t);await assert.rejects(()=>f.service.start(ALICE,{...INPUT,provider:'box'}),{code:'CLOUD_CONFIGURATION_REQUIRED'});
 const g=await f.service.start(ALICE,INPUT);f.env.BONNI_CLOUD_GOOGLE_CLIENT_SECRET='changed-fixture-secret';
 await assert.rejects(()=>f.service.complete(ALICE,{grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code'}),{code:'CLOUD_GRANT_INVALID'});assert.equal(f.calls.length,0);
});
test('token ciphertext is bound to account/connection and raw stored metadata cannot leak extra fields',async t=>{
 const f=cloudFixture(t),a=await f.connect(ALICE),b=await f.connect(BOB),ar=f.rows.get(`personal-cloud:${ALICE}:${a.id}`),br=f.rows.get(`personal-cloud:${BOB}:${b.id}`);
 br.tokensEncrypted=ar.tokensEncrypted;const before=f.calls.length;await assert.rejects(()=>f.service.testSaved(BOB,b.id),{code:'CLOUD_STORAGE_UNAVAILABLE'});assert.equal(f.calls.length,before);
 ar.config.accessToken=ACCESS;ar.config.credentials={password:'forbidden'};const text=JSON.stringify(await f.service.list(ALICE));assert.ok(!text.includes(ACCESS)&&!text.includes('forbidden'));
});
test('expired token refresh is CAS serialized across services; rotation updates one encrypted version and never replays mutations',async t=>{
 const f=cloudFixture(t),a=await f.connect();f.setTime('2026-12-19T11:00:01Z');
 let release!:()=>void,entered!:()=>void;const wait=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{entered=r;});const refresh=f.oauth.refresh;
 f.oauth.refresh=async(...args)=>{entered();await wait;return refresh(...args);};
 const first=f.service.listEntries(ALICE,a.id,'');await ready;
 await assert.rejects(()=>createCloudConnectionService(f.options).listEntries(ALICE,a.id,''),{code:'CLOUD_REFRESH_IN_PROGRESS'});release();await first;
 assert.equal(f.calls.filter(v=>v==='refresh').length,1);const row=f.rows.get(`personal-cloud:${ALICE}:${a.id}`);assert.equal(row.tokenVersion,2);assert.equal(row.revision,3);assert.equal(row.refreshPending,undefined);
 f.transport.upload=async()=>{throw new CloudClientError('CLOUD_AUTH_FAILED');};await assert.rejects(()=>f.service.upload(ALICE,a.id,cloudNamePath('','new.txt'),Buffer.from('x')),{code:'CLOUD_AUTH_FAILED'});
 assert.equal(f.calls.filter(v=>v==='refresh').length,1);assert.equal((await f.service.list(ALICE)).connections[0]!.reconnectRequired,true);
});
test('uncertain failed refresh remains blocked; no automatic lease takeover or stale refresh reuse',async t=>{
 const f=cloudFixture(t),a=await f.connect();f.setTime('2026-12-19T11:00:01Z');let count=0;
 f.oauth.refresh=async()=>{count++;throw new Error('provider connection interrupted after rotation');};
 await assert.rejects(()=>f.service.testSaved(ALICE,a.id));await assert.rejects(()=>f.service.testSaved(ALICE,a.id),{code:'CLOUD_RECONNECT_REQUIRED'});assert.equal(count,1);
});
test('strict config and personal-account checks reject caller ownership, terminals and revoked accounts before wire',async t=>{
 const f=cloudFixture(t);for(const field of ['ownerId','tenantId','tokens','accessToken','clientSecret'])await assert.rejects(()=>f.service.start(ALICE,{...INPUT,[field]:'other'}),{code:'CLOUD_CONFIG_INVALID'});
 for(const patch of [{isActive:false},{type:'TERMINAL'},{personId:null}]){const original=structuredClone(f.accounts.get(ALICE)!);Object.assign(f.accounts.get(ALICE)!,patch);await assert.rejects(()=>f.service.start(ALICE,INPUT));f.accounts.set(ALICE,original);}assert.equal(f.calls.length,0);
 const g=await f.service.start(ALICE,INPUT);f.transport.probe=async()=>{f.accounts.get(ALICE)!.isActive=false;return {ok:true,checkedAt:'2026-12-19T10:00:00Z'};};
 await assert.rejects(()=>f.service.complete(ALICE,{grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code'}),{code:'CLOUD_ACCOUNT_INACTIVE'});assert.equal([...f.rows.keys()].filter(k=>k.startsWith('personal-cloud:')).length,0);
});
test('metadata CAS, read-only and folder-delete guards preserve original tokens and never mutate remote folders',async t=>{
 const f=cloudFixture(t),a=await f.connect(ALICE,{...INPUT,readOnly:true}),stored=structuredClone(f.rows.get(`personal-cloud:${ALICE}:${a.id}`));
 await assert.rejects(()=>f.service.upload(ALICE,a.id,cloudNamePath('','a'),Buffer.from('x')),{code:'CLOUD_READ_ONLY'});
 await assert.rejects(()=>f.service.remove(ALICE,a.id,cloudItemPath('','folder-id'),'directory'),{code:'CLOUD_DIRECTORY_DELETE_UNSUPPORTED'});
 await assert.rejects(()=>f.service.update(ALICE,a.id,{readOnly:false},1),{code:'CLOUD_REAUTHORIZATION_REQUIRED'});
 const results=await Promise.allSettled([f.service.update(ALICE,a.id,{name:'One'},1),f.service.update(ALICE,a.id,{name:'Two'},1)]);assert.equal(results.filter(v=>v.status==='fulfilled').length,1);
 const row=f.rows.get(`personal-cloud:${ALICE}:${a.id}`);assert.equal(row.tokensEncrypted,stored.tokensEncrypted);await assert.rejects(()=>f.service.disconnect(ALICE,a.id,1),{code:'CLOUD_REVISION_CONFLICT'});await f.service.disconnect(ALICE,a.id,2);
});
test('atomic quota admits one at99, legacy overflow remains listable, and all persistence paths fail closed without transaction support',async t=>{
 const f=cloudFixture(t),a=await f.connect(),template=f.rows.get(`personal-cloud:${ALICE}:${a.id}`);
 for(let n=0;n<98;n++){const id=randomUUID();f.rows.set(`personal-cloud:${ALICE}:${id}`,{...structuredClone(template),id});}
 const g1=await f.service.start(ALICE,INPUT),g2=await f.service.start(ALICE,INPUT);
 const results=await Promise.allSettled([g1,g2].map(g=>f.service.complete(ALICE,{grantId:g.grantId,provider:g.provider,state:g.state,code:'fixture-code'})));
 assert.equal(results.filter(v=>v.status==='fulfilled').length,1);assert.equal((results.find(v=>v.status==='rejected') as PromiseRejectedResult).reason.code,'CLOUD_CONNECTION_LIMIT');assert.equal((await f.service.list(ALICE)).connections.length,100);
 const extra=randomUUID();f.rows.set(`personal-cloud:${ALICE}:${extra}`,{...structuredClone(template),id:extra});assert.equal((await f.service.list(ALICE)).connections.length,101);
 const noTx=createCloudRepository({prisma:{account:f.prisma.account,systemSetting:f.prisma.systemSetting}});
 for(const action of [()=>noTx.create(ALICE,{...template,id:randomUUID()}),()=>noTx.replace(ALICE,{...template,revision:2},1),()=>noTx.remove(ALICE,a.id,1),()=>noTx.cancelGrant(ALICE,randomUUID())])await assert.rejects(action,{code:'CLOUD_STORAGE_UNAVAILABLE'});
});
test('erasure removes encrypted drives and pending grants inside caller transaction, rollback retains all and never contacts cloud',async t=>{
 const f=cloudFixture(t);await f.connect();await f.connect(BOB);await f.service.start(ALICE,INPUT);const before=structuredClone([...f.rows]),wire=f.calls.length;
 await assert.rejects(()=>f.prisma.$transaction(async tx=>{await erasePersonalCloudConnections(tx,[ALICE]);assert.equal(await verifyPersonalCloudConnectionsErased(tx,[ALICE]),true);throw new Error('rollback');},{isolationLevel:'Serializable'}));assert.deepEqual([...f.rows],before);
 await f.prisma.$transaction(tx=>erasePersonalCloudConnections(tx,[ALICE]),{isolationLevel:'Serializable'});assert.equal(await verifyPersonalCloudConnectionsErased(f.prisma,[ALICE]),true);assert.ok([...f.rows.keys()].some(k=>k.startsWith(`personal-cloud:${BOB}:`)));assert.equal(f.calls.length,wire);
});
