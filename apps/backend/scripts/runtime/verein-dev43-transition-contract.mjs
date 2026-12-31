import {createHash,verify} from 'node:crypto';

export const VEREIN_TRANSITION_SCHEMA='bonni.verein-dev43-stueberl-transition/v1';
export const VEREIN_TRANSITION_SIGNATURE_DOMAIN='BONNI-VEREIN-DEV43-STUEBERL-TRANSITION/v1\n';
export const VEREIN_SOURCE_IMAGE='sha256:ea6d46a5678ac76b3dce4e443dddd432586d2f31d1f3e575e37f2d1a9fa2c5cb';
export const VEREIN_APP_UPGRADE_ID='20261229-stueberl-purchasing-documents-intake-v1';
export const VEREIN_PAIR=Object.freeze({coreFrom:'0.1.22-x-DEV43',coreTo:'0.1.24',moduleKey:'app.stueberlapp',appFrom:'0.2.2-x-DEV31+a',appTo:'0.0.6'});
export const canonicalTransition=value=>Array.isArray(value)?'['+value.map(canonicalTransition).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalTransition(value[key])).join(',')+'}':JSON.stringify(value);
export const transitionDigest=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:canonicalTransition(value)).digest('hex');
const issued=new WeakSet();
const fail=code=>{throw Object.assign(new Error(code),{code});};
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
function exact(value,keys){if(!record(value)||Object.keys(value).sort().join(',')!==[...keys].sort().join(','))fail('VEREIN_TRANSITION_FORMAT_INVALID');}
const sha=value=>{if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))fail('VEREIN_TRANSITION_DIGEST_INVALID');};
const key=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value))fail('VEREIN_TRANSITION_KEY_INVALID');};
const image=value=>{if(typeof value!=='string'||!/^sha256:[a-f0-9]{64}$/.test(value))fail('VEREIN_TRANSITION_IMAGE_INVALID');};
const cluster=value=>{if(typeof value!=='string'||!/^[1-9][0-9]{0,23}$/.test(value))fail('VEREIN_TRANSITION_CLUSTER_INVALID');};
function freeze(value){if(value&&typeof value==='object'){for(const entry of Object.values(value))freeze(entry);Object.freeze(value);}return value;}
function stringList(value){if(!Array.isArray(value)||value.length>2048)fail('VEREIN_TRANSITION_OPS_PLAN_INVALID');for(const[index,name]of value.entries())if(typeof name!=='string'||!/^\d{8}-[a-z0-9][a-z0-9._-]*\.sql$/.test(name)||index>0&&name<=value[index-1])fail('VEREIN_TRANSITION_OPS_PLAN_INVALID');}

