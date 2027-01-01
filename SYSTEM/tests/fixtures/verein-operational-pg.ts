import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import EmbeddedPostgres from 'embedded-postgres';

export const VEREIN_OPERATIONAL_DATABASES=['bonnix','bonnix_redundant'] as const;
export type VereinOperationalDatabase=typeof VEREIN_OPERATIONAL_DATABASES[number];
export type VereinOperationalClients=Record<VereinOperationalDatabase,pg.Client>;
export const OPERATION_ID='11111111-1111-4111-8111-111111111111';
export const PLAN_SHA256='a'.repeat(64);
export const UPGRADE_ID='20261230-fixture-upgrade-v1';
export const UPGRADE_SHA256='b'.repeat(64);
export const SOURCE_STREAM_ID='22222222-2222-4222-8222-222222222222';
export const TARGET_STREAM_ID='33333333-3333-4333-8333-333333333333';
export const RESTORE_TIME='2026-12-30T12:34:56.789Z';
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

const schemaSql=`
 CREATE SCHEMA core AUTHORIZATION core_owner;
 CREATE SCHEMA stueberl AUTHORIZATION stueberl_owner;
 CREATE SCHEMA core_mirror AUTHORIZATION core_owner;
 CREATE SCHEMA stueberl_mirror AUTHORIZATION stueberl_owner;
 CREATE SCHEMA _bonni_restore;
 CREATE TYPE core."SecurityTwoFactorMethod" AS ENUM ('TOTP','RECOVERY_CODE','WEBAUTHN');
 CREATE TYPE core."SecurityTwoFactorChallengePurpose" AS ENUM ('LOGIN','SECURITY_SETTINGS','ADMIN_ELEVATION','DSGVO_SUBJECT_DATA_VIEW','DSGVO_SUBJECT_DATA_EXPORT','DSGVO_SUBJECT_DATA_DELETE','DSGVO_DELETION_RULE_UPDATE','MODULE_PRIVATE_DATA_ACCESS','ACCOUNT_RECOVERY_APPROVAL','ACCOUNT_RECOVERY_SUPPORT_CODE','ACCOUNT_RECOVERY_POLICY');
 CREATE TYPE core."SecurityTwoFactorChallengeStatus" AS ENUM ('PENDING','VERIFIED','CONSUMED','EXPIRED','FAILED','CANCELLED');
 CREATE TABLE core."Account"(id text PRIMARY KEY,"passwordHash" text NOT NULL,"credentialRevision" integer NOT NULL DEFAULT 0);
 CREATE TABLE core."Session"(id text PRIMARY KEY,"accountId" text NOT NULL,"tokenHash" text,"ipAddress" text,"userAgent" text,"terminalId" text,"credentialRevision" integer NOT NULL,"mfaVerifiedAt" timestamp(3),"mfaProviderId" text,"mfaMethod" text,"startedAt" timestamp(3) NOT NULL,"endedAt" timestamp(3));
 CREATE TABLE core."SecurityTwoFactorChallenge"(id text PRIMARY KEY,"accountId" text NOT NULL,purpose core."SecurityTwoFactorChallengePurpose" NOT NULL,method core."SecurityTwoFactorMethod" NOT NULL,"credentialId" text,status core."SecurityTwoFactorChallengeStatus" NOT NULL,attempts integer NOT NULL,"maxAttempts" integer NOT NULL,"providerId" text NOT NULL,"credentialRevision" integer NOT NULL,"accessScope" text,"moduleKey" text,"subjectId" text,"expiresAt" timestamp(3) NOT NULL,"verifiedAt" timestamp(3),"consumedAt" timestamp(3),"ipAddress" text,"userAgent" text,"metadataJson" jsonb,"createdAt" timestamp(3) NOT NULL,"updatedAt" timestamp(3) NOT NULL);
 CREATE TABLE core."InstalledModule"(key text PRIMARY KEY,version text NOT NULL,status text NOT NULL,"manifestJson" jsonb NOT NULL);
 CREATE TABLE core."BusinessFixture"(id text PRIMARY KEY,value text NOT NULL);
 CREATE TABLE core."DomainMessage"(id text PRIMARY KEY,"createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"payloadCiphertext" text);
 CREATE TABLE stueberl."ProductFixture"(id text PRIMARY KEY,name text NOT NULL,quantity integer NOT NULL);
 CREATE TABLE stueberl."StueberlRealtimeState"(scope text PRIMARY KEY,"streamId" uuid NOT NULL,revision bigint NOT NULL DEFAULT 0,"updatedAt" timestamp(3) NOT NULL);
 CREATE TABLE stueberl."StueberlRealtimeRestoreReceipt"("operationId" uuid PRIMARY KEY,"planSha256" text NOT NULL,scope text NOT NULL,"targetDatabaseOid" bigint NOT NULL,"sourceStreamId" uuid NOT NULL,"sourceRevision" bigint NOT NULL,"targetStreamId" uuid NOT NULL UNIQUE,"targetRevision" bigint NOT NULL,"completedAt" timestamp(3) NOT NULL);
 CREATE TABLE stueberl."_BonniRuntimeMigration"(id text PRIMARY KEY,sha256 text NOT NULL,"appliedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE _bonni_restore.completion(op_id uuid PRIMARY KEY,receipt jsonb NOT NULL);
`;

