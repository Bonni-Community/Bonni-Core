import path from 'node:path';
import {assertVerifiedVereinTransition,canonicalTransition,transitionDigest,VEREIN_APP_UPGRADE_ID} from './verein-dev43-transition-contract.mjs';
import {inventory,readFile,sha256} from '../apps/app-package.mjs';
import {readAppSchemaUpgrade} from '../apps/app-schema-contract.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
const freeze=value=>{if(value&&typeof value==='object'){for(const item of Object.values(value))freeze(item);Object.freeze(value);}return value;};
const DATABASES=Object.freeze(['bonnix','bonnix_redundant']);
const absenceProofs=new WeakMap();
const domainPolicies=new WeakMap(),readingClients=new WeakSet();
const participantAdmissions=new WeakMap();
export const VEREIN_CORE_OPS_DELTA=freeze([
 {name:'20261223-background-pdf-tasks.sql',sha256:'8adaa476ec405b2a585169cc62b42c6357f3a70e30418ceea1e8613161a8c336'},
 {name:'20261224-core-finance-outbox.sql',sha256:'10e4bd75f8442cf7b84d71883b2887fa458d4e8c14d01606169143eb32f4b640'},
 {name:'20261224-core-pdf-outbox.sql',sha256:'2ed8be65eedc311118d3a5566334fef0ff50dad343e7857a0c52d9adc61b7cad'},
 {name:'20261224-registered-pdf-workflows.sql',sha256:'c7daa8084d7cce6d87c1e4372c790a258f90db848a439c42be2b5ec70cb235df'},
 {name:'20261231-core-finance-purchasing-policy.sql',sha256:'69b14f4e3205542ed0d48b8d871df663f8ffffef0f275a3166fe5961eef113e1'},
]);
const UTC_DEFAULT="(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text)";
export const VEREIN_CORE_FUTURE_DEFAULT_DELTA=freeze([
 {schema:'core',table:'DomainMessage',name:'createdAt',from:'CURRENT_TIMESTAMP',to:UTC_DEFAULT},
 {schema:'core',table:'DomainMessage',name:'updatedAt',from:null,to:UTC_DEFAULT},
 {schema:'core',table:'DomainMessageAttempt',name:'createdAt',from:'CURRENT_TIMESTAMP',to:UTC_DEFAULT},
]);

/** Fixed selected delta only. Historical inventory remains evidence, never
 * an instruction to append old SQL names to the execution ledger. */
export function assertVereinCoreOpsSelection(authorization,opsPlan){
 const {intent}=assertVerifiedVereinTransition(authorization);
 const selected=intent.migration.applyMigrations;
 if(canonicalTransition(selected)!==canonicalTransition(VEREIN_CORE_OPS_DELTA.map(item=>item.name)))fail('VEREIN_DOMAIN_CORE_OPS_SELECTION_INVALID');
 const history=intent.migration.historyInventory;
 if(VEREIN_CORE_OPS_DELTA.some(item=>history.filter(entry=>entry.name===item.name&&entry.sha256===item.sha256).length!==1))fail('VEREIN_DOMAIN_CORE_OPS_HASH_INVALID');
 if(opsPlan){
  if(!Array.isArray(opsPlan.historyInventory)||!Array.isArray(opsPlan.applyMigrations))fail('VEREIN_DOMAIN_CORE_OPS_PLAN_CHANGED');
  if(canonicalTransition(opsPlan.historyInventory.map(({name,sha256:hash})=>({name,sha256:hash})))!==canonicalTransition(history)
   ||canonicalTransition(opsPlan.applyMigrations.map(item=>typeof item==='string'?item:item.name))!==canonicalTransition(selected)
   ||opsPlan.applyMigrations.some(item=>typeof item!=='string'&&(VEREIN_CORE_OPS_DELTA.find(entry=>entry.name===item.name)?.sha256!==item.sha256
    ||item.sourceSql!==undefined&&sha256(item.sourceSql)!==item.sha256)))fail('VEREIN_DOMAIN_CORE_OPS_PLAN_CHANGED');
 }
 return VEREIN_CORE_OPS_DELTA;
}

/** Lower comparison, without execution or authorization. Every source field
 * except the one approved future default must remain exactly equal. */
export function compareVereinCoreFutureDefault(before,current){
 if(!before||!current||before.type!=='timestamp(3) without time zone'||current.type!==before.type)return null;
 const rule=VEREIN_CORE_FUTURE_DEFAULT_DELTA.find(item=>item.schema===before.schema&&item.table===before.table&&item.name===before.name);
 if(!rule||before.default!==rule.from||current.default!==rule.to
  ||canonicalTransition({...current,default:before.default})!==canonicalTransition(before))return null;
 return freeze({kind:'core-future-default-only/v1',schema:rule.schema,table:rule.table,column:rule.name,from:rule.from,to:rule.to});
}

