import {assertVerifiedVereinTransition,canonicalTransition,transitionDigest,VEREIN_APP_UPGRADE_ID} from './verein-dev43-transition-contract.mjs';
import {assertVereinCoreOpsSelection,compareVereinCoreFutureDefault,observeVereinCoreOpsLedger} from './verein-dev43-domain-adapter.mjs';

const TABLES=Object.freeze(['core.Session','core.SecurityTwoFactorChallenge','stueberl.StueberlRealtimeState',
 'stueberl.StueberlRealtimeRestoreReceipt','stueberl._BonniRuntimeMigration','_bonni_restore.completion',
 'core_mirror.batch','core_mirror.change','core_mirror.receipt','stueberl_mirror.batch','stueberl_mirror.change','stueberl_mirror.receipt']);
const DATABASES=Object.freeze(['bonnix','bonnix_redundant']);
const policies=new WeakMap();
const fail=code=>{throw Object.assign(new Error(code),{code});};
const id=value=>{if(typeof value!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value))fail('VEREIN_DELTA_IDENTIFIER_INVALID');return '"'+value+'"';};
const relation=name=>name.split('.').map(id).join('.');
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const freeze=value=>{if(value&&typeof value==='object'){for(const entry of Object.values(value))freeze(entry);Object.freeze(value);}return value;};
async function q(client,sql,parameters=[]){try{return(await client.query(sql,parameters)).rows;}catch(error){if(error?.code?.startsWith('VEREIN_'))throw error;fail('VEREIN_DELTA_READ_FAILED');}}
const keySql=expression=>`encode(sha256(convert_to((${expression})::text,'UTF8')),'hex')`;
const nowSql="to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')";
function projection(table,columns){if(!Array.isArray(columns)||!columns.length)fail('VEREIN_DELTA_COLUMNS_INVALID');return `SELECT to_jsonb(original_columns) AS row FROM (SELECT ${columns.map(id).join(',')} FROM ${relation(table)}) original_columns`;}
async function fingerprint(client,sql,parameters=[]){
 const rows=await q(client,`SELECT count(*)::integer AS count,encode(sha256(convert_to(COALESCE(string_agg(payload,E'\\n' ORDER BY payload),''),'UTF8')),'hex') AS sha256 FROM (SELECT row::text AS payload FROM (${sql}) normalized) rows`,parameters);
 if(rows.length!==1||!Number.isSafeInteger(rows[0].count)||rows[0].count<0||!sha(rows[0].sha256))fail('VEREIN_DELTA_RESULT_INVALID');return rows[0];
}
function checkWindow(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,19)!==value.slice(0,19))fail('VEREIN_DELTA_NATIVE_TIME_INVALID');}
const microTime=value=>value.slice(0,-1).padEnd(26,'0');
const within=(expression,start,end)=>`(${expression} AT TIME ZONE 'UTC') >= date_trunc('milliseconds',${start}::timestamptz)-interval '1 millisecond' AND (${expression} AT TIME ZONE 'UTC') <= date_trunc('milliseconds',${end}::timestamptz)+interval '1 millisecond'`;

/** Read-only lower measurement. Technical ID hashes and only the explicitly
 * mutable source fields are retained; token/person/business fields stay in PG. */
