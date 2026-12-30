import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
const root=new URL('../',import.meta.url),load=(file:string)=>import(new URL(file,root).href);
const {resolveUpdateDeploymentProfile,CORE_X_MANAGED_PROFILE,CORE_X_MANAGED_RESTORE_WRITERS}=await load('apps/backend/src/system/update-runner/deployment-profile.mjs');
const {createUpdateRunnerConfig,UpdateRunner}=await load('apps/backend/src/system/update-runner/update-runner.mjs');
const {DockerCli}=await load('apps/backend/src/system/update-runner/docker-cli.mjs');
const {resolveRestoreLayout}=await load('apps/backend/scripts/backup/core-x-restore-layout.mjs');
const {buildCoreXRestoreTargets}=await load('apps/backend/scripts/backup/core-x-restore-profile.mjs');
const {captureFullDatabaseBackup}=await load('apps/backend/scripts/backup/restore-host-runtime.mjs');
const {createRestoreFilesPort}=await load('apps/backend/scripts/backup/restore-files.mjs');
const {createDockerRestoreHelper}=await load('apps/backend/scripts/backup/docker-restore-helper.mjs');
const sha=(value:Buffer|string)=>crypto.createHash('sha256').update(value).digest('hex');
const environment={BONNI_UPDATE_DEPLOYMENT_PROFILE:CORE_X_MANAGED_PROFILE,BONNI_HOST_PROJECT_ROOT:'/opt/bonni-managed-core-x',BONNI_RUNTIME_ENV_FILE:'/opt/bonni-managed-core-x/release.env',BONNI_STORAGE_ROOT:'/var/lib/bonni/product/storage',BONNI_UPDATE_RUNNER_STATE_ROOT:'/run/bonni-update/ipc',BONNI_UPDATE_RUNNER_PRIVATE_STATE_ROOT:'/var/lib/bonni-update-runner',BONNI_ACTIVE_RELEASE_ENV_FILE:'/var/lib/bonni-active-release/active-release.env',BONNI_UPDATE_ROLLBACK_SNAPSHOT_ROOT:'/var/lib/bonni-rollback-snapshots',BONNI_UPDATE_ROLLBACK_RESULT_ROOT:'/var/lib/bonni-rollback-results',BONNI_UPDATE_REQUEST_SECRET_FILE:'/run/secrets/bonni-update/request.key',BONNI_UPDATE_TRUSTED_KEYS_DIR:'/run/secrets/bonni-update-trusted-keys',BONNI_POSTGRES_MAJOR:'16',COMPOSE_PROJECT_NAME:'fixture',BONNI_ROLLBACK_IMAGE_TAG:'fixture-system:rollback'};
const layoutProfile={layout:CORE_X_MANAGED_PROFILE,storageRoot:'/target-bonni/product/storage',configurationRoot:'/target-modules',runSystemRoot:'/target-bonni',backupRoot:'/target-bonni/product/storage/system/backups',runtimeUid:1000,runtimeGid:1000};
const put=async(file:string,value:string|Buffer)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,value);};
async function temporary(t:{after:(fn:()=>Promise<unknown>)=>void}){const base=await fs.mkdtemp(path.join(tmpdir(),'bonni-core-x-adapter-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));return base;}

test('managed adapter requires every fixed binding, supported PG16 and explicit opt-in; legacy remains unchanged',()=>{
 const managed=createUpdateRunnerConfig(environment);assert.equal(managed.composeFile,'/opt/bonni/core/deploy/core-x/update/compose.yaml');assert.equal(managed.moduleHealthUrl,'http://127.0.0.1:3110/api/health/local-update-ready');assert.ok(managed.candidateVolumes.includes('candidate_modules'));
 assert.equal(resolveUpdateDeploymentProfile({}),null);
 assert.equal(createUpdateRunnerConfig({COMPOSE_PROJECT_NAME:'legacy'}).composeFile,'/project/SYSTEM/backend/docker-compose.runtime.yml');
 for(const [name,value]of Object.entries(environment))if(name.startsWith('BONNI_')&&name!=='BONNI_ROLLBACK_IMAGE_TAG')assert.throws(()=>resolveUpdateDeploymentProfile({...environment,[name]:value+'-changed'}),/UNSUPPORTED|INVALID|REQUIRED/);
 for(const major of ['15','17','19'])assert.throws(()=>resolveUpdateDeploymentProfile({...environment,BONNI_POSTGRES_MAJOR:major}),/BINDING_INVALID/);
 assert.equal(resolveUpdateDeploymentProfile({...environment,BONNI_POSTGRES_MAJOR:'18'}).composeFile,'/opt/bonni/core/deploy/core-x/update/compose.pg18.yaml');
 for(const name of ['BONNI_UPDATE_COMPOSE_FILE','BONNI_DOCKER_BIN','BONNI_UPDATE_RUNNER_VERSION'])assert.throws(()=>resolveUpdateDeploymentProfile({...environment,[name]:'/tmp/operator-executable'}),/OVERRIDE/);
});

test('Core-x restore layout binds complete Bonni volume, independent modules and protected runtime routing',()=>{
 const layout=resolveRestoreLayout(layoutProfile,CORE_X_MANAGED_PROFILE);assert.equal(layout.routingRoot,'/target-bonni/runtime');assert.ok(layout.runSystemProtected.includes('runtime/system/data-domain-routing.json'));assert.ok(layout.snapshotExclusions.includes('/target-bonni/product/storage/system/update-center'));
 for(const name of ['storageRoot','configurationRoot','runSystemRoot','backupRoot'])assert.throws(()=>resolveRestoreLayout({...layoutProfile,[name]:'/some/host/bind'},CORE_X_MANAGED_PROFILE),/MISMATCH/);
 assert.throws(()=>resolveRestoreLayout({...layoutProfile,runtimeUid:0},CORE_X_MANAGED_PROFILE),/OWNER_MISMATCH/);
 assert.throws(()=>resolveRestoreLayout({...layoutProfile,layout:undefined},CORE_X_MANAGED_PROFILE),/LAYOUT_MISMATCH/);
 assert.throws(()=>resolveRestoreLayout({...layoutProfile,layout:'custom43'}),/UNSUPPORTED/);
 assert.equal(resolveRestoreLayout({runSystemRoot:'/legacy/run'}).routingRoot,'/legacy/run');
});

test('managed HTTP companions rejoin recreated slot namespaces and participate in writer drain',async t=>{
 const base=await temporary(t),calls:Array<{args:string[];env?:Record<string,string>|undefined}>=[],checked:string[][]=[];
 const legacy=createUpdateRunnerConfig({BONNI_HOST_PROJECT_ROOT:base,COMPOSE_PROJECT_NAME:'fixture'}),config={...legacy,...resolveUpdateDeploymentProfile(environment),healthIntervalMs:0,healthAttempts:3};
 const docker={compose:async(args:string[],options:{env?:Record<string,string>}={})=>{calls.push({args,env:options.env});return{stdout:'',stderr:''};},health:async()=>({ok:true,state:'ready',runtime:{slotRole:'emergency',version:'0.1.23'},database:{ready:true}}),runningServiceContainers:async(services:string[])=>{checked.push(services);return[];},stopRunningServiceContainers:async(services:string[])=>{checked.push(services);}};
 const runner=new UpdateRunner({config,docker,trustedKeys:new Map(),requestSecret:Buffer.alloc(64),sleep:async()=>{}});
 await runner.startCanonicalActive('0.1.23');await runner.startEmergency();
 assert.deepEqual(calls.slice(0,4).map(call=>call.args.at(-1)),['backend-active','backend-active-http','backend-emergency','backend-emergency-http']);
 await runner.stopProductionServices();assert.ok(checked.every(services=>services.includes('backend-active-http')&&services.includes('backend-emergency-http')));
});

test('Docker health transport uses Core-x loopback3110 while legacy default stays4000',async t=>{
 const base=await temporary(t),file=path.join(base,'release.env');await put(file,'# fixture\n');const calls:string[][]=[];
 const execute=async(_binary:string,args:string[])=>{calls.push(args);return{stdout:'{}',stderr:'',code:0};};
 const managed=new DockerCli({composeFile:'signed.yaml',project:'fixture',baseEnvironmentFile:file,healthUrl:resolveUpdateDeploymentProfile(environment).healthUrl,execute});await managed.health('backend-active');assert.equal(calls.at(-1)?.at(-1),'http://127.0.0.1:3110/api/health/ready');
 const legacy=new DockerCli({composeFile:'legacy.yaml',project:'fixture',baseEnvironmentFile:file,execute});await legacy.health('backend-active');assert.equal(calls.at(-1)?.at(-1),'http://127.0.0.1:4000/api/health/ready');
});

test('only managed public IPC becomes readable; private records and legacy publication stay0600',async t=>{
 const base=await temporary(t),config=createUpdateRunnerConfig({BONNI_HOST_PROJECT_ROOT:base,COMPOSE_PROJECT_NAME:'fixture'}),runner=new UpdateRunner({config,docker:{},trustedKeys:new Map(),requestSecret:Buffer.alloc(64)});
 const legacy=path.join(config.ipcRoot,'legacy.json');await runner.writePublicJson(legacy,{ok:true});assert.equal((await fs.stat(legacy)).mode&0o777,0o600);
 config.deploymentProfile=CORE_X_MANAGED_PROFILE;
 const managed=path.join(config.ipcRoot,'managed.json');await runner.writePublicJson(managed,{ok:true});assert.equal((await fs.stat(managed)).mode&0o777,0o644);
 await assert.rejects(runner.writePublicJson(path.join(config.privateRoot,'private.json'),{}),/PUBLIC_RECORD_PATH_INVALID/);
 await assert.rejects(runner.writePublicJson(path.join(config.requestsRoot,'request.json'),{}),/PUBLIC_RECORD_PATH_INVALID/);
 const {writeJsonAtomic}=await load('apps/backend/src/system/update-runner/io.mjs'),privateFile=path.join(config.privateRoot,'private.json');await writeJsonAtomic(privateFile,{secret:true});assert.equal((await fs.stat(privateFile)).mode&0o777,0o600);
});

test('dynamic managed wrapper dependencies resolve the candidate library and actual guard export',async()=>{
 const file=new URL('apps/backend/scripts/deployment/core-x-container/managed-update-entrypoint.mjs',root),source=await fs.readFile(file,'utf8');
 for(const match of source.matchAll(/import\(['"]([^'"]+)['"]\)/g))assert.ok((await fs.stat(new URL(match[1]!,file))).isFile(),match[1]);
 const {assertManagedCandidateReady}=await load('apps/backend/scripts/runtime/core-x-candidate-cohort-lib.mjs');assert.equal(typeof assertManagedCandidateReady,'function');assert.match(source,/import\('\.\.\/\.\.\/runtime\/core-x-candidate-cohort-lib\.mjs'\)/);
 const {CORE_X_MANAGED_RUNNABLE}=await load('apps/backend/src/system/update-runner/deployment-profile.mjs');assert.equal(CORE_X_MANAGED_RUNNABLE,false);assert.ok(source.indexOf("fail('UPDATE_CORE_X_MANAGED_PROFILE_DRAFT')")<source.indexOf('const mode=process.argv[2]'));
});

test('frozen profile target discovery covers every routed physical database and refuses foreign authority',()=>{
 const masterKey='fixture-only-master-key-with-at-least-32-bytes';
 const encrypt=(value:string,aad:string)=>{const iv=crypto.randomBytes(12),key=crypto.createHash('sha256').update(masterKey).update(aad).digest(),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));const ciphertext=Buffer.concat([cipher.update(value),cipher.final()]);return[iv,cipher.getAuthTag(),ciphertext].map(value=>value.toString('base64url')).join('.');};
 const normal=(database:string,domain='core',host='database')=>`postgresql://${domain}_user:fixture-password@${host}:5432/${database}?schema=${domain}`;
 const make=(host='database')=>({normalRecord:{version:1,normalUrlEncrypted:encrypt(normal('bonni_core','core',host),'bonni-core:database-routing:v1'),redundantUrlEncrypted:encrypt(normal('bonni_core_redundant','core',host),'bonni-core:database-routing:v1')},domainRecord:{version:1,mode:'isolated',connections:{core:{normal:encrypt(normal('bonni_core','core',host),'bonni-core:data-domain-routing:v1'),redundant:encrypt(normal('bonni_core_redundant','core',host),'bonni-core:data-domain-routing:v1')},stueberl:{normal:encrypt(normal('bonni_core','stueberl',host),'bonni-core:data-domain-routing:v1'),redundant:encrypt(normal('bonni_core_redundant','stueberl',host),'bonni-core:data-domain-routing:v1')},pos:{normal:encrypt(normal('bonni_core_pos','pos',host),'bonni-core:data-domain-routing:v1'),redundant:encrypt(normal('bonni_core_pos_redundant','pos',host),'bonni-core:data-domain-routing:v1')}}},masterKey});
 const result=buildCoreXRestoreTargets(make());assert.equal(result.length,4);assert.deepEqual(result.find((target:{database:string})=>target.database==='bonni_core').domains,['core','stueberl']);assert.equal(result.flatMap((target:{bindings:unknown[]})=>target.bindings).length,6);
 assert.throws(()=>buildCoreXRestoreTargets(make('other-host')),/TOPOLOGY_UNSUPPORTED/);
 const changed=make();changed.domainRecord.connections.core.normal=encrypt('postgresql://core_user:password@database:5432/bonni_core?schema=core&host=other-host','bonni-core:data-domain-routing:v1');assert.throws(()=>buildCoreXRestoreTargets(changed),/ROUTING_INVALID/);
 assert.throws(()=>buildCoreXRestoreTargets({...make(),masterKey:'different-key'}));
});

test('managed helper writer proof cannot omit HTTP sidecars',async t=>{
 const base=await temporary(t),id=crypto.randomUUID(),imageId='sha256:'+'1'.repeat(64),now=new Date();
 const job={protocol:'bonni.docker-restore/v1',id,command:'execute',project:'fixture',imageId,writersStopped:true,services:CORE_X_MANAGED_RESTORE_WRITERS,updatedAt:now.toISOString(),expiresAt:new Date(now.getTime()+15000).toISOString()};
 const file=path.join(base,id+'.json');await put(file,JSON.stringify(job));await fs.chmod(file,0o600);
 const helper=createDockerRestoreHelper({context:{},jobRoot:base,programRoot:'/opt/bonni/core',project:'fixture',imageId,writers:CORE_X_MANAGED_RESTORE_WRITERS,clock:()=>now});assert.equal((await helper.verifyJob(id)).id,id);
 await put(file,JSON.stringify({...job,services:CORE_X_MANAGED_RESTORE_WRITERS.filter((name:string)=>name!=='backend-active-http')}));await assert.rejects(helper.verifyJob(id),/WRITER_PROOF_REQUIRED/);
});

test('production Ops plan requires complete exact inventory and explicit signed-image delta',async t=>{
 const base=await temporary(t),migrations=path.join(base,'apps/backend/ops/migrations'),file=path.join(base,'apps/backend/ops/managed-update-plans/0.1.23--0.1.24.json'),name='20261226-fixture.sql',sql='SET search_path TO core;\nSELECT 1;\n';
 await put(path.join(migrations,name),sql);
 const {readManagedProductionPlan}=await load('apps/backend/scripts/runtime/core-x-production-migration-lib.mjs'),input={programRoot:base,currentVersion:'0.1.23',targetVersion:'0.1.24'},plan={protocol:'bonni.core-x-migration-plan/v1',currentVersion:'0.1.23',targetVersion:'0.1.24',historyInventory:[{name,sha256:sha(sql)}],applyMigrations:[]};
 await assert.rejects(readManagedProductionPlan(input));await put(file,JSON.stringify(plan));assert.equal((await readManagedProductionPlan(input)).applyMigrations.length,0);
 await put(file,JSON.stringify({...plan,applyMigrations:[name]}));assert.equal((await readManagedProductionPlan(input)).applyMigrations.length,1);
 await put(file,JSON.stringify({...plan,applyMigrations:['20261227-missing.sql']}));await assert.rejects(readManagedProductionPlan(input),/OPS_DELTA_INVALID/);
 await put(file,JSON.stringify({...plan,historyInventory:[]}));await assert.rejects(readManagedProductionPlan(input),/OPS_INVENTORY_CHANGED/);
 await assert.rejects(readManagedProductionPlan({...input,currentVersion:'../../custom43'}),/VERSION_UNSUPPORTED/);
});

test('real files capture and restore full-state root with nested storage, separate modules and retained backups',async t=>{
 // The helper's fixed mount names are relocated into this non-root fixture.
 // File capture/restore, inventories, hashing and bytes are real; the DB dump
 // port alone writes a fixture payload. This is not a Docker/PG acceptance.
 const base=await temporary(t),bonni=path.join(base,'bonni'),storage=path.join(bonni,'product/storage'),modules=path.join(base,'modules'),backupRoot=path.join(storage,'system/backups'),system=path.join(bonni,'runtime/system');
 for(const directory of [storage,modules,backupRoot,system])await fs.mkdir(directory,{recursive:true});
 await put(path.join(storage,'orders.txt'),'saved-orders');await put(path.join(modules,'addon/package.json'),'saved-module');await put(path.join(bonni,'licenses/catalog.json'),'saved-license');await put(path.join(bonni,'runtime/settings.json'),'saved-settings');await put(path.join(system,'database-routing.json'),'current-routing');await put(path.join(storage,'system/update-center/downloads/image.bonni'),'current-update-package');await put(path.join(backupRoot,'older/keep.txt'),'retained-backup');
 const target={key:'core',database:'bonni_core',domains:['core'],bindings:[{domain:'core',target:'normal',schema:'core',role:'core_user'}]},authority={roots:{storageRoot:storage,configurationRoot:modules,runSystemRoot:bonni},backupRoot,protectedControlRoots:[system],snapshotExclusions:[path.join(storage,'system/update-center')],profile:{targets:[target]},profileSha256:'a'.repeat(64),coreVersion:'0.1.23'};
 const backupId='backup-real-files-fixture',sourcePlan={opId:crypto.randomUUID(),planHash:'b'.repeat(64)},driver={snapshot:async(_plan:unknown,_target:unknown,file:string)=>{await put(file,'controlled-database-dump');return{};}};
 await captureFullDatabaseBackup({authority,backupId,sourcePlan,sourceTargets:[{...target,clusterId:'fixture-cluster',originalOid:123}],driver,verifyWritersStopped:async()=>{}});
 const archive=path.join(backupRoot,backupId),manifestBytes=await fs.readFile(path.join(archive,'manifest.json')),manifest=JSON.parse(manifestBytes.toString());
 assert.ok(manifest.files.some((file:{path:string})=>file.path==='run-system/licenses/catalog.json'));assert.ok(manifest.files.some((file:{path:string})=>file.path==='configuration/addon/package.json'));
 assert.ok(!manifest.files.some((file:{path:string})=>file.path.startsWith('run-system/product/storage/')));assert.ok(!manifest.files.some((file:{path:string})=>file.path.includes('image.bonni')||file.path.includes('older/keep.txt')));
 await put(path.join(storage,'orders.txt'),'changed-orders');await put(path.join(modules,'addon/package.json'),'changed-module');await put(path.join(bonni,'licenses/catalog.json'),'changed-license');await put(path.join(bonni,'runtime/settings.json'),'changed-settings');await put(path.join(system,'database-routing.json'),'later-routing');
 const plan={backupRoot:archive,restoreRoots:Object.values(authority.roots),backupId,manifestHash:sha(manifestBytes),targets:[{dumpPath:path.join(archive,'database/physical/core.dump'),dumpSha256:sha('controlled-database-dump')}]},files=createRestoreFilesPort({backupRoot:archive,...authority.roots,controllerRoot:system});
 await files.restoreFiles(plan);assert.equal((await files.verifyFiles(plan)).verified,true);
 assert.equal(await fs.readFile(path.join(storage,'orders.txt'),'utf8'),'saved-orders');assert.equal(await fs.readFile(path.join(modules,'addon/package.json'),'utf8'),'saved-module');assert.equal(await fs.readFile(path.join(bonni,'licenses/catalog.json'),'utf8'),'saved-license');assert.equal(await fs.readFile(path.join(bonni,'runtime/settings.json'),'utf8'),'saved-settings');
 assert.equal(await fs.readFile(path.join(system,'database-routing.json'),'utf8'),'later-routing');assert.equal(await fs.readFile(path.join(backupRoot,'older/keep.txt'),'utf8'),'retained-backup');assert.equal(await fs.readFile(path.join(storage,'system/update-center/downloads/image.bonni'),'utf8'),'current-update-package');
});