/** Observes the selected ledger only; execution authority and replay evidence
 * must still come from the original Core migration runner. No marker is made. */
export async function observeVereinCoreOpsLedger({authorization,client,sourceCatalogue,capturedAt}){
 assertVereinCoreOpsSelection(authorization);
 if(!sourceCatalogue?.tables||sourceCatalogue.tables.some(table=>table.schema==='bonni_ops'&&table.name==='_BonniOpsMigration'))fail('VEREIN_DOMAIN_SOURCE_OPS_LEDGER_REQUIRES_REVIEW');
 let rows;try{rows=(await client.query('SELECT name,sha256,"appliedAt">=$1::timestamptz AND "appliedAt"<=clock_timestamp() AS valid FROM bonni_ops."_BonniOpsMigration" ORDER BY name',[capturedAt])).rows;}
 catch{fail('VEREIN_DOMAIN_CORE_OPS_LEDGER_REQUIRED');}
 if(rows.length!==VEREIN_CORE_OPS_DELTA.length||rows.some((row,index)=>row.name!==VEREIN_CORE_OPS_DELTA[index].name||row.sha256!==VEREIN_CORE_OPS_DELTA[index].sha256||row.valid!==true))fail('VEREIN_DOMAIN_CORE_OPS_LEDGER_CHANGED');
 return freeze({kind:'new-core-ops-ledger-exact-five/v1',inventory:VEREIN_CORE_OPS_DELTA,observedRows:5,sqlExecutionProvenByThisObservation:false});
}

/** Candidates come from the exact authorized target App bytes. This says
 * nothing about their presence in the legacy source until a real observation. */
