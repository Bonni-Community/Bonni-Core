import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHostRestoreRuntime,executeHostBackup,inspectHostRestoreCapability,readRestoreMaintenanceProfile } from './restore-host-runtime.mjs';
import {CORE_X_RESTORE_LAYOUT,resolveRestoreLayout} from './core-x-restore-layout.mjs';

export const DOCKER_RESTORE_PROTOCOL='bonni.docker-restore/v1';
export const DOCKER_RESTORE_WRITERS=Object.freeze(['runtime-proxy','backend-active','backend-emergency','backend-candidate','database-bootstrap','candidate-bootstrap','candidate-migrator','database-migrator','update-snapshot-create','update-snapshot-restore','update-snapshot-cleanup']);
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=code=>{throw Object.assign(new Error(code),{code});};
export async function assertDockerRestoreProgramSeparation(backendRoot,roots){
  const ancestors=new Set();let current=path.resolve(backendRoot);
  for(;;){const stat=await fs.stat(current);ancestors.add(String(stat.dev)+':'+String(stat.ino));const parent=path.dirname(current);if(parent===current)break;current=parent;}
  for(const root of roots){const stat=await fs.stat(root);if(ancestors.has(String(stat.dev)+':'+String(stat.ino)))fail('RESTORE_DOCKER_PROGRAM_ROOT_OVERLAP');}
}
async function json(file,optional=false){
  const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch(error=>{if(optional&&error.code==='ENOENT')return null;throw error;});if(!fd)return null;
  try{const before=await fd.stat();if(!before.isFile()||before.nlink!==1||before.size<2||before.size>8*1024*1024||before.mode&0o077)fail('RESTORE_DOCKER_PRIVATE_RECORD_UNSAFE');
    const bytes=await fd.readFile();const after=await fd.stat();if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)fail('RESTORE_DOCKER_RECORD_CHANGED');return JSON.parse(bytes.toString('utf8'));
  }finally{await fd.close();}
}
export function createDockerRestoreHelper({context,jobRoot,programRoot,project,imageId,writers=DOCKER_RESTORE_WRITERS,clock=()=>new Date(),ports={}}){
  const runtimeFactory=ports.runtimeFactory||createHostRestoreRuntime,backup=ports.backup||executeHostBackup,capability=ports.capability||(async()=>{try{await assertFixedRoots();return await inspectHostRestoreCapability(context);}catch{return{protocol:'bonni.restore-host/v1',ready:false,profileSha256:null,physicalKeys:[]};}});
  async function work(){
    const active=await json(path.join(context.controlRoot,'active-operation.json'),true);
    const source=await Promise.all([...new Set([context.requestRoot,path.join(context.storageRoot,'system')].filter(Boolean))].map(root=>fs.lstat(path.join(root,'restore-request.json')).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error))));
    const next=await json(path.join(context.controlRoot,'next-request.json'),true);
    const backupRecord=await json(path.join(context.controlRoot,'backup-operation.json'),true);
    const backupSource=await Promise.all([...new Set([context.requestRoot,path.join(context.storageRoot,'system')].filter(Boolean))].map(root=>fs.lstat(path.join(root,'backup-request.json')).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error))));
    return {pendingRestore:Boolean(source.some(Boolean)||next||active&&active.phase!=='completed'),pendingBackup:Boolean(backupRecord||backupSource.some(Boolean)),requiresLaunchCheck:Boolean(active)};
  }
  async function inspect(){return {protocol:DOCKER_RESTORE_PROTOCOL,...await work(),restore:await capability(context)};}
  async function verifyJob(id,command='execute'){
    if(!UUID.test(id||''))fail('RESTORE_DOCKER_JOB_REQUIRED');const job=await json(path.join(jobRoot,id+'.json'));
    const age=clock().getTime()-Date.parse(job.updatedAt||''),expiry=Date.parse(job.expiresAt||'')-clock().getTime();
    if(job.protocol!==DOCKER_RESTORE_PROTOCOL||job.id!==id||job.command!==command||job.project!==project||!/^sha256:[a-f0-9]{64}$/.test(imageId||'')||job.imageId!==imageId||job.writersStopped!==true||!Number.isFinite(age)||age< -5000||age>15000||!Number.isFinite(expiry)||expiry<=0||expiry>20000
      ||JSON.stringify(job.services)!==JSON.stringify(writers))fail('RESTORE_DOCKER_WRITER_PROOF_REQUIRED');
    return job;
  }
  async function assertFixedRoots(){
    const authority=await(ports.authority||readRestoreMaintenanceProfile)(context);
    if(context.expectedLayout===CORE_X_RESTORE_LAYOUT){
      const layout=resolveRestoreLayout(authority.profile,CORE_X_RESTORE_LAYOUT);
      if(JSON.stringify(authority.roots)!==JSON.stringify(layout.roots)||authority.roots.storageRoot!==context.storageRoot)fail('RESTORE_DOCKER_TARGET_ROOT_MISMATCH');
    }else if(authority.roots.storageRoot!==context.storageRoot||authority.roots.configurationRoot!=='/target-configuration'||authority.roots.runSystemRoot!=='/target-run-system')fail('RESTORE_DOCKER_TARGET_ROOT_MISMATCH');
    if(context.backendRoot)await assertDockerRestoreProgramSeparation(context.backendRoot,Object.values(authority.roots));
  }
  async function launch(){const runtime=await runtimeFactory(context);await runtime.publishLaunch(programRoot);return{protocol:DOCKER_RESTORE_PROTOCOL,ok:true,processed:false};}
  async function execute(id){
    await verifyJob(id);await assertFixedRoots();const pending=await work();
    if(pending.pendingRestore&&pending.pendingBackup)fail('RESTORE_DOCKER_OPERATION_CONFLICT');
    const verifyWritersStopped=()=>verifyJob(id).then(()=>undefined);
    let result,kind;
    if(pending.pendingBackup){kind='backup';result=await backup(context,{verifyWritersStopped});}
    else if(pending.pendingRestore){kind='restore';const runtime=await runtimeFactory(context);result=await runtime.restore({verifyWritersStopped});await runtime.publishLaunch(programRoot);}
    else{await launch();return{protocol:DOCKER_RESTORE_PROTOCOL,ok:true,processed:false};}
    await verifyWritersStopped();return{protocol:DOCKER_RESTORE_PROTOCOL,ok:true,processed:result.processed===true,kind};
  }
  async function cutover(command,id){
    const job=await verifyJob(id,command);await assertFixedRoots();
    const {createFullCohortCutover}=await import('./full-cohort-cutover.mjs');
    const adapter=createFullCohortCutover({context,snapshotBase:'/var/lib/bonni-rollback-snapshots',resultBase:'/var/lib/bonni-rollback-results',programRoot,imageId,controlOperationId:id,verifyWritersStopped:()=>verifyJob(id,command).then(()=>undefined)});
    const result=await adapter[command==='cutover-create'?'create':'restore'](job.payload);return{protocol:DOCKER_RESTORE_PROTOCOL,...result};
  }
  async function realtimeAdmit(id){
    await verifyJob(id,'realtime-admit');await assertFixedRoots();
    const pending=await work();if(pending.pendingRestore||pending.pendingBackup)fail('APP_REALTIME_INITIAL_RESTORE_OR_BACKUP_PENDING');
    const verifyWritersStopped=()=>verifyJob(id,'realtime-admit').then(()=>undefined);
    const runtime=await runtimeFactory(context);
    if(typeof runtime.publishInitialAppRealtimeAdmission!=='function')fail('RESTORE_DOCKER_REALTIME_ADMISSION_UNSUPPORTED');
    const result=await runtime.publishInitialAppRealtimeAdmission(programRoot,{operationId:id,verifyWritersStopped});
    await verifyWritersStopped();
    if(result?.published!==true||result.operationId!==id||!/^[a-f0-9]{64}$/.test(result.planHash||''))fail('RESTORE_DOCKER_REALTIME_ADMISSION_REQUIRED');
    return{protocol:DOCKER_RESTORE_PROTOCOL,ok:true,processed:true,kind:'realtime-admission',...result};
  }
  async function productionMigrate(id,credentials){
    if(context.expectedLayout!==CORE_X_RESTORE_LAYOUT)fail('CORE_X_PRODUCTION_PROFILE_REQUIRED');
    const job=await verifyJob(id,'production-migrate');await assertFixedRoots();
    const {executeManagedProductionMigration}=await import('../runtime/core-x-production-migration-lib.mjs');
    const result=await executeManagedProductionMigration({context,job,programRoot,imageId,...credentials,verifyWritersStopped:()=>verifyJob(id,'production-migrate').then(()=>undefined)});
    await verifyJob(id,'production-migrate');return{protocol:DOCKER_RESTORE_PROTOCOL,...result};
  }
  async function emergencyProvision(id,postgresMajor){
    if(context.expectedLayout!==CORE_X_RESTORE_LAYOUT)fail('CORE_X_PRODUCTION_PROFILE_REQUIRED');
    await verifyJob(id,'emergency-provision');await assertFixedRoots();
    const {provisionInitialManagedEmergency}=await import('../runtime/core-x-emergency-lib.mjs');
    const result=await provisionInitialManagedEmergency({context,postgresMajor,verifyWritersStopped:()=>verifyJob(id,'emergency-provision').then(()=>undefined)});
    await verifyJob(id,'emergency-provision');if(result.ready!==true)fail('EMERGENCY_PROVISION_COMPLETION_REQUIRED');
    return{protocol:DOCKER_RESTORE_PROTOCOL,ok:true,...result};
  }
  async function backupCreate(id){
    if(context.expectedLayout!==CORE_X_RESTORE_LAYOUT)fail('CORE_X_PRODUCTION_PROFILE_REQUIRED');
    const job=await verifyJob(id,'backup-create');await assertFixedRoots();
    const pending=await work();if(pending.pendingRestore)fail('RESTORE_DOCKER_OPERATION_CONFLICT');
    const {createManagedNativeBackup}=await import('./managed-native-backup.mjs');
    const result=await (ports.nativeBackup||createManagedNativeBackup)({context,payload:job.payload,programRoot,verifyWritersStopped:()=>verifyJob(id,'backup-create').then(()=>undefined)});
    await verifyJob(id,'backup-create');const {protocol:backupProtocol,...receipt}=result;return{protocol:DOCKER_RESTORE_PROTOCOL,backupProtocol,...receipt};
  }
  return{inspect,execute,launch,verifyJob,cutover,realtimeAdmit,productionMigrate,emergencyProvision,backupCreate};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const command=process.argv[2],jobCommand=['execute','cutover-create','cutover-restore','realtime-admit'].includes(command);
    if(!((['inspect','launch'].includes(command)&&process.argv.length===3)||(jobCommand&&process.argv.length===4)))fail('RESTORE_DOCKER_COMMAND_INVALID');
    if(jobCommand&&!UUID.test(process.argv[3]||''))fail('RESTORE_DOCKER_JOB_REQUIRED');
    const version=JSON.parse(await fs.readFile('/app/backend/package.json','utf8')).version;
    const context={profileFile:'/var/lib/bonni-restore/private/profile.json',controlRoot:'/var/lib/bonni-restore/private/control',storageRoot:'/target-storage',requestRoot:'/var/lib/bonni-restore/requests',gateFile:'/run/bonni-restore/launch-gate.json',backendRoot:'/host-program/SYSTEM/backend',coreVersion:version,environment:process.env};
    const helper=createDockerRestoreHelper({context,jobRoot:'/var/lib/bonni-restore/jobs',programRoot:'/restore-program',project:process.env.COMPOSE_PROJECT_NAME,imageId:process.env.BONNI_RESTORE_HELPER_IMAGE});
    let result;
    if(command==='inspect'&&process.argv.length===3)result=await helper.inspect();
    else if(command==='launch'&&process.argv.length===3)result=await helper.launch();
    else if(command==='execute'&&process.argv.length===4)result=await helper.execute(process.argv[3]);
    else if(['cutover-create','cutover-restore'].includes(command)&&process.argv.length===4)result=await helper.cutover(command,process.argv[3]);
    else if(command==='realtime-admit'&&process.argv.length===4)result=await helper.realtimeAdmit(process.argv[3]);
    else fail('RESTORE_DOCKER_COMMAND_INVALID');
    process.stdout.write(JSON.stringify(result)+'\n');
  }catch(error){console.error(/^[A-Z][A-Z0-9_]{2,100}$/.test(error.code||'')?error.code:'RESTORE_DOCKER_HELPER_FAILED');process.exitCode=1;}
}
