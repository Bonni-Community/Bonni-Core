import {canonicalTransition,transitionDigest} from './verein-dev43-transition-contract.mjs';
import {vereinOperationalObservationHooks,reserveVereinOperationalObservation} from './verein-operational-delta.mjs';
import {assertVereinPublicLegacyPassthrough} from './verein-dev43-domain-adapter.mjs';

export const VEREIN_CLONE_OBSERVATION_SCHEMA='bonni.verein-clone-observation/v1';
// These exact Python-probe catalogue parts define both schema inventory digests.
export const VEREIN_CLONE_SCHEMA_PARTS=Object.freeze(['schemas','tables','columns','enums','constraints','indexes','triggers','roles']);
const DATABASES=Object.freeze(['bonnix','bonnix_redundant']);
const reservedClients=new WeakSet();
const fail=code=>{throw Object.assign(new Error(code),{code});};
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const cluster=value=>typeof value==='string'&&/^[1-9][0-9]{0,23}$/.test(value);
const integer=value=>Number.isSafeInteger(value)&&value>=0;
// jsonb_build_object serializes PostgreSQL's oid type as decimal text.
const databaseOid=value=>{const parsed=typeof value==='string'&&/^[1-9][0-9]{0,9}$/.test(value)?Number(value):value;return Number.isSafeInteger(parsed)&&parsed>0&&parsed<=4294967295?parsed:null;};
function strictIdentifier(value){if(typeof value!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value))fail('VEREIN_CLONE_IDENTIFIER_INVALID');return '"'+value+'"';}
function exact(value,keys){if(!record(value)||Object.keys(value).sort().join(',')!==[...keys].sort().join(','))fail('VEREIN_CLONE_BASELINE_INVALID');}
// Unchanged SQL from migration-review/verein_schema_probe.py. In particular,
// password hashes stay inside PostgreSQL's aggregate; only its digest is read.
const CATALOGUE_QUERY=String.raw`
SELECT jsonb_build_object(
  'identity', (
    SELECT jsonb_build_object('database', current_database(), 'oid', d.oid,
      'owner', pg_get_userbyid(d.datdba), 'connectionLimit', d.datconnlimit,
      'allowConnections', d.datallowconn,
      'postgresVersion', current_setting('server_version_num')::integer,
      'clusterId', (SELECT system_identifier::text FROM pg_control_system()),
      'readOnly', current_setting('transaction_read_only'))
    FROM pg_database d WHERE d.datname=current_database()),
  'schemas', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', nspname,
      'owner', pg_get_userbyid(nspowner)) ORDER BY nspname)
    FROM pg_namespace WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'), '[]'),
  'tables', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema', n.nspname,
      'name', c.relname, 'kind', c.relkind, 'owner', pg_get_userbyid(c.relowner),
      'rowSecurity', c.relrowsecurity, 'forceRowSecurity', c.relforcerowsecurity)
      ORDER BY n.nspname,c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','v','m','S')
      AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'), '[]'),
  'columns', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema', n.nspname,
      'table', c.relname, 'name', a.attname, 'ordinal', a.attnum,
      'type', format_type(a.atttypid,a.atttypmod), 'required', a.attnotnull,
      'identity', a.attidentity, 'generated', a.attgenerated,
      'default', pg_get_expr(ad.adbin,ad.adrelid)) ORDER BY n.nspname,c.relname,a.attnum)
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef ad ON ad.adrelid=c.oid AND ad.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m')
      AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'), '[]'),
  'enums', COALESCE((SELECT jsonb_agg(item ORDER BY item->>'schema',item->>'name')
    FROM (SELECT jsonb_build_object('schema',n.nspname,'name',t.typname,
      'values',jsonb_agg(e.enumlabel ORDER BY e.enumsortorder)) AS item
      FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      JOIN pg_enum e ON e.enumtypid=t.oid
      WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
      GROUP BY n.nspname,t.typname) entries), '[]'),
  'constraints', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema',n.nspname,
      'table',c.relname,'name',k.conname,'kind',k.contype,'validated',k.convalidated,
      'definition',pg_get_constraintdef(k.oid)) ORDER BY n.nspname,c.relname,k.conname)
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'), '[]'),
  'indexes', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema',schemaname,
      'table',tablename,'name',indexname,'definition',indexdef)
      ORDER BY schemaname,tablename,indexname)
    FROM pg_indexes WHERE schemaname <> 'information_schema' AND schemaname !~ '^pg_'), '[]'),
  'triggers', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema',n.nspname,
      'table',c.relname,'name',t.tgname,'enabled',t.tgenabled,
      'definition',pg_get_triggerdef(t.oid),
      'argumentsSha256',encode(sha256(t.tgargs),'hex')) ORDER BY n.nspname,c.relname,t.tgname)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'), '[]'),
  'roles', COALESCE((SELECT jsonb_agg(jsonb_build_object('name',rolname,
      'login',rolcanlogin,'superuser',rolsuper,'createDb',rolcreatedb,
      'createRole',rolcreaterole,'inherit',rolinherit,'replication',rolreplication,
      'bypassRls',rolbypassrls) ORDER BY rolname)
    FROM pg_roles WHERE rolname='bonnix' OR rolname ~ '_(owner|user)$'), '[]'),
  'runtimeCredentialFingerprint', (SELECT encode(sha256(convert_to(
      COALESCE(jsonb_agg(jsonb_build_object('name',rolname,'passwordHash',rolpassword,
        'superuser',rolsuper,'createDb',rolcreatedb,'createRole',rolcreaterole,
        'login',rolcanlogin,'inherit',rolinherit,'replication',rolreplication,
        'bypassRls',rolbypassrls) ORDER BY rolname),'[]')::text,'UTF8')),'hex')
    FROM pg_authid WHERE rolname ~ '_(owner|user)$'),
  'sessions', COALESCE((SELECT jsonb_agg(jsonb_build_object('role',usename,
      'client',client_addr::text,'state',state,'backendType',backend_type)
      ORDER BY usename,client_addr::text,state)
    FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()), '[]')
);
`;

