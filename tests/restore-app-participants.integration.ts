import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { createPostgresRestoreDriver, type RestoreTargetInput, type StagedRestoreTarget } from '../apps/backend/scripts/backup/postgres-restore-driver.mjs';
import {installRestoreAuthenticationModels} from './fixtures/restore-auth-models.js';


import { createPostgresCohortRestoreDriver } from '../apps/backend/scripts/backup/postgres-cohort-driver.mjs';
import { createRestoreAppParticipants, unwrapRestoreAppSql, type AppRestorePlan } from '../apps/backend/scripts/backup/restore-app-participants.mjs';
const {applyOpsMigrationsToTarget}=await import(new URL('../apps/backend/scripts/database/run-ops-migrations.mjs',import.meta.url).href) as {applyOpsMigrationsToTarget(options:{target:{database:string;connectionString:string};migrations:readonly never[];logger:{info:()=>void}}):Promise<unknown>};
import {upgradeAppSchema,type AppSchemaContract,type AppSchemaUpgradePlan} from '../apps/backend/scripts/apps/app-schema-upgrade.mjs';
import { installMirrorJournal, drainMirrorJournal, assertMirrorJournalSignatures } from '../apps/backend/dist/core/database/mirror-journal.js';

function requiredAbsolute(value:string|undefined,name:string):string{if(!value||!path.isAbsolute(value))throw Error('Set '+name+' to an absolute verified fixture path.');return value;}
const binary=requiredAbsolute(process.env.BONNI_RESTORE_TEST_PG_BIN,'BONNI_RESTORE_TEST_PG_BIN'),app=requiredAbsolute(process.env.BONNI_RESTORE_TEST_STUEBERL_ROOT,'BONNI_RESTORE_TEST_STUEBERL_ROOT');
const tools={pgRestore:path.join(binary,'pg_restore'),pgDump:path.join(binary,'pg_dump'),psql:path.join(binary,'psql')};
process.env.JWT_SECRET=randomBytes(48).toString('hex');
process.env.MASTER_KEY=randomBytes(32).toString('hex');
process.env.DATABASE_URL='postgresql://restore_fixture:isolated_fixture_only@127.0.0.1:1/unreachable?schema=core';
const {CoreTokenService}=await import('../apps/backend/dist/platform/auth/token/core-token.service.js');
const {createCurrentUserMiddleware}=await import('../apps/backend/dist/platform/auth/middleware/current-user.middleware.js');
const tokens=new CoreTokenService();
const password=randomBytes(24).toString('hex'),connections=new Set<pg.Client>();
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
let directory:string,port:number,server:ChildProcess,sequence=0;const extraServers:ChildProcess[]=[],databasePorts=new Map<string,number>();
const url=(database:string,user='restore_admin')=>`postgresql://${user}:${password}@127.0.0.1:${databasePorts.get(database)||port}/${database}?sslmode=disable`;
async function connect(database='postgres',user='restore_admin'){const c=new pg.Client({connectionString:url(database,user),connectionTimeoutMillis:1000});c.on('error',()=>{});connections.add(c);await c.connect();return c;}
async function use<T>(database:string,work:(client:pg.Client)=>Promise<T>){const c=await connect(database);try{return await work(c);}finally{await c.end();connections.delete(c);}}
async function command(executable:string,args:string[],database='postgres'){
 await new Promise<void>((resolve,reject)=>{const child=spawn(executable,args,{env:{...process.env,CHECKPOINT_DISABLE:'1',PGHOST:'127.0.0.1',PGPORT:String(databasePorts.get(database)||port),PGUSER:'restore_admin',PGPASSWORD:password,PGDATABASE:database,PGSSLMODE:'disable'},stdio:['ignore','ignore','pipe']});let diagnostic='';child.stderr.on('data',chunk=>{if(diagnostic.length<16384)diagnostic+=String(chunk);});const timer=setTimeout(()=>child.kill('SIGTERM'),30000);child.once('error',reject);child.once('close',code=>{clearTimeout(timer);code===0?resolve():reject(Error('TEST_TOOL_FAILED:'+path.basename(executable)+':'+diagnostic.replaceAll(password,'[test-secret]')));});});
}
before(async()=>{
 directory=await mkdtemp(path.join(tmpdir(),'bonni-app-restore-'));const listener=createServer();await new Promise<void>(r=>listener.listen(0,'127.0.0.1',r));port=(listener.address() as {port:number}).port;await new Promise<void>(r=>listener.close(()=>r()));
 const file=path.join(directory,'password');await writeFile(file,password,{mode:0o600});await command(path.join(binary,'initdb'),['-D',path.join(directory,'pg'),'--username=restore_admin','--pwfile='+file,'--auth=scram-sha-256','--locale=C','--encoding=UTF8','--no-instructions']);
 server=spawn(path.join(binary,'postgres'),['-D',path.join(directory,'pg'),'-h','127.0.0.1','-p',String(port),'-c','unix_socket_directories='],{stdio:['ignore','ignore','pipe']});
 await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('TEST_PG_START_TIMEOUT')),20000);server.stderr!.on('data',chunk=>{if(String(chunk).includes('ready to accept connections')){clearTimeout(timer);resolve();}});server.once('error',reject);server.once('exit',code=>{clearTimeout(timer);reject(Error('TEST_PG_START_FAILED:'+code));});});
 await use('postgres',c=>c.query(`CREATE ROLE core_owner NOLOGIN NOINHERIT;CREATE ROLE core_user LOGIN NOINHERIT PASSWORD '${password}';CREATE ROLE stueberl_owner NOLOGIN NOINHERIT;CREATE ROLE stueberl_user LOGIN NOINHERIT PASSWORD '${password}'`));
});
after(async()=>{await Promise.allSettled([...connections].map(c=>c.end()));for(const child of [server,...extraServers])if(child&&child.exitCode===null){const exited=new Promise<void>(r=>child.once('exit',()=>r()));child.kill('SIGINT');await exited;}if(directory)await rm(directory,{recursive:true,force:true});});

