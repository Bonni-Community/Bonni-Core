import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifyVereinTransitionIntent,assertVerifiedVereinTransition,VEREIN_PAIR,transitionDigest,canonicalTransition} from './verein-dev43-transition-contract.mjs';

export const VEREIN_COMMAND_ROLE=Object.freeze({rehearse:'rehearsal','prepare-seal':'rehearsal',seal:'rehearsal','recover-rehearsal':'rehearsal',promote:'promote',recover:'promote'});
export const VEREIN_TRANSITION_CODE_FILES=Object.freeze([
 'apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs',
 'apps/backend/scripts/runtime/verein-dev43-native-cohort.mjs',
 'apps/backend/scripts/runtime/verein-dev43-native-request.mjs',
 'apps/backend/scripts/runtime/verein-dev43-transition.mjs',
 'apps/backend/scripts/runtime/verein-clone-observation.mjs',
 'apps/backend/scripts/runtime/verein-operational-delta.mjs',
 'apps/backend/scripts/runtime/verein-dev43-domain-adapter.mjs',
 'apps/backend/scripts/runtime/verein-transition-root-issuer.mjs',
 'apps/backend/scripts/runtime/verein-transition-cli.mjs',
 'apps/backend/scripts/runtime/verein-transition-files.mjs',
 'apps/backend/scripts/backup/restore-app-participants.mjs',
 'apps/backend/scripts/runtime/verein-transition-hold.mjs',
 'apps/backend/scripts/runtime/verein-transition-lifecycle.mjs',
 'apps/backend/scripts/runtime/verein-transition-lifecycle-child.mjs',
 'apps/backend/scripts/runtime/verein-host-supervisor.py',
 'apps/backend/scripts/runtime/verein_host_transaction.py',
 'apps/backend/dist/platform/module-manager/distribution/stueberl-dev43-transition.js',
 'apps/backend/dist/platform/module-manager/distribution/verein-transition-stage-lifetime.js',
]);
const INPUT='/run/bonni-transition',JOBS='/run/bonni-transition-supervisor/jobs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const roots=new WeakMap();
const fail=code=>{throw Object.assign(new Error(code),{code});};
const exact=(value,keys,code)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...keys].sort().join(','))fail(code);};
export function assertVereinRootProcess(){
 if(process.platform!=='linux'||process.getuid?.()!==0||process.geteuid?.()!==0||process.getgid?.()!==0||process.getegid?.()!==0)fail('VEREIN_TRANSITION_ROOT_MAINTENANCE_REQUIRED');
 if(process.env.NODE_OPTIONS||process.execArgv.some(arg=>/^(?:--(?:require|import|loader|experimental-loader|inspect|inspect-brk|eval|input-type)|-r|-e)(?:=|$)/.test(arg)))fail('VEREIN_TRANSITION_LOADER_OVERRIDE_DENIED');
}
export function validateVereinCommand(command,operationId){
 if(!Object.hasOwn(VEREIN_COMMAND_ROLE,command)||!UUID.test(operationId||''))fail('VEREIN_TRANSITION_COMMAND_INVALID');
 return VEREIN_COMMAND_ROLE[command];
}
/** Fixed private paths are read only after original Core verification. */
export async function readVereinPrivateRecord(filename,maximum=64*1024*1024){
 if(typeof filename!=='string'||!path.isAbsolute(filename))fail('VEREIN_TRANSITION_PRIVATE_PATH_INVALID');
 let current=path.parse(filename).root;
 for(const name of path.relative(current,path.dirname(filename)).split(path.sep).filter(Boolean)){
  current=path.join(current,name);const state=await fs.lstat(current);
  if(!state.isDirectory()||state.isSymbolicLink()||state.uid!==0||(state.mode&0o022)!==0)fail('VEREIN_TRANSITION_PRIVATE_INPUT_UNSAFE');
 }
 const handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await handle.stat();
  if(!before.isFile()||before.nlink!==1||before.uid!==0||(before.mode&0o077)!==0||before.size<2||before.size>maximum)fail('VEREIN_TRANSITION_PRIVATE_INPUT_UNSAFE');
  const bytes=await handle.readFile(),after=await handle.stat();
  if(bytes.length!==before.size||before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)fail('VEREIN_TRANSITION_PRIVATE_INPUT_CHANGED');
  return {bytes,value:JSON.parse(bytes.toString('utf8'))};
 }finally{await handle.close();}
}
export function selectVereinSupervisorProfile(authorization,plan,command,operationId){
 const {intent}=assertVerifiedVereinTransition(authorization),role=validateVereinCommand(command,operationId);
 exact(plan,['schema','environment','operationId','profiles'],'VEREIN_TRANSITION_SUPERVISOR_PLAN_INVALID');
 exact(plan.profiles,['rehearsal','promote'],'VEREIN_TRANSITION_SUPERVISOR_PLAN_INVALID');
 if(plan.schema!=='bonni.verein-private-supervisor-plan/v2'||plan.environment!=='verein'||plan.operationId!==operationId||intent.operationId!==operationId||transitionDigest(plan)!==intent.migration.supervisorPlanSha256)fail('VEREIN_TRANSITION_SUPERVISOR_PLAN_CHANGED');
 const a=plan.profiles.rehearsal,b=plan.profiles.promote;
 for(const [name,profile]of Object.entries(plan.profiles)){
  if(!profile||profile.environment!=='verein'||profile.operationId!==operationId||profile.role!==(name==='rehearsal'?'clone':'live')||profile.target?.imageId!==intent.targetEvidence.coreImageId||!SHA.test(profile.target?.containerId||'')||!SHA.test(profile.database?.containerId||'')||profile.target.containerId===profile.database.containerId||!SHA.test(profile.network?.id||''))fail('VEREIN_TRANSITION_SUPERVISOR_PROFILE_INVALID');
 }
 const first=new Set([a.target.containerId,a.database.containerId]);
 if([b.target.containerId,b.database.containerId].some(id=>first.has(id))||a.network.id===b.network.id)fail('VEREIN_TRANSITION_ROLE_COHORTS_NOT_DISTINCT');
 return Object.freeze({role,profile:structuredClone(plan.profiles[role]),supervisorPlanSha256:transitionDigest(plan),profileSha256:transitionDigest(plan.profiles[role])});
}
export async function vereinTransitionCodeDigest(coreRoot){
 const entries=[];
 for(const relative of VEREIN_TRANSITION_CODE_FILES){const file=path.join(coreRoot,relative),state=await fs.lstat(file);if(!state.isFile()||state.isSymbolicLink())fail('VEREIN_TRANSITION_CODE_UNSAFE');entries.push({path:relative,sha256:transitionDigest(await fs.readFile(file))});}
 return transitionDigest(entries);
}
async function verifyTargetAppArchive(intent,trustedKeys,h){
 const archive=await h.readFile(path.join(INPUT,'stueberlapp.zip'),512*1024*1024);
 if(h.sha256(archive)!==intent.targetEvidence.appArchiveSha256)fail('VEREIN_TRANSITION_APP_ARCHIVE_CHANGED');
 const root=await fs.mkdtemp('/tmp/bonni-verein-package-');await fs.chmod(root,0o700);
 try{
  const zip=path.join(root,'package.zip'),payload=path.join(root,'PACKAGE');await fs.writeFile(zip,archive,{flag:'wx',mode:0o600});
  const {extractUpdateZip}=await import('../apps/safe-update-zip.mjs');await extractUpdateZip(zip,payload);
  const checked=await h.verifyApp({root:payload,trustedKeys,coreVersion:VEREIN_PAIR.coreTo});
  if(checked.moduleKind!=='app'||checked.moduleKey!==VEREIN_PAIR.moduleKey||checked.manifest.appId!=='STUEBERLAPP'||checked.manifest.version!==VEREIN_PAIR.appTo||checked.manifest.channel!=='stable'||checked.manifest.treeSha256!==intent.targetEvidence.appTreeSha256||checked.manifestSha256!==intent.targetEvidence.appEnvelopeSha256||checked.manifest.releaseSequence!==intent.targetEvidence.releaseSequence||!checked.packageManifest.signatures.some(s=>s.scope==='RELEASE'&&s.keyId===intent.targetEvidence.appReleaseKeyId)||!checked.packageManifest.signatures.some(s=>s.scope==='APP:STUEBERLAPP'&&s.keyId===intent.targetEvidence.appKeyId))fail('VEREIN_TRANSITION_APP_SIGNATURE_BINDING_INVALID');
  return checked.packageManifest;
 }finally{archive.fill(0);await fs.rm(root,{recursive:true,force:true});}
}
/** Original bootstrap precedes trust, intent, plan, configuration and DB imports. */
export async function issueVereinRootCommand(command,operationId){
 assertVereinRootProcess();validateVereinCommand(command,operationId);
 const backendRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
 const {CORE_INTEGRITY_RECEIPT:original}=await import(pathToFileURL(path.join(backendRoot,'dist/system/integrity/core-integrity-bootstrap.js')).href);
 if(original.version!==VEREIN_PAIR.coreTo)fail('VEREIN_TRANSITION_TARGET_CORE_INVALID');
 const h=await import('../apps/app-package.mjs');
 const trustedKeys=await h.loadAppTrust(path.join(original.root,'apps/APP-INSTALL-TRUST.json'));
 const input=await readVereinPrivateRecord(path.join(INPUT,'transition-intent.json'));
 const authorization=verifyVereinTransitionIntent(input.value,{trustedKeys}),intent=authorization.intent;
 if(intent.operationId!==operationId)fail('VEREIN_TRANSITION_OPERATION_CHANGED');
 const core=await h.readFile(path.join(original.root,'CORE-INTEGRITY.json'),32*1024*1024),coreIntegritySha256=h.sha256(core);
 if(coreIntegritySha256!==intent.targetEvidence.coreIntegritySha256||transitionDigest(JSON.parse(core.toString()).payload)!==intent.targetEvidence.coreProgramSha256||original.keyId!==intent.targetEvidence.coreKeyId)fail('VEREIN_TRANSITION_TARGET_CHANGED');
 const plan=await readVereinPrivateRecord(path.join(INPUT,'supervisor-plan.json'),4*1024*1024);
 const selection=selectVereinSupervisorProfile(authorization,plan.value,command,operationId);
 if(await vereinTransitionCodeDigest(original.root)!==intent.migration.codeSha256)fail('VEREIN_TRANSITION_PROGRAM_BINDING_INVALID');
 const packageManifest=await verifyTargetAppArchive(intent,trustedKeys,h);
 const result=Object.freeze({schema:'bonni.verein-verified-supervisor-command/v1',operationId,environment:'verein',command,role:selection.role,intentSha256:authorization.intentSha256,supervisorPlanSha256:selection.supervisorPlanSha256,profileSha256:selection.profileSha256,coreIntegritySha256});
 roots.set(result,{authorization,envelope:input.value,plan:plan.value,profile:selection.profile,original,packageManifest});return result;
}
export function assertVereinRootCommand(value){const authority=roots.get(value);if(!authority)fail('VEREIN_TRANSITION_ROOT_COMMAND_REQUIRED');return authority;}
export function validateVereinSupervisorLease(command,lease,identity,{now=new Date()}={}){
 const {authorization,profile}=assertVereinRootCommand(command),intent=authorization.intent;
 exact(lease,['schema','operationId','command','role','intentSha256','supervisorPlanSha256','profileSha256','coreIntegritySha256','targetImageId','measurementSha256','supervisorToolSha256','targetContainerId','journalHeadSha256','journalSequence','targetIdentity','phase','updatedAt','expiresAt'],'VEREIN_TRANSITION_SUPERVISOR_LEASE_INVALID');
 const time=now.getTime(),updated=Date.parse(lease.updatedAt),expires=Date.parse(lease.expiresAt);
 if(lease.schema!=='bonni.verein-private-supervision/v2'||lease.phase!=='writers-fenced'||lease.operationId!==command.operationId||lease.command!==command.command||lease.role!==command.role||lease.intentSha256!==command.intentSha256||lease.supervisorPlanSha256!==command.supervisorPlanSha256||lease.profileSha256!==command.profileSha256||lease.coreIntegritySha256!==command.coreIntegritySha256||lease.targetImageId!==intent.targetEvidence.coreImageId||lease.targetContainerId!==profile.target.containerId||![lease.measurementSha256,lease.supervisorToolSha256,lease.journalHeadSha256].every(value=>SHA.test(value||''))||!Number.isSafeInteger(lease.journalSequence)||lease.journalSequence<1||!Number.isFinite(time)||!Number.isFinite(updated)||!Number.isFinite(expires)||updated>time+1000||time-updated>15000||expires<=time||expires-updated>20000||expires<=updated||canonicalTransition(lease.targetIdentity)!==canonicalTransition(identity))fail('VEREIN_TRANSITION_FRESH_SUPERVISOR_LEASE_REQUIRED');
 return true;
}
async function currentIdentity(){
 const result={};for(const [field,name]of [['pidNamespace','pid'],['mountNamespace','mnt'],['cgroupNamespace','cgroup']]){const s=await fs.stat('/proc/self/ns/'+name);result[field]={device:s.dev,inode:s.ino};}
 const stat=await fs.readFile('/proc/1/stat','utf8');result.initStartTicks=stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/)[19];return result;
}
export async function assertVereinWriterFence(command){
 const authority=assertVereinRootCommand(command);assertVereinRootProcess();
 const lease=await readVereinPrivateRecord(path.join(JOBS,command.operationId+'.json'),128*1024),identity=await currentIdentity();validateVereinSupervisorLease(command,lease.value,identity);
 const expected=authority.profile.target.processIdentity;
 if(!expected||canonicalTransition(identity)!==canonicalTransition({pidNamespace:expected.pidNamespace,mountNamespace:expected.mountNamespace,cgroupNamespace:expected.cgroupNamespace,initStartTicks:expected.startTicks}))fail('VEREIN_TRANSITION_ACTUAL_NAMESPACE_CHANGED');
 const actualTool=transitionDigest({supervisor:transitionDigest(await fs.readFile(path.join(authority.original.root,'apps/backend/scripts/runtime/verein-host-supervisor.py'))),transaction:transitionDigest(await fs.readFile(path.join(authority.original.root,'apps/backend/scripts/runtime/verein_host_transaction.py')))});
 if(lease.value.supervisorToolSha256!==actualTool)fail('VEREIN_TRANSITION_SUPERVISOR_TOOL_CHANGED');return true;
}
export function createVereinSupervisedResult(command,evidence){
 assertVereinRootCommand(command);if(!evidence||!Object.keys(evidence).length||!Object.values(evidence).every(value=>SHA.test(value||'')))fail('VEREIN_TRANSITION_RESULT_EVIDENCE_REQUIRED');
 return Object.freeze({...command,schema:'bonni.verein-supervised-command-result/v1',evidence:Object.freeze({...evidence})});
}