/** Fixed-purpose contract. This is not a request option accepted by App update. */
export function validateVereinTransitionIntent(value,{now=new Date()}={}){
 exact(value,['schema','operationId','environment','issuedAt','expiresAt','transition','sourceEvidence','targetEvidence','migration','rehearsalPolicy']);
 if(value.schema!==VEREIN_TRANSITION_SCHEMA||value.environment!=='verein'||typeof value.operationId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.operationId))fail('VEREIN_TRANSITION_IDENTITY_INVALID');
 exact(value.transition,Object.keys(VEREIN_PAIR));
 if(canonicalTransition(value.transition)!==canonicalTransition(VEREIN_PAIR))fail('VEREIN_TRANSITION_PAIR_DENIED');
 const issuedAt=Date.parse(value.issuedAt),expiresAt=Date.parse(value.expiresAt),time=now instanceof Date?now.getTime():NaN;
 if(typeof value.issuedAt!=='string'||typeof value.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.issuedAt)||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.expiresAt)||!Number.isFinite(issuedAt)||!Number.isFinite(expiresAt)||!Number.isFinite(time)||new Date(issuedAt).toISOString()!==value.issuedAt||new Date(expiresAt).toISOString()!==value.expiresAt||issuedAt>time+60000||expiresAt<=time||expiresAt<=issuedAt||expiresAt-issuedAt>7*24*60*60*1000)fail('VEREIN_TRANSITION_TIME_INVALID');
 const source=value.sourceEvidence;
 exact(source,['kind','coreImageId','coreRuntimeManifestSha256','appSourceManifestSha256','registryManifestSha256','snapshotManifestSha256','databaseCatalogueSha256','fileInventorySha256','routingSha256','runtimeCredentialFingerprint','previousReceiptSha256','databases']);
 if(source.kind!=='legacy-digest-operator-attested/v1'||source.coreImageId!==VEREIN_SOURCE_IMAGE)fail('VEREIN_TRANSITION_SOURCE_DENIED');
 for(const [name,digest]of Object.entries(source))if(name.endsWith('Sha256')&&name!=='previousReceiptSha256')sha(digest);
 sha(source.runtimeCredentialFingerprint);if(source.previousReceiptSha256!==null)sha(source.previousReceiptSha256);
 if(!Array.isArray(source.databases)||source.databases.length!==2)fail('VEREIN_TRANSITION_DATABASES_INVALID');
 for(const [index,database]of source.databases.entries()){
  exact(database,['name','oid','clusterId','schemaInventorySha256','originalRowsSha256']);
  if(database.name!==['bonnix','bonnix_redundant'][index]||!Number.isSafeInteger(database.oid)||database.oid<1)fail('VEREIN_TRANSITION_DATABASES_INVALID');
  cluster(database.clusterId);sha(database.schemaInventorySha256);sha(database.originalRowsSha256);
 }
 if(source.databases[0].clusterId!==source.databases[1].clusterId||source.databases[0].oid===source.databases[1].oid)fail('VEREIN_TRANSITION_DATABASES_INVALID');
 const target=value.targetEvidence;
 exact(target,['coreImageId','coreIntegritySha256','coreProgramSha256','coreKeyId','appArchiveSha256','appTreeSha256','appEnvelopeSha256','appReleaseKeyId','appKeyId','releaseSequence']);
 image(target.coreImageId);if(target.coreImageId===source.coreImageId)fail('VEREIN_TRANSITION_TARGET_INVALID');
 for(const [name,digest]of Object.entries(target))if(name.endsWith('Sha256'))sha(digest);
 for(const name of ['coreKeyId','appReleaseKeyId','appKeyId'])key(target[name]);
 if(!Number.isSafeInteger(target.releaseSequence)||target.releaseSequence<1)fail('VEREIN_TRANSITION_TARGET_INVALID');
 const migration=value.migration;
 exact(migration,['historyInventory','applyMigrations','sourceOpsLedgerSha256','appUpgradePlanSha256','sourceSchemaSha256','targetSchemaSha256','mirrorPolicySha256','cohortProfileSha256','userFileProfileSha256','supervisorPlanSha256','legacyDomainPolicySha256','codeSha256']);
 if(!Array.isArray(migration.historyInventory)||!migration.historyInventory.length||migration.historyInventory.length>2048)fail('VEREIN_TRANSITION_OPS_PLAN_INVALID');
 const names=[];for(const item of migration.historyInventory){exact(item,['name','sha256']);names.push(item.name);sha(item.sha256);}
 stringList(names);stringList(migration.applyMigrations);
 if(migration.applyMigrations.some(name=>!names.includes(name)))fail('VEREIN_TRANSITION_OPS_PLAN_INVALID');
 for(const [name,digest]of Object.entries(migration))if(name.endsWith('Sha256'))sha(digest);
 exact(value.rehearsalPolicy,['requireSuccessfulRehearsal','requireRestoreRoundTrip','requireOriginalRowsPreserved','requireCredentialsPreserved']);
 if(Object.values(value.rehearsalPolicy).some(required=>required!==true))fail('VEREIN_TRANSITION_REHEARSAL_POLICY_INVALID');
 return value;
}

/** Explicit trust injection is for offline signing tooling/tests only.
 * Production adapters independently reload original integrity-protected trust. */