async function secondCluster(){
 const listener=createServer();await new Promise<void>(r=>listener.listen(0,'127.0.0.1',r));const port2=(listener.address() as {port:number}).port;await new Promise<void>(r=>listener.close(()=>r()));
 const pgRoot=path.join(directory,'pg_extra_'+extraServers.length);await command(path.join(binary,'initdb'),['-D',pgRoot,'--username=restore_admin','--pwfile='+path.join(directory,'password'),'--auth=scram-sha-256','--locale=C','--encoding=UTF8','--no-instructions']);
 const child=spawn(path.join(binary,'postgres'),['-D',pgRoot,'-h','127.0.0.1','-p',String(port2),'-c','unix_socket_directories='],{stdio:['ignore','ignore','pipe']});extraServers.push(child);
 await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('TEST_SECOND_CLUSTER_TIMEOUT')),20000);child.stderr!.on('data',chunk=>{if(String(chunk).includes('ready to accept connections')){clearTimeout(timer);resolve();}});child.once('error',reject);});
 await command(tools.psql,['--port',String(port2),'--set=ON_ERROR_STOP=1','--command',`CREATE ROLE core_owner NOLOGIN NOINHERIT;CREATE ROLE core_user LOGIN NOINHERIT PASSWORD '${password}';CREATE ROLE stueberl_owner NOLOGIN NOINHERIT;CREATE ROLE stueberl_user LOGIN NOINHERIT PASSWORD '${password}'`]);return port2;
}
async function fixture(replica=true,separate=false,historical=false,localAuthority=false,liveMaintenance=false){
 const slotToken=tokens.issueToken({accountId:'restore-account',loginName:'restore-admin',sessionId:'restore-active-session',credentialRevision:1,source:'PRE_RESTORE_SLOT'});
 const endedToken=tokens.issueToken({accountId:'restore-account',loginName:'restore-admin',sessionId:'restore-ended-session',credentialRevision:1,source:'PRE_RESTORE_SLOT'});
 const n=++sequence,port2=separate?await secondCluster():port,targets:(RestoreTargetInput&{clusterKey?:string})[]=[],sourceStream=randomUUID(),updatedAt=new Date();
 const appRoot=path.join(app,'apps/app/stueberlapp'),sqlPath=path.join(appRoot,'database/migrations/open-tabs-restore-v1.sql');
 const descriptor=JSON.parse(await readFile(path.join(appRoot,'database/migrations/open-tabs-restore-v1.json'),'utf8'));
 assert.equal(hash(await readFile(sqlPath)),descriptor.sql.sha256);
 const contract:AppSchemaContract=JSON.parse(await readFile(path.join(appRoot,'database/migrations/runtime-schema.json'),'utf8'));
 contract.tables=contract.tables.filter((table:{name:string})=>table.name!=='StueberlRealtimeRestoreReceipt');contract.indexes=contract.indexes.filter((index:{name:string})=>index.name!=='StueberlRtRestore_target_stream_key');
 const oldBytes=await readFile(path.join(app,'tests/fixtures/open-tabs-pre-restore-plan.json')),oldPlan:AppSchemaUpgradePlan=JSON.parse(oldBytes.toString('utf8'));
 assert.equal(hash(JSON.stringify(contract,null,2)+'\n'),oldPlan.contract.sha256);
 const targetCount=(replica?2:1)+(localAuthority?1:0);
 for(let i=0;i<targetCount;i++){
  const local=localAuthority&&i===targetCount-1;
  const database=`participant_${n}_${i}`,targetPort=i===1&&replica?port2:port;databasePorts.set(database,targetPort);await command(tools.psql,['--port',String(targetPort),'--set=ON_ERROR_STOP=1','--command',`CREATE DATABASE ${database} TEMPLATE template0`]);await command(tools.psql,['--port',String(targetPort),'--set=ON_ERROR_STOP=1','--command',`REVOKE ALL ON DATABASE ${database} FROM PUBLIC;GRANT CONNECT ON DATABASE ${database} TO core_user,stueberl_user`]);
  await use(database,async c=>{
   await c.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');if(!local)await upgradeAppSchema(c,{id:oldPlan.id,sha256:hash(oldBytes),plan:oldPlan,contract});
   await c.query('CREATE SCHEMA core AUTHORIZATION core_owner;SET ROLE core_owner;CREATE TABLE core.restore_probe(id INT PRIMARY KEY,value INT NOT NULL);INSERT INTO core.restore_probe VALUES(1,11);GRANT USAGE ON SCHEMA core TO core_user;GRANT SELECT,INSERT,UPDATE,DELETE ON core.restore_probe TO core_user;RESET ROLE');
   if(local)await c.query('UPDATE core.restore_probe SET value=22');
   if(!local)await c.query('INSERT INTO stueberl."StueberlRealtimeState"(scope,"streamId",revision,"updatedAt") VALUES($1,$2,$3,$4)',['stueberl.bar.open-tabs',sourceStream,'9007199254740993',updatedAt]);
   await installRestoreAuthenticationModels(c,hash(slotToken),hash(endedToken));
   await applyOpsMigrationsToTarget({target:{database,connectionString:url(database)},migrations:[],logger:{info(){}}});
   await installMirrorJournal(c,'core','core_owner','core_user');if(!local)await installMirrorJournal(c,'stueberl','stueberl_owner','stueberl_user');
  });
  targets.push({...(separate?{clusterKey:i===1&&replica?'reservecluster':'canonicalcluster'}:{}),key:local?'local':i?'reserve':'canonical',database,dumpPath:path.join(directory,database+'.dump'),dumpSha256:'0'.repeat(64),domains:local?['core']:['core','stueberl']});
 }
 let historicalBatchId:string|undefined;
 if(historical){
  await use(targets[0]!.database,c=>c.query('UPDATE stueberl."StueberlRealtimeState" SET revision=revision+1'));
  historicalBatchId=(await use(targets[0]!.database,c=>c.query('SELECT id::text FROM stueberl_mirror.batch'))).rows[0].id;
  const source=new pg.Pool({connectionString:url(targets[0]!.database)}),destination=new pg.Pool({connectionString:url(targets[1]!.database)});let lost=false;
  const broken=Object.create(source) as pg.Pool;broken.connect=(async()=>{const c=await source.connect(),query=c.query.bind(c);return new Proxy(c,{get(target,key){if(key==='query')return async(text:unknown,...args:unknown[])=>{if(typeof text==='string'&&text.startsWith('DELETE FROM')&&!lost){lost=true;throw Error('SIMULATED_SOURCE_ACK_LOSS');}return (query as (...input:unknown[])=>unknown)(text,...args);};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});}) as typeof source.connect;
  try{const result=await drainMirrorJournal(broken,destination,'stueberl');assert.equal(result.applied,0);assert.equal(result.pending,1);assert.equal(lost,true);}finally{await source.end();await destination.end();}
  assert.equal((await use(targets[1]!.database,c=>c.query('SELECT count(*)::int AS n FROM stueberl_mirror.receipt WHERE id=$1',[historicalBatchId]))).rows[0].n,1);
  await use(targets[0]!.database,c=>c.query('UPDATE stueberl."StueberlRealtimeState" SET revision=revision+1'));
 }
 for(const target of targets){await command(tools.pgDump,['--format=custom','--no-owner','--no-privileges','--file',target.dumpPath],target.database);target.dumpSha256=hash(await readFile(target.dumpPath));await use(target.database,c=>c.query('UPDATE core.restore_probe SET value=99'));if(liveMaintenance&&target.domains.includes('stueberl'))await use(target.database,async c=>{await c.query(await readFile(sqlPath,'utf8'));await installMirrorJournal(c,'stueberl','stueberl_owner','stueberl_user');});}
 const maintenanceProfiles=separate?{canonicalcluster:{maintenanceUrl:url('postgres'),tools},reservecluster:{maintenanceUrl:url('postgres').replace(':'+port+'/',':'+port2+'/'),tools}}:undefined;
 const options={...(maintenanceProfiles?{maintenanceProfiles}:{maintenanceUrl:url('postgres')}),coreAuthorities:[{canonicalKey:'canonical',replicaKeys:replica?['reserve']:[],journalDisposition:replica?'replay-to-reserve' as const:'retain-authoritative' as const},...(localAuthority?[{canonicalKey:'local',replicaKeys:[],journalDisposition:'retain-authoritative' as const}]:[])],stateRoot:path.join(directory,'state_'+n),participants:[{kind:'stueberl-open-tabs/v1' as const,canonicalKey:'canonical',replicaKeys:replica?['reserve']:[],...(!replica?{journalDisposition:'retain-authoritative' as const}:{}),appRoot,manifestSha256:hash(await readFile(path.join(appRoot,'manifest.ts'))),sqlPath,sqlSha256:descriptor.sql.sha256}]};
 const participants=await createRestoreAppParticipants(options);
 const {driver,inspected}=await (async()=>{
  if(maintenanceProfiles){const driver=createPostgresCohortRestoreDriver({maintenanceProfiles,beforeReceipt:participants.beforeReceipt});
   const bound=targets.map(target=>{assert.ok(target.clusterKey);return {...target,clusterKey:target.clusterKey};});return {driver,inspected:await driver.inspect(bound)};}
  const driver=createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools,beforeReceipt:participants.beforeReceipt});return {driver,inspected:await driver.inspect(targets)};
 })();const opId=randomUUID();
 const base={opId,manifestHash:hash(randomUUID()),targets:inspected,appParticipants:participants.preparePlan(opId,inspected),captureParticipants:participants.prepareCapturePlan(inspected),coreParticipants:participants.prepareCorePlan(inspected)};
 const plan:AppRestorePlan={...base,planHash:hash(JSON.stringify(base))};return{targets,sourceStream,slotToken,endedToken,historicalBatchId,participants,driver,plan,options};
}

