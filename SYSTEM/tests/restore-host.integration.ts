import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomBytes, createCipheriv, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, fork, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import pg from 'pg';
import { executeHostBackup, createHostRestoreRuntime, readRestoreMaintenanceProfile, inspectHostRestoreCapability, type HostRestoreContext } from '../apps/backend/scripts/backup/restore-host-runtime.mjs';
import { createPostgresCohortRestoreDriver, createPostgresCohortBackupDriver } from '../apps/backend/scripts/backup/postgres-cohort-driver.mjs';

const binary = process.env.BONNI_RESTORE_TEST_PG_BIN;
if (!binary || !path.isAbsolute(binary)) throw Error('A real matching private PostgreSQL server/client installation is required.');
const tools = { psql: path.join(binary, 'psql'), pgRestore: path.join(binary, 'pg_restore'), pgDump: path.join(binary, 'pg_dump') };
const password = randomBytes(24).toString('hex'), master = randomBytes(32).toString('hex');
let root: string, port: number, server: ChildProcess;
const connections = new Set<pg.Client>();
const url = (database: string, role = 'restore_admin', schema?: string) => `postgresql://${role}:${password}@127.0.0.1:${port}/${encodeURIComponent(database)}?sslmode=disable` + (schema ? '&schema=' + schema : '');
async function connect(database = 'postgres', role = 'restore_admin') { const client = new pg.Client({ connectionString: url(database, role), connectionTimeoutMillis: 1000 }); client.on('error', () => {}); connections.add(client); await client.connect(); return client; }
async function close(client: pg.Client) { connections.delete(client); await client.end(); }
async function json(file: string, value: unknown, mode = 0o600) { await mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); await writeFile(file, JSON.stringify(value, null, 2) + '\n', { mode }); }
// Exact owning Session/Challenge columns and enum values from the actual
// firstparty Prisma models; the production participant checks this catalog.
async function coreAuthentication(client:pg.Client){await client.query(`SET ROLE core_owner;
 CREATE TYPE core."SecurityTwoFactorMethod" AS ENUM('TOTP','RECOVERY_CODE','WEBAUTHN');
 CREATE TYPE core."SecurityTwoFactorChallengePurpose" AS ENUM('LOGIN','SECURITY_SETTINGS','ADMIN_ELEVATION','DSGVO_SUBJECT_DATA_VIEW','DSGVO_SUBJECT_DATA_EXPORT','DSGVO_SUBJECT_DATA_DELETE','DSGVO_DELETION_RULE_UPDATE','MODULE_PRIVATE_DATA_ACCESS','ACCOUNT_RECOVERY_APPROVAL','ACCOUNT_RECOVERY_SUPPORT_CODE','ACCOUNT_RECOVERY_POLICY');
 CREATE TYPE core."SecurityTwoFactorChallengeStatus" AS ENUM('PENDING','VERIFIED','CONSUMED','EXPIRED','FAILED','CANCELLED');
 CREATE TABLE core."Account"(id TEXT PRIMARY KEY);
 CREATE TABLE core."SecurityTwoFactorCredential"(id TEXT PRIMARY KEY);
 INSERT INTO core."Account" VALUES('account');
 CREATE TABLE core."Session"(id TEXT PRIMARY KEY,"accountId" TEXT NOT NULL REFERENCES core."Account", "tokenHash" TEXT,"ipAddress" TEXT,"userAgent" TEXT,"terminalId" TEXT,"credentialRevision" INT NOT NULL DEFAULT -1,"mfaVerifiedAt" TIMESTAMP(3),"mfaProviderId" TEXT,"mfaMethod" TEXT,"startedAt" TIMESTAMP(3) NOT NULL DEFAULT(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),"endedAt" TIMESTAMP(3));
 CREATE TABLE core."SecurityTwoFactorChallenge"(id TEXT PRIMARY KEY,"accountId" TEXT NOT NULL REFERENCES core."Account",purpose core."SecurityTwoFactorChallengePurpose" NOT NULL,method core."SecurityTwoFactorMethod" NOT NULL DEFAULT 'TOTP',"credentialId" TEXT REFERENCES core."SecurityTwoFactorCredential",status core."SecurityTwoFactorChallengeStatus" NOT NULL DEFAULT 'PENDING',attempts INT NOT NULL DEFAULT 0,"maxAttempts" INT NOT NULL DEFAULT 8,"providerId" TEXT NOT NULL DEFAULT 'local',"credentialRevision" INT NOT NULL DEFAULT -1,"accessScope" TEXT,"moduleKey" TEXT,"subjectId" TEXT,"expiresAt" TIMESTAMP(3) NOT NULL,"verifiedAt" TIMESTAMP(3),"consumedAt" TIMESTAMP(3),"ipAddress" TEXT,"userAgent" TEXT,"metadataJson" JSONB,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'));
 INSERT INTO core."Session"(id,"accountId") VALUES('restored-session','account');
 INSERT INTO core."SecurityTwoFactorChallenge"(id,"accountId",purpose,status,"expiresAt") VALUES('restored-login','account','LOGIN','VERIFIED',(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+INTERVAL '1 hour'),('settings','account','SECURITY_SETTINGS','PENDING',(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+INTERVAL '1 hour');
 GRANT SELECT ON ALL TABLES IN SCHEMA core TO core_user;
 RESET ROLE;`);}
