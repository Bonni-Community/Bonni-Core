import assert from 'node:assert/strict';
import test from 'node:test';
import {stageSignedStueberlDev43Transition} from '../apps/backend/dist/platform/module-manager/distribution/stueberl-dev43-transition.js';
import {createVereinTransitionStageLifetime} from '../apps/backend/dist/platform/module-manager/distribution/verein-transition-stage-lifetime.js';
import {openVereinNativeCloneCohort,assertVereinNativeCloneCohort} from '../apps/backend/scripts/runtime/verein-dev43-native-cohort.mjs';
import {rehearseVereinDev43Transition} from '../apps/backend/scripts/runtime/verein-dev43-transition.mjs';
import {selectVereinNativeRestoreRequest} from '../apps/backend/scripts/runtime/verein-dev43-native-request.mjs';

test('ordinary runtime identity cannot enter Root-only transition staging',async()=>{
 if(process.getuid?.()===0)throw new Error('This isolation assertion must run as an ordinary runtime identity, not Root.');
 let fenceCalled=false;
 await assert.rejects(stageSignedStueberlDev43Transition({envelope:{ok:true},observedSourceEvidence:{} as never,observedTargetImageId:'sha256:'+String(0).repeat(64),assertWriterFence:async()=>{fenceCalled=true;}}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
 assert.equal(fenceCalled,false);
});

test('ordinary runtime cannot enter native cohort or rehearsal before private imports',async()=>{
 if(process.getuid?.()===0)throw new Error('Root-only denial assertion needs ordinary runtime identity.');
 let fenceCalled=false;const assertWriterFence=async()=>{fenceCalled=true;};
 for(const run of [()=>openVereinNativeCloneCohort({envelope:{ok:true},assertWriterFence}),
  ()=>rehearseVereinDev43Transition({envelope:{ok:true},observedSourceEvidence:{} as never,observedTargetImageId:'sha256:'+String(0).repeat(64),assertWriterFence})]){
  await assert.rejects(run(),(error:any)=>error?.code==='VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
 }
 assert.throws(()=>assertVereinNativeCloneCohort({ok:true}),(error:any)=>error?.code==='VEREIN_TRANSITION_NATIVE_COHORT_REQUIRED');
 assert.equal(fenceCalled,false);
});

test('one Stage cannot prepare twice or release its lock during an awaited preparation',async()=>{
 const lifetime=createVereinTransitionStageLifetime();
 let resume!:()=>void,mutations=0,lockReleased=false;
 const gate=new Promise<void>(resolve=>{resume=resolve;});
 const first=lifetime.prepare(async()=>{await gate;mutations++;return 'prepared';});
 await assert.rejects(lifetime.prepare(async()=>{mutations++;}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_STAGE_ALREADY_USED');
 await assert.rejects(lifetime.close(async()=>{lockReleased=true;}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_STAGE_PREPARING');
 assert.equal(lockReleased,false);resume();assert.equal(await first,'prepared');assert.equal(mutations,1);
 await lifetime.close(async()=>{lockReleased=true;});assert.equal(lockReleased,true);
 await assert.rejects(lifetime.prepare(async()=>{mutations++;}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_STAGE_ALREADY_USED');
 assert.equal(mutations,1);
});

test('failed Stage preparation consumes its attempt and permits one recovery close',async()=>{
 const lifetime=createVereinTransitionStageLifetime();let closes=0;
 await assert.rejects(lifetime.prepare(async()=>{throw new Error('injected-preparation-failure');}),/injected-preparation-failure/);
 await assert.rejects(lifetime.prepare(async()=>{}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_STAGE_ALREADY_USED');
 await lifetime.close(async()=>{closes++;});await lifetime.close(async()=>{closes++;});assert.equal(closes,1);
});

test('real replay work is reachable only once after successful preparation',async()=>{
 const lifetime=createVereinTransitionStageLifetime();let replayed=0;
 await assert.rejects(lifetime.replay(async()=>{replayed++;}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_REPLAY_NOT_READY');
 await lifetime.prepare(async()=>{});await lifetime.replay(async()=>{replayed++;});
 await assert.rejects(lifetime.replay(async()=>{replayed++;}),
  (error:any)=>error?.code==='VEREIN_TRANSITION_REPLAY_NOT_READY');
 assert.equal(replayed,1);await lifetime.close(async()=>{});
});

test('a failed native round resumes exactly its old request; a new round gets a fresh identity',()=>{
 const operationId='00000000-0000-4000-8000-000000000001',binding={operationId,intentSha256:'1'.repeat(64),backupId:'backup-verein-'+operationId};
 const first=selectVereinNativeRestoreRequest(null,binding),resumed=selectVereinNativeRestoreRequest(JSON.parse(JSON.stringify(first)),binding);
 assert.deepEqual(resumed,first);assert.equal(resumed.requestId,first.requestId);
 const next=selectVereinNativeRestoreRequest(null,binding);assert.notEqual(next.requestId,first.requestId);
 assert.throws(()=>selectVereinNativeRestoreRequest({...first,transitionIntentSha256:'2'.repeat(64)},binding),
  (error:any)=>error?.code==='VEREIN_TRANSITION_RESTORE_REQUEST_CHANGED');
 assert.throws(()=>selectVereinNativeRestoreRequest({...first,backupId:'backup-other'},binding),
  (error:any)=>error?.code==='VEREIN_TRANSITION_RESTORE_REQUEST_CHANGED');
});
