import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createPostgresCohortRestoreDriver} from '../apps/backend/scripts/backup/postgres-cohort-driver.mjs';
import type {PostgresRestorePlan,RestoreTargetInput,BoundRestoreTarget,StagedRestoreTarget} from '../apps/backend/scripts/backup/postgres-restore-driver.mjs';
function fixture(){
 const events:string[]=[],state=new Map(['alpha','beta'].map(key=>[key,{named:false,released:false,loseCatalog:false,loseRelease:false,value:'original'}]));
 const configurations={alpha:{maintenanceUrl:'alpha',tools:{pgRestore:'/test/pg_restore',psql:'/test/psql'}},beta:{maintenanceUrl:'beta',tools:{pgRestore:'/test/pg_restore',psql:'/test/psql'}}};
 const factory=(options:{maintenanceUrl:string;deferRelease?:boolean})=>{
  const key=options.maintenanceUrl,live=state.get(key)!;assert.equal(options.deferRelease,true);
  return{inspect:async(targets:RestoreTargetInput[])=>targets.map(target=>({...target,clusterId:key==='alpha'?'1':'2',originalOid:40,owner:'owner',ownerOid:10,acl:[],connectionLimit:-1,security:[],securityHash:'a'.repeat(64),encoding:'UTF8',collate:'C',ctype:'C',provider:'c',settings:[]})),
   acquire:async()=>{events.push('lock:'+key);return async()=>{events.push('unlock:'+key);};},
   publicationState:async()=>live.named?'published' as const:'original' as const,
   releaseState:async()=>live.released?'released' as const:'closed' as const,
   fence:async()=>{events.push('fence:'+key);},
   stage:async(plan:PostgresRestorePlan,target:BoundRestoreTarget)=>({key:target.key,originalOid:40,shadowOid:50,shadowDatabase:'shadow_'+key,quarantineDatabase:'old_'+key,receipt:{opId:plan.opId}}),
   publish:async()=>{events.push('catalog:'+key);live.named=true;live.value='restored';if(live.loseCatalog){live.loseCatalog=false;throw Error('catalog ACK lost');}},
   verifyPublication:async(plan:PostgresRestorePlan)=>{assert.equal(live.named,true);events.push('verify:'+key);return{verified:true,planHash:plan.planHash};},
   releasePublished:async()=>{assert.ok([...state.values()].every(s=>s.named));events.push('release:'+key);live.released=true;if(live.loseRelease){live.loseRelease=false;throw Error('release ACK lost');}},
   verify:async(plan:PostgresRestorePlan)=>{assert.equal(live.named&&live.released,true);return{verified:true,planHash:plan.planHash};},
  };
 };
 const create=()=>{const options={maintenanceProfiles:configurations,driverFactory:factory};return createPostgresCohortRestoreDriver(options);};
 return{events,state,create};
}
async function prepare(f:ReturnType<typeof fixture>){
 const driver=f.create(),targets=await driver.inspect(['alpha','beta'].map(clusterKey=>({key:clusterKey,database:'business',dumpPath:'/test/source.dump',dumpSha256:'b'.repeat(64),domains:['core'],clusterKey})));
 const plan={opId:randomUUID(),planHash:'c'.repeat(64),manifestHash:'d'.repeat(64),targets};return{driver,plan};
}
test('all cluster catalogs are new before any credentials reconnect, including a lost first catalog ACK',async()=>{
 const f=fixture(),{driver,plan}=await prepare(f);let release=await driver.acquire(plan);const staged:StagedRestoreTarget[]=[];
 try{
  await driver.fence(plan);for(const target of plan.targets)staged.push(await driver.stage(plan,target));
  f.state.get('alpha')!.loseCatalog=true;await assert.rejects(driver.publish(plan,staged),/catalog ACK lost/);
  assert.equal(f.state.get('alpha')!.named,true);assert.ok([...f.state.values()].every(s=>!s.released));await release();
  const resumed=f.create();release=await resumed.acquire(plan);assert.equal(await resumed.publicationState(plan,staged),'publishing');
  await resumed.publish(plan,staged);assert.equal((await resumed.verify(plan,staged)).verified,true);
  const firstRelease=f.events.findIndex(s=>s.startsWith('release:')),lastCatalog=f.events.findLastIndex(s=>s.startsWith('catalog:'));assert.ok(firstRelease>lastCatalog);
 }finally{await release();}
});
test('lost release ACK resumes forward and preserves writes already accepted by a released cluster',async()=>{
 const f=fixture(),{driver,plan}=await prepare(f);let release=await driver.acquire(plan);const staged:StagedRestoreTarget[]=[];
 try{
  await driver.fence(plan);for(const target of plan.targets)staged.push(await driver.stage(plan,target));
  f.state.get('alpha')!.loseRelease=true;await assert.rejects(driver.publish(plan,staged),/release ACK lost/);
  f.state.get('alpha')!.value='new accepted write';const count=f.events.length;await release();
  const resumed=f.create();release=await resumed.acquire(plan);assert.equal(await resumed.publicationState(plan,staged),'publishing');await resumed.publish(plan,staged);
  assert.equal(f.state.get('alpha')!.value,'new accepted write');assert.ok(!f.events.slice(count).some(s=>s.startsWith('catalog:')||s.startsWith('fence:')));
  assert.equal(await resumed.publicationState(plan,staged),'published');
 }finally{await release();}
});
