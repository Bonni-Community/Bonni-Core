import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod,lstat,symlink,link,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {watch} from 'node:fs';
type Json=Record<string,unknown>;
type Context={controlRoot:string;storageRoot:string;gateFile:string;backendRoot?:string;profileFile:string;environment:NodeJS.ProcessEnv};
type StopProof={verifyWritersStopped:()=>Promise<void>};
type Runtime={restore:(options:StopProof)=>Promise<{processed:boolean}>;publishLaunch:(root:string)=>Promise<unknown>;publishInitialAppRealtimeAdmission?:(root:string,options:StopProof&{operationId:string})=>Promise<Json>};
type Helper={inspect:()=>Promise<Json>;execute:(id:string)=>Promise<Json>;launch:()=>Promise<Json>;cutover:(command:string,id:string)=>Promise<Json>;verifyJob:(id:string,command?:string)=>Promise<Json>;realtimeAdmit:(id:string)=>Promise<Json>};
type Options={context:Context;jobRoot:string;programRoot:string;project:string;imageId:string;clock:()=>Date;ports:{runtimeFactory:(context:Context)=>Promise<Runtime>;backup:(context:Context,options:StopProof)=>Promise<{processed:boolean}>;capability:(context:Context)=>Promise<Json>;authority:(context:Context)=>Promise<{roots:{storageRoot:string;configurationRoot:string;runSystemRoot:string}}>}};
const helperUrl=new URL('../apps/backend/scripts/backup/docker-restore-helper.mjs',import.meta.url);
const {createDockerRestoreHelper,DOCKER_RESTORE_WRITERS,DOCKER_RESTORE_PROTOCOL}=await import(helperUrl.href) as {createDockerRestoreHelper:(options:Options)=>Helper;DOCKER_RESTORE_WRITERS:readonly string[];DOCKER_RESTORE_PROTOCOL:string};
type ComposeOptions={env?:Record<string,string>;timeoutMs?:number};
type Runner={config:{project:string;canonicalActiveImage:string;privateRoot:string;storageRoot:string;ipcRoot:string;transactionFencePath:string;activeEnvironmentPath:string;bootRecovery:boolean};assertLockOwnership:()=>Promise<void>;closeNetworkTransport:(reason:string)=>Promise<void>;openNetworkTransport:(reason:string)=>Promise<void>;startCanonicalActive:(version:string)=>Promise<void>;startEmergency:()=>Promise<void>;waitForHealth:(probe:()=>Promise<unknown>,slot:string,version:string,title:string)=>Promise<unknown>;docker:{imageId:(image:string)=>Promise<string>;compose:(args:readonly string[],options?:ComposeOptions)=>Promise<{stdout:string}>;stopRunningServiceContainers:(services:readonly string[])=>Promise<void>;runningServiceContainers:(services:readonly string[])=>Promise<readonly string[]>;health:(service:string)=>Promise<unknown>;proxyHealth:(service:string,slot:string)=>Promise<unknown>};runtimeDeactivationRequested:()=>Promise<boolean>;initialize:()=>Promise<void>;acquireLock:()=>Promise<boolean>;releaseLock:()=>Promise<void>;claimedRequests:()=>Promise<unknown>;claimNextRequest:()=>Promise<unknown>;processLifecycleCommands:()=>Promise<unknown>;restoreBridge?:Bridge;lastHeartbeat:{status:string;message:string};heartbeat:()=>Promise<void>};
type Bridge={process:(runner:Runner)=>Promise<Json|null>;invoke:(runner:Runner,command:string,id?:string,imageId?:string)=>Promise<Json>;runJob:(runner:Runner,command?:string,payload?:Json,imageId?:string)=>Promise<Json>;stopped:(runner:Runner)=>Promise<void>;stop:(runner:Runner)=>Promise<void>;admitRealtime:(runner:Runner,id:string)=>Promise<Json>};
const {createDockerRestoreBridge,RESTORE_WRITERS}=await import(new URL('../apps/backend/src/system/update-runner/restore-bridge.mjs',import.meta.url).href) as {createDockerRestoreBridge:(options:{jobRoot:string;clock:()=>Date})=>Bridge;RESTORE_WRITERS:readonly string[]};
const {UpdateRunner}=await import(new URL('../apps/backend/src/system/update-runner/update-runner.mjs',import.meta.url).href) as {UpdateRunner:{prototype:{processNext:(this:Runner)=>Promise<Json>}}};
const image='sha256:'+'a'.repeat(64),project='bonni-controlled-fixture';
const writers=['runtime-proxy','backend-active','backend-emergency','backend-candidate','database-bootstrap','candidate-bootstrap','candidate-migrator','database-migrator','update-snapshot-create','update-snapshot-restore','update-snapshot-cleanup'];
async function save(file:string,value:unknown){await mkdir(path.dirname(file),{recursive:true,mode:0o700});await writeFile(file,JSON.stringify(value)+'\n',{mode:0o600});}
async function exists(file:string){return access(file).then(()=>true,error=>(error as NodeJS.ErrnoException).code==='ENOENT'?false:Promise.reject(error));}
async function fixture(t:TestContext){
 const root=await mkdtemp(path.join(tmpdir(),'bonni-docker-restore-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const context:Context={controlRoot:path.join(root,'control'),storageRoot:path.join(root,'storage'),gateFile:path.join(root,'gate','launch.json'),profileFile:path.join(root,'profile.json'),environment:{CHECKPOINT_DISABLE:'1'}};
 const jobRoot=path.join(root,'jobs'),programRoot=path.join(root,'program');for(const directory of [context.controlRoot,path.join(context.storageRoot,'system'),jobRoot])await mkdir(directory,{recursive:true,mode:0o700});
 let now=Date.parse('2026-12-25T12:00:00.000Z');const calls={authority:0,runtime:0,restore:0,backup:0,launch:0,capability:0,admission:0};
 const options:Options={context,jobRoot,programRoot,project,imageId:image,clock:()=>new Date(now),ports:{
  authority:async()=>{calls.authority++;return {roots:{storageRoot:context.storageRoot,configurationRoot:'/target-configuration',runSystemRoot:'/target-run-system'}};},capability:async()=>{calls.capability++;return {protocol:'bonni.restore-host/v1',ready:true,profileSha256:'c'.repeat(64),physicalKeys:['core-main']};},
  backup:async(_context,{verifyWritersStopped})=>{calls.backup++;await verifyWritersStopped();return {processed:true};},runtimeFactory:async()=>{calls.runtime++;return {restore:async({verifyWritersStopped})=>{calls.restore++;await verifyWritersStopped();return {processed:true};},publishLaunch:async()=>{calls.launch++;return {required:false};},publishInitialAppRealtimeAdmission:async(root,{operationId,verifyWritersStopped})=>{assert.equal(root,programRoot);await verifyWritersStopped();calls.admission++;await verifyWritersStopped();return{published:true,operationId,planHash:'d'.repeat(64)};}};}}};
 const helper=createDockerRestoreHelper(options),id=randomUUID();
 const job=(patch:Json={})=>save(path.join(jobRoot,id+'.json'),{protocol:DOCKER_RESTORE_PROTOCOL,id,command:'execute',project,imageId:image,services:DOCKER_RESTORE_WRITERS,writersStopped:true,updatedAt:new Date(now).toISOString(),expiresAt:new Date(now+15000).toISOString(),...patch});
 return{root,context,jobRoot,programRoot,options,helper,id,job,calls,clock:()=>new Date(now),advance:(ms:number)=>{now+=ms;},reset:()=>{for(const key of Object.keys(calls) as (keyof typeof calls)[])calls[key]=0;},noHost:()=>assert.deepEqual({authority:calls.authority,runtime:calls.runtime,restore:calls.restore,backup:calls.backup,launch:calls.launch},{authority:0,runtime:0,restore:0,backup:0,launch:0})};
}
async function runnerFixture(t:TestContext){
 const f=await fixture(t),events:string[]=[],composeCalls:{args:readonly string[];options:ComposeOptions|undefined}[]=[],proofs:Json[]=[];
 const state={running:[...RESTORE_WRITERS],lock:true,acquire:true,failLaunch:false,failExecute:false,protocol:DOCKER_RESTORE_PROTOCOL,lockLostAfterExecute:false,missingHelper:false};
 const runner:Runner={config:{project,canonicalActiveImage:'bonni-confirmed:active',privateRoot:path.join(f.root,'runner-private'),storageRoot:f.context.storageRoot,ipcRoot:path.join(f.root,'ipc'),transactionFencePath:path.join(f.root,'active-release','update-fence.json'),activeEnvironmentPath:path.join(f.root,'active-release','active.env'),bootRecovery:false},lastHeartbeat:{status:'idle',message:'fixture'},heartbeat:async()=>{},runtimeDeactivationRequested:async()=>false,
  initialize:async()=>{events.push('initialize');},acquireLock:async()=>{events.push('acquire-lock');return state.acquire;},releaseLock:async()=>{events.push('release-lock');},claimedRequests:async()=>{events.push('claimed-update');return [];},claimNextRequest:async()=>{events.push('claim-update');return null;},processLifecycleCommands:async()=>{events.push('update-lifecycle');return null;},assertLockOwnership:async()=>{events.push('lock');if(!state.lock)throw Object.assign(Error('FIXTURE_RUNNER_LOCK_LOST'),{code:'FIXTURE_RUNNER_LOCK_LOST'});},closeNetworkTransport:async()=>{events.push('network-close');},openNetworkTransport:async()=>{events.push('network-open');},startCanonicalActive:async version=>{events.push('start-active:'+version);},startEmergency:async()=>{events.push('start-emergency');},waitForHealth:async probe=>{events.push('wait-health');return probe();},
  docker:{imageId:async tag=>{assert.equal(tag,runner.config.canonicalActiveImage);events.push('image-id');return image;},runningServiceContainers:async services=>{if(services.length===1&&services[0]==='restore-helper'){events.push('verify-orphan-helper');return[];}assert.deepEqual(services,RESTORE_WRITERS);events.push('verify-writers');return state.running;},stopRunningServiceContainers:async services=>{if(services.length===1&&services[0]==='restore-helper'){events.push('stop-orphan-helper');return;}assert.deepEqual(services,RESTORE_WRITERS);events.push('stop-containers');state.running=[];},health:async()=>{events.push('active-health');return {ok:true};},proxyHealth:async()=>{events.push('proxy-health');return {ok:true};},
   compose:async(args,options)=>{composeCalls.push({args,options});if(args.includes('stop')){events.push('compose-stop');assert.deepEqual(args,['--profile','update','stop',...RESTORE_WRITERS]);state.running=[];return {stdout:''};}
    if(args.includes('run')){assert.deepEqual(args.slice(0,6),['--profile','restore','run','--rm','--no-deps','restore-helper']);assert.equal(options?.env?.BONNI_RESTORE_HELPER_IMAGE,image);const command=args[6]!;events.push('helper:'+command);if(state.missingHelper)throw Object.assign(Error('missing'),{result:{stderr:"Cannot find module '/app/backend/scripts/backup/docker-restore-helper.mjs'"}});if(command==='inspect')return {stdout:JSON.stringify({...await f.helper.inspect(),protocol:state.protocol})};
     if(command==='execute'){assert.deepEqual(state.running,[]);const id=args[7]!;assert.match(id,/^[a-f0-9-]{36}$/i);const proof=JSON.parse(await readFile(path.join(f.jobRoot,id+'.json'),'utf8')) as Json;proofs.push(proof);assert.equal((await lstat(path.join(f.jobRoot,id+'.json'))).mode&0o777,0o600);if(state.failExecute)throw Object.assign(Error('FIXTURE_HELPER_FAILED'),{code:'FIXTURE_HELPER_FAILED'});const result=await f.helper.execute(id);if(state.lockLostAfterExecute)state.lock=false;return {stdout:JSON.stringify(result)};}
     if(command==='realtime-admit'){assert.deepEqual(state.running,[]);const id=args[7]!;proofs.push(JSON.parse(await readFile(path.join(f.jobRoot,id+'.json'),'utf8')));if(state.failExecute)throw Object.assign(Error('FIXTURE_HELPER_FAILED'),{code:'FIXTURE_HELPER_FAILED'});return{stdout:JSON.stringify(await f.helper.realtimeAdmit(id))};}
     if(command==='launch'){if(state.failLaunch)throw Object.assign(Error('RESTORE_COMPLETION_REQUIRED'),{code:'RESTORE_COMPLETION_REQUIRED'});return {stdout:JSON.stringify(await f.helper.launch())};}throw Error('UNEXPECTED_HELPER_COMMAND');}
    if(args[0]==='up'){events.push('proxy-up');assert.equal(args.at(-1),'runtime-proxy');return {stdout:''};}throw Error('UNEXPECTED_COMPOSE_ACTION');}}};
 await save(runner.config.activeEnvironmentPath,{});await writeFile(runner.config.activeEnvironmentPath,'SYSTEM_IMAGE=confirmed\nSYSTEM_VERSION=0.1.23\n',{mode:0o600});await mkdir(runner.config.privateRoot,{recursive:true,mode:0o700});
 const bridge=createDockerRestoreBridge({jobRoot:f.jobRoot,clock:f.clock});runner.restoreBridge=bridge;return{...f,runner,bridge,state,events,composeCalls,proofs,marker:path.join(runner.config.privateRoot,'data-operation.json')};
}

test('Docker restore has one fixed writer inventory including cleanup of shared rollback archives',()=>{assert.deepEqual([...DOCKER_RESTORE_WRITERS],writers);assert.deepEqual([...RESTORE_WRITERS],writers);});

test('helper checks exact fresh command/job/image/project/writer proof before any host mutation',async t=>{
 const f=await fixture(t);await save(path.join(f.context.storageRoot,'system','restore-request.json'),{});
 const invalid:[string,Json][]=[['protocol',{protocol:'other'}],['job',{id:randomUUID()}],['command',{command:'launch'}],['project',{project:'other-project'}],['image',{imageId:'sha256:'+'b'.repeat(64)}],['writers-not-stopped',{writersStopped:false}],['missing-writer',{services:DOCKER_RESTORE_WRITERS.slice(1)}],['writer-order',{services:[...DOCKER_RESTORE_WRITERS].reverse()}],['expired',{expiresAt:new Date(f.clock().getTime()).toISOString()}],['overlong-ttl',{expiresAt:new Date(f.clock().getTime()+20001).toISOString()}],['stale',{updatedAt:new Date(f.clock().getTime()-15001).toISOString()}],['future',{updatedAt:new Date(f.clock().getTime()+5001).toISOString()}]];
 for(const [name,patch]of invalid)await t.test(name,async()=>{f.reset();await f.job(patch);await assert.rejects(f.helper.execute(f.id),{code:'RESTORE_DOCKER_WRITER_PROOF_REQUIRED'});f.noHost();});
 await f.job();f.reset();const result=await f.helper.execute(f.id);assert.equal(result.ok,true);assert.equal(result.kind,'restore');assert.equal(f.calls.restore,1);assert.equal(f.calls.launch,1);
});

test('explicit realtime admission binds the fresh command, image, project and operation UUID before host publication',async t=>{
 const f=await fixture(t);
 for(const patch of [{command:'execute'},{project:'wrong-project'},{imageId:'sha256:'+'b'.repeat(64)},{writersStopped:false},
  {services:DOCKER_RESTORE_WRITERS.slice(1)},{updatedAt:new Date(f.clock().getTime()-15001).toISOString()},
  {expiresAt:f.clock().toISOString()}]){
  f.reset();await f.job({command:'realtime-admit',...patch});
  await assert.rejects(f.helper.realtimeAdmit(f.id),{code:'RESTORE_DOCKER_WRITER_PROOF_REQUIRED'});f.noHost();
 }
 await f.job({command:'realtime-admit'});const result=await f.helper.realtimeAdmit(f.id);
 assert.equal(result.kind,'realtime-admission');assert.equal(result.operationId,f.id);assert.equal(result.published,true);assert.equal(f.calls.admission,1);
});

test('realtime admission refuses pending restore/backup and a writer proof that expires during publication',async t=>{
 for(const name of ['restore-request.json','backup-request.json'])await t.test(name,async t=>{
  const f=await fixture(t);await f.job({command:'realtime-admit'});await save(path.join(f.context.storageRoot,'system',name),{});
  await assert.rejects(f.helper.realtimeAdmit(f.id),{code:'APP_REALTIME_INITIAL_RESTORE_OR_BACKUP_PENDING'});assert.equal(f.calls.runtime,0);
 });
 const f=await fixture(t);await f.job({command:'realtime-admit'});
 const helper=createDockerRestoreHelper({...f.options,ports:{...f.options.ports,runtimeFactory:async()=>({
  restore:async()=>({processed:false}),publishLaunch:async()=>({}),
  publishInitialAppRealtimeAdmission:async(_root,{operationId,verifyWritersStopped})=>{await verifyWritersStopped();f.advance(16001);await verifyWritersStopped();return{published:true,operationId,planHash:'d'.repeat(64)};},
 })}});
 await assert.rejects(helper.realtimeAdmit(f.id),{code:'RESTORE_DOCKER_WRITER_PROOF_REQUIRED'});
});

test('the existing runner explicitly stops writers, preserves the admission UUID, and resumes only after confirmation',async t=>{
 const f=await runnerFixture(t),id=randomUUID();
 const result=await f.bridge.admitRealtime(f.runner,id);
 assert.equal(result.published,true);assert.equal(result.operationId,id);assert.equal(f.proofs.length,1);
 assert.equal(f.proofs[0]!.id,id);assert.equal(f.proofs[0]!.command,'realtime-admit');
 assert.ok(f.events.indexOf('network-close')<f.events.indexOf('helper:realtime-admit'));
 assert.ok(f.events.indexOf('helper:realtime-admit')<f.events.indexOf('network-open'));
 assert.equal(await exists(path.join(f.runner.config.privateRoot,'realtime-admission-job.json')),false);
 await assert.rejects(f.bridge.runJob(f.runner,'arbitrary-command'),{code:'RESTORE_DOCKER_COMMAND_INVALID'});
});

test('an interrupted explicit admission stays fenced across boot and can retry only its original UUID',async t=>{
 const f=await runnerFixture(t),id=randomUUID(),marker=path.join(f.runner.config.privateRoot,'realtime-admission-job.json');
 f.state.failExecute=true;await assert.rejects(f.bridge.admitRealtime(f.runner,id),{code:'FIXTURE_HELPER_FAILED'});
 assert.equal(await exists(marker),true);assert.ok(!f.events.includes('network-open'));
 await assert.rejects(f.bridge.process(f.runner),{code:'RESTORE_DOCKER_REALTIME_ADMISSION_INCOMPLETE'});
 await assert.rejects(f.bridge.admitRealtime(f.runner,randomUUID()),{code:'RESTORE_DOCKER_REALTIME_ADMISSION_INCOMPLETE'});
 f.state.failExecute=false;assert.equal((await f.bridge.admitRealtime(f.runner,id)).published,true);assert.equal(await exists(marker),false);
});

test('explicit admission preserves update fences and cannot reopen a runtime being stopped',async t=>{
 for(const name of ['transaction-fence','data-operation.json'])await t.test(name,async t=>{
  const f=await runnerFixture(t);await writeFile(name==='transaction-fence'?f.runner.config.transactionFencePath:path.join(f.runner.config.privateRoot,name),'null');
  await assert.rejects(f.bridge.admitRealtime(f.runner,randomUUID()),{code:'RESTORE_DOCKER_UPDATE_CUTOVER_PENDING'});assert.equal(f.calls.admission,0);
 });
 await t.test('deactivating before maintenance',async t=>{
  const f=await runnerFixture(t);f.runner.runtimeDeactivationRequested=async()=>true;
  await assert.rejects(f.bridge.admitRealtime(f.runner,randomUUID()),{code:'RESTORE_DOCKER_RUNTIME_DEACTIVATING'});assert.equal(f.calls.admission,0);
 });
 await t.test('deactivating after publication',async t=>{
  const f=await runnerFixture(t);f.runner.runtimeDeactivationRequested=async()=>f.calls.admission>0;
  await assert.rejects(f.bridge.admitRealtime(f.runner,randomUUID()),{code:'RESTORE_DOCKER_RUNTIME_DEACTIVATING'});
  assert.equal(f.calls.admission,1);assert.ok(!f.events.includes('network-open'));assert.equal(await exists(path.join(f.runner.config.privateRoot,'realtime-admission-job.json')),true);
 });
});

test('missing, traversing, symlinked, hardlinked and nonprivate job records never reach host ports',async t=>{
 const f=await fixture(t);await assert.rejects(f.helper.execute(f.id));f.noHost();await assert.rejects(f.helper.execute('../profile'),{code:'RESTORE_DOCKER_JOB_REQUIRED'});f.noHost();const file=path.join(f.jobRoot,f.id+'.json');
 await f.job();await chmod(file,0o644);await assert.rejects(f.helper.execute(f.id),{code:'RESTORE_DOCKER_PRIVATE_RECORD_UNSAFE'});f.noHost();await rm(file);await save(file+'.target',{});await symlink(file+'.target',file);await assert.rejects(f.helper.execute(f.id));f.noHost();await rm(file);await f.job();await link(file,file+'.hardlink');await assert.rejects(f.helper.execute(f.id),{code:'RESTORE_DOCKER_PRIVATE_RECORD_UNSAFE'});f.noHost();
});

test('fixed target roots and repeated TTL checks remain mandatory through restore completion',async t=>{
 const f=await fixture(t);await f.job();await save(path.join(f.context.storageRoot,'system','restore-request.json'),{});
 const wrong=createDockerRestoreHelper({...f.options,ports:{...f.options.ports,authority:async()=>({roots:{storageRoot:f.context.storageRoot,configurationRoot:'/other',runSystemRoot:'/target-run-system'}})}});await assert.rejects(wrong.execute(f.id),{code:'RESTORE_DOCKER_TARGET_ROOT_MISMATCH'});assert.equal(f.calls.restore,0);assert.equal(f.calls.runtime,0);
 const expiring=createDockerRestoreHelper({...f.options,ports:{...f.options.ports,runtimeFactory:async()=>({restore:async({verifyWritersStopped})=>{await verifyWritersStopped();f.advance(16000);await verifyWritersStopped();return {processed:true};},publishLaunch:async()=>{throw Error('expired proof must never publish');}})}});await assert.rejects(expiring.execute(f.id),{code:'RESTORE_DOCKER_WRITER_PROOF_REQUIRED'});
});

test('both fixed cutover actions reject mismatched or expired writer proofs before host authority',async t=>{
 for(const command of ['cutover-create','cutover-restore'])await t.test(command,async t=>{const f=await fixture(t);await f.job();await assert.rejects(f.helper.cutover(command,f.id),{code:'RESTORE_DOCKER_WRITER_PROOF_REQUIRED'});f.noHost();await f.job({command,expiresAt:f.clock().toISOString()});await assert.rejects(f.helper.cutover(command,f.id),{code:'RESTORE_DOCKER_WRITER_PROOF_REQUIRED'});f.noHost();});
});

test('cutover jobs preserve exact command/payload and the confirmed old image through Runner and helper proof',async t=>{
 const old='sha256:'+'b'.repeat(64);
 for(const command of ['cutover-create','cutover-restore']){const f=await runnerFixture(t);f.state.running=[];const helper=createDockerRestoreHelper({...f.options,imageId:old});const payload={snapshotId:'fixture-snapshot-0001',workflowId:'fixture-workflow-0001',backupId:'backup-fixture-0001',currentVersion:'0.1.23',...(command==='cutover-restore'?{restoreAttemptId:'restore-attempt-0001',manifestSha256:'c'.repeat(64)}:{})};let id='';
  f.runner.docker.compose=async(args,options)=>{assert.deepEqual(args.slice(0,7),['--profile','restore','run','--rm','--no-deps','restore-helper',command]);assert.equal(options?.env?.BONNI_RESTORE_HELPER_IMAGE,old);id=args[7]!;const proof=await helper.verifyJob(id,command);assert.deepEqual(proof.payload,payload);assert.equal(proof.imageId,old);return {stdout:JSON.stringify({protocol:DOCKER_RESTORE_PROTOCOL,ok:true,manifestSha256:'c'.repeat(64)})};};
  assert.equal((await f.bridge.runJob(f.runner,command,payload,old)).ok,true);assert.ok(id);assert.equal(await exists(path.join(f.jobRoot,id+'.json')),false);assert.ok(!f.events.includes('image-id'));f.noHost();
 }
});

test('unknown helper CLI commands and extra arguments fail before reading private host authority',async()=>{
 for(const args of [['untrusted-command'],['inspect','unexpected'],['execute','../profile'],['cutover-create','../profile'],['cutover-restore',randomUUID(),'extra']]){const result=await new Promise<{code:number|null;output:string}>((resolve,reject)=>{const child=spawn(process.execPath,[fileURLToPath(helperUrl),...args],{env:{...process.env,CHECKPOINT_DISABLE:'1'},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',chunk=>{output+=String(chunk);});child.stderr.on('data',chunk=>{output+=String(chunk);});child.once('error',reject);child.once('close',code=>resolve({code,output}));});assert.equal(result.code,1);assert.match(result.output,/RESTORE_DOCKER_(?:COMMAND_INVALID|JOB_REQUIRED)/);}
});

test('actual Docker CLI enumerates running one-off writers in the fixed project and rechecks after stop',async t=>{
 const f=await fixture(t),environment=path.join(f.root,'runtime.env'),composeFile=path.join(f.root,'compose.yml');await writeFile(environment,'COMPOSE_PROJECT_NAME='+project+'\n',{mode:0o600});await writeFile(composeFile,'services: {}\n');
 const {DockerCli}=await import(new URL('../apps/backend/src/system/update-runner/docker-cli.mjs',import.meta.url).href) as {DockerCli:new(options:{binary:string;project:string;composeFile:string;baseEnvironmentFile:string;execute:(command:string,args:readonly string[],options:unknown)=>Promise<{stdout:string}>})=>{runningServiceContainers:(services:readonly string[])=>Promise<readonly string[]>;stopRunningServiceContainers:(services:readonly string[])=>Promise<readonly string[]>}};
 const calls:(readonly string[])[]=[];let checks=0;
 const cli=new DockerCli({binary:'/fixed/docker',project,composeFile,baseEnvironmentFile:environment,execute:async(command,args)=>{assert.equal(command,'/fixed/docker');calls.push(args);if(args[0]==='compose'){assert.deepEqual(args,['compose','-p',project,'--env-file',environment,'-f',composeFile,'--profile','update','ps','--all','--status','running','-q',...RESTORE_WRITERS]);return {stdout:checks++===0?'abcdef123456':' '};}assert.deepEqual(args,['container','stop','--time','30','abcdef123456']);return {stdout:'abcdef123456'};}});
 assert.deepEqual(await cli.stopRunningServiceContainers(RESTORE_WRITERS),['abcdef123456']);assert.equal(checks,2);assert.equal(calls.length,3);await assert.rejects(cli.runningServiceContainers(['backend-active; untrusted']));assert.equal(calls.length,3);
});

test('Runner stops orphan helper and every fixed writer under its lease before verified helper execution',async t=>{
 const f=await runnerFixture(t);await save(path.join(f.context.storageRoot,'system','restore-request.json'),{});const result=await UpdateRunner.prototype.processNext.call(f.runner);assert.equal(result.ok,true);
 assert.ok(f.events.indexOf('acquire-lock')<f.events.indexOf('helper:inspect'));assert.ok(f.events.indexOf('stop-orphan-helper')<f.events.indexOf('helper:inspect'));for(const event of ['network-close','compose-stop','stop-containers','verify-writers'])assert.ok(f.events.indexOf(event)<f.events.indexOf('helper:execute'),event);
 assert.ok(f.events.indexOf('helper:execute')<f.events.indexOf('start-active:0.1.23'));assert.ok(f.events.indexOf('proxy-health')<f.events.indexOf('network-open'));assert.ok(!f.events.includes('claim-update'));assert.ok(!f.events.includes('update-lifecycle'));assert.equal(await exists(f.marker),false);
 assert.equal(f.proofs.length,1);assert.equal(f.proofs[0]!.project,project);assert.equal(f.proofs[0]!.imageId,image);assert.deepEqual(f.proofs[0]!.services,RESTORE_WRITERS);assert.equal(f.proofs[0]!.writersStopped,true);assert.equal(f.proofs[0]!.command,'execute');assert.equal(await exists(path.join(f.jobRoot,String(f.proofs[0]!.id)+'.json')),false);
});

test('running writers, lost lease and helper failure cannot produce an open runtime',async t=>{
 await t.test('already running writer refuses direct helper job',async t=>{const f=await runnerFixture(t);await assert.rejects(f.bridge.runJob(f.runner),{code:'RESTORE_DOCKER_WRITERS_RUNNING'});assert.ok(!f.events.includes('helper:execute'));f.noHost();});
 await t.test('unconfirmed image selector never reaches Compose',async t=>{const f=await runnerFixture(t);await assert.rejects(f.bridge.invoke(f.runner,'inspect',undefined,'arbitrary:tag'),{code:'RESTORE_DOCKER_CONFIRMED_IMAGE_REQUIRED'});assert.equal(f.composeCalls.length,0);f.noHost();});
 await t.test('lock unavailable refuses even inspection',async t=>{const f=await runnerFixture(t);f.state.acquire=false;const result=await UpdateRunner.prototype.processNext.call(f.runner);assert.equal(result.busy,true);assert.equal(f.composeCalls.length,0);});
 await t.test('failed helper retains recovery marker and blocks image claim',async t=>{const f=await runnerFixture(t);await save(path.join(f.context.storageRoot,'system','restore-request.json'),{});f.state.failExecute=true;await assert.rejects(UpdateRunner.prototype.processNext.call(f.runner),{code:'FIXTURE_HELPER_FAILED'});assert.equal(await exists(f.marker),true);assert.ok(!f.events.includes('network-open'));assert.ok(!f.events.includes('claim-update'));assert.ok(!f.events.some(event=>event.startsWith('start-active')));});
 await t.test('lost lock after helper commit never opens runtime',async t=>{const f=await runnerFixture(t);await save(path.join(f.context.storageRoot,'system','restore-request.json'),{});f.state.lockLostAfterExecute=true;await assert.rejects(f.bridge.process(f.runner),{code:'FIXTURE_RUNNER_LOCK_LOST'});assert.equal(await exists(f.marker),true);assert.ok(!f.events.includes('network-open'));assert.ok(!f.events.some(event=>event.startsWith('start-active')));});
});

test('Runner heartbeat revokes the private job when a writer reappears during the helper',async t=>{
 const f=await runnerFixture(t);f.state.running=[];let entered:(id:string)=>void=()=>{},release:()=>void=()=>{};
 const started=new Promise<string>(resolve=>{entered=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});
 f.runner.docker.compose=async(args,options)=>{assert.deepEqual(args.slice(0,7),['--profile','restore','run','--rm','--no-deps','restore-helper','execute']);assert.equal(options?.env?.BONNI_RESTORE_HELPER_IMAGE,image);const id=args[7]!;entered(id);await held;return {stdout:JSON.stringify(await f.helper.execute(id))};};
 const pending=f.bridge.runJob(f.runner);void pending.catch(()=>{});const id=await started,file=path.join(f.jobRoot,id+'.json');assert.equal(await exists(file),true);
 try{await new Promise<void>((resolve,reject)=>{let checking=false;const watcher=watch(f.jobRoot,()=>{if(checking)return;checking=true;void exists(file).then(present=>{checking=false;if(!present){watcher.close();clearTimeout(deadline);resolve();}},reject);});const deadline=setTimeout(()=>{watcher.close();reject(Error('FIXTURE_WRITER_PROOF_WAS_NOT_REVOKED'));},7500);f.state.running=['backend-active'];});}
 finally{release();}
 await assert.rejects(pending);f.noHost();assert.equal(await exists(file),false);
});

test('persistent recovery marker defeats boot/update bypass and retains incomplete launch evidence',async t=>{
 const f=await runnerFixture(t);await save(f.marker,{status:'running'});f.runner.config.bootRecovery=true;f.state.failLaunch=true;await assert.rejects(UpdateRunner.prototype.processNext.call(f.runner),{code:'RESTORE_COMPLETION_REQUIRED'});assert.equal(await exists(f.marker),true);for(const event of ['claimed-update','claim-update','update-lifecycle','network-open'])assert.ok(!f.events.includes(event));assert.ok(!f.events.some(event=>event.startsWith('start-active')));
});

test('pending restore/update conflict and old-image fallback with recovery evidence stay fenced',async t=>{
 await t.test('update transaction fence wins before helper',async t=>{const f=await runnerFixture(t);await save(f.marker,{status:'running'});await save(f.runner.config.transactionFencePath,{phase:'cutover'});await assert.rejects(f.bridge.process(f.runner),{code:'RESTORE_DOCKER_UPDATE_CUTOVER_PENDING'});assert.ok(f.events.includes('compose-stop'));assert.ok(!f.events.includes('helper:inspect'));assert.equal(await exists(f.marker),true);});
 await t.test('missing old-image helper cannot erase recovery marker',async t=>{const f=await runnerFixture(t);await save(f.marker,{status:'running'});f.state.missingHelper=true;await assert.rejects(f.bridge.process(f.runner));assert.ok(f.events.includes('compose-stop'));assert.equal(await exists(f.marker),true);assert.ok(!f.events.includes('network-open'));});
});

test('boot reconciliation executes data operation without starting writers or opening proxy itself',async t=>{
 const f=await runnerFixture(t);f.runner.config.bootRecovery=true;await save(path.join(f.context.storageRoot,'system','restore-request.json'),{});const result=await f.bridge.process(f.runner);assert.equal(result?.ok,true);assert.ok(f.events.includes('helper:execute'));assert.ok(!f.events.includes('network-open'));assert.ok(!f.events.includes('start-emergency'));assert.ok(!f.events.some(event=>event.startsWith('start-active')));
});

function block(source:string,name:string){const start=source.indexOf('\n  '+name+':\n');assert.notEqual(start,-1,'actual Compose service '+name);const rest=source.slice(start+1);const next=/\n  [a-z][a-z0-9_-]*:\s*\n/.exec(rest.slice(3));return next?rest.slice(0,next.index+3):rest;}
test('actual Compose and Dockerfiles preserve private maintenance boundary and genuine integrity manifests',async()=>{
 const compose=await readFile(new URL('../apps/backend/docker-compose.runtime.yml',import.meta.url),'utf8');for(const name of ['backend-active','backend-emergency','backend-candidate']){const backend=block(compose,name);assert.doesNotMatch(backend,/docker\.sock|restore_private|restore_jobs|\/var\/lib\/bonni-restore\/private|profile\.json|BONNI_RESTORE_PROFILE_HOST_FILE|\/target-(?:configuration|storage|run-system)/);if(name!=='backend-candidate')assert.match(backend,/restore_launch_gate:\/run\/bonni-restore:ro/);}
 const helper=block(compose,'restore-helper');assert.match(helper,/profiles:\s*\["restore"\]/);assert.match(helper,/entrypoint:\s*\["node", "\/app\/backend\/scripts\/backup\/docker-restore-helper\.mjs"\]/);assert.match(helper,/restore_jobs:\/var\/lib\/bonni-restore\/jobs:ro/);assert.match(helper,/profile\.json:ro/);assert.match(helper,/restore_launch_gate:\/run\/bonni-restore\s*$/m);assert.doesNotMatch(helper,/\/var\/run\/docker\.sock|^\s+(?:ports|privileged|network_mode):/m);assert.match(helper,/read_only:\s*true/);assert.match(helper,/cap_drop:\s*\n\s+- ALL/);
 const runner=block(compose,'update-runner');assert.match(runner,/restore_launch_gate:\/run\/bonni-restore:ro/);assert.doesNotMatch(runner,/restore_private|BONNI_RESTORE_PROFILE_HOST_FILE|\/target-(?:configuration|storage|run-system)/);assert.match(runner,/\/var\/run\/docker\.sock:\/var\/run\/docker\.sock/);
 const dockerfile=await readFile(new URL('../apps/backend/Dockerfile',import.meta.url),'utf8');assert.match(dockerfile,/^COPY CORE-INTEGRITY\.json \/CORE-INTEGRITY\.json$/m);assert.match(dockerfile,/^COPY CORE-INTEGRITY\.json \/restore-program\/CORE-INTEGRITY\.json$/m);assert.doesNotMatch(dockerfile,/RUN[^\n]*(?:printf|echo)[^\n]*CORE-INTEGRITY/);
 const signed=await readFile(new URL('../deploy/core-x/Dockerfile.signed',import.meta.url),'utf8');assert.match(signed,/^COPY[^\n]*CORE-INTEGRITY\.json \/opt\/bonni\/core\/CORE-INTEGRITY\.json$/m);assert.match(signed,/RUN node tools\/core-integrity\.ts verify/);
});

test('real filesystem ancestor identity rejects aliased program parents while allowing separate configuration data',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'bonni-restore-program-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const backend=path.join(root,'program','SYSTEM','backend'),configuration=path.join(root,'configuration');await mkdir(backend,{recursive:true});await mkdir(configuration);
 const {assertDockerRestoreProgramSeparation}=await import(helperUrl.href) as {assertDockerRestoreProgramSeparation:(backend:string,roots:readonly string[])=>Promise<void>};
 await assertDockerRestoreProgramSeparation(backend,[configuration]);await assert.rejects(assertDockerRestoreProgramSeparation(backend,[backend]),{code:'RESTORE_DOCKER_PROGRAM_ROOT_OVERLAP'});
 const alias=path.join(root,'configuration-alias');await symlink(path.dirname(backend),alias);await assert.rejects(assertDockerRestoreProgramSeparation(backend,[alias]),{code:'RESTORE_DOCKER_PROGRAM_ROOT_OVERLAP'});
 const compose=await readFile(new URL('../apps/backend/docker-compose.runtime.yml',import.meta.url),'utf8'),init=block(compose,'restore-inbox-init');assert.match(init,/restore_launch_gate:\/launch-gate/);assert.match(init,/mkdirSync\('\/launch-gate\/requests'/);assert.match(init,/0o755/);const deployment=await readFile(new URL('../apps/backend/scripts/deployment/unraid-runtime.mjs',import.meta.url),'utf8');const actor=/const emergencyUser = \{uid: (\d+), gid: (\d+)\}/.exec(deployment);assert.ok(actor?.[1]&&actor[2]);assert.equal(init.includes("f.chownSync('/requests',"+actor[1]+","+actor[2]+")"),true,'inbox owner must match the existing emergency process identity');
 const runner=block(compose,'update-runner');assert.match(runner,/restore_request_inbox:\/var\/lib\/bonni-restore\/requests:ro/);assert.match(runner,/DAC_READ_SEARCH/);
 const helper=block(compose,'restore-helper');assert.match(helper,/BONNI_HOST_CONFIGURATION_ROOT[^\n]*:\/target-configuration/);assert.match(helper,/BONNI_HOST_PROJECT_ROOT[^\n]*:\/host-program:ro/);
});
