import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import test from 'node:test';
import {canonicalTransition,transitionDigest,VEREIN_PAIR,VEREIN_SOURCE_IMAGE,VEREIN_TRANSITION_SCHEMA,VEREIN_TRANSITION_SIGNATURE_DOMAIN,
 validateVereinTransitionIntent,verifyVereinTransitionIntent,assertVerifiedVereinTransition,assertVereinSourceEvidence,
 assertVereinTargetEvidence,validateVereinRehearsalJournal,REHEARSAL_PHASES,type VereinTransitionIntent} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';
import {compareModuleVersions} from '../apps/backend/dist/platform/module-manager/compatibility/module-version.js';

const now=new Date('2026-12-30T12:00:00.000Z');
const signer=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519');
const trust=new Map([['fixture-release',{publicKey:signer.publicKey,scopes:['RELEASE']}]]);
const hash=(n:number)=>String(n).padStart(64,'0');
function fixture():VereinTransitionIntent{return{
 schema:VEREIN_TRANSITION_SCHEMA,operationId:'00000000-0000-4000-8000-000000000001',environment:'verein',issuedAt:'2026-12-30T11:00:00.000Z',expiresAt:'2026-12-31T12:00:00.000Z',transition:{...VEREIN_PAIR},
 sourceEvidence:{kind:'legacy-digest-operator-attested/v1',coreImageId:VEREIN_SOURCE_IMAGE,coreRuntimeManifestSha256:hash(1),appSourceManifestSha256:hash(2),registryManifestSha256:hash(3),snapshotManifestSha256:hash(4),databaseCatalogueSha256:hash(5),fileInventorySha256:hash(6),routingSha256:hash(7),runtimeCredentialFingerprint:hash(8),previousReceiptSha256:null,databases:[{name:'bonnix',oid:100,clusterId:'1234',schemaInventorySha256:hash(10),originalRowsSha256:hash(11)},{name:'bonnix_redundant',oid:101,clusterId:'1234',schemaInventorySha256:hash(12),originalRowsSha256:hash(13)}]},
 targetEvidence:{coreImageId:'sha256:'+hash(20),coreIntegritySha256:hash(21),coreProgramSha256:hash(22),coreKeyId:'fixture-core',appArchiveSha256:hash(23),appTreeSha256:hash(24),appEnvelopeSha256:hash(25),appReleaseKeyId:'fixture-release',appKeyId:'fixture-stueberl',releaseSequence:50},
 migration:{historyInventory:[{name:'20261224-fixture.sql',sha256:hash(30)}],applyMigrations:['20261224-fixture.sql'],sourceOpsLedgerSha256:hash(31),appUpgradePlanSha256:hash(32),sourceSchemaSha256:hash(33),targetSchemaSha256:hash(34),mirrorPolicySha256:hash(35),cohortProfileSha256:hash(37),userFileProfileSha256:hash(38),supervisorPlanSha256:hash(38),legacyDomainPolicySha256:hash(38),codeSha256:hash(36)},
 rehearsalPolicy:{requireSuccessfulRehearsal:true,requireRestoreRoundTrip:true,requireOriginalRowsPreserved:true,requireCredentialsPreserved:true},
};}
function envelope(value=fixture(),domain=VEREIN_TRANSITION_SIGNATURE_DOMAIN,key=signer.privateKey){return{signed:value,signature:{scope:'RELEASE',keyId:'fixture-release',signature:sign(null,Buffer.from(domain+canonicalTransition(value)),key).toString('base64')}};}
function authorized(value=fixture()){return verifyVereinTransitionIntent(envelope(value),{trustedKeys:trust,now});}
const denied=(work:()=>unknown,code?:string)=>assert.throws(work,(error:any)=>typeof error?.code==='string'&&(!code||error.code===code));