async function acceptedOldSlotToken(database:string,token:string){
 const middleware=createCurrentUserMiddleware({verifyToken:value=>tokens.verifyToken(value),findAccount:async()=>({id:'restore-account',loginName:'restore-admin',type:'ADMIN',isActive:true,credentialRevision:1,passwordRecoveryLockedAt:null,personId:null,person:null,roles:[{role:{key:'SYSTEM_ADMIN',permissions:[]}}]}),
  findSession:async(id,accountId)=>(await use(database,c=>c.query('SELECT id,"accountId","tokenHash","credentialRevision","mfaVerifiedAt","mfaProviderId","mfaMethod","endedAt" FROM core."Session" WHERE id=$1 AND "accountId"=$2',[id,accountId]))).rows[0]||null,warn(){}});
 const request:{headers:{authorization:string};user?:unknown}={headers:{authorization:'Bearer '+token}};await middleware(request,{},()=>{});return Boolean(request.user);
}

test('transaction envelopes reject SQL/psql control and retain fixed function bodies',()=>{
 const body="CREATE FUNCTION fixed() RETURNS VOID LANGUAGE plpgsql AS $fn$ BEGIN PERFORM 'COMMIT;'; END $fn$;";
 assert.equal(unwrapRestoreAppSql('BEGIN;'+body+'COMMIT;'),body);
 for(const source of ['BEGIN;COMMIT;COMMIT;','BEGIN;SAVEPOINT a;COMMIT;','BEGIN;\\! whoami\nCOMMIT;','SELECT 1;','BEGIN;COPY x FROM STDIN;COMMIT;'])assert.throws(()=>unwrapRestoreAppSql(source),/RESTORE_APP_SQL_/);
});

