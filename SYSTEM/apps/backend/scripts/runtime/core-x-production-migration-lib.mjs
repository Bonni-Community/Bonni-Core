import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {buildDomainPrismaSchema,applyDomainPrismaUpgrades} from '../database/domain-prisma-schema.mjs';
import {readRestoreMaintenanceProfile,validateHostRestoreTopology} from '../backup/restore-host-runtime.mjs';
import {createPostgresCohortBackupDriver} from '../backup/postgres-cohort-driver.mjs';
import {assertNativeCaptureOperationSafe} from '../backup/native-capture-operation-gate.mjs';
import {verifyUpdateRunnerRequestAuth} from '../../src/system/update-runner/request-auth.mjs';
import {verifySignedRelease,verifyBackup,sha256File} from '../../src/system/update-runner/release-verifier.mjs';
import {verifyCutoverSnapshot} from '../../src/system/update-runner/snapshot-verifier.mjs';
import {resolveExistingFileInside} from '../../src/system/update-runner/io.mjs';
import {loadOpsMigrations,snapshotOpsMigrationPlan,preflightOpsMigrationsTarget,applyOpsMigrationsToTarget} from '../database/run-ops-migrations.mjs';

export const PRODUCTION_MIGRATION_PROTOCOL='bonni.core-x-production-migrate/v1';
const fail=code=>{throw Object.assign(new Error(code),{code});},hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const q=value=>{if(!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(value))fail('CORE_X_PRODUCTION_IDENTIFIER_INVALID');return '"'+value+'"';};
async function json(file,optional=false){const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch(error=>{if(optional&&error.code==='ENOENT')return null;throw error;});if(!fd)return null;try{const before=await fd.stat();if(!before.isFile()||before.nlink!==1||before.size<2||before.size>128*1024*1024)fail('CORE_X_PRODUCTION_RECORD_UNSAFE');const bytes=await fd.readFile();const after=await fd.stat();if(before.size!==after.size||before.ctimeMs!==after.ctimeMs||before.mtimeMs!==after.mtimeMs)fail('CORE_X_PRODUCTION_RECORD_CHANGED');return JSON.parse(bytes.toString('utf8'));}finally{await fd.close();}}
async function atomic(file,value){await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});const temporary=file+'.'+randomUUID()+'.tmp',fd=await fs.open(temporary,'wx',0o600);try{await fd.writeFile(JSON.stringify(value,null,2)+'\n');await fd.sync();}finally{await fd.close();}await fs.rename(temporary,file);const directory=await fs.open(path.dirname(file),'r');try{await directory.sync();}finally{await directory.close();}}

export async function readManagedProductionPlan({programRoot,currentVersion,targetVersion}){
 if(![currentVersion,targetVersion].every(value=>/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value)))fail('CORE_X_PRODUCTION_VERSION_UNSUPPORTED');
 const plan=await json(path.join(programRoot,'apps/backend/ops/managed-update-plans',currentVersion+'--'+targetVersion+'.json'));
 if(plan.protocol!=='bonni.core-x-migration-plan/v1'||plan.currentVersion!==currentVersion||plan.targetVersion!==targetVersion||!Array.isArray(plan.historyInventory)||!Array.isArray(plan.applyMigrations)||Object.keys(plan).some(key=>!['protocol','currentVersion','targetVersion','historyInventory','applyMigrations'].includes(key)))fail('CORE_X_PRODUCTION_RELEASE_PLAN_INVALID');
 const inventory=await loadOpsMigrations(path.join(programRoot,'apps/backend/ops/migrations'));
 if(canonical(plan.historyInventory)!==canonical(inventory.map(({name,sha256})=>({name,sha256}))))fail('CORE_X_PRODUCTION_OPS_INVENTORY_CHANGED');
 if(plan.applyMigrations.some((name,index)=>typeof name!=='string'||index>0&&name<=plan.applyMigrations[index-1]||!inventory.some(item=>item.name===name)))fail('CORE_X_PRODUCTION_OPS_DELTA_INVALID');
 return snapshotOpsMigrationPlan({historyInventory:inventory,applyMigrations:inventory.filter(item=>plan.applyMigrations.includes(item.name))});
}