test('one fixed explicit legacy-attested transition verifies without claiming a historical signature',()=>{
 const auth=authorized();assert.equal(auth.intent.sourceEvidence.kind,'legacy-digest-operator-attested/v1');assert.equal(auth.releaseKeyId,'fixture-release');
 assert.equal(auth.intentSha256,transitionDigest(fixture()));assert.equal(Object.isFrozen(auth.intent.sourceEvidence),true);
 assert.equal(assertVerifiedVereinTransition(auth),auth);
});

const mutations:[string,(intent:any)=>void][]=[
 ['another environment',v=>v.environment='test'],['another Core origin',v=>v.transition.coreFrom='0.1.22-x-DEV44'],
 ['another Core target',v=>v.transition.coreTo='0.1.25'],['another App',v=>v.transition.moduleKey='app.kontorapp'],
 ['another old App',v=>v.transition.appFrom='0.2.2-x-DEV30+a'],['another new App',v=>v.transition.appTo='0.0.7'],
 ['source image drift',v=>v.sourceEvidence.coreImageId='sha256:'+hash(99)],['historical signature claim',v=>v.sourceEvidence.kind='previously-signed-release'],
 ['unbound database',v=>v.sourceEvidence.databases[0].name='test'],['missing reserve',v=>v.sourceEvidence.databases.pop()],
 ['duplicate OID',v=>v.sourceEvidence.databases[1].oid=v.sourceEvidence.databases[0].oid],['mixed source clusters',v=>v.sourceEvidence.databases[1].clusterId='1235'],
 ['unsafe OID',v=>v.sourceEvidence.databases[0].oid=Number.MAX_SAFE_INTEGER+1],['source equals target',v=>v.targetEvidence.coreImageId=v.sourceEvidence.coreImageId],
 ['invalid digest',v=>v.sourceEvidence.routingSha256='bad'],['invalid release sequence',v=>v.targetEvidence.releaseSequence=0],
 ['unknown SQL',v=>v.migration.applyMigrations=['20261225-unlisted.sql']],['missing Ops inventory',v=>v.migration.historyInventory=[]],
 ['missing Ops list member',v=>v.migration.applyMigrations=Array(1)],['noncanonical timestamp',v=>v.issuedAt='2026-12-30 11:00:00Z'],
 ['free SQL payload',v=>v.migration.sql='DROP SCHEMA core CASCADE'],['skipped rehearsal',v=>v.rehearsalPolicy.requireSuccessfulRehearsal=false],
 ['expired intent',v=>v.expiresAt='2026-12-30T11:59:59.000Z'],['future intent',v=>v.issuedAt='2026-12-30T12:10:00.000Z'],
 ['unbounded intent lifetime',v=>v.expiresAt='2027-01-30T12:00:00.000Z'],['boolean downgrade switch',v=>v.allowDowngrade=true],
];
for(const [name,mutate]of mutations)test('rejects '+name,()=>{const value=fixture();mutate(value);denied(()=>validateVereinTransitionIntent(value,{now}));});

test('signature requires RELEASE scope and the original purpose-separated bytes',()=>{
 denied(()=>verifyVereinTransitionIntent(envelope(fixture(),'BONNI-STANDALONE-APP/v1\n'),{trustedKeys:trust,now}),'VEREIN_TRANSITION_SIGNATURE_INVALID');
 denied(()=>verifyVereinTransitionIntent(envelope(fixture(),VEREIN_TRANSITION_SIGNATURE_DOMAIN,other.privateKey),{trustedKeys:trust,now}),'VEREIN_TRANSITION_SIGNATURE_INVALID');
 denied(()=>verifyVereinTransitionIntent(envelope(),{trustedKeys:new Map([['fixture-release',{publicKey:signer.publicKey,scopes:['APP:STUEBERLAPP']}]]),now}),'VEREIN_TRANSITION_SIGNATURE_INVALID');
});
test('mutation after signing and forged in-process authorization are rejected',()=>{
 const value=envelope();value.signed.targetEvidence.appTreeSha256=hash(99);
 denied(()=>verifyVereinTransitionIntent(value,{trustedKeys:trust,now}),'VEREIN_TRANSITION_SIGNATURE_INVALID');
 denied(()=>assertVerifiedVereinTransition({...authorized()}),'VEREIN_TRANSITION_AUTHORIZATION_REQUIRED');
});
test('actual source/target must match all signed fields, including absent previous receipt',()=>{
 const auth=authorized();assert.equal(assertVereinSourceEvidence(auth,fixture().sourceEvidence),true);assert.equal(assertVereinTargetEvidence(auth,fixture().targetEvidence),true);
 const changed=fixture().sourceEvidence;changed.previousReceiptSha256=hash(99);denied(()=>assertVereinSourceEvidence(auth,changed),'VEREIN_TRANSITION_SOURCE_CHANGED');
 const target=fixture().targetEvidence;target.coreKeyId='another';denied(()=>assertVereinTargetEvidence(auth,target),'VEREIN_TRANSITION_TARGET_CHANGED');
});