test('full old V2 dumps: atomic canonical rotation, both restored captures, real replay, crash retry and renamed read-only verification',async t=>{
 const f=await fixture(true,false,true,false,true),release=await f.driver.acquire(f.plan),staged:StagedRestoreTarget[]=[];
 try{
  await t.test('declarative capture and scope plans bind all domains, owners and preplanned generation',async()=>{
   assert.deepEqual(f.participants.prepareCapturePlan(f.plan.targets),f.plan.captureParticipants);assert.deepEqual(f.participants.preparePlan(f.plan.opId,f.plan.targets),f.plan.appParticipants);
   assert.throws(()=>f.participants.prepareCapturePlan([{...f.plan.targets[0]!,domains:['core']}]),/RESTORE_CAPTURE_UNDECLARED_SCHEMA/);
   assert.throws(()=>f.participants.prepareCapturePlan([{...f.plan.targets[0]!,domains:['unknown']}]),/RESTORE_CAPTURE_CONTRACT_REQUIRED/);
   assert.throws(()=>f.participants.prepareCapturePlan([{...f.plan.targets[0]!,security:[...f.plan.targets[0]!.security,{kind:'function',schema:'bonni_ops',name:'unexpected',owner:'restore_admin',acl:[]}]}]),/RESTORE_CAPTURE_UNDECLARED_SCHEMA/);
   const tampered={...f.plan,captureParticipants:[]};await assert.rejects(f.participants.beforeReceipt({plan:tampered,target:f.plan.targets[0]!,shadowOid:123}),/RESTORE_APP_PLAN_BINDING_MISMATCH/);
   assert.throws(()=>f.participants.preparePlan(f.plan.opId,[...f.plan.targets].reverse()),/RESTORE_APP_CANONICAL_STAGE_REQUIRED/);
  });
  assert.equal(await acceptedOldSlotToken(f.plan.targets[0]!.database,f.slotToken),true);assert.equal(await acceptedOldSlotToken(f.plan.targets[0]!.database,f.endedToken),false);
  await f.driver.fence(f.plan);for(const target of f.plan.targets)staged.push(await f.driver.stage(f.plan,target));
  await t.test('dump, additive maintenance, actual OID capture and canonical receipt commit together',async()=>{
   for(const stage of staged)await use(stage.shadowDatabase,async c=>{for(const schema of ['core','stueberl'])await assertMirrorJournalSignatures(c,schema);assert.equal((await c.query('SELECT value FROM core.restore_probe')).rows[0].value,11);assert.equal((await c.query('SELECT count(*)::int AS n FROM bonni_ops."_BonniOpsMigration"')).rows[0].n,0);});
   const state=await use(staged[0]!.shadowDatabase,c=>c.query('SELECT "streamId",revision::text FROM stueberl."StueberlRealtimeState"'));
   assert.equal(state.rows[0].streamId,f.plan.appParticipants[0]!.targetStreamId);assert.equal(state.rows[0].revision,'0');
   const reserve=await use(staged[1]!.shadowDatabase,c=>c.query('SELECT "streamId",revision::text FROM stueberl."StueberlRealtimeState"'));assert.equal(reserve.rows[0].streamId,f.sourceStream);
   assert.equal((await use(staged[1]!.shadowDatabase,c=>c.query('SELECT count(*)::int AS n FROM stueberl."StueberlRealtimeRestoreReceipt"'))).rows[0].n,0);
  });
  const proof=await f.participants.completeCohorts(f.plan,staged);
  await t.test('restored signed source-slot tokens and verified LOGIN challenges stay closed on both databases',async()=>{
   for(const stage of staged){assert.equal(await acceptedOldSlotToken(stage.shadowDatabase,f.slotToken),false);assert.equal(await acceptedOldSlotToken(stage.shadowDatabase,f.endedToken),false);await use(stage.shadowDatabase,async c=>{
    assert.equal((await c.query('SELECT count(*)::int AS n FROM core."Session" WHERE "endedAt" IS NULL')).rows[0].n,0);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM core.\"SecurityTwoFactorChallenge\" WHERE purpose='LOGIN' AND status='CANCELLED' AND \"consumedAt\" IS NOT NULL")).rows[0].n,2);
    assert.equal((await c.query("SELECT status::text FROM core.\"SecurityTwoFactorChallenge\" WHERE id='restore-nonlogin'")).rows[0].status,'PENDING');
    assert.equal((await c.query("SELECT reason FROM core.\"RevokedToken\" WHERE id='restore-revoked-token'")).rows[0].reason,'existing-logout');assert.equal((await c.query("SELECT \"tokenHash\" FROM core.\"RevokedToken\" WHERE id='restore-revoked-token'")).rows[0].tokenHash,hash(f.endedToken));
   });}
  });
  await t.test('real row-image replay gives reserve the canonical OID/receipt, and retry after lost reply is identical',async()=>{
   assert.equal(proof.verified,true);assert.equal(proof.scopes.length,1);assert.equal((proof.scopes[0]!.receipt as Record<string,unknown>).sourceRevision,'9007199254740995');
   assert.equal((await use(staged[1]!.shadowDatabase,c=>c.query('SELECT count(*)::int AS n FROM stueberl_mirror.receipt WHERE id=$1',[f.historicalBatchId]))).rows[0].n,1);
   const project='SELECT row_to_json(r)::text AS receipt FROM stueberl."StueberlRealtimeRestoreReceipt" r';
   const canonical=(await use(staged[0]!.shadowDatabase,c=>c.query(project))).rows;const reserve=(await use(staged[1]!.shadowDatabase,c=>c.query(project))).rows;assert.deepEqual(reserve,canonical);
   assert.deepEqual(await f.participants.completeCohorts(f.plan,staged),proof);
   const recreated=await createRestoreAppParticipants(f.options);for(const target of f.plan.targets)await recreated.beforeReceipt({plan:f.plan,target,shadowOid:staged.find(s=>s.key===target.key)!.shadowOid});assert.deepEqual(await recreated.completeCohorts(f.plan,staged),proof);
   assert.equal((await use(staged[1]!.shadowDatabase,c=>c.query('SELECT count(*)::int AS n FROM stueberl_mirror.batch'))).rows[0].n,0);
  });
  await f.driver.publish(f.plan,staged);assert.equal((await f.driver.verify(f.plan,staged)).verified,true);
  await t.test('Core capture is rebound too and its next ordinary row image mirrors without extra rights',async()=>{
   await use(f.plan.targets[0]!.database,c=>c.query('UPDATE core.restore_probe SET value=12'));
   const source=new pg.Pool({connectionString:url(f.plan.targets[0]!.database,'core_user')}),target=new pg.Pool({connectionString:url(f.plan.targets[1]!.database,'core_user')});
   try{assert.deepEqual(await drainMirrorJournal(source,target,'core'),{applied:1,pending:0,error:null});}finally{await source.end();await target.end();}
   assert.equal((await use(f.plan.targets[1]!.database,c=>c.query('SELECT value FROM core.restore_probe'))).rows[0].value,12);
  });
  await t.test('post-rename verification uses stable OIDs and never replays advanced active generations',async()=>{
   assert.deepEqual(await f.participants.verifyCohorts(f.plan,staged),proof);
   const freshToken=tokens.issueToken({accountId:'restore-account',loginName:'restore-admin',sessionId:'restore-fresh-session',credentialRevision:1,source:'POST_RESTORE_SLOT'});
   await use(f.plan.targets[0]!.database,c=>c.query('INSERT INTO core."Session"(id,"accountId","tokenHash","credentialRevision","startedAt") VALUES($1,$2,$3,1,$4)',['restore-fresh-session','restore-account',hash(freshToken),new Date()]));
   assert.equal(await acceptedOldSlotToken(f.plan.targets[0]!.database,freshToken),true);assert.equal(await acceptedOldSlotToken(f.plan.targets[0]!.database,f.slotToken),false);
   await use(f.plan.targets[0]!.database,c=>c.query('UPDATE stueberl."StueberlRealtimeState" SET revision=7'));
   assert.deepEqual(await f.participants.verifyCohorts(f.plan,staged),proof);
   assert.deepEqual(await f.participants.completeCohorts(f.plan,staged),proof);
   assert.equal((await use(f.plan.targets[0]!.database,c=>c.query('SELECT revision::text FROM stueberl."StueberlRealtimeState"'))).rows[0].revision,'7');
  });
 }finally{await release();}
});

