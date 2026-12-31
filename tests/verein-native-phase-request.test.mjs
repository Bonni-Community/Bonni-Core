import assert from 'node:assert/strict';
import test from 'node:test';
import {selectVereinNativePhaseRestoreRequest,vereinNativeRestorePhasePaths} from '../apps/backend/scripts/runtime/verein-dev43-native-request.mjs';
const operationId='11111111-1111-4111-8111-111111111111';
const binding={intentSha256:'a'.repeat(64),operationId,backupId:'backup-verein-'+operationId};
const root='/var/lib/bonni-transition-control/'+operationId+'/native';
const rejected={code:'VEREIN_TRANSITION_RESTORE_REQUEST_CHANGED'};
test('each rollback phase owns a different stable durable request and control state',()=>{
 const first=selectVereinNativePhaseRestoreRequest(null,{...binding,phase:'preserved'});
 assert.deepEqual(selectVereinNativePhaseRestoreRequest(JSON.parse(JSON.stringify(first)),{...binding,phase:'preserved'}),first);
 const second=selectVereinNativePhaseRestoreRequest(null,{...binding,phase:'injected-failure'});
 assert.notEqual(first.requestId,second.requestId);assert.equal(first.backupId,second.backupId);assert.equal(first.transitionIntentSha256,second.transitionIntentSha256);
 assert.deepEqual(selectVereinNativePhaseRestoreRequest(JSON.parse(JSON.stringify(second)),{...binding,phase:'injected-failure'}),second);
 const a=vereinNativeRestorePhasePaths(root,'preserved'),b=vereinNativeRestorePhasePaths(root,'injected-failure');
 assert.ok(Object.isFrozen(a));assert.ok(Object.isFrozen(first));
 for(const field of ['controlRoot','requestRoot','gateFile'])assert.notEqual(a[field],b[field]);
 assert.equal(a.requestRoot,root+'/roundtrips/preserved/requests');assert.equal(b.controlRoot,root+'/roundtrips/injected-failure');
});
test('copying a completed first-phase request into the failure phase is rejected',()=>{
 const request=selectVereinNativePhaseRestoreRequest(null,{...binding,phase:'preserved'});
 assert.throws(()=>selectVereinNativePhaseRestoreRequest(request,{...binding,phase:'injected-failure'}),rejected);
 for(const altered of [{...request,transitionRestorePhase:'arbitrary'},{...request,unknown:true},{...request,transitionIntentSha256:'b'.repeat(64)},{...request,backupId:'backup-other'},{...request,transitionOperationId:'22222222-2222-4222-8222-222222222222'}])assert.throws(()=>selectVereinNativePhaseRestoreRequest(altered,{...binding,phase:'preserved'}),rejected);
});
test('only the fixed phases below the verified Root control path are addressable',()=>{
 for(const phase of [undefined,null,'','../../promote','recover','preserved/requests']){
  assert.throws(()=>selectVereinNativePhaseRestoreRequest(null,{...binding,phase}),rejected);
  assert.throws(()=>vereinNativeRestorePhasePaths(root,phase),rejected);
 }
 for(const value of ['/tmp/any-root','relative','/var/lib/bonni-transition-control/'+operationId+'/native/','/var/lib/bonni-transition-control/'+operationId+'/native/../other'])assert.throws(()=>vereinNativeRestorePhasePaths(value,'preserved'),rejected);
});

test('post-probe restore has a third fresh request and private Native state',()=>{
 const phase='old-runtime-probe',probe=selectVereinNativePhaseRestoreRequest(null,{...binding,phase});
 const prior=selectVereinNativePhaseRestoreRequest(null,{...binding,phase:'injected-failure'});
 assert.notEqual(probe.requestId,prior.requestId);
 assert.deepEqual(selectVereinNativePhaseRestoreRequest(JSON.parse(JSON.stringify(probe)),{...binding,phase}),probe);
 assert.throws(()=>selectVereinNativePhaseRestoreRequest(prior,{...binding,phase}),rejected);
 assert.equal(vereinNativeRestorePhasePaths(root,phase).requestRoot,root+'/roundtrips/old-runtime-probe/requests');
});
