import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createVereinOperationalPgFixture,captureOperationalProbe,VEREIN_OPERATIONAL_DATABASES} from './fixtures/verein-operational-pg.ts';
import {VEREIN_PAIR,VEREIN_SOURCE_IMAGE,VEREIN_TRANSITION_SCHEMA,VEREIN_TRANSITION_SIGNATURE_DOMAIN,VEREIN_APP_UPGRADE_ID,transitionDigest,canonicalTransition,verifyVereinTransitionIntent} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';
import {VEREIN_CORE_OPS_DELTA,VEREIN_CORE_FUTURE_DEFAULT_DELTA,assertVereinCoreOpsSelection,compareVereinCoreFutureDefault,readVereinLegacyAbsenceCandidates,captureVereinLegacyAbsenceProof,assertVereinLegacyAbsenceProof,readVereinPublicLegacyMetadata,verifyVereinLegacyDomainPolicy,createVereinLegacyParticipantAdmission,assertVereinLegacyParticipantAdmission} from '../apps/backend/scripts/runtime/verein-dev43-domain-adapter.mjs';
import {observeVereinClone,VEREIN_CLONE_SCHEMA_PARTS} from '../apps/backend/scripts/runtime/verein-clone-observation.mjs';
import {captureVereinOperationalDeltaPolicy} from '../apps/backend/scripts/runtime/verein-operational-delta.mjs';
import {inventory,sha256} from '../apps/backend/scripts/apps/app-package.mjs';
import {readAppSchemaUpgrade} from '../apps/backend/scripts/apps/app-schema-contract.mjs';
import {upgradeAppSchema} from '../apps/backend/scripts/apps/app-schema-upgrade.mjs';
import {loadOpsMigrations,snapshotOpsMigrationPlan,applyOpsMigrationsInTransaction} from '../apps/backend/scripts/database/run-ops-migrations.mjs';

const denied=code=>error=>error?.code===code;
const quote=name=>'"'+name+'"';
// Actual fixture catalogues, not a native driver/restore receipt. The optional
// native pg_dump/pg_restore client programs are not required by these tests.
async function syntheticTargetsFromPg(clients){
 const acl=(column,kind,owner)=>`COALESCE((SELECT jsonb_agg(jsonb_build_object('granteeOid',a.grantee,'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY a.grantee,a.privilege_type,a.is_grantable) FROM aclexplode(COALESCE(${column},acldefault('${kind}',${owner}))) a),'[]'::jsonb)`;
 const targets=[];
 for(const [index,database]of VEREIN_OPERATIONAL_DATABASES.entries()){
  const client=clients[database];await client.query('BEGIN READ ONLY');
  try{
   const identity=(await client.query(`SELECT oid::integer AS "originalOid",pg_get_userbyid(datdba) AS owner,datdba::integer AS "ownerOid",${acl('datacl','d','datdba')} AS acl,datconnlimit AS "connectionLimit",(SELECT system_identifier::text FROM pg_control_system()) AS "clusterId" FROM pg_database WHERE datname=current_database()`)).rows[0];
   const security=(await client.query(`SELECT 'schema' AS kind,n.nspname AS schema,n.nspname AS name,'' AS arguments,pg_get_userbyid(n.nspowner) AS owner,${acl('n.nspacl','n','n.nspowner')} AS acl FROM pg_namespace n WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
    UNION ALL SELECT 'table',n.nspname,c.relname,'',pg_get_userbyid(c.relowner),${acl('c.relacl','r','c.relowner')} FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname NOT IN('information_schema','_bonni_restore') AND c.relkind IN('r','p','v','m')
    UNION ALL SELECT 'sequence',n.nspname,c.relname,'',pg_get_userbyid(c.relowner),${acl('c.relacl','S','c.relowner')} FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND c.relkind='S'
    UNION ALL SELECT 'column',n.nspname,c.relname,a.attname,pg_get_userbyid(c.relowner),${acl('a.attacl','r','c.relowner')} FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
    UNION ALL SELECT 'type',n.nspname,t.typname,'',pg_get_userbyid(t.typowner),${acl('t.typacl','T','t.typowner')} FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND t.typtype IN('e','d') ORDER BY kind,schema,name,arguments`)).rows;
   targets.push({...identity,key:index===0?'verein-normal':'verein-redundant',database,clusterKey:'default',domains:['core','stueberl'],bindings:['core','stueberl'].map(domain=>({domain,schema:domain,role:domain+'_user',target:index===0?'normal':'redundant'})),settings:[],security,securityHash:transitionDigest(security)});
  }finally{await client.query('ROLLBACK');}
 }
 return targets;
}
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
async function prepareFixture(fixture,{publicTables=true}={}){
 for(const clients of [fixture.sourceClients,fixture.clients])for(const client of Object.values(clients)){
  await client.query('DROP TABLE stueberl."StueberlRealtimeState",stueberl."StueberlRealtimeRestoreReceipt"; ALTER TABLE core."DomainMessage" ALTER COLUMN "updatedAt" DROP DEFAULT; ALTER TABLE core."DomainMessage" ADD COLUMN status text NOT NULL DEFAULT \'PENDING\'; CREATE TABLE core."DomainMessageAttempt"(id text PRIMARY KEY,"createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP); ALTER TABLE core."DomainMessageAttempt" OWNER TO core_owner');
  if(publicTables)await client.query('CREATE TABLE public."InventoryRecord"(key text PRIMARY KEY,value jsonb NOT NULL); CREATE TABLE public."TreeRecord"(key text PRIMARY KEY,parent text); INSERT INTO public."InventoryRecord" VALUES(\'fixture\',\'{"private":"SYNTHETIC_USER_DATA"}\'); INSERT INTO public."TreeRecord" VALUES(\'fixture\',NULL)');
 }
 return captureOperationalProbe(fixture.sourceClients);
}
async function makePolicy(source,clients){
 return{schema:'bonni.verein-legacy-domain-policy/v1',sourceCatalogueSha256:sha256(Buffer.from(JSON.stringify(source))),coreOps:VEREIN_CORE_OPS_DELTA,futureDefaults:VEREIN_CORE_FUTURE_DEFAULT_DELTA,
  publicPassthrough:{bonnix:await publicMetadata(clients.bonnix),bonnix_redundant:await publicMetadata(clients.bonnix_redundant)},newRuntimeRoles:[]};
}