function catalogueState(catalogue,database){
 if(!record(catalogue)||!record(catalogue.identity)||catalogue.identity.database!==database
  ||databaseOid(catalogue.identity.oid)===null||!cluster(catalogue.identity.clusterId)
  ||!Number.isSafeInteger(catalogue.identity.postgresVersion)||Math.floor(catalogue.identity.postgresVersion/10000)!==18
  ||catalogue.identity.readOnly!=='on'||!digest(catalogue.runtimeCredentialFingerprint)
  ||VEREIN_CLONE_SCHEMA_PARTS.some(name=>!Array.isArray(catalogue[name])))fail('VEREIN_CLONE_CATALOGUE_INVALID');
 const tables=new Map(),columns=new Map(),columnRecords=new Map();
 for(const table of catalogue.tables){
  exact(table,['schema','name','kind','owner','rowSecurity','forceRowSecurity']);
  strictIdentifier(table.schema);strictIdentifier(table.name);
  const name=table.schema+'.'+table.name;
  if(tables.has(name)||!['r','p','v','m','S'].includes(table.kind)||typeof table.owner!=='string'
   ||typeof table.rowSecurity!=='boolean'||typeof table.forceRowSecurity!=='boolean')fail('VEREIN_CLONE_CATALOGUE_INVALID');
  tables.set(name,table);
 }
 for(const column of catalogue.columns){
  exact(column,['schema','table','name','ordinal','type','required','identity','generated','default']);
  strictIdentifier(column.schema);strictIdentifier(column.table);strictIdentifier(column.name);
  const table=column.schema+'.'+column.table,name=table+'.'+column.name;
  if(!tables.has(table)||columnRecords.has(name)||!integer(column.ordinal)||column.ordinal===0
   ||typeof column.type!=='string'||!column.type||typeof column.required!=='boolean'
   ||!['','a','d'].includes(column.identity)||!['','s','v'].includes(column.generated)
   ||column.default!==null&&typeof column.default!=='string')fail('VEREIN_CLONE_CATALOGUE_INVALID');
  columnRecords.set(name,column);
  if(!columns.has(table))columns.set(table,[]);
  columns.get(table).push(column.name);
 }
 if(columns.size>1600)fail('VEREIN_CLONE_TABLE_LIMIT');
 return{tables,columns,columnRecords,oid:databaseOid(catalogue.identity.oid)};
}

