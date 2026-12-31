import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {writeJsonAtomic,readJsonIfExists} from './io.mjs';
import {authenticateUpdateRunnerRequest} from './request-auth.mjs';

const PROTOCOL='bonni.docker-restore/v1';
export const RESTORE_WRITERS=Object.freeze(['runtime-proxy','backend-active','backend-emergency','backend-candidate','database-bootstrap','candidate-bootstrap','candidate-migrator','database-migrator','update-snapshot-create','update-snapshot-restore','update-snapshot-cleanup']);
const SERVICE='restore-helper',JOB_ROOT='/var/lib/bonni-restore/jobs';
const fail=code=>{throw Object.assign(new Error(code),{code});};
function parsed(result){let value;try{value=JSON.parse(result.stdout);}catch{fail('RESTORE_DOCKER_HELPER_RESPONSE_INVALID');}if(value?.protocol!==PROTOCOL)fail('RESTORE_DOCKER_HELPER_RESPONSE_INVALID');return value;}
export function createDockerRestoreBridge({jobRoot=JOB_ROOT,requestRoot='/var/lib/bonni-restore/requests',clock=()=>new Date()}={}){
  const writers = runner => runner.config.restoreWriters || RESTORE_WRITERS;
  async function invoke(runner,command,id,imageId){await runner.assertLockOwnership();imageId||=await runner.docker.imageId(runner.config.canonicalActiveImage);if(!/^sha256:[a-f0-9]{64}$/.test(imageId))fail('RESTORE_DOCKER_CONFIRMED_IMAGE_REQUIRED');const result=await runner.docker.compose(['--profile','restore','run','--rm','--no-deps',SERVICE,command,...(id?[id]:[])],{env:{BONNI_RESTORE_HELPER_IMAGE:imageId},timeoutMs:60*60_000});await runner.assertLockOwnership();return parsed(result);}
  async function stopped(runner){await runner.assertLockOwnership();const running=await runner.docker.runningServiceContainers(writers(runner));if(running.length)fail('RESTORE_DOCKER_WRITERS_RUNNING');}
  async function stop(runner){
    await runner.closeNetworkTransport('data-operation');await runner.docker.compose(['--profile','update','stop',...writers(runner)],{timeoutMs:120000});await runner.docker.stopRunningServiceContainers(writers(runner));await stopped(runner);
  }
  async function runJob(runner,command='execute',payload={},imageId){
    if(!['execute','cutover-create','cutover-restore','realtime-admit','production-migrate','emergency-provision','backup-create'].includes(command))fail('RESTORE_DOCKER_COMMAND_INVALID');
    if(['production-migrate','emergency-provision','backup-create'].includes(command)&&runner.config.deploymentProfile!=='core-x-managed/v1')fail('CORE_X_PRODUCTION_PROFILE_REQUIRED');
    if(command==='realtime-admit'&&(!payload||Object.keys(payload).length!==1||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(payload.operationId||'')))fail('RESTORE_DOCKER_JOB_REQUIRED');
    await runner.docker.stopRunningServiceContainers([SERVICE]);if((await runner.docker.runningServiceContainers([SERVICE])).length)fail('RESTORE_DOCKER_ORPHAN_HELPER_RUNNING');
    await stopped(runner);imageId||=await runner.docker.imageId(runner.config.canonicalActiveImage);await fs.mkdir(jobRoot,{recursive:true,mode:0o700});let id=command==='realtime-admit'?payload.operationId:crypto.randomUUID();
    if(command.startsWith('cutover-')||command==='backup-create'){const marker=path.join(runner.config.privateRoot,command==='backup-create'?'native-backup-job.json':'cutover-job.json'),previous=await readJsonIfExists(marker);if(previous?.command===command&&previous.imageId===imageId&&JSON.stringify(previous.payload)===JSON.stringify(payload))id=previous.id;else await writeJsonAtomic(marker,{id,command,payload,imageId});}
    const file=path.join(jobRoot,id+'.json');let failure=null,refreshing=false;
    const refresh=async()=>{if(refreshing)return;refreshing=true;try{await stopped(runner);const now=clock();await writeJsonAtomic(file,{protocol:PROTOCOL,id,command,payload,imageId,project:runner.config.project,services:writers(runner),writersStopped:true,updatedAt:now.toISOString(),expiresAt:new Date(now.getTime()+15000).toISOString()});}catch(error){failure=error;await fs.unlink(file).catch(()=>{});}finally{refreshing=false;}};
    await refresh();if(failure)throw failure;const timer=setInterval(()=>{void refresh();},5000);timer.unref();
    try{const result=await invoke(runner,command,id,imageId);if(failure)throw failure;await stopped(runner);return result;}
    finally{clearInterval(timer);while(refreshing)await new Promise(resolve=>setTimeout(resolve,10));await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});}
  }
  async function resumeRuntime(runner){
    if(runner.config.bootRecovery)return;
    const source=await fs.readFile(runner.config.activeEnvironmentPath,'utf8'),versions=[...source.matchAll(/^SYSTEM_VERSION=(\S+)$/gm)];
    if(versions.length!==1||!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(versions[0][1]))fail('RESTORE_DOCKER_ACTIVE_VERSION_REQUIRED');const version=versions[0][1];
    await runner.startCanonicalActive(version);await runner.waitForHealth(()=>runner.docker.health('backend-active'),'active',version,'Active nach Datenoperation');await runner.startEmergency();
    await runner.docker.compose(['up','-d','--no-deps','--force-recreate','runtime-proxy'],{env:{ACTIVE_BACKEND:runner.config.activeProxyService||'backend-active',ACTIVE_BACKEND_PORT:runner.config.proxyBackendPort||'4000',EMERGENCY_BACKEND:runner.config.emergencyProxyService||'backend-emergency',EMERGENCY_BACKEND_PORT:runner.config.proxyBackendPort||'4000'}});
    await runner.waitForHealth(()=>runner.docker.proxyHealth('backend-active','active'),'active',version,'Proxy nach Datenoperation');await runner.openNetworkTransport('data-operation-confirmed');
  }
  async function process(runner){
    await runner.assertLockOwnership();
    if(await fs.lstat(path.join(runner.config.privateRoot,'realtime-admission-job.json')).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error))){await stop(runner);fail('RESTORE_DOCKER_REALTIME_ADMISSION_INCOMPLETE');}
    await runner.docker.stopRunningServiceContainers([SERVICE]);
    const transaction=await readJsonIfExists(runner.config.transactionFencePath);
    if(transaction){
      const known=await readJsonIfExists(path.join(runner.config.privateRoot,'cutover-job.json')),native=await readJsonIfExists(path.join(runner.config.privateRoot,'native-backup-job.json'));let conflict=Boolean(await readJsonIfExists(path.join(runner.config.privateRoot,'data-operation.json')));
      let nativeOwned=false;
      if(runner.config.deploymentProfile==='core-x-managed/v1'&&native?.command==='backup-create'&&native.payload?.protocol==='bonni.core-x-native-backup/v1')try{
        const lifecycle=await runner.readDeploymentLifecycle();
        if(lifecycle?.state==='rolling-back'&&lifecycle.rollbackCommandId===transaction.requestId){
          const operation={requestId:lifecycle.rollbackCommandId,workflowId:lifecycle.workflowId,currentVersion:lifecycle.targetVersion,targetVersion:lifecycle.previousVersion};
          // The original workflow ID is retained in the authenticated hold.
          const original=await runner.verifiedManualRollbackSource(lifecycle);operation.workflowId=original.workflowId;
          await runner.readTransactionFence(operation,{required:true});
          nativeOwned=native.imageId===lifecycle.targetImageId&&native.payload.backupId===lifecycle.rollbackBackupId&&native.payload.reason===`before-deployment-rollback:${lifecycle.holdId}:${lifecycle.generation}:${lifecycle.rollbackCommandId}`&&native.payload.currentVersion===lifecycle.targetVersion&&native.payload.previousVersion===lifecycle.previousVersion&&JSON.stringify(native.payload.moduleVersions)===JSON.stringify(lifecycle.rollbackModuleVersions);
        }else{
          const claim=authenticateUpdateRunnerRequest(await readJsonIfExists(path.join(runner.config.claimedRoot,transaction.requestId+'.request.json')),runner.requestSecret,{allowExpired:true,now:runner.clock?.()||clock()}),journal=await readJsonIfExists(runner.journalPath(claim.requestId));await runner.readTransactionFence(claim,{required:true});
          nativeOwned=journal?.flags?.managedBackupRequested===true&&journal.flags.activePromoteStarted!==true&&native.imageId===journal.oldImageId&&native.payload.backupId===claim.backupId&&native.payload.reason==='before-update:'+claim.targetVersion&&native.payload.currentVersion===claim.currentVersion&&native.payload.previousVersion===undefined&&native.payload.moduleVersions===undefined;
        }
      }catch{nativeOwned=false;}
      for(const root of [requestRoot,path.join(runner.config.storageRoot,'system')]){
        const backupRequest=await readJsonIfExists(path.join(root,'backup-request.json'));
        if(backupRequest&&(!nativeOwned||backupRequest.backupId!==native.payload.backupId||backupRequest.reason!==native.payload.reason))conflict=true;const request=await readJsonIfExists(path.join(root,'restore-request.json'));
        if(request){
          if(known?.command!=='cutover-restore'||request.controlOperationId!==known.id){conflict=true;continue;}
          const claim=authenticateUpdateRunnerRequest(await readJsonIfExists(path.join(runner.config.claimedRoot,transaction.requestId+'.request.json')),runner.requestSecret,{allowExpired:true,now:runner.clock?.()||clock()});
          await runner.readTransactionFence(claim,{required:true});
          if(known.payload.snapshotId!==claim.requestId||known.payload.workflowId!==claim.workflowId||known.payload.backupId!==claim.backupId||known.payload.currentVersion!==claim.currentVersion)conflict=true;
        }
      }
      if(conflict){await stop(runner);fail('RESTORE_DOCKER_UPDATE_CUTOVER_PENDING');}return null;
    }
    // A previous runner can die while its one-off helper remains alive. It is
    // stopped under the new existing runner lease before any new FS writer.
    await runner.docker.stopRunningServiceContainers([SERVICE]);
    let state;
    try{state=await invoke(runner,'inspect');}catch(error){
      const missing=String(error.result?.stderr||'').includes("Cannot find module '/app/backend/scripts/backup/docker-restore-helper.mjs'");
      const indicators=await Promise.all([path.join(requestRoot,'restore-request.json'),path.join(requestRoot,'backup-request.json'),path.join(runner.config.storageRoot,'system','restore-request.json'),path.join(runner.config.storageRoot,'system','backup-request.json'),path.join(runner.config.privateRoot,'data-operation.json'),'/run/bonni-restore/launch-gate.json'].map(file=>fs.lstat(file).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e))));
      if(missing&&!indicators.some(Boolean)){await writeJsonAtomic(path.join(runner.config.ipcRoot,'restore-capability.json'),{schemaVersion:1,mode:'docker',updatedAt:clock().toISOString(),restore:{protocol:'bonni.restore-host/v1',ready:false,profileSha256:null,physicalKeys:[]}},runner.config.deploymentProfile?0o644:0o600);return null;}
      await stop(runner);throw error;
    }
    if(typeof state.pendingRestore!=='boolean'||typeof state.pendingBackup!=='boolean'||typeof state.requiresLaunchCheck!=='boolean')fail('RESTORE_DOCKER_HELPER_RESPONSE_INVALID');
    await writeJsonAtomic(path.join(runner.config.ipcRoot,'restore-capability.json'),{schemaVersion:1,mode:'docker',updatedAt:clock().toISOString(),restore:state.restore},runner.config.deploymentProfile?0o644:0o600);
    const marker=path.join(runner.config.privateRoot,'data-operation.json'),previous=await readJsonIfExists(marker);
    if(!state.pendingRestore&&!state.pendingBackup&&!previous){if(state.requiresLaunchCheck&&runner.config.bootRecovery)await invoke(runner,'launch');return null;}
    if(await fs.lstat(runner.config.transactionFencePath).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error)))fail('RESTORE_DOCKER_UPDATE_CUTOVER_PENDING');
    await writeJsonAtomic(marker,{schemaVersion:1,status:'running',createdAt:previous?.createdAt||clock().toISOString()});await stop(runner);
    let result={ok:true,processed:false};if(state.pendingRestore||state.pendingBackup)result=await runJob(runner);else await invoke(runner,'launch');
    if(result.ok!==true)fail('RESTORE_DOCKER_COMPLETION_REQUIRED');await resumeRuntime(runner);await runner.assertLockOwnership();await fs.unlink(marker);
    return{ok:true,processed:true,result:{status:'completed',message:'Datenoperation vollständig geprüft.'}};
  }
  async function admitRealtime(runner,operationId){
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(operationId||''))fail('RESTORE_DOCKER_JOB_REQUIRED');
    await runner.assertLockOwnership();
    if(await runner.runtimeDeactivationRequested())fail('RESTORE_DOCKER_RUNTIME_DEACTIVATING');
    for(const file of [runner.config.transactionFencePath,path.join(runner.config.privateRoot,'data-operation.json')])if(await fs.lstat(file).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error)))fail('RESTORE_DOCKER_UPDATE_CUTOVER_PENDING');
    const marker=path.join(runner.config.privateRoot,'realtime-admission-job.json'),previous=await readJsonIfExists(marker);
    if(!previous&&await fs.lstat(marker).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error)))fail('RESTORE_DOCKER_REALTIME_ADMISSION_INCOMPLETE');
    const imageId=await runner.docker.imageId(runner.config.canonicalActiveImage);
    if(previous&&(previous.schemaVersion!==1||previous.operationId!==operationId||previous.imageId!==imageId))fail('RESTORE_DOCKER_REALTIME_ADMISSION_INCOMPLETE');
    const state=await invoke(runner,'inspect',undefined,imageId);
    if(state.pendingRestore!==false||state.pendingBackup!==false)fail('APP_REALTIME_INITIAL_RESTORE_OR_BACKUP_PENDING');
    await writeJsonAtomic(marker,{schemaVersion:1,operationId,imageId,status:'running'});
    await stop(runner);
    const result=await runJob(runner,'realtime-admit',{operationId},imageId);
    if(result.ok!==true||result.published!==true||result.operationId!==operationId)fail('RESTORE_DOCKER_REALTIME_ADMISSION_REQUIRED');
    if(await runner.runtimeDeactivationRequested())fail('RESTORE_DOCKER_RUNTIME_DEACTIVATING');
    await resumeRuntime(runner);await runner.assertLockOwnership();await fs.unlink(marker);
    return result;
  }
  async function provisionInitialEmergency(runner){
    await runner.assertLockOwnership();
    if(runner.config.deploymentProfile!=='core-x-managed/v1'||await runner.readDeploymentLifecycle())fail('EMERGENCY_INITIAL_PROVISION_PROFILE_REQUIRED');
    for(const file of [runner.config.transactionFencePath,path.join(runner.config.privateRoot,'data-operation.json'),path.join(runner.config.privateRoot,'realtime-admission-job.json')])if(await fs.lstat(file).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))fail('EMERGENCY_INITIAL_PROVISION_OPERATION_PENDING');
    for(const directory of [runner.config.claimedRoot,runner.config.journalRoot,runner.config.requestsRoot,runner.config.lifecycleRequestsRoot])if((await fs.readdir(directory,{withFileTypes:true})).some(item=>item.isFile()))fail('EMERGENCY_INITIAL_PROVISION_OPERATION_PENDING');
    await stop(runner);const result=await runJob(runner,'emergency-provision');if(result.ok!==true||result.ready!==true)fail('EMERGENCY_PROVISION_COMPLETION_REQUIRED');return result;
  }
  return{process,invoke,runJob,stopped,stop,admitRealtime,provisionInitialEmergency};
}