test('untrusted SQL hash, undeclared owning domains and a mutated replica stop before publication',async()=>{
 const f=await fixture(),release=await f.driver.acquire(f.plan),staged:StagedRestoreTarget[]=[];
 try{
  await assert.rejects(createRestoreAppParticipants({...f.options,participants:[{...f.options.participants[0]!,sqlSha256:'0'.repeat(64)}]}),/RESTORE_APP_OWNING_PACKAGE_REQUIRED/);
  const none=await createRestoreAppParticipants({...f.options,participants:[],stateRoot:path.join(directory,'none')});assert.throws(()=>none.preparePlan(f.plan.opId,f.plan.targets),/RESTORE_APP_COHORT_BINDING_REQUIRED/);
  await f.driver.fence(f.plan);for(const target of f.plan.targets)staged.push(await f.driver.stage(f.plan,target));
  await use(staged[1]!.shadowDatabase,c=>c.query('UPDATE stueberl."StueberlRealtimeState" SET revision=revision+1'));
  await assert.rejects(f.participants.completeCohorts(f.plan,staged),/RESTORE_APP_REPLICA_WRITER_DETECTED/);assert.equal(await f.driver.publicationState(f.plan,staged),'original');
 }finally{await release();}
});


test('two actual PostgreSQL clusters share one preplanned App generation through the real mirror replayer',async()=>{
 const f=await fixture(true,true,false,true),release=await f.driver.acquire(f.plan),staged:StagedRestoreTarget[]=[];
 try{assert.notEqual(f.plan.targets[0]!.clusterId,f.plan.targets[1]!.clusterId);await f.driver.fence(f.plan);
  for(const target of f.plan.targets){const stage=await f.driver.stage(f.plan,target);databasePorts.set(stage.shadowDatabase,databasePorts.get(target.database)!);staged.push(stage);}
  const proof=await f.participants.completeCohorts(f.plan,staged);assert.equal(proof.verified,true);assert.equal(proof.core.length,2);
  const local=staged.find(stage=>stage.key==='local')!;assert.equal((await use(local.shadowDatabase,c=>c.query('SELECT value FROM core.restore_probe'))).rows[0].value,22);assert.equal((await use(local.shadowDatabase,c=>c.query('SELECT count(*)::int AS n FROM core."Session" WHERE "endedAt" IS NULL'))).rows[0].n,0);assert.equal(proof.core.find(scope=>scope.canonicalKey==='local')!.journalDisposition,'retain-authoritative');
  await f.driver.publish(f.plan,staged);assert.equal((await f.driver.verify(f.plan,staged)).verified,true);assert.deepEqual(await f.participants.verifyCohorts(f.plan,staged),proof);
  const source=(await use(f.plan.targets[0]!.database,c=>c.query('SELECT "streamId",revision::text FROM stueberl."StueberlRealtimeState"'))).rows;
  const replica=(await use(f.plan.targets[1]!.database,c=>c.query('SELECT "streamId",revision::text FROM stueberl."StueberlRealtimeState"'))).rows;assert.deepEqual(replica,source);assert.equal(source[0].streamId,f.plan.appParticipants[0]!.targetStreamId);
 }finally{await release();}
});