async function assertAuthenticationClosed(client:pg.Client){
 assert.equal((await client.query('SELECT "endedAt" IS NOT NULL AS closed FROM core."Session" WHERE id=$1',['restored-session'])).rows[0].closed,true);
 assert.deepEqual((await client.query('SELECT status,"consumedAt" IS NOT NULL AS consumed FROM core."SecurityTwoFactorChallenge" WHERE id=$1',['restored-login'])).rows[0],{status:'CANCELLED',consumed:true});
 assert.deepEqual((await client.query('SELECT status,"consumedAt" IS NOT NULL AS consumed FROM core."SecurityTwoFactorChallenge" WHERE id=$1',['settings'])).rows[0],{status:'PENDING',consumed:false});
}
async function command(executable: string, args: string[]) {
  const result = await new Promise<{code:number|null;diagnostic:string}>((resolve,reject) => {
    const child = spawn(executable,args,{env:{...process.env,CHECKPOINT_DISABLE:'1'},stdio:['ignore','ignore','pipe']}); let diagnostic='';
    child.stderr.on('data',chunk=>{if(diagnostic.length<16384)diagnostic+=String(chunk).replaceAll(password,'[test-secret]');});
    const timer=setTimeout(()=>child.kill('SIGTERM'),30000);child.once('error',reject);child.once('close',code=>{clearTimeout(timer);resolve({code,diagnostic});});
  }); assert.equal(result.code,0,result.diagnostic);
}
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bonni-host-restore-')); const listener=createServer();await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));port=(listener.address() as {port:number}).port;await new Promise<void>(resolve=>listener.close(()=>resolve()));
  const secret=path.join(root,'password');await writeFile(secret,password,{mode:0o600});
  await command(path.join(binary,'initdb'),['-D',path.join(root,'pg'),'--username=restore_admin','--pwfile='+secret,'--auth=scram-sha-256','--locale=C','--encoding=UTF8','--no-instructions']);
  server=spawn(path.join(binary,'postgres'),['-D',path.join(root,'pg'),'-h','127.0.0.1','-p',String(port),'-c','unix_socket_directories='],{stdio:['ignore','ignore','pipe']});
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('HOST_TEST_PG_TIMEOUT')),20000);server.stderr!.on('data',chunk=>{if(String(chunk).includes('ready to accept connections')){clearTimeout(timer);resolve();}});server.once('error',reject);server.once('exit',code=>{clearTimeout(timer);reject(Error('HOST_TEST_PG_EXIT:'+code));});});
});

