import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseAppRealtimeAdmissionCommand } from '../apps/backend/scripts/backup/app-realtime-maintenance-command.mjs';
const { executeLocalAppRealtimeAdmission } = await import(new URL('../apps/backend/scripts/setup/local-source-update-supervisor.mjs', import.meta.url).href);

test('explicit admission requires one finite UUID flag and cannot combine with automatic boot gates', () => {
 const id=randomUUID();assert.deepEqual(parseAppRealtimeAdmissionCommand(['--realtime-admit='+id]),{operationId:id});
 assert.equal(parseAppRealtimeAdmissionCommand([]),null);assert.equal(parseAppRealtimeAdmissionCommand(['--once']),null);
 for(const args of [['--realtime-admit'],['--realtime-admit=true'],['--realtime-admit=../file'],['--realtime-admit='+id,'--once'],['--realtime-admit='+id,'--realtime-admit='+id]])
  assert.throws(()=>parseAppRealtimeAdmissionCommand(args),{code:'APP_REALTIME_COMMAND_INVALID'});
});
async function localFixture(t:TestContext){
 const root=await mkdtemp(path.join(tmpdir(),'bonni-local-admission-command-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const controlRoot=path.join(root,'control'),storageRoot=path.join(root,'storage');await mkdir(controlRoot,{mode:0o700});await mkdir(storageRoot,{mode:0o700});
 const lease={pid:process.pid,instanceId:randomUUID(),startedAt:new Date().toISOString()},events:string[]=[];let owned=true,calls=0;
 const supervisor={productRoot:root,controlRoot,programRoot:path.join(root,'program'),requestPath:path.join(controlRoot,'request.json'),processingPath:path.join(controlRoot,'request.processing.json'),pendingPath:path.join(controlRoot,'pending.json'),
  restoreContext:{storageRoot,environment:{CHECKPOINT_DISABLE:'1'}},restoreInProgress:false,busy:false,activeWorkflowPromise:null,localRunCutover:null,localRunEnabled:false,
  supervisorLockReceipt:lease,readSupervisorLock:async()=>owned?lease:{...lease,instanceId:randomUUID()},
  backendChild:{pid:12345} as {pid:number}|null,candidateChild:{pid:12346} as {pid:number}|null,backendShutdownFailure:null,
  backendGracefulTimeoutMs:1000,localRunProxy:{status:()=>({mode:'active'}),fence(){events.push('fence');},drain:async()=>{events.push('drain');return{drained:true,pending:{requests:0}};}},
  stopCandidateBackend:async()=>{events.push('stop-candidate');supervisor.candidateChild=null;},stopBackend:async()=>{events.push('stop-active');supervisor.backendChild=null;},
  waitForPreviousCoreChildExit:async()=>{events.push('verify-stop');},resolveActiveLaunchPlan:async()=>({cwd:path.join(root,'program/SYSTEM/backend')}),
 };
 const publisher=async(_context:unknown)=>({publishInitialAppRealtimeAdmission:async(programRoot:string,options:{operationId:string;verifyWritersStopped:()=>Promise<void>})=>{
  calls++;assert.equal(programRoot,supervisor.programRoot);await options.verifyWritersStopped();events.push('publish');await options.verifyWritersStopped();return{published:true,operationId:options.operationId,planHash:'a'.repeat(64)};
 }});
 return{root,supervisor,publisher,events,calls:()=>calls,loseLease:()=>{owned=false;}};
}
test('local explicit host admission verifies its singleton lease and drains both writers before publication',async t=>{
 const f=await localFixture(t),id=randomUUID();const result=await executeLocalAppRealtimeAdmission(f.supervisor,id,{createRuntime:f.publisher});
 assert.equal(result.published,true);assert.equal(f.calls(),1);assert.ok(f.events.indexOf('drain')<f.events.indexOf('stop-active'));assert.ok(f.events.indexOf('stop-active')<f.events.indexOf('publish'));
 assert.equal(f.supervisor.backendChild,null);assert.equal(f.supervisor.candidateChild,null);assert.equal(f.supervisor.restoreInProgress,false);
 await assert.rejects(access(path.join(f.supervisor.controlRoot,'realtime-admission-job.json')),{code:'ENOENT'});
});
test('lost local lease, pending update and sticky native Capture each prevent admission',async t=>{
 await t.test('lease',async t=>{const f=await localFixture(t);f.loseLease();await assert.rejects(executeLocalAppRealtimeAdmission(f.supervisor,randomUUID(),{createRuntime:f.publisher}),{code:'SUPERVISOR_LOCK_LOST'});assert.equal(f.calls(),0);});
 await t.test('update',async t=>{const f=await localFixture(t);await writeFile(f.supervisor.processingPath,'{}');await assert.rejects(executeLocalAppRealtimeAdmission(f.supervisor,randomUUID(),{createRuntime:f.publisher}),{code:'RESTORE_UPDATE_CONFLICT'});assert.equal(f.calls(),0);});
 await t.test('native Capture',async t=>{const f=await localFixture(t);await mkdir(path.join(f.supervisor.restoreContext.storageRoot,'system'));await writeFile(path.join(f.supervisor.restoreContext.storageRoot,'system/native-capture-present'),'present');await assert.rejects(executeLocalAppRealtimeAdmission(f.supervisor,randomUUID(),{createRuntime:f.publisher}),{code:'CAPTURE_EXTERNAL_QUIESCENCE_REQUIRED'});assert.equal(f.calls(),0);assert.ok(f.supervisor.backendChild);});
});
test('an interrupted local publication preserves its explicit UUID and keeps normal startup fenced',async t=>{
 const f=await localFixture(t),id=randomUUID();
 await assert.rejects(executeLocalAppRealtimeAdmission(f.supervisor,id,{createRuntime:async()=>({publishInitialAppRealtimeAdmission:async()=>{throw Object.assign(Error('interrupted'),{code:'SYNTHETIC_INTERRUPTED'});}})}),{code:'SYNTHETIC_INTERRUPTED'});
 assert.equal(f.supervisor.restoreInProgress,false);await access(path.join(f.supervisor.controlRoot,'realtime-admission-job.json'));
 await assert.rejects(executeLocalAppRealtimeAdmission(f.supervisor,randomUUID(),{createRuntime:f.publisher}),{code:'APP_REALTIME_ADMISSION_INCOMPLETE'});
 assert.equal((await executeLocalAppRealtimeAdmission(f.supervisor,id,{createRuntime:f.publisher})).published,true);
});
