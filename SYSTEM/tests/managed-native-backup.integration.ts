import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,unlink,readdir} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const load=(name:string)=>import(new URL(name,import.meta.url).href);
const {createManagedNativeBackup}=await load('../apps/backend/scripts/backup/managed-native-backup.mjs');
const {readRestoreMaintenanceProfile}=await load('../apps/backend/scripts/backup/restore-host-runtime.mjs');
const {encryptManagedRouting}=await load('../apps/backend/scripts/runtime/core-x-candidate-cohort-lib.mjs');
const programRoot=fileURLToPath(new URL('../',import.meta.url));
async function record(file:string,value:unknown){await mkdir(path.dirname(file),{recursive:true,mode:0o700});await writeFile(file,JSON.stringify(value)+'\n',{mode:0o600});}
for(const major of [16,18])test('PG'+major+' managed native backup is full-cohort, exact-owned, resumable and downgrade guarded',{timeout:120000},async()=>{
 const fixture=await load(major===16?'./fixtures/pg16-candidate-runtime.mjs':'./fixtures/pg18-managed-runtime.mjs'),server=await(major===16?fixture.createPg16TestServer:fixture.createPg18TestServer)({prefix:'bonni-native-backup-'+major+'-'}),base=await mkdtemp(path.join(tmpdir(),'bonni-native-backup-'));
 try{
  const domains=['core','people','organization','privacy'],admin=await server.connect(),master=randomBytes(48).toString('hex');
  for(const domain of domains)await admin.query(`CREATE ROLE ${domain}_owner NOLOGIN NOINHERIT;CREATE ROLE ${domain}_user LOGIN NOINHERIT PASSWORD '${server.password}'`);
  for(const db of ['bonni_core','bonni_core_redundant']){await admin.query(`CREATE DATABASE ${db} TEMPLATE template0`);const client=await server.connect(db);for(const domain of domains)await client.query(`CREATE SCHEMA ${domain} AUTHORIZATION ${domain}_owner;SET ROLE ${domain}_owner;CREATE TABLE ${domain}.records(id INT PRIMARY KEY,value TEXT);INSERT INTO ${domain}.records VALUES(1,'saved');RESET ROLE`);await client.query('CREATE TABLE core."InstalledModule"(key TEXT,kind TEXT,name TEXT,version TEXT,status TEXT,"manifestJson" JSONB,"sourcePath" TEXT,"installPath" TEXT,"backendEntry" TEXT)');await client.end();server.connections.delete(client);}
  const storage=path.join(base,'storage'),configuration=path.join(base,'modules'),run=path.join(base,'run'),control=path.join(base,'private/control'),profileFile=path.join(base,'private/profile.json'),requests=path.join(base,'private/requests');for(const root of [storage,configuration,run,control,requests,path.join(storage,'system/backups')])await mkdir(root,{recursive:true,mode:0o700});
  await writeFile(path.join(storage,'business.txt'),'saved business');const connections:Record<string,any>={};
  for(const domain of domains){connections[domain]={};for(const target of ['normal','redundant']){const url=`postgresql://${domain}_user:${server.password}@127.0.0.1:${server.port}/bonni_core${target==='redundant'?'_redundant':''}?schema=${domain}&sslmode=disable`;connections[domain][target]=encryptManagedRouting(url,master,'bonni-core:data-domain-routing:v1');}}
  const coreUrl=`postgresql://core_user:${server.password}@127.0.0.1:${server.port}/bonni_core?schema=core&sslmode=disable`;
  await record(path.join(run,'system/data-domain-routing.json'),{version:1,mode:'isolated',connections});
  await record(path.join(run,'system/database-routing.json'),{version:1,mode:'normal',normalUrlEncrypted:encryptManagedRouting(coreUrl,master,'bonni-core:database-routing:v1'),redundantUrlEncrypted:encryptManagedRouting(coreUrl.replace('/bonni_core?','/bonni_core_redundant?'),master,'bonni-core:database-routing:v1')});
  const targets=['normal','redundant'].map(target=>({key:'main-'+target,database:'bonni_core'+(target==='redundant'?'_redundant':''),domains,bindings:[...domains.map(domain=>({domain,target,schema:domain,role:domain+'_user'})),...(target==='normal'?[{domain:'core',target:'local',schema:'core',role:'core_user'}]:[])]}));
  await record(profileFile,{schemaVersion:1,protocol:'bonni.restore-maintenance/v1',maintenanceUrl:server.maintenanceUrl,tools:server.tools,storageRoot:storage,configurationRoot:configuration,runSystemRoot:run,backupRoot:path.join(storage,'system/backups'),targets});
  const context={profileFile,controlRoot:control,storageRoot:storage,requestRoot:requests,gateFile:path.join(base,'gate/launch.json'),coreVersion:'0.1.23',environment:{MASTER_KEY:master,DATABASE_URL:coreUrl,SERVER_DATABASE_URL:coreUrl,LOCAL_DATABASE_URL:coreUrl}};
  // Relocate filesystem mounts for this fixture; retain real native PG/files,
  // profile binding, native capture coordinator and private operation journal.
  const ports={authority:async()=>{const authority=await readRestoreMaintenanceProfile(context);return{...authority,profile:{...authority.profile,layout:'core-x-managed/v1',postgresMajor:major}};}};
  let proofs=0;const options={context,programRoot,ports,verifyWritersStopped:async()=>{proofs++;}};
  const payload={protocol:'bonni.core-x-native-backup/v1',backupId:'backup-managed-real-'+major,reason:'before-update:0.1.24',currentVersion:'0.1.23'};
  await assert.rejects(createManagedNativeBackup({...options,payload:{...payload,backupId:'backup-managed-major-mismatch-'+major},ports:{authority:async()=>{const authority=await ports.authority();return{...authority,profile:{...authority.profile,postgresMajor:major===16?18:16}};}}}),/MANAGED_BACKUP_POSTGRES_MAJOR_MISMATCH/);
  const first=await createManagedNativeBackup({...options,payload});assert.equal(first.ok,true);assert.equal(first.protocol,'bonni.core-x-native-backup/v1');assert.equal(first.backupId,payload.backupId);assert.match(first.profileHash,/^[a-f0-9]{64}$/);assert.match(first.manifestHash,/^[a-f0-9]{64}$/);
  const manifest=JSON.parse(await readFile(path.join(storage,'system/backups',payload.backupId,'manifest.json'),'utf8'));assert.equal(manifest.restoreTopology.physicalDatabases.length,2);assert.equal(manifest.reason,payload.reason);assert.ok(manifest.files.some((x:any)=>x.path==='database/physical/main-redundant.dump'));
  let current=await server.connect('bonni_core');await current.query("UPDATE core.records SET value='later accepted'");await writeFile(path.join(storage,'business.txt'),'later accepted');const again=await createManagedNativeBackup({...options,payload:Object.fromEntries(Object.entries(payload).reverse())});assert.equal(again.manifestHash,first.manifestHash);assert.equal((await current.query('SELECT value FROM core.records')).rows[0].value,'later accepted');
  await assert.rejects(createManagedNativeBackup({...options,payload:{...payload,reason:'different-reason'}}),/MANAGED_BACKUP_RESERVATION_CHANGED/);
  const pending={protocol:'bonni.core-x-native-backup/v1',backupId:'backup-managed-competing-'+major,reason:'before-update:0.1.25',currentVersion:'0.1.23'};await record(path.join(requests,'backup-request.json'),{schemaVersion:1,status:'pending-backup',backupId:pending.backupId,reason:pending.reason,profileSha256:first.profileHash});await assert.rejects(createManagedNativeBackup({...options,payload:pending}),/MANAGED_BACKUP_UNOWNED_OPERATION/);await unlink(path.join(requests,'backup-request.json'));
  const rollback={protocol:'bonni.core-x-native-backup/v1',backupId:'backup-managed-rollback-'+major,reason:'before-deployment-rollback:hold-fixture:1:rollback-fixture',currentVersion:'0.1.23',previousVersion:'0.1.22',moduleVersions:[]};await current.end();server.connections.delete(current);assert.equal((await createManagedNativeBackup({...options,payload:rollback})).ok,true);current=await server.connect('bonni_core');
  await current.query('INSERT INTO core."InstalledModule"(key,kind,name,version,status,"manifestJson") VALUES($1,$2,$3,$4,$5,$6)',['addon.fixture-incompatible','ADD_ON','Incompatible','0.0.1','ENABLED',{key:'addon.fixture-incompatible',version:'0.0.1',kind:'addon',name:'Incompatible',compatibility:{minimumCoreVersion:'0.1.24',maximumCoreVersion:'0.1.24'}}]);
  await record(path.join(configuration,'addons/fixture-incompatible/addon.manifest.json'),{key:'addon.fixture-incompatible',version:'0.0.1',kind:'addon',name:'Incompatible',backend:{entry:'backend/index.mjs'},compatibility:{minimumCoreVersion:'0.1.24',maximumCoreVersion:'0.1.24'}});
  const unsafe={...rollback,backupId:'backup-managed-unsafe-'+major,moduleVersions:[{key:'addon.fixture-incompatible',version:'0.0.1',enabled:true,runtime:'backend'}]};await assert.rejects(createManagedNativeBackup({...options,payload:unsafe}),/MANAGED_BACKUP_MODULES_INCOMPATIBLE/);assert.equal((await readdir(path.join(storage,'system/backups'))).includes(unsafe.backupId),false);assert.ok(proofs>4);
 }finally{await server.close();await rm(base,{recursive:true,force:true});}
});