export async function readVereinLegacyAbsenceCandidates({authorization,appRoot}){
 const {intent}=assertVerifiedVereinTransition(authorization);
 const before=await inventory(appRoot);
 if(before.treeSha256!==intent.targetEvidence.appTreeSha256)fail('VEREIN_DOMAIN_TARGET_APP_CHANGED');
 const planFile='database/migrations/runtime.json',planBytes=await readFile(path.join(appRoot,planFile));
 if(sha256(planBytes)!==intent.migration.appUpgradePlanSha256)fail('VEREIN_DOMAIN_APP_UPGRADE_CHANGED');
 const migration=await readAppSchemaUpgrade(appRoot,'app.stueberlapp',{mode:'scoped-v1',domain:'stueberl',schemaUpgrade:{schema:'bonni.app-schema-upgrade/v1',file:planFile,sha256:sha256(planBytes)}});
 if(migration?.id!==VEREIN_APP_UPGRADE_ID)fail('VEREIN_DOMAIN_APP_UPGRADE_CHANGED');
 const names=[];
 for(const [file,count]of [['002-purchasing.sql',5],['003-purchasing-documents.sql',9],['004-purchasing-intake.sql',1]]){
  const sql=(await readFile(path.join(appRoot,migration.plan.source.directory,'upgrades',file))).toString('utf8');
  const created=[...sql.matchAll(/^CREATE TABLE "(Stueberl[A-Za-z0-9_]+)" \(/gm)].map(match=>match[1]);
  if(created.length!==count)fail('VEREIN_DOMAIN_ABSENCE_CANDIDATES_INVALID');names.push(...created);
 }
 const restore=JSON.parse((await readFile(path.join(appRoot,'database/migrations/open-tabs-restore-v1.json'))).toString('utf8'));
 if(restore.schema!=='bonni.app-restore-generation/v1'||restore.moduleKey!=='app.stueberlapp'||restore.domain!=='stueberl'
  ||restore.scope!=='stueberl.bar.open-tabs'||restore.receiptTable!=='StueberlRealtimeRestoreReceipt'
  ||restore.sql?.file!=='database/migrations/open-tabs-restore-v1.sql'
  ||sha256(await readFile(path.join(appRoot,restore.sql.file)))!==restore.sql.sha256)fail('VEREIN_DOMAIN_RESTORE_CONTRACT_CHANGED');
 names.push(...migration.contract.tables.map(table=>table.name).filter(name=>/^StueberlRealtime(?:State|Change|OutboxEvent|RestoreReceipt)$/.test(name)));
 const sorted=[...new Set(names)].sort();
 if(sorted.length!==19||names.length!==19||sorted.some(name=>!migration.contract.tables.some(table=>table.name===name)))fail('VEREIN_DOMAIN_ABSENCE_CANDIDATES_INVALID');
 if((await inventory(appRoot)).treeSha256!==before.treeSha256)fail('VEREIN_DOMAIN_TARGET_APP_CHANGED');
 return freeze({schema:'bonni.verein-legacy-absence-candidates/v1',appTreeSha256:before.treeSha256,appUpgradePlanSha256:migration.sha256,tableNames:sorted});
}

/** Issues a process-local observation proof only after reading an actual
 * separate clone. It creates no row, historical generation or restore receipt.
 * Exact current catalogue equality rejects an incomplete/partial baseline. */
export async function captureVereinLegacyAbsenceProof({authorization,clients,sourceBaselineBytes,appRoot,domainPolicy}){
 const verified=assertVerifiedVereinTransition(authorization),{intent}=verified;
 if(!Buffer.isBuffer(sourceBaselineBytes)||sourceBaselineBytes.length<2||sourceBaselineBytes.length>32*1024*1024
  ||sha256(sourceBaselineBytes)!==intent.sourceEvidence.databaseCatalogueSha256)fail('VEREIN_DOMAIN_SOURCE_BASELINE_CHANGED');
 let source;try{source=JSON.parse(sourceBaselineBytes.toString('utf8'));}catch{fail('VEREIN_DOMAIN_SOURCE_BASELINE_CHANGED');}
 const candidates=await readVereinLegacyAbsenceCandidates({authorization,appRoot});
 const {observeVereinClone}=await import('./verein-clone-observation.mjs');
 const observed=await observeVereinClone({clients,sourceBaseline:source,domainPolicy});
 for(const[index,name]of DATABASES.entries()){
  const current=observed.databases[name],expected=intent.sourceEvidence.databases[index];
  if(current.baselineSchemaSha256!==expected.schemaInventorySha256||current.currentSchemaSha256!==expected.schemaInventorySha256
   ||current.originalRowsSha256!==expected.originalRowsSha256||current.runtimeCredentialFingerprint!==intent.sourceEvidence.runtimeCredentialFingerprint)fail('VEREIN_DOMAIN_SOURCE_CATALOGUE_INCOMPLETE_OR_CHANGED');
  if(candidates.tableNames.some(table=>source.databases[name].tables.some(entry=>entry.schema==='stueberl'&&entry.name===table)))fail('VEREIN_DOMAIN_LEGACY_TABLE_ALREADY_PRESENT');
 }
 const proof=freeze({schema:'bonni.verein-observed-legacy-absence/v1',intentSha256:verified.intentSha256,
  sourceCatalogueSha256:intent.sourceEvidence.databaseCatalogueSha256,appTreeSha256:candidates.appTreeSha256,
  tableNames:candidates.tableNames,sourceGeneration:'absent',historicalGenerationCreated:false,observationSha256:transitionDigest(observed)});
 absenceProofs.set(proof,{authorization:verified,databases:observed.databases});return proof;
}
export function assertVereinLegacyAbsenceProof(proof,authorization){
 const state=absenceProofs.get(proof),verified=assertVerifiedVereinTransition(authorization);
 if(!state||state.authorization.intentSha256!==verified.intentSha256)fail('VEREIN_DOMAIN_OBSERVED_ABSENCE_PROOF_REQUIRED');
 return proof;
}

const PUBLIC_NAMES=Object.freeze(['InventoryRecord','TreeRecord']);
const PUBLIC_METADATA_FIELDS=Object.freeze(['schema','name','kind','owner','acl','privileges','schemaOwner','schemaAcl','rowSecurity','forceRowSecurity','replicaIdentity','persistence','options','accessMethod','columns','constraints','indexes','triggers']);
// Exact object definition and ACLs; user table contents are never returned.
const PUBLIC_METADATA_SQL=String.raw`
SELECT jsonb_build_object(
 'schema',n.nspname,'name',c.relname,'kind',c.relkind,'owner',pg_get_userbyid(c.relowner),
 'acl',c.relacl::text,'schemaOwner',pg_get_userbyid(n.nspowner),'schemaAcl',n.nspacl::text,
 'privileges',COALESCE((SELECT jsonb_agg(jsonb_build_object('grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable) FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a),'[]'),
 'rowSecurity',c.relrowsecurity,'forceRowSecurity',c.relforcerowsecurity,
 'replicaIdentity',c.relreplident,'persistence',c.relpersistence,'options',c.reloptions,'accessMethod',am.amname,
 'columns',COALESCE((SELECT jsonb_agg(jsonb_build_object(
  'name',a.attname,'ordinal',a.attnum,'type',format_type(a.atttypid,a.atttypmod),
  'required',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,
  'default',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl::text,
  'privileges',COALESCE((SELECT jsonb_agg(jsonb_build_object('grantee',CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,'privilege',x.privilege_type,'grantable',x.is_grantable) ORDER BY CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable) FROM aclexplode(a.attacl) x),'[]'),
  'collation',CASE WHEN a.attcollation=0 THEN NULL ELSE a.attcollation::regcollation::text END,
  'storage',a.attstorage,'compression',a.attcompression,
  'options',COALESCE((SELECT array_agg(option ORDER BY option) FROM unnest(a.attoptions) option WHERE option !~ '^pg_attver=[0-9]+$'),'{}'::text[]))
  ORDER BY a.attnum) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),'[]'),
 'constraints',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',k.conname,'kind',k.contype,
  'validated',k.convalidated,'deferrable',k.condeferrable,'initiallyDeferred',k.condeferred,
  'definition',pg_get_constraintdef(k.oid)) ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid=c.oid),'[]'),
 'indexes',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',i.relname,'owner',pg_get_userbyid(i.relowner),
  'acl',i.relacl::text,'definition',pg_get_indexdef(i.oid),'valid',x.indisvalid,'ready',x.indisready,
  'live',x.indislive,'clustered',x.indisclustered,'replicaIdentity',x.indisreplident,'options',i.reloptions)
  ORDER BY i.relname) FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid WHERE x.indrelid=c.oid),'[]'),
 'triggers',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',t.tgname,'enabled',t.tgenabled,
  'internal',t.tgisinternal,'definition',pg_get_triggerdef(t.oid),
  'argumentsSha256',encode(sha256(t.tgargs),'hex')) ORDER BY t.tgname)
  FROM pg_trigger t WHERE t.tgrelid=c.oid),'[]')
) AS metadata
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_am am ON am.oid=c.relam
WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname`;

function exact(value,fields,code){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...fields].sort().join(','))fail(code);
}
function validatePublicMetadata(entries){
 if(!Array.isArray(entries)||entries.length!==2)fail('VEREIN_DOMAIN_PUBLIC_METADATA_REQUIRED');
 for(const [index,entry]of entries.entries()){
  exact(entry,PUBLIC_METADATA_FIELDS,'VEREIN_DOMAIN_PUBLIC_METADATA_INVALID');
  if(entry.schema!=='public'||entry.name!==PUBLIC_NAMES[index]||entry.kind!=='r'||typeof entry.owner!=='string'||!entry.owner
   ||typeof entry.schemaOwner!=='string'||!entry.schemaOwner||!(entry.acl===null||typeof entry.acl==='string')
   ||!(entry.schemaAcl===null||typeof entry.schemaAcl==='string')||entry.rowSecurity!==false||entry.forceRowSecurity!==false
   ||!Array.isArray(entry.privileges)||!Array.isArray(entry.columns)||!entry.columns.length||!Array.isArray(entry.constraints)||!Array.isArray(entry.indexes)
   ||!Array.isArray(entry.triggers))fail('VEREIN_DOMAIN_PUBLIC_METADATA_INVALID');
 }
 return entries;
}

