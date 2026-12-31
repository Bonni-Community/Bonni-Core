import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {verifyVereinTransitionIntent,assertVerifiedVereinTransition,VEREIN_PAIR,transitionDigest} from './verein-dev43-transition-contract.mjs';
import {selectVereinNativePhaseRestoreRequest,vereinNativeRestorePhasePaths} from './verein-dev43-native-request.mjs';

const INPUT='/run/bonni-transition';
const CONTROL='/var/lib/bonni-transition-control';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const instances=new WeakSet();
const roundTrips=new WeakSet();
const restoredObservations=new WeakSet();
// Closed until the full Root-bound PG18 two-phase rehearsal/recovery is verified.
// Real lower-driver dumps and OIDs alone do not admit this Root release gate.
export const VEREIN_LEGACY_NATIVE_RESTORE_ADMITTED=false;
const deepFreeze=value=>{if(value&&typeof value==='object'){for(const entry of Object.values(value))deepFreeze(entry);Object.freeze(value);}return value;};
const restoreMetadata=['owner','ownerOid','acl','settings','connectionLimit','encoding','collate','ctype','provider','security','securityHash'];
/** Lower comparison only; never mints Native or Root authority. */
export function assertVereinNativeRestoredSecurity(target,current,stage){
 if(!target||!current||!stage||current.originalOid!==stage.shadowOid||stage.originalOid!==target.originalOid
  ||stage.receipt?.shadowOid!==stage.shadowOid||stage.receipt?.clusterId!==target.clusterId
  ||current.securityHash!==transitionDigest(current.security))fail('VEREIN_TRANSITION_RESTORED_SECURITY_CHANGED');
 for(const field of ['key','database','clusterKey','clusterId','domains','bindings',...restoreMetadata.filter(key=>!['security','securityHash'].includes(key))])
  if(transitionDigest(current[field]??null)!==transitionDigest(target[field]??null))fail('VEREIN_TRANSITION_RESTORED_SECURITY_CHANGED');
 const key=item=>transitionDigest([item.kind,item.schema,item.name,item.arguments]);
 const actual=new Map(current.security.map(item=>[key(item),item])),rules=new Map((stage.receipt.extraObjects||[]).map(item=>[key(item),item]));
 if(actual.size!==current.security.length||rules.size!==(stage.receipt.extraObjects||[]).length)fail('VEREIN_TRANSITION_RESTORED_SECURITY_CHANGED');
 for(const item of target.security)if(transitionDigest(actual.get(key(item))??null)!==transitionDigest(item))fail('VEREIN_TRANSITION_RESTORED_SECURITY_CHANGED');
 const source=new Set(target.security.map(key));
 const grants=items=>items.map(({grantee,privilege,grantable})=>({grantee,privilege,grantable})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en'));
 for(const item of current.security.filter(item=>!source.has(key(item))))if(!rules.has(key(item)))fail('VEREIN_TRANSITION_RESTORED_SECURITY_CHANGED');
 for(const rule of rules.values()){
  const item=actual.get(key(rule));
  if(!item||item.owner!==rule.owner||transitionDigest(grants(item.acl.filter(entry=>entry.grantee!==rule.owner)))!==transitionDigest(grants(rule.grants)))fail('VEREIN_TRANSITION_RESTORED_SECURITY_CHANGED');
 }
 return transitionDigest(current.security);
}
async function privateRecord(file,h){
 const bytes=await h.readFile(file,32*1024*1024),state=await fs.lstat(file);
 if(state.uid!==0||(state.mode&0o077)!==0)fail('VEREIN_TRANSITION_PRIVATE_INPUT_UNSAFE');
 return{bytes,value:JSON.parse(bytes.toString())};
}
async function atomic(file,value){
 const temporary=file+'.'+randomUUID()+'.tmp',handle=await fs.open(temporary,'wx',0o600);
 try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}
 await fs.rename(temporary,file);const directory=await fs.open(path.dirname(file),'r');try{await directory.sync();}finally{await directory.close();}
}
function maintenance(value){
 let url;try{url=new URL(value);}catch{fail('VEREIN_TRANSITION_CLONE_MAINTENANCE_INVALID');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||!['coredb','database'].includes(url.hostname)
  ||(url.port&&url.port!=='5432')||url.pathname!=='/postgres'||!url.username||!url.password||url.hash||url.search)
  fail('VEREIN_TRANSITION_CLONE_MAINTENANCE_INVALID');
 return url;
}
function profileTopology(authority,intent){
 const entries=Object.entries(authority.maintenanceProfiles);
 if(entries.length!==1||entries[0][0]!=='default')fail('VEREIN_TRANSITION_CLONE_PROFILE_UNSUPPORTED');
 maintenance(entries[0][1].maintenanceUrl);
 const tools=entries[0][1].tools;
 if(tools?.psql!=='/usr/local/bin/psql'||tools?.pgDump!=='/usr/local/bin/pg_dump'||tools?.pgRestore!=='/usr/local/bin/pg_restore')
  fail('VEREIN_TRANSITION_CLONE_TOOLS_INVALID');
 const targets=authority.profile.targets;
 if(targets.length!==2)fail('VEREIN_TRANSITION_CLONE_PROFILE_UNSUPPORTED');
 for(const [index,target]of targets.entries()){
  const expected=['normal','redundant'][index],name=['bonnix','bonnix_redundant'][index];
  if(target.key!=='verein-'+expected||target.database!==name||(target.clusterKey||'default')!=='default'
   ||!target.domains.includes('core')||!target.domains.includes('stueberl')
   ||target.bindings.length!==target.domains.length
   ||target.bindings.some(binding=>binding.target!==expected||binding.schema!==binding.domain||binding.role!==binding.domain+'_user')
   ||target.domains.some(domain=>!target.bindings.some(binding=>binding.domain===domain)))
   fail('VEREIN_TRANSITION_CLONE_PROFILE_UNSUPPORTED');
 }
 if(transitionDigest([...targets[0].domains].sort())!==transitionDigest([...targets[1].domains].sort()))fail('VEREIN_TRANSITION_CLONE_PROFILE_UNSUPPORTED');
 if(authority.profileSha256!==intent.migration.cohortProfileSha256)fail('VEREIN_TRANSITION_CLONE_PROFILE_CHANGED');
 return targets;
}