/** Deliberately small synthetic owning package. No production source report,
 * production signatures, source generation or live installer is fabricated. */
async function makeTargetFixture(){
 const root=await fs.mkdtemp(path.join(tmpdir(),'verein-synthetic-target-'));
 async function write(relative,bytes){const file=path.join(root,relative);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
 const groups=[['002-purchasing.sql',5,'Purchasing'],['003-purchasing-documents.sql',9,'Document'],['004-purchasing-intake.sql',1,'Intake']];
 const names=[];
 for(const [file,count,prefix]of groups){const group=Array.from({length:count},(_,index)=>'StueberlFixture'+prefix+index);names.push(...group);await write('prisma/domains/stueberlapp/upgrades/'+file,group.map(name=>'CREATE TABLE "'+name+'" (\n id text\n);').join('\n'));}
 names.push('StueberlRealtimeState','StueberlRealtimeChange','StueberlRealtimeOutboxEvent','StueberlRealtimeRestoreReceipt');
 const tables=[...names,'ProductFixture'].map(name=>{
  const columns=name==='ProductFixture'?[{name:'id',definition:'TEXT NOT NULL',type:'text',required:true},{name:'name',definition:'TEXT NOT NULL',type:'text',required:true},{name:'quantity',definition:'INTEGER NOT NULL',type:'integer',required:true}]:[{name:'id',definition:'TEXT NOT NULL',type:'text',required:true}];
  return{name,columns,primaryKey:'PRIMARY KEY (id)',create:'CREATE TABLE '+quote(name)+' (\n'+columns.map(column=>'    '+quote(column.name)+' '+column.definition+',').join('\n')+'\n\n    CONSTRAINT '+quote(name+'_pkey')+' PRIMARY KEY ("id")\n);'};
 });
 const source='model SyntheticFixture {\n id String @id\n}\n';await write('prisma/domains/stueberlapp/fixture.prisma',source);
 const contract={version:1,domain:'stueberl',enums:[],tables,indexes:[],constraints:[]},contractBytes=JSON.stringify(contract);
 await write('database/migrations/runtime-schema.json',contractBytes);
 const plan={schema:'bonni.app-schema-upgrade/v1',moduleKey:'app.stueberlapp',domain:'stueberl',id:VEREIN_APP_UPGRADE_ID,lockId:1729616701,source:{directory:'prisma/domains/stueberlapp',sha256:sha256(JSON.stringify([['fixture.prisma',source]]))},contract:{file:'database/migrations/runtime-schema.json',sha256:sha256(contractBytes)},anchors:['ProductFixture'],bootstrap:'empty-schema',emptyForeignKeyTransitions:[],obsoleteIndexes:[]};
 const planBytes=JSON.stringify(plan);await write('database/migrations/runtime.json',planBytes);
 const sql='-- Synthetic owning restore declaration; never executed.\n';await write('database/migrations/open-tabs-restore-v1.sql',sql);
 await write('database/migrations/open-tabs-restore-v1.json',JSON.stringify({schema:'bonni.app-restore-generation/v1',moduleKey:'app.stueberlapp',domain:'stueberl',scope:'stueberl.bar.open-tabs',receiptTable:'StueberlRealtimeRestoreReceipt',sql:{file:'database/migrations/open-tabs-restore-v1.sql',sha256:sha256(sql)}}));
 return{root,appTreeSha256:(await inventory(root)).treeSha256,upgradeSha256:sha256(planBytes),names: [...names].sort(),async close(){await fs.rm(root,{recursive:true,force:true});}};
}

test('Core selection is exactly four real SQL hashes and future defaults preserve every other field',async()=>{
 const selected=await loadOpsMigrations();
 for(const expected of VEREIN_CORE_OPS_DELTA)assert.equal(selected.find(item=>item.name===expected.name)?.sha256,expected.sha256);
 for(const rule of VEREIN_CORE_FUTURE_DEFAULT_DELTA){
  const before={schema:rule.schema,table:rule.table,name:rule.name,ordinal:2,type:'timestamp(3) without time zone',required:true,identity:'',generated:'',default:rule.from};
  const after={...before,default:rule.to};assert.ok(compareVereinCoreFutureDefault(before,after));
  for(const wrong of [{...after,type:'timestamp with time zone'},{...after,required:false},{...after,ordinal:3},{...after,default:'now()'},{...after,name:'other'}])assert.equal(compareVereinCoreFutureDefault(before,wrong),null);
 }
 assert.throws(()=>assertVereinCoreOpsSelection({intent:{}}),denied('VEREIN_TRANSITION_AUTHORIZATION_REQUIRED'));
});

test('real PG18 exact public owner/ACL/definition, observed absence and authorized SQL delta',{timeout:180000},async t=>{
 const fixture=await createVereinOperationalPgFixture(),target=await makeTargetFixture();
 try{
  const source=await prepareFixture(fixture),policy=await makePolicy(source,fixture.sourceClients),authorization=authorize(source,{...target,policySha256:transitionDigest(policy)});
  const domainPolicy=await verifyVereinLegacyDomainPolicy(authorization,{policy,normal:fixture.clients.bonnix,reserve:fixture.clients.bonnix_redundant});
  await t.test('missing metadata and forged policy objects fail closed',async()=>{
   await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:source}),denied('VEREIN_DOMAIN_PUBLIC_METADATA_REQUIRED'));
   await assert.rejects(verifyVereinLegacyDomainPolicy(authorization,{}),denied('VEREIN_DOMAIN_PUBLIC_METADATA_REQUIRED'));
   await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:source,domainPolicy:{...domainPolicy}}),denied('VEREIN_DOMAIN_POLICY_REQUIRED'));
   const bad={...policy,newRuntimeRoles:['unreviewed_user']},auth=authorize(source,{...target,policySha256:transitionDigest(bad)});
   await assert.rejects(verifyVereinLegacyDomainPolicy(auth,{policy:bad,normal:fixture.clients.bonnix,reserve:fixture.clients.bonnix_redundant}),denied('VEREIN_DOMAIN_NEW_ROLE_PROOF_REQUIRED'));
  });
  await t.test('nineteen candidates become absence evidence only after a complete actual observation',async()=>{
   assert.deepEqual((await readVereinLegacyAbsenceCandidates({authorization,appRoot:target.root})).tableNames,target.names);
   const proof=await captureVereinLegacyAbsenceProof({authorization,clients:fixture.clients,sourceBaselineBytes:Buffer.from(JSON.stringify(source)),appRoot:target.root,domainPolicy});
   assert.equal(proof.sourceGeneration,'absent');assert.equal(proof.historicalGenerationCreated,false);assert.equal(assertVereinLegacyAbsenceProof(proof,authorization),proof);
   assert.throws(()=>assertVereinLegacyAbsenceProof({...proof},authorization),denied('VEREIN_DOMAIN_OBSERVED_ABSENCE_PROOF_REQUIRED'));
   assert.equal((await fixture.clients.bonnix.query('SELECT to_regclass(\'stueberl."StueberlRealtimeState"\') AS value')).rows[0].value,null);
   const targets=await syntheticTargetsFromPg(fixture.clients);
   const admission=createVereinLegacyParticipantAdmission({authorization,absenceProof:proof,domainPolicy,targets}),checked=assertVereinLegacyParticipantAdmission(admission);
   assert.equal(checked.assertTargets(targets),true);assert.equal(checked.allowsAbsentAppTarget(targets[0]),true);
   const publicObject=targets[0].security.find(item=>item.schema==='public'&&item.name==='InventoryRecord'&&item.kind==='table');assert.equal(checked.allowsPublicSecurityObject(targets[0],publicObject),true);
   assert.throws(()=>assertVereinLegacyParticipantAdmission({...admission}),denied('VEREIN_DOMAIN_PARTICIPANT_ADMISSION_REQUIRED'));
   assert.throws(()=>checked.assertTargets([{...targets[0],originalOid:targets[0].originalOid+1},targets[1]]),denied('VEREIN_DOMAIN_PARTICIPANT_TARGETS_CHANGED'));
   assert.equal(checked.allowsPublicSecurityObject(targets[0],{...publicObject,name:'Unreviewed'}),false);
  });
  await t.test('partial catalogue and altered baseline bytes cannot authorize absence',async()=>{
   await assert.rejects(captureVereinLegacyAbsenceProof({authorization,clients:fixture.clients,sourceBaselineBytes:Buffer.from('{}'),appRoot:target.root,domainPolicy}),denied('VEREIN_DOMAIN_SOURCE_BASELINE_CHANGED'));
   const partial=structuredClone(source);
   for(const name of VEREIN_OPERATIONAL_DATABASES){const db=partial.databases[name];db.tables=db.tables.filter(table=>!(table.schema==='stueberl'&&table.name==='ProductFixture'));db.columns=db.columns.filter(column=>!(column.schema==='stueberl'&&column.table==='ProductFixture'));for(const key of ['indexes','constraints','triggers'])db[key]=db[key].filter(item=>!(item.schema==='stueberl'&&item.table==='ProductFixture'));delete db.rows['stueberl.ProductFixture'];}
   const p={...policy,sourceCatalogueSha256:sha256(Buffer.from(JSON.stringify(partial)))},auth=authorize(partial,{...target,policySha256:transitionDigest(p)}),token=await verifyVereinLegacyDomainPolicy(auth,{policy:p,normal:fixture.clients.bonnix,reserve:fixture.clients.bonnix_redundant});
   await assert.rejects(captureVereinLegacyAbsenceProof({authorization:auth,clients:fixture.clients,sourceBaselineBytes:Buffer.from(JSON.stringify(partial)),appRoot:target.root,domainPolicy:token}),denied('VEREIN_DOMAIN_SOURCE_CATALOGUE_INCOMPLETE_OR_CHANGED'));
  });
  for(const [label,sql,undo]of [
   ['ACL','GRANT SELECT ON public."InventoryRecord" TO PUBLIC','REVOKE SELECT ON public."InventoryRecord" FROM PUBLIC'],
   ['owner','ALTER TABLE public."TreeRecord" OWNER TO core_owner','ALTER TABLE public."TreeRecord" OWNER TO bonnix'],
   ['definition','ALTER TABLE public."TreeRecord" ADD COLUMN drift integer','ALTER TABLE public."TreeRecord" DROP COLUMN drift'],
  ])await t.test('public '+label+' drift is rejected inside the actual observer snapshot',async()=>{
   await fixture.clients.bonnix_redundant.query(sql);
   try{await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:source,domainPolicy}),denied('VEREIN_DOMAIN_PUBLIC_METADATA_CHANGED'));}
   finally{await fixture.clients.bonnix_redundant.query(undo);}
  });
  await t.test('actual original four-SQL runner changes only approved future defaults and is idempotent',async()=>{
   // Reset only synthetic objects after deliberate owner/ACL/DDL corruption;
   // independently capture a fresh complete baseline before the real runner.
   for(const clients of [fixture.sourceClients,fixture.clients])for(const client of Object.values(clients))await client.query('DROP TABLE public."InventoryRecord",public."TreeRecord"; CREATE TABLE public."InventoryRecord"(key text PRIMARY KEY,value jsonb NOT NULL); CREATE TABLE public."TreeRecord"(key text PRIMARY KEY,parent text); INSERT INTO public."InventoryRecord" VALUES(\'fixture\',\'{"private":"SYNTHETIC_USER_DATA"}\'); INSERT INTO public."TreeRecord" VALUES(\'fixture\',NULL)');
   const all=await loadOpsMigrations(),fresh=await captureOperationalProbe(fixture.sourceClients),p=await makePolicy(fresh,fixture.sourceClients),auth=authorize(fresh,{...target,policySha256:transitionDigest(p),history:all});
   const token=await verifyVereinLegacyDomainPolicy(auth,{policy:p,normal:fixture.clients.bonnix,reserve:fixture.clients.bonnix_redundant});
   const delta=await captureVereinOperationalDeltaPolicy({authorization:auth,clients:fixture.clients,sourceBaseline:fresh,domainPolicy:token});
   const ops=snapshotOpsMigrationPlan({historyInventory:all,applyMigrations:all.filter(item=>VEREIN_CORE_OPS_DELTA.some(entry=>entry.name===item.name))});assertVereinCoreOpsSelection(auth,ops);
   const migration=await readAppSchemaUpgrade(target.root,'app.stueberlapp',{mode:'scoped-v1',domain:'stueberl',schemaUpgrade:{schema:'bonni.app-schema-upgrade/v1',file:'database/migrations/runtime.json',sha256:target.upgradeSha256}});
   for(const name of VEREIN_OPERATIONAL_DATABASES){
    const client=fixture.clients[name];await client.query('BEGIN');
    try{assert.deepEqual(await applyOpsMigrationsInTransaction({client,target:{database:name},...ops,logger:{info(){}}}),{applied:4,skipped:0});await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}
    assert.equal((await upgradeAppSchema(client,migration)).applied,true);
    await client.query('BEGIN');try{assert.deepEqual(await applyOpsMigrationsInTransaction({client,target:{database:name},...ops,logger:{info(){}}}),{applied:0,skipped:4});await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}
    assert.deepEqual(await upgradeAppSchema(client,migration),{applied:false,reason:'already-applied'});
    const names=(await client.query('SELECT name FROM bonni_ops."_BonniOpsMigration" ORDER BY name')).rows.map(row=>row.name);assert.deepEqual(names,VEREIN_CORE_OPS_DELTA.map(item=>item.name));
   }
   await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:fresh,domainPolicy:token}),denied('VEREIN_CLONE_ORIGINAL_COLUMN_CHANGED'));
   const result=await observeVereinClone({clients:fixture.clients,sourceBaseline:fresh,domainPolicy:token,deltaPolicy:delta});
   assert.equal(result.databases.bonnix.originalRowsSha256,transitionDigest(fresh.databases.bonnix.rows));assert.match(result.databases.bonnix.operationalDeltaSha256,/^[a-f0-9]{64}$/);
   assert.equal(JSON.stringify(result).includes('SYNTHETIC_USER_DATA'),false);
   await fixture.clients.bonnix_redundant.query('UPDATE core."BusinessFixture" SET value=\'changed\'');
   await assert.rejects(observeVereinClone({clients:fixture.clients,sourceBaseline:fresh,domainPolicy:token,deltaPolicy:delta}),denied('VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'));
  });
 }finally{try{await target.close();}finally{await fixture.close();}}
});