export async function captureVereinOperationalRows(client){
 const presentTables=[];
 for(const table of TABLES)if((await q(client,'SELECT to_regclass($1) IS NOT NULL AS present',[relation(table)]))[0]?.present)presentTables.push(table);
 const capturedAt=(await q(client,`SELECT ${nowSql} AS value`))[0].value;
 async function selected(table,predicate,mutable){
  if(!presentTables.includes(table))return[];
  const rows=await q(client,`SELECT ${keySql('"id"')} AS "idSha",jsonb_build_object(${mutable})::text AS "sourceMutableText" FROM ${relation(table)} WHERE ${predicate} ORDER BY ${keySql('"id"')} LIMIT 100001`);
  if(rows.length>100000)fail('VEREIN_DELTA_SELECTION_LIMIT');return rows;
 }
 const eligibleSessions=await selected('core.Session','"endedAt" IS NULL',"'endedAt',\"endedAt\"");
 const eligibleChallenges=await selected('core.SecurityTwoFactorChallenge',`purpose::text='LOGIN' AND status::text IN ('PENDING','VERIFIED') AND "consumedAt" IS NULL`,"'status',status,'consumedAt',\"consumedAt\",'updatedAt',\"updatedAt\"");
 let realtime=[];
 if(presentTables.includes('stueberl.StueberlRealtimeState'))realtime=await q(client,`SELECT ${keySql('scope')} AS "idSha",jsonb_build_object('streamId',"streamId",'revision',revision,'updatedAt',"updatedAt")::text AS "sourceMutableText" FROM stueberl."StueberlRealtimeState" WHERE scope='stueberl.bar.open-tabs'`);
 if(realtime.length>1)fail('VEREIN_DELTA_SOURCE_SCOPE_INVALID');
 if(presentTables.includes('stueberl._BonniRuntimeMigration')&&(await q(client,'SELECT count(*)::integer AS count FROM stueberl."_BonniRuntimeMigration" WHERE id=$1',[VEREIN_APP_UPGRADE_ID]))[0].count!==0)fail('VEREIN_DELTA_SOURCE_LEDGER_ALREADY_TARGET');
 let emptyPendingMirrors=true;
 for(const domain of ['core','stueberl'])for(const table of ['batch','change']){
  const name=domain+'_mirror.'+table;
  if(!presentTables.includes(name)||(await q(client,`SELECT count(*)::integer AS count FROM ${relation(name)}`))[0].count!==0)emptyPendingMirrors=false;
 }
 return freeze({capturedAt,eligibleSessions,eligibleChallenges,realtime,presentTables,emptyPendingMirrors});
}

/** Lower measurement only. A genuine Native capability is required by the
 * production binder; copied lower JSON never grants native/Root authority. */
async function assertLegacyNativeAbsence(client,expected,beforeRecords,appMigrationSha256){
 if(expected?.scopeAbsenceReceipt===undefined)return null;
 const absent=expected.scopeAbsenceReceipt,receipt=expected.completionReceipt;
 const fields=['kind','operationId','planSha256','key','clusterId','targetDatabaseOid','sourceAbsenceReceiptSha256','appTreeSha256','appUpgradePlanSha256','tableNames','nativeReceiptSha256','sourceGeneration','restoredGeneration','historicalGenerationCreated'];
 if(!absent||Object.keys(absent).sort().join(',')!==fields.sort().join(',')||expected.scopeReceipt!==undefined
  ||absent.kind!=='legacy-open-tabs-absent/v1'||absent.operationId!==expected.operationId||absent.planSha256!==expected.planSha256
  ||absent.sourceGeneration!=='absent'||absent.restoredGeneration!=='absent'||absent.historicalGenerationCreated!==false
  ||!sha(absent.sourceAbsenceReceiptSha256)||!sha(absent.appTreeSha256)||absent.appUpgradePlanSha256!==appMigrationSha256
  ||!receipt||receipt.schema!=='bonni.postgres-restore/v1'||receipt.opId!==expected.operationId||receipt.planHash!==expected.planSha256
  ||receipt.key!==absent.key||receipt.clusterId!==absent.clusterId||receipt.shadowOid!==absent.targetDatabaseOid
  ||absent.nativeReceiptSha256!==transitionDigest(receipt)||!Number.isSafeInteger(absent.targetDatabaseOid)||absent.targetDatabaseOid<1
  ||!Array.isArray(beforeRecords.realtime)||beforeRecords.realtime.length
  ||beforeRecords.presentTables.some(table=>['stueberl.StueberlRealtimeState','stueberl.StueberlRealtimeRestoreReceipt'].includes(table))
  ||!Array.isArray(absent.tableNames)||absent.tableNames.length!==19||new Set(absent.tableNames).size!==19
  ||absent.tableNames.some(name=>typeof name!=='string'||!/^Stueberl[A-Za-z0-9_]{0,55}$/.test(name))
  ||canonicalTransition(absent.tableNames)!==canonicalTransition([...absent.tableNames].sort())
  ||['StueberlRealtimeState','StueberlRealtimeChange','StueberlRealtimeOutboxEvent','StueberlRealtimeRestoreReceipt'].some(name=>!absent.tableNames.includes(name)))fail('VEREIN_DELTA_LEGACY_ABSENCE_INVALID');
 const present=await q(client,"SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='stueberl' AND c.relname=ANY($1::text[]) ORDER BY c.relname",[absent.tableNames]);
 if(present.length)fail('VEREIN_DELTA_LEGACY_ABSENCE_CHANGED');return absent;
}