test('three databases on two actual PostgreSQL servers stay closed across a lost catalog ACK and preserve separate local Core authority on resume', {timeout:120_000}, async t=>{
  type Server17 = {directory:string;port:number;user:string;password:string;maintenanceUrl:string;tools:typeof tools;connect(database?:string,role?:string):Promise<pg.Client>;close():Promise<void>};
  const {createPg17TestServer}=await import(new URL('./fixtures/pg17-restore-runtime.mjs',import.meta.url).href) as {createPg17TestServer(options:{prefix:string}):Promise<Server17>};
  const first=await createPg17TestServer({prefix:'bonni-host-left-'}),second=await createPg17TestServer({prefix:'bonni-host-right-'});
  t.after(async()=>{await Promise.all([first.close(),second.close()]);});
  const area=await mkdtemp(path.join(tmpdir(),'bonni-host-multi-'));t.after(()=>rm(area,{recursive:true,force:true}));
  const storage=path.join(area,'runtime','storage'),runtime=path.join(area,'runtime'),configuration=path.join(area,'configuration'),backups=path.join(storage,'system','backups');
  for(const directory of[storage,runtime,configuration,backups])await mkdir(directory,{recursive:true,mode:0o700});
  await writeFile(path.join(storage,'value.txt'),'saved');await writeFile(path.join(configuration,'value.txt'),'saved');
  const targetUrl=(server:Server17,domain:string)=>`postgresql://${domain}_user:${server.password}@127.0.0.1:${server.port}/cohort?sslmode=disable&schema=${domain}`;
  for(const[server,domain]of[[first,'core'],[second,'kontor']] as const){
    const admin=await server.connect();await admin.query(`CREATE ROLE ${domain}_owner NOLOGIN NOINHERIT;CREATE ROLE ${domain}_user LOGIN NOINHERIT PASSWORD '${server.password}'`);await admin.query(`CREATE DATABASE cohort OWNER ${domain}_owner TEMPLATE template0`);
    await admin.query(`REVOKE ALL ON DATABASE cohort FROM PUBLIC;GRANT CONNECT ON DATABASE cohort TO ${domain}_user`);
    const data=await server.connect('cohort');await data.query(`CREATE SCHEMA ${domain} AUTHORIZATION ${domain}_owner;SET ROLE ${domain}_owner;CREATE TABLE ${domain}.records(id INT PRIMARY KEY,value TEXT);INSERT INTO ${domain}.records VALUES(1,'saved');GRANT USAGE ON SCHEMA ${domain} TO ${domain}_user;GRANT SELECT,UPDATE ON ${domain}.records TO ${domain}_user;RESET ROLE`);if(domain==='core')await coreAuthentication(data);await data.end();await admin.end();
  }
  const localAdmin=await second.connect();await localAdmin.query(`CREATE ROLE core_owner NOLOGIN NOINHERIT;CREATE ROLE core_user LOGIN NOINHERIT PASSWORD '${second.password}'`);await localAdmin.query('CREATE DATABASE local_core OWNER core_owner TEMPLATE template0');await localAdmin.query('REVOKE ALL ON DATABASE local_core FROM PUBLIC;GRANT CONNECT ON DATABASE local_core TO core_user');await localAdmin.end();
  const localData=await second.connect('local_core');await localData.query(`CREATE SCHEMA core AUTHORIZATION core_owner;SET ROLE core_owner;CREATE TABLE core.records(id INT PRIMARY KEY,value TEXT);INSERT INTO core.records VALUES(1,'local-saved');GRANT USAGE ON SCHEMA core TO core_user;GRANT SELECT,UPDATE ON core.records TO core_user;RESET ROLE`);await coreAuthentication(localData);await localData.end();
  const localUrl=`postgresql://core_user:${second.password}@127.0.0.1:${second.port}/local_core?sslmode=disable&schema=core`;
  await json(path.join(runtime,'system','data-domain-routing.json'),{version:1,mode:'isolated',connections:{kontor:{normal:encrypt(targetUrl(second,'kontor')),local:encrypt(targetUrl(second,'kontor'))}}});
  const profileFile=path.join(area,'RUN_INSTALL','state','restore','profile.json'),controlRoot=path.join(path.dirname(profileFile),'control'),gateFile=path.join(area,'RUN_INSTALL','state','restore-launch.json');
  const profile={schemaVersion:1,protocol:'bonni.restore-maintenance/v1',maintenanceProfiles:{left:{maintenanceUrl:first.maintenanceUrl,tools:first.tools},right:{maintenanceUrl:second.maintenanceUrl,tools:second.tools}},storageRoot:storage,configurationRoot:configuration,runSystemRoot:runtime,backupRoot:backups,routingMasterKey:master,
    targets:[{key:'left-core',clusterKey:'left',database:'cohort',domains:['core'],bindings:[{domain:'core',target:'normal',schema:'core',role:'core_user'}]},
      {key:'right-kontor',clusterKey:'right',database:'cohort',domains:['kontor'],bindings:[{domain:'kontor',target:'normal',schema:'kontor',role:'kontor_user'},{domain:'kontor',target:'local',schema:'kontor',role:'kontor_user'}]},
      {key:'local-core',clusterKey:'right',database:'local_core',domains:['core'],bindings:[{domain:'core',target:'local',schema:'core',role:'core_user'}]}],appParticipants:[]};await json(profileFile,profile);
  const context:HostRestoreContext={profileFile,controlRoot,storageRoot:storage,gateFile,coreVersion:'0.1.23',environment:{DATABASE_URL:targetUrl(first,'core'),SERVER_DATABASE_URL:targetUrl(first,'core'),LOCAL_DATABASE_URL:localUrl,MASTER_KEY:master}};
  const authority=await readRestoreMaintenanceProfile(context),id='backup-multiserver-proof';const stopped=async()=>{};
  await json(path.join(storage,'system','backup-request.json'),{schemaVersion:1,status:'pending-backup',backupId:id,profileSha256:authority.profileSha256,requestedAt:new Date().toISOString()});
  if(process.platform!=='win32'){
    let injected=false;const alias=path.join(configuration,'private-profile-alias.json');
    await assert.rejects(executeHostBackup(context,{verifyWritersStopped:async()=>{if(!injected){injected=true;await link(profileFile,alias);}}}),{code:'RESTORE_PRIVATE_PROFILE_SNAPSHOT_ALIAS'});
    await assert.rejects(stat(path.join(backups,id,'configuration','private-profile-alias.json')),{code:'ENOENT'});await rm(alias);
  }
  await assert.rejects(executeHostBackup(context,{verifyWritersStopped:stopped,driverFactory:options=>{
    const driver=createPostgresCohortBackupDriver(options);return {...driver,releaseOriginalConnections:async plan=>{await driver.releaseOriginalConnections(plan);throw Error('HOST_TEST_BACKUP_RELEASE_ACK_LOST');}};
  }}),/HOST_TEST_BACKUP_RELEASE_ACK_LOST/u);
  const sealedManifest=await readFile(path.join(backups,id,'manifest.json'),'utf8'),sealedSnapshot=await stat(path.join(backups,id,'storage','value.txt'));
  const accepted=await first.connect('cohort','core_user');await accepted.query("UPDATE core.records SET value='accepted-after-release'");await accepted.end();await writeFile(path.join(storage,'value.txt'),'accepted-after-release');
  assert.equal((await executeHostBackup(context,{verifyWritersStopped:stopped})).processed,true);
  assert.equal(await readFile(path.join(backups,id,'manifest.json'),'utf8'),sealedManifest,'sealed backup retry must not recapture newer accepted data');
  assert.equal((await stat(path.join(backups,id,'storage','value.txt'))).mtimeMs,sealedSnapshot.mtimeMs);assert.equal(await readFile(path.join(backups,id,'storage','value.txt'),'utf8'),'saved');
  const notRewound=await first.connect('cohort','core_user');assert.equal((await notRewound.query('SELECT value FROM core.records')).rows[0].value,'accepted-after-release');await notRewound.end();
  for(const[server,domain]of[[first,'core'],[second,'kontor']] as const){const data=await server.connect('cohort',domain+'_user');await data.query(`UPDATE ${domain}.records SET value='changed'`);await data.end();}
  const mutateLocal=await second.connect('local_core','core_user');await mutateLocal.query("UPDATE core.records SET value='local-changed'");await mutateLocal.end();
  await writeFile(path.join(storage,'value.txt'),'changed');await writeFile(path.join(configuration,'value.txt'),'changed');
  await json(path.join(storage,'system','restore-request.json'),{schemaVersion:1,backupId:id,backupPath:path.join(backups,id),status:'pending-restart',requestedAt:new Date().toISOString()});
  let lose=true;const interrupted=await createHostRestoreRuntime(context,{driverFactory:options=>createPostgresCohortRestoreDriver({...options,checkpoint:async event=>{if(lose&&event.phase==='catalog-committed'){lose=false;throw Error('HOST_TEST_CATALOG_ACK_LOST');}}})});
  await assert.rejects(interrupted.restore({verifyWritersStopped:stopped}),/HOST_TEST_CATALOG_ACK_LOST/u);
  assert.equal(JSON.parse(await readFile(gateFile,'utf8')).phase,'blocked');
  for(const[server,domain]of[[first,'core'],[second,'kontor']] as const)await assert.rejects(server.connect('cohort',domain+'_user'),error=>['55000','42501'].includes(String((error as {code?:string}).code)));
  await assert.rejects(second.connect('local_core','core_user'),error=>['55000','42501'].includes(String((error as {code?:string}).code)));
  const before=await stat(path.join(storage,'value.txt'));
  const resumed=await createHostRestoreRuntime(context);assert.equal((await resumed.restore({verifyWritersStopped:stopped})).processed,true);
  assert.equal((await stat(path.join(storage,'value.txt'))).mtimeMs,before.mtimeMs,'publication recovery must not replay filesystem restoration');
  for(const[server,domain]of[[first,'core'],[second,'kontor']] as const){const data=await server.connect('cohort',domain+'_user');assert.equal((await data.query(`SELECT value FROM ${domain}.records`)).rows[0].value,'saved');if(domain==='core')await assertAuthenticationClosed(data);await data.end();}
  const restoredLocal=await second.connect('local_core','core_user');assert.equal((await restoredLocal.query('SELECT value FROM core.records')).rows[0].value,'local-saved');await assertAuthenticationClosed(restoredLocal);await restoredLocal.end();
  const state=JSON.parse(await readFile(path.join(controlRoot,'active-operation.json'),'utf8'));assert.deepEqual(state.plan.coreParticipants.map((participant:{canonicalKey:string;replicaKeys:string[]})=>({canonicalKey:participant.canonicalKey,replicaKeys:participant.replicaKeys})),[{canonicalKey:'left-core',replicaKeys:[]},{canonicalKey:'local-core',replicaKeys:[]}]);
  assert.equal(await readFile(path.join(storage,'value.txt'),'utf8'),'saved');
});
after(async()=>{await Promise.allSettled([...connections].map(client=>client.end()));if(server?.exitCode===null){const exited=new Promise<void>(resolve=>server.once('exit',()=>resolve()));server.kill('SIGINT');await exited;}if(root)await rm(root,{recursive:true,force:true});});
function encrypt(value:string){const aad='bonni-core:data-domain-routing:v1',iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',createHash('sha256').update(master).update(aad).digest(),iv);cipher.setAAD(Buffer.from(aad));const ciphertext=Buffer.concat([cipher.update(value),cipher.final()]);return[iv,cipher.getAuthTag(),ciphertext].map(part=>part.toString('base64url')).join('.');}

test('real supervisor stops its live DB/file writer, creates a full two-database backup and restores through the coordinator before later launches', {timeout:120_000}, async t=>{
  const admin=await connect();
  const suffix=randomBytes(4).toString('hex'), coreDb='host_core_'+suffix,kontorDb='host_kontor_'+suffix;
  for(const domain of ['core','kontor']) {
    await admin.query(`CREATE ROLE ${domain}_owner NOLOGIN NOINHERIT;CREATE ROLE ${domain}_user LOGIN NOINHERIT PASSWORD '${password}'`);
    const database=domain==='core'?coreDb:kontorDb;await admin.query(`CREATE DATABASE "${database}" OWNER ${domain}_owner TEMPLATE template0;`);
    await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC;GRANT CONNECT ON DATABASE "${database}" TO ${domain}_user`);
    const data=await connect(database);await data.query(`CREATE SCHEMA ${domain} AUTHORIZATION ${domain}_owner;SET ROLE ${domain}_owner;CREATE TABLE ${domain}.records(id INT PRIMARY KEY,value TEXT NOT NULL);INSERT INTO ${domain}.records VALUES(1,'before');GRANT USAGE ON SCHEMA ${domain} TO ${domain}_user;GRANT SELECT,UPDATE ON ${domain}.records TO ${domain}_user;RESET ROLE`);if(domain==='core')await coreAuthentication(data);await close(data);
  }
  const area=path.join(root,'case'),storage=path.join(area,'runtime','storage'),runtime=path.join(area,'runtime'),configuration=path.join(area,'SYSTEM'),backups=path.join(storage,'system','backups');
  for(const directory of [storage,runtime,configuration,backups])await mkdir(directory,{recursive:true,mode:0o700});
  await writeFile(path.join(storage,'data.txt'),'before');await writeFile(path.join(configuration,'setting.json'),'before');
  await json(path.join(runtime,'system','data-domain-routing.json'),{version:1,mode:'isolated',connections:{kontor:{normal:encrypt(url(kontorDb,'kontor_user','kontor')),local:encrypt(url(kontorDb,'kontor_user','kontor'))}}});
  const profileFile=path.join(area,'RUN_INSTALL','state','restore','profile.json'),controlRoot=path.join(path.dirname(profileFile),'control'),gateFile=path.join(area,'RUN_INSTALL','state','restore-launch.json');
  const targets=[{key:'primary-core',database:coreDb,domains:['core'],bindings:[{domain:'core',target:'normal',schema:'core',role:'core_user'},{domain:'core',target:'local',schema:'core',role:'core_user'}]},
    {key:'primary-kontor',database:kontorDb,domains:['kontor'],bindings:[{domain:'kontor',target:'normal',schema:'kontor',role:'kontor_user'},{domain:'kontor',target:'local',schema:'kontor',role:'kontor_user'}]}];
  const profile={schemaVersion:1,protocol:'bonni.restore-maintenance/v1',maintenanceUrl:url('postgres'),tools,storageRoot:storage,configurationRoot:configuration,runSystemRoot:runtime,backupRoot:backups,routingMasterKey:master,runtimeGid:process.getgid?.()??0,targets,appParticipants:[]};await json(profileFile,profile);
  const context:HostRestoreContext={profileFile,controlRoot,storageRoot:storage,gateFile,coreVersion:'0.1.23',environment:{DATABASE_URL:url(coreDb,'core_user','core'),SERVER_DATABASE_URL:url(coreDb,'core_user','core'),LOCAL_DATABASE_URL:url(coreDb,'core_user','core'),MASTER_KEY:master}};
  const authority=await readRestoreMaintenanceProfile(context);assert.equal((await inspectHostRestoreCapability(context)).ready,true);
  const id='backup-host-'+suffix;await json(path.join(storage,'system','backup-request.json'),{schemaVersion:1,status:'pending-backup',backupId:id,reason:'full-host-integration',profileSha256:authority.profileSha256,requestedAt:new Date().toISOString()});
  const {LocalSourceUpdateSupervisor}=await import(new URL('../apps/backend/scripts/setup/local-source-update-supervisor.mjs',import.meta.url).href);
  const makeActor=()=>new LocalSourceUpdateSupervisor({productRoot:area,backendRoot:path.resolve('apps/backend'),localRunInstallRoot:path.join(area,'RUN_INSTALL'),productionRunSystemRoot:runtime,productionStorageRoot:storage,productionDatabaseUrl:context.environment!.DATABASE_URL});
  let actor=makeActor();actor.restoreContext=context;await actor.acquireSupervisorLock();
  const worker=fork(new URL('./fixtures/restore-host-writer.mjs',import.meta.url),[],{env:{...process.env,CHECKPOINT_DISABLE:'1',HOST_TEST_WRITER_URL:url(coreDb,'core_user'),HOST_TEST_STORAGE:storage},stdio:['ignore','ignore','pipe','ipc']});
  t.after(()=>{if(worker.exitCode===null)worker.kill('SIGKILL');});
  await new Promise<void>((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('HOST_TEST_WRITER_START_TIMEOUT')),10000);worker.on('message',message=>{clearTimeout(timeout);(message as {type?:string}).type==='HOST_TEST_WRITER_READY'?resolve():reject(Error('HOST_TEST_WRITER_START_FAILED'));});worker.once('error',reject);});
  actor.backendChild=worker;actor.backendLifecycle='online';
  assert.equal(await actor.processPendingFullBackup(),true);assert.equal(worker.exitCode,0);assert.equal(actor.backendChild,null);assert.equal(actor.backendShutdownFailure,null);
  assert.equal(await actor.releaseSupervisorLock(),true);actor=makeActor();actor.restoreContext=context;await actor.acquireSupervisorLock();
  const manifest=JSON.parse(await readFile(path.join(backups,id,'manifest.json'),'utf8'));assert.equal(manifest.status,'completed');assert.equal(manifest.restoreTopology.physicalDatabases.length,2);
  for(const entry of manifest.files){const state=await stat(path.join(backups,id,entry.path));assert.equal(state.gid,profile.runtimeGid);assert.equal(state.mode&0o777,0o640);}
  assert.equal((await stat(path.join(backups,id))).mode&0o777,0o750);assert.equal((await stat(profileFile)).mode&0o777,0o600);
  const canonical=manifest.restoreTopology.physicalDatabases.find((target:{key:string})=>target.key==='primary-core');assert.equal(createHash('sha256').update(await readFile(path.join(backups,id,'database','database.dump'))).digest('hex'),canonical.dumpSha256);
  assert.equal(manifest.files.some((entry:{path:string})=>/^storage\/system\/(?:backup-request|restore-request|restore-result)\.json$/u.test(entry.path)),false,'control inboxes/results are excluded from captured data');
  assert.ok(manifest.restoreTopology.physicalDatabases.every((target:{dumpPath:string;dumpSizeBytes:number})=>target.dumpPath.startsWith('database/physical/')&&target.dumpSizeBytes>0));
  const core=await connect(coreDb,'core_user'),kontor=await connect(kontorDb,'kontor_user');await core.query("UPDATE core.records SET value='after'");await kontor.query("UPDATE kontor.records SET value='after'");await close(core);await close(kontor);
  await writeFile(path.join(storage,'data.txt'),'after');await writeFile(path.join(configuration,'setting.json'),'after');
  await json(path.join(storage,'system','restore-request.json'),{schemaVersion:1,backupId:id,backupPath:path.join(backups,id),status:'pending-restart',requestedAt:new Date().toISOString(),safetyBackupId:'backup-preparation'});
  const receiver=await createHostRestoreRuntime(context);assert.ok(await receiver.pending());assert.equal(await actor.processPendingFullRestore(),true);
  for(const[database,domain]of[[coreDb,'core'],[kontorDb,'kontor']]){const restored=await connect(database,domain+'_user');assert.equal((await restored.query(`SELECT value FROM ${domain}.records`)).rows[0].value,domain==='core'?'worker-online':'before');if(domain==='core')await assertAuthenticationClosed(restored);await close(restored);}
  assert.equal(await readFile(path.join(storage,'data.txt'),'utf8'),'worker-online');assert.equal(await readFile(path.join(configuration,'setting.json'),'utf8'),'before');
  const completion=JSON.parse(await readFile(path.join(controlRoot,'active-operation.json'),'utf8'));assert.equal(completion.phase,'completed');assert.equal(completion.safety.verified,true);
  const programA=path.join(area,'program-a'),programB=path.join(area,'program-b');await mkdir(programA);await mkdir(programB);await writeFile(path.join(programA,'CORE-INTEGRITY.json'),'signed-program-a-fixture');await writeFile(path.join(programB,'CORE-INTEGRITY.json'),'signed-program-b-fixture');
  await receiver.publishLaunch(programA);await receiver.publishLaunch(programB);const gate=JSON.parse(await readFile(gateFile,'utf8'));assert.equal(gate.phase,'completed');assert.equal(gate.allowedProgramSha256.length,2);
  const fresh=await createHostRestoreRuntime(context);assert.equal(await fresh.pending(),null);assert.equal((await fresh.launchAllowed()).required,true);await assert.rejects(stat(path.join(storage,'system','restore-request.json')),{code:'ENOENT'});
  // A second new intent must use a fresh operation and accept its own derived
  // mirror schemas without replaying the completed operation's old identity.
  await json(path.join(storage,'system','restore-request.json'),{schemaVersion:1,backupId:id,backupPath:path.join(backups,id),status:'pending-restart',requestedAt:new Date(Date.now()+1).toISOString()});
  assert.equal(await actor.processPendingFullRestore(),true);
  const secondCompletion=JSON.parse(await readFile(path.join(controlRoot,'active-operation.json'),'utf8'));assert.notEqual(secondCompletion.plan.opId,completion.plan.opId);assert.equal(secondCompletion.phase,'completed');
  const again=await connect(coreDb,'core_user');await assertAuthenticationClosed(again);await close(again);
  assert.equal(await actor.releaseSupervisorLock(),true,'data restore must preserve the live supervisor singleton receipt instead of reviving its snapshot owner');
  await close(admin);
});
