import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
const base = new URL('../apps/backend/src/system/update-runner/',import.meta.url);
const {UpdateRunner,createUpdateRunnerConfig} = await import(new URL('update-runner.mjs',base).href);
const {signUpdateRunnerRequest} = await import(new URL('request-auth.mjs',base).href);
const {canonicalReleasePayload} = await import(new URL('release-verifier.mjs',base).href);
const {signLifecycleCommand,verifyLifecycleCommand} = await import(new URL('lifecycle-contract.mjs',base).href);
const {signLifecycleCommand:signCoreLifecycleCommand}=await import(new URL('../apps/backend/src/system/update-release/lifecycle-command-auth.ts',import.meta.url).href);
const now = new Date('2026-12-26T12:00:00.000Z');
const oldImage = 'sha256:'+'1'.repeat(64),newImage = 'sha256:'+'2'.repeat(64);
const sha = (v:Buffer|string)=>crypto.createHash('sha256').update(v).digest('hex');
const save = async(file:string,value:unknown)=>{await mkdir(path.dirname(file),{recursive:true});await writeFile(file,JSON.stringify(value),{mode:0o600});};
const exists = (file:string)=>stat(file).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
async function fixture(t:{after:(fn:()=>Promise<unknown>)=>void},options:{offline?:boolean}={}) {
 const root=await mkdtemp(path.join(tmpdir(),'bonni-manual-rollback-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=createUpdateRunnerConfig({BONNI_HOST_PROJECT_ROOT:root,BONNI_STORAGE_ROOT:path.join(root,'data'),BONNI_UPDATE_RUNNER_PRIVATE_STATE_ROOT:path.join(root,'private'),COMPOSE_PROJECT_NAME:'fixture',BONNI_ROLLBACK_IMAGE_TAG:'fixture-system:rollback',BONNI_UPDATE_HEALTH_INTERVAL_MS:'0'});
 const key=crypto.generateKeyPairSync('ed25519'),secret=crypto.randomBytes(48),events:string[]=[];
 const tags=new Map([[config.canonicalActiveImage,newImage],[config.rollbackImageTag,oldImage],[config.emergencyImageTag,oldImage]]);
 let containerImage=newImage,healthFailure=false,failTag=false,moduleRecords:Array<{key:string;version:string;status:string}>=[];
 const activeVersion=async()=>{try{return(await readFile(config.activeEnvironmentPath,'utf8')).match(/^SYSTEM_VERSION=(.+)$/m)?.[1]||'0.1.23';}catch{return'0.1.23';}};
 const health=async(service='backend-active')=>{if(healthFailure)throw Error('FIXTURE_HEALTH_FAILURE');return{ok:true,state:'ready',runtime:{slotRole:service==='backend-emergency'?'emergency':'active',version:await activeVersion()},database:{ready:true},modules:{ok:true,modules:moduleRecords,counts:{total:moduleRecords.length,loaded:moduleRecords.filter(x=>x.status==='loaded').length,skipped:moduleRecords.filter(x=>x.status==='skipped').length,error:moduleRecords.filter(x=>x.status==='error').length}}};};
 const docker={runningServiceContainers:async()=>[],stopRunningServiceContainers:async()=>{events.push('writers-stopped');},imageId:async(tag:string)=>tags.get(tag),tagImage:async(id:string,tag:string)=>{events.push('tag:'+tag);if(failTag&&tag===config.canonicalActiveImage)throw Error('FIXTURE_TAG_FAILURE');tags.set(tag,tags.get(id)||id);},serviceContainer:async(service:string)=>service,containerImageId:async()=>containerImage,health,proxyHealth:async()=>health(),compose:async(args:string[])=>{events.push('compose:'+args.join(' '));if(args.includes('backend-active')&&args.includes('up'))containerImage=tags.get(config.canonicalActiveImage)!;return{stdout:'',stderr:''};}};
 const runner=new UpdateRunner({config,docker,trustedKeys:new Map([['fixture-key',key.publicKey.export({format:'pem',type:'spki'})]]),requestSecret:secret,clock:()=>new Date(now),sleep:async()=>{}});
 await runner.initialize();assert.equal(await runner.acquireLock(),true);t.after(()=>runner.releaseLock());
 const artifact=Buffer.from('fixture release artifact'),relative='downloads/bonni-core-0.1.23.bonni';await mkdir(path.dirname(path.join(config.updateCenterRoot,relative)),{recursive:true});await writeFile(path.join(config.updateCenterRoot,relative),artifact);
 const unsigned={schemaVersion:2,product:'bonni-core',channel:'stable',version:'0.1.23',artifact:{type:'oci-image-archive',sizeBytes:artifact.length,sha256:sha(artifact),source:{kind:'local',path:'image.bonni'},imageIdentity:{repository:'ghcr.io/bonni-community/bonni-core',digest:newImage,platform:{os:'linux',architecture:'amd64'}}},migration:{required:options.offline===true,strategy:options.offline?'offline':'none',fromSchemaVersion:'1.0.0',toSchemaVersion:'1.0.0',backwardCompatible:!options.offline},issuedAt:'2026-12-26T11:00:00.000Z',expiresAt:'2026-12-27T11:00:00.000Z',minimumRunnerVersion:'0.6.0'};
 const release={...unsigned,signature:{algorithm:'Ed25519',keyId:'fixture-key',value:crypto.sign(null,canonicalReleasePayload(unsigned),key.privateKey).toString('base64')}};
 const request=signUpdateRunnerRequest({schemaVersion:1,requestId:'update-fixture-123',workflowId:'workflow-fixture-123',action:'install',product:'bonni-core',currentVersion:'0.1.22',targetVersion:'0.1.23',artifactRelativePath:relative,backupId:'backup-before-update',issuedAt:'2026-12-26T11:00:00.000Z',expiresAt:'2026-12-27T11:00:00.000Z',nonce:crypto.randomBytes(32).toString('base64url'),release},secret,{now});
 const progress={requestId:request.requestId,workflowId:request.workflowId,requestDigest:sha(JSON.stringify(request)),claimedAt:now.toISOString(),oldImageId:oldImage,newImageId:newImage,status:'completed',flags:{dataCommitDecided:true,writeFenceReleased:true}};
 await save(runner.journalPath(request.requestId),progress);await runner.createDeploymentHold(request,progress);
 const hold=await runner.readDeploymentLifecycle(),commandId='rollback-fixture-123',backupId='backup-before-rollback';
 const backupRoot=path.join(config.storageRoot,'system','backups',backupId),dump=Buffer.from('fresh current-state backup');await mkdir(path.join(backupRoot,'database'),{recursive:true});await writeFile(path.join(backupRoot,'database/database.dump'),dump);
 await save(path.join(backupRoot,'manifest.json'),{id:backupId,status:'completed',reason:`before-deployment-rollback:${hold.holdId}:${hold.generation}:${commandId}`,files:[{path:'database/database.dump',sizeBytes:dump.length,sha256:sha(dump)}]});
 const marker=path.join(config.storageRoot,'post-update-business-write.txt');await writeFile(marker,'post-update write preserved');
 return{root,config,runner,request,progress,hold,secret,events,tags,marker,backupId,commandId,artifact:path.join(config.updateCenterRoot,relative),input:{holdId:hold.holdId,generation:hold.generation,commandId,backupId,moduleVersions:[]},setModules:(records:typeof moduleRecords)=>{moduleRecords=records;},setHealthFailure:(value:boolean)=>{healthFailure=value;},setTagFailure:(value:boolean)=>{failTag=value;}};
}

test('lifecycle rollback HMAC binds action and fresh backup, finalize rejects backup fields',async()=>{
 const secret=crypto.randomBytes(48),unsigned={schemaVersion:1,commandId:'rollback-fixture-123',action:'rollback',holdId:'update-fixture-123',generation:1,backupId:'backup-before-rollback',moduleVersions:[],issuedAt:now.toISOString(),expiresAt:'2026-12-26T12:10:00.000Z',nonce:crypto.randomBytes(32).toString('base64url')};
 const signed=signLifecycleCommand(unsigned,secret,{now});assert.equal(verifyLifecycleCommand(signed,secret,{now}).action,'rollback');
 assert.equal(verifyLifecycleCommand(signCoreLifecycleCommand(unsigned,secret),secret,{now}).action,'rollback');
 const {backupId:_,moduleVersions:_modules,...finalize}=unsigned;assert.equal(verifyLifecycleCommand(signCoreLifecycleCommand({...finalize,action:'finalize'},secret),secret,{now}).action,'finalize');
 assert.throws(()=>verifyLifecycleCommand({...signed,backupId:'backup-replaced'},secret,{now}),/HMAC_INVALID/);
 assert.throws(()=>signLifecycleCommand({...unsigned,action:'finalize'},secret,{now}),/Finalize/);
 assert.throws(()=>signLifecycleCommand({...unsigned,backupId:undefined},secret,{now}),/backupId/);
});
test('software rollback verifies fresh backup, switches exact old image, preserves later files and is idempotent',async t=>{
 const f=await fixture(t);assert.equal((await f.runner.publishDeploymentLifecycle()).canRollback,true);
 const result=await f.runner.rollbackDeploymentHold(f.input);assert.equal(result.lifecycle.state,'rolled-back');assert.equal(result.dataPreserved,true);
 assert.equal(f.tags.get(f.config.canonicalActiveImage),oldImage);assert.equal(await readFile(f.marker,'utf8'),'post-update write preserved');assert.equal(await exists(f.config.transactionFencePath),false);
 assert.ok(!f.events.some(e=>/cutover-restore|run .*update-snapshot-restore/.test(e)));const before=f.events.length;assert.equal((await f.runner.rollbackDeploymentHold(f.input)).idempotent,true);assert.equal(f.events.length,before);
 const publicState=await f.runner.publishDeploymentLifecycle();assert.equal(publicState.activeVersion,'0.1.22');assert.equal(publicState.state,'finalized');assert.equal(publicState.rollbackState,'rolled-back');assert.equal(publicState.blocksUpdates,false);assert.equal(publicState.canFinalize,false);
});
test('managed rollback obtains reserved native backup under the continuous fence before image changes',async t=>{
 const f=await fixture(t);f.config.deploymentProfile='core-x-managed/v1';const calls:Array<Record<string,any>>=[];
 const backupRoot=path.join(f.config.storageRoot,'system/backups',f.backupId);await rm(backupRoot,{recursive:true,force:true});
 f.runner.restoreBridge={runJob:async(_runner:unknown,command:string,payload:Record<string,any>,imageId:string)=>{
  assert.equal(command,'backup-create');assert.equal(imageId,newImage);assert.equal(await exists(f.config.transactionFencePath),true);assert.ok(f.events.includes('writers-stopped'));assert.ok(!f.events.some(value=>value.startsWith('tag:')));calls.push(payload);
  const dump=Buffer.from('native fixture transport dump');await mkdir(path.join(backupRoot,'database'),{recursive:true});await writeFile(path.join(backupRoot,'database/database.dump'),dump);
  await save(path.join(backupRoot,'manifest.json'),{id:payload.backupId,status:'completed',reason:payload.reason,coreVersion:payload.currentVersion,capture:{opId:crypto.randomUUID(),planHash:'b'.repeat(64),profileSha256:'a'.repeat(64)},restoreTopology:{schemaVersion:1,profileSha256:'a'.repeat(64),physicalDatabases:[{key:'fixture'}]},files:[{path:'database/database.dump',sizeBytes:dump.length,sha256:sha(dump)}]});
  return{protocol:'bonni.docker-restore/v1',backupProtocol:'bonni.core-x-native-backup/v1',ok:true,backupId:payload.backupId,reason:payload.reason,currentVersion:payload.currentVersion,profileHash:'a'.repeat(64),manifestHash:sha(await readFile(path.join(backupRoot,'manifest.json')))};
 }};
 assert.equal((await f.runner.rollbackDeploymentHold(f.input)).dataPreserved,true);assert.equal(calls.length,1);assert.equal(calls[0]?.previousVersion,'0.1.22');assert.deepEqual(calls[0]?.moduleVersions,[]);assert.equal(await readFile(f.marker,'utf8'),'post-update write preserved');
});
test('invalid managed native backup proof leaves rollback fenced before the first image change',async t=>{
 const f=await fixture(t);f.config.deploymentProfile='core-x-managed/v1';f.runner.restoreBridge={runJob:async()=>({ok:true,backupProtocol:'wrong'})};
 await assert.rejects(f.runner.rollbackDeploymentHold(f.input),/MANAGED_NATIVE_BACKUP_RESULT_INVALID/);assert.equal(await exists(f.config.transactionFencePath),true);assert.ok(!f.events.some(value=>value.startsWith('tag:')));
});
test('owned interrupted managed native backup is recoverable while a foreign backup stays blocked',async t=>{
 const {createDockerRestoreBridge}=await import(new URL('../apps/backend/src/system/update-runner/restore-bridge.mjs',import.meta.url).href);
 const f=await fixture(t);f.config.deploymentProfile='core-x-managed/v1';const requests=path.join(f.config.privateRoot,'restore-requests'),bridge=createDockerRestoreBridge({jobRoot:path.join(f.config.privateRoot,'jobs'),requestRoot:requests});
 await save(path.join(f.config.claimedRoot,f.request.requestId+'.request.json'),f.request);await save(f.runner.journalPath(f.request.requestId),{...f.progress,status:'running',flags:{managedBackupRequested:true,activePromoteStarted:false}});await f.runner.writeTransactionFence(f.request,'closed');
 const payload={protocol:'bonni.core-x-native-backup/v1',backupId:f.request.backupId,reason:'before-update:'+f.request.targetVersion,currentVersion:f.request.currentVersion};
 await save(path.join(f.config.privateRoot,'native-backup-job.json'),{id:crypto.randomUUID(),command:'backup-create',payload,imageId:oldImage});await save(path.join(requests,'backup-request.json'),{backupId:payload.backupId,reason:payload.reason,profileSha256:'a'.repeat(64)});
 assert.equal(await bridge.process(f.runner),null);assert.equal(await exists(f.config.transactionFencePath),true);
 await save(path.join(requests,'backup-request.json'),{backupId:'backup-foreign',reason:payload.reason});await assert.rejects(bridge.process(f.runner),/RESTORE_DOCKER_UPDATE_CUTOVER_PENDING/);assert.equal(await exists(f.config.transactionFencePath),true);
});
test('stale proof, tampered signed artifact, changed pinned image and wrong fresh backup fail before software writes',async t=>{
 for(const kind of ['generation','artifact','pin','backup','reason'])await t.test(kind,async t=>{
  const f=await fixture(t),input={...f.input};if(kind==='generation')input.generation++;
  if(kind==='artifact')await writeFile(f.artifact,'modified artifact');if(kind==='pin')f.tags.set(f.config.rollbackImageTag,newImage);if(kind==='backup')input.backupId='backup-not-found';
  if(kind==='reason'){const file=path.join(f.config.storageRoot,'system','backups',input.backupId,'manifest.json');const value=JSON.parse(await readFile(file,'utf8'));value.reason='unrelated-operation';await save(file,value);}
  await assert.rejects(f.runner.rollbackDeploymentHold(input));assert.ok(!f.events.some(e=>e.startsWith('tag:')));assert.equal((await f.runner.readDeploymentLifecycle()).state,'holding');
 });
});
test('interrupted tag switch retains closed writer fence; replay resumes same software transaction without data restore',async t=>{
 const f=await fixture(t);f.setTagFailure(true);await assert.rejects(f.runner.rollbackDeploymentHold(f.input),/FIXTURE_TAG_FAILURE/);
 assert.equal((await f.runner.readDeploymentLifecycle()).state,'rolling-back');assert.equal(await exists(f.config.transactionFencePath),true);
 f.setTagFailure(false);const result=await f.runner.rollbackDeploymentHold(f.input);assert.equal(result.lifecycle.state,'rolled-back');assert.equal(await readFile(f.marker,'utf8'),'post-update write preserved');assert.ok(!f.events.some(e=>/cutover-restore/.test(e)));
});
test('failed old-version health never opens transport or declares rollback successful',async t=>{
 const f=await fixture(t),original=f.runner.stopProductionServices.bind(f.runner);f.runner.stopProductionServices=async()=>{await original();f.setHealthFailure(true);};
 await assert.rejects(f.runner.rollbackDeploymentHold(f.input),/Software-Rücksetzung Active/);assert.equal(await exists(f.config.transactionFencePath),true);assert.equal((await f.runner.readDeploymentLifecycle()).state,'rolling-back');
 assert.equal(await exists(f.config.networkTransportGatePath),false);
});
test('rollback capability stays false before completed data commit and for old unproved holds',async t=>{
 const f=await fixture(t);await save(f.runner.journalPath(f.request.requestId),{...f.progress,status:'running'});assert.equal((await f.runner.publishDeploymentLifecycle()).canRollback,false);
 const old={...f.hold};delete old.requestDigest;delete old.rollbackMode;await save(f.config.lifecycleStatePath,old);assert.equal((await f.runner.publishDeploymentLifecycle()).canRollback,false);
 await assert.rejects(f.runner.rollbackDeploymentHold(f.input));assert.ok(!f.events.some(e=>e.startsWith('tag:')));
});

test('offline migrations and expired holds cannot advertise or execute software rollback',async t=>{
 await t.test('offline',async t=>{const f=await fixture(t,{offline:true});assert.equal((await f.runner.publishDeploymentLifecycle()).canRollback,false);await assert.rejects(f.runner.rollbackDeploymentHold(f.input),/DATA_COMPATIBILITY_REQUIRED/);assert.ok(!f.events.some(e=>e.startsWith('tag:')));});
 await t.test('expired',async t=>{const f=await fixture(t);f.runner.clock=()=>new Date(now.getTime()+15*24*60*60_000);assert.equal((await f.runner.publishDeploymentLifecycle()).canRollback,false);await assert.rejects(f.runner.rollbackDeploymentHold(f.input),/HOLD_EXPIRED/);assert.ok(!f.events.some(e=>e.startsWith('tag:')));});
});

test('module version snapshot mismatch keeps predecessor writer fence closed',async t=>{
 const f=await fixture(t);await assert.rejects(f.runner.rollbackDeploymentHold({...f.input,moduleVersions:[{key:'app.required',version:'1.0.0',enabled:true,runtime:'backend'}]}),/Software-Rücksetzung Module/);
 assert.equal(await exists(f.config.transactionFencePath),true);assert.equal(await exists(f.config.networkTransportGatePath),false);assert.equal((await f.runner.readDeploymentLifecycle()).state,'rolling-back');
});

test('boot recovery reconciles durable manual rollback crash boundaries without replaying data',async t=>{
 for(const boundary of ['rollback-decided','fence-released','terminal-lifecycle'])await t.test(boundary,async t=>{
  const f=await fixture(t),saveProgress=f.runner.saveProgress.bind(f.runner),release=f.runner.releaseRuntimeAfterDecision.bind(f.runner),writeLifecycle=f.runner.writeDeploymentLifecycle.bind(f.runner);
  if(boundary==='rollback-decided')f.runner.saveProgress=async(progress:Record<string,unknown>,phase:string,message:string)=>{await saveProgress(progress,phase,message);if(phase==='software-rollback-decided')throw Error('FIXTURE_CRASH');};
  if(boundary==='fence-released')f.runner.releaseRuntimeAfterDecision=async(...args:unknown[])=>{await release(...args);throw Error('FIXTURE_CRASH');};
  if(boundary==='terminal-lifecycle')f.runner.writeDeploymentLifecycle=async(value:{state:string})=>{await writeLifecycle(value);if(value.state==='rolled-back')throw Error('FIXTURE_CRASH');};
  await assert.rejects(f.runner.rollbackDeploymentHold(f.input),/FIXTURE_CRASH/);
  if(boundary==='terminal-lifecycle')assert.equal(JSON.parse(await readFile(f.runner.journalPath(f.commandId),'utf8')).status,'rolled-back');
  f.runner.saveProgress=saveProgress;f.runner.releaseRuntimeAfterDecision=release;f.runner.writeDeploymentLifecycle=writeLifecycle;
  await f.runner.releaseLock();f.runner.config.bootRecovery=true;const recovered=await f.runner.processNext();assert.equal(recovered.ok,true);
  assert.equal((await f.runner.readDeploymentLifecycle()).state,'rolled-back');assert.equal(await exists(f.config.transactionFencePath),false);assert.equal(await readFile(f.marker,'utf8'),'post-update write preserved');
  const journal=JSON.parse(await readFile(f.runner.journalPath(f.commandId),'utf8'));assert.equal(journal.status,'rolled-back');assert.equal(journal.flags.rollbackSnapshotCleanupComplete,true);assert.equal(await exists(f.runner.resultPath(f.commandId)),true);
  assert.ok(!f.events.some(e=>/cutover-restore|run .*update-snapshot-restore/.test(e)));
  f.runner.runtimeDeactivationRequested=async()=>true;assert.equal((await f.runner.assertRuntimeDeactivationSafe()).ok,true);
 });
});

test('module-aware rollback admits declared frontend/disabled shapes and rejects unexplained runtime states',async t=>{
 const key='addon.fixture',version='1.0.0';
 for(const c of [
  {name:'disabled absent',enabled:false,runtime:'disabled',status:null,ok:true},
  {name:'disabled skipped',enabled:false,runtime:'disabled',status:'skipped',ok:true},
  {name:'disabled loaded',enabled:false,runtime:'disabled',status:'loaded',ok:false},
  {name:'frontend skipped',enabled:true,runtime:'frontend-only',status:'skipped',ok:true},
  {name:'frontend loaded',enabled:true,runtime:'frontend-only',status:'loaded',ok:true},
  {name:'frontend missing',enabled:true,runtime:'frontend-only',status:null,ok:false},
  {name:'backend skipped',enabled:true,runtime:'backend',status:'skipped',ok:false},
  {name:'backend loaded',enabled:true,runtime:'backend',status:'loaded',ok:true},
 ])await t.test(c.name,async t=>{const f=await fixture(t);f.setModules(c.status?[{key,version,status:c.status}]:[]);const probe=f.runner.waitForRollbackModuleHealth('0.1.23',[{key,version,enabled:c.enabled,runtime:c.runtime}]);if(c.ok)await probe;else await assert.rejects(probe,/Software-Rücksetzung Module/);});
 await t.test('unknown skipped extra',async t=>{const f=await fixture(t);f.setModules([{key,version,status:'skipped'}]);await assert.rejects(f.runner.waitForRollbackModuleHealth('0.1.23',[]),/Software-Rücksetzung Module/);});
});
