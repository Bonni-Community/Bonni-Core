import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {assertNativeCaptureOperationSafe} from './native-capture-operation-gate.mjs';
import {readRestoreMaintenanceProfile,captureFullDatabaseBackup,createHostRestoreRuntime,validateHostRestoreTopology} from './restore-host-runtime.mjs';
import {createPostgresCohortBackupDriver} from './postgres-cohort-driver.mjs';
import {snapshotDirectory,inventoryTree,sha256File,verifyCutoverSnapshot} from './update-cutover-snapshot-lib.mjs';
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const hash=x=>createHash('sha256').update(canonical(x)).digest('hex'),fail=code=>{throw Object.assign(new Error(code),{code});};
async function atomic(file,value,mode=0o600){await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});const tmp=file+'.'+randomUUID()+'.tmp',fd=await fs.open(tmp,'wx',mode);try{await fd.writeFile(JSON.stringify(value,null,2)+'\n');await fd.sync();}finally{await fd.close();}await fs.rename(tmp,file);const parent=await fs.open(path.dirname(file),'r');try{await parent.sync();}finally{await parent.close();}}
async function read(file,optional=false){const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch(e=>{if(optional&&e.code==='ENOENT')return null;throw e;});if(!fd)return null;try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size>128*1024*1024)fail('CUTOVER_PRIVATE_RECORD_UNSAFE');return JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}}
async function copy(source,target){const s=await fs.lstat(source);if(s.isSymbolicLink()||!s.isDirectory()&&!s.isFile()||s.isFile()&&s.nlink!==1)fail('CUTOVER_SOURCE_UNSAFE');if(s.isDirectory()){await fs.mkdir(target,{recursive:true,mode:s.mode&0o777});for(const name of(await fs.readdir(source)).sort())await copy(path.join(source,name),path.join(target,name));const fd=await fs.open(target,'r');try{await fd.sync();}finally{await fd.close();}}else{await fs.copyFile(source,target);const fd=await fs.open(target,'r');try{await fd.sync();}finally{await fd.close();}}}
function identity(payload,imageId,programSha256,profileSha256){
  if(!payload||Object.keys(payload).some(k=>!['snapshotId','workflowId','backupId','currentVersion','restoreAttemptId','manifestSha256'].includes(k))||!['snapshotId','workflowId'].every(k=>/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(payload[k]||''))
    ||!/^backup-[A-Za-z0-9._-]{4,120}$/.test(payload.backupId||'')||!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(payload.currentVersion||'')||!/^sha256:[a-f0-9]{64}$/.test(imageId||''))fail('CUTOVER_CONTEXT_INVALID');
  return{schemaVersion:1,snapshotId:payload.snapshotId,workflowId:payload.workflowId,backupId:payload.backupId,currentVersion:payload.currentVersion,sourceImageId:imageId,programSha256,profileSha256};
}
export function createFullCohortCutover({context,snapshotBase,resultBase,programRoot,imageId,controlOperationId,verifyWritersStopped,ports={}}){
  async function base(payload){
    assertNativeCaptureOperationSafe('cutover-full-cohort',{storageRoot:context.storageRoot,environment:context.environment});
    await verifyWritersStopped();const authority=await readRestoreMaintenanceProfile(context),programSha256=await sha256File(path.join(programRoot,'CORE-INTEGRITY.json'));
    if(authority.coreVersion!==payload.currentVersion)fail('CUTOVER_PROGRAM_VERSION_MISMATCH');
    const binding=identity(payload,imageId,programSha256,authority.profileSha256),privateRoot=path.join(context.controlRoot,'cutover',payload.snapshotId);
    await fs.mkdir(privateRoot,{recursive:true,mode:0o700});return{authority,binding,privateRoot};
  }
  async function create(payload){
    const {authority,binding,privateRoot}=await base(payload),recordFile=path.join(privateRoot,'capture.json');let record=await read(recordFile,true);
    if(record&&canonical(record.binding)!==canonical(binding))fail('CUTOVER_CAPTURE_EPOCH_MISMATCH');
    const driver=(ports.backupFactory||createPostgresCohortBackupDriver)({maintenanceProfiles:authority.maintenanceProfiles});
    if(!record){const targets=await driver.inspect(authority.profile.targets.map(({key,database,domains,clusterKey='default'})=>({key,database,domains,clusterKey})));record={binding,phase:'prepared',plan:{opId:randomUUID(),profileHash:authority.profileSha256,targets}};await atomic(recordFile,record);}
    const release=await driver.acquire(record.plan);
    try{
      if(record.phase!=='sealed'&&record.phase!=='completed'){
        await verifyWritersStopped();await driver.fence(record.plan);await atomic(recordFile,{...record,phase:'fenced'});
        const proof=await captureFullDatabaseBackup({authority,backupId:'backup-cutover-'+payload.snapshotId,sourcePlan:record.plan,sourceTargets:record.plan.targets,driver,verifyWritersStopped,previous:record.proof,reason:'update-cutover:'+payload.workflowId});
        await driver.verify(record.plan,proof.receipts);record={...record,phase:'sealed',proof};await atomic(recordFile,record);
      }
      if(!record.proof?.verified)fail('CUTOVER_CAPTURE_PROOF_REQUIRED');
      const final=snapshotDirectory(snapshotBase,payload.snapshotId),existing=await read(path.join(final,'manifest.json'),true);
      if(!existing){
        const temporary=path.join(snapshotBase,'.snapshot-'+payload.snapshotId+'.cohort'),known=await read(path.join(privateRoot,'temporary.json'),true);
        if(known&&known.binding!==hash(binding))fail('CUTOVER_TEMPORARY_CONFLICT');
        if(!known){if(await fs.lstat(temporary).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e)))fail('CUTOVER_TEMPORARY_CONFLICT');await atomic(path.join(privateRoot,'temporary.json'),{binding:hash(binding)});}
        if(await fs.lstat(temporary).then(s=>s.isSymbolicLink(),e=>e.code==='ENOENT'?false:Promise.reject(e)))fail('CUTOVER_TEMPORARY_CONFLICT');
        await fs.rm(temporary,{recursive:true,force:true});await fs.mkdir(temporary,{recursive:true,mode:0o700});
        const full=path.join(authority.backupRoot,'backup-cutover-'+payload.snapshotId);await copy(full,path.join(temporary,'cohort'));
        const fullManifest=await read(path.join(full,'manifest.json'));if(await sha256File(path.join(full,'manifest.json'))!==record.proof.manifestHash)fail('CUTOVER_CAPTURE_PROOF_MISMATCH');
        await fs.mkdir(path.join(temporary,'database'),{recursive:true,mode:0o700});await fs.copyFile(path.join(full,'database','database.dump'),path.join(temporary,'database','database.dump'));
        await copy(path.join(full,'storage'),path.join(temporary,'storage'));await copy(path.join(full,'run-system'),path.join(temporary,'run-system'));
        const source={...binding,targets:record.plan.targets,capture:fullManifest.capture};await atomic(path.join(temporary,'cohort-source.json'),source);
        const cohort={schemaVersion:1,relativeRoot:'cohort',manifestSha256:record.proof.manifestHash,sourceSha256:await sha256File(path.join(temporary,'cohort-source.json')),profileSha256:authority.profileSha256,programSha256:binding.programSha256,sourceImageId:imageId};
        const manifest={schemaVersion:1,id:payload.snapshotId,requestId:payload.snapshotId,workflowId:payload.workflowId,backupId:payload.backupId,currentVersion:payload.currentVersion,status:'completed',createdAt:new Date().toISOString(),files:await inventoryTree(temporary),cohort,restoreTopology:fullManifest.restoreTopology,capture:fullManifest.capture};
        await atomic(path.join(temporary,'manifest.json'),manifest);await fs.rename(temporary,final);const parent=await fs.open(snapshotBase,'r');try{await parent.sync();}finally{await parent.close();}
      }
      const verified=await verifyCutoverSnapshot({snapshotBase,...payload});
      if(verified.manifest.cohort?.sourceImageId!==imageId||verified.manifest.cohort?.profileSha256!==authority.profileSha256||verified.manifest.cohort?.programSha256!==binding.programSha256)fail('CUTOVER_CAPTURE_EPOCH_MISMATCH');
      await verifyWritersStopped();await driver.releaseOriginalConnections(record.plan);await atomic(recordFile,{...record,phase:'completed',manifestSha256:verified.manifestSha256});return{ok:true,manifestSha256:verified.manifestSha256};
    }finally{await release();}
  }
  async function restore(payload){
    const {authority,binding,privateRoot}=await base(payload),snapshot=await verifyCutoverSnapshot({snapshotBase,...payload}),c=snapshot.manifest.cohort;
    if(!c)fail('CUTOVER_LEGACY_COHORT_PROOF_REQUIRED');
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(payload.restoreAttemptId||'')||snapshot.manifestSha256!==payload.manifestSha256||c.programSha256!==binding.programSha256||c.sourceImageId!==imageId||c.profileSha256!==authority.profileSha256)fail('CUTOVER_RESTORE_EPOCH_MISMATCH');
    const capture=await read(path.join(privateRoot,'capture.json')),source=await read(path.join(snapshot.root,'cohort-source.json'));
    if(!capture||capture.phase!=='completed'||capture.manifestSha256!==snapshot.manifestSha256||canonical(capture.binding)!==canonical(binding)||canonical(source.targets)!==canonical(capture.plan.targets)||canonical(source.capture)!==canonical(snapshot.manifest.capture))fail('CUTOVER_SOURCE_INVENTORY_PROOF_REQUIRED');
    const cohortRoot=path.join(snapshot.root,'cohort'),full=await read(path.join(cohortRoot,'manifest.json'));
    if(await sha256File(path.join(cohortRoot,'manifest.json'))!==c.manifestSha256)fail('CUTOVER_CAPTURE_PROOF_MISMATCH');
    validateHostRestoreTopology(full,{...authority,backupLocation:cohortRoot});
    const requestFile=path.join(context.requestRoot||path.join(context.storageRoot,'system'),'restore-request.json'),before=await read(requestFile,true),intentFile=path.join(privateRoot,'restore-intent.json');let intent=await read(intentFile,true);
    if(intent){if(intent.restoreAttemptId!==payload.restoreAttemptId||intent.manifestSha256!==snapshot.manifestSha256)fail('CUTOVER_RESTORE_ATTEMPT_CONFLICT');}
    else{if(before)fail('CUTOVER_OTHER_RESTORE_PENDING');intent={restoreAttemptId:payload.restoreAttemptId,manifestSha256:snapshot.manifestSha256,request:{schemaVersion:1,backupId:full.id,backupPath:cohortRoot,status:'pending-restart',requestedAt:new Date().toISOString(),...(controlOperationId?{controlOperationId}:{})}};await atomic(intentFile,intent);}
    if(!before)await atomic(requestFile,intent.request);else if(canonical(before)!==canonical(intent.request))fail('CUTOVER_OTHER_RESTORE_PENDING');
    const runtime=await createHostRestoreRuntime(context,{
      resolveBackupLocation:async backupId=>{if(backupId!==full.id)fail('CUTOVER_BACKUP_BINDING_MISMATCH');return{absolutePath:cohortRoot,directory:''};},
      bindRestoreTargets:async targets=>targets.map(target=>{const original=source.targets.find(old=>old.key===target.key);if(!original||original.clusterId!==target.clusterId||original.database!==target.database||canonical(original.domains)!==canonical(target.domains))fail('CUTOVER_SOURCE_INVENTORY_PROOF_REQUIRED');const captureDatabaseCatalog={owner:target.owner,ownerOid:target.ownerOid,acl:target.acl,connectionLimit:target.connectionLimit,settings:target.settings};return{...target,captureDatabaseCatalog,captureDatabaseCatalogHash:hash(captureDatabaseCatalog),owner:original.owner,ownerOid:original.ownerOid,acl:original.acl,connectionLimit:original.connectionLimit,settings:original.settings,captureSecurity:target.security,captureSecurityHash:target.securityHash,security:original.security,securityHash:original.securityHash};})
    });
    await runtime.restore({verifyWritersStopped});await runtime.publishLaunch(programRoot);
    const result={schemaVersion:1,ok:true,snapshotId:payload.snapshotId,restoreAttemptId:payload.restoreAttemptId,manifestSha256:snapshot.manifestSha256,restoredAt:new Date().toISOString()};await atomic(path.join(resultBase,payload.snapshotId+'.json'),result);return{ok:true,manifestSha256:snapshot.manifestSha256};
  }
  return{create,restore};
}