/** NULL/default ACL representation and order may change in a real Native
 * restore. Compare every grantor, grantee, privilege and grant option through
 * PostgreSQL in the same read-only snapshot; all other fields remain exact. */
async function comparablePublicMetadata(entries,client){
 const values=structuredClone(validatePublicMetadata(entries));
 async function acl(value,kind,owner){
  if(!(value===null||typeof value==='string')||typeof owner!=='string'||!owner)fail('VEREIN_DOMAIN_PUBLIC_METADATA_INVALID');
  const role='"'+owner.replaceAll('"','""')+'"';
  const result=await client.query(`SELECT COALESCE(jsonb_agg(jsonb_build_object(
   'grantor',pg_get_userbyid(a.grantor),'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
   'privilege',a.privilege_type,'grantable',a.is_grantable)
   ORDER BY pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable),'[]') AS acl
   FROM aclexplode(COALESCE($1::aclitem[],CASE WHEN $2='c' THEN NULL::aclitem[] ELSE acldefault($2::"char",$3::regrole::oid) END)) a`,[value,kind,role]);
  if(result.rows.length!==1||!Array.isArray(result.rows[0].acl))fail('VEREIN_DOMAIN_PUBLIC_METADATA_INVALID');return result.rows[0].acl;
 }
 for(const table of values){
  table.acl=await acl(table.acl,'r',table.owner);table.schemaAcl=await acl(table.schemaAcl,'n',table.schemaOwner);
  for(const column of table.columns)column.acl=await acl(column.acl,'c',table.owner);
  for(const index of table.indexes)index.acl=await acl(index.acl,'r',index.owner);
 }
 return canonicalTransition(values);
}

