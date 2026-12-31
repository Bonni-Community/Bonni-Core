import fs from 'node:fs/promises';
import path from 'node:path';
import {assertVereinRootProcess,assertVereinRootCommand,readVereinPrivateRecord,assertVereinWriterFence} from './verein-transition-root-issuer.mjs';
import {assertVerifiedVereinTransition,transitionDigest} from './verein-dev43-transition-contract.mjs';
export const VEREIN_FILE_ROOTS=Object.freeze({storage:'/var/lib/bonni/product/storage',runtime:'/var/lib/bonni/runtime',modules:'/opt/bonni/core/modules',licenses:'/var/lib/bonni/licenses'});
const observed=new WeakMap(),fail=code=>{throw Object.assign(new Error(code),{code});};
const exact=(value,fields)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...fields].sort().join(','))fail('VEREIN_TRANSITION_FILE_PROFILE_INVALID');};
const safe=value=>typeof value==='string'&&value!==''&&!value.startsWith('/')&&!value.includes('\\')&&value.split('/').every(part=>part!==''&&part!=='.'&&part!=='..')&&!/[\x00-\x1f\x7f]/.test(value);
const projected=row=>Object.fromEntries(Object.entries(row).filter(([key])=>key!=='xattrsSha256'));
export function validateVereinFileProfile(authorization,profile,source){
 const {intent}=assertVerifiedVereinTransition(authorization);exact(profile,['schema','environment','operationId','sourceInventorySha256','roots','entries']);
 if(profile.schema!=='bonni.verein-user-file-profile/v2'||profile.environment!=='verein'||profile.operationId!==intent.operationId||transitionDigest(profile)!==intent.migration.userFileProfileSha256||!Array.isArray(source)||source.length>250000||transitionDigest(source)!==profile.sourceInventorySha256)fail('VEREIN_TRANSITION_FILE_PROFILE_CHANGED');
 if(!Array.isArray(profile.roots)||profile.roots.length!==4||!Array.isArray(profile.entries)||profile.entries.length!==source.length)fail('VEREIN_TRANSITION_FILE_PROFILE_INCOMPLETE');
 const roles=new Set();for(const root of profile.roots){exact(root,['role','path']);if(!Object.hasOwn(VEREIN_FILE_ROOTS,root.role)||roles.has(root.role)||root.path!==VEREIN_FILE_ROOTS[root.role])fail('VEREIN_TRANSITION_FILE_ROOT_CHANGED');roles.add(root.role);}
 const originals=new Map();for(const row of source){if(!Object.hasOwn(VEREIN_FILE_ROOTS,row.role)||(row.path!=='.'&&!safe(row.path))||originals.has(row.role+'\0'+row.path)||!['file','directory','symlink'].includes(row.kind)||![row.uid,row.gid,row.mode].every(Number.isSafeInteger)||!/^[a-f0-9]{64}$/.test(row.xattrsSha256||''))fail('VEREIN_TRANSITION_FILE_SOURCE_INVALID');originals.set(row.role+'\0'+row.path,row);}
 const selected=[],seen=new Set();
 for(const entry of profile.entries){exact(entry,['role','path','classification','targetPath','programPackage']);const key=entry.role+'\0'+entry.path,row=originals.get(key);if(!row||seen.has(key)||entry.targetPath!==entry.path||!['data','program'].includes(entry.classification))fail('VEREIN_TRANSITION_FILE_CLASSIFICATION_INVALID');seen.add(key);
  if(entry.classification==='data'){if(entry.programPackage!==null||row.kind==='symlink'&&!safe(row.target))fail('VEREIN_TRANSITION_USER_FILE_UNSAFE');selected.push(row);}
  else{const prefixes={CORE:['backend','node_modules'],STUEBERLAPP:['app/stueberlapp','apps/stueberlapp'],HUB:['addons/hub'],NETWORK:['addons/bonni-network'],MESSENGER:['addons/messenger']}[entry.programPackage]||[];
   const allowed=entry.role==='modules'&&prefixes.some(prefix=>entry.path===prefix||entry.path.startsWith(prefix+'/'))||entry.role==='runtime'&&entry.programPackage==='CORE'&&['start.mts','installer-helper.mts','run-system/start.mjs','run-system/start.mts'].includes(entry.path);
   if(!allowed||entry.role==='licenses'||entry.path.split('/').includes('licenses'))fail('VEREIN_TRANSITION_PROGRAM_CLASSIFICATION_DENIED');}
 }
 if(transitionDigest(selected)!==intent.sourceEvidence.fileInventorySha256)fail('VEREIN_TRANSITION_SOURCE_USER_FILE_INVENTORY_CHANGED');
 return Object.freeze({data:selected,profileSha256:transitionDigest(profile),sourceInventorySha256:profile.sourceInventorySha256,userFilesSha256:transitionDigest(selected)});
}
async function observeOne(original){
 const root=VEREIN_FILE_ROOTS[original.role],file=original.path==='.'?root:path.join(root,original.path);
 let current=root;for(const part of (original.path==='.'?[]:original.path.split('/').slice(0,-1))){current=path.join(current,part);const s=await fs.lstat(current);if(!s.isDirectory()||s.isSymbolicLink())fail('VEREIN_TRANSITION_USER_FILE_UNSAFE');}
 const s=await fs.lstat(file),result={role:original.role,path:original.path,uid:s.uid,gid:s.gid,mode:s.mode&0o7777};
 if(s.isSymbolicLink()){result.kind='symlink';result.target=await fs.readlink(file);}
 else if(s.isDirectory())result.kind='directory';
 else if(s.isFile()){const {constants}=await import('node:fs');const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const before=await handle.stat();if(before.size>512*1024*1024)fail('VEREIN_TRANSITION_USER_FILE_LIMIT');const bytes=await handle.readFile(),after=await handle.stat();if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.ctimeMs!==after.ctimeMs||before.mtimeMs!==after.mtimeMs||bytes.length!==before.size)fail('VEREIN_TRANSITION_USER_FILE_CHANGED');result.bytes=bytes.length;result.sha256=transitionDigest(bytes);}finally{await handle.close();}}
 else fail('VEREIN_TRANSITION_USER_FILE_UNSAFE');
 if(transitionDigest(result)!==transitionDigest(projected(original)))fail('VEREIN_TRANSITION_USER_FILE_NOT_PRESERVED');return result;
}
/** Host verifies xattrs/full forest. Node measures actual data bytes and metadata. */
export async function observeVereinTransitionFiles(command){
 assertVereinRootProcess();const {authorization}=assertVereinRootCommand(command);await assertVereinWriterFence(command);
 const [profile,source]=await Promise.all([readVereinPrivateRecord('/run/bonni-transition/user-file-profile.json',32*1024*1024),readVereinPrivateRecord('/run/bonni-transition/source-file-inventory.json',64*1024*1024)]);
 const validated=validateVereinFileProfile(authorization,profile.value,source.value),rows=[];for(const row of validated.data)rows.push(await observeOne(row));
 await assertVereinWriterFence(command);
 const receipt=Object.freeze({schema:'bonni.verein-observed-user-file-content/v1',intentSha256:command.intentSha256,profileSha256:validated.profileSha256,sourceInventorySha256:validated.sourceInventorySha256,inventorySha256:validated.userFilesSha256,observedContentMetadataSha256:transitionDigest(rows),hostExtendedAttributesVerificationRequired:true,fileCount:validated.data.filter(row=>row.kind==='file').length});
 observed.set(receipt,{intentSha256:command.intentSha256,profile:profile.value});return receipt;
}
export function assertVereinObservedUserFiles(receipt,command){assertVereinRootCommand(command);const proof=observed.get(receipt);if(!proof||proof.intentSha256!==command.intentSha256)fail('VEREIN_TRANSITION_FILE_OBSERVATION_REQUIRED');return proof;}
