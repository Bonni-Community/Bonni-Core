import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {createVereinOperationalPgFixture,captureOperationalProbe,VEREIN_OPERATIONAL_DATABASES} from './fixtures/verein-operational-pg.ts';
import {VEREIN_PAIR,VEREIN_SOURCE_IMAGE,VEREIN_TRANSITION_SCHEMA,VEREIN_TRANSITION_SIGNATURE_DOMAIN,transitionDigest,canonicalTransition,verifyVereinTransitionIntent} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';
import {VEREIN_CORE_OPS_DELTA,VEREIN_CORE_FUTURE_DEFAULT_DELTA,readVereinPublicLegacyMetadata,verifyVereinLegacyDomainPolicy,captureVereinLegacyAbsenceProof,createVereinLegacyParticipantAdmission,assertVereinLegacyParticipantAdmission,rebindVereinLegacyParticipantAdmission} from '../apps/backend/scripts/runtime/verein-dev43-domain-adapter.mjs';
import {VEREIN_CLONE_SCHEMA_PARTS} from '../apps/backend/scripts/runtime/verein-clone-observation.mjs';
import {inventory,sha256} from '../apps/backend/scripts/apps/app-package.mjs';
import {restorePlanHash} from '../apps/backend/scripts/backup/restore-operation.mjs';
import {createPostgresRestoreDriver,createPostgresBackupDriver} from '../apps/backend/scripts/backup/postgres-restore-driver.mjs';
import {createRestoreAppParticipants} from '../apps/backend/scripts/backup/restore-app-participants.mjs';
import {assertVereinNativeRestoredSecurity,VEREIN_LEGACY_NATIVE_RESTORE_ADMITTED} from '../apps/backend/scripts/runtime/verein-dev43-native-cohort.mjs';
import {installMirrorJournal} from '../apps/backend/dist/core/database/mirror-journal.js';
import {installRestoreAuthenticationModels} from './fixtures/restore-auth-models.ts';
import {captureVereinOperationalRows,fingerprintVereinOperationalTable} from '../apps/backend/scripts/runtime/verein-operational-delta.mjs';

// Real original native programs are mandatory; no receipt/driver substitutes.
const bin=process.env.BONNI_VEREIN_NATIVE_PG_BIN;
const inputAppRoot=process.env.BONNI_VEREIN_NATIVE_APP_ROOT;
assert.ok(bin&&path.isAbsolute(bin),'BONNI_VEREIN_NATIVE_PG_BIN must identify real PG18 tools');
assert.ok(inputAppRoot&&path.isAbsolute(inputAppRoot),'BONNI_VEREIN_NATIVE_APP_ROOT must identify the owning target App');
const tools={pgDump:path.join(bin,'pg_dump'),pgRestore:path.join(bin,'pg_restore'),psql:path.join(bin,'psql')};
const denied=code=>error=>error?.code===code;

