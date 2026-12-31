import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runWithVerifiedRequestIdentity} from '../apps/backend/src/platform/auth/request-identity/request-identity-context.ts';
process.env.MASTER_KEY??='synthetic-archive-original-unit-key';
process.env.DATABASE_URL??='postgresql://synthetic@127.0.0.1:1/archive_original_unit';
const {createModuleArchiveRuntime}=await import('../apps/backend/src/core/archive/module-archive-runtime.ts');
const identity={accountId:'original-actor',personId:'original-person',memberId:null,type:'MEMBER' as const,loginName:'original-test',roles:[],permissions:[],allowedApps:['app.stueberlapp'],credentialRevision:1};
const asActor=<T>(fn:()=>T)=>runWithVerifiedRequestIdentity(identity,fn);
function fixture(){
 const records=new Map<string,any>(),files=new Map<string,any>();let uploads=0,downloads=0,denied=false;
 const database:any={systemSetting:{findUnique:async({where}:any)=>records.has(where.key)?{value:records.get(where.key)}:null},archiveFile:{
  findFirst:async({where}:any)=>denied?null:files.get(where.id)||null,findMany:async()=>[]}};
 const runtime=createModuleArchiveRuntime('app.stueberlapp',database,{
  upload:async(accountId:any,folderId:any,input:any,internal:any)=>{
   assert.equal(accountId,identity.accountId);assert.equal(folderId,'allowed-folder');uploads++;
   const file={id:'verified-file',displayName:'Original',originalName:input.originalName,mimeType:input.mimeType,sizeBytes:input.bytes.length,createdAt:new Date()};
   await internal.registerCreated({systemSetting:{create:async({data}:any)=>{records.set(data.key,data.value);}}},file);files.set(file.id,file);return {ok:true,file};
  },
  download:async(accountId:any,fileId:any)=>{assert.equal(accountId,identity.accountId);assert.equal(fileId,'verified-file');downloads++;return {bytes:Buffer.from('original-content'),mimeType:'application/pdf',downloadName:'Original.pdf'};},
 } as any);
 const input={operationId:'original-upload-001',folderId:'allowed-folder',fileName:'Original.pdf',mimeType:'application/pdf',bytes:Buffer.from('original-content')};
 return {runtime,input,setDenied(){denied=true;},counts:()=>({uploads,downloads})};
}
test('Core original port stores once, reuses actor/module-bound upload proof and reads through the existing authorized download',async()=>{
 const f=fixture();await assert.rejects(()=>f.runtime.storeFile(f.input),{code:'CORE_ARCHIVE_UNAUTHENTICATED'});
 await asActor(async()=>{
  const first=await f.runtime.storeFile(f.input),again=await f.runtime.storeFile(f.input);assert.equal(first.id,again.id);assert.equal(f.counts().uploads,1);
  assert.equal(Buffer.from(await f.runtime.readFileBytes(first.id)).toString(),'original-content');assert.equal(f.counts().downloads,1);
  await assert.rejects(f.runtime.storeFile({...f.input,bytes:Buffer.from('different')}),{code:'CORE_ARCHIVE_UPLOAD_CONFLICT'});
  await assert.rejects(f.runtime.storeFile({...f.input,sha256:'a'.repeat(64)}),{code:'CORE_ARCHIVE_UPLOAD_INVALID'});
 });
});
test('revoked current archive rights block original reads and upload replay before returning private metadata',async()=>{
 const f=fixture();await asActor(async()=>{await f.runtime.storeFile(f.input);f.setDenied();
  await assert.rejects(f.runtime.readFileBytes('verified-file'),{code:'CORE_ARCHIVE_FILE_NOT_FOUND'});
  await assert.rejects(f.runtime.storeFile(f.input),{code:'CORE_ARCHIVE_FILE_NOT_FOUND'});
  assert.equal(f.counts().downloads,0);assert.equal(f.counts().uploads,1);
 });
});
