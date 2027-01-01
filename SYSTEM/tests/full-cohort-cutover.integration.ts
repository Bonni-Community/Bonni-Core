import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createPg17TestServer} from './fixtures/pg17-restore-runtime.mjs';
import {installRestoreAuthenticationModels} from './fixtures/restore-auth-models.js';
import {createFullCohortCutover} from '../apps/backend/scripts/backup/full-cohort-cutover.mjs';

test('real full-cohort cutover captures sealed original inventory, rolls back a newer schema through the owning coordinator and resumes without data replay',{timeout:120000},async()=>{
 const server=await createPg17TestServer(),root=await mkdtemp(path.join(tmpdir(),'bonni-cutover-real-'));
 try{
  const admin=await server.connect();await admin.query(`CREATE ROLE core_owner NOLOGIN NOINHERIT;CREATE ROLE core_user LOGIN NOINHERIT PASSWORD '${server.password}'`);await admin.query('CREATE DATABASE cutover_core OWNER core_owner TEMPLATE template0');await admin.query('REVOKE ALL ON DATABASE cutover_core FROM PUBLIC;GRANT CONNECT ON DATABASE cutover_core TO core_user');
  const original=await server.connect('cutover_core');await original.query(`CREATE SCHEMA core AUTHORIZATION core_owner;SET ROLE core_owner;CREATE TABLE core.records(id INT PRIMARY KEY,value TEXT NOT NULL);INSERT INTO core.records VALUES(1,'saved');GRANT USAGE ON SCHEMA core TO core_user;GRANT SELECT,INSERT,UPDATE,DELETE ON core.records TO core_user;RESET ROLE`);await installRestoreAuthenticationModels(original);await original.end();server.connections.delete(original);
  const storage=path.join(root,'storage'),configuration=path.join(root,'configuration'),run=path.join(root,'run-system'),control=path.join(root,'private','control'),profileFile=path.join(root,'private','profile.json'),program=path.join(root,'program'),snapshots=path.join(root,'snapshots'),results=path.join(root,'results');
  for(const directory of [storage,configuration,run,control,program,snapshots,results])await mkdir(directory,{recursive:true,mode:0o700});
  await mkdir(path.join(storage,'system','backups'),{recursive:true,mode:0o700});
  await writeFile(path.join(storage,'value.txt'),'saved',{mode:0o600});await writeFile(path.join(configuration,'value.txt'),'saved',{mode:0o600});await writeFile(path.join(program,'CORE-INTEGRITY.json'),JSON.stringify({fixture:'actual fixed test image'}),{mode:0o600});
  const profile={schemaVersion:1,protocol:'bonni.restore-maintenance/v1',maintenanceUrl:server.maintenanceUrl,tools:server.tools,storageRoot:storage,configurationRoot:configuration,runSystemRoot:run,backupRoot:path.join(storage,'system','backups'),targets:[{key:'core',database:'cutover_core',domains:['core'],bindings:[{domain:'core',target:'normal',schema:'core',role:'core_user'}]}]};
  await writeFile(profileFile,JSON.stringify(profile),{mode:0o600});
  const url=`postgresql://core_user:${server.password}@127.0.0.1:${server.port}/cutover_core?schema=core&sslmode=disable`,context={profileFile,controlRoot:control,storageRoot:storage,gateFile:path.join(root,'gate','launch.json'),coreVersion:'0.1.23',environment:{DATABASE_URL:url,SERVER_DATABASE_URL:url}};
  let stopped=true;const options={context,snapshotBase:snapshots,resultBase:results,programRoot:program,imageId:'sha256:'+'1'.repeat(64),verifyWritersStopped:async()=>{assert.equal(stopped,true,'all owning writers must remain stopped');}};
  let adapter=createFullCohortCutover(options);const intent={snapshotId:'cutover-real-0001',workflowId:'workflow-real-0001',backupId:'backup-existing-point',currentVersion:'0.1.23'};
  const captured=await adapter.create(intent);assert.equal(captured.ok,true);
  const manifest=JSON.parse(await readFile(path.join(snapshots,'snapshot-'+intent.snapshotId,'manifest.json'),'utf8'));
  const coreDump=manifest.restoreTopology.physicalDatabases[0];assert.equal(manifest.files.find((f:{path:string})=>f.path==='database/database.dump').sha256,coreDump.dumpSha256);
  const newer=await server.connect('cutover_core');await newer.query(`UPDATE core.records SET value='new accepted state';CREATE TABLE core.new_release_table(id INT PRIMARY KEY);ALTER TABLE core.new_release_table OWNER TO core_owner;INSERT INTO core.new_release_table VALUES(1)`);await newer.end();server.connections.delete(newer);await writeFile(path.join(storage,'value.txt'),'changed');await writeFile(path.join(configuration,'value.txt'),'changed');
  const restore={...intent,restoreAttemptId:'restore-real-0001',manifestSha256:captured.manifestSha256};assert.equal((await adapter.restore(restore)).ok,true);
  const restored=await server.connect('cutover_core');assert.equal((await restored.query('SELECT value FROM core.records')).rows[0].value,'saved');assert.equal((await restored.query("SELECT to_regclass('core.new_release_table') AS value")).rows[0].value,null);assert.equal((await restored.query('SELECT count(*)::int AS count FROM core."Session" WHERE "endedAt" IS NULL')).rows[0].count,0);
  assert.equal(await readFile(path.join(storage,'value.txt'),'utf8'),'saved');assert.equal(await readFile(path.join(configuration,'value.txt'),'utf8'),'saved');
  await restored.query("UPDATE core.records SET value='after completion'");adapter=createFullCohortCutover(options);assert.equal((await adapter.restore(restore)).ok,true);assert.equal((await restored.query('SELECT value FROM core.records')).rows[0].value,'after completion','identical resume must not replay old files or data');
  stopped=false;await assert.rejects(adapter.restore(restore));
  const completion=JSON.parse(await readFile(path.join(results,intent.snapshotId+'.json'),'utf8'));assert.equal(completion.manifestSha256,captured.manifestSha256);assert.equal(completion.restoreAttemptId,restore.restoreAttemptId);
  assert.equal(createHash('sha256').update(await readFile(path.join(program,'CORE-INTEGRITY.json'))).digest('hex'),JSON.parse(await readFile(context.gateFile,'utf8')).programSha256);
  stopped=true;await writeFile(path.join(storage,'system','native-capture-present'),'bonni.capture.external-writer/v1\n',{mode:0o600});await assert.rejects(adapter.create(intent),{code:'CAPTURE_EXTERNAL_QUIESCENCE_REQUIRED'});
 }finally{await server.close();await rm(root,{recursive:true,force:true});}
});