function rehearsal(auth=authorized()){
 const {intent,intentSha256}=auth,source=intent.sourceEvidence,target=intent.targetEvidence;
 const rows=transitionDigest(source.databases.map(database=>({name:database.name,sha256:database.originalRowsSha256})));
 const records=[
  {sourceSnapshotManifestSha256:source.snapshotManifestSha256,sourceCatalogueSha256:source.databaseCatalogueSha256,restoredOriginalRowsSha256:rows,cloneClusterId:'5678',cloneDatabaseOids:[200,201],restoreReceiptSha256:hash(40)},
  {targetCoreImageId:target.coreImageId,targetAppTreeSha256:target.appTreeSha256,migrationPlanSha256:transitionDigest(intent.migration),coreOpsReceiptSha256:hash(41),appMigrationReceiptSha256:hash(42),replayReceiptSha256:hash(43)},
  {beforeOriginalRowsSha256:rows,afterOriginalRowsSha256:rows,beforeCredentialsSha256:source.runtimeCredentialFingerprint,afterCredentialsSha256:source.runtimeCredentialFingerprint,sourceFileInventorySha256:source.fileInventorySha256,preservedFileInventorySha256:source.fileInventorySha256,observedCurrentRowsSha256:hash(46),approvedDeltaSha256:hash(47),verificationReceiptSha256:hash(44)},
  {sourceSnapshotManifestSha256:source.snapshotManifestSha256,restoredOriginalRowsSha256:rows,restoredCredentialFingerprint:source.runtimeCredentialFingerprint,restoredFileInventorySha256:source.fileInventorySha256,observedCurrentRowsSha256:hash(48),approvedDeltaSha256:hash(49),nativeRestorePlanSha256:hash(50),restoreReceiptSha256:hash(45)},
  {targetProgramSha256:target.coreProgramSha256,transitionCodeSha256:intent.migration.codeSha256,originalCoreIntegritySha256:target.coreIntegritySha256,appEnvelopeSha256:target.appEnvelopeSha256},
 ];
 let previous:string|null=null;
 return{schema:'bonni.verein-dev43-rehearsal-journal/v1',operationId:intent.operationId,intentSha256,entries:records.map((record,index)=>{const entry={sequence:index,phase:REHEARSAL_PHASES[index],intentSha256,previousSha256:previous,record};const sha256=transitionDigest(entry);previous=sha256;return{...entry,sha256};})};
}
function rechain(journal:ReturnType<typeof rehearsal>){let previous:string|null=null;for(const entry of journal.entries){entry.previousSha256=previous;const {sha256:_old,...payload}=entry;entry.sha256=transitionDigest(payload);previous=entry.sha256;}return journal;}
test('complete private-helper journal validates deterministically without any success boolean',()=>{
 const auth=authorized(),journal=rehearsal(auth);assert.deepEqual(validateVereinRehearsalJournal(auth,journal),validateVereinRehearsalJournal(auth,journal));
 denied(()=>validateVereinRehearsalJournal(auth,{ok:true}),'VEREIN_TRANSITION_FORMAT_INVALID');
 const missing=rehearsal(auth);missing.entries.pop();denied(()=>validateVereinRehearsalJournal(auth,missing),'VEREIN_TRANSITION_REHEARSAL_INCOMPLETE');
});
test('rehearsal detects corrupt chain and independently binds preservation/rollback/clone/code',()=>{
 const auth=authorized();
 const corrupt=rehearsal(auth);corrupt.entries[0]!.sha256=hash(99);denied(()=>validateVereinRehearsalJournal(auth,corrupt),'VEREIN_TRANSITION_REHEARSAL_CHAIN_INVALID');
 for(const [index,field,value,code]of [
  [0,'cloneClusterId','1234','VEREIN_TRANSITION_CLONE_IDENTITY_INVALID'],
  [1,'targetAppTreeSha256',hash(99),'VEREIN_TRANSITION_MIGRATION_BINDING_INVALID'],
  [2,'afterOriginalRowsSha256',hash(99),'VEREIN_TRANSITION_PRESERVATION_FAILED'],
  [3,'restoredCredentialFingerprint',hash(99),'VEREIN_TRANSITION_ROLLBACK_NOT_PROVEN'],
  [4,'transitionCodeSha256',hash(99),'VEREIN_TRANSITION_PROGRAM_BINDING_INVALID'],
 ] as const){const journal=rehearsal(auth);(journal.entries[index]!.record as any)[field]=value;denied(()=>validateVereinRehearsalJournal(auth,rechain(journal)),code);}
});
test('normal module ordering still regards 0.0.6 as a downgrade',()=>assert.equal(compareModuleVersions('0.2.2-x-DEV31+a','0.0.6'),1));

