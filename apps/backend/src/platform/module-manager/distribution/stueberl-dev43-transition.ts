import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {
 verifyVereinTransitionIntent,assertVereinSourceEvidence,transitionDigest,VEREIN_PAIR,VEREIN_APP_UPGRADE_ID,
 type VereinTransitionIntent,
} from '../../../../scripts/runtime/verein-dev43-transition-contract.mjs';
import type {ModuleManifestSummary} from '../types.js';
import {createVereinTransitionStageLifetime} from './verein-transition-stage-lifetime.js';

const backendRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../..');
const CONTROL_ROOT='/var/lib/bonni-transition-control';
const ARCHIVE_INPUT='/run/bonni-transition/stueberlapp.zip';
const fail=(code:string):never=>{throw Object.assign(new Error(code),{code});};
type PackageHelpers={
 readFile:(file:string,limit?:number)=>Promise<Buffer>;sha256:(value:Buffer|string)=>string;
 canonical:(value:unknown)=>string;inventory:(root:string)=>Promise<{files:unknown[];treeSha256:string}>;
 plainDirectory:(root:string)=>Promise<string>;loadAppTrust:(file:string)=>Promise<Map<string,any>>;
 verifyApp:(input:{root:string;trustedKeys:Map<string,any>;coreVersion:string;lastSequence?:number})=>Promise<any>;
};
async function helpers():Promise<PackageHelpers>{return await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-package.mjs')).href);}
async function atomicRecord(file:string,value:unknown){
 const next=file+'.'+randomUUID()+'.tmp',handle=await fs.open(next,'wx',0o600);
 try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}
 await fs.rename(next,file);const directory=await fs.open(path.dirname(file),'r');try{await directory.sync();}finally{await directory.close();}
}
async function readManifest(root:string,h:PackageHelpers){
 const {parseStaticTypeScriptManifest}=await import('../manifests/static-manifest-parser.js');
 for(const name of ['module.manifest.json','app.manifest.json','manifest.json','manifest.ts']){
  try{const bytes=await h.readFile(path.join(root,name),256*1024);return{bytes,manifest:(name.endsWith('.json')?JSON.parse(bytes.toString()):parseStaticTypeScriptManifest(bytes.toString())) as ModuleManifestSummary};}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 }
 return fail('APP_MODULE_MANIFEST_MISSING');
}

export interface StueberlDev43StageInput{
 /** In-process command issued only after original integrity, intent and plan. */
 rootCommand?:unknown;
 envelope:unknown;
 /** Obtained by the trusted offline cohort helper, not an HTTP parameter. */
 observedSourceEvidence:VereinTransitionIntent['sourceEvidence'];
 /** Host helper must measure the exact running image; no environment fallback. */
 observedTargetImageId:string;
 assertWriterFence:()=>Promise<void>;
}
export interface StueberlDev43DatabaseInput{
 mode:'rehearsal'|'promote';
 maintenanceDatabaseUrl:string;
 /** Fresh native-cohort observation, checked before each database mutation. */
 assertWriterFence:()=>Promise<void>;
}

/** Fixed Root-only offline preparation. It does NOT expose the transition as an
 * ordinary installer option, commit a receipt, replace files or start the App.
 * Promotion remains a separate bound cohort operation; this concrete adapter
 * supplies original-signature staging and the owning App's real schema helper.
 */