/** Lower read only metadata producer; it refuses an ordinary write transaction. */
export async function readVereinPublicLegacyMetadata(client){
 if(!client||typeof client.query!=='function'||client.getTransactionStatus?.()!=='T')fail('VEREIN_DOMAIN_READ_ONLY_TRANSACTION_REQUIRED');
 try{
  const state=(await client.query('SHOW transaction_read_only')).rows;
  if(state.length!==1||state[0].transaction_read_only!=='on')fail('VEREIN_DOMAIN_READ_ONLY_TRANSACTION_REQUIRED');
  await client.query('SET LOCAL search_path=pg_catalog');
  const rows=(await client.query(PUBLIC_METADATA_SQL,[PUBLIC_NAMES])).rows;
  return freeze(validatePublicMetadata(rows.map(row=>row.metadata)));
 }catch(error){if(error?.code?.startsWith('VEREIN_DOMAIN_'))throw error;fail('VEREIN_DOMAIN_PUBLIC_METADATA_READ_FAILED');}
}

/** `policy` is the canonical, RELEASE-intent-bound read-only policy JSON.
 * `normal` and `reserve` are separately connected idle clone PG clients.
 * No caller-supplied success flag, table name, ACL exception or new role is
 * accepted. Missing original public metadata leaves this gate closed. */
export async function verifyVereinLegacyDomainPolicy(authorization,{policy,normal,reserve}={}){
 const verified=assertVerifiedVereinTransition(authorization),{intent}=verified;
 exact(policy,['schema','sourceCatalogueSha256','coreOps','futureDefaults','publicPassthrough','newRuntimeRoles'],'VEREIN_DOMAIN_PUBLIC_METADATA_REQUIRED');
 if(policy.schema!=='bonni.verein-legacy-domain-policy/v1'||policy.sourceCatalogueSha256!==intent.sourceEvidence.databaseCatalogueSha256
  ||transitionDigest(policy)!==intent.migration.legacyDomainPolicySha256)fail('VEREIN_DOMAIN_POLICY_BINDING_CHANGED');
 assertVereinCoreOpsSelection(authorization);
 if(canonicalTransition(policy.coreOps)!==canonicalTransition(VEREIN_CORE_OPS_DELTA)
  ||canonicalTransition(policy.futureDefaults)!==canonicalTransition(VEREIN_CORE_FUTURE_DEFAULT_DELTA))fail('VEREIN_DOMAIN_CORE_OPS_POLICY_INVALID');
 if(!Array.isArray(policy.newRuntimeRoles)||policy.newRuntimeRoles.length)fail('VEREIN_DOMAIN_NEW_ROLE_PROOF_REQUIRED');
 exact(policy.publicPassthrough,DATABASES,'VEREIN_DOMAIN_PUBLIC_METADATA_REQUIRED');
 for(const name of DATABASES)validatePublicMetadata(policy.publicPassthrough[name]);
 const clients=[normal,reserve];
 if(normal===reserve||clients.some(client=>!client||client.getTransactionStatus?.()!=='I'||readingClients.has(client)))fail('VEREIN_DOMAIN_IDLE_CLIENTS_REQUIRED');
 const copy=structuredClone(policy),active=new Set();for(const client of clients)readingClients.add(client);
 try{
  for(const [index,client]of clients.entries()){
   active.add(client);await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   await client.query("SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='1s'; SET LOCAL search_path=pg_catalog");
   if(await comparablePublicMetadata(await readVereinPublicLegacyMetadata(client),client)!==await comparablePublicMetadata(copy.publicPassthrough[DATABASES[index]],client))fail('VEREIN_DOMAIN_PUBLIC_METADATA_CHANGED');
  }
  for(const client of clients){await client.query('COMMIT');active.delete(client);}
  const token=freeze({schema:'bonni.verein-legacy-domain-observation-policy/v1',intentSha256:verified.intentSha256,policySha256:transitionDigest(copy)});
  domainPolicies.set(token,{authorization:verified,policy:freeze(copy)});return token;
 }catch(error){
  let failed=false;for(const client of active)try{await client.query('ROLLBACK');}catch{failed=true;}
  if(failed)fail('VEREIN_DOMAIN_READ_CLEANUP_UNCONFIRMED');
  if(error?.code?.startsWith('VEREIN_DOMAIN_'))throw error;fail('VEREIN_DOMAIN_PUBLIC_METADATA_READ_FAILED');
 }finally{for(const client of clients)readingClients.delete(client);}
}

