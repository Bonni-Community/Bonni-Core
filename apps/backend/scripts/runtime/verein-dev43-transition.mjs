import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {transitionDigest,validateVereinRehearsalJournal,REHEARSAL_PHASES} from './verein-dev43-transition-contract.mjs';

const INPUT='/run/bonni-transition',CONTROL='/var/lib/bonni-transition-control';
const DATABASES=Object.freeze(['bonnix','bonnix_redundant']);
const fail=code=>{throw Object.assign(new Error(code),{code});};
const inside=(candidate,parent)=>{const relative=path.relative(parent,candidate);return relative===''||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);};
async function privateJson(file,h){
 const bytes=await h.readFile(file,64*1024*1024),state=await fs.lstat(file);
 if(state.uid!==0||(state.mode&0o077)!==0)fail('VEREIN_TRANSITION_PRIVATE_INPUT_UNSAFE');
 return{bytes,value:JSON.parse(bytes.toString())};
}
async function atomic(file,value){
 const temporary=file+'.'+randomUUID()+'.tmp',handle=await fs.open(temporary,'wx',0o600);
 try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}
 await fs.rename(temporary,file);const directory=await fs.open(path.dirname(file),'r');try{await directory.sync();}finally{await directory.close();}
}
async function userFiles(rootCommand){const {observeVereinTransitionFiles}=await import('./verein-transition-files.mjs');return observeVereinTransitionFiles(rootCommand);}
async function coldSnapshot(intent,h){
 const manifest=await privateJson(path.join(INPUT,'cold-manifest.json'),h),value=manifest.value;
 if(h.sha256(manifest.bytes)!==intent.sourceEvidence.snapshotManifestSha256
  ||value.schema!=='bonni.verein-legacy-cold-snapshot/v1'||value.sourceCoreImageId!==intent.sourceEvidence.coreImageId
  ||!Array.isArray(value.files)||value.files.length<3||value.files.length>32)fail('VEREIN_TRANSITION_COLD_SNAPSHOT_CHANGED');
 const seen=new Set();
 for(const entry of value.files){
  if(Object.keys(entry).sort().join(',')!=='path,sha256,sizeBytes'||typeof entry.path!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(entry.path)
   ||seen.has(entry.path)||!Number.isSafeInteger(entry.sizeBytes)||entry.sizeBytes<1||!/^[a-f0-9]{64}$/.test(entry.sha256))fail('VEREIN_TRANSITION_COLD_SNAPSHOT_INVALID');
  seen.add(entry.path);const bytes=await h.readFile(path.join(INPUT,'cold',entry.path),1024*1024*1024);
  if(bytes.length!==entry.sizeBytes||h.sha256(bytes)!==entry.sha256)fail('VEREIN_TRANSITION_COLD_SNAPSHOT_CHANGED');
 }
 if(!['database.sql','data.tar.gz','schema.sql.gz'].every(name=>seen.has(name)))fail('VEREIN_TRANSITION_COLD_SNAPSHOT_INCOMPLETE');
 return{manifestSha256:h.sha256(manifest.bytes),fileCount:seen.size};
}
async function clientsFor(cohort,pg){
 const clients={};
 try{for(const name of DATABASES){const url=new URL(cohort.authority.maintenanceProfiles.default.maintenanceUrl);url.pathname='/'+name;
  const client=new pg.Client({connectionString:url.href,connectionTimeoutMillis:10000});await client.connect();clients[name]=client;}return clients;
 }catch(error){await Promise.allSettled(Object.values(clients).map(client=>client.end()));throw error;}
}
async function observe(cohort,baseline,pg,observeVereinClone,deltaPolicy){
 const clients=await clientsFor(cohort,pg);try{return await observeVereinClone({clients,sourceBaseline:baseline,domainPolicy:cohort.domainPolicy,...(deltaPolicy?{deltaPolicy}:{})});}
 finally{await Promise.allSettled(Object.values(clients).map(client=>client.end()));}
}
function observationDatabases(observation){
 if(!observation?.databases||Object.keys(observation.databases).sort().join(',')!==[...DATABASES].sort().join(','))fail('VEREIN_TRANSITION_DATABASES_INVALID');
 return DATABASES.map(name=>observation.databases[name]);
}
function rowsDigest(observation){return transitionDigest(observationDatabases(observation).map(database=>({name:database.name,sha256:database.originalRowsSha256})));}
function credentials(observation){const values=observationDatabases(observation).map(database=>database.runtimeCredentialFingerprint);if(new Set(values).size!==1)fail('VEREIN_TRANSITION_CREDENTIAL_COHORT_CHANGED');return values[0];}
function currentRowsDigest(observation){return transitionDigest(observationDatabases(observation).map(database=>({name:database.name,sha256:database.currentOriginalRowsSha256})));}
function approvedDeltaDigest(observation){const values=observationDatabases(observation).map(database=>({name:database.name,sha256:database.operationalDeltaSha256}));if(values.some(value=>!value.sha256))fail('VEREIN_TRANSITION_APPROVED_DELTA_PROOF_REQUIRED');return transitionDigest(values);}
function checkObservation(intent,observation){
 for(const [index,database]of observationDatabases(observation).entries()){
  const source=intent.sourceEvidence.databases[index];
  if(database.name!==source.name||database.originalRowsSha256!==source.originalRowsSha256
   ||database.baselineSchemaSha256!==source.schemaInventorySha256||database.preserved!==true)fail('VEREIN_TRANSITION_PRESERVATION_FAILED');
 }
 if(credentials(observation)!==intent.sourceEvidence.runtimeCredentialFingerprint)fail('VEREIN_TRANSITION_CREDENTIAL_COHORT_CHANGED');
}
async function opsLedgerDigest(cohort,pg){
 const clients=await clientsFor(cohort,pg),ledgers={};
 try{for(const name of DATABASES){const client=clients[name];await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try{const present=(await client.query("SELECT to_regclass('bonni_ops.\"_BonniOpsMigration\"') IS NOT NULL AS present")).rows[0].present;
   ledgers[name]=present?(await client.query('SELECT name,sha256 FROM bonni_ops."_BonniOpsMigration" ORDER BY name')).rows:[];
   await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}}
  return transitionDigest(ledgers);
 }finally{await Promise.allSettled(Object.values(clients).map(client=>client.end()));}
}
async function runCore(cohort,programRoot,opsPlan,assertWriterFence,{injectFailure=false}={}){
 const {createProductionMigrationDatabase}=await import('./core-x-production-migration-lib.mjs');
 const targets=(await cohort.inspect()).map(target=>({...target,domains:target.domains.filter(domain=>domain!=='stueberl'),bindings:target.bindings.filter(binding=>binding.domain!=='stueberl')}));
 const database=createProductionMigrationDatabase({maintenanceUrl:cohort.authority.maintenanceProfiles.default.maintenanceUrl,postgresMajor:18,programRoot,opsPlan});
 const completed=[];let failureInjected=false;
 try{
  await database.prepare(targets);await database.fence(targets,assertWriterFence);
  for(const target of targets)for(const domain of target.domains){
   await assertWriterFence();await database.migrate(target,domain,assertWriterFence);await database.verifyDomain(target,domain,assertWriterFence);
   completed.push({database:target.database,domain});
   if(injectFailure){failureInjected=true;fail('VEREIN_TRANSITION_REHEARSAL_INJECTED_FAILURE');}
  }
  await database.applyOps(assertWriterFence);await database.verifyMirrorHistory(targets,assertWriterFence);await database.verifyCredentials();
  await database.releaseConnections(targets,assertWriterFence);
  return{schema:'bonni.verein-dev43-core-migration/v1',completed,opsPlanSha256:transitionDigest(cohort.authorization.intent.migration),liveReady:false};
 }catch(error){
  if(failureInjected)Object.assign(error,{rehearsalFailureReceipt:{schema:'bonni.verein-dev43-injected-failure/v1',completed,connectionsRemainFenced:true}});
  throw error;
 }finally{await database.close();}
}