test('new private bindings are mandatory and purpose-signed',()=>{
 for(const field of ['supervisorPlanSha256','legacyDomainPolicySha256'] as const){
  const missing:any=fixture();delete missing.migration[field];denied(()=>validateVereinTransitionIntent(missing,{now}));
  const changed=envelope();changed.signed.migration[field]=hash(99);denied(()=>verifyVereinTransitionIntent(changed,{trustedKeys:trust,now}),'VEREIN_TRANSITION_SIGNATURE_INVALID');
 }
 assert.equal(VEREIN_PAIR.coreTo,'0.1.24');
});

import {selectVereinSupervisorProfile,validateVereinCommand,assertVereinRootCommand,createVereinSupervisedResult,issueVereinRootCommand} from '../apps/backend/scripts/runtime/verein-transition-root-issuer.mjs';
import {validateVereinFileProfile,VEREIN_FILE_ROOTS} from '../apps/backend/scripts/runtime/verein-transition-files.mjs';
import {validateVereinRehearsalPrefix} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';
function supervisorPlan(){return{schema:'bonni.verein-private-supervisor-plan/v2',environment:'verein',operationId:fixture().operationId,profiles:Object.fromEntries(['rehearsal','promote'].map((role,index)=>[role,{environment:'verein',operationId:fixture().operationId,role:index?'live':'clone',target:{containerId:hash(100+index*2),imageId:fixture().targetEvidence.coreImageId},database:{containerId:hash(101+index*2)},network:{id:hash(110+index)}}]))};}
test('signed role plan selects fixed command roles and never aliases live and clone',()=>{
 const plan=supervisorPlan(),value=fixture();value.migration.supervisorPlanSha256=transitionDigest(plan);const auth=authorized(value);
 for(const [command,role]of [['rehearse','rehearsal'],['prepare-seal','rehearsal'],['seal','rehearsal'],['recover-rehearsal','rehearsal'],['promote','promote'],['recover','promote']])assert.equal(selectVereinSupervisorProfile(auth,plan,command!,value.operationId).role,role);
 denied(()=>selectVereinSupervisorProfile(auth,{...plan,environment:'test'},'promote',value.operationId));
 const alias=supervisorPlan();alias.profiles.promote!.target.containerId=alias.profiles.rehearsal!.target.containerId;value.migration.supervisorPlanSha256=transitionDigest(alias);denied(()=>selectVereinSupervisorProfile(authorized(value),alias,'promote',value.operationId),'VEREIN_TRANSITION_ROLE_COHORTS_NOT_DISTINCT');
 for(const invalid of ['verify','arbitrary','promote --force'])denied(()=>validateVereinCommand(invalid,value.operationId),'VEREIN_TRANSITION_COMMAND_INVALID');
});
test('copied Root command and success objects never issue authority',()=>{
 denied(()=>assertVereinRootCommand({ok:true}),'VEREIN_TRANSITION_ROOT_COMMAND_REQUIRED');
 denied(()=>createVereinSupervisedResult({ok:true} as never,{receiptSha256:hash(1)}),'VEREIN_TRANSITION_ROOT_COMMAND_REQUIRED');
});
test('ordinary runtime is denied before original integrity or private file access',async()=>{
 assert.notEqual(process.getuid?.(),0,'Run the Root-denial assertion as the ordinary runtime user.');
 await assert.rejects(issueVereinRootCommand('rehearse',fixture().operationId),(error:any)=>error?.code==='VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
});
test('four private phases produce a prefix, never a completed rehearsal seal',()=>{
 const auth=authorized(),journal=rehearsal(auth);journal.entries.pop();
 const prefix=validateVereinRehearsalPrefix(auth,journal);assert.equal(prefix.schema,'bonni.verein-dev43-rehearsal-prefix/v1');
 denied(()=>validateVereinRehearsalJournal(auth,journal),'VEREIN_TRANSITION_REHEARSAL_INCOMPLETE');
});

test('complete file classifications bind all four roots and preserve licenses as data',()=>{
 const source=Object.keys(VEREIN_FILE_ROOTS).map(role=>({role,path:'.',kind:'directory',uid:1000,gid:1000,mode:448,xattrsSha256:hash(1)}));
 source.push({role:'modules',path:'app/stueberlapp/manifest.ts',kind:'file',uid:1000,gid:1000,mode:420,xattrsSha256:hash(1)});
 const entries=source.map(row=>({role:row.role,path:row.path,classification:row.kind==='file'?'program':'data',targetPath:row.path,programPackage:row.kind==='file'?'STUEBERLAPP':null}));
 const profile={schema:'bonni.verein-user-file-profile/v2',environment:'verein',operationId:fixture().operationId,sourceInventorySha256:transitionDigest(source),roots:Object.entries(VEREIN_FILE_ROOTS).map(([role,path])=>({role,path})),entries};
 const value=fixture();value.migration.userFileProfileSha256=transitionDigest(profile);value.sourceEvidence.fileInventorySha256=transitionDigest(source.filter(row=>row.kind!=='file'));
 assert.equal(validateVereinFileProfile(authorized(value),profile,source).data.length,4);
 const unknown=structuredClone(profile);unknown.entries.pop();value.migration.userFileProfileSha256=transitionDigest(unknown);denied(()=>validateVereinFileProfile(authorized(value),unknown,source),'VEREIN_TRANSITION_FILE_PROFILE_INCOMPLETE');
 const licenses=structuredClone(profile);licenses.entries.find(row=>row.role==='licenses')!.classification='program';licenses.entries.find(row=>row.role==='licenses')!.programPackage='CORE';value.migration.userFileProfileSha256=transitionDigest(licenses);denied(()=>validateVereinFileProfile(authorized(value),licenses,source),'VEREIN_TRANSITION_PROGRAM_CLASSIFICATION_DENIED');
 const remap=structuredClone(profile);remap.roots[0]!.path='/host/arbitrary' as any;value.migration.userFileProfileSha256=transitionDigest(remap);denied(()=>validateVereinFileProfile(authorized(value),remap,source),'VEREIN_TRANSITION_FILE_ROOT_CHANGED');
});