export function verifyVereinTransitionIntent(envelope,{trustedKeys,now=new Date()}={}){
 exact(envelope,['signed','signature']);exact(envelope.signature,['scope','keyId','signature']);
 const intent=validateVereinTransitionIntent(envelope.signed,{now}),signature=envelope.signature;
 const trusted=trustedKeys instanceof Map?trustedKeys.get(signature.keyId):null;
 if(signature.scope!=='RELEASE'||!trusted?.scopes?.includes('RELEASE')||typeof signature.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature.signature)||!verify(null,Buffer.from(VEREIN_TRANSITION_SIGNATURE_DOMAIN+canonicalTransition(intent)),trusted.publicKey,Buffer.from(signature.signature,'base64')))fail('VEREIN_TRANSITION_SIGNATURE_INVALID');
 const result=freeze({intent:structuredClone(intent),intentSha256:transitionDigest(intent),envelopeSha256:transitionDigest(envelope),releaseKeyId:signature.keyId});issued.add(result);return result;
}
export function assertVerifiedVereinTransition(value){if(!value||!issued.has(value))fail('VEREIN_TRANSITION_AUTHORIZATION_REQUIRED');return value;}

/** Pure observed binding check; observations must come from the offline Helper,
 * never from HTTP or an App-supplied success flag. */
export function assertVereinSourceEvidence(authorization,observed){
 const {intent}=assertVerifiedVereinTransition(authorization);
 if(canonicalTransition(observed)!==canonicalTransition(intent.sourceEvidence))fail('VEREIN_TRANSITION_SOURCE_CHANGED');
 return true;
}
export function assertVereinTargetEvidence(authorization,observed){
 const {intent}=assertVerifiedVereinTransition(authorization);
 if(canonicalTransition(observed)!==canonicalTransition(intent.targetEvidence))fail('VEREIN_TRANSITION_TARGET_CHANGED');
 return true;
}

export const REHEARSAL_PHASES=Object.freeze(['restored','migrated','preserved','rollback-restored','completed']);
/** Checks a private helper-produced hash chain. It does not import a freely
 * supplied {ok:true} result and cannot itself manufacture execution evidence. */
