import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import EmbeddedPostgres from 'embedded-postgres';
import {observeVereinClone,VEREIN_CLONE_SCHEMA_PARTS,type VereinCloneClient} from '../apps/backend/scripts/runtime/verein-clone-observation.mjs';
import {transitionDigest} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';

// Independent verbatim Python-probe SQL fixture, not the observer's producer.
const PYTHON_CATALOGUE_QUERY=String.raw`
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

const databaseNames=['bonnix','bonnix_redundant'] as const;
type DatabaseName=typeof databaseNames[number];
const denied=(code:string)=>(error:unknown)=>error instanceof Error&&(error as Error&{code?:string}).code===code;
const rendering="SET LOCAL timezone='UTC'; SET LOCAL datestyle='ISO,MDY'; SET LOCAL extra_float_digits=3; SET LOCAL bytea_output=hex";
const fixtureRows=String.raw`INSERT INTO stueberl.fixture VALUES
 (1,'PRIVATE_FIXTURE_ROW','2020-01-02T03:04:05.123456Z',1.2345678901234567,decode('00ff','hex'),'{"z":null,"a":"value"}'),
 (1,'PRIVATE_FIXTURE_ROW','2020-01-02T03:04:05.123456Z',1.2345678901234567,decode('00ff','hex'),'{"z":null,"a":"value"}'),
 (2,NULL,'2021-06-07T08:09:10Z','NaN',NULL,'{"empty":[]}');`;

async function createFixture(){
 const directory=await fs.mkdtemp(path.join(tmpdir(),'verein-observation-pg18-'));
 const listener=createServer();await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
 const port=(listener.address() as {port:number}).port;
 await new Promise<void>((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
 const password=randomBytes(24).toString('hex'),connections=new Set<pg.Client>();
 const server=new EmbeddedPostgres({databaseDir:path.join(directory,'pg'),user:'bonnix',password,port,
  persistent:false,autoRehydrateSymlinks:true,postgresFlags:['-h','127.0.0.1','-c','unix_socket_directories='],onLog(){},onError(){}});
 const close=async()=>{
  try{await Promise.all([...connections].map(client=>client.end()));}
  finally{try{await server.stop();}finally{await fs.rm(directory,{recursive:true,force:true});}}
 };
 try{
  await server.initialise();await server.start();
  for(const name of databaseNames)await server.createDatabase(name);
  async function connect(database:string){
   const client=new pg.Client({host:'127.0.0.1',port,user:'bonnix',password,database,connectionTimeoutMillis:10000});
   connections.add(client);await client.connect();return client;
  }
  const clients={bonnix:await connect('bonnix'),bonnix_redundant:await connect('bonnix_redundant')};
  await clients.bonnix.query('CREATE ROLE stueberl_owner NOLOGIN NOINHERIT; CREATE ROLE stueberl_user LOGIN NOINHERIT');
  for(const client of Object.values(clients)){
   const version=(await client.query("SELECT current_setting('server_version_num')::integer AS version")).rows[0].version;
   assert.equal(Math.floor(version/10000),18);
   await client.query(`CREATE SCHEMA stueberl AUTHORIZATION stueberl_owner;
    CREATE TABLE stueberl.fixture(id integer,label text,created timestamptz,amount double precision,bytes bytea,document jsonb);
    CREATE TABLE stueberl.empty_fixture(id integer);`+fixtureRows);
  }
  return{clients,connect,close};
 }catch(error){await close();throw error;}
}

async function pythonBaseline(clients:Record<DatabaseName,pg.Client>){
 const databases:Record<string,any>={};
 for(const name of databaseNames){
  const client=clients[name];await client.query('BEGIN READ ONLY');await client.query(rendering);
  try{
   const catalogue=(await client.query(PYTHON_CATALOGUE_QUERY)).rows[0].jsonb_build_object;
   const rows:Record<string,unknown>={};
   for(const table of catalogue.tables.filter((table:any)=>['r','p'].includes(table.kind))){
    const columns=catalogue.columns.filter((column:any)=>column.schema===table.schema&&column.table===table.name).map((column:any)=>column.name);
    const projection=columns.map((column:string)=>'"'+column+'"').join(',');
    // Independent copy of Python row_fingerprints(), including its multiset sort.
    const sql="SELECT jsonb_build_object('count',count(*),'sha256',"
     +"encode(sha256(convert_to(COALESCE(string_agg(payload,E'\\n' ORDER BY payload),''),'UTF8')),'hex')) "
     +'FROM (SELECT to_jsonb(original_columns)::text AS payload FROM (SELECT '
     +projection+' FROM "'+table.schema+'"."'+table.name+'") original_columns) hashed_rows;';
    rows[table.schema+'.'+table.name]={...(await client.query(sql)).rows[0].jsonb_build_object,columns};
   }
   databases[name]={...catalogue,rows};await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
 }
 return{schema:'bonni.verein-readonly-schema-probe/v1',readOnly:true,databases};
}

test('real isolated PG18 clone observation matches Python fingerprints and rejects preservation failures',{timeout:180000},async t=>{
 const source=await createFixture();
 let clone:Awaited<ReturnType<typeof createFixture>>|undefined;
 try{
  clone=await createFixture();
  const baseline=await pythonBaseline(source.clients),clients=clone.clients;
  for(const name of databaseNames){
   const before=baseline.databases[name];
   assert.equal(before.identity.database,name);assert.match(before.identity.oid,/^[1-9][0-9]*$/);
   assert.match(before.identity.clusterId,/^[1-9][0-9]{0,23}$/);
   assert.equal(Math.floor(before.identity.postgresVersion/10000),18);assert.equal(before.identity.readOnly,'on');
   assert.match(before.runtimeCredentialFingerprint,/^[a-f0-9]{64}$/);
   for(const key of VEREIN_CLONE_SCHEMA_PARTS)assert.equal(Array.isArray(before[key]),true,key);
  }
  assert.notEqual(baseline.databases.bonnix.identity.clusterId,
   (await clients.bonnix.query('SELECT system_identifier::text AS cluster FROM pg_control_system()')).rows[0].cluster);
  const observe=()=>observeVereinClone({clients,sourceBaseline:baseline});

  await t.test('both DBs preserve duplicates, NULLs, timestamp/float/bytea rendering and empty tables',async()=>{
   for(const client of Object.values(clients))await client.query("SET timezone='Pacific/Auckland'; SET datestyle='SQL,DMY'; SET extra_float_digits=0; SET bytea_output=escape");
   const result=await observe();
   assert.equal(result.acceptedForDeployment,false);assert.equal(result.readOnly,true);
   for(const name of databaseNames){
    const observed=result.databases[name],before=baseline.databases[name];
    assert.equal(observed.preserved,true);
    assert.equal(observed.originalRowsSha256,transitionDigest(before.rows));
    assert.equal(observed.runtimeCredentialFingerprint,before.runtimeCredentialFingerprint);
    assert.equal(observed.baselineSchemaSha256,transitionDigest(Object.fromEntries(VEREIN_CLONE_SCHEMA_PARTS.map(key=>[key,before[key]]))));
    assert.equal(observed.schemaInventorySha256,observed.currentSchemaSha256);
    assert.equal(clients[name].getTransactionStatus(),'I');
    assert.equal((await clients[name].query('SHOW timezone')).rows[0].TimeZone,'Pacific/Auckland');
   }
   const output=JSON.stringify(result);
   for(const forbidden of ['PRIVATE_FIXTURE_ROW','passwordHash','"columns"','"rows"'])assert.equal(output.includes(forbidden),false);
  });
  await t.test('additive schema changes preserve only the original columns and expose both schema digests',async()=>{
   for(const client of Object.values(clients))await client.query("ALTER TABLE stueberl.fixture ADD COLUMN added text DEFAULT 'new'; CREATE TABLE stueberl.added_fixture(id integer)");
   const result=await observe();
   for(const name of databaseNames){
    assert.equal(result.databases[name].originalRowsSha256,transitionDigest(baseline.databases[name].rows));
    assert.notEqual(result.databases[name].currentSchemaSha256,result.databases[name].baselineSchemaSha256);
   }
  });
  await t.test('source cluster and wrong database connections are denied and left idle',async()=>{
   await assert.rejects(observeVereinClone({clients:source.clients,sourceBaseline:baseline}),denied('VEREIN_CLONE_SOURCE_CLUSTER_DENIED'));
   const wrong=await clone!.connect('postgres');
   await assert.rejects(observeVereinClone({clients:{bonnix:wrong,bonnix_redundant:clients.bonnix_redundant},sourceBaseline:baseline}),denied('VEREIN_CLONE_CATALOGUE_INVALID'));
   assert.equal(wrong.getTransactionStatus(),'I');
   for(const client of Object.values(source.clients))assert.equal(client.getTransactionStatus(),'I');
  });
  await t.test('an original value change in the reserve DB is detected',async()=>{
   await clients.bonnix_redundant.query("UPDATE stueberl.fixture SET label='CHANGED_PRIVATE_FIXTURE' WHERE id=2");
   await assert.rejects(observe(),denied('VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'));
   await clients.bonnix_redundant.query('UPDATE stueberl.fixture SET label=NULL WHERE id=2');
  });
  await t.test('removing one duplicate is detected as a multiset change',async()=>{
   await clients.bonnix.query('DELETE FROM stueberl.fixture WHERE ctid=(SELECT ctid FROM stueberl.fixture WHERE id=1 LIMIT 1)');
   await assert.rejects(observe(),denied('VEREIN_CLONE_ORIGINAL_ROWS_CHANGED'));
   await clients.bonnix.query('TRUNCATE stueberl.fixture; '+fixtureRows.replaceAll('INSERT INTO stueberl.fixture VALUES','INSERT INTO stueberl.fixture(id,label,created,amount,bytes,document) VALUES'));
  });
  await t.test('original column metadata and runtime credential/authority changes are rejected',async()=>{
   await clients.bonnix.query('ALTER TABLE stueberl.fixture ALTER COLUMN label TYPE varchar(100)');
   await assert.rejects(observe(),denied('VEREIN_CLONE_ORIGINAL_COLUMN_CHANGED'));
   await clients.bonnix.query('ALTER TABLE stueberl.fixture ALTER COLUMN label TYPE text');
   await clients.bonnix.query('ALTER ROLE stueberl_user CREATEDB');
   await assert.rejects(observe(),denied('VEREIN_CLONE_CREDENTIALS_CHANGED'));
   await clients.bonnix.query('ALTER ROLE stueberl_user NOCREATEDB');
   await clients.bonnix.query("ALTER ROLE stueberl_user PASSWORD 'PRIVATE_FIXTURE_CREDENTIAL'");
   await assert.rejects(observe(),denied('VEREIN_CLONE_CREDENTIALS_CHANGED'));
   await clients.bonnix.query('ALTER ROLE stueberl_user PASSWORD NULL');
  });
  await t.test('caller transactions are never committed and PostgreSQL errors are sanitized',async()=>{
   await clients.bonnix.query('BEGIN READ ONLY');
   await assert.rejects(observe(),denied('VEREIN_CLONE_IDLE_CLIENTS_REQUIRED'));
   assert.equal(clients.bonnix.getTransactionStatus(),'T');await clients.bonnix.query('ROLLBACK');
   let readOnly=false;
   const wrapped:VereinCloneClient={getTransactionStatus:()=>clients.bonnix.getTransactionStatus(),query:(async(sql:string)=>{
    if(sql.startsWith("SELECT jsonb_build_object('count'")){
     readOnly=(await clients.bonnix.query('SHOW transaction_read_only')).rows[0].transaction_read_only==='on';
     throw Error('PRIVATE_FIXTURE_ROW PRIVATE_FIXTURE_CREDENTIAL');
    }
    return clients.bonnix.query(sql);
   }) as pg.Client['query']};
   await assert.rejects(observeVereinClone({clients:{...clients,bonnix:wrapped},sourceBaseline:baseline}),(error:any)=>{
    assert.equal(error.code,'VEREIN_CLONE_READ_FAILED');
    assert.equal(String(error).includes('PRIVATE_FIXTURE'),false);assert.equal('cause' in error,false);return true;
   });
   assert.equal(readOnly,true);
   for(const client of Object.values(clients))assert.equal(client.getTransactionStatus(),'I');
   assert.equal((await observe()).databases.bonnix.preserved,true);
  });
  await t.test('baseline data is snapshotted before awaiting and clients cannot be observed concurrently',async()=>{
   const mutable=structuredClone(baseline);let resume!:()=>void,entered!:()=>void;
   const gate=new Promise<void>(resolve=>{resume=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
   const wrapped:VereinCloneClient={getTransactionStatus:()=>clients.bonnix.getTransactionStatus(),query:(async(sql:string)=>{
    if(sql.startsWith('BEGIN')){entered();await gate;}
    return clients.bonnix.query(sql);
   }) as pg.Client['query']};
   const selected={...clients,bonnix:wrapped};
   const first=observeVereinClone({clients:selected,sourceBaseline:mutable});await started;
   mutable.databases.bonnix.rows['stueberl.fixture'].sha256='f'.repeat(64);
   await assert.rejects(observeVereinClone({clients:selected,sourceBaseline:baseline}),denied('VEREIN_CLONE_IDLE_CLIENTS_REQUIRED'));
   resume();assert.equal((await first).databases.bonnix.preserved,true);
  });
  await t.test('unsupported identifiers, absent full fingerprints and non-PG18 baselines fail before SQL',async()=>{
   let queries=0;
   const makeClient=()=>({getTransactionStatus:()=>'I',query:async()=>{queries++;throw Error('SQL_MUST_NOT_RUN');}} as unknown as VereinCloneClient);
   const selected={bonnix:makeClient(),bonnix_redundant:makeClient()};
   const badName=structuredClone(baseline);badName.databases.bonnix.columns[0].name='x";DROP TABLE fixture;--';
   await assert.rejects(observeVereinClone({clients:selected,sourceBaseline:badName}),denied('VEREIN_CLONE_IDENTIFIER_INVALID'));
   const missing=structuredClone(baseline);delete missing.databases.bonnix.rows['stueberl.fixture'];
   await assert.rejects(observeVereinClone({clients:selected,sourceBaseline:missing}),denied('VEREIN_CLONE_BASELINE_ROWS_REQUIRED'));
   const wrongMajor=structuredClone(baseline);wrongMajor.databases.bonnix.identity.postgresVersion=160000;
   await assert.rejects(observeVereinClone({clients:selected,sourceBaseline:wrongMajor}),denied('VEREIN_CLONE_CATALOGUE_INVALID'));
   assert.equal(queries,0);
  });
 }finally{try{await clone?.close();}finally{await source.close();}}
});