export async function stageSignedStueberlDev43Transition(input:StueberlDev43StageInput){
 if(process.getuid?.()!==0)fail('VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
 const {CORE_INTEGRITY_RECEIPT}=await import('../../../system/integrity/core-integrity-bootstrap.js');
 if(CORE_INTEGRITY_RECEIPT.version!==VEREIN_PAIR.coreTo)fail('VEREIN_TRANSITION_TARGET_CORE_INVALID');
 const h=await helpers(),coreRoot=CORE_INTEGRITY_RECEIPT.root;
 const issuer=await import(pathToFileURL(path.join(backendRoot,'scripts/runtime/verein-transition-root-issuer.mjs')).href);
 const commandAuthority=issuer.assertVereinRootCommand(input.rootCommand);
 await issuer.assertVereinWriterFence(input.rootCommand);
 const trustedKeys=await h.loadAppTrust(path.join(coreRoot,'apps/APP-INSTALL-TRUST.json'));
 // Reverify with the original protected trust even if a caller already owns an
 // authorization object created by an offline test/tool with injected keys.
 const authorization=verifyVereinTransitionIntent(input.envelope,{trustedKeys});
 const intent=authorization.intent;
 if(commandAuthority.authorization.intentSha256!==authorization.intentSha256)fail('VEREIN_TRANSITION_AUTHORIZATION_CHANGED');
 assertVereinSourceEvidence(authorization,input.observedSourceEvidence);
 const coreEnvelope=await h.readFile(path.join(coreRoot,'CORE-INTEGRITY.json'),32*1024*1024);
 if(input.observedTargetImageId!==intent.targetEvidence.coreImageId
  ||h.sha256(coreEnvelope)!==intent.targetEvidence.coreIntegritySha256
  ||transitionDigest(JSON.parse(coreEnvelope.toString()).payload)!==intent.targetEvidence.coreProgramSha256
  ||CORE_INTEGRITY_RECEIPT.keyId!==intent.targetEvidence.coreKeyId)fail('VEREIN_TRANSITION_TARGET_CHANGED');
 // Loading routing/configuration can read private state. Keep every such
 // import after Root, original Core integrity, intent and target verification.
 const [
  {default:pg},{Prisma},{getDatabaseTargetConnectionString},
  {getDataDomainRoutingStatus,getDataDomainConnectionString},{normalizePrismaConnectionString},
  {installMirrorJournal},{resolveBonniProjectRoot},{getRuntimeStateRoot},
  {findInstalledModule,listInstalledModulesStrict},{listModuleManifests},{planWithHub},
  {prepareModuleInstallationProvenance,authorizeModuleStagedInstallation},
  {prepareFirstPartyExecutionImage},{readDeclaredAppUpgrade,applyDeclaredAppUpgrade},
 ]=await Promise.all([
  import('pg'),import('@prisma/client'),import('../../../core/database/database.js'),
  import('../../../core/database/data-domain-routing.js'),import('../../../core/database/prisma.js'),
  import('../../../core/database/mirror-journal.js'),import('../project-root.js'),import('../../../system/boot/run-system/run-system.paths.js'),
  import('../registry/index.js'),import('../manifests/index.js'),import('../install/module-install.service.js'),
  import('../security/module-execution-policy.js'),import('../security/first-party-execution-image.js'),import('./app-schema-runtime-upgrade.js'),
 ]);
 await input.assertWriterFence();
 const moduleRoot=resolveBonniProjectRoot(),sourceRoot=path.join(moduleRoot,'app/stueberlapp');
 const source=await readManifest(sourceRoot,h),before=await findInstalledModule(VEREIN_PAIR.moduleKey);
 if(!before?.installed||before.version!==VEREIN_PAIR.appFrom
  ||source.manifest.key!==VEREIN_PAIR.moduleKey||source.manifest.version!==VEREIN_PAIR.appFrom
  ||h.sha256(source.bytes)!==intent.sourceEvidence.appSourceManifestSha256
  ||transitionDigest(before.manifest)!==intent.sourceEvidence.registryManifestSha256)fail('VEREIN_TRANSITION_SOURCE_CHANGED');
 const home=path.join(getRuntimeStateRoot(),'app-install'),receiptFile=path.join(home,'stueberlapp.json');
 let oldReceipt:Buffer|null=null;
 try{oldReceipt=await h.readFile(receiptFile);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 if((oldReceipt?h.sha256(oldReceipt):null)!==intent.sourceEvidence.previousReceiptSha256)fail('VEREIN_TRANSITION_RECEIPT_CHANGED');
 if(oldReceipt){
  const record=JSON.parse(oldReceipt.toString());
  if(record.appId!=='STUEBERLAPP'||record.version!==VEREIN_PAIR.appFrom||record.status!=='installed'
   ||!Number.isSafeInteger(record.releaseSequence)||record.releaseSequence<1
   ||intent.targetEvidence.releaseSequence<=record.releaseSequence)fail('APP_RELEASE_REPLAY');
 }
 const control=path.join(CONTROL_ROOT,intent.operationId);
 await fs.mkdir(CONTROL_ROOT,{recursive:true,mode:0o700});await h.plainDirectory(CONTROL_ROOT);
 const controlState=await fs.lstat(CONTROL_ROOT);
 if(controlState.uid!==0||(controlState.mode&0o077)!==0)fail('VEREIN_TRANSITION_CONTROL_UNSAFE');
 await fs.mkdir(control,{mode:0o700}).catch(error=>{if(error.code==='EEXIST')fail('VEREIN_TRANSITION_RECOVERY_REQUIRED');throw error;});
 await fs.mkdir(home,{recursive:true,mode:0o700});await h.plainDirectory(home);
 const lock=path.join(home,'LOCK');
 await fs.mkdir(lock,{mode:0o700}).catch(error=>{if(error.code==='EEXIST')fail('APP_INSTALL_BUSY_OR_RECOVERY_REQUIRED');throw error;});
 let provenance:Awaited<ReturnType<typeof prepareModuleInstallationProvenance>>|undefined,mutated=false;
 try{
  const archive=await h.readFile(ARCHIVE_INPUT,512*1024*1024);
  const copied=path.join(control,'package.zip');
  try{if(h.sha256(archive)!==intent.targetEvidence.appArchiveSha256)fail('APP_SELECTION_CHANGED');await fs.writeFile(copied,archive,{flag:'wx',mode:0o600});}finally{archive.fill(0);}
  const packageRoot=path.join(control,'PACKAGE');
  const {extractUpdateZip}=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/safe-update-zip.mjs')).href);
  await extractUpdateZip(copied,packageRoot);
  const checked=await h.verifyApp({root:packageRoot,trustedKeys,coreVersion:VEREIN_PAIR.coreTo});
  if(checked.moduleKind!=='app'||checked.moduleKey!==VEREIN_PAIR.moduleKey||checked.manifest.appId!=='STUEBERLAPP'
   ||checked.manifest.version!==VEREIN_PAIR.appTo||checked.manifest.channel!=='stable'
   ||checked.manifest.treeSha256!==intent.targetEvidence.appTreeSha256
   ||checked.manifestSha256!==intent.targetEvidence.appEnvelopeSha256
   ||checked.manifest.releaseSequence!==intent.targetEvidence.releaseSequence
   ||!checked.packageManifest.signatures.some((signature:any)=>signature.scope==='RELEASE'&&signature.keyId===intent.targetEvidence.appReleaseKeyId)
   ||!checked.packageManifest.signatures.some((signature:any)=>signature.scope==='APP:STUEBERLAPP'&&signature.keyId===intent.targetEvidence.appKeyId))fail('VEREIN_TRANSITION_APP_SIGNATURE_BINDING_INVALID');
  const target=await readManifest(checked.appRoot,h),manifest=target.manifest,databaseDeclaration=manifest.metadata?.database;
  if(manifest.key!==VEREIN_PAIR.moduleKey||manifest.kind!=='app'||manifest.version!==VEREIN_PAIR.appTo
   ||databaseDeclaration?.mode!=='scoped-v1'||databaseDeclaration.domain!=='stueberl')fail('APP_DATABASE_DOMAIN_DENIED');
  if(databaseDeclaration?.mode!=='scoped-v1')return fail('APP_DATABASE_DOMAIN_DENIED');
  const [installedModules,manifests]=await Promise.all([listInstalledModulesStrict(),listModuleManifests()]);
  const compatibility=planWithHub(manifest,installedModules,manifests,true);
  if(!compatibility.ok||compatibility.automaticHub)fail('VEREIN_TRANSITION_DEPENDENCY_PREPARATION_REQUIRED');
  provenance=await prepareModuleInstallationProvenance(checked,{destination:sourceRoot,archiveSha256:intent.targetEvidence.appArchiveSha256});
  const verified=await provenance.run(async()=>{
   const approval=await authorizeModuleStagedInstallation(checked);
   if(approval.execution!=='first-party')fail('VEREIN_TRANSITION_FIRST_PARTY_REQUIRED');
   const image=await prepareFirstPartyExecutionImage(approval);
   const database=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-database.mjs')).href);
   const data=await database.readAppDatabase(image.packageRoot,'STUEBERLAPP');
   if(data.prismaVersion!==Prisma.prismaVersion.client)fail('APP_DATABASE_CORE_VERSION_MISMATCH');
   const generated=await database.loadAppClient(image.packageRoot,data);
   const models=new Set(generated.Prisma.dmmf.datamodel.models.map((model:{name:string})=>model.name[0]!.toLowerCase()+model.name.slice(1)));
   const delegates=databaseDeclaration.delegates;
   if(!delegates.length||delegates.some(delegate=>!models.has(delegate)))fail('APP_DATABASE_DELEGATES_MISSING');
   const migration=await readDeclaredAppUpgrade(image.packageRoot,VEREIN_PAIR.moduleKey,manifest.metadata?.database);
   if(!migration)return fail('VEREIN_TRANSITION_APP_PLAN_CHANGED');
   if(migration.id!==VEREIN_APP_UPGRADE_ID||migration.sha256!==intent.migration.appUpgradePlanSha256)fail('VEREIN_TRANSITION_APP_PLAN_CHANGED');
   if(transitionDigest(migration.contract)!==intent.migration.targetSchemaSha256)fail('VEREIN_TRANSITION_APP_CONTRACT_CHANGED');
   return{image,migration};
  });
  if(oldReceipt)await fs.writeFile(path.join(control,'PREVIOUS-RECEIPT.json'),oldReceipt,{flag:'wx',mode:0o600});
  await atomicRecord(path.join(control,'app-stage.json'),{schema:'bonni.verein-dev43-app-stage/v1',operationId:intent.operationId,intentSha256:authorization.intentSha256,state:'staged',appTreeSha256:checked.manifest.treeSha256,databaseMutated:false,receiptCommitted:false,liveReady:false});
  const lifetime=createVereinTransitionStageLifetime();
  let replayInput:{maintenanceUrl:string;runtimeUrls:string[];assertWriterFence:()=>Promise<void>}|undefined;
  return Object.freeze({authorization,controlRoot:control,appPackageRoot:checked.appRoot,appTreeSha256:checked.manifest.treeSha256,liveReady:false as const,
   async prepareDatabase(options:StueberlDev43DatabaseInput){
    if(!['rehearsal','promote'].includes(options.mode))fail('VEREIN_TRANSITION_MODE_INVALID');
    // Promotion needs the genuine bound cohort executor and its validated
    // successful rehearsal; this preparation-only adapter cannot open it.
    if(options.mode==='promote')fail('VEREIN_TRANSITION_COHORT_PROMOTION_ADAPTER_REQUIRED');
    // Reserve synchronously before any await. The administrative caller must
    // not run two schema preparations or close provenance during one run.
    return lifetime.prepare(async()=>{
    await issuer.assertVereinWriterFence(input.rootCommand);
    await options.assertWriterFence();
    const routing=getDataDomainRoutingStatus();if(routing.lastError)fail('APP_DATABASE_EXISTING_ROUTING_UNREADABLE');
    const admin=new URL(options.maintenanceDatabaseUrl);
    if(!['postgres:','postgresql:'].includes(admin.protocol)||!admin.username||!admin.password||admin.pathname!=='/bonnix'||!['coredb','database'].includes(admin.hostname)||(admin.port&&admin.port!=='5432')||admin.hash||[...admin.searchParams.keys()].some(name=>name!=='schema')||(admin.searchParams.has('schema')&&admin.searchParams.get('schema')!=='core'))fail('VEREIN_TRANSITION_MAINTENANCE_TARGET_INVALID');
    const urls:string[]=[];
    for(const targetName of ['normal','redundant'] as const){
     if(!routing.configured.stueberl?.[targetName])fail('APP_DATABASE_ROUTING_REQUIRED');
     const raw=getDataDomainConnectionString('stueberl',targetName,getDatabaseTargetConnectionString(targetName)),url=new URL(raw);
     if(!['postgres:','postgresql:'].includes(url.protocol)||!url.password||url.hash||[...url.searchParams.keys()].some(name=>name!=='schema')||url.hostname!==admin.hostname||(url.port||'5432')!==(admin.port||'5432')||url.username!=='stueberl_user'||url.searchParams.get('schema')!=='stueberl'||url.pathname!==('/'+(targetName==='normal'?'bonnix':'bonnix_redundant')))fail('VEREIN_TRANSITION_DATABASE_ROUTING_CHANGED');urls.push(raw);
    }
    const observed=[];
    for(const databaseName of ['bonnix','bonnix_redundant']){
     const address=new URL(admin);address.pathname='/'+databaseName;
     const client=new pg.Client({connectionString:normalizePrismaConnectionString(address.href),connectionTimeoutMillis:10000});
     try{
      await client.connect();const identity=(await client.query("SELECT current_database() AS database, (SELECT oid FROM pg_database WHERE datname=current_database()) AS oid,(SELECT system_identifier::text FROM pg_control_system()) AS cluster,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS super,current_setting('server_version_num')::integer AS version")).rows[0];
      if(!identity?.super||Math.floor(identity.version/10000)!==18||identity.cluster===intent.sourceEvidence.databases[0]!.clusterId)fail('VEREIN_TRANSITION_CLONE_IDENTITY_INVALID');
      const roles=(await client.query("SELECT r.rolname,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolcanlogin,r.rolinherit,r.rolreplication,r.rolbypassrls,EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS memberships FROM pg_roles r WHERE rolname=ANY($1::text[]) ORDER BY rolname",[['stueberl_owner','stueberl_user']])).rows;
      if(roles.length!==2||roles.some(role=>role.rolsuper||role.rolcreatedb||role.rolcreaterole||role.rolinherit||role.rolreplication||role.rolbypassrls||role.memberships)||roles.find(role=>role.rolname==='stueberl_owner')?.rolcanlogin!==false||roles.find(role=>role.rolname==='stueberl_user')?.rolcanlogin!==true)fail('VEREIN_TRANSITION_RUNTIME_AUTHORITY_INVALID');
      observed.push({database:identity.database,oid:identity.oid,clusterId:identity.cluster});
     }finally{await client.end();}
    }
    if(observed[0]!.clusterId!==observed[1]!.clusterId||observed[0]!.oid===observed[1]!.oid)fail('VEREIN_TRANSITION_CLONE_IDENTITY_INVALID');
    await options.assertWriterFence();mutated=true;
    await atomicRecord(path.join(control,'app-stage.json'),{schema:'bonni.verein-dev43-app-stage/v1',operationId:intent.operationId,intentSha256:authorization.intentSha256,state:'schema-mutation-started',databaseMutated:true,receiptCommitted:false,liveReady:false});
    const results=await applyDeclaredAppUpgrade({migration:verified.migration,moduleKey:VEREIN_PAIR.moduleKey,domain:'stueberl',runtimeUrls:urls,maintenanceUrl:options.maintenanceDatabaseUrl});
    for(const databaseName of ['bonnix_redundant','bonnix']){
     await options.assertWriterFence();const address=new URL(admin);address.pathname='/'+databaseName;
     const client=new pg.Client({connectionString:normalizePrismaConnectionString(address.href),connectionTimeoutMillis:10000});
     try{
      await client.connect();await installMirrorJournal(client,'stueberl','stueberl_owner','stueberl_user');
      const history=(await client.query(`WITH actual AS (
       SELECT c.relname,convert_from(substring(t.tgargs FROM 1 FOR octet_length(t.tgargs)-1),'UTF8')::jsonb AS spec
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_trigger t ON t.tgrelid=c.oid
       WHERE n.nspname='stueberl' AND t.tgname='zz_bonni_mirror_capture' AND NOT t.tgisinternal)
       SELECT EXISTS(SELECT 1 FROM stueberl_mirror.change c LEFT JOIN actual a ON a.relname=c."tableName"
        WHERE a.spec IS NULL OR c.spec IS DISTINCT FROM a.spec) AS invalid`)).rows[0];
      if(history?.invalid!==false)fail('CORE_X_PRODUCTION_MIRROR_HISTORY_UPGRADE_REQUIRED');
     }finally{await client.end();}
    }
    await options.assertWriterFence();
    await atomicRecord(path.join(control,'app-stage.json'),{schema:'bonni.verein-dev43-app-stage/v1',operationId:intent.operationId,intentSha256:authorization.intentSha256,state:'clone-schema-prepared',databaseMutated:true,receiptCommitted:false,liveReady:false,observed,results});
    replayInput={maintenanceUrl:options.maintenanceDatabaseUrl,runtimeUrls:[...urls],assertWriterFence:options.assertWriterFence};
    return{schema:'bonni.verein-dev43-clone-app-schema/v1',intentSha256:authorization.intentSha256,observed,results,liveReady:false};
    });
   },
   async verifyDatabaseReplay(){return lifetime.replay(async()=>{
    if(!replayInput)fail('VEREIN_TRANSITION_REPLAY_NOT_READY');const saved=replayInput!;
    await saved.assertWriterFence();
    const results=await applyDeclaredAppUpgrade({migration:verified.migration,moduleKey:VEREIN_PAIR.moduleKey,domain:'stueberl',runtimeUrls:saved.runtimeUrls,maintenanceUrl:saved.maintenanceUrl});
    if(results.some(result=>result.applied))fail('VEREIN_TRANSITION_APP_REPLAY_MUTATED');
    await saved.assertWriterFence();return{schema:'bonni.verein-dev43-app-replay/v1',intentSha256:authorization.intentSha256,migrationSha256:verified.migration.sha256,results,liveReady:false};
   });},
   async close(){await lifetime.close(async()=>{await provenance!.rollback();if(!mutated)await fs.rm(lock,{recursive:true,force:true});});},
  });
 }catch(error){await provenance?.rollback();if(!mutated)await fs.rm(lock,{recursive:true,force:true});await atomicRecord(path.join(control,'app-stage-error.json'),{error:'VEREIN_TRANSITION_STAGE_FAILED',databaseMutated:mutated,liveReady:false});throw error;}
}