async function setupDatabase(client:pg.Client){
 await client.query(schemaSql);
 for(const domain of ['core','stueberl'])await client.query(`CREATE TABLE ${domain}_mirror.batch(id uuid PRIMARY KEY,position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,tx bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE TABLE ${domain}_mirror.change(position bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,batch_id uuid NOT NULL REFERENCES ${domain}_mirror.batch(id) ON DELETE CASCADE,"tableName" text NOT NULL,"beforeRow" jsonb,"afterRow" jsonb,spec jsonb NOT NULL);
  CREATE TABLE ${domain}_mirror.receipt(id uuid PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT clock_timestamp());`);
 await client.query(`INSERT INTO core."Account" VALUES('account-a','PRIVATE_FIXTURE_PASSWORD_HASH',3),('account-b','PRIVATE_FIXTURE_PASSWORD_HASH_B',4);
  INSERT INTO core."InstalledModule" VALUES('app.stueberlapp','0.2.2-x-DEV31+a','INSTALLED','{"fixture":"PRIVATE_FIXTURE_MANIFEST"}');
  INSERT INTO core."BusinessFixture" VALUES('business-a','PRIVATE_FIXTURE_BUSINESS');
  INSERT INTO core."DomainMessage" VALUES('message-a','2026-12-29 01:02:03.123','2026-12-29 01:02:03.123','PRIVATE_FIXTURE_CIPHERTEXT');
  INSERT INTO stueberl."ProductFixture" VALUES('product-a','PRIVATE_FIXTURE_PRODUCT',7);
  INSERT INTO core."Session"(id,"accountId","tokenHash","credentialRevision","startedAt","endedAt") VALUES
   ('session-open-a','account-a','PRIVATE_FIXTURE_TOKEN_A',3,'2026-12-29',NULL),
   ('session-open-b','account-b','PRIVATE_FIXTURE_TOKEN_B',4,'2026-12-29',NULL),
   ('session-closed','account-a','PRIVATE_FIXTURE_OLD_TOKEN',3,'2026-12-28','2026-12-28 01:00:00');
  INSERT INTO core."SecurityTwoFactorChallenge"(id,"accountId",purpose,method,status,attempts,"maxAttempts","providerId","credentialRevision","expiresAt","consumedAt","createdAt","updatedAt") VALUES
   ('challenge-login-pending','account-a','LOGIN','TOTP','PENDING',1,8,'local',3,'2026-12-31',NULL,'2026-12-29','2026-12-29'),
   ('challenge-login-verified','account-b','LOGIN','WEBAUTHN','VERIFIED',0,8,'local',4,'2026-12-31',NULL,'2026-12-29','2026-12-29'),
   ('challenge-login-consumed','account-a','LOGIN','TOTP','PENDING',0,8,'local',3,'2026-12-31','2026-12-29 01:00:00','2026-12-29','2026-12-29'),
   ('challenge-login-expired','account-a','LOGIN','TOTP','EXPIRED',0,8,'local',3,'2026-12-28',NULL,'2026-12-27','2026-12-28'),
   ('challenge-settings','account-a','SECURITY_SETTINGS','TOTP','PENDING',2,8,'local',3,'2026-12-31',NULL,'2026-12-29','2026-12-29');`);
 await client.query('INSERT INTO stueberl."StueberlRealtimeState" VALUES($1,$2,7,$3),($4,$5,9,$3)',[
  'stueberl.bar.open-tabs',SOURCE_STREAM_ID,'2026-12-29T00:00:00.000Z','stueberl.unrelated-scope','44444444-4444-4444-8444-444444444444']);
 await client.query('INSERT INTO stueberl."_BonniRuntimeMigration" VALUES($1,$2,$3)',[
  '20261211-stueberl-x-v1','a48dc6546d98c8f26957461a1d2f0c4fadc427a7ab66867131df39beefc8d830','2026-12-29T00:00:00.000Z']);
 // Owner metadata is identical in Source and Clone, without production roles.
 for(const domain of ['core','stueberl']){
  const tables=(await client.query('SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind=\'r\'',[domain])).rows;
  for(const table of tables)await client.query(`ALTER TABLE "${domain}"."${table.relname}" OWNER TO "${domain}_owner"`);
 }
}