/** Lower SQL comparator only. A result is NOT native/Root/promotion authority.
 * Production observation obtains nativeExpected solely from the private real
 * NativeRoundTrip capability and compares the resulting normalized source rows.
 */
export async function fingerprintVereinOperationalTable({client,table,columns,beforeRecords,mode,appMigrationSha256,nativeExpected}){
 if(!TABLES.includes(table))return null;
 if(!['app-migrated','native-restored'].includes(mode)||!sha(appMigrationSha256)||!beforeRecords||!Array.isArray(beforeRecords.presentTables))fail('VEREIN_DELTA_POLICY_INVALID');
 const legacy=mode==='native-restored'?await assertLegacyNativeAbsence(client,nativeExpected,beforeRecords,appMigrationSha256):null;
 if(legacy&&['stueberl.StueberlRealtimeState','stueberl.StueberlRealtimeRestoreReceipt'].includes(table))return null;
 const base=projection(table,columns),current=await fingerprint(client,base);let normalized=null,delta=null,authTimes=[];
 if(table==='stueberl._BonniRuntimeMigration'){
  const target=await q(client,'SELECT id,sha256,"appliedAt" IS NOT NULL AND "appliedAt">=$2::timestamptz AND "appliedAt"<=clock_timestamp() AS valid FROM stueberl."_BonniRuntimeMigration" WHERE id=$1',[VEREIN_APP_UPGRADE_ID,beforeRecords.capturedAt]);
  if(mode==='native-restored'){if(target.length)fail('VEREIN_DELTA_RESTORED_LEDGER_CHANGED');return null;}
  if(target.length!==1||target[0].sha256!==appMigrationSha256||target[0].valid!==true)fail('VEREIN_DELTA_APP_LEDGER_INVALID');
  normalized=await fingerprint(client,`SELECT row FROM (${base}) actual WHERE row->>'id'<>$1`,[VEREIN_APP_UPGRADE_ID]);
  delta={kind:'app-ledger-single-append/v1',id:VEREIN_APP_UPGRADE_ID,sha256:appMigrationSha256,addedRows:1};
 }else if(mode==='app-migrated')return null;
 else{
  const expected=nativeExpected;
  if(!expected||!uuid(expected.operationId)||!sha(expected.planSha256))fail('VEREIN_DELTA_NATIVE_EXPECTATION_INVALID');checkWindow(expected.fromUtc);checkWindow(expected.toUtc);
  if(microTime(expected.fromUtc)>microTime(expected.toUtc))fail('VEREIN_DELTA_NATIVE_TIME_INVALID');
  if(!legacy){
  const scope=expected.scopeReceipt;
  if(!scope||Object.keys(scope).sort().join(',')!=='completedAt,operationId,planSha256,scope,sourceRevision,sourceStreamId,targetDatabaseOid,targetRevision,targetStreamId'
   ||scope.operationId!==expected.operationId||scope.planSha256!==expected.planSha256||scope.scope!=='stueberl.bar.open-tabs'
   ||!uuid(scope.sourceStreamId)||!uuid(scope.targetStreamId)||scope.sourceStreamId===scope.targetStreamId
   ||!/^(0|[1-9][0-9]*)$/.test(scope.sourceRevision)||scope.targetRevision!=='0'||!/^[1-9][0-9]*$/.test(scope.targetDatabaseOid))fail('VEREIN_DELTA_SCOPE_RECEIPT_INVALID');
  checkWindow(scope.completedAt);
  }
  if(!beforeRecords.emptyPendingMirrors)fail('VEREIN_DELTA_OLD_MIRROR_BATCHES_REQUIRE_REVIEW');
  if(table==='core.Session'||table==='core.SecurityTwoFactorChallenge'){
   const session=table==='core.Session',selected=session?beforeRecords.eligibleSessions:beforeRecords.eligibleChallenges;
   if(!Array.isArray(selected)||selected.some(row=>!sha(row.idSha)||typeof row.sourceMutableText!=='string'))fail('VEREIN_DELTA_SOURCE_SELECTION_INVALID');
   const condition=session?'"endedAt" IS NOT NULL':`status::text='CANCELLED' AND "consumedAt" IS NOT NULL AND "consumedAt"="updatedAt"`;
   const time=session?'"endedAt"':'"consumedAt"';
   const stats=(await q(client,`WITH selected AS(SELECT * FROM jsonb_to_recordset($1::jsonb) AS source("idSha" text,"sourceMutableText" text)) SELECT count(*)::integer AS matched,count(*) FILTER(WHERE NOT (${condition} AND ${within(time,'$2','$3')}))::integer AS invalid,array_agg(DISTINCT to_char(${time},'YYYY-MM-DD"T"HH24:MI:SS.US')) AS times FROM ${relation(table)} current JOIN selected ON selected."idSha"=${keySql('current."id"')}`,[JSON.stringify(selected),expected.fromUtc,expected.toUtc]))[0];
   if(stats.matched!==selected.length||stats.invalid!==0)fail('VEREIN_DELTA_AUTH_TRANSITION_INVALID');
   authTimes=(stats.times||[]).filter(Boolean);if(authTimes.length>1)fail('VEREIN_DELTA_AUTH_TIME_MISMATCH');
   normalized=await fingerprint(client,`WITH selected AS(SELECT * FROM jsonb_to_recordset($1::jsonb) AS source("idSha" text,"sourceMutableText" text)) SELECT CASE WHEN selected."idSha" IS NULL THEN actual.row ELSE actual.row||selected."sourceMutableText"::jsonb END AS row FROM (${base}) actual LEFT JOIN selected ON selected."idSha"=${keySql("actual.row->>'id'")}`,[JSON.stringify(selected)]);
   delta={kind:session?'native-session-close/v1':'native-login-challenge-close/v1',changedRows:selected.length,selectionSha256:transitionDigest(selected.map(row=>row.idSha))};
  }else if(table==='stueberl.StueberlRealtimeState'){
   if(beforeRecords.realtime?.length!==1)fail('VEREIN_DELTA_SOURCE_SCOPE_REQUIRED');
   const receipt=expected.scopeReceipt,source=beforeRecords.realtime[0];
   if(!receipt||receipt.scope!=='stueberl.bar.open-tabs'||receipt.operationId!==expected.operationId||receipt.planSha256!==expected.planSha256||receipt.targetRevision!=='0')fail('VEREIN_DELTA_SCOPE_RECEIPT_INVALID');
   const stats=(await q(client,`SELECT count(*)::integer AS count,count(*) FILTER(WHERE "streamId"::text=$1 AND revision::text=$2 AND to_char("updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')=$3 AND ($4::jsonb->>'streamId')=$5 AND ($4::jsonb->>'revision')=$6 AND ${within('"updatedAt"','$7','$8')})::integer AS valid FROM stueberl."StueberlRealtimeState" WHERE scope='stueberl.bar.open-tabs'`,[receipt.targetStreamId,receipt.targetRevision,receipt.completedAt,source.sourceMutableText,receipt.sourceStreamId,receipt.sourceRevision,expected.fromUtc,expected.toUtc]))[0];
   if(stats.count!==1||stats.valid!==1)fail('VEREIN_DELTA_SCOPE_TRANSITION_INVALID');
   normalized=await fingerprint(client,`SELECT CASE WHEN row->>'scope'='stueberl.bar.open-tabs' THEN row||$1::jsonb ELSE row END AS row FROM (${base}) actual`,[source.sourceMutableText]);
   delta={kind:'native-open-tabs-generation/v1',receiptSha256:transitionDigest(receipt),sourceMutableSha256:transitionDigest(source.sourceMutableText)};
  }else if(table==='stueberl.StueberlRealtimeRestoreReceipt'){
   const rows=await q(client,`SELECT "operationId"::text,"planSha256",scope,"targetDatabaseOid"::text,"sourceStreamId"::text,"sourceRevision"::text,"targetStreamId"::text,"targetRevision"::text,to_char("completedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "completedAt" FROM stueberl."StueberlRealtimeRestoreReceipt" WHERE "operationId"=$1::uuid`,[expected.operationId]);
   if(rows.length!==1||canonicalTransition(rows[0])!==canonicalTransition(expected.scopeReceipt))fail('VEREIN_DELTA_SCOPE_RECEIPT_INVALID');
   normalized=await fingerprint(client,`SELECT row FROM (${base}) actual WHERE row->>'operationId'<>$1`,[expected.operationId]);
   delta={kind:'native-scope-receipt-single-append/v1',receiptSha256:transitionDigest(rows[0])};
  }else if(table==='_bonni_restore.completion'){
   const rows=await q(client,'SELECT receipt FROM _bonni_restore.completion WHERE op_id=$1::uuid',[expected.operationId]);
   if(rows.length!==1||canonicalTransition(rows[0].receipt)!==canonicalTransition(expected.completionReceipt))fail('VEREIN_DELTA_COMPLETION_RECEIPT_INVALID');
   normalized=await fingerprint(client,`SELECT row FROM (${base}) actual WHERE row->>'op_id'<>$1`,[expected.operationId]);
   delta={kind:'native-completion-single-append/v1',receiptSha256:transitionDigest(rows[0].receipt)};
  }else if(table.endsWith('_mirror.receipt')){
   const domain=table.split('_mirror.')[0],allowed=expected.mirrorAcknowledged?.[domain];
   if(!Array.isArray(allowed)||new Set(allowed).size!==allowed.length||allowed.some(value=>!uuid(value)))fail('VEREIN_DELTA_MIRROR_EXPECTATION_INVALID');
   const rows=await q(client,`SELECT id::text,applied_at >= $2::timestamptz AND applied_at <= $3::timestamptz AS valid FROM ${relation(table)} WHERE id=ANY($1::uuid[]) ORDER BY id`,[allowed,expected.fromUtc,expected.toUtc]);
   if(rows.length!==allowed.length||rows.some(row=>row.valid!==true))fail('VEREIN_DELTA_MIRROR_ACK_INVALID');
   normalized=await fingerprint(client,`SELECT row FROM (${base}) actual WHERE NOT ((row->>'id')=ANY($1::text[]))`,[allowed]);
   delta={kind:'native-mirror-ack-append/v1',domain,acknowledgedIdsSha256:transitionDigest([...allowed].sort()),addedRows:allowed.length};
  }else if(table.endsWith('_mirror.batch')||table.endsWith('_mirror.change')){
   if(current.count!==0)fail('VEREIN_DELTA_MIRROR_NOT_DRAINED');return null;
  }
 }
 if(!normalized)return null;
 return freeze({...normalized,currentCount:current.count,currentRowsSha256:current.sha256,delta,authTimes});
}

