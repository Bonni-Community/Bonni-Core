import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { createPostgresRestoreDriver, createPostgresBackupDriver, type PostgresRestorePlan, type RestoreTargetInput } from '../apps/backend/scripts/backup/postgres-restore-driver.mjs';
import { createPg17TestServer } from './fixtures/pg17-restore-runtime.mjs';

const binary = process.env.BONNI_RESTORE_TEST_PG_BIN;
if(!binary||!path.isAbsolute(binary))throw Error('Set BONNI_RESTORE_TEST_PG_BIN to one real matching PostgreSQL server/client installation.');
const tools = { pgRestore: path.join(binary, 'pg_restore'), pgDump: path.join(binary, 'pg_dump'), psql: path.join(binary, 'psql') };
let password: string,connections:Set<pg.Client>,runtime:Awaited<ReturnType<typeof createPg17TestServer>>;
let directory: string, port: number, sequence = 0;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const url = (database: string, user = 'restore_admin') => `postgresql://${user}:${password}@127.0.0.1:${port}/${database}?sslmode=disable`;
async function connect(database = 'postgres', user = 'restore_admin') {return runtime.connect(database,user);}
const command=(filename:string,args:string[],database='postgres')=>runtime.run(filename,args,database);
before(async()=>{runtime=await createPg17TestServer({binRoot:binary});directory=runtime.directory;port=runtime.port;password=runtime.password;connections=runtime.connections;});
after(async()=>{await runtime?.close();});
async function fixture(count = 1) {
  const n=++sequence, admin=await connect(), owner=`restore_owner_${n}`, runtime=`restore_user_${n}`;
  await admin.query(`CREATE ROLE ${owner} NOLOGIN NOINHERIT;CREATE ROLE ${runtime} LOGIN NOINHERIT PASSWORD '${password}'`);
  const targets: RestoreTargetInput[]=[];
  for(let i=0;i<count;i++){
    const database=`restore_case_${n}_${i}`, domain=i===0?'core':'stueberl';
    await admin.query(`CREATE DATABASE ${database} OWNER ${owner} TEMPLATE template0`);
    await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC;GRANT CONNECT ON DATABASE ${database} TO ${runtime}`);
    await admin.query(`ALTER DATABASE ${database} SET idle_in_transaction_session_timeout='17s';ALTER DATABASE ${database} SET search_path TO ${domain},public;ALTER ROLE ${runtime} IN DATABASE ${database} SET statement_timeout='19s'`);
    const data=await connect(database);
    await data.query(`CREATE SCHEMA ${domain} AUTHORIZATION ${owner};SET ROLE ${owner};ALTER DEFAULT PRIVILEGES IN SCHEMA ${domain} GRANT REFERENCES ON TABLES TO ${runtime};CREATE TYPE ${domain}.record_status AS ENUM('OPEN','DONE');CREATE TABLE ${domain}.records(id SERIAL PRIMARY KEY,amount NUMERIC(18,2),private_note TEXT);INSERT INTO ${domain}.records VALUES(1,11.50,'synthetic-private');CREATE VIEW ${domain}.amounts AS SELECT id,amount FROM ${domain}.records;CREATE FUNCTION ${domain}.owner_probe() RETURNS INT LANGUAGE SQL SECURITY DEFINER AS 'SELECT 42';REVOKE ALL ON FUNCTION ${domain}.owner_probe() FROM PUBLIC;GRANT EXECUTE ON FUNCTION ${domain}.owner_probe() TO ${runtime};GRANT USAGE ON SCHEMA ${domain} TO ${runtime};GRANT SELECT(id,amount),UPDATE(amount) ON ${domain}.records TO ${runtime};RESET ROLE`);
    if(domain==='stueberl')await data.query(`SET ROLE ${owner};CREATE TABLE stueberl.generation(id INT PRIMARY KEY,stream_id UUID,revision BIGINT,rotations INT,op_id UUID);INSERT INTO stueberl.generation VALUES(1,'${randomUUID()}',42,0,NULL);RESET ROLE`);
    await data.end();connections.delete(data);
    const dumpPath=path.join(directory,database+'.dump');await command(tools.pgDump,['--format=custom','--no-owner','--no-privileges','--file',dumpPath],database);
    targets.push({key:'target_'+i,database,dumpPath,dumpSha256:hash(await readFile(dumpPath)),domains:[domain]});
    const current=await connect(database);await current.query(`UPDATE ${domain}.records SET amount=99.99`);await current.end();connections.delete(current);
  }
  return{admin,targets,owner,runtime};
}
async function planFor(driver: ReturnType<typeof createPostgresRestoreDriver>,targets: RestoreTargetInput[]):Promise<PostgresRestorePlan>{return{opId:randomUUID(),planHash:hash(randomUUID()),manifestHash:hash(randomUUID()),targets:await driver.inspect(targets)};}

test('real inspect rejects routing aliases and prepared transactions without mutating target databases',async()=>{
  const f=await fixture();for(const alias of ['host=other','port=5433','user=other','ssl=true','sslmode=verify-full','schema=core&schema=public'])assert.throws(()=>createPostgresRestoreDriver({maintenanceUrl:url('postgres')+'&'+alias,tools}),{code:'RESTORE_MAINTENANCE_URL_INVALID'});
  await assert.rejects(createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools:{...tools,pgRestore:path.join(directory,'missing-pg_restore')}}).inspect(f.targets),{code:'ENOENT'});
  await assert.rejects(createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools:{...tools,pgRestore:tools.pgDump}}).inspect(f.targets),{code:'RESTORE_POSTGRES_TOOL_MAJOR_MISMATCH'});
  assert.equal((await f.admin.query('SELECT datallowconn FROM pg_database WHERE datname=$1',[f.targets[0]!.database])).rows[0].datallowconn,true);
  const client=await connect(f.targets[0]!.database);await client.query("BEGIN;UPDATE core.records SET amount=7;PREPARE TRANSACTION 'held_restore_probe'");
  const driver=createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools});
  try{await assert.rejects(driver.inspect(f.targets),{code:'RESTORE_PREPARED_TRANSACTIONS_PRESENT'});}finally{await client.query("ROLLBACK PREPARED 'held_restore_probe'");}
  const inspected=await driver.inspect(f.targets);assert.equal(inspected.length,1);assert.equal(inspected[0]!.owner,f.owner);
  assert.equal((await f.admin.query('SELECT datallowconn FROM pg_database WHERE datname=$1',[f.targets[0]!.database])).rows[0].datallowconn,true);
});

test('real full-dump restore fences old/external writers, rotates in the stage TX and recovers lost stage/catalog checkpoints by receipts/OIDs',async()=>{
  const f=await fixture(2), script=path.join(directory,'rotate.sql');
  await writeFile(script,"UPDATE stueberl.generation SET stream_id=:'restore_target_uuid'::uuid,rotations=rotations+1,op_id=:'restore_operation_id'::uuid WHERE id=1;",{mode:0o600});
  let loseStage=true,losePublish=true,loseIntent=true;
  const config={maintenanceUrl:url('postgres'),tools,beforeReceipt:async({target}:{target:{domains:readonly string[]}})=>target.domains.includes('stueberl')?[{path:script,sha256:hash(await readFile(script))}]:[],checkpoint:async(event:Readonly<Record<string,unknown>>)=>{if(event.phase==='stage-committed'&&event.key==='target_1'&&loseStage){loseStage=false;throw Error('SIMULATED_STAGE_CHECKPOINT_LOSS');}if(event.phase==='catalog-commit-intent'&&loseIntent){loseIntent=false;throw Error('SIMULATED_CATALOG_INTENT_LOSS');}if(event.phase==='catalog-committed'&&losePublish){losePublish=false;throw Error('SIMULATED_CATALOG_CHECKPOINT_LOSS');}}};
  let driver=createPostgresRestoreDriver(config);const plan=await planFor(driver,f.targets);let release=await driver.acquire(plan);
  try{
    const old=await connect(f.targets[0]!.database,f.runtime);await driver.fence(plan);
    await assert.rejects(connect(f.targets[0]!.database,f.runtime),(error:unknown)=>(error as {code?:string}).code==='55000');
    assert.equal(await driver.publicationState(plan,[]),'original');await assert.rejects(old.query('UPDATE core.records SET amount=123'));await old.end();connections.delete(old);
    const staged=[await driver.stage(plan,plan.targets[0]!)];
    await assert.rejects(driver.stage(plan,plan.targets[1]!),/SIMULATED_STAGE_CHECKPOINT_LOSS/);
    staged.push(await driver.stage(plan,plan.targets[1]!));
    const generation=await connect(staged[1]!.shadowDatabase);assert.equal((await generation.query('SELECT rotations FROM stueberl.generation')).rows[0].rotations,1);await generation.end();connections.delete(generation);
    await assert.rejects(driver.publish(plan,staged),/SIMULATED_CATALOG_INTENT_LOSS/);
    assert.equal(await driver.publicationState(plan,staged),'original');
    await assert.rejects(driver.publish(plan,staged),/SIMULATED_CATALOG_CHECKPOINT_LOSS/);
    await release();driver=createPostgresRestoreDriver(config);release=await driver.acquire(plan);
    assert.equal(await driver.publicationState(plan,staged),'published');assert.equal((await driver.verify(plan,staged)).verified,true);
    const runtime=await connect(f.targets[0]!.database,f.runtime);assert.equal((await runtime.query('SELECT amount FROM core.records')).rows[0].amount,'11.50');
    assert.equal((await runtime.query('SHOW idle_in_transaction_session_timeout')).rows[0].idle_in_transaction_session_timeout,'17s');assert.equal((await runtime.query('SHOW statement_timeout')).rows[0].statement_timeout,'19s');
    assert.equal((await runtime.query('SHOW search_path')).rows[0].search_path,'core, public');
    await assert.rejects(runtime.query('SELECT private_note FROM core.records'),(error:unknown)=>(error as {code?:string}).code==='42501');
    await assert.rejects(runtime.query('UPDATE _bonni_restore.completion SET receipt=\'{}\''),(error:unknown)=>(error as {code?:string}).code==='42501');
    await runtime.query('UPDATE core.records SET amount=12.50');
    assert.equal((await runtime.query('SELECT core.owner_probe() AS value')).rows[0].value,42);
    const active=await connect(f.targets[1]!.database);await active.query('UPDATE stueberl.generation SET revision=revision+1;CREATE TABLE stueberl.normal_migration(id INT)');
    assert.equal((await driver.verify(plan,staged)).verified,true,'ordinary post-completion data/migrations must remain valid');
    await active.query("UPDATE _bonni_restore.completion SET receipt='{}' WHERE op_id=$1",[plan.opId]);
    await assert.rejects(driver.verify(plan,staged),{code:'RESTORE_COMPLETION_MISMATCH'});
    await active.query('UPDATE _bonni_restore.completion SET receipt=$1::jsonb WHERE op_id=$2',[JSON.stringify(staged[1]!.receipt),plan.opId]);
    const quarantines=await f.admin.query('SELECT oid,datallowconn FROM pg_database WHERE oid=ANY($1::oid[])',[plan.targets.map(item=>item.originalOid)]);assert.ok(quarantines.rows.every(row=>row.datallowconn===false));
  }finally{await release();}
});

test('app SQL append failure rolls back restored data and receipt together and leaves originals fenced/intact',async()=>{
  const f=await fixture(), script=path.join(directory,'fail.sql');await writeFile(script,'SELECT 1/0;',{mode:0o600});
  const driver=createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools,beforeReceipt:async()=>[{path:script,sha256:hash(await readFile(script))}]});
  const plan=await planFor(driver,f.targets),release=await driver.acquire(plan);
  try{await driver.fence(plan);await assert.rejects(driver.stage(plan,plan.targets[0]!),{code:'RESTORE_TOOL_FAILED'});assert.equal(await driver.publicationState(plan,[]),'original');
    const original=(await f.admin.query('SELECT datallowconn FROM pg_database WHERE oid=$1',[plan.targets[0]!.originalOid])).rows[0];assert.equal(original.datallowconn,false);
    const shadow=(await f.admin.query("SELECT datname FROM pg_database WHERE shobj_description(oid,'pg_database')::text LIKE $1",['%'+plan.opId+'%'])).rows[0].datname;
    const staged=await connect(shadow);assert.equal((await staged.query("SELECT to_regclass('core.records') AS business,to_regclass('_bonni_restore.completion') AS receipt")).rows[0].business,null);assert.equal((await staged.query("SELECT to_regclass('_bonni_restore.completion') AS receipt")).rows[0].receipt,null);
  }finally{await release();}
});

test('new backup intent clones fenced databases, makes real full archives and releases originals only explicitly after verification',async()=>{
  const f=await fixture(2),driver=createPostgresBackupDriver({maintenanceUrl:url('postgres'),tools});
  const targets=await driver.inspect(f.targets.map(({key,database,domains})=>({key,database,domains})));
  assert.equal('dumpSha256'in targets[0]!,false);
  const plan={opId:randomUUID(),profileHash:hash(randomUUID()),targets},release=await driver.acquire(plan);
  try{await driver.fence(plan);const outputs=path.join(directory,'capture');await mkdir(outputs,{mode:0o700});
    const receipts=[];for(const target of targets)receipts.push(await driver.snapshot(plan,target,path.join(outputs,target.key+'.dump')));
    assert.equal((await driver.verify(plan,receipts)).verified,true);
    await assert.rejects(connect(targets[0]!.database,f.runtime),(error:unknown)=>(error as {code?:string}).code==='55000');
    const replay=await driver.snapshot(plan,targets[0]!,path.join(outputs,targets[0]!.key+'.dump'));assert.deepEqual(replay,receipts[0]);
    await driver.releaseOriginalConnections(plan);const live=await connect(targets[0]!.database,f.runtime);assert.equal((await live.query('SELECT amount FROM core.records')).rows[0].amount,'99.99');
    await live.query('UPDATE core.records SET amount=100.01');await driver.releaseOriginalConnections(plan);assert.equal((await driver.verify(plan,receipts)).verified,true);assert.equal((await live.query('SELECT amount FROM core.records')).rows[0].amount,'100.01','release retry must not rewind writes or recapture');
  }finally{await release();}
});

test('real hash, snapshot-output and private-receipt mismatches fail closed without overwriting an existing artifact',async()=>{
  const f=await fixture();
  const literalName='restore%2f_literal_'+sequence;await f.admin.query(`ALTER DATABASE ${f.targets[0]!.database} RENAME TO "${literalName}"`);f.targets[0]!.database=literalName;
  const driver=createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools}),plan=await planFor(driver,f.targets),release=await driver.acquire(plan);
  try{
    await driver.fence(plan);
    await writeFile(f.targets[0]!.dumpPath,'tampered synthetic archive',{mode:0o600});
    await assert.rejects(driver.stage(plan,plan.targets[0]!),{code:'RESTORE_INPUT_HASH_MISMATCH'});
    const output=path.join(directory,'existing.dump');await writeFile(output,'existing synthetic bytes',{mode:0o600});
    await assert.rejects(driver.snapshot(plan,plan.targets[0]!,output),{code:'RESTORE_SNAPSHOT_OUTPUT_EXISTS'});
    assert.equal(await readFile(output,'utf8'),'existing synthetic bytes');
    assert.equal(await driver.publicationState(plan,[]),'original');
    assert.equal((await f.admin.query('SELECT datallowconn FROM pg_database WHERE oid=$1',[plan.targets[0]!.originalOid])).rows[0].datallowconn,false);
  }finally{await release();}
});

test('fixed app helpers require exact object, owning-schema role and nonowner grants; stale dump objects and wider grants cannot publish',async()=>{
  for(const variant of ['allowed','old-dump','undeclared','wide-grant','foreign-owner','stale-dump'] as const){
    const f=await fixture(),script=path.join(directory,'helper-'+variant+'.sql');
    if(variant==='stale-dump'){
      const source=await connect(f.targets[0]!.database);await source.query('CREATE TABLE core.stale_dump_object(id INT)');
      await command(tools.pgDump,['--format=custom','--no-owner','--no-privileges','--file',f.targets[0]!.dumpPath],f.targets[0]!.database);
      f.targets[0]!.dumpSha256=hash(await readFile(f.targets[0]!.dumpPath));await source.query('DROP TABLE core.stale_dump_object');await source.end();connections.delete(source);
    }
    await writeFile(script,`CREATE TABLE core.fixed_restore_marker(id INT PRIMARY KEY);ALTER TABLE core.fixed_restore_marker OWNER TO ${f.owner};GRANT SELECT${variant==='wide-grant'?',INSERT':''} ON core.fixed_restore_marker TO ${f.runtime};${variant==='undeclared'?'CREATE TABLE core.unexpected_marker(id INT);':''}`,{mode:0o600});
    if(variant==='old-dump'){const live=await connect(f.targets[0]!.database);await live.query(`CREATE TABLE core.fixed_restore_marker(id INT PRIMARY KEY);ALTER TABLE core.fixed_restore_marker OWNER TO ${f.owner};GRANT SELECT ON core.fixed_restore_marker TO ${f.runtime}`);await live.end();connections.delete(live);}
    const extraObjects=[{kind:'table' as const,schema:'core',name:'fixed_restore_marker',arguments:'',owner:variant==='foreign-owner'?'restore_admin':f.owner,grants:[{grantee:f.runtime,privilege:'SELECT',grantable:false as const}]}];
    const driver=createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools,beforeReceipt:async()=>[{path:script,sha256:hash(await readFile(script)),extraObjects}]}),plan=await planFor(driver,f.targets),release=await driver.acquire(plan);
    try{
      await driver.fence(plan);
      if(variant==='allowed'||variant==='old-dump'){const staged=await driver.stage(plan,plan.targets[0]!);assert.deepEqual((await driver.stage(plan,plan.targets[0]!)).receipt,staged.receipt);await driver.publish(plan,[staged]);assert.equal((await driver.verify(plan,[staged])).verified,true);}
      else{await assert.rejects(driver.stage(plan,plan.targets[0]!),{code:variant==='foreign-owner'?'RESTORE_APP_SECURITY_OWNER_INVALID':variant==='stale-dump'?'RESTORE_TOOL_FAILED':'RESTORE_UNDECLARED_RESTORED_OBJECT'});assert.equal(await driver.publicationState(plan,[]),'original');assert.equal((await f.admin.query('SELECT datallowconn FROM pg_database WHERE oid=$1',[plan.targets[0]!.originalOid])).rows[0].datallowconn,false);}
    }finally{await release();}
  }
});

test('deferred publication keeps all new names/OIDs closed across process loss and releases only verified publications idempotently',async()=>{
  const f=await fixture(2);let loseRelease=true;
  const config={maintenanceUrl:url('postgres'),tools,deferRelease:true,checkpoint:async(event:Readonly<Record<string,unknown>>)=>{if(event.phase==='connections-released'&&loseRelease){loseRelease=false;throw Error('SIMULATED_RELEASE_CHECKPOINT_LOSS');}}};
  let driver=createPostgresRestoreDriver(config);const plan=await planFor(driver,f.targets);let release=await driver.acquire(plan);
  try{
    await driver.fence(plan);const staged=[];for(const target of plan.targets)staged.push(await driver.stage(plan,target));
    await driver.publish(plan,staged);assert.equal(await driver.publicationState(plan,staged),'published');assert.equal(await driver.releaseState(plan,staged),'closed');
    assert.equal((await driver.verifyPublication(plan,staged)).verified,true);await assert.rejects(driver.verify(plan,staged),{code:'RESTORE_PUBLICATION_NOT_RELEASED'});
    for(const target of plan.targets)await assert.rejects(connect(target.database,f.runtime),(error:unknown)=>(error as {code?:string}).code==='55000');
    await release();driver=createPostgresRestoreDriver(config);release=await driver.acquire(plan);assert.equal(await driver.releaseState(plan,staged),'closed');
    await assert.rejects(driver.releasePublished(plan,staged),/SIMULATED_RELEASE_CHECKPOINT_LOSS/);assert.equal(await driver.releaseState(plan,staged),'released');
    const active=await connect(f.targets[0]!.database,f.runtime);await active.query('UPDATE core.records SET amount=131.25');
    await driver.releasePublished(plan,staged);assert.equal((await driver.verify(plan,staged)).verified,true);assert.equal((await active.query('SELECT amount FROM core.records')).rows[0].amount,'131.25');
    const closed=await f.admin.query('SELECT oid,datallowconn FROM pg_database WHERE oid=ANY($1::oid[])',[plan.targets.map(target=>target.originalOid)]);assert.ok(closed.rows.every(row=>!row.datallowconn));
  }finally{await release();}
});

test('private rollback inventory keeps a real safety archive of new live objects while restoring the sealed older schema',async()=>{
  const f=await fixture(),driver=createPostgresRestoreDriver({maintenanceUrl:url('postgres'),tools}),old=(await driver.inspect(f.targets))[0]!;
  const data=await connect(f.targets[0]!.database);await data.query(`CREATE TABLE core.new_release_table(id INT PRIMARY KEY,value TEXT);ALTER TABLE core.new_release_table OWNER TO ${f.owner};INSERT INTO core.new_release_table VALUES(1,'new committed value')`);await data.end();connections.delete(data);
  const current=(await driver.inspect(f.targets))[0]!,target={...current,captureSecurity:current.security,captureSecurityHash:current.securityHash,security:old.security,securityHash:old.securityHash};
  const plan={opId:randomUUID(),planHash:hash(randomUUID()),manifestHash:hash(randomUUID()),targets:[target]},release=await driver.acquire(plan);
  try{
    await driver.fence(plan);const safety=path.join(directory,'new-live-safety.dump');await driver.snapshot(plan,target,safety);
    assert.match(await runtime.run(tools.pgRestore,['--list',safety],'postgres',true),/new_release_table/);
    const staged=await driver.stage(plan,target);await driver.publish(plan,[staged]);assert.equal((await driver.verify(plan,[staged])).verified,true);
    const restored=await connect(target.database);assert.equal((await restored.query("SELECT to_regclass('core.new_release_table') AS table_name")).rows[0].table_name,null);assert.equal((await restored.query('SELECT amount FROM core.records')).rows[0].amount,'11.50');
  }finally{await release();}
});