function authorize(source,{appTreeSha256='c'.repeat(64),upgradeSha256='d'.repeat(64),policySha256='e'.repeat(64),ops=VEREIN_CORE_OPS_DELTA,history=ops}={}){
 const bytes=Buffer.from(JSON.stringify(source)),hash='c'.repeat(64),now=new Date();
 const schema=value=>transitionDigest(Object.fromEntries(VEREIN_CLONE_SCHEMA_PARTS.map(key=>[key,value[key]])));
 const intent={schema:VEREIN_TRANSITION_SCHEMA,operationId:'00000000-0000-4000-8000-000000000001',environment:'verein',issuedAt:new Date(now.getTime()-1000).toISOString(),expiresAt:new Date(now.getTime()+600000).toISOString(),transition:{...VEREIN_PAIR},
  sourceEvidence:{kind:'legacy-digest-operator-attested/v1',coreImageId:VEREIN_SOURCE_IMAGE,coreRuntimeManifestSha256:hash,appSourceManifestSha256:hash,registryManifestSha256:hash,snapshotManifestSha256:hash,databaseCatalogueSha256:sha256(bytes),fileInventorySha256:hash,routingSha256:hash,runtimeCredentialFingerprint:source.databases.bonnix.runtimeCredentialFingerprint,previousReceiptSha256:null,
   databases:VEREIN_OPERATIONAL_DATABASES.map(name=>({name,oid:Number(source.databases[name].identity.oid),clusterId:source.databases[name].identity.clusterId,schemaInventorySha256:schema(source.databases[name]),originalRowsSha256:transitionDigest(source.databases[name].rows)}))},
  targetEvidence:{coreImageId:'sha256:'+hash,coreIntegritySha256:hash,coreProgramSha256:hash,coreKeyId:'fixture-core',appArchiveSha256:hash,appTreeSha256,appEnvelopeSha256:hash,appReleaseKeyId:'fixture-release',appKeyId:'fixture-app',releaseSequence:50},
  migration:{historyInventory:history.map(({name,sha256})=>({name,sha256})),applyMigrations:ops.map(item=>item.name),sourceOpsLedgerSha256:hash,appUpgradePlanSha256:upgradeSha256,sourceSchemaSha256:hash,targetSchemaSha256:hash,mirrorPolicySha256:hash,cohortProfileSha256:hash,userFileProfileSha256:hash,supervisorPlanSha256:hash,legacyDomainPolicySha256:policySha256,codeSha256:hash},
  rehearsalPolicy:{requireSuccessfulRehearsal:true,requireRestoreRoundTrip:true,requireOriginalRowsPreserved:true,requireCredentialsPreserved:true}};
 const key=generateKeyPairSync('ed25519'),envelope={signed:intent,signature:{scope:'RELEASE',keyId:'fixture-release',signature:sign(null,Buffer.from(VEREIN_TRANSITION_SIGNATURE_DOMAIN+canonicalTransition(intent)),key.privateKey).toString('base64')}};
 return verifyVereinTransitionIntent(envelope,{trustedKeys:new Map([['fixture-release',{publicKey:key.publicKey,scopes:['RELEASE']}]])});
}
async function publicMetadata(client){await client.query('BEGIN READ ONLY');try{return await readVereinPublicLegacyMetadata(client);}finally{await client.query('ROLLBACK');}}
async function makePolicy(source,clients){
 return{schema:'bonni.verein-legacy-domain-policy/v1',sourceCatalogueSha256:sha256(Buffer.from(JSON.stringify(source))),coreOps:VEREIN_CORE_OPS_DELTA,futureDefaults:VEREIN_CORE_FUTURE_DEFAULT_DELTA,
  publicPassthrough:{bonnix:await publicMetadata(clients.bonnix),bonnix_redundant:await publicMetadata(clients.bonnix_redundant)},newRuntimeRoles:[]};
}