/** Captures the exact source under the strict observer before authorizing any
 * normalized comparison. The policy cannot grant runtime/install authority. */
export async function captureVereinOperationalDeltaPolicy({authorization,clients,sourceBaseline,domainPolicy}){
 const verified=assertVerifiedVereinTransition(authorization),token=Object.freeze({schema:'bonni.verein-operational-read-policy/v1',intentSha256:verified.intentSha256});
 const state={authorization:verified,sourceDigest:transitionDigest(sourceBaseline),mode:'capturing',records:{},identities:{},deltas:{},native:null,busy:false};policies.set(token,state);
 try{
  const {observeVereinClone}=await import('./verein-clone-observation.mjs');
  const observation=await observeVereinClone({clients,sourceBaseline,deltaPolicy:token,domainPolicy});
  for(const [index,name]of DATABASES.entries()){
   const actual=observation.databases[name],expected=verified.intent.sourceEvidence.databases[index];
   if(actual.originalRowsSha256!==expected.originalRowsSha256||actual.baselineSchemaSha256!==expected.schemaInventorySha256||actual.runtimeCredentialFingerprint!==verified.intent.sourceEvidence.runtimeCredentialFingerprint)fail('VEREIN_DELTA_SOURCE_BINDING_INVALID');
   if(!state.records[name].emptyPendingMirrors)fail('VEREIN_DELTA_OLD_MIRROR_BATCHES_REQUIRE_REVIEW');
   if(!state.records[name].presentTables.includes('stueberl._BonniRuntimeMigration'))fail('VEREIN_DELTA_SOURCE_LEDGER_REQUIRED');
   state.identities[name]={clusterId:actual.clusterId,oid:actual.oid};
  }
  state.mode='app-migrated';return token;
 }catch(error){policies.delete(token);throw error;}
}
export async function bindVereinNativeOperationalDelta(token,nativeRoundTrip){
 const state=policies.get(token);if(!state||state.mode==='capturing')fail('VEREIN_DELTA_POLICY_REQUIRED');
 if(state.busy)fail('VEREIN_DELTA_POLICY_BUSY');
 state.busy=true;
 try{const {assertVereinNativeRoundTrip}=await import('./verein-dev43-native-cohort.mjs');
  state.native=assertVereinNativeRoundTrip(nativeRoundTrip,state.authorization);state.mode='native-restored';
 }finally{state.busy=false;}
}
export function vereinOperationalObservationHooks(token,{database,sourceBaseline}){
 const state=policies.get(token);if(!state||!state.busy||!DATABASES.includes(database)||state.sourceDigest!==transitionDigest(sourceBaseline))fail('VEREIN_DELTA_POLICY_REQUIRED');
 const local=[],times=[];
 return{
  columnChange(before,current){
   if(state.mode!=='app-migrated')return false;
   const approved=compareVereinCoreFutureDefault(before,current);if(!approved)return false;
   try{assertVereinCoreOpsSelection(state.authorization);}catch{return false;}
   local.push(approved);return true;
  },
  async fingerprint(client,table,columns){
   if(state.mode==='capturing')return null;
   const result=await fingerprintVereinOperationalTable({client,table,columns,beforeRecords:state.records[database],mode:state.mode,
    appMigrationSha256:state.authorization.intent.migration.appUpgradePlanSha256,nativeExpected:state.native?.operational[database]});
   if(result){local.push(result.delta);times.push(...result.authTimes);}return result;
  },
  async finish(client,current){
   if(state.mode==='capturing'){state.records[database]=await captureVereinOperationalRows(client);return null;}
   let coreOpsSelected=false;try{assertVereinCoreOpsSelection(state.authorization);coreOpsSelected=true;}catch{}
   if(state.mode==='app-migrated'&&coreOpsSelected)local.push(await observeVereinCoreOpsLedger({authorization:state.authorization,client,sourceCatalogue:sourceBaseline.databases[database],capturedAt:state.records[database].capturedAt}));
   const bound=state.mode==='native-restored'?{clusterId:state.native.operational[database].completionReceipt.clusterId,oid:state.native.operational[database].completionReceipt.shadowOid}:state.identities[database];
   if(current.identity.clusterId!==bound.clusterId||Number(current.identity.oid)!==bound.oid)fail('VEREIN_DELTA_CLONE_IDENTITY_CHANGED');
   if(new Set(times).size>1||state.mode==='native-restored'&&state.native.operational[database].scopeReceipt&&times.some(time=>time!==microTime(state.native.operational[database].scopeReceipt.completedAt)))fail('VEREIN_DELTA_AUTH_TIME_MISMATCH');
   // New technical tables are not part of the old table projection. Validate
   // their exact single native row rather than silently ignoring additions.
   if(state.mode==='native-restored'&&state.native.operational[database].scopeAbsenceReceipt){
    const absence=await assertLegacyNativeAbsence(client,state.native.operational[database],state.records[database],state.authorization.intent.migration.appUpgradePlanSha256);
    local.push({kind:'native-legacy-absence-observation/v1',receiptSha256:transitionDigest(absence)});
   }
   if(state.mode==='native-restored')for(const table of state.native.operational[database].scopeAbsenceReceipt?['_bonni_restore.completion']:['stueberl.StueberlRealtimeRestoreReceipt','_bonni_restore.completion']){
    if(state.records[database].presentTables.includes(table))continue;
    const columns=current.columns.filter(column=>column.schema+'.'+column.table===table).map(column=>column.name);
    if(!columns.length)fail('VEREIN_DELTA_NATIVE_TABLE_MISSING');
    const result=await fingerprintVereinOperationalTable({client,table,columns,beforeRecords:state.records[database],mode:state.mode,
     appMigrationSha256:state.authorization.intent.migration.appUpgradePlanSha256,nativeExpected:state.native.operational[database]});
    if(!result||result.count!==0)fail('VEREIN_DELTA_EXTRA_NATIVE_ROWS');local.push(result.delta);
   }
   const receipt=freeze({schema:'bonni.verein-operational-delta-observation/v1',intentSha256:state.authorization.intentSha256,database,mode:state.mode,
    nativePlanSha256:state.native?.operational[database].planSha256||null,deltas:local});state.deltas[database]=receipt;return receipt;
  },
 };
}
export function reserveVereinOperationalObservation(token,sourceBaseline){
 const state=policies.get(token);if(!state||state.sourceDigest!==transitionDigest(sourceBaseline))fail('VEREIN_DELTA_POLICY_REQUIRED');
 if(state.busy)fail('VEREIN_DELTA_POLICY_BUSY');state.busy=true;let released=false;
 return()=>{if(!released){released=true;state.busy=false;}};
}