/** Synthetic, private Source/Clone clusters. No Docker or product identity. */
async function createCluster(){
 const directory=await fs.mkdtemp(path.join(tmpdir(),'verein-operational-pg18-'));
 const listener=createServer();await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
 const port=(listener.address() as {port:number}).port;
 await new Promise<void>((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
 const password=randomBytes(24).toString('hex'),connections=new Set<pg.Client>();
 const server=new EmbeddedPostgres({databaseDir:path.join(directory,'pg'),user:'bonnix',password,port,
  persistent:false,autoRehydrateSymlinks:true,postgresFlags:['-h','127.0.0.1','-c','unix_socket_directories='],onLog(){},onError(){}});
 async function close(){
  try{await Promise.all([...connections].map(client=>client.end()));}
  finally{try{await server.stop();}finally{await fs.rm(directory,{recursive:true,force:true});}}
 }
 try{
  await server.initialise();await server.start();for(const name of VEREIN_OPERATIONAL_DATABASES)await server.createDatabase(name);
  async function connect(database:string){const client=new pg.Client({host:'127.0.0.1',port,user:'bonnix',password,database,connectionTimeoutMillis:10000});connections.add(client);await client.connect();return client;}
  const clients={bonnix:await connect('bonnix'),bonnix_redundant:await connect('bonnix_redundant')};
  await clients.bonnix.query('CREATE ROLE core_owner NOLOGIN NOINHERIT;CREATE ROLE core_user LOGIN NOINHERIT;CREATE ROLE stueberl_owner NOLOGIN NOINHERIT;CREATE ROLE stueberl_user LOGIN NOINHERIT');
  for(const client of Object.values(clients)){
   assert.equal(Math.floor((await client.query("SELECT current_setting('server_version_num')::integer AS version")).rows[0].version/10000),18);
   await setupDatabase(client);
  }
  return{clients,connect,close};
 }catch(error){await close();throw error;}
}

/** Same PostgreSQL JSONB-text multiset and catalogue as the Python probe. */
export async function captureOperationalProbe(clients:VereinOperationalClients){
 const databases:Record<string,any>={};
 for(const name of VEREIN_OPERATIONAL_DATABASES){
  const client=clients[name];await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try{
   await client.query("SET LOCAL timezone='UTC';SET LOCAL datestyle='ISO,MDY';SET LOCAL extra_float_digits=3;SET LOCAL bytea_output=hex");
   const catalogue=(await client.query(CATALOGUE_QUERY)).rows[0].jsonb_build_object;
   const rows:Record<string,unknown>={};
   for(const table of catalogue.tables.filter((table:any)=>['r','p'].includes(table.kind))){
    const columns=catalogue.columns.filter((column:any)=>column.schema===table.schema&&column.table===table.name).map((column:any)=>column.name);
    for(const value of [table.schema,table.name,...columns])assert.match(value,/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);
    const sql="SELECT jsonb_build_object('count',count(*),'sha256',encode(sha256(convert_to(COALESCE(string_agg(payload,E'\\n' ORDER BY payload),''),'UTF8')),'hex')) FROM (SELECT to_jsonb(original_columns)::text AS payload FROM (SELECT "
     +columns.map((column:string)=>'"'+column+'"').join(',')+' FROM "'+table.schema+'"."'+table.name+'") original_columns) hashed_rows;';
    rows[table.schema+'.'+table.name]={...(await client.query(sql)).rows[0].jsonb_build_object,columns};
   }
   databases[name]={...catalogue,rows};await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
 }
 return{schema:'bonni.verein-readonly-schema-probe/v1',readOnly:true,databases};
}

export async function createVereinOperationalPgFixture(){
 const source=await createCluster();let clone:Awaited<ReturnType<typeof createCluster>>|undefined;
 try{
  clone=await createCluster();const sourceBaseline=await captureOperationalProbe(source.clients),clients=clone.clients;
  return{sourceClients:source.clients,clients,sourceBaseline,
   async resetClone(){for(const client of Object.values(clients)){
    await client.query('DROP SCHEMA core,stueberl,core_mirror,stueberl_mirror,_bonni_restore CASCADE');await setupDatabase(client);
   }},
   async close(){try{await clone!.close();}finally{await source.close();}},
  };
 }catch(error){try{await clone?.close();}finally{await source.close();}throw error;}
}
