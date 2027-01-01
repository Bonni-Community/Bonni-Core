import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {createHash,createCipheriv,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod,symlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readRestoreMaintenanceProfile,createHostRestoreRuntime,hasHostRestoreWork,type HostRestoreContext} from '../apps/backend/scripts/backup/restore-host-runtime.mjs';
const master=randomBytes(32).toString('hex');
const url=(database:string,port=54321)=>`postgresql://core_user:private@127.0.0.1:${port}/${database}?schema=core`;
const tools={psql:'/usr/bin/true',pgRestore:'/usr/bin/true',pgDump:'/usr/bin/true'};
function encrypt(value:string,aad='bonni-core:database-routing:v1'){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',createHash('sha256').update(master).update(aad).digest(),iv);cipher.setAAD(Buffer.from(aad));const ciphertext=Buffer.concat([cipher.update(value),cipher.final()]);return[iv,cipher.getAuthTag(),ciphertext].map(value=>value.toString('base64url')).join('.');}
async function fixture(t:TestContext){
 const root=await mkdtemp(path.join(tmpdir(),'bonni-restore-profile-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const storage=path.join(root,'runtime','storage'),runtime=path.join(root,'runtime'),configuration=path.join(root,'configuration'),backups=path.join(storage,'system','backups');for(const directory of[storage,runtime,configuration,backups])await mkdir(directory,{recursive:true,mode:0o700});
 const profileFile=path.join(root,'RUN_INSTALL','state','restore','profile.json'),controlRoot=path.join(path.dirname(profileFile),'control'),gateFile=path.join(root,'RUN_INSTALL','state','restore-launch.json');await mkdir(path.dirname(profileFile),{recursive:true,mode:0o700});
 const profile={schemaVersion:1,protocol:'bonni.restore-maintenance/v1',maintenanceUrl:url('postgres'),tools,storageRoot:storage,configurationRoot:configuration,runSystemRoot:runtime,backupRoot:backups,routingMasterKey:master,
 targets:[{key:'primary-core',database:'core_db',domains:['core'],bindings:[{domain:'core',target:'normal',schema:'core',role:'core_user'},{domain:'core',target:'local',schema:'core',role:'core_user'}]}],appParticipants:[]};
 const save=async(value:unknown)=>writeFile(profileFile,JSON.stringify(value)+'\n',{mode:0o600});await save(profile);
 const context:HostRestoreContext={profileFile,controlRoot,storageRoot:storage,gateFile,coreVersion:'0.1.23',environment:{DATABASE_URL:url('core_db'),SERVER_DATABASE_URL:url('core_db'),LOCAL_DATABASE_URL:url('core_db'),MASTER_KEY:master}};
 return{root,storage,runtime,backups,profileFile,controlRoot,gateFile,profile,context,save};
}
test('maintenance profile is private, file-bound and never supplied by the pending HTTP proposal',async t=>{
 const f=await fixture(t),raw=await readFile(f.profileFile);const authority=await readRestoreMaintenanceProfile(f.context);assert.equal(authority.profileSha256,createHash('sha256').update(raw).digest('hex'));
 await chmod(f.profileFile,0o644);await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_PROFILE_FILE_UNSAFE'});
 await chmod(f.profileFile,0o600);await f.save({...f.profile,targets:[{...f.profile.targets[0],database:'core_db;DROP DATABASE other'}]});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_PROFILE_TARGET_INVALID'});
});
test('physical and cluster keys match the actual driver capacity before any stop or fence',async t=>{
 const f=await fixture(t);
 for(const key of ['unsafe.key','a'.repeat(64)]){
  await f.save({...f.profile,targets:[{...f.profile.targets[0],key}]});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_PROFILE_TARGET_INVALID'});
  await f.save({...f.profile,maintenanceUrl:undefined,tools:undefined,maintenanceProfiles:{[key]:{maintenanceUrl:url('postgres'),tools}},targets:[{...f.profile.targets[0],clusterKey:key}]});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_MAINTENANCE_PROFILES_INVALID'});
 }
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
test('profile target capacity is 64 per cluster while retaining 128 across two explicitly bound clusters',async t=>{
 const f=await fixture(t),first={...f.profile.targets[0]!,clusterKey:'left'};
 const targets=[first],connections:Record<string,{normal:string}>={};
 for(let index=1;index<128;index++){
  const domain='domain_'+index,clusterKey=index<64?'left':'right',database='db_'+index;
  targets.push({key:'target-'+index,clusterKey,database,domains:[domain],bindings:[{domain,target:'normal',schema:domain,role:'core_user'}]});
  connections[domain]={normal:encrypt(url(database,index<64?54321:54322).replace('schema=core','schema='+domain),'bonni-core:data-domain-routing:v1')};
 }
 await mkdir(path.join(f.runtime,'system'),{recursive:true});await writeFile(path.join(f.runtime,'system','data-domain-routing.json'),JSON.stringify({version:1,mode:'isolated',connections}));
 const profile={...f.profile,maintenanceUrl:undefined,tools:undefined,maintenanceProfiles:{left:{maintenanceUrl:url('postgres'),tools},right:{maintenanceUrl:url('postgres',54322),tools}},targets};
 await f.save(profile);assert.equal((await readRestoreMaintenanceProfile(f.context)).profile.targets.length,128);
 await f.save({...profile,targets:targets.map((target,index)=>index===64?{...target,clusterKey:'left'}:target)});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_PROFILE_CLUSTER_TARGET_LIMIT'});
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
test('host-only runtime owner overrides are bound finite operating-system IDs',async t=>{
 const f=await fixture(t);await f.save({...f.profile,runtimeUid:1002,runtimeGid:1002});assert.equal((await readRestoreMaintenanceProfile(f.context)).profile.runtimeUid,1002);
 for(const value of [-1,1.5,'1002',4_294_967_295])for(const field of ['runtimeUid','runtimeGid']){await f.save({...f.profile,[field]:value});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_PROFILE_RUNTIME_OWNER_INVALID'});}
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
test('all configured normal/local/reserve databases must match the frozen profile before a driver is constructed',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.runtime,'system'),{recursive:true});await writeFile(path.join(f.runtime,'system','database-routing.json'),JSON.stringify({version:1,mode:'both',normalUrlEncrypted:encrypt(url('core_db')),redundantUrlEncrypted:encrypt(url('reserve_not_in_profile'))}));
 await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_PROFILE_ROUTING_INCOMPLETE'});
 await rm(path.join(f.runtime,'system','database-routing.json'));await assert.rejects(readRestoreMaintenanceProfile({...f.context,environment:{...f.context.environment,LOCAL_DATABASE_URL:url('unknown_local')}}),{code:'RESTORE_PROFILE_ROUTING_MISMATCH'});
});
test('pg query aliases, duplicate TLS/schema keys and unsafe options fail before driver construction or writer stop',async t=>{
 const f=await fixture(t);let constructed=0,stopped=0;
 const invalid=['host=outside.invalid','port=54322','user=other_user','password=other','dbname=outside','database=outside','hostaddr=127.0.0.2','ssl=true','sslcert=/outside','sslrootcert=/outside','sslmode=require&sslmode=disable','schema=core','sslmode=no-verify','options=-c%20role%3Dother','options=-c%20default_transaction_read_only%3Don&options=-c%20role%3Dother','%68ost=outside.invalid'];
 for(const query of invalid){
  const context={...f.context,environment:{...f.context.environment,SERVER_DATABASE_URL:url('core_db')+'&'+query}};
  await assert.rejects(async()=>{const runtime=await createHostRestoreRuntime(context,{driverFactory:()=>{constructed++;throw Error('must not construct driver');}});await runtime.restore({verifyWritersStopped:async()=>{stopped++;}});},{code:'RESTORE_ROUTING_INVALID'},query);
 }
 assert.equal(constructed,0);assert.equal(stopped,0);await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
 const accepted=await readRestoreMaintenanceProfile({...f.context,environment:{...f.context.environment,SERVER_DATABASE_URL:url('core_db')+'&sslmode=verify-full&options=-c%20default_transaction_read_only%3Don'}});assert.equal(accepted.profile.targets.length,1);
});
test('each environment, encrypted route and cluster maintenance URL is validated before its visible identity is trusted',async t=>{
 const f=await fixture(t),aliased=url('core_db')+'&host=outside.invalid';
 for(const key of ['DATABASE_URL','SERVER_DATABASE_URL','LOCAL_DATABASE_URL','POS_DATABASE_URL','POS_REDUNDANT_DATABASE_URL'])await assert.rejects(readRestoreMaintenanceProfile({...f.context,environment:{...f.context.environment,[key]:aliased}}),{code:'RESTORE_ROUTING_INVALID'},key);
 await mkdir(path.join(f.runtime,'system'),{recursive:true});
 await writeFile(path.join(f.runtime,'system','database-routing.json'),JSON.stringify({version:1,normalUrlEncrypted:encrypt(aliased)}));await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_ROUTING_INVALID'});await rm(path.join(f.runtime,'system','database-routing.json'));
 await writeFile(path.join(f.runtime,'system','data-domain-routing.json'),JSON.stringify({version:1,mode:'isolated',connections:{core:{normal:encrypt(aliased,'bonni-core:data-domain-routing:v1')}}}));await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_ROUTING_INVALID'});await rm(path.join(f.runtime,'system','data-domain-routing.json'));
 await f.save({...f.profile,maintenanceUrl:url('postgres')+'&user=other_user'});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_ROUTING_INVALID'});
 await f.save({...f.profile,maintenanceUrl:undefined,tools:undefined,maintenanceProfiles:{default:{maintenanceUrl:url('postgres')+'&sslmode=require&sslmode=disable',tools}}});await assert.rejects(readRestoreMaintenanceProfile(f.context),{code:'RESTORE_ROUTING_INVALID'});
});
test('same database name on distinct explicitly bound PostgreSQL clusters is supported without treating them as one target',async t=>{
 const f=await fixture(t),primary=f.profile.targets[0]!;
 await f.save({...f.profile,maintenanceUrl:undefined,tools:undefined,maintenanceProfiles:{left:{maintenanceUrl:url('postgres'),tools},right:{maintenanceUrl:url('postgres',54322),tools}},targets:[{...primary,clusterKey:'left',bindings:[primary.bindings[0]]},{...primary,key:'local-core',clusterKey:'right',bindings:[primary.bindings[1]]}]});
 const authority=await readRestoreMaintenanceProfile({...f.context,environment:{...f.context.environment,LOCAL_DATABASE_URL:url('core_db',54322)}});assert.equal(authority.profile.targets.length,2);assert.equal(Object.keys(authority.maintenanceProfiles).length,2);
});
test('legacy schema-only backups cannot be promoted to a full cohort merely by naming multiple domains',async t=>{
 const f=await fixture(t),second={...f.profile.targets[0],key:'reserve-core',database:'core_reserve',bindings:[{domain:'core',target:'redundant',schema:'core',role:'core_user'}]};await f.save({...f.profile,targets:[f.profile.targets[0],second]});
 await mkdir(path.join(f.runtime,'system'),{recursive:true});await writeFile(path.join(f.runtime,'system','database-routing.json'),JSON.stringify({version:1,mode:'both',normalUrlEncrypted:encrypt(url('core_db')),redundantUrlEncrypted:encrypt(url('core_reserve'))}));
 const id='backup-schema-only',backup=path.join(f.backups,id);await mkdir(backup);await writeFile(path.join(backup,'manifest.json'),JSON.stringify({schemaVersion:1,id,status:'completed',createdAt:new Date().toISOString(),files:[],domainDatabases:[{domain:'core',relativePath:'database/domains/core.dump'}]}));
 await mkdir(path.join(f.storage,'system'),{recursive:true});await writeFile(path.join(f.storage,'system','restore-request.json'),JSON.stringify({schemaVersion:1,status:'pending-restart',backupId:id,backupPath:backup,requestedAt:new Date().toISOString()}),{mode:0o600});
 const runtime=await createHostRestoreRuntime(f.context);await assert.rejects(runtime.restore({verifyWritersStopped:async()=>{throw Error('must not reach writer mutation');}}),{code:'RESTORE_FULL_DATABASE_COHORT_REQUIRED'});
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
test('symlinked maintenance profiles are not adopted', {skip:process.platform==='win32'},async t=>{
 const f=await fixture(t),target=path.join(f.root,'profile-copy.json');await writeFile(target,await readFile(f.profileFile),{mode:0o600});await rm(f.profileFile);await symlink(target,f.profileFile);await assert.rejects(readRestoreMaintenanceProfile(f.context));
});
test('maintenance profile cannot live inside a captured configuration or storage root',async t=>{
 const f=await fixture(t),privateBytes=await readFile(f.profileFile);
 for(const directory of [f.profile.configurationRoot,f.storage,f.backups]){const profileFile=path.join(directory,'private-maintenance.json');await writeFile(profileFile,privateBytes,{mode:0o600});await assert.rejects(readRestoreMaintenanceProfile({...f.context,profileFile}),{code:'RESTORE_PRIVATE_PROFILE_ROOT_OVERLAP'});await rm(profileFile);}
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
test('separate trusted data inbox remains outside snapshots and never hides a second legacy request',async t=>{
 const f=await fixture(t),requestRoot=path.join(f.root,'data-requests');await mkdir(requestRoot,{mode:0o700});
 const context={...f.context,requestRoot},request={schemaVersion:1,status:'pending-restart',backupId:'backup-data-inbox',requestedAt:new Date().toISOString()};
 const inboxFile=path.join(requestRoot,'restore-request.json');await writeFile(inboxFile,JSON.stringify(request),{mode:0o600});
 assert.equal(await hasHostRestoreWork(context),true);const runtime=await createHostRestoreRuntime(context);assert.equal((await runtime.pending())?.requestFile,inboxFile);
 await mkdir(path.join(f.storage,'system'),{recursive:true});const legacy=path.join(f.storage,'system','restore-request.json');await writeFile(legacy,JSON.stringify(request),{mode:0o600});
 await assert.rejects(runtime.pending(),{code:'RESTORE_REQUEST_SOURCE_CONFLICT'});await rm(inboxFile);assert.equal((await runtime.pending())?.requestFile,legacy);
 await assert.rejects(readRestoreMaintenanceProfile({...f.context,requestRoot:path.join(f.profile.configurationRoot,'inbox')}),{code:'RESTORE_REQUEST_ROOT_OVERLAP'});
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
test('data restore roots cannot contain the actual running backend program while child configuration stays permitted',async t=>{
 const f=await fixture(t),backendRoot=path.join(f.profile.configurationRoot,'backend');await mkdir(backendRoot);await writeFile(path.join(backendRoot,'package.json'),JSON.stringify({version:'0.1.23'}));
 await assert.rejects(readRestoreMaintenanceProfile({...f.context,backendRoot}),{code:'RESTORE_PROGRAM_ROOT_OVERLAP'});
 await f.save({...f.profile,configurationRoot:backendRoot});await assert.rejects(readRestoreMaintenanceProfile({...f.context,backendRoot}),{code:'RESTORE_PROGRAM_ROOT_OVERLAP'});
 const configurationRoot=path.join(backendRoot,'config');await mkdir(configurationRoot);await f.save({...f.profile,configurationRoot});assert.equal((await readRestoreMaintenanceProfile({...f.context,backendRoot})).roots.configurationRoot,configurationRoot);
 const runtimeBackend=path.join(f.runtime,'backend');await mkdir(runtimeBackend);await writeFile(path.join(runtimeBackend,'package.json'),JSON.stringify({version:'0.1.23'}));await assert.rejects(readRestoreMaintenanceProfile({...f.context,backendRoot:runtimeBackend}),{code:'RESTORE_PROGRAM_ROOT_OVERLAP'});
 await assert.rejects(readRestoreMaintenanceProfile({...f.context,backendRoot,controllerRoot:f.root}),{code:'RESTORE_CONTROLLER_ROOT_OVERLAP'});
 await assert.rejects(stat(f.gateFile),{code:'ENOENT'});
});
