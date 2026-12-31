import fs from 'node:fs/promises';
import path from 'node:path';
import {constants} from 'node:fs';
import {randomBytes} from 'node:crypto';
const fail=code=>{throw Object.assign(new Error(code),{code});};
export const MANAGED_VOLUME_ROOTS=Object.freeze({
 bonni:'/var/lib/bonni',modules:'/opt/bonni/core/modules',outbox:'/run/bonni-update/ipc',
 inbox:'/run/bonni-update/ipc/requests',secret:'/run/secrets/bonni-update',active:'/var/lib/bonni-active-release',
 runner:'/var/lib/bonni-update-runner',restore:'/var/lib/bonni-restore/private',jobs:'/var/lib/bonni-restore/jobs',
 restoreInbox:'/var/lib/bonni-restore/requests',gate:'/run/bonni-restore',snapshots:'/var/lib/bonni-rollback-snapshots',results:'/var/lib/bonni-rollback-results',
});
const MANAGED_PROJECT='bonni-core-x-managed';
async function directory(file,mode,uid,gid) {
 if(!path.isAbsolute(file)||path.resolve(file)!==file)fail('MANAGED_INIT_DIRECTORY_UNSAFE');
 let current='/';
 for(const part of file.split('/').filter(Boolean)){
  current=path.join(current,part);
  try{const before=await fs.lstat(current);if(!before.isDirectory()||before.isSymbolicLink())fail('MANAGED_INIT_DIRECTORY_UNSAFE');}
  catch(error){if(error.code!=='ENOENT')throw error;await fs.mkdir(current,{mode});}
 }
 const s=await fs.lstat(file);
 if(!s.isDirectory()||s.isSymbolicLink())fail('MANAGED_INIT_DIRECTORY_UNSAFE');
 await fs.chown(file,uid,gid);await fs.chmod(file,mode);
}
async function exclusive(file,bytes,mode,uid,gid){
 const fd=await fs.open(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,mode);
 try{await fd.writeFile(bytes);await fd.chown(uid,gid);await fd.chmod(mode);await fd.sync();}finally{await fd.close();}
 const parent=await fs.open(path.dirname(file),'r');try{await parent.sync();}finally{await parent.close();}
}
/** Fixed caller roots in production; an isolated test may supply owned temporary roots. */
export async function initializeManagedVolumes({roots=MANAGED_VOLUME_ROOTS,imageId,version,postgresMajor,owner={root:0,runtime:1000,group:0,runtimeGroup:1000}}){
 if(!/^sha256:[a-f0-9]{64}$/.test(imageId||'')||!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version||'')||![16,18].includes(postgresMajor))fail('MANAGED_INIT_IDENTITY_INVALID');
 if(Object.keys(roots).sort().join(',')!==Object.keys(MANAGED_VOLUME_ROOTS).sort().join(','))fail('MANAGED_INIT_ROOTS_INVALID');
 // Never adopt an initialized volume set or silently rebind release identity.
 for(const [name,file]of [['receipt',roots.runner+'/installation.json'],['key',roots.secret+'/request.key'],['active',roots.active+'/active-release.env']]){
  try{await fs.lstat(file);fail('MANAGED_INIT_EXISTING_'+name.toUpperCase());}catch(error){if(error.code!=='ENOENT')throw error;}
 }
 for(const key of ['bonni','modules'])await directory(roots[key],0o700,owner.runtime,owner.runtimeGroup);
 for(const suffix of ['product','product/storage','runtime','runtime/system','logs','install','licenses'])await directory(roots.bonni+'/'+suffix,0o700,owner.runtime,owner.runtimeGroup);
 await directory(roots.outbox,0o755,owner.root,owner.group);
 for(const file of [roots.inbox,roots.inbox+'/lifecycle'])await directory(file,0o770,owner.runtime,owner.group);
 await directory(roots.restoreInbox,0o700,owner.runtime,owner.group);
 await directory(roots.gate,0o755,owner.root,owner.group);await directory(roots.gate+'/requests',0o755,owner.root,owner.group);
 for(const key of ['active','runner','restore','jobs','snapshots','results'])await directory(roots[key],0o700,owner.root,owner.group);
 await directory(roots.secret,0o711,owner.runtime,owner.group);
 const secret=randomBytes(64);try{await exclusive(roots.secret+'/request.key',secret,0o600,owner.runtime,owner.group);}finally{secret.fill(0);}
 await exclusive(roots.active+'/active-release.env',`SYSTEM_IMAGE=${MANAGED_PROJECT}-system:active\nSYSTEM_VERSION=${version}\n`,0o600,owner.root,owner.group);
 await exclusive(roots.runner+'/installation.json',JSON.stringify({schema:'bonni.core-x-managed-installation/v1',profile:'core-x-managed/v1',imageId,version,postgresMajor,createdAt:new Date().toISOString()})+'\n',0o600,owner.root,owner.group);
 return{initialized:true,profile:'core-x-managed/v1',postgresMajor};
}
