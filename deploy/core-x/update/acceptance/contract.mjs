import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const ACCEPTANCE_ROOT='/opt/bonni-managed-core-x-acceptance';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const image=/^sha256:[a-f0-9]{64}$/;
const digest=/^[a-f0-9]{64}$/;
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.sort().join(',');
export function validateAcceptancePlan(value){
 if(!exact(value,['schema','root','nonce','sourceSha256','preparedAt','files','cases'])||value.schema!=='bonni.managed-docker-acceptance-plan/v1'||value.root!==ACCEPTANCE_ROOT||!/^[a-f0-9]{24}$/.test(value.nonce||'')||!digest.test(value.sourceSha256||'')||!Number.isFinite(Date.parse(value.preparedAt))||!Array.isArray(value.files)||!value.files.length||!Array.isArray(value.cases)||value.cases.length!==2)fail('MANAGED_ACCEPTANCE_PLAN_INVALID');
 const names=new Set();
 for(const entry of value.files){
  if(!exact(entry,['path','sha256'])||typeof entry.path!=='string'||entry.path.startsWith('/')||path.posix.normalize(entry.path)!==entry.path||entry.path.split('/').some(part=>['..','.',''].includes(part))||names.has(entry.path)||!digest.test(entry.sha256||''))fail('MANAGED_ACCEPTANCE_PLAN_FILE_INVALID');names.add(entry.path);
 }
 for(const [index,c]of value.cases.entries()){
  const major=index===0?16:18;
  if(!exact(c,['major','root','project','port','images','artifacts','credentialsFile'])||c.major!==major||c.root!==ACCEPTANCE_ROOT+'/runtime'+major||c.project!=='bonni-core-x-managed-test'+major||c.port!==34000+major||c.credentialsFile!==ACCEPTANCE_ROOT+'/private/credentials'+major+'.json')fail('MANAGED_ACCEPTANCE_CASE_INVALID');
  if(!exact(c.images,['shipped','current','target','failed','runner','httpProxy','runtimeProxy','database'])||Object.values(c.images).some(id=>!image.test(id)))fail('MANAGED_ACCEPTANCE_IMAGE_INVALID');
  if(!exact(c.artifacts,['target','failed']))fail('MANAGED_ACCEPTANCE_ARTIFACT_INVALID');
  for(const name of ['target','failed']){const a=c.artifacts[name];if(!exact(a,['archive','manifest'])||a.archive!==ACCEPTANCE_ROOT+'/artifacts/'+name+major+'.bonni'||a.manifest!==ACCEPTANCE_ROOT+'/artifacts/'+name+major+'.json')fail('MANAGED_ACCEPTANCE_ARTIFACT_INVALID');}
 }
 return value;
}
export async function verifyAcceptancePlanFiles(plan){
 validateAcceptancePlan(plan);
 for(const entry of plan.files){
  const file=path.join(plan.root,entry.path),s=await fs.lstat(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.mode&0o022)fail('MANAGED_ACCEPTANCE_FILE_UNSAFE');
  const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);
  const after=await fs.lstat(file);
  if(s.ino!==after.ino||s.size!==after.size||s.mtimeMs!==after.mtimeMs||s.ctimeMs!==after.ctimeMs||hash.digest('hex')!==entry.sha256)fail('MANAGED_ACCEPTANCE_FILE_CHANGED');
 }
 return true;
}
export function validateOwnedResource(resource,casePlan,nonce){
 const labels=resource?.Labels||resource?.Config?.Labels;
 if(!labels||labels['com.docker.compose.project']!==casePlan.project||labels['org.bonni.acceptance.nonce']!==nonce)fail('MANAGED_ACCEPTANCE_RESOURCE_NOT_OWNED');
 return true;
}
