import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
const {createDockerRestoreHelper,DOCKER_RESTORE_WRITERS}=await import(new URL('../apps/backend/scripts/backup/docker-restore-helper.mjs',import.meta.url).href);
test('native backup helper accepts only exact fresh stopped-writer job and rechecks before returning',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'bonni-native-job-')),id=randomUUID(),image='sha256:'+'1'.repeat(64),now=new Date();let called=0,invalidAfter=false;
 const roots={storageRoot:'/target-bonni/product/storage',configurationRoot:'/target-modules',runSystemRoot:'/target-bonni'},profile={...roots,layout:'core-x-managed/v1',backupRoot:'/target-bonni/product/storage/system/backups',runtimeUid:1000,runtimeGid:1000};
 const payload={protocol:'bonni.core-x-native-backup/v1',backupId:'backup-managed-test',reason:'before-update:0.1.24',currentVersion:'0.1.23'},job={protocol:'bonni.docker-restore/v1',id,command:'backup-create',project:'fixture',imageId:image,writersStopped:true,services:DOCKER_RESTORE_WRITERS,updatedAt:now.toISOString(),expiresAt:new Date(now.getTime()+15000).toISOString(),payload};
 const file=path.join(root,id+'.json'),save=async(value:unknown)=>writeFile(file,JSON.stringify(value),{mode:0o600});
 const helper=createDockerRestoreHelper({context:{storageRoot:roots.storageRoot,controlRoot:path.join(root,'private'),expectedLayout:'core-x-managed/v1'},jobRoot:root,programRoot:'/opt/bonni/core',project:'fixture',imageId:image,clock:()=>now,ports:{authority:async()=>({roots,profile}),nativeBackup:async()=>{called++;if(invalidAfter)await save({...job,writersStopped:false});return{ok:true,...payload,profileHash:'a'.repeat(64),manifestHash:'b'.repeat(64)};}}});
 try{
  for(const changed of [{writersStopped:false},{command:'execute'},{imageId:'sha256:'+'2'.repeat(64)},{expiresAt:new Date(now.getTime()-1).toISOString()},{services:[]}]){await save({...job,...changed});await assert.rejects(helper.backupCreate(id),/WRITER_PROOF_REQUIRED/);}assert.equal(called,0);
  await save(job);const result=await helper.backupCreate(id);assert.equal(called,1);assert.equal(result.protocol,'bonni.docker-restore/v1');assert.equal(result.backupProtocol,'bonni.core-x-native-backup/v1');invalidAfter=true;await save(job);await assert.rejects(helper.backupCreate(id),/WRITER_PROOF_REQUIRED/);assert.equal(called,2);
 }finally{await rm(root,{recursive:true,force:true});}
});