/** Abort the whole Prisma process group when the refreshed runner proof is
 * lost. No command, executable or SQL text is accepted from HTTP. */
export async function runProductionPrisma({schemaFile,databaseUrl,programRoot,verifyWritersStopped}){
 const cli=createRequire(import.meta.url).resolve('prisma/build/index.js');await verifyWritersStopped();
 return new Promise((resolve,reject)=>{
  const environment={...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')&&!['DATABASE_URL','SERVER_DATABASE_URL','LOCAL_DATABASE_URL','SHADOW_DATABASE_URL'].includes(key))),DATABASE_URL:databaseUrl,CHECKPOINT_DISABLE:'1',HOME:'/tmp',XDG_CACHE_HOME:'/tmp/bonni-prisma-cache'};
  const child=spawn(process.execPath,[cli,'db','push','--schema',schemaFile,'--skip-generate'],{cwd:path.join(programRoot,'apps/backend'),env:environment,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
  let bytes=0,stopped=false,failure=null,checking=false,deadline;
  const stop=error=>{failure||=error;if(stopped)return;stopped=true;try{process.kill(process.platform==='win32'?child.pid:-child.pid,'SIGTERM');}catch{}deadline=setTimeout(()=>{try{process.kill(process.platform==='win32'?child.pid:-child.pid,'SIGKILL');}catch{}},3000);};
  const watch=setInterval(async()=>{if(checking)return;checking=true;try{await verifyWritersStopped();}catch(error){stop(error);}finally{checking=false;}},1000),timeout=setTimeout(()=>stop(new Error('CORE_X_PRODUCTION_PRISMA_TIMEOUT')),180000);
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{bytes+=chunk.length;if(bytes>1024*1024)stop(new Error('CORE_X_PRODUCTION_PRISMA_OUTPUT_LIMIT'));});
  const finish=()=>{clearInterval(watch);clearTimeout(timeout);clearTimeout(deadline);};
  child.once('error',()=>{finish();reject(new Error('CORE_X_PRODUCTION_PRISMA_FAILED'));});child.once('close',code=>{finish();if(failure)reject(failure);else if(code!==0)reject(new Error('CORE_X_PRODUCTION_PRISMA_FAILED:'+code));else resolve();});
 });
}

/** Fixed production authority; loopback URLs are used only by real-PG tests. */
export function createProductionMigrationDatabase({maintenanceUrl,postgresMajor,programRoot,opsPlan,runPrisma=runProductionPrisma}){
 if(![16,18].includes(postgresMajor))fail('CORE_X_PRODUCTION_POSTGRES_MAJOR_UNSUPPORTED');
 const maintenance=new URL(maintenanceUrl);
 if(!['postgres:','postgresql:'].includes(maintenance.protocol)||maintenance.pathname!=='/postgres'||!maintenance.username||!maintenance.password||maintenance.hash)fail('CORE_X_PRODUCTION_MAINTENANCE_INVALID');
 let admin=null,temporary=null,schemas=null,credentialHash=null,credentialRoles=[],opsTargets=[];
 const credentials=async()=>hash(canonical((await admin.query('SELECT rolname,rolpassword,rolsuper,rolcreatedb,rolcreaterole,rolcanlogin,rolinherit,rolreplication,rolbypassrls FROM pg_authid WHERE rolname=ANY($1::text[]) ORDER BY rolname',[credentialRoles])).rows));
 const connect=async(database='postgres')=>{const url=new URL(maintenance);url.pathname='/'+database;const client=new pg.Client({connectionString:url.href,connectionTimeoutMillis:10000,statement_timeout:180000});await client.connect();return client;};
 async function prepare(targets){
  const domains=[...new Set(targets.flatMap(target=>target.domains))].sort();
  schemas=new Map();for(const domain of domains)schemas.set(domain,await buildDomainPrismaSchema(path.join(programRoot,'apps/backend'),domain));
  temporary=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-production-prisma-'));for(const [domain,source]of schemas)await fs.writeFile(path.join(temporary,domain+'.prisma'),source,{mode:0o600});
  admin=await connect();
  const status=(await admin.query('SELECT current_user AS role,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS super,(SELECT system_identifier::text FROM pg_control_system()) AS cluster,current_setting(\'server_version_num\')::int AS version')).rows[0];
  if(status.super!==true||Math.floor(status.version/10000)!==postgresMajor||targets.some(target=>target.clusterId!==status.cluster))fail('CORE_X_PRODUCTION_DATABASE_IDENTITY_MISMATCH');
  credentialRoles=domains.flatMap(domain=>[domain+'_owner',domain+'_user']);credentialHash=await credentials();
  if(!opsPlan)fail('CORE_X_PRODUCTION_EXPLICIT_OPS_PLAN_REQUIRED');
  opsTargets=targets.filter(target=>target.domains.includes('core')).sort((a,b)=>Number(b.bindings.some(item=>item.domain==='core'&&item.target==='redundant'))-Number(a.bindings.some(item=>item.domain==='core'&&item.target==='redundant'))).map(target=>{const url=new URL(maintenance);url.pathname='/'+target.database;url.searchParams.set('schema','core');return{database:target.database,connectionString:url.href};});
  for(const target of opsTargets)await preflightOpsMigrationsTarget({target,...opsPlan});
  for(const target of targets){
   const actual=(await admin.query('SELECT oid,datallowconn,datconnlimit FROM pg_database WHERE datname=$1',[target.database])).rows[0];
   if(!actual||actual.oid!==target.originalOid||!actual.datallowconn)fail('CORE_X_PRODUCTION_DATABASE_OID_MISMATCH');
   for(const binding of target.bindings||[])if(binding.role!==binding.domain+'_user'||binding.schema!==binding.domain)fail('CORE_X_PRODUCTION_DOMAIN_ROLE_INVALID');
  }
 }
 async function fence(targets,verify){
  await verify();await admin.query('BEGIN');try{for(const target of targets)await admin.query(`ALTER DATABASE ${q(target.database)} CONNECTION LIMIT 0`);await admin.query('COMMIT');}catch(error){await admin.query('ROLLBACK');throw error;}
  for(const target of targets){await verify();if((await admin.query('SELECT 1 FROM pg_prepared_xacts WHERE database=$1',[target.database])).rows.length)fail('CORE_X_PRODUCTION_PREPARED_TRANSACTION');await admin.query('SELECT pg_terminate_backend(pid,1000) FROM pg_stat_activity WHERE datid=$1::oid AND pid<>pg_backend_pid()',[target.originalOid]);if((await admin.query('SELECT 1 FROM pg_stat_activity WHERE datid=$1::oid AND pid<>pg_backend_pid()',[target.originalOid])).rows.length)fail('CORE_X_PRODUCTION_WRITERS_REMAIN');}
 }
 async function migrate(target,domain,verify){
  await verify();const client=await connect(target.database),owner=domain+'_owner',role=domain+'_user';
  try{
   const roles=(await client.query('SELECT r.*,EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS memberships FROM pg_roles r WHERE rolname=ANY($1::text[])',[[owner,role]])).rows;
   if(roles.length!==2||roles.some(item=>item.rolsuper||item.rolcreatedb||item.rolcreaterole||item.rolinherit||item.rolreplication||item.rolbypassrls||item.memberships)||roles.find(item=>item.rolname===owner)?.rolcanlogin!==false||roles.find(item=>item.rolname===role)?.rolcanlogin!==true)fail('CORE_X_PRODUCTION_RUNTIME_AUTHORITY_INVALID');
   await applyDomainPrismaUpgrades(path.join(programRoot,'apps/backend'),domain,client);await verify();
  }finally{await client.end();}
  const url=new URL(maintenance);url.pathname='/'+target.database;url.searchParams.set('schema',domain);
  await runPrisma({schemaFile:path.join(temporary,domain+'.prisma'),databaseUrl:url.href,programRoot,verifyWritersStopped:verify});
  await finalizeDomain(target,domain,verify);
 }
 async function finalizeDomain(target,domain,verify){
  const owner=domain+'_owner',role=domain+'_user',grants=await connect(target.database);
  try{
   await verify();const relations=(await grants.query(`SELECT c.relkind AS kind,c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p','S','v','m') AND (c.relkind<>'S' OR NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i'))) ORDER BY CASE WHEN c.relkind='S' THEN 1 ELSE 0 END,c.relname`,[domain])).rows;
   for(const item of relations)await grants.query(`ALTER ${item.kind==='S'?'SEQUENCE':item.kind==='v'?'VIEW':item.kind==='m'?'MATERIALIZED VIEW':'TABLE'} ${q(domain)}.${q(item.name)} OWNER TO ${q(owner)}`);
   for(const item of(await grants.query(`SELECT t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1 AND t.typtype IN ('e','d')`,[domain])).rows)await grants.query(`ALTER TYPE ${q(domain)}.${q(item.name)} OWNER TO ${q(owner)}`);
   await grants.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${q(domain)} TO ${q(role)}`);await grants.query(`GRANT USAGE,SELECT,UPDATE ON ALL SEQUENCES IN SCHEMA ${q(domain)} TO ${q(role)}`);
   await grants.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${q(owner)} IN SCHEMA ${q(domain)} GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO ${q(role)}`);await grants.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${q(owner)} IN SCHEMA ${q(domain)} GRANT USAGE,SELECT,UPDATE ON SEQUENCES TO ${q(role)}`);
   const {installMirrorJournal}=await import(pathToFileURL(path.join(programRoot,'apps/backend/dist/core/database/mirror-journal.js')).href);await installMirrorJournal(grants,domain,owner,role);await verify();
  }finally{await grants.end();}
 }
 async function releaseConnections(targets,verify){await verify();await admin.query('BEGIN');try{for(const target of targets){if(!Number.isInteger(target.connectionLimit)||target.connectionLimit< -1)fail('CORE_X_PRODUCTION_CONNECTION_LIMIT_INVALID');await admin.query(`ALTER DATABASE ${q(target.database)} CONNECTION LIMIT ${target.connectionLimit}`);}await verify();await admin.query('COMMIT');}catch(error){await admin.query('ROLLBACK');throw error;}}
 async function verifyCredentials(){if(!credentialHash||await credentials()!==credentialHash)fail('CORE_X_PRODUCTION_RUNTIME_CREDENTIALS_CHANGED');}
 async function applyOps(verify){for(const target of opsTargets){await verify();await applyOpsMigrationsToTarget({target,...opsPlan,logger:{info(){}}});await finalizeDomain(target,'core',verify);await verify();}}
 async function verifyMirrorHistory(targets,verify){for(const target of targets){const client=await connect(target.database);try{for(const domain of target.domains){await verify();const invalid=(await client.query(`WITH actual AS(SELECT c.relname,convert_from(substring(t.tgargs FROM 1 FOR octet_length(t.tgargs)-1),'UTF8')::jsonb AS spec FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_trigger t ON t.tgrelid=c.oid WHERE n.nspname=$1 AND t.tgname='zz_bonni_mirror_capture' AND NOT t.tgisinternal) SELECT EXISTS(SELECT 1 FROM ${q(domain+'_mirror')}.change c LEFT JOIN actual a ON a.relname=c."tableName" WHERE a.spec IS NULL OR c.spec IS DISTINCT FROM a.spec) AS invalid`,[domain])).rows[0].invalid;if(invalid)fail('CORE_X_PRODUCTION_MIRROR_HISTORY_UPGRADE_REQUIRED');}}finally{await client.end();}}}
 async function verifyDomain(target,domain,verify){
  await verify();const client=await connect(target.database),role=domain+'_user';try{
   const own=(await client.query(`SELECT has_database_privilege($1,current_database(),'CONNECT') AS connection,has_schema_privilege($1,$2,'USAGE') AS usage,(SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname=$2) AS owner`,[role,domain])).rows[0];
   if(!own?.connection||!own.usage||own.owner!==domain+'_owner')fail('CORE_X_PRODUCTION_GRANTS_INVALID');
   for(const other of target.domains)if(other!==domain&&(await client.query("SELECT has_schema_privilege($1,$2,'USAGE') AS allowed",[role,other])).rows[0].allowed)fail('CORE_X_PRODUCTION_DOMAIN_ISOLATION_CHANGED');
  }finally{await client.end();}
 }
 async function close(){await admin?.end();if(temporary)await fs.rm(temporary,{recursive:true,force:true});}
 return{prepare,fence,migrate,applyOps,verifyMirrorHistory,verifyDomain,verifyCredentials,releaseConnections,close};
}

export async function executeManagedProductionMigration({context,job,programRoot,imageId,postgresMajor,requestSecret,trustedKeys,runnerVersion,verifyWritersStopped,snapshotBase='/var/lib/bonni-rollback-snapshots',transactionFenceFile='/var/lib/bonni-active-release/update-transaction-fence.json',networkGateFile='/run/bonni-update/ipc/network-transport-gate.json',ports={}}){
 const payload=job?.payload;
 if(!payload||Object.keys(payload).some(key=>!['protocol','request','requestDigest','claimedAt','sourceImageId','targetImageId','manifestSha256'].includes(key))||payload.protocol!==PRODUCTION_MIGRATION_PROTOCOL||!/^sha256:[a-f0-9]{64}$/.test(payload.sourceImageId||'')||payload.targetImageId!==imageId||!/^sha256:[a-f0-9]{64}$/.test(imageId||'')||!/^[a-f0-9]{64}$/.test(payload.manifestSha256||'')||!Number.isFinite(Date.parse(payload.claimedAt)))fail('CORE_X_PRODUCTION_JOB_INVALID');
 const request=verifyUpdateRunnerRequestAuth(payload.request,requestSecret,{now:new Date(payload.claimedAt)});
 if(hash(JSON.stringify(request))!==payload.requestDigest||request.targetVersion!==context.coreVersion||request.release.version!==context.coreVersion||request.release.migration.required!==true)fail('CORE_X_PRODUCTION_REQUEST_BINDING_INVALID');
 const verify=async()=>{
  await verifyWritersStopped();const fence=await json(transactionFenceFile);
  if(fence.schemaVersion!==1||fence.requestId!==request.requestId||fence.workflowId!==request.workflowId||fence.currentVersion!==request.currentVersion||fence.targetVersion!==request.targetVersion||fence.snapshotId!==request.requestId||fence.phase!=='promoting'||fence.decision!==null)fail('CORE_X_PRODUCTION_FENCE_REQUIRED');
  if(await fs.lstat(networkGateFile).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))fail('CORE_X_PRODUCTION_NETWORK_GATE_OPEN');
 };
 await verify();assertNativeCaptureOperationSafe('production-migration',{storageRoot:context.storageRoot,environment:context.environment});
 const authority=await(ports.authority||readRestoreMaintenanceProfile)(context);
 const opsPlan=await(ports.readPlan||readManagedProductionPlan)({programRoot,currentVersion:request.currentVersion,targetVersion:request.targetVersion});
 const artifact=await resolveExistingFileInside(path.join(context.storageRoot,'system/update-center'),request.artifactRelativePath);
 await verifySignedRelease({release:request.release,artifactPath:artifact.path,trustedKeys,runnerVersion,now:new Date(payload.claimedAt)});
 const backup=await verifyBackup({storageRoot:context.storageRoot,backupId:request.backupId}),manifest=await json(path.join(backup.backupRoot,'manifest.json'));
 if(manifest.coreVersion!==request.currentVersion||manifest.reason!=='before-update:'+request.targetVersion||!manifest.capture||manifest.capture.profileSha256!==authority.profileSha256)fail('CORE_X_PRODUCTION_NATIVE_BACKUP_REQUIRED');
 validateHostRestoreTopology(manifest,{...authority,backupLocation:backup.backupRoot});
 const snapshot=await verifyCutoverSnapshot({snapshotBase,snapshotId:request.requestId,workflowId:request.workflowId,backupId:request.backupId,currentVersion:request.currentVersion});
 if(snapshot.manifestSha256!==payload.manifestSha256||snapshot.manifest.cohort?.sourceImageId!==payload.sourceImageId||snapshot.manifest.cohort?.profileSha256!==authority.profileSha256)fail('CORE_X_PRODUCTION_CUTOVER_BINDING_INVALID');
 const source=await json(path.join(snapshot.root,'cohort-source.json'));
 if(await sha256File(path.join(snapshot.root,'cohort-source.json'))!==snapshot.manifest.cohort.sourceSha256||source.profileSha256!==authority.profileSha256||source.sourceImageId!==payload.sourceImageId||source.targets.length!==authority.profile.targets.length)fail('CORE_X_PRODUCTION_SOURCE_PROOF_INVALID');
 const targets=source.targets.map(target=>{const configured=authority.profile.targets.find(item=>item.key===target.key);if(!configured||configured.database!==target.database||canonical(configured.domains)!==canonical(target.domains))fail('CORE_X_PRODUCTION_COHORT_CHANGED');return{...target,bindings:configured.bindings};});
 return await executeBoundMigration({context,request,payload,targets,source,authority,opsPlan,programRoot,imageId,postgresMajor,verify,ports});
}

async function executeBoundMigration({context,request,payload,targets,source,authority,opsPlan,programRoot,imageId,postgresMajor,verify,ports}){
 const binding={requestDigest:payload.requestDigest,sourceImageId:payload.sourceImageId,targetImageId:imageId,manifestSha256:payload.manifestSha256,profileSha256:authority.profileSha256,programSha256:await sha256File(path.join(programRoot,'CORE-INTEGRITY.json')),postgresMajor};
 const file=path.join(context.controlRoot,'production-migration',request.requestId+'.json'),previous=await json(file,true);
 if(previous){if(canonical(previous.binding)!==canonical(binding))fail('CORE_X_PRODUCTION_JOURNAL_BINDING_CHANGED');if(previous.state!=='completed')fail('CORE_X_PRODUCTION_PARTIAL_MIGRATION_RESTORE_REQUIRED');await verify();return{ok:true,idempotent:true,requestId:request.requestId,domains:previous.domains};}
 const normalRouting=canonical(authority.routingHashes),database=(ports.databaseFactory||createProductionMigrationDatabase)({maintenanceUrl:authority.maintenanceProfiles.default?.maintenanceUrl,postgresMajor,programRoot,opsPlan});
 const driver=(ports.leaseFactory||createPostgresCohortBackupDriver)({maintenanceProfiles:authority.maintenanceProfiles}),leasePlan={opId:randomUUID(),profileHash:authority.profileSha256,targets:source.targets};
 let release=null,state={protocol:PRODUCTION_MIGRATION_PROTOCOL,binding,state:'prepared',domains:[]};
 try{
  await database.prepare(targets);await verify();release=await driver.acquire(leasePlan);await verify();await atomic(file,state);await database.fence(targets,verify);state.state='fenced';await atomic(file,state);
  for(const target of targets)for(const domain of target.domains){await verify();await database.migrate(target,domain,verify);await database.verifyDomain(target,domain,verify);state.domains.push({database:target.database,domain});await atomic(file,state);await ports.checkpoint?.({phase:'domain-migrated',database:target.database,domain});}
  await database.applyOps(verify);await database.verifyMirrorHistory(targets,verify);await database.verifyCredentials();const current=await(ports.authority||readRestoreMaintenanceProfile)(context);
  if(current.profileSha256!==authority.profileSha256||canonical(current.routingHashes)!==normalRouting)fail('CORE_X_PRODUCTION_ROUTING_CHANGED');
  const provision=ports.provisionEmergency||(await import('./core-x-emergency-lib.mjs')).provisionManagedEmergencyRouting;
  await provision({stateRoot:context.expectedLayout?'/target-bonni':authority.roots.runSystemRoot,masterKey:authority.profile.routingMasterKey||context.environment.MASTER_KEY,maintenanceUrl:authority.maintenanceProfiles.default.maintenanceUrl,postgresMajor,verifyWritersStopped:verify,connectionsFenced:true});
  await database.verifyCredentials();await verify();state.state='schemas-complete';await atomic(file,state);await database.releaseConnections(targets,verify);state.state='completed';await atomic(file,state);
  return{ok:true,idempotent:false,requestId:request.requestId,domains:state.domains};
 }catch(error){if(state.state!=='prepared'){state.state='failed-closed';await atomic(file,{...state,error:'CORE_X_PRODUCTION_MIGRATION_RESTORE_REQUIRED'}).catch(()=>{});}throw error;}
 finally{await database.close();await release?.();}
}
