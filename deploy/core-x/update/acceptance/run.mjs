import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {ACCEPTANCE_ROOT,validateAcceptancePlan,verifyAcceptancePlanFiles,validateOwnedResource} from './contract.mjs';
import {createDockerUpdateToolClient} from './http-client.ts';
const execute=promisify(execFile),fail=code=>{throw Object.assign(new Error(code),{code});};
async function record(file){const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.mode&0o077||s.size<2||s.size>1024*1024)fail('ACCEPTANCE_PRIVATE_JSON_REQUIRED');return JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}}
const [planFile,selection]=process.argv.slice(2);
if(process.argv.length!==4||planFile!==ACCEPTANCE_ROOT+'/acceptance/plan.json'||!['preflight','16','18'].includes(selection))fail('ACCEPTANCE_RUN_ARGUMENTS_INVALID');
const plan=validateAcceptancePlan(await record(planFile));await verifyAcceptancePlanFiles(plan);
async function docker(args){try{return(await execute('docker',args,{timeout:60*60*1000,maxBuffer:8*1024*1024,env:{PATH:process.env.PATH,HOME:'/tmp',DOCKER_HOST:'unix:///var/run/docker.sock'}})).stdout.trim();}catch(error){const stderr=String(error.stderr||'');const code=stderr.includes('UPDATE_CORE_X_MANAGED_PROFILE_DRAFT')?'UPDATE_CORE_X_MANAGED_PROFILE_DRAFT':/Error: ([A-Z][A-Z0-9_]{8,100})/.exec(stderr)?.[1]||'COMMAND_FAILED';fail('ACCEPTANCE_DOCKER_'+code);}}
async function inspect(kind,id){return JSON.parse(await docker([kind,'inspect',id]));}
async function compose(c,args){return docker(['compose','--project-name',c.project,'--project-directory',c.root,'--env-file',c.root+'/release.env','-f',c.root+'/compose.yaml',...args]);}
async function helper(c,command){return compose(c,['--profile','restore','run','--rm','--no-deps','--entrypoint','node','--volume',plan.root+'/artifacts:/fixture-artifacts:ro','--volume',c.credentialsFile+':/fixture-credentials.json:ro','restore-helper','/opt/bonni/core/deploy/core-x/update/acceptance/fixture-io.mjs',command]).then(text=>JSON.parse(text.split('\n').find(line=>line.startsWith('BONNI_ACCEPTANCE_RESULT '))?.slice('BONNI_ACCEPTANCE_RESULT '.length)||'null'));}
async function until(probe,accept,code,timeout=15*60*1000){const deadline=Date.now()+timeout;while(Date.now()<deadline){try{const value=await probe();if(accept(value))return value;}catch(error){if(!String(error.message).startsWith('DOCKER_HTTP_FIXTURE')&&!String(error.message).includes('fetch failed'))throw error;}await new Promise(resolve=>setTimeout(resolve,1000));}fail('ACCEPTANCE_TIMEOUT_'+code);}
function totp(secret){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bits=[...secret.toUpperCase()].map(char=>{const n=alphabet.indexOf(char);if(n<0)fail('ACCEPTANCE_TOTP_SECRET_INVALID');return n.toString(2).padStart(5,'0');}).join('');const key=Buffer.from((bits.match(/.{8}/g)||[]).map(byte=>parseInt(byte,2)));const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const mac=createHmac('sha1',key).update(counter).digest(),offset=mac.at(-1)&15;return String((mac.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');}
async function verifyImages(c){for(const [role,id]of Object.entries(c.images)){const [image]=await inspect('image',id);if(image.Id!==id||image.Os!=='linux'||image.Architecture!=='amd64')fail('ACCEPTANCE_IMAGE_IDENTITY_INVALID');if(role!=='database'&&image.Config?.Labels?.['org.bonni.acceptance.nonce']!==plan.nonce)fail('ACCEPTANCE_IMAGE_NOT_OWNED');}}
for(const c of plan.cases)await verifyImages(c);
async function proveShippedAdmission(c){let rejected=false;try{await docker(['run','--rm','--pull','never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','-e','BONNI_UPDATE_DEPLOYMENT_PROFILE=core-x-managed/v1','-e','BONNI_POSTGRES_MAJOR='+c.major,'--entrypoint','node',c.images.shipped,'/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/managed-update-entrypoint.mjs','start']);}catch(error){rejected=String(error.message).includes('UPDATE_CORE_X_MANAGED_PROFILE_DRAFT');}if(!rejected)fail('ACCEPTANCE_SHIPPED_ADMISSION_NOT_REJECTED');}
if(selection==='preflight'){for(const c of plan.cases)await proveShippedAdmission(c);console.log(JSON.stringify({validated:true,shippedAdmissionRejectedBeforeRuntimeSecrets:true,sourceSha256:plan.sourceSha256}));process.exit(0);}
const c=plan.cases.find(item=>String(item.major)===selection),evidence={schema:'bonni.managed-docker-acceptance-result/v1',major:c.major,actualDocker:true,actualNativeHttp:false,syntheticIdentity:false,productionDataAccessed:false,productionKeysUsed:false,published:false,checks:{},ok:false};
const output=plan.root+'/evidence/result'+c.major+'.json';await fs.mkdir(path.dirname(output),{recursive:true,mode:0o700});
let watcher,watching=false,candidateObserved=false,watcherFailure;
async function observeCandidate(){if(watching)return;watching=true;try{
 const id=await compose(c,['--profile','update','ps','--quiet','backend-candidate']);if(!id)return;
 const [container]=await inspect('container',id),env=new Set(container.Config.Env||[]);
 if(container.Config.User!=='1000:1000'||container.HostConfig.ReadonlyRootfs!==true||Object.keys(container.HostConfig.PortBindings||{}).length||!env.has('SYSTEM_RUNTIME_SLOT=candidate')||!env.has('SYSTEM_SLOT_NAME=candidate')||!env.has('SYSTEM_UPDATE_PROBE_MODE=true'))fail('ACCEPTANCE_CANDIDATE_BOUNDARY_INVALID');
 const networks=Object.keys(container.NetworkSettings.Networks||{});if(networks.length!==1||networks[0]!==c.project+'_candidate')fail('ACCEPTANCE_CANDIDATE_NETWORK_INVALID');
 const [network]=await inspect('network',networks[0]);validateOwnedResource(network,c,plan.nonce);if(network.Internal!==true)fail('ACCEPTANCE_CANDIDATE_NETWORK_NOT_INTERNAL');
 for(const mount of container.Mounts||[]){if(mount.Type==='volume'&&!mount.Name.startsWith(c.project+'_candidate_'))fail('ACCEPTANCE_CANDIDATE_PRODUCTION_MOUNT');if(mount.Type==='bind'&&(mount.Destination!=='/run/secrets/master_key'||mount.RW!==false))fail('ACCEPTANCE_CANDIDATE_SECRET_MOUNT');}
 candidateObserved=true;
 }catch(error){if(String(error.message).startsWith('ACCEPTANCE_CANDIDATE'))watcherFailure=error;}finally{watching=false;}}
async function fixture(command){await compose(c,['--profile','runtime','stop','--timeout','30','update-runner']);try{return await helper(c,command);}finally{await compose(c,['--profile','runtime','up','-d','--no-deps','update-runner']);}}
async function install(client,version){
 await until(()=>client.status(),value=>value.canPrepare===true,'CAN_PREPARE_'+version);await client.action('prepare');await until(()=>client.status(),value=>value.state==='ready','PREPARE_'+version);
 await client.action('install');return until(()=>client.status(),value=>value.currentVersion===version&&['completed','holding'].includes(value.state),'INSTALL_'+version);
}
try{
 let rejected=false;
 try{await docker(['run','--rm','--pull','never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','-e','BONNI_UPDATE_DEPLOYMENT_PROFILE=core-x-managed/v1','-e','BONNI_POSTGRES_MAJOR='+c.major,'--entrypoint','node',c.images.shipped,'/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/managed-update-entrypoint.mjs','start']);}
 catch(error){rejected=String(error.message).includes('UPDATE_CORE_X_MANAGED_PROFILE_DRAFT');}
 if(!rejected)fail('ACCEPTANCE_SHIPPED_ADMISSION_NOT_REJECTED');evidence.checks.shippedAdmissionRejectedBeforeSecrets=true;
 const credentials=await record(c.credentialsFile);await fixture('seed');
 let mfaUsed=false;const client=createDockerUpdateToolClient({origin:'http://127.0.0.1:'+c.port,login:credentials.login,password:credentials.password,secondFactorCode:async()=>{mfaUsed=true;return totp(credentials.totpSecret);}});
 await client.login();if(!mfaUsed)fail('ACCEPTANCE_MFA_NOT_CHALLENGED');evidence.checks.genuineAdminLoginAndMfa=true;evidence.actualNativeHttp=true;
 const initial=await client.status();if(initial.currentVersion!=='0.1.23')fail('ACCEPTANCE_INITIAL_VERSION_INVALID');
 await fixture('publish-target');watcher=setInterval(()=>{void observeCandidate();},500);
 await install(client,'0.1.24');await observeCandidate();if(watcherFailure)throw watcherFailure;if(!candidateObserved)fail('ACCEPTANCE_CANDIDATE_NOT_OBSERVED');
 evidence.checks.actualToolHttpBackupQueueRunnerDockerUpdate=true;evidence.checks.candidatePrivatePassiveTopology=true;
 await fixture('mutate');const before=await fixture('snapshot');
 if(before.databaseValue!=='accepted-after-upgrade'||before.fileValue!=='accepted-after-upgrade')fail('ACCEPTANCE_BUSINESS_WRITE_MISSING');
 await until(()=>client.status(),value=>value.canRollback===true,'CAN_ROLLBACK');let staleRejected=false;try{await client.action('rollback','0'.repeat(64));}catch(error){staleRejected=String(error.message).includes('409');}
 if(!staleRejected)fail('ACCEPTANCE_STALE_REVIEW_ACCEPTED');
 await client.action('rollback');await until(()=>client.status(),value=>value.state==='rolled-back'&&value.currentVersion==='0.1.23','MANUAL_ROLLBACK');
 const after=await fixture('snapshot');if(after.databaseValue!==before.databaseValue||after.fileValue!==before.fileValue)fail('ACCEPTANCE_MANUAL_ROLLBACK_LOST_DATA');
 if(after.backups.filter(item=>item.status==='completed').length<=before.backups.filter(item=>item.status==='completed').length)fail('ACCEPTANCE_FRESH_ROLLBACK_BACKUP_MISSING');
 evidence.checks.manualSoftwareRollbackPreservesLaterDatabaseAndFiles=true;evidence.checks.freshBackupBeforeManualRollback=true;evidence.checks.staleReviewRejected=true;
 await fixture('publish-failed');await until(()=>client.status(),value=>value.canPrepare===true,'CAN_PREPARE_FAILED');await client.action('prepare');await until(()=>client.status(),value=>value.state==='ready','PREPARE_FAILED_TARGET');await client.action('install');
 await until(()=>client.status(),value=>value.state==='rolled-back'&&value.currentVersion==='0.1.23'&&value.targetVersion==='0.1.25','AUTOMATIC_COHORT_RESTORE');
 const restored=await fixture('snapshot');if(restored.databaseValue!=='accepted-after-upgrade'||restored.fileValue!=='accepted-after-upgrade'||restored.failedTargetPoisonObserved!==true)fail('ACCEPTANCE_FAILED_CUTOVER_NOT_RESTORED');
 evidence.checks.failedSignedTargetRestoresActualDatabaseAndFiles=true;
 await verifyAcceptancePlanFiles(plan);evidence.checks.hashBoundInputsUnchanged=true;evidence.ok=true;
}catch(error){evidence.error=typeof error.code==='string'?error.code:/^[A-Z][A-Z0-9_:.-]{2,180}$/.test(error.message)?error.message:'MANAGED_ACCEPTANCE_SCENARIO_FAILED';}
finally{clearInterval(watcher);while(watching)await new Promise(resolve=>setTimeout(resolve,25));await fs.writeFile(output,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});}
if(!evidence.ok)fail(evidence.error);
// Delete only fresh nonce-owned runtime resources after successful evidence.
try{
const containers=(await docker(['container','ls','--all','--quiet','--filter','label=com.docker.compose.project='+c.project])).split('\n').filter(Boolean);
for(const id of containers){const [value]=await inspect('container',id);validateOwnedResource(value,c,plan.nonce);}
for(const kind of ['volume','network']){
 const ids=(await docker([kind,'ls','--quiet','--filter','label=com.docker.compose.project='+c.project])).split('\n').filter(Boolean);
 for(const id of ids){const [value]=await inspect(kind,id);validateOwnedResource(value,c,plan.nonce);}
}
await compose(c,['--profile','*','down','--volumes','--remove-orphans','--timeout','30']);
for(const kind of ['container','volume','network']){
 const args=kind==='container'?['container','ls','--all','--quiet']: [kind,'ls','--quiet'];
 if(await docker([...args,'--filter','label=com.docker.compose.project='+c.project]))fail('ACCEPTANCE_CLEANUP_INCOMPLETE');
}
await fs.rm(c.root+'/.secrets',{recursive:true,force:true});
await fs.rm(c.credentialsFile,{force:true});await fs.rm(plan.root+'/private/admin'+c.major+'.password',{force:true});
evidence.checks.nonceOwnedRuntimeResourcesAndCredentialsCleaned=true;
evidence.testImagesRetained=true; // No global image/cache pruning or production-image removal.
await fs.writeFile(output,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({major:c.major,ok:true,report:output}));
}catch(error){evidence.ok=false;evidence.cleanupError=error.code||'MANAGED_ACCEPTANCE_CLEANUP_FAILED';await fs.writeFile(output,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});throw error;}
