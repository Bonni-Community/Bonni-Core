import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
const load=(relative:string)=>import(new URL(relative,import.meta.url).href);
const {createPg17TestServer}=await load('./fixtures/pg17-restore-runtime.mjs');
const {createPg18TestServer}=await load('./fixtures/pg18-managed-runtime.mjs');
const {createPg16TestServer}=await load('./fixtures/pg16-candidate-runtime.mjs');
const {bootstrapManagedCandidateCohort,createCandidatePostgresPort,migrateManagedCandidateCohort,assertManagedCandidateReady,planManagedCandidateCohort,decryptManagedRouting,encryptManagedRouting,runCandidateTool}=await load('../apps/backend/scripts/runtime/core-x-candidate-cohort-lib.mjs');
const {createPostgresCohortBackupDriver}=await load('../apps/backend/scripts/backup/postgres-cohort-driver.mjs');
const {captureFullDatabaseBackup}=await load('../apps/backend/scripts/backup/restore-host-runtime.mjs');
const root=fileURLToPath(new URL('../',import.meta.url)),hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const DOMAIN_AAD='bonni-core:data-domain-routing:v1',BASE_AAD='bonni-core:database-routing:v1';
type Json=Record<string,any>;
async function record(file:string,value:unknown){await mkdir(path.dirname(file),{recursive:true,mode:0o700});await writeFile(file,JSON.stringify(value)+'\n',{mode:0o600});}
async function json(file:string):Promise<Json>{return JSON.parse(await readFile(file,'utf8'));}