/** Concrete Root-only clone rehearsal. Call only from the private measured host
 * supervisor. No HTTP, CLI entry, arbitrary paths/SQL or promotion switch exists.
 * It will stop at real missing plan/profile/signature/restore gates; those are not
 * replaced by mocked success values. Its journal is deliberately incomplete
 * until a separately measured old-software rollback probe is attached.
 */
export async function rehearseVereinDev43Transition({envelope,observedSourceEvidence,observedTargetImageId,assertWriterFence,rootCommand}){
 if(process.getuid?.()!==0)fail('VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
 const issuer=await import('./verein-transition-root-issuer.mjs');issuer.assertVereinRootCommand(rootCommand);await issuer.assertVereinWriterFence(rootCommand);
 const integrity=await import('../../dist/system/integrity/core-integrity-bootstrap.js'),original=integrity.CORE_INTEGRITY_RECEIPT;
 const [{stageSignedStueberlDev43Transition},{openVereinNativeCloneCohort},{default:pg},{observeVereinClone},h,
  {readManagedProductionPlan},{captureVereinOperationalDeltaPolicy,bindVereinNativeOperationalDelta}]=await Promise.all([
  import('../../dist/platform/module-manager/distribution/stueberl-dev43-transition.js'),import('./verein-dev43-native-cohort.mjs'),
  import('pg'),import('./verein-clone-observation.mjs'),import('../apps/app-package.mjs'),import('./core-x-production-migration-lib.mjs'),import('./verein-operational-delta.mjs'),
 ]);
 const stage=await stageSignedStueberlDev43Transition({envelope,observedSourceEvidence,observedTargetImageId,assertWriterFence,rootCommand});
 let cohort=null,mutated=false,requiresRecovery=false,journal=null,deltaPolicy,recoveryPhase='preserved';
 const {authorization}=stage,{intent}=authorization,control=path.join(CONTROL,intent.operationId);
 const append=async(phase,record)=>{
  if(!journal)journal={schema:'bonni.verein-dev43-rehearsal-journal/v1',operationId:intent.operationId,intentSha256:authorization.intentSha256,entries:[]};
  const index=journal.entries.length;if(REHEARSAL_PHASES[index]!==phase)fail('VEREIN_TRANSITION_REHEARSAL_ORDER_INVALID');
  const payload={sequence:index,phase,intentSha256:authorization.intentSha256,previousSha256:index?journal.entries[index-1].sha256:null,record};
  journal.entries.push({...payload,sha256:transitionDigest(payload)});await atomic(path.join(control,'rehearsal-journal.json'),journal);
 };
 try{
  if(await issuer.vereinTransitionCodeDigest(original.root)!==intent.migration.codeSha256)fail('VEREIN_TRANSITION_PROGRAM_BINDING_INVALID');
  const baseline=await privateJson(path.join(INPUT,'source-schema-probe.json'),h);
  if(h.sha256(baseline.bytes)!==intent.sourceEvidence.databaseCatalogueSha256)fail('VEREIN_TRANSITION_SOURCE_CHANGED');
  await coldSnapshot(intent,h);
  const opsPlan=await readManagedProductionPlan({programRoot:original.root,currentVersion:intent.transition.coreFrom,targetVersion:intent.transition.coreTo});
  if(transitionDigest(opsPlan.historyInventory.map(({name,sha256})=>({name,sha256})))!==transitionDigest(intent.migration.historyInventory)
   ||transitionDigest(opsPlan.applyMigrations.map(({name})=>name))!==transitionDigest(intent.migration.applyMigrations))fail('VEREIN_TRANSITION_OPS_PLAN_CHANGED');
  cohort=await openVereinNativeCloneCohort({envelope,assertWriterFence,rootCommand,appRoot:stage.appPackageRoot});
  if(cohort.authorization.intentSha256!==authorization.intentSha256||cohort.authorization.envelopeSha256!==authorization.envelopeSha256)fail('VEREIN_TRANSITION_AUTHORIZATION_CHANGED');
  await assertWriterFence();const before=await observe(cohort,baseline.value,pg,observeVereinClone);checkObservation(intent,before);
  if(transitionDigest(observationDatabases(before).map(database=>({name:database.name,sha256:database.baselineSchemaSha256})))!==intent.migration.sourceSchemaSha256)fail('VEREIN_TRANSITION_SOURCE_SCHEMA_CHANGED');
  if(await opsLedgerDigest(cohort,pg)!==intent.migration.sourceOpsLedgerSha256)fail('VEREIN_TRANSITION_SOURCE_OPS_LEDGER_CHANGED');
  const operationalClients=await clientsFor(cohort,pg);
  try{deltaPolicy=await captureVereinOperationalDeltaPolicy({authorization,clients:operationalClients,sourceBaseline:baseline.value,domainPolicy:cohort.domainPolicy});}
  finally{await Promise.allSettled(Object.values(operationalClients).map(client=>client.end()));}
  const filesBefore=await userFiles(rootCommand);
  if(filesBefore.profileSha256!==intent.migration.userFileProfileSha256||filesBefore.inventorySha256!==intent.sourceEvidence.fileInventorySha256)fail('VEREIN_TRANSITION_FILE_COHORT_CHANGED');
  const captured=await cohort.capture();
  await append('restored',{sourceSnapshotManifestSha256:intent.sourceEvidence.snapshotManifestSha256,sourceCatalogueSha256:intent.sourceEvidence.databaseCatalogueSha256,
   restoredOriginalRowsSha256:rowsDigest(before),cloneClusterId:before.databases.bonnix.clusterId,cloneDatabaseOids:observationDatabases(before).map(database=>database.oid),restoreReceiptSha256:transitionDigest(captured)});
  mutated=true;requiresRecovery=true;const core=await runCore(cohort,original.root,opsPlan,assertWriterFence);
  const appMaintenance=new URL(cohort.authority.maintenanceProfiles.default.maintenanceUrl);appMaintenance.pathname='/bonnix';
  const app=await stage.prepareDatabase({mode:'rehearsal',maintenanceDatabaseUrl:appMaintenance.href,assertWriterFence});
  const coreReplay=await runCore(cohort,original.root,opsPlan,assertWriterFence),appReplay=await stage.verifyDatabaseReplay();
  await append('migrated',{targetCoreImageId:intent.targetEvidence.coreImageId,targetAppTreeSha256:intent.targetEvidence.appTreeSha256,
   migrationPlanSha256:transitionDigest(intent.migration),coreOpsReceiptSha256:transitionDigest(core),appMigrationReceiptSha256:transitionDigest(app),replayReceiptSha256:transitionDigest({coreReplay,appReplay})});
  await assertWriterFence();const after=await observe(cohort,baseline.value,pg,observeVereinClone,deltaPolicy);checkObservation(intent,after);
  const filesAfter=await userFiles(rootCommand);
  if(filesAfter.inventorySha256!==filesBefore.inventorySha256)fail('VEREIN_TRANSITION_FILE_COHORT_CHANGED');
  await append('preserved',{beforeOriginalRowsSha256:rowsDigest(before),afterOriginalRowsSha256:rowsDigest(after),
   beforeCredentialsSha256:credentials(before),afterCredentialsSha256:credentials(after),sourceFileInventorySha256:filesBefore.inventorySha256,
   preservedFileInventorySha256:filesAfter.inventorySha256,observedCurrentRowsSha256:currentRowsDigest(after),approvedDeltaSha256:approvedDeltaDigest(after),
   verificationReceiptSha256:transitionDigest({before,after,filesBefore,filesAfter})});
  await stage.close();const roundTrip=await cohort.restoreRoundTrip({deltaPolicy,phase:'preserved'});requiresRecovery=false;
  await bindVereinNativeOperationalDelta(deltaPolicy,roundTrip);
  const restored=await observe(cohort,baseline.value,pg,observeVereinClone,deltaPolicy);checkObservation(intent,restored);
  let injected=null;requiresRecovery=true;recoveryPhase='injected-failure';try{await runCore(cohort,original.root,opsPlan,assertWriterFence,{injectFailure:true});}
  catch(error){if(error.code!=='VEREIN_TRANSITION_REHEARSAL_INJECTED_FAILURE'||!error.rehearsalFailureReceipt)throw error;injected=error.rehearsalFailureReceipt;}
  if(!injected)fail('VEREIN_TRANSITION_REAL_FAILURE_REHEARSAL_REQUIRED');
  const failureRoundTrip=await cohort.restoreRoundTrip({deltaPolicy,phase:'injected-failure'});requiresRecovery=false;
  await bindVereinNativeOperationalDelta(deltaPolicy,failureRoundTrip);
  const rollback=await observe(cohort,baseline.value,pg,observeVereinClone,deltaPolicy);checkObservation(intent,rollback);
  const rollbackFiles=await userFiles(rootCommand);
  if(rollbackFiles.inventorySha256!==filesBefore.inventorySha256)fail('VEREIN_TRANSITION_FILE_COHORT_CHANGED');
  await append('rollback-restored',{sourceSnapshotManifestSha256:intent.sourceEvidence.snapshotManifestSha256,restoredOriginalRowsSha256:rowsDigest(rollback),
   restoredCredentialFingerprint:credentials(rollback),restoredFileInventorySha256:rollbackFiles.inventorySha256,
   observedCurrentRowsSha256:currentRowsDigest(rollback),approvedDeltaSha256:approvedDeltaDigest(rollback),nativeRestorePlanSha256:failureRoundTrip.operational.bonnix.planSha256,
   restoreReceiptSha256:transitionDigest({roundTrip,injected,failureRoundTrip})});
  const pending={schema:'bonni.verein-dev43-rehearsal-pending/v1',intentSha256:authorization.intentSha256,
   state:'awaiting-exact-source-runtime-rollback-proof',journalSha256:transitionDigest(journal),liveReady:false};
  await atomic(path.join(control,'rehearsal-state.json'),pending);return pending;
 }catch(error){
  let recovery=null;
  if(requiresRecovery&&cohort){
   // The genuine native restore remains the only recovery mechanism after
   // possible DDL. Keep its failure visible and never substitute file rollback.
   try{await stage.close();recovery=await cohort.restoreRoundTrip({deltaPolicy,phase:recoveryPhase});requiresRecovery=false;}
   catch{recovery={state:'native-restore-failed-closed'};}
  }
  await atomic(path.join(control,'rehearsal-state.json'),{schema:'bonni.verein-dev43-rehearsal-pending/v1',intentSha256:authorization.intentSha256,
   state:requiresRecovery?'failed-closed-full-native-restore-required':mutated?'native-restored-awaiting-preservation-review':'preflight-rejected',
   recoveryReceiptSha256:recovery?transitionDigest(recovery):null,errorCode:/^[A-Z0-9_]+$/.test(error.code||'')?error.code:'VEREIN_TRANSITION_REHEARSAL_FAILED',liveReady:false});
  throw error;
 }finally{await stage.close();await cohort?.close();}
}

/** Inspection only. Even a syntactically complete external journal cannot be
 * used as a promotion flag: there is deliberately no promote adapter here. */
export function inspectVereinRehearsalJournal(authorization,journal){return validateVereinRehearsalJournal(authorization,journal);}

/** Fixed, Root-branded private command dispatch. Pending clone evidence is
 * never relabelled as a completed seal or executable promotion authority. */
export async function executeVereinSupervisedCommand(command){
 const issuer=await import('./verein-transition-root-issuer.mjs');issuer.assertVereinRootProcess();
 const {authorization,envelope}=issuer.assertVereinRootCommand(command);await issuer.assertVereinWriterFence(command);
 const control=path.join(CONTROL,command.operationId);
 if(command.command==='rehearse'){
  const source=await issuer.readVereinPrivateRecord(path.join(INPUT,'source-evidence.json'));
  const {assertVereinSourceEvidence}=await import('./verein-dev43-transition-contract.mjs');assertVereinSourceEvidence(authorization,source.value);
  const pending=await rehearseVereinDev43Transition({envelope,observedSourceEvidence:source.value,observedTargetImageId:authorization.intent.targetEvidence.coreImageId,assertWriterFence:()=>issuer.assertVereinWriterFence(command),rootCommand:command});
  return issuer.createVereinSupervisedResult(command,{rehearsalJournalSha256:pending.journalSha256,rollbackStateSha256:transitionDigest(pending)});
 }
 if(command.command==='prepare-seal'){
  const state=await issuer.readVereinPrivateRecord(path.join(control,'rehearsal-state.json'));
  const journal=await issuer.readVereinPrivateRecord(path.join(control,'rehearsal-journal.json'));
  const {validateVereinRehearsalPrefix}=await import('./verein-dev43-transition-contract.mjs');
  const checked=validateVereinRehearsalPrefix(authorization,journal.value);
  if(state.value.intentSha256!==command.intentSha256||state.value.state!=='awaiting-exact-source-runtime-rollback-proof'||state.value.journalSha256!==checked.journalSha256)fail('VEREIN_TRANSITION_REHEARSAL_INCOMPLETE');
  // This challenge describes completed private clone phases. It grants no
  // runtime launch, accepts no operator success flag and is not a seal.
  const challenge={schema:'bonni.verein-original-runtime-probe-challenge/v1',operationId:command.operationId,intentSha256:command.intentSha256,supervisorPlanSha256:command.supervisorPlanSha256,profileSha256:command.profileSha256,sourceCoreImageId:authorization.intent.sourceEvidence.coreImageId,sourceRuntimeManifestSha256:authorization.intent.sourceEvidence.coreRuntimeManifestSha256,sourceCatalogueSha256:authorization.intent.sourceEvidence.databaseCatalogueSha256,sourceCredentialFingerprint:authorization.intent.sourceEvidence.runtimeCredentialFingerprint,rehearsalJournalSha256:checked.journalSha256,rollbackEntrySha256:checked.finalEntrySha256,executable:false};
  await atomic(path.join(control,'old-runtime-probe-challenge.json'),challenge);
  return issuer.createVereinSupervisedResult(command,{probeChallengeSha256:transitionDigest(challenge),rehearsalJournalSha256:checked.journalSha256});
 }
 // The historical 21-file review has no actual old-runtime probe entry, no
 // legacy scope-absence native-completion adapter and no admitted promotion
 // lifecycle. These closed gates must stay visible in a source draft.
 if(command.command==='seal')fail('VEREIN_TRANSITION_ORIGINAL_RUNTIME_PROBE_REQUIRED');
 if(command.command==='promote')fail('VEREIN_TRANSITION_EXECUTABLE_PROMOTION_NOT_ADMITTED');
 if(['recover','recover-rehearsal'].includes(command.command))fail('VEREIN_TRANSITION_ORIGINAL_NATIVE_RECOVERY_ADAPTER_REQUIRED');
 fail('VEREIN_TRANSITION_COMMAND_INVALID');
}