test('real PG18 full native backup and Legacy absence restore preserve rows, public ACLs and owning bytes without creating an App scope',{timeout:360000},async t=>{
 const fixture=await createVereinOperationalPgFixture(),directory=await fs.mkdtemp(path.join(tmpdir(),'verein-real-native-restore-'));
 const appRoot=path.join(directory,'owning-target-app');await fs.cp(inputAppRoot,appRoot,{recursive:true});
 const params=fixture.clients.bonnix.connectionParameters;
 const maintenanceUrl=`postgresql://${encodeURIComponent(params.user)}:${encodeURIComponent(params.password)}@${params.host}:${params.port}/postgres?sslmode=disable`;
 const connect=async database=>{const client=new pg.Client({host:params.host,port:params.port,user:params.user,password:params.password,database});client.on('error',()=>{});await client.connect();return client;};
 const use=async(database,work)=>{const client=await connect(database);try{return await work(client);}finally{await client.end();}};
 let releaseBackup,releaseRestore;
 try{
  // Independent synthetic source/clone clusters get the actual restored-auth
  // model shapes and original mirror installer before the baseline is read.
  for(const clients of [fixture.sourceClients,fixture.clients])for(const client of Object.values(clients)){
   await client.query('DROP TABLE stueberl."StueberlRealtimeState",stueberl."StueberlRealtimeRestoreReceipt";DROP SCHEMA core_mirror,stueberl_mirror,_bonni_restore CASCADE');
   await client.query('DROP TABLE core."Session",core."SecurityTwoFactorChallenge";DROP TYPE core."SecurityTwoFactorMethod",core."SecurityTwoFactorChallengePurpose",core."SecurityTwoFactorChallengeStatus"');
   await installRestoreAuthenticationModels(client);
   await client.query('CREATE TABLE public."InventoryRecord"(key text PRIMARY KEY,value jsonb NOT NULL);CREATE TABLE public."TreeRecord"(key text PRIMARY KEY,parent text);INSERT INTO public."InventoryRecord" VALUES(\'fixture\',\'{"synthetic":true}\');INSERT INTO public."TreeRecord" VALUES(\'fixture\',NULL);GRANT SELECT ON public."InventoryRecord" TO core_user;GRANT SELECT ON public."InventoryRecord" TO core_owner WITH GRANT OPTION');
   await installMirrorJournal(client,'core','core_owner','core_user');await installMirrorJournal(client,'stueberl','stueberl_owner','stueberl_user');
  }
  const source=await captureOperationalProbe(fixture.sourceClients),policy=await makePolicy(source,fixture.sourceClients);
  const targetBytes=await inventory(appRoot),upgradeBytes=await fs.readFile(path.join(appRoot,'database/migrations/runtime.json'));
  const authorization=authorize(source,{appTreeSha256:targetBytes.treeSha256,upgradeSha256:sha256(upgradeBytes),policySha256:transitionDigest(policy)});
  const domainPolicy=await verifyVereinLegacyDomainPolicy(authorization,{policy,normal:fixture.clients.bonnix,reserve:fixture.clients.bonnix_redundant});
  const absenceProof=await captureVereinLegacyAbsenceProof({authorization,clients:fixture.clients,sourceBaselineBytes:Buffer.from(JSON.stringify(source)),appRoot,domainPolicy});
  const configured=VEREIN_OPERATIONAL_DATABASES.map((database,index)=>({key:index===0?'verein-normal':'verein-redundant',database,clusterKey:'default',domains:['core','stueberl'],bindings:['core','stueberl'].map(domain=>({domain,schema:domain,role:domain+'_user',target:index===0?'normal':'redundant'}))}));
  const backup=createPostgresBackupDriver({maintenanceUrl,tools}),targets=await backup.inspect(configured);
  const admission=createVereinLegacyParticipantAdmission({authorization,absenceProof,domainPolicy,targets});
  const participants=await createRestoreAppParticipants({maintenanceUrl,stateRoot:path.join(directory,'participants'),participants:[],coreAuthorities:[{canonicalKey:'verein-normal',replicaKeys:['verein-redundant'],journalDisposition:'replay-to-reserve'}],vereinLegacyAdmission:admission,vereinLegacyAppRoot:appRoot});
  assert.deepEqual(participants.preparePlan(randomUUID(),targets),[]);
  const backupPlan={opId:randomUUID(),profileHash:transitionDigest(configured),targets};
  const operationalBefore={};
  for(const [name,client]of Object.entries(fixture.clients)){await client.query('BEGIN READ ONLY');try{operationalBefore[name]=await captureVereinOperationalRows(client);}finally{await client.query('ROLLBACK');}}
  for(const client of Object.values(fixture.clients)){client.on('error',()=>{});await client.end();}
  releaseBackup=await backup.acquire(backupPlan);await backup.fence(backupPlan);
  const snapshots=[];for(const target of targets)snapshots.push(await backup.snapshot(backupPlan,target,path.join(directory,target.key+'.dump')));
  assert.equal((await backup.verify(backupPlan,snapshots)).verified,true);assert.ok(snapshots.every(receipt=>/^[a-f0-9]{64}$/.test(receipt.dumpSha256)));
  await backup.releaseOriginalConnections(backupPlan);await releaseBackup();releaseBackup=null;
  const driver=createPostgresRestoreDriver({maintenanceUrl,tools,beforeReceipt:participants.beforeReceipt});
  const restoreTargets=await driver.inspect(configured.map(target=>{const receipt=snapshots.find(value=>value.key===target.key);return{...target,dumpPath:receipt.outputPath,dumpSha256:receipt.dumpSha256};}));
  assertVereinLegacyParticipantAdmission(admission).assertTargets(restoreTargets);
  const opId=randomUUID(),unsigned={schemaVersion:1,opId,backupId:'backup-'+opId,manifestHash:transitionDigest(snapshots),targets:restoreTargets,appParticipants:participants.preparePlan(opId,restoreTargets),captureParticipants:participants.prepareCapturePlan(restoreTargets),coreParticipants:participants.prepareCorePlan(restoreTargets),restoreRoots:[]};
  const plan={...unsigned,planHash:restorePlanHash(unsigned)};
  releaseRestore=await driver.acquire(plan);await driver.fence(plan);
  const staged=[];for(const target of restoreTargets)staged.push(await driver.stage(plan,target));
  const lowerExpected={};
  await t.test('both original stored Native receipts and both actual absent sets bind the staged proof',async()=>{
   const proof=await participants.completeCohorts(plan,staged);assert.equal(proof.verified,true);assert.deepEqual(proof.scopes,[]);assert.equal(proof.legacyAbsences.length,2);
   for(const stage of staged){
    const absence=proof.legacyAbsences.find(value=>value.key===stage.key);
    const name=restoreTargets.find(target=>target.key===stage.key).database;
    const toUtc=await use(stage.shadowDatabase,async client=>(await client.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS value")).rows[0].value);
    lowerExpected[name]={operationId:opId,planSha256:plan.planHash,fromUtc:operationalBefore[name].capturedAt,toUtc,completionReceipt:stage.receipt,scopeAbsenceReceipt:absence,mirrorAcknowledged:{core:[],stueberl:[]}};
    assert.equal(absence.nativeReceiptSha256,transitionDigest(stage.receipt));assert.equal(absence.targetDatabaseOid,stage.shadowOid);assert.equal(absence.appTreeSha256,targetBytes.treeSha256);assert.equal(absence.tableNames.length,19);
    assert.equal(absence.historicalGenerationCreated,false);assert.equal('sourceStreamId' in absence,false);assert.equal('completedAt' in absence,false);
    await use(stage.shadowDatabase,async client=>{
     assert.deepEqual((await client.query('SELECT receipt FROM _bonni_restore.completion WHERE op_id=$1',[opId])).rows,[{receipt:stage.receipt}]);
     assert.equal((await client.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='stueberl' AND c.relname=ANY($1::text[])",[absence.tableNames])).rows[0].n,0);
     assert.equal((await client.query('SELECT count(*)::int AS n FROM core."Session" WHERE "endedAt" IS NULL')).rows[0].n,0);
     assert.equal((await client.query("SELECT count(*)::int AS n FROM core.\"SecurityTwoFactorChallenge\" WHERE purpose='LOGIN' AND status IN('PENDING','VERIFIED') AND \"consumedAt\" IS NULL")).rows[0].n,0);
    });
   }
   assert.deepEqual(await participants.completeCohorts(plan,staged),proof,'actual cohort completion retry is idempotent');assert.deepEqual(await participants.verifyCohorts(plan,staged),proof);
  });
  await t.test('actual Native receipts allow only measured absence/auth/completion deltas and never a fabricated scope',async()=>{
   for(const stage of staged){
    const name=restoreTargets.find(target=>target.key===stage.key).database;
    await use(stage.shadowDatabase,async client=>{
     await client.query('BEGIN READ ONLY');try{
      const input={client,table:'_bonni_restore.completion',columns:['op_id','receipt'],beforeRecords:operationalBefore[name],mode:'native-restored',appMigrationSha256:sha256(upgradeBytes),nativeExpected:lowerExpected[name]};
      const measured=await fingerprintVereinOperationalTable(input);assert.equal(measured.count,0);assert.equal(measured.currentCount,1);assert.equal(measured.delta.kind,'native-completion-single-append/v1');
      const columns=source.databases[name].columns.filter(column=>column.schema==='core'&&column.table==='Session').map(column=>column.name);
      const sessions=await fingerprintVereinOperationalTable({...input,table:'core.Session',columns});assert.equal(sessions.delta.kind,'native-session-close/v1');
      for(const changed of [{...lowerExpected[name],scopeReceipt:{}},{...lowerExpected[name],scopeAbsenceReceipt:{...lowerExpected[name].scopeAbsenceReceipt,nativeReceiptSha256:'0'.repeat(64)}},{...lowerExpected[name],scopeAbsenceReceipt:{...lowerExpected[name].scopeAbsenceReceipt,tableNames:lowerExpected[name].scopeAbsenceReceipt.tableNames.slice(1)}}])await assert.rejects(fingerprintVereinOperationalTable({...input,nativeExpected:changed}),denied('VEREIN_DELTA_LEGACY_ABSENCE_INVALID'));
      const {scopeAbsenceReceipt,...ordinary}=lowerExpected[name];
      await assert.rejects(fingerprintVereinOperationalTable({...input,nativeExpected:ordinary}),denied('VEREIN_DELTA_SCOPE_RECEIPT_INVALID'));
     }finally{await client.query('ROLLBACK');}
    });
   }
  });
  await t.test('receipt tampering and an unexpected restored scope cannot pass the original verifier',async()=>{
   await use(staged[1].shadowDatabase,client=>client.query('UPDATE _bonni_restore.completion SET receipt=receipt||\'{"tampered":true}\'::jsonb WHERE op_id=$1',[opId]));
   await assert.rejects(participants.verifyCohorts(plan,staged),denied('VEREIN_DOMAIN_NATIVE_RECEIPT_CHANGED'));
   await use(staged[1].shadowDatabase,client=>client.query('UPDATE _bonni_restore.completion SET receipt=$1 WHERE op_id=$2',[JSON.stringify(staged[1].receipt),opId]));
   const before=await participants.verifyCohorts(plan,staged);
   await use(staged[1].shadowDatabase,client=>client.query('CREATE VIEW stueberl."StueberlRealtimeState" AS SELECT 1 AS id'));
   await assert.rejects(participants.verifyCohorts(plan,staged),denied('VEREIN_DOMAIN_RESTORED_LEGACY_TABLE_PRESENT'));
   await use(staged[1].shadowDatabase,client=>client.query('DROP VIEW stueberl."StueberlRealtimeState"'));
   assert.deepEqual(await participants.verifyCohorts(plan,staged),before);
   await assert.rejects(rebindVereinLegacyParticipantAdmission(admission,{schema:'bonni.verein-dev43-native-roundtrip/v1',intentSha256:authorization.intentSha256,operational:Object.fromEntries(staged.map((stage,index)=>[VEREIN_OPERATIONAL_DATABASES[index],{completionReceipt:stage.receipt}]))}),denied('VEREIN_TRANSITION_NATIVE_ROUNDTRIP_REQUIRED'));
  });
  await t.test('changed owning target bytes invalidate a previously measured absence proof',async()=>{
   const marker=path.join(appRoot,'unexpected-fixture-marker');await fs.writeFile(marker,'synthetic changed owning bytes');
   try{await assert.rejects(participants.verifyCohorts(plan,staged),denied('VEREIN_DOMAIN_TARGET_APP_CHANGED'));}finally{await fs.unlink(marker);}
  });
  const beforePublish=await participants.verifyCohorts(plan,staged);await driver.publish(plan,staged);assert.equal((await driver.verify(plan,staged)).verified,true);
  assert.deepEqual(await participants.verifyCohorts(plan,staged),beforePublish,'publication verifies both new OIDs and absence again');
  await t.test('all original account/business rows, public metadata and credentials survive real rename/publication',async()=>{
   const clients=Object.fromEntries(await Promise.all(VEREIN_OPERATIONAL_DATABASES.map(async database=>[database,await connect(database)])));
   try{
    const current=await captureOperationalProbe(clients);
    for(const [index,name]of VEREIN_OPERATIONAL_DATABASES.entries()){
     const before=source.databases[name],after=current.databases[name];assert.equal(Number(after.identity.oid),staged[index].shadowOid);assert.notEqual(Number(after.identity.oid),restoreTargets[index].originalOid);assert.equal(after.runtimeCredentialFingerprint,before.runtimeCredentialFingerprint);
     for(const [table,rows]of Object.entries(before.rows))if(!table.endsWith('_mirror.batch')&&!table.endsWith('_mirror.change')&&!table.endsWith('_mirror.receipt')&&!['core.Session','core.SecurityTwoFactorChallenge'].includes(table))assert.deepEqual(after.rows[table],rows,table+' original full-row multiset');
     assert.deepEqual((await publicMetadata(clients[name])).map(table=>table.privileges),policy.publicPassthrough[name].map(table=>table.privileges));
    }
    await verifyVereinLegacyDomainPolicy(authorization,{policy,normal:clients.bonnix,reserve:clients.bonnix_redundant});
    const fresh=await driver.inspect(configured.map(target=>{const original=restoreTargets.find(value=>value.key===target.key);return{...target,dumpPath:original.dumpPath,dumpSha256:original.dumpSha256};}));
    for(const [index,target]of restoreTargets.entries())assert.match(assertVereinNativeRestoredSecurity(target,fresh[index],staged[index]),/^[a-f0-9]{64}$/);
   }finally{await Promise.allSettled(Object.values(clients).map(client=>client.end()));}
  });
  await t.test('grantor-only ACL drift is rejected even when grantee privileges are identical',async()=>{
   const clients=Object.fromEntries(await Promise.all(VEREIN_OPERATIONAL_DATABASES.map(async database=>[database,await connect(database)])));
   try{
    const before=await publicMetadata(clients.bonnix);
    await clients.bonnix.query('REVOKE SELECT ON public."InventoryRecord" FROM core_user;SET ROLE core_owner;GRANT SELECT ON public."InventoryRecord" TO core_user;RESET ROLE');
    const after=await publicMetadata(clients.bonnix);assert.deepEqual(after.map(table=>table.privileges),before.map(table=>table.privileges));
    await assert.rejects(verifyVereinLegacyDomainPolicy(authorization,{policy,normal:clients.bonnix,reserve:clients.bonnix_redundant}),denied('VEREIN_DOMAIN_PUBLIC_METADATA_CHANGED'));
    await clients.bonnix.query('SET ROLE core_owner;REVOKE SELECT ON public."InventoryRecord" FROM core_user;RESET ROLE;GRANT SELECT ON public."InventoryRecord" TO core_user');
    await verifyVereinLegacyDomainPolicy(authorization,{policy,normal:clients.bonnix,reserve:clients.bonnix_redundant});
   }finally{await Promise.allSettled(Object.values(clients).map(client=>client.end()));}
  });
  assert.equal((await inventory(appRoot)).treeSha256,targetBytes.treeSha256);
  assert.equal(VEREIN_LEGACY_NATIVE_RESTORE_ADMITTED,false,'Lower proof never admits the Root-cohort release gate');
 }finally{
  if(releaseRestore)await releaseRestore();if(releaseBackup)await releaseBackup();
  try{await fixture.close();}finally{await fs.rm(directory,{recursive:true,force:true});}
 }
});