function sourceSnapshot(value){
 let source;
 try{
  source=structuredClone(value);
  if(Buffer.byteLength(JSON.stringify(source),'utf8')>32*1024*1024)fail('VEREIN_CLONE_BASELINE_INVALID');
 }catch{fail('VEREIN_CLONE_BASELINE_INVALID');}
 if(!record(source)||source.schema!=='bonni.verein-readonly-schema-probe/v1'||source.readOnly!==true
  ||!record(source.databases)||Object.keys(source.databases).sort().join(',')!==[...DATABASES].sort().join(','))fail('VEREIN_CLONE_BASELINE_INVALID');
 const states=new Map();
 for(const database of DATABASES){
  const before=source.databases[database],state=catalogueState(before,database);
  if(!record(before.rows)||Object.keys(before.rows).length===0)fail('VEREIN_CLONE_BASELINE_ROWS_REQUIRED');
  const physical=[...state.tables].filter(([,table])=>['r','p'].includes(table.kind)).map(([name])=>name).sort();
  if(physical.join(',')!==Object.keys(before.rows).sort().join(','))fail('VEREIN_CLONE_BASELINE_ROWS_REQUIRED');
  for(const name of physical){
   const row=before.rows[name],columns=state.columns.get(name);
   exact(row,['count','sha256','columns']);
   if(!integer(row.count)||!digest(row.sha256)||!columns?.length
    ||canonicalTransition(row.columns)!==canonicalTransition(columns))fail('VEREIN_CLONE_BASELINE_ROWS_REQUIRED');
  }
  states.set(database,state);
 }
 const [normal,redundant]=DATABASES.map(name=>source.databases[name]);
 if(normal.identity.clusterId!==redundant.identity.clusterId||states.get('bonnix').oid===states.get('bonnix_redundant').oid
  ||normal.runtimeCredentialFingerprint!==redundant.runtimeCredentialFingerprint)fail('VEREIN_CLONE_BASELINE_INVALID');
 return{source,states};
}

const schemaDigest=catalogue=>transitionDigest(Object.fromEntries(VEREIN_CLONE_SCHEMA_PARTS.map(name=>[name,catalogue[name]])));
async function query(client,sql){
 try{return await client.query(sql);}catch{fail('VEREIN_CLONE_READ_FAILED');}
}
async function one(client,sql){
 const result=await query(client,sql);
 if(!Array.isArray(result?.rows)||result.rows.length!==1||!record(result.rows[0]?.jsonb_build_object))fail('VEREIN_CLONE_READ_RESULT_INVALID');
 return result.rows[0].jsonb_build_object;
}
function fingerprintQuery(table,columns){
 const projection=columns.map(strictIdentifier).join(',');
 // Exactly the Python row_fingerprints projection, JSONB text and sorted
 // newline-separated multiset: duplicates and NULL values remain significant.
 return "SELECT jsonb_build_object('count',count(*),'sha256',"
  +"encode(sha256(convert_to(COALESCE(string_agg(payload,E'\\n' ORDER BY payload),''),'UTF8')),'hex')) "
  +'FROM (SELECT to_jsonb(original_columns)::text AS payload FROM (SELECT '
  +projection+' FROM '+strictIdentifier(table.schema)+'.'+strictIdentifier(table.name)
  +') original_columns) hashed_rows;';
}

/** Observes only. The caller must independently verify/sign-bind the complete
 * Python source report, fence writers, bind the host/clone and exclusively own
 * these already connected, idle clients. No Root/runtime/promotion authority is
 * issued here, and two independent DB snapshots do not establish a host fence.
 * schemaInventorySha256/currentSchemaSha256 hash VEREIN_CLONE_SCHEMA_PARTS;
 * baselineSchemaSha256 hashes the same source parts. originalRowsSha256 hashes
 * the complete original {count,sha256,columns} map, never returned as row data.
 */