test('an explicitly authoritative owner retains its journal; unknown historical row-image specs block mirrored completion',async()=>{
 const f=await fixture(false),release=await f.driver.acquire(f.plan);
 try{await f.driver.fence(f.plan);const stage=await f.driver.stage(f.plan,f.plan.targets[0]!);
  const before=(await use(stage.shadowDatabase,c=>c.query('SELECT id::text FROM stueberl_mirror.batch ORDER BY position'))).rows;
  const proof=await f.participants.completeCohorts(f.plan,[stage]);assert.equal(proof.scopes[0]!.journalDisposition,'retain-authoritative');
  assert.deepEqual((await use(stage.shadowDatabase,c=>c.query('SELECT id::text FROM stueberl_mirror.batch ORDER BY position'))).rows,before);
  await use(stage.shadowDatabase,c=>c.query("UPDATE stueberl_mirror.change SET spec=jsonb_build_object('columns',jsonb_build_array(),'keys',jsonb_build_array()) WHERE position=(SELECT min(position) FROM stueberl_mirror.change)"));
  await assert.rejects(f.participants.completeCohorts(f.plan,[stage]),/RESTORE_APP_HISTORICAL_MIRROR_SPEC_MISMATCH/);
  assert.deepEqual((await use(stage.shadowDatabase,c=>c.query('SELECT id::text FROM stueberl_mirror.batch ORDER BY position'))).rows,before);
 }finally{await release();}
});