/** Called inside the observer's own read-only snapshot. It verifies again,
 * rather than omitting the two public tables from preservation checks. */
export async function assertVereinPublicLegacyPassthrough(token,database,client,sourceBaseline){
 const state=domainPolicies.get(token);if(!state||!DATABASES.includes(database))fail('VEREIN_DOMAIN_POLICY_REQUIRED');
 const index=DATABASES.indexOf(database),before=sourceBaseline?.databases?.[database],expected=state.authorization.intent.sourceEvidence.databases[index];
 if(!before||transitionDigest(Object.fromEntries(['schemas','tables','columns','enums','constraints','indexes','triggers','roles'].map(key=>[key,before[key]])))!==expected.schemaInventorySha256)fail('VEREIN_DOMAIN_SOURCE_BASELINE_CHANGED');
 if(await comparablePublicMetadata(await readVereinPublicLegacyMetadata(client),client)!==await comparablePublicMetadata(state.policy.publicPassthrough[database],client))fail('VEREIN_DOMAIN_PUBLIC_METADATA_CHANGED');
 return freeze({kind:'exact-legacy-public-passthrough/v1',policySha256:transitionDigest(state.policy),database,tableNames:PUBLIC_NAMES});
}

const targetBinding=target=>Object.fromEntries(['key','database','clusterKey','clusterId','originalOid','domains','bindings','owner','ownerOid','acl','security','securityHash','settings','connectionLimit'].map(key=>[key,target[key]??null]));
function normalizedGrants(acl){
 if(!Array.isArray(acl))fail('VEREIN_DOMAIN_PARTICIPANT_SECURITY_INVALID');
 return acl.map(({grantee,privilege,grantable})=>({grantee,privilege,grantable})).sort((a,b)=>Buffer.compare(Buffer.from(a.grantee),Buffer.from(b.grantee))||Buffer.compare(Buffer.from(a.privilege),Buffer.from(b.privilege))||Number(a.grantable)-Number(b.grantable));
}
/** Private native-factory admission. It never removes a target/domain or
 * creates an App restore scope. Normal Core auth and capture guards remain
 * mandatory; only these already observed legacy objects may pass through. */