export async function observeVereinClone({clients,sourceBaseline,deltaPolicy,domainPolicy}={}){
 const {source,states}=sourceSnapshot(sourceBaseline);
 if(!domainPolicy&&[...states.values()].some(state=>['public.InventoryRecord','public.TreeRecord'].some(name=>state.tables.has(name))))fail('VEREIN_DOMAIN_PUBLIC_METADATA_REQUIRED');
 if(!record(clients)||Object.keys(clients).sort().join(',')!==[...DATABASES].sort().join(','))fail('VEREIN_CLONE_CLIENTS_INVALID');
 const connections=DATABASES.map(name=>clients[name]);
 if(connections[0]===connections[1]||connections.some(client=>!client||typeof client.query!=='function'
  ||typeof client.getTransactionStatus!=='function'||client.getTransactionStatus()!=='I'||reservedClients.has(client)))fail('VEREIN_CLONE_IDLE_CLIENTS_REQUIRED');
 const releasePolicy=deltaPolicy?reserveVereinOperationalObservation(deltaPolicy,source):null;
 for(const client of connections)reservedClients.add(client);
 const active=new Set(),measured={};
 try{
  for(const client of connections){
   active.add(client);
   await query(client,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   // Same rendering settings as the Python PGOPTIONS, transaction-local.
   // row_security=off fails instead of silently fingerprinting an RLS subset.
   await query(client,"SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='1s'; SET LOCAL timezone='UTC'; SET LOCAL datestyle='ISO,MDY'; SET LOCAL extra_float_digits=3; SET LOCAL bytea_output=hex; SET LOCAL row_security=off");
  }
  for(const database of DATABASES){
   const client=clients[database],before=source.databases[database],original=states.get(database);
   const delta=deltaPolicy?vereinOperationalObservationHooks(deltaPolicy,{database,sourceBaseline:source}):null;
   const current=await one(client,CATALOGUE_QUERY),state=catalogueState(current,database);
   const publicPassthrough=domainPolicy?await assertVereinPublicLegacyPassthrough(domainPolicy,database,client,source):null;
   if(current.identity.clusterId===before.identity.clusterId)fail('VEREIN_CLONE_SOURCE_CLUSTER_DENIED');
   if(current.runtimeCredentialFingerprint!==before.runtimeCredentialFingerprint)fail('VEREIN_CLONE_CREDENTIALS_CHANGED');
   for(const [name,table]of original.tables){
    if(state.tables.get(name)?.kind!==table.kind)fail('VEREIN_CLONE_ORIGINAL_TABLE_CHANGED');
   }
   for(const [name,column]of original.columnRecords){
    const currentColumn=state.columnRecords.get(name);
    if(canonicalTransition(currentColumn)!==canonicalTransition(column)&&delta?.columnChange(column,currentColumn)!==true)fail('VEREIN_CLONE_ORIGINAL_COLUMN_CHANGED');
   }
   const rows={},currentRows={};
   for(const name of Object.keys(before.rows).sort()){
    const columns=original.columns.get(name),table=original.tables.get(name);
    const adjusted=await delta?.fingerprint(client,name,columns);
    const row=adjusted?{count:adjusted.count,sha256:adjusted.sha256}:await one(client,fingerprintQuery(table,columns));
    exact(row,['count','sha256']);
    if(!integer(row.count)||!digest(row.sha256))fail('VEREIN_CLONE_READ_RESULT_INVALID');
    rows[name]={...row,columns};
    currentRows[name]={...row,count:adjusted?.currentCount??row.count,sha256:adjusted?.currentRowsSha256||row.sha256,columns};
   }
   const originalRowsSha256=transitionDigest(rows);
   if(originalRowsSha256!==transitionDigest(before.rows))fail('VEREIN_CLONE_ORIGINAL_ROWS_CHANGED');
   const currentSchemaSha256=schemaDigest(current);
   const operationalDelta=await delta?.finish(client,current)||null;
   measured[database]=Object.freeze({name:database,oid:state.oid,clusterId:current.identity.clusterId,
    originalRowsSha256,schemaInventorySha256:currentSchemaSha256,
    baselineSchemaSha256:schemaDigest(before),currentSchemaSha256,
    runtimeCredentialFingerprint:current.runtimeCredentialFingerprint,preserved:true,
    currentOriginalRowsSha256:transitionDigest(currentRows),operationalDeltaSha256:operationalDelta?transitionDigest(operationalDelta):null,
    legacyPublicPassthroughSha256:publicPassthrough?transitionDigest(publicPassthrough):null,
    originalRowsComparison:operationalDelta?'normalized-exact-authorized-delta/v1':'exact/v1'});
  }
  if(measured.bonnix.clusterId!==measured.bonnix_redundant.clusterId||measured.bonnix.oid===measured.bonnix_redundant.oid)fail('VEREIN_CLONE_COHORT_IDENTITY_INVALID');
  for(const client of connections){await query(client,'COMMIT');active.delete(client);}
  return Object.freeze({schema:VEREIN_CLONE_OBSERVATION_SCHEMA,readOnly:true,acceptedForDeployment:false,databases:Object.freeze(measured)});
 }catch(error){
  let cleanupFailed=false;
  for(const client of active){try{await client.query('ROLLBACK');}catch{cleanupFailed=true;}}
  if(cleanupFailed)fail('VEREIN_CLONE_READ_CLEANUP_UNCONFIRMED');
  if(error instanceof Error&&/^VEREIN_(?:CLONE|DELTA|DOMAIN)_[A-Z_]+$/.test(error.code))throw error;
  fail('VEREIN_CLONE_OBSERVATION_FAILED');
 }finally{for(const client of connections)reservedClients.delete(client);releasePolicy?.();}
}