function validateVereinJournal(authorization,journal,expectedPhases){
 const {intent,intentSha256}=assertVerifiedVereinTransition(authorization);
 exact(journal,['schema','operationId','intentSha256','entries']);
 if(journal.schema!=='bonni.verein-dev43-rehearsal-journal/v1'||journal.operationId!==intent.operationId||journal.intentSha256!==intentSha256||!Array.isArray(journal.entries)||journal.entries.length!==expectedPhases.length)fail('VEREIN_TRANSITION_REHEARSAL_INCOMPLETE');
 let previous=null;
 for(const [index,entry]of journal.entries.entries()){
  exact(entry,['sequence','phase','intentSha256','previousSha256','record','sha256']);
  if(entry.sequence!==index||entry.phase!==expectedPhases[index]||entry.intentSha256!==intentSha256||entry.previousSha256!==previous)fail('VEREIN_TRANSITION_REHEARSAL_CHAIN_INVALID');
  const {sha256,...payload}=entry;if(sha256!==transitionDigest(payload))fail('VEREIN_TRANSITION_REHEARSAL_CHAIN_INVALID');
  sha(sha256);previous=sha256;
  const record=entry.record;
  if(entry.phase==='restored'){
   exact(record,['sourceSnapshotManifestSha256','sourceCatalogueSha256','restoredOriginalRowsSha256','cloneClusterId','cloneDatabaseOids','restoreReceiptSha256']);
   if(record.sourceSnapshotManifestSha256!==intent.sourceEvidence.snapshotManifestSha256||record.sourceCatalogueSha256!==intent.sourceEvidence.databaseCatalogueSha256||record.restoredOriginalRowsSha256!==transitionDigest(intent.sourceEvidence.databases.map(database=>({name:database.name,sha256:database.originalRowsSha256}))))fail('VEREIN_TRANSITION_RESTORE_BINDING_INVALID');
   cluster(record.cloneClusterId);if(record.cloneClusterId===intent.sourceEvidence.databases[0].clusterId||!Array.isArray(record.cloneDatabaseOids)||record.cloneDatabaseOids.length!==2||record.cloneDatabaseOids.some(oid=>!Number.isSafeInteger(oid)||oid<1)||record.cloneDatabaseOids[0]===record.cloneDatabaseOids[1])fail('VEREIN_TRANSITION_CLONE_IDENTITY_INVALID');
   sha(record.restoreReceiptSha256);
  }else if(entry.phase==='migrated'){
   exact(record,['targetCoreImageId','targetAppTreeSha256','migrationPlanSha256','coreOpsReceiptSha256','appMigrationReceiptSha256','replayReceiptSha256']);
   if(record.targetCoreImageId!==intent.targetEvidence.coreImageId||record.targetAppTreeSha256!==intent.targetEvidence.appTreeSha256||record.migrationPlanSha256!==transitionDigest(intent.migration))fail('VEREIN_TRANSITION_MIGRATION_BINDING_INVALID');
   for(const name of ['coreOpsReceiptSha256','appMigrationReceiptSha256','replayReceiptSha256'])sha(record[name]);
  }else if(entry.phase==='preserved'){
   exact(record,['beforeOriginalRowsSha256','afterOriginalRowsSha256','beforeCredentialsSha256','afterCredentialsSha256','sourceFileInventorySha256','preservedFileInventorySha256','observedCurrentRowsSha256','approvedDeltaSha256','verificationReceiptSha256']);
   const rows=transitionDigest(intent.sourceEvidence.databases.map(database=>({name:database.name,sha256:database.originalRowsSha256})));
   if(record.beforeOriginalRowsSha256!==rows||record.afterOriginalRowsSha256!==rows||record.beforeCredentialsSha256!==intent.sourceEvidence.runtimeCredentialFingerprint||record.afterCredentialsSha256!==intent.sourceEvidence.runtimeCredentialFingerprint||record.sourceFileInventorySha256!==intent.sourceEvidence.fileInventorySha256||record.preservedFileInventorySha256!==intent.sourceEvidence.fileInventorySha256)fail('VEREIN_TRANSITION_PRESERVATION_FAILED');for(const name of ['observedCurrentRowsSha256','approvedDeltaSha256','verificationReceiptSha256'])sha(record[name]);
  }else if(entry.phase==='rollback-restored'){
   exact(record,['sourceSnapshotManifestSha256','restoredOriginalRowsSha256','restoredCredentialFingerprint','restoredFileInventorySha256','observedCurrentRowsSha256','approvedDeltaSha256','nativeRestorePlanSha256','restoreReceiptSha256']);
   if(record.sourceSnapshotManifestSha256!==intent.sourceEvidence.snapshotManifestSha256||record.restoredOriginalRowsSha256!==transitionDigest(intent.sourceEvidence.databases.map(database=>({name:database.name,sha256:database.originalRowsSha256})))||record.restoredCredentialFingerprint!==intent.sourceEvidence.runtimeCredentialFingerprint||record.restoredFileInventorySha256!==intent.sourceEvidence.fileInventorySha256)fail('VEREIN_TRANSITION_ROLLBACK_NOT_PROVEN');for(const name of ['observedCurrentRowsSha256','approvedDeltaSha256','nativeRestorePlanSha256','restoreReceiptSha256'])sha(record[name]);
  }else{
   exact(record,['targetProgramSha256','transitionCodeSha256','originalCoreIntegritySha256','appEnvelopeSha256']);
   if(record.targetProgramSha256!==intent.targetEvidence.coreProgramSha256||record.transitionCodeSha256!==intent.migration.codeSha256||record.originalCoreIntegritySha256!==intent.targetEvidence.coreIntegritySha256||record.appEnvelopeSha256!==intent.targetEvidence.appEnvelopeSha256)fail('VEREIN_TRANSITION_PROGRAM_BINDING_INVALID');
  }
 }
 return freeze({schema:expectedPhases.length===REHEARSAL_PHASES.length?'bonni.verein-dev43-rehearsal-receipt/v1':'bonni.verein-dev43-rehearsal-prefix/v1',operationId:intent.operationId,intentSha256,journalSha256:transitionDigest(journal),finalEntrySha256:previous});
}

export function validateVereinRehearsalJournal(authorization,journal){return validateVereinJournal(authorization,journal,REHEARSAL_PHASES);}
export function validateVereinRehearsalPrefix(authorization,journal){return validateVereinJournal(authorization,journal,REHEARSAL_PHASES.slice(0,4));}