/** Root-only native cohort adapter for an ALREADY independently restored clone.
 * It creates fresh real native receipts; the legacy pg_dumpall is never relabelled
 * as an old native capture. The private supervisor supplies a refreshed measured
 * writer/network fence, never an HTTP boolean. No promotion or App launch exists.
 */
export async function openVereinNativeCloneCohort({envelope,assertWriterFence,rootCommand,appRoot}){
 if(process.getuid?.()!==0)fail('VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
 const integrity=await import('../../dist/system/integrity/core-integrity-bootstrap.js');
 const original=integrity.CORE_INTEGRITY_RECEIPT;
 if(original.version!==VEREIN_PAIR.coreTo)fail('VEREIN_TRANSITION_TARGET_CORE_INVALID');
 const h=await import('../apps/app-package.mjs');
 const issuer=await import('./verein-transition-root-issuer.mjs');
 const commandAuthority=issuer.assertVereinRootCommand(rootCommand);await issuer.assertVereinWriterFence(rootCommand);
 if(rootCommand.role!=='rehearsal')fail('VEREIN_TRANSITION_CLONE_ROLE_REQUIRED');
 const trustedKeys=await h.loadAppTrust(path.join(original.root,'apps/APP-INSTALL-TRUST.json'));
 const authorization=verifyVereinTransitionIntent(envelope,{trustedKeys}),intent=authorization.intent;
 if(commandAuthority.authorization.intentSha256!==authorization.intentSha256)fail('VEREIN_TRANSITION_AUTHORIZATION_CHANGED');
 const coreBytes=await h.readFile(path.join(original.root,'CORE-INTEGRITY.json'),32*1024*1024);
 if(h.sha256(coreBytes)!==intent.targetEvidence.coreIntegritySha256
  ||transitionDigest(JSON.parse(coreBytes.toString()).payload)!==intent.targetEvidence.coreProgramSha256
  ||original.keyId!==intent.targetEvidence.coreKeyId)fail('VEREIN_TRANSITION_TARGET_CHANGED');
 if(typeof assertWriterFence!=='function')fail('VEREIN_TRANSITION_PRIVATE_SUPERVISOR_FENCE_REQUIRED');
 await h.plainDirectory(INPUT);const inputState=await fs.lstat(INPUT);
 if(inputState.uid!==0||(inputState.mode&0o022)!==0)fail('VEREIN_TRANSITION_PRIVATE_INPUT_UNSAFE');
 const rawProfile=await privateRecord(path.join(INPUT,'cohort-profile.json'),h);
 if(h.sha256(rawProfile.bytes)!==intent.migration.cohortProfileSha256)fail('VEREIN_TRANSITION_CLONE_PROFILE_CHANGED');
 const controlRoot=path.join(CONTROL,intent.operationId,'native'),requestRoot=path.join(controlRoot,'requests');
 await fs.mkdir(controlRoot,{recursive:true,mode:0o700});await h.plainDirectory(CONTROL);
 for(const root of [CONTROL,path.dirname(controlRoot),controlRoot]){const state=await fs.lstat(root);if(state.uid!==0||(state.mode&0o077)!==0)fail('VEREIN_TRANSITION_CONTROL_UNSAFE');}
 await fs.mkdir(requestRoot,{mode:0o700,recursive:true});
 const context={profileFile:path.join(INPUT,'cohort-profile.json'),controlRoot,requestRoot,controllerRoot:CONTROL,
  storageRoot:'/var/lib/bonni/product/storage',backendRoot:path.join(original.root,'apps/backend'),
  gateFile:path.join(controlRoot,'launch-gate.json'),coreVersion:VEREIN_PAIR.coreTo};
 const [{readRestoreMaintenanceProfile,captureFullDatabaseBackup,createHostRestoreRuntime},
  {createPostgresCohortBackupDriver},{createRestoreAppParticipants}]=await Promise.all([
  import('../backup/restore-host-runtime.mjs'),import('../backup/postgres-cohort-driver.mjs'),import('../backup/restore-app-participants.mjs'),
 ]);
 const authority=await readRestoreMaintenanceProfile(context);
 const configured=profileTopology(authority,intent);
 // Fixed root mapping; a signed profile is not permission to restore arbitrary
 // program/host paths. The actual legacy-to-container file mapping stays a
 // separately reviewed host preparation step.
 if(authority.roots.configurationRoot!=='/opt/bonni/core/modules'||authority.roots.runSystemRoot!=='/var/lib/bonni/runtime'
  ||authority.backupRoot!=='/var/lib/bonni/product/storage/system/backups')fail('VEREIN_TRANSITION_CLONE_FILE_ROOTS_UNSUPPORTED');
 const backup=createPostgresCohortBackupDriver({maintenanceProfiles:authority.maintenanceProfiles});
 await assertWriterFence();
 const targets=deepFreeze(await backup.inspect(configured));
 if(targets.length!==2||targets.some(target=>target.clusterId===intent.sourceEvidence.databases[0].clusterId)
  ||targets[0].clusterId!==targets[1].clusterId||targets[0].originalOid===targets[1].originalOid)fail('VEREIN_TRANSITION_CLONE_IDENTITY_INVALID');
 const cloneClusterId=targets[0].clusterId,{default:pg}=await import('pg');
 const domain=await import('./verein-dev43-domain-adapter.mjs');
 const baseline=await privateRecord(path.join(INPUT,'source-schema-probe.json'),h),policyInput=await privateRecord(path.join(INPUT,'legacy-domain-policy.json'),h);
 const clients={};let domainPolicy,absenceProof,legacyAdmission;
 try{
  for(const name of ['bonnix','bonnix_redundant']){const url=new URL(authority.maintenanceProfiles.default.maintenanceUrl);url.pathname='/'+name;const client=new pg.Client({connectionString:url.href,connectionTimeoutMillis:10000});await client.connect();clients[name]=client;}
  domainPolicy=await domain.verifyVereinLegacyDomainPolicy(authorization,{policy:policyInput.value,normal:clients.bonnix,reserve:clients.bonnix_redundant});
  absenceProof=await domain.captureVereinLegacyAbsenceProof({authorization,clients,sourceBaselineBytes:baseline.bytes,appRoot,domainPolicy});
  legacyAdmission=domain.createVereinLegacyParticipantAdmission({authorization,absenceProof,domainPolicy,targets});
 }finally{await Promise.allSettled(Object.values(clients).map(client=>client.end()));}
 if((authority.profile.appParticipants||[]).length!==0)fail('VEREIN_TRANSITION_LEGACY_PROFILE_REQUIRES_ABSENT_APP_SCOPE');
 const appParticipantsFactory=options=>createRestoreAppParticipants({...options,vereinLegacyAdmission:legacyAdmission,vereinLegacyAppRoot:appRoot});
 const participants=await appParticipantsFactory({maintenanceProfiles:authority.maintenanceProfiles,
  stateRoot:path.join(controlRoot,'app-participants'),participants:[],
  coreAuthorities:[{canonicalKey:'verein-normal',replicaKeys:['verein-redundant'],journalDisposition:'replay-to-reserve'}]});
 const restoreContracts={app:participants.preparePlan(intent.operationId,targets),capture:participants.prepareCapturePlan(targets),core:participants.prepareCorePlan(targets)};
 if(transitionDigest(restoreContracts)!==intent.migration.mirrorPolicySha256)fail('VEREIN_TRANSITION_RESTORE_POLICY_CHANGED');
 let snapshot=null,closed=false,busy=false,captureAttempted=false;
 let activeOids=new Map(targets.map(target=>[target.key,target.originalOid]));
 const exclusive=async work=>{if(closed||busy)fail('VEREIN_TRANSITION_COHORT_BUSY_OR_CLOSED');busy=true;try{return await work();}finally{busy=false;}};
 const verify=async()=>{
  if(closed)fail('VEREIN_TRANSITION_COHORT_CLOSED');await assertWriterFence();
  const fresh=await readRestoreMaintenanceProfile(context);
  profileTopology(fresh,intent);
  if(transitionDigest(fresh.routingHashes)!==transitionDigest(authority.routingHashes))fail('VEREIN_TRANSITION_ROUTING_CHANGED');
  // Name/DNS equality is not physical cohort identity. Recheck the immutable
  // clone cluster on every mutation fence, including native Restore callbacks.
  // DB OIDs may legitimately change through that verified native Restore.
  const connection=new pg.Client({connectionString:fresh.maintenanceProfiles.default.maintenanceUrl,connectionTimeoutMillis:10000});
  try{
   await connection.connect();const actual=(await connection.query("SELECT system_identifier::text AS cluster,current_setting('server_version_num')::integer AS version,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS super FROM pg_control_system()")).rows[0];
   if(actual?.cluster!==cloneClusterId||Math.floor(actual?.version/10000)!==18||actual?.super!==true)fail('VEREIN_TRANSITION_CLONE_IDENTITY_INVALID');
  }finally{await connection.end();}
 };
 const runtime=Object.freeze({authorization,context,authority,targets,restoreContracts,domainPolicy,absenceProof,liveReady:false,
  async inspect(){await verify();const current=await backup.inspect(configured);if(current.length!==2||current.some(target=>target.clusterId===intent.sourceEvidence.databases[0].clusterId||target.originalOid!==activeOids.get(target.key))||current[0].clusterId!==current[1].clusterId)fail('VEREIN_TRANSITION_CLONE_IDENTITY_INVALID');return current;},
  async capture(){return exclusive(async()=>{
   if(captureAttempted)fail('VEREIN_TRANSITION_CAPTURE_ALREADY_USED');captureAttempted=true;await verify();
   const plan={opId:randomUUID(),profileHash:authority.profileSha256,targets};
   const release=await backup.acquire(plan);let complete=false;
   try{
    await verify();await backup.fence(plan);
    const receipt=await captureFullDatabaseBackup({authority,backupId:'backup-verein-'+intent.operationId,
     sourcePlan:plan,sourceTargets:targets,driver:backup,verifyWritersStopped:verify,reason:'legacy-clone-before-transition:'+intent.operationId});
    const proof=await backup.verify(plan,receipt.receipts);
    if(proof.verified!==true)fail('VEREIN_TRANSITION_NATIVE_CAPTURE_INCOMPLETE');
    snapshot={receipt,proof};await atomic(path.join(controlRoot,'clone-capture.json'),{intentSha256:authorization.intentSha256,...snapshot});
    await verify();await backup.releaseOriginalConnections(plan);complete=true;return structuredClone(snapshot);
   }finally{
    await release();
    // Failed capture never reopens the databases. Recovery must inspect the
    // original driver state; no generic cleanup is allowed to lower its fence.
    if(!complete)await atomic(path.join(controlRoot,'capture-failed.json'),{intentSha256:authorization.intentSha256,state:'failed-closed'});
   }
  });},
  async restoreRoundTrip({deltaPolicy,phase}={}){return exclusive(async()=>{
   if(!VEREIN_LEGACY_NATIVE_RESTORE_ADMITTED)fail('VEREIN_TRANSITION_FULL_NATIVE_RESTORE_VERIFICATION_REQUIRED');
   if(!deltaPolicy)fail('VEREIN_TRANSITION_FULL_RESTORED_OBSERVATION_REQUIRED');
   await verify();if(!snapshot)fail('VEREIN_TRANSITION_NATIVE_CAPTURE_REQUIRED');
   const phaseContext={...context,...vereinNativeRestorePhasePaths(controlRoot,phase)};
   await fs.mkdir(phaseContext.requestRoot,{recursive:true,mode:0o700});
   for(const root of [path.join(controlRoot,'roundtrips'),phaseContext.controlRoot,phaseContext.requestRoot]){const state=await fs.lstat(root);if(!state.isDirectory()||state.isSymbolicLink()||state.uid!==0||(state.mode&0o077)!==0)fail('VEREIN_TRANSITION_CONTROL_UNSAFE');}
   const file=path.join(phaseContext.requestRoot,'restore-request.json');
   let previous=null;
   try{previous=(await privateRecord(file,h)).value;}
   catch(error){if(error.code!=='ENOENT')throw error;}
   const request=selectVereinNativePhaseRestoreRequest(previous,{intentSha256:authorization.intentSha256,operationId:intent.operationId,backupId:snapshot.receipt.backupId,phase});
   if(previous===null){
    await fs.writeFile(file,JSON.stringify(request)+'\n',{flag:'wx',mode:0o600});
   }
   const clock=async()=>{const client=new pg.Client({connectionString:authority.maintenanceProfiles.default.maintenanceUrl,connectionTimeoutMillis:10000});try{await client.connect();return(await client.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS value")).rows[0].value;}finally{await client.end();}};
   let fromUtc=await clock(),replayMeasurement=null;
   const restore=await createHostRestoreRuntime(phaseContext,{appParticipantsFactory,bindRestoreTargets:async(current,{manifest,authority:restoreAuthority})=>{
    const manifestBytes=await h.readFile(path.join(restoreAuthority.backupLocation,'manifest.json'),128*1024*1024);
    if(manifest.id!==snapshot.receipt.backupId||h.sha256(manifestBytes)!==snapshot.receipt.manifestHash)fail('VEREIN_TRANSITION_NATIVE_CAPTURE_CHANGED');
    const bound=current.map(actual=>{
     const source=targets.find(target=>target.key===actual.key),capture=snapshot.receipt.receipts.find(receipt=>receipt.key===actual.key);
     if(!source||!capture||actual.originalOid!==activeOids.get(actual.key)||actual.clusterId!==source.clusterId
      ||actual.dumpSha256!==capture.dumpSha256||actual.dumpPath!==capture.outputPath)fail('VEREIN_TRANSITION_NATIVE_CAPTURE_CHANGED');
     for(const field of ['database','clusterKey','domains','bindings','encoding','collate','ctype','provider'])
      if(transitionDigest(actual[field]??null)!==transitionDigest(source[field]??null))fail('VEREIN_TRANSITION_NATIVE_CAPTURE_CHANGED');
     return {...actual,...Object.fromEntries(restoreMetadata.map(key=>[key,source[key]])),
      captureSecurity:actual.security,captureSecurityHash:actual.securityHash,
      captureDatabaseCatalog:Object.fromEntries(['owner','ownerOid','acl','settings','connectionLimit'].map(key=>[key,actual[key]])),
      captureDatabaseCatalogHash:transitionDigest(Object.fromEntries(['owner','ownerOid','acl','settings','connectionLimit'].map(key=>[key,actual[key]])))};
    });
    domain.assertVereinLegacyParticipantAdmission(legacyAdmission).assertTargets(bound);return bound;
   },completeCohorts:async(plan,staged)=>{
    // Measure exact new batch identities before the ORIGINAL completion code
    // drains them. No replacement replay, SQL, generation or success port.
    const measurementFile=path.join(phaseContext.controlRoot,'replay-'+plan.opId+'.json');let previousMeasurement=null;
    try{previousMeasurement=(await privateRecord(measurementFile,h)).value;}catch(error){if(error.code!=='ENOENT')throw error;}
    const measured=previousMeasurement?.acknowledged||{};
    if(previousMeasurement){
     if(previousMeasurement.intentSha256!==authorization.intentSha256||previousMeasurement.planSha256!==plan.planHash)fail('VEREIN_TRANSITION_NATIVE_REPLAY_MEASUREMENT_CHANGED');
     fromUtc=previousMeasurement.fromUtc;
    }
    for(const domain of previousMeasurement?[]:['core','stueberl']){
     const canonical=plan.targets.find(target=>target.key==='verein-normal'),stage=staged.find(item=>item.key===canonical.key);
     const url=new URL(authority.maintenanceProfiles.default.maintenanceUrl);url.pathname='/'+stage.shadowDatabase;
     const client=new pg.Client({connectionString:url.href,connectionTimeoutMillis:10000});
     try{
      await client.connect();await client.query('BEGIN READ ONLY');
      measured[domain]=(await client.query(`SELECT id::text FROM ${domain}_mirror.batch ORDER BY position`)).rows.map(row=>row.id);
      await client.query('COMMIT');
     }finally{await client.end();}
    }
    replayMeasurement={intentSha256:authorization.intentSha256,planSha256:plan.planHash,fromUtc,acknowledged:measured};
    if(!previousMeasurement)await atomic(measurementFile,replayMeasurement);
    const proof=await participants.completeCohorts(plan,staged);
    // The returned proof remains the original participant proof. Extra
    // measurement only describes which real ACKs its actual replay created.
    return proof;
   }});
   const result=await restore.restore({verifyWritersStopped:verify});
   if(result.processed!==true)fail('VEREIN_TRANSITION_NATIVE_RESTORE_INCOMPLETE');
   // This verifies the actual native DB/OID/receipt and complete App/Core
   // cohorts. It does not publish an initial generation or authorize startup.
   const launch=await restore.launchAllowed();
   await verify();const toUtc=await clock(),state=result.result;
   if(!replayMeasurement){
    replayMeasurement=(await privateRecord(path.join(phaseContext.controlRoot,'replay-'+state.plan.opId+'.json'),h)).value;
    if(replayMeasurement.intentSha256!==authorization.intentSha256)fail('VEREIN_TRANSITION_NATIVE_REPLAY_MEASUREMENT_CHANGED');fromUtc=replayMeasurement.fromUtc;
   }
   if(!replayMeasurement||replayMeasurement.planSha256!==state.planHash||state.phase!=='completed'||state.cohorts?.verified!==true)fail('VEREIN_TRANSITION_NATIVE_REPLAY_MEASUREMENT_REQUIRED');
   const boundPlan={...state.plan,planHash:state.planHash};
   const current=await backup.inspect(configured),cohorts=await participants.verifyCohorts(boundPlan,state.staged);
   if(cohorts.scopes.length||cohorts.legacyAbsences?.length!==2
    ||transitionDigest(cohorts)!==transitionDigest(state.cohorts))fail('VEREIN_TRANSITION_NATIVE_ABSENCE_COMPLETION_REQUIRED');
   const security=[],operational={};
   for(const [index,name]of ['bonnix','bonnix_redundant'].entries()){
    const key=['verein-normal','verein-redundant'][index],stage=state.staged.find(item=>item.key===key);
    if(!stage?.receipt)fail('VEREIN_TRANSITION_NATIVE_COMPLETION_REQUIRED');
    const target=state.plan.targets.find(target=>target.key===key),actual=current.find(target=>target.key===key),absence=cohorts.legacyAbsences.find(value=>value.key===key);
    if(!absence||absence.nativeReceiptSha256!==transitionDigest(stage.receipt))fail('VEREIN_TRANSITION_NATIVE_ABSENCE_COMPLETION_REQUIRED');
    security.push({key,sha256:assertVereinNativeRestoredSecurity(target,actual,stage)});
    operational[name]={operationId:state.plan.opId,planSha256:state.planHash,fromUtc,toUtc,
     completionReceipt:stage.receipt,scopeAbsenceReceipt:absence,
     mirrorAcknowledged:index===0?{core:[],stueberl:[]}:{core:replayMeasurement.acknowledged.core,stueberl:replayMeasurement.acknowledged.stueberl}};
   }
   const provisional=deepFreeze({schema:'bonni.verein-dev43-native-roundtrip/v1',intentSha256:authorization.intentSha256,
    snapshotManifestSha256:snapshot.receipt.manifestHash,phase,result,launch,operational,liveReady:false});
   roundTrips.add(provisional);
   try{
    const {bindVereinNativeOperationalDelta}=await import('./verein-operational-delta.mjs');
    await bindVereinNativeOperationalDelta(deltaPolicy,provisional);
    const clients={};let observation;
    try{
     for(const name of ['bonnix','bonnix_redundant']){const url=new URL(authority.maintenanceProfiles.default.maintenanceUrl);url.pathname='/'+name;
      const client=new pg.Client({connectionString:url.href,connectionTimeoutMillis:10000});await client.connect();clients[name]=client;}
     const {observeVereinClone}=await import('./verein-clone-observation.mjs');
     observation=await observeVereinClone({clients,sourceBaseline:baseline.value,domainPolicy,deltaPolicy});
    }finally{await Promise.allSettled(Object.values(clients).map(client=>client.end()));}
    await verify();await restore.launchAllowed();
    const receipt=deepFreeze({...provisional,restoredObservationSha256:transitionDigest(observation),restoredSecuritySha256:transitionDigest(security)});
    roundTrips.add(receipt);restoredObservations.add(receipt);
    await domain.rebindVereinLegacyParticipantAdmission(legacyAdmission,receipt);
    activeOids=new Map(current.map(target=>[target.key,target.originalOid]));
    await bindVereinNativeOperationalDelta(deltaPolicy,receipt);
    await atomic(path.join(phaseContext.controlRoot,'clone-restore.json'),receipt);return receipt;
   }finally{roundTrips.delete(provisional);}
  });},
  async verifyRestoredRoundTrip(){
   // JSON alone cannot mint the in-process full-observation capability.
   fail('VEREIN_TRANSITION_FULL_NATIVE_RECOVERY_VERIFICATION_REQUIRED');
  },
  async close(){if(busy)fail('VEREIN_TRANSITION_COHORT_BUSY_OR_CLOSED');closed=true;},
 });
 instances.add(runtime);return runtime;
}
export function assertVereinNativeCloneCohort(value){if(!instances.has(value))fail('VEREIN_TRANSITION_NATIVE_COHORT_REQUIRED');return value;}
export function assertVereinNativeRoundTrip(value,authorization){
 const verified=assertVerifiedVereinTransition(authorization);
 if(!roundTrips.has(value)||value.intentSha256!==verified.intentSha256)fail('VEREIN_TRANSITION_NATIVE_ROUNDTRIP_REQUIRED');return value;
}

export function assertVereinNativeRestoredObservation(value,authorization){
 assertVereinNativeRoundTrip(value,authorization);
 if(!restoredObservations.has(value))fail('VEREIN_TRANSITION_FULL_RESTORED_OBSERVATION_REQUIRED');return value;
}