export function createVereinLegacyParticipantAdmission({authorization,absenceProof,domainPolicy,targets}){
 const verified=assertVerifiedVereinTransition(authorization);assertVereinLegacyAbsenceProof(absenceProof,authorization);
 const absence=absenceProofs.get(absenceProof),policy=domainPolicies.get(domainPolicy);
 if(!policy||policy.authorization.intentSha256!==verified.intentSha256)fail('VEREIN_DOMAIN_POLICY_REQUIRED');
 if(!Array.isArray(targets)||targets.length!==2)fail('VEREIN_DOMAIN_PARTICIPANT_TARGETS_INVALID');
 const bound=new Map(),publicObjects=new Map();
 for(const [index,database]of DATABASES.entries()){
  const expectedKey=index===0?'verein-normal':'verein-redundant',target=targets.find(value=>value.key===expectedKey),observed=absence.databases[database];
  if(!target||target.database!==database||target.clusterId!==observed.clusterId||target.originalOid!==observed.oid
   ||(target.clusterKey||'default')!=='default'||!Array.isArray(target.domains)||!target.domains.includes('core')||!target.domains.includes('stueberl')
   ||typeof target.owner!=='string'||!Number.isSafeInteger(target.ownerOid)||target.ownerOid<1||!Array.isArray(target.acl)||!Array.isArray(target.settings)
   ||!Number.isInteger(target.connectionLimit)||target.connectionLimit< -1||!Array.isArray(target.bindings)||target.bindings.length!==target.domains.length
   ||target.bindings.some(binding=>!target.domains.includes(binding.domain)||binding.schema!==binding.domain||binding.role!==binding.domain+'_user'||binding.target!==(index===0?'normal':'redundant'))
   ||new Set(target.bindings.map(binding=>binding.domain)).size!==target.domains.length
   ||!Array.isArray(target.security)||!target.securityHash||transitionDigest(target.security)!==target.securityHash)fail('VEREIN_DOMAIN_PARTICIPANT_TARGETS_INVALID');
  const expected=policy.policy.publicPassthrough[database],objects=target.security.filter(item=>item.schema==='public'&&['table','sequence','column'].includes(item.kind));
  for(const name of PUBLIC_NAMES)if(objects.filter(item=>item.kind==='table'&&item.name===name&&item.arguments==='').length!==1)fail('VEREIN_DOMAIN_PARTICIPANT_SECURITY_INVALID');
  for(const object of objects){
   const table=expected.find(item=>item.name===object.name),column=object.kind==='column'?table?.columns.find(item=>item.name===object.arguments):null;
   if(!table||!['table','column'].includes(object.kind)||object.owner!==table.owner||object.kind==='column'&&!column
    ||canonicalTransition(normalizedGrants(object.acl))!==canonicalTransition(normalizedGrants(object.kind==='column'?column.privileges:table.privileges)))fail('VEREIN_DOMAIN_PARTICIPANT_SECURITY_INVALID');
  }
  bound.set(target.key,canonicalTransition(targetBinding(target)));publicObjects.set(target.key,new Set(objects.map(canonicalTransition)));
 }
 const token=freeze({schema:'bonni.verein-observed-legacy-participant-admission/v1',intentSha256:verified.intentSha256,sourceAbsenceReceiptSha256:transitionDigest(absenceProof),legacyDomainPolicySha256:domainPolicy.policySha256});
 participantAdmissions.set(token,{bound,publicObjects,absenceProof,authorization:verified,cohorts:[canonicalTransition(targets.map(targetBinding))]});return token;
}
export function assertVereinLegacyParticipantAdmission(token){
 const state=participantAdmissions.get(token);if(!state)fail('VEREIN_DOMAIN_PARTICIPANT_ADMISSION_REQUIRED');
 function matches(target){const binding=canonicalTransition(targetBinding(target||{}));return state.cohorts.some(cohort=>JSON.parse(cohort).some(value=>value.key===target?.key&&canonicalTransition(value)===binding));}
 return Object.freeze({
  sourceAbsenceReceipt:state.absenceProof,
  allowsAbsentAppTarget:target=>matches(target),
  allowsPublicSecurityObject:(target,object)=>matches(target)&&state.publicObjects.get(target.key).has(canonicalTransition(object)),
  assertTargets(targets){if(!Array.isArray(targets)||targets.length!==2||new Set(targets.map(target=>target.key)).size!==2||!state.cohorts.includes(canonicalTransition(targets.map(targetBinding))))fail('VEREIN_DOMAIN_PARTICIPANT_TARGETS_CHANGED');return true;},
 });
}

/** Read-only lower observation, not Native authority. The original driver
 * independently verifies the plan/publication. No historical stream, scope or
 * receipt row is manufactured. A copied result cannot rebind an OID. */
