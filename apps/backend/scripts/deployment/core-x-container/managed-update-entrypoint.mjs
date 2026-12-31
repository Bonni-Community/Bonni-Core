// Every managed role verifies the pinned Core signature before arguments,
// credentials, mutable state, database clients or other application modules.
import {CORE_INTEGRITY_RECEIPT} from '../../../dist/system/integrity/core-integrity-bootstrap.js';
import fs from 'node:fs/promises';
import {CORE_X_MANAGED_PROFILE,CORE_X_MANAGED_RUNNABLE,CORE_X_MANAGED_RESTORE_WRITERS,resolveUpdateDeploymentProfile} from '../../../src/system/update-runner/deployment-profile.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
if(CORE_INTEGRITY_RECEIPT.root!=='/opt/bonni/core'||process.env.BONNI_UPDATE_DEPLOYMENT_PROFILE!==CORE_X_MANAGED_PROFILE||!['16','18'].includes(process.env.BONNI_POSTGRES_MAJOR))fail('UPDATE_CORE_X_MANAGED_IDENTITY_REQUIRED');
if(!CORE_X_MANAGED_RUNNABLE)fail('UPDATE_CORE_X_MANAGED_PROFILE_DRAFT');
process.umask(0o077);
const mode=process.argv[2];
const captureEnvironment=Object.fromEntries(['BONNI_CAPTURE_HOST_SOCKET','BONNI_CAPTURE_HOST_TOKEN_FILE','BONNI_CAPTURE_CORE_CALLBACK_SOCKET','BONNI_CAPTURE_CORE_CALLBACK_TOKEN_FILE'].filter(name=>process.env[name]!==undefined).map(name=>[name,process.env[name]]));
const context={profileFile:'/var/lib/bonni-restore/private/profile.json',controlRoot:'/var/lib/bonni-restore/private/control',storageRoot:'/target-bonni/product/storage',requestRoot:'/var/lib/bonni-restore/requests',gateFile:'/run/bonni-restore/launch-gate.json',backendRoot:'/opt/bonni/core/apps/backend',coreVersion:CORE_INTEGRITY_RECEIPT.version,expectedLayout:CORE_X_MANAGED_PROFILE,environment:captureEnvironment};
async function secret(name,minimum=32){
  const file='/run/secrets/'+name,s=await fs.lstat(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<minimum||s.size>4096)fail('UPDATE_CORE_X_SECRET_INVALID');
  const bytes=await fs.readFile(file);try{const value=bytes.toString('utf8').replace(/\r?\n$/u,'');if(value.length<minimum||/[\0\r\n]/u.test(value))fail('UPDATE_CORE_X_SECRET_INVALID');return value;}finally{bytes.fill(0);}
}
if(mode==='runner'){
  resolveUpdateDeploymentProfile(process.env);
  process.argv.splice(2,1);
  await import('../../../ops/update-runner/run.mjs');
}else if(mode==='restore-helper'){
  const args=process.argv.slice(3),command=args[0],job=['execute','cutover-create','cutover-restore','realtime-admit','production-migrate','emergency-provision','backup-create'].includes(command);
  if(!((['inspect','launch'].includes(command)&&args.length===1)||(job&&args.length===2&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args[1]))))fail('RESTORE_DOCKER_COMMAND_INVALID');
  context.environment={...captureEnvironment,MASTER_KEY:await secret('master_key')};
  const {createDockerRestoreHelper}=await import('../../backup/docker-restore-helper.mjs');
  const helper=createDockerRestoreHelper({context,jobRoot:'/var/lib/bonni-restore/jobs',programRoot:CORE_INTEGRITY_RECEIPT.root,project:process.env.COMPOSE_PROJECT_NAME,imageId:process.env.BONNI_RESTORE_HELPER_IMAGE,writers:CORE_X_MANAGED_RESTORE_WRITERS});
  let result;
  if(command==='inspect')result=await helper.inspect();else if(command==='launch')result=await helper.launch();else if(command==='execute')result=await helper.execute(args[1]);else if(command==='realtime-admit')result=await helper.realtimeAdmit(args[1]);else if(command==='production-migrate'){
    const file='/run/secrets/bonni-update/request.key',state=await fs.lstat(file);if(!state.isFile()||state.isSymbolicLink()||state.mode&0o077||state.size<32||state.size>4096)fail('UPDATE_CORE_X_SECRET_INVALID');
    const {loadTrustedReleaseKeys}=await import('../../../src/system/update-runner/trusted-keys.mjs');
    const {UPDATE_RUNNER_VERSION}=await import('../../../src/system/update-runner/update-runner.mjs');
    result=await helper.productionMigrate(args[1],{postgresMajor:Number(process.env.BONNI_POSTGRES_MAJOR),requestSecret:await fs.readFile(file),trustedKeys:await loadTrustedReleaseKeys({BONNI_UPDATE_TRUSTED_KEYS_DIR:'/run/secrets/bonni-update-trusted-keys'},CORE_INTEGRITY_RECEIPT.root),runnerVersion:UPDATE_RUNNER_VERSION});
  }else if(command==='emergency-provision')result=await helper.emergencyProvision(args[1],Number(process.env.BONNI_POSTGRES_MAJOR));else if(command==='backup-create')result=await helper.backupCreate(args[1]);else result=await helper.cutover(command,args[1]);
  console.log(JSON.stringify(result));
}else if(mode==='provision-profile'&&process.argv.length===3){
  const {provisionCoreXRestoreProfile}=await import('../../backup/core-x-restore-profile.mjs');
  await provisionCoreXRestoreProfile({context,masterKey:await secret('master_key'),databasePassword:await secret('database_password'),postgresMajor:Number(process.env.BONNI_POSTGRES_MAJOR)});
  console.log(JSON.stringify({ok:true,profile:CORE_X_MANAGED_PROFILE}));
}else if(mode==='snapshot-cleanup'&&process.argv.length===3){
  process.env.BONNI_UPDATE_ROLLBACK_SNAPSHOT_ROOT??='/var/lib/bonni-rollback-snapshots';
  process.env.BONNI_UPDATE_ROLLBACK_RESULT_ROOT??='/var/lib/bonni-rollback-results';
  await import('../../backup/update-cutover-retention.mjs');
}else if((mode==='bootstrap'&&process.argv.length===3)||(mode==='install-app'&&process.argv.length===5)){
  await import('./entrypoint.mjs');
}else if(mode==='start'&&process.argv.length===3){
  if(process.env.SYSTEM_SLOT_ROLE==='candidate'){
    const {assertManagedCandidateReady}=await import('../../runtime/core-x-candidate-cohort-lib.mjs');
    await assertManagedCandidateReady({stateRoot:'/var/lib/bonni',masterKey:await secret('master_key'),coreVersion:CORE_INTEGRITY_RECEIPT.version,requireMigrated:true,postgresMajor:Number(process.env.BONNI_POSTGRES_MAJOR)});
  }else if(!['active','emergency'].includes(process.env.SYSTEM_SLOT_ROLE))fail('UPDATE_CORE_X_SLOT_ROLE_INVALID');
  if(process.env.SYSTEM_SLOT_ROLE==='emergency')await import('./emergency-entrypoint.mjs');else await import('./entrypoint.mjs');
}else fail('UPDATE_CORE_X_MANAGED_COMMAND_INVALID');
