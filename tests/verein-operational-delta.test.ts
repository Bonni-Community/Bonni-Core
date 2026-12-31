import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import type pg from 'pg';
import {createVereinOperationalPgFixture,VEREIN_OPERATIONAL_DATABASES,OPERATION_ID,PLAN_SHA256,SOURCE_STREAM_ID,TARGET_STREAM_ID,UPGRADE_SHA256} from './fixtures/verein-operational-pg.js';
import {captureVereinOperationalRows,fingerprintVereinOperationalTable,captureVereinOperationalDeltaPolicy,bindVereinNativeOperationalDelta,type VereinNativeOperationalExpectation,type VereinOperationalRows} from '../apps/backend/scripts/runtime/verein-operational-delta.mjs';
import {observeVereinClone,VEREIN_CLONE_SCHEMA_PARTS} from '../apps/backend/scripts/runtime/verein-clone-observation.mjs';
import {VEREIN_APP_UPGRADE_ID,VEREIN_PAIR,VEREIN_SOURCE_IMAGE,VEREIN_TRANSITION_SCHEMA,VEREIN_TRANSITION_SIGNATURE_DOMAIN,canonicalTransition,transitionDigest,verifyVereinTransitionIntent,type VereinTransitionIntent} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';

const denied=(code:string)=>(error:unknown)=>error instanceof Error&&(error as Error&{code?:string}).code===code;
function authorization(source:any){
 const now=new Date(),hash='c'.repeat(64),schema=(value:any)=>transitionDigest(Object.fromEntries(VEREIN_CLONE_SCHEMA_PARTS.map(key=>[key,value[key]])));
 const intent:VereinTransitionIntent={schema:VEREIN_TRANSITION_SCHEMA,operationId:'00000000-0000-4000-8000-000000000001',environment:'verein',issuedAt:new Date(now.getTime()-1000).toISOString(),expiresAt:new Date(now.getTime()+600000).toISOString(),transition:{...VEREIN_PAIR},
  sourceEvidence:{kind:'legacy-digest-operator-attested/v1',coreImageId:VEREIN_SOURCE_IMAGE,coreRuntimeManifestSha256:hash,appSourceManifestSha256:hash,registryManifestSha256:hash,snapshotManifestSha256:hash,databaseCatalogueSha256:hash,fileInventorySha256:hash,routingSha256:hash,runtimeCredentialFingerprint:source.databases.bonnix.runtimeCredentialFingerprint,previousReceiptSha256:null,
   databases:VEREIN_OPERATIONAL_DATABASES.map(name=>({name,oid:Number(source.databases[name].identity.oid),clusterId:source.databases[name].identity.clusterId,schemaInventorySha256:schema(source.databases[name]),originalRowsSha256:transitionDigest(source.databases[name].rows)}))},
  targetEvidence:{coreImageId:'sha256:'+hash,coreIntegritySha256:hash,coreProgramSha256:hash,coreKeyId:'fixture-core',appArchiveSha256:hash,appTreeSha256:hash,appEnvelopeSha256:hash,appReleaseKeyId:'fixture-release',appKeyId:'fixture-app',releaseSequence:50},
  migration:{historyInventory:[{name:'20261230-fixture.sql',sha256:hash}],applyMigrations:[],sourceOpsLedgerSha256:hash,appUpgradePlanSha256:UPGRADE_SHA256,sourceSchemaSha256:hash,targetSchemaSha256:hash,mirrorPolicySha256:hash,cohortProfileSha256:hash,userFileProfileSha256:hash,supervisorPlanSha256:hash,legacyDomainPolicySha256:hash,codeSha256:hash},
  rehearsalPolicy:{requireSuccessfulRehearsal:true,requireRestoreRoundTrip:true,requireOriginalRowsPreserved:true,requireCredentialsPreserved:true}};
 const key=generateKeyPairSync('ed25519'),envelope={signed:intent,signature:{scope:'RELEASE',keyId:'fixture-release',signature:sign(null,Buffer.from(VEREIN_TRANSITION_SIGNATURE_DOMAIN+canonicalTransition(intent)),key.privateKey).toString('base64')}};
 return verifyVereinTransitionIntent(envelope,{trustedKeys:new Map([['fixture-release',{publicKey:key.publicKey,scopes:['RELEASE']}]])});
}
const clock=async(client:pg.Client)=>(await client.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS value")).rows[0].value as string;
async function nativeFixture(clients:{bonnix:pg.Client;bonnix_redundant:pg.Client},sourceRevision='7'){
 const fromUtc=await clock(clients.bonnix),at=(await clients.bonnix.query("SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS value")).rows[0].value as string;
 const normalOid=(await clients.bonnix.query('SELECT oid::text FROM pg_database WHERE datname=current_database()')).rows[0].oid as string;
 const scopeReceipt={operationId:OPERATION_ID,planSha256:PLAN_SHA256,scope:'stueberl.bar.open-tabs',targetDatabaseOid:normalOid,sourceStreamId:SOURCE_STREAM_ID,sourceRevision,targetStreamId:TARGET_STREAM_ID,targetRevision:'0',completedAt:at};
 const output={} as Record<'bonnix'|'bonnix_redundant',VereinNativeOperationalExpectation>;
 for(const [index,name]of VEREIN_OPERATIONAL_DATABASES.entries()){
  const client=clients[name],oid=(await client.query('SELECT oid::text FROM pg_database WHERE datname=current_database()')).rows[0].oid;
  const completionReceipt={fixtureOnly:true,opId:OPERATION_ID,planHash:PLAN_SHA256,shadowOid:oid};
  await client.query('BEGIN');
  try{
   await client.query('UPDATE core."Session" SET "endedAt"=$1::timestamp WHERE "endedAt" IS NULL',[at]);
   await client.query('UPDATE core."SecurityTwoFactorChallenge" SET status=\'CANCELLED\',"consumedAt"=$1::timestamp,"updatedAt"=$1::timestamp WHERE purpose=\'LOGIN\' AND status IN(\'PENDING\',\'VERIFIED\') AND "consumedAt" IS NULL',[at]);
   await client.query('UPDATE stueberl."StueberlRealtimeState" SET "streamId"=$1,revision=0,"updatedAt"=$2::timestamp WHERE scope=\'stueberl.bar.open-tabs\'',[TARGET_STREAM_ID,at]);
   await client.query('INSERT INTO stueberl."StueberlRealtimeRestoreReceipt" VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamp)',Object.values(scopeReceipt));
   await client.query('INSERT INTO _bonni_restore.completion VALUES($1,$2)',[OPERATION_ID,JSON.stringify(completionReceipt)]);
   if(index===1)for(const domain of ['core','stueberl'])await client.query(`INSERT INTO ${domain}_mirror.receipt(id) VALUES($1)`,[domain==='core'?'55555555-5555-4555-8555-555555555555':'66666666-6666-4666-8666-666666666666']);
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
  output[name]={operationId:OPERATION_ID,planSha256:PLAN_SHA256,fromUtc,toUtc:fromUtc,scopeReceipt,completionReceipt,
   mirrorAcknowledged:index===0?{core:[],stueberl:[]}:{core:['55555555-5555-4555-8555-555555555555'],stueberl:['66666666-6666-4666-8666-666666666666']}};
 }
 const toUtc=await clock(clients.bonnix);for(const value of Object.values(output))value.toUtc=toUtc;return output;
}

test('real PG18 exact migration append policy preserves old rows and rejects broader changes',{timeout:180000},async t=>{
 const fixture=await createVereinOperationalPgFixture();
 try{
  const auth=authorization(fixture.sourceBaseline);
  async function policy(){return await captureVereinOperationalDeltaPolicy({authorization:auth,clients:fixture.clients,sourceBaseline:fixture.sourceBaseline});}
  async function append(){for(const client of Object.values(fixture.clients))await client.query('INSERT INTO stueberl."_BonniRuntimeMigration"(id,sha256) VALUES($1,$2)',[VEREIN_APP_UPGRADE_ID,UPGRADE_SHA256]);}
  await t.test('one exact append is separately recorded and raw current digest remains truthful',async()=>{
   const token=await policy();await append();
   await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:fixture.sourceBaseline}),denied('VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'));
   const observed=await observeVereinClone({clients:fixture.clients,sourceBaseline:fixture.sourceBaseline,deltaPolicy:token});
   for(const name of VEREIN_OPERATIONAL_DATABASES){const actual=observed.databases[name];assert.equal(actual.originalRowsSha256,transitionDigest(fixture.sourceBaseline.databases[name].rows));assert.notEqual(actual.currentOriginalRowsSha256,actual.originalRowsSha256);assert.match(actual.operationalDeltaSha256!,/^[a-f0-9]{64}$/);assert.equal(actual.originalRowsComparison,'normalized-exact-authorized-delta/v1');}
   await assert.rejects(bindVereinNativeOperationalDelta(token,{ok:true}),denied('VEREIN_TRANSITION_NATIVE_ROUNDTRIP_REQUIRED'));
   await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:fixture.sourceBaseline,deltaPolicy:{...token}}),denied('VEREIN_DELTA_POLICY_REQUIRED'));
  });
  await t.test('native policy cannot replace a policy while its real observation is awaiting SQL',async()=>{
   await fixture.resetClone();const token=await policy();await append();
   let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
   const client=fixture.clients.bonnix;
   const paused={getTransactionStatus:()=>client.getTransactionStatus(),query:async(sql:string,parameters?:unknown[])=>{if(sql.startsWith('BEGIN ')){entered();await gate;}return client.query(sql,parameters);}};
   const pending=observeVereinClone({clients:{bonnix:paused as never,bonnix_redundant:fixture.clients.bonnix_redundant},sourceBaseline:fixture.sourceBaseline,deltaPolicy:token});
   await started;
   try{await assert.rejects(bindVereinNativeOperationalDelta(token,{ok:true}),denied('VEREIN_DELTA_POLICY_BUSY'));}
   finally{release();}
   await pending;
   await assert.rejects(bindVereinNativeOperationalDelta(token,{ok:true}),denied('VEREIN_TRANSITION_NATIVE_ROUNDTRIP_REQUIRED'));
  });
  for(const [name,sql,code]of [
   ['wrong new ledger hash',`UPDATE stueberl."_BonniRuntimeMigration" SET sha256='wrong' WHERE id='${VEREIN_APP_UPGRADE_ID}'`,'VEREIN_DELTA_APP_LEDGER_INVALID'],
   ['changed historical ledger row',`UPDATE stueberl."_BonniRuntimeMigration" SET sha256='wrong' WHERE id='20261211-stueberl-x-v1'`,'VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'],
   ['extra unplanned ledger row',`INSERT INTO stueberl."_BonniRuntimeMigration"(id,sha256) VALUES('unplanned','wrong')`,'VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'],
   ['changed business row',`UPDATE core."BusinessFixture" SET value='changed'`,'VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'],
   ['changed registry manifest',`UPDATE core."InstalledModule" SET "manifestJson"='{}'`,'VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'],
   ['unapproved Core default',`ALTER TABLE core."DomainMessage" ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,'VEREIN_CLONE_ORIGINAL_COLUMN_CHANGED'],
  ] as const)await t.test(name,async()=>{await fixture.resetClone();const token=await policy();await append();await fixture.clients.bonnix.query(sql);await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:fixture.sourceBaseline,deltaPolicy:token}),denied(code));});
 }finally{await fixture.close();}
});

test('real PG18 lower restore SQL checks only exact operational fields; it issues no native authority',{timeout:180000},async t=>{
 const fixture=await createVereinOperationalPgFixture();
 try{
  let records={} as Record<'bonnix'|'bonnix_redundant',VereinOperationalRows>,expected={} as Record<'bonnix'|'bonnix_redundant',VereinNativeOperationalExpectation>;
  async function prepare(){await fixture.resetClone();for(const name of VEREIN_OPERATIONAL_DATABASES)records[name]=await captureVereinOperationalRows(fixture.clients[name]);expected=await nativeFixture(fixture.clients);}
  async function measure(table:string,name:'bonnix'|'bonnix_redundant'='bonnix'){
   const columns=fixture.sourceBaseline.databases[name].rows[table].columns as string[];
   return await fingerprintVereinOperationalTable({client:fixture.clients[name],table,columns,beforeRecords:records[name],mode:'native-restored',appMigrationSha256:UPGRADE_SHA256,nativeExpected:expected[name]});
  }
  await t.test('all approved exact projections reproduce the original fingerprint without exposing secrets',async()=>{
   await prepare();assert.equal(JSON.stringify(records).includes('PRIVATE_FIXTURE'),false);assert.equal(JSON.stringify(records).includes('session-open-a'),false);
   for(const name of VEREIN_OPERATIONAL_DATABASES)for(const table of ['core.Session','core.SecurityTwoFactorChallenge','stueberl.StueberlRealtimeState','stueberl.StueberlRealtimeRestoreReceipt','_bonni_restore.completion','core_mirror.receipt','stueberl_mirror.receipt']){
    const actual=await measure(table,name);assert.ok(actual);const before=fixture.sourceBaseline.databases[name].rows[table];assert.equal(actual.count,before.count,table);assert.equal(actual.sha256,before.sha256,table);
   }
  });
  for(const [name,table,sql,code]of [
   ['session remains open','core.Session',`UPDATE core."Session" SET "endedAt"=NULL WHERE id='session-open-a'`,'VEREIN_DELTA_AUTH_TRANSITION_INVALID'],
   ['wrong challenge status','core.SecurityTwoFactorChallenge',`UPDATE core."SecurityTwoFactorChallenge" SET status='CONSUMED' WHERE id='challenge-login-pending'`,'VEREIN_DELTA_AUTH_TRANSITION_INVALID'],
   ['mismatched challenge times','core.SecurityTwoFactorChallenge',`UPDATE core."SecurityTwoFactorChallenge" SET "updatedAt"='2020-01-01' WHERE id='challenge-login-pending'`,'VEREIN_DELTA_AUTH_TRANSITION_INVALID'],
   ['wrong open-tabs stream','stueberl.StueberlRealtimeState',`UPDATE stueberl."StueberlRealtimeState" SET "streamId"='77777777-7777-4777-8777-777777777777' WHERE scope='stueberl.bar.open-tabs'`,'VEREIN_DELTA_SCOPE_TRANSITION_INVALID'],
   ['wrong scope receipt plan','stueberl.StueberlRealtimeRestoreReceipt',`UPDATE stueberl."StueberlRealtimeRestoreReceipt" SET "planSha256"='wrong'`,'VEREIN_DELTA_SCOPE_RECEIPT_INVALID'],
   ['wrong completion receipt','_bonni_restore.completion',`UPDATE _bonni_restore.completion SET receipt='{}'`,'VEREIN_DELTA_COMPLETION_RECEIPT_INVALID'],
  ] as const)await t.test(name,async()=>{await prepare();await fixture.clients.bonnix.query(sql);await assert.rejects(measure(table),denied(code));});
  for(const [name,table,sql]of [
   ['session token changes','core.Session',`UPDATE core."Session" SET "tokenHash"='changed' WHERE id='session-open-a'`],
   ['already ended session changes','core.Session',`UPDATE core."Session" SET "endedAt"='2020-01-01' WHERE id='session-closed'`],
   ['non-LOGIN challenge changes','core.SecurityTwoFactorChallenge',`UPDATE core."SecurityTwoFactorChallenge" SET status='CANCELLED' WHERE id='challenge-settings'`],
   ['eligible challenge attempts change','core.SecurityTwoFactorChallenge',`UPDATE core."SecurityTwoFactorChallenge" SET attempts=99 WHERE id='challenge-login-pending'`],
   ['unrelated scope changes','stueberl.StueberlRealtimeState',`UPDATE stueberl."StueberlRealtimeState" SET revision=88 WHERE scope='stueberl.unrelated-scope'`],
   ['extra receipt remains visible','stueberl.StueberlRealtimeRestoreReceipt',`INSERT INTO stueberl."StueberlRealtimeRestoreReceipt" SELECT '88888888-8888-4888-8888-888888888888',"planSha256",scope,"targetDatabaseOid","sourceStreamId","sourceRevision",'99999999-9999-4999-8999-999999999999',"targetRevision","completedAt" FROM stueberl."StueberlRealtimeRestoreReceipt"`],
  ] as const)await t.test(name,async()=>{await prepare();await fixture.clients.bonnix.query(sql);const actual=await measure(table);assert.ok(actual);assert.notEqual(actual.sha256,fixture.sourceBaseline.databases.bonnix.rows[table].sha256);});
  await t.test('extra Mirror acknowledgement remains visible in the original projection',async()=>{
   await prepare();await fixture.clients.bonnix_redundant.query("INSERT INTO core_mirror.receipt(id) VALUES('77777777-7777-4777-8777-777777777777')");
   const actual=await measure('core_mirror.receipt','bonnix_redundant');assert.ok(actual);assert.notEqual(actual.sha256,fixture.sourceBaseline.databases.bonnix_redundant.rows['core_mirror.receipt'].sha256);
  });
  await t.test('bigint source revision is normalized byte exactly without JavaScript number coercion',async()=>{
   await fixture.resetClone();const revision='9007199254740993';
   for(const name of VEREIN_OPERATIONAL_DATABASES){await fixture.clients[name].query('UPDATE stueberl."StueberlRealtimeState" SET revision=$1 WHERE scope=\'stueberl.bar.open-tabs\'',[revision]);records[name]=await captureVereinOperationalRows(fixture.clients[name]);}
   const before=(await fixture.clients.bonnix.query(`SELECT encode(sha256(convert_to(string_agg(payload,E'\\n' ORDER BY payload),'UTF8')),'hex') AS sha256 FROM(SELECT to_jsonb(original_columns)::text AS payload FROM(SELECT scope,"streamId",revision,"updatedAt" FROM stueberl."StueberlRealtimeState") original_columns) rows`)).rows[0].sha256;
   expected=await nativeFixture(fixture.clients,revision);const actual=await measure('stueberl.StueberlRealtimeState');assert.ok(actual);assert.equal(actual.sha256,before);assert.match(records.bonnix.realtime[0]!.sourceMutableText,/9007199254740993/);
  });
  await t.test('old pending Mirror work receives no operational exemption',async()=>{
   await prepare();const before={...records.bonnix,emptyPendingMirrors:false};
   await assert.rejects(fingerprintVereinOperationalTable({client:fixture.clients.bonnix,table:'core.Session',columns:fixture.sourceBaseline.databases.bonnix.rows['core.Session'].columns,beforeRecords:before,mode:'native-restored',appMigrationSha256:UPGRADE_SHA256,nativeExpected:expected.bonnix}),denied('VEREIN_DELTA_OLD_MIRROR_BATCHES_REQUIRE_REVIEW'));
  });
 }finally{await fixture.close();}
});