export async function observeVereinLegacyNativeAbsence({admission,client,plan,target,stage,appRoot}){
 const checked=assertVereinLegacyParticipantAdmission(admission),state=participantAdmissions.get(admission);
 checked.assertTargets(plan?.targets);
 const {restorePlanHash}=await import('../backup/restore-operation.mjs');
 const {planHash,...unsignedPlan}=plan;
 if(!/^[a-f0-9]{64}$/.test(planHash||'')||restorePlanHash(unsignedPlan)!==planHash
  ||!Array.isArray(plan.appParticipants)||plan.appParticipants.length||!plan.targets.some(value=>canonicalTransition(value)===canonicalTransition(target))
  ||!stage||stage.key!==target.key||stage.originalOid!==target.originalOid||!Number.isSafeInteger(stage.shadowOid)||stage.shadowOid<1
  ||stage.shadowOid===target.originalOid)fail('VEREIN_DOMAIN_NATIVE_PLAN_REQUIRED');
 const receipt=stage.receipt;
 if(!receipt||receipt.schema!=='bonni.postgres-restore/v1'||receipt.opId!==plan.opId||receipt.planHash!==planHash
  ||receipt.manifestHash!==plan.manifestHash||receipt.key!==target.key||receipt.clusterId!==target.clusterId
  ||receipt.originalOid!==target.originalOid||receipt.shadowOid!==stage.shadowOid||receipt.dumpSha256!==target.dumpSha256
  ||receipt.securityHash!==target.securityHash||!/^[a-f0-9]{64}$/.test(receipt.hookHash||'')||!Array.isArray(receipt.extraObjects))fail('VEREIN_DOMAIN_NATIVE_RECEIPT_REQUIRED');
 if(!client||client.getTransactionStatus?.()!=='I'||readingClients.has(client))fail('VEREIN_DOMAIN_IDLE_CLIENTS_REQUIRED');
 const candidates=await readVereinLegacyAbsenceCandidates({authorization:state.authorization,appRoot});
 if(canonicalTransition(candidates.tableNames)!==canonicalTransition(state.absenceProof.tableNames))fail('VEREIN_DOMAIN_RESTORE_CONTRACT_CHANGED');
 readingClients.add(client);let active=false;
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');active=true;
  await client.query("SET LOCAL statement_timeout='15s';SET LOCAL lock_timeout='1s';SET LOCAL search_path=pg_catalog");
  const identity=(await client.query("SELECT current_database() AS database,oid::int AS oid,(SELECT system_identifier::text FROM pg_control_system()) AS cluster FROM pg_database WHERE datname=current_database()")).rows;
  if(identity.length!==1||identity[0].oid!==stage.shadowOid||identity[0].cluster!==target.clusterId
   ||![target.database,stage.shadowDatabase].includes(identity[0].database))fail('VEREIN_DOMAIN_NATIVE_TARGET_CHANGED');
  const present=(await client.query("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='stueberl' AND c.relname=ANY($1::text[]) ORDER BY c.relname",[candidates.tableNames])).rows;
  if(present.length)fail('VEREIN_DOMAIN_RESTORED_LEGACY_TABLE_PRESENT');
  const actual=(await client.query('SELECT receipt FROM _bonni_restore.completion WHERE op_id=$1::uuid',[plan.opId])).rows;
  if(actual.length!==1||canonicalTransition(actual[0].receipt)!==canonicalTransition(receipt))fail('VEREIN_DOMAIN_NATIVE_RECEIPT_CHANGED');
  const after=await readVereinLegacyAbsenceCandidates({authorization:state.authorization,appRoot});
  if(canonicalTransition(after)!==canonicalTransition(candidates))fail('VEREIN_DOMAIN_TARGET_APP_CHANGED');
  await client.query('COMMIT');active=false;
  return freeze({kind:'legacy-open-tabs-absent/v1',operationId:plan.opId,planSha256:planHash,key:target.key,
   clusterId:target.clusterId,targetDatabaseOid:stage.shadowOid,sourceAbsenceReceiptSha256:admission.sourceAbsenceReceiptSha256,
   appTreeSha256:candidates.appTreeSha256,appUpgradePlanSha256:candidates.appUpgradePlanSha256,tableNames:candidates.tableNames,
   nativeReceiptSha256:transitionDigest(receipt),sourceGeneration:'absent',restoredGeneration:'absent',historicalGenerationCreated:false});
 }catch(error){
  if(active)try{await client.query('ROLLBACK');}catch{fail('VEREIN_DOMAIN_READ_CLEANUP_UNCONFIRMED');}
  if(error?.code?.startsWith('VEREIN_'))throw error;fail('VEREIN_DOMAIN_NATIVE_ABSENCE_READ_FAILED');
 }finally{readingClients.delete(client);}
}

/** Only original Native completion plus successful full restored observation
 * may rebind the two OIDs. Previous exact plans remain verifiable. */
export async function rebindVereinLegacyParticipantAdmission(admission,nativeRoundTrip){
 const state=participantAdmissions.get(admission);if(!state)fail('VEREIN_DOMAIN_PARTICIPANT_ADMISSION_REQUIRED');
 const {assertVereinNativeRestoredObservation}=await import('./verein-dev43-native-cohort.mjs');
 const restored=assertVereinNativeRestoredObservation(nativeRoundTrip,state.authorization),next=[];
 for(const [index,name]of DATABASES.entries()){
  const key=index===0?'verein-normal':'verein-redundant',previous=JSON.parse(state.bound.get(key)),actual=restored.operational[name]?.completionReceipt;
  if(!actual||actual.key!==key||actual.clusterId!==previous.clusterId||!Number.isSafeInteger(actual.shadowOid)||actual.shadowOid<1
   ||(actual.originalOid!==previous.originalOid&&actual.shadowOid!==previous.originalOid))fail('VEREIN_DOMAIN_NATIVE_TARGET_CHANGED');
  next.push({...previous,originalOid:actual.shadowOid});
 }
 if(next[0].originalOid===next[1].originalOid)fail('VEREIN_DOMAIN_NATIVE_TARGET_CHANGED');
 const cohort=canonicalTransition(next);if(!state.cohorts.includes(cohort))state.cohorts.push(cohort);
 state.bound=new Map(next.map(target=>[target.key,canonicalTransition(target)]));return admission;
}