const postgresMajor=Number(process.env.BONNI_CANDIDATE_TEST_MAJOR||'16');assert.ok([16,18].includes(postgresMajor));
test('managed candidate clones a real PG16 native cohort, performs real setup and preserves source files/data',{timeout:240000},async()=>{
 const createServer=postgresMajor===18?createPg18TestServer:createPg16TestServer;
 const source=await createServer({prefix:'bonni-candidate-source-'}),target=await createServer({prefix:'bonni-candidate-target-'}),base=await mkdtemp(path.join(tmpdir(),'bonni-candidate-cohort-'));
 const sourceBonni=path.join(base,'source'),sourceModules=path.join(base,'source-modules'),candidateBonni=path.join(base,'candidate'),candidateModules=path.join(base,'candidate-modules'),masterKey=randomBytes(48).toString('hex'),backupId='backup-candidate-real-0001';
 let wrongMajor:any;
 let proof:Json={schema:'bonni.core-x-candidate-acceptance/v1',ok:false,actualPostgreSQL:true,postgresMajor,actualMigrationSetup:false,actualDockerDaemon:false,productionDataAccessed:false,productionKeysUsed:false,published:false};
 try{
  for(const directory of [sourceBonni,sourceModules,candidateBonni,candidateModules,path.join(sourceBonni,'runtime/system'),path.join(sourceBonni,'product/storage/system/backups')])await mkdir(directory,{recursive:true,mode:0o700});
  const admin=await source.connect();await admin.query('CREATE DATABASE bonni_core TEMPLATE template0');
  function setupEnvironment(server:any,state:string,modules:string){return{...process.env,NODE_ENV:'test',CHECKPOINT_DISABLE:'1',MASTER_KEY:masterKey,DATABASE_URL:`postgresql://${server.user}:${server.password}@127.0.0.1:${server.port}/bonni_core?schema=core&sslmode=disable`,SERVER_DATABASE_URL:undefined,LOCAL_DATABASE_URL:undefined,BONNI_PROGRAM_ROOT:root,BONNI_PROJECT_ROOT:root,BONNI_RUNTIME_STATE_ROOT:path.join(state,'runtime'),RUN_SYSTEM_ROOT:path.join(state,'runtime'),BONNI_PRODUCT_ROOT:path.join(state,'product'),BONNI_STORAGE_ROOT:path.join(state,'product/storage'),BONNI_LOG_ROOT:path.join(state,'logs'),BONNI_MODULE_PACKAGE_ROOT:modules,DOTENV_CONFIG_PATH:path.join(base,'empty.env')};}
  await writeFile(path.join(base,'empty.env'),'');
  console.info('SOURCE_ACTUAL_SETUP_STARTED');await runCandidateTool(process.execPath,[path.join(root,'tools/setup-database.ts')],setupEnvironment(source,sourceBonni,sourceModules));console.info('SOURCE_ACTUAL_SETUP_COMPLETED');
  const sourceDb=await source.connect('bonni_core');await sourceDb.query('INSERT INTO core."SystemSetting"(id,key,value,"updatedAt") VALUES($1,$2,$3,CURRENT_TIMESTAMP)',['fixture-setting','fixture.candidate','{"saved":true}']);
  await writeFile(path.join(sourceBonni,'product/storage/business.txt'),'snapshot business',{mode:0o600});await writeFile(path.join(sourceBonni,'runtime/business.txt'),'snapshot runtime',{mode:0o600});await writeFile(path.join(sourceModules,'fixture-module.txt'),'snapshot module',{mode:0o600});
  const domainFile=path.join(sourceBonni,'runtime/system/data-domain-routing.json'),baseFile=path.join(sourceBonni,'runtime/system/database-routing.json'),domainRouting=await json(domainFile),baseRouting=await json(baseFile);
  for(const targets of Object.values(domainRouting.connections) as Json[])for(const [targetName,encrypted]of Object.entries(targets)){const url=new URL(decryptManagedRouting(encrypted,masterKey,DOMAIN_AAD));url.hostname='database';url.port='5432';targets[targetName]=encryptManagedRouting(url.href,masterKey,DOMAIN_AAD);}
  for(const targetName of ['normal','redundant']){const key=targetName+'UrlEncrypted',url=new URL(decryptManagedRouting(baseRouting[key],masterKey,BASE_AAD));url.hostname='database';url.port='5432';baseRouting[key]=encryptManagedRouting(url.href,masterKey,BASE_AAD);}
  await record(domainFile,domainRouting);await record(baseFile,baseRouting);
  await sourceDb.end();source.connections.delete(sourceDb);
  const activeDomains=Object.keys(domainRouting.connections),targets=['normal','redundant'].map(targetName=>({key:'main-'+targetName,clusterKey:'default',database:'bonni_core'+(targetName==='redundant'?'_redundant':''),domains:activeDomains,bindings:activeDomains.map(domain=>({domain,target:targetName,schema:domain,role:domain+'_user'}))}));
  const profile={targets},profileSha=hash(JSON.stringify(profile)),driver=createPostgresCohortBackupDriver({maintenanceProfiles:{default:{maintenanceUrl:source.maintenanceUrl,tools:source.tools,postgresMajor}}}),plan={opId:randomUUID(),profileHash:profileSha,targets:await driver.inspect(targets)},release=await driver.acquire(plan);
  try{await driver.fence(plan);await captureFullDatabaseBackup({authority:{profile,profileSha256:profileSha,roots:{storageRoot:path.join(sourceBonni,'product/storage'),configurationRoot:sourceModules,runSystemRoot:sourceBonni},backupRoot:path.join(sourceBonni,'product/storage/system/backups'),protectedControlRoots:[domainFile,baseFile],coreVersion:'0.1.23'},backupId,sourcePlan:plan,sourceTargets:plan.targets,driver,verifyWritersStopped:async()=>{}});await driver.releaseOriginalConnections(plan);}finally{await release();}
  const live=await source.connect('bonni_core');await live.query('UPDATE core."SystemSetting" SET value=$1 WHERE id=$2',['{"saved":"later"}','fixture-setting']);
  await writeFile(path.join(sourceBonni,'product/storage/business.txt'),'later source business');await writeFile(path.join(sourceModules,'fixture-module.txt'),'later source module');
  const sourceHashes={routing:hash(await readFile(domainFile)),base:hash(await readFile(baseFile)),business:hash(await readFile(path.join(sourceBonni,'product/storage/business.txt'))),module:hash(await readFile(path.join(sourceModules,'fixture-module.txt')))};
  const backupRoot=path.join(sourceBonni,'product/storage/system/backups',backupId),backupManifest=await json(path.join(backupRoot,'manifest.json')),candidatePlan=planManagedCandidateCohort({manifest:backupManifest,domainRouting,baseRouting,masterKey});
  await assert.rejects(createCandidatePostgresPort({maintenanceUrl:source.maintenanceUrl,tools:source.tools,postgresMajor}).prepare(candidatePlan,backupRoot),/CORE_X_CANDIDATE_CLUSTER_NOT_ISOLATED/);
  wrongMajor=await createPg17TestServer({binRoot:process.env.BONNI_CANDIDATE_TEST_PG17_BIN,prefix:'bonni-candidate-reject-pg17-'});
  await assert.rejects(createCandidatePostgresPort({maintenanceUrl:wrongMajor.maintenanceUrl,tools:target.tools,postgresMajor}).prepare(candidatePlan,backupRoot),new RegExp('CORE_X_CANDIDATE_PG'+postgresMajor+'_REQUIRED'));
  const dump=path.join(backupRoot,backupManifest.restoreTopology.physicalDatabases[0].dumpPath),original=await readFile(dump),corrupt=Buffer.from(original);corrupt[corrupt.length-1]=corrupt[corrupt.length-1]!^1;await writeFile(dump,corrupt);
  let accessed=false;await assert.rejects(bootstrapManagedCandidateCohort({sourceBonni,sourceModules,candidateBonni,candidateModules,backupId,masterKey,coreVersion:'0.1.23',database:{async prepare(){accessed=true;throw Error('DATABASE_MUST_NOT_BE_TOUCHED');}}}));assert.equal(accessed,false);await writeFile(dump,original);
  assert.deepEqual(await readdir(candidateBonni),[]);assert.deepEqual(await readdir(candidateModules),[]);
  const receipt=await bootstrapManagedCandidateCohort({sourceBonni,sourceModules,candidateBonni,candidateModules,backupId,masterKey,coreVersion:'0.1.23',database:createCandidatePostgresPort({maintenanceUrl:target.maintenanceUrl,tools:target.tools,postgresMajor})});
  assert.equal(receipt.state,'cloned');assert.notEqual(receipt.clusterId,plan.targets[0].clusterId);assert.deepEqual(receipt.databases,['bonni_core','bonni_core_redundant']);
  assert.equal(await readFile(path.join(candidateBonni,'product/storage/business.txt'),'utf8'),'snapshot business');assert.equal(await readFile(path.join(candidateBonni,'runtime/business.txt'),'utf8'),'snapshot runtime');assert.equal(await readFile(path.join(candidateModules,'fixture-module.txt'),'utf8'),'snapshot module');
  await assert.rejects(assertManagedCandidateReady({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.23'}),/CORE_X_CANDIDATE_NOT_READY/);
  const candidateRouting=await json(path.join(candidateBonni,'runtime/system/data-domain-routing.json'));
  for(const [domain,connections]of Object.entries(candidateRouting.connections) as [string,Json][]){for(const [targetName,encrypted]of Object.entries(connections)){
   const candidateUrl=new URL(decryptManagedRouting(encrypted,masterKey,DOMAIN_AAD)),sourceUrl=new URL(decryptManagedRouting(domainRouting.connections[domain][targetName],masterKey,DOMAIN_AAD));assert.equal(candidateUrl.hostname,'db-candidate');assert.notEqual(candidateUrl.password,sourceUrl.password);assert.equal(candidateUrl.username,domain+'_user');
  }}
  console.info('CANDIDATE_COHORT_RESTORED');let actualSetup=false;
  await assert.rejects(migrateManagedCandidateCohort({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.23',runMigration:async()=>{throw Error('DELIBERATE_MIGRATION_FAILURE');}}),/DELIBERATE_MIGRATION_FAILURE/);
  await assert.rejects(assertManagedCandidateReady({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.23'}),/CORE_X_CANDIDATE_NOT_READY/);
  await migrateManagedCandidateCohort({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.23',runMigration:async()=>{await runCandidateTool(process.execPath,[path.join(root,'tools/setup-database.ts')],setupEnvironment(target,candidateBonni,candidateModules));actualSetup=true;}});
  assert.equal(actualSetup,true);assert.equal((await assertManagedCandidateReady({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.23'})).state,'migrated');
  let runtimeLogins=0;
  for(const [domain,connections]of Object.entries(candidateRouting.connections) as [string,Json][]){for(const encrypted of Object.values(connections)){
   const url=new URL(decryptManagedRouting(encrypted,masterKey,DOMAIN_AAD)),client=new pg.Client({host:target.host,port:target.port,user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),ssl:false});
   await client.connect();try{
    const authority=(await client.query('SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user')).rows[0];assert.equal(authority.rolsuper,false);assert.equal(authority.rolcreatedb,false);assert.equal(authority.rolcreaterole,false);
    const privileges=(await client.query('SELECT has_schema_privilege(current_user,$1,\'USAGE\') AS own,has_schema_privilege(current_user,$2,\'USAGE\') AS foreign',[domain,domain==='core'?'people':'core'])).rows[0];assert.equal(privileges.own,true);assert.equal(privileges.foreign,false);
    const table=(await client.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename LIMIT 1',[domain])).rows[0].tablename;await client.query('SELECT count(*) FROM "'+domain+'"."'+String(table).replaceAll('"','""')+'"');
    runtimeLogins++;
   }finally{await client.end();}
  }}
  const candidateDb=await target.connect('bonni_core');assert.deepEqual((await candidateDb.query('SELECT value FROM core."SystemSetting" WHERE id=$1',['fixture-setting'])).rows[0].value,{saved:true});await candidateDb.query('UPDATE core."SystemSetting" SET value=$1 WHERE id=$2',['{"candidate":true}','fixture-setting']);
  assert.deepEqual((await live.query('SELECT value FROM core."SystemSetting" WHERE id=$1',['fixture-setting'])).rows[0].value,{saved:'later'});
  assert.deepEqual({routing:hash(await readFile(domainFile)),base:hash(await readFile(baseFile)),business:hash(await readFile(path.join(sourceBonni,'product/storage/business.txt'))),module:hash(await readFile(path.join(sourceModules,'fixture-module.txt')))},sourceHashes);
  await assert.rejects(assertManagedCandidateReady({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.24'}),/CORE_X_CANDIDATE_NOT_READY/);
  const tampered=structuredClone(candidateRouting),bad=new URL(decryptManagedRouting(tampered.connections.core.normal,masterKey,DOMAIN_AAD));bad.hostname='database';tampered.connections.core.normal=encryptManagedRouting(bad.href,masterKey,DOMAIN_AAD);
  const canonical=(value:any):string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
  const receiptFile=path.join(candidateBonni,'runtime/system/core-x-candidate-cohort.json'),tamperedReceipt=await json(receiptFile);tamperedReceipt.routingSha256.domain=hash(canonical(tampered));await record(path.join(candidateBonni,'runtime/system/data-domain-routing.json'),tampered);await record(receiptFile,tamperedReceipt);
  await assert.rejects(assertManagedCandidateReady({stateRoot:candidateBonni,masterKey,coreVersion:'0.1.23'}),/CORE_X_CANDIDATE_ROUTING_NOT_ISOLATED/);
  proof={...proof,ok:true,actualMigrationSetup:true,sameClusterRejectedBeforeWrites:true,actualPostgreSQL17Rejected:true,corruptBackupRejectedBeforeDatabaseAccess:true,decryptedRuntimeCredentialLogins:runtimeLogins,sourceUnchanged:true,backupFilesUsedInsteadOfLiveSource:true,partialMigrationBlocked:true,productionRoutingEvenWithChangedReceiptBlocked:true,databases:receipt.databases};
 }finally{
  if(wrongMajor)await wrongMajor.close();await source.close();await target.close();await rm(base,{recursive:true,force:true});
  await record(path.join(root,'docs/verification/core-x-candidate-cohort-result-'+postgresMajor+'.json'),{...proof,cleanup:true});
 }
});
