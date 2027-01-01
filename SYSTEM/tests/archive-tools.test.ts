import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import http from '@bonni/core-http';
import {createModuleServicesRegistry} from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import {runWithVerifiedRequestIdentity,type RequestIdentity} from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import {createArchiveToolsService,archiveMemberUploadId,safeArchivePath,type ArchiveToolsProvider,type ArchiveToolsDocumentsPort} from '../apps/backend/dist/system/routes/explorer/archive-tools/archive-tools.service.js';
import {createArchiveToolsRouter} from '../apps/backend/dist/system/routes/explorer/archive-tools/archive-tools.routes.js';
import {createDocumentArchiveService,type DocumentArchiveSourceFile} from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.service.js';

const actor:RequestIdentity={accountId:'alice',loginName:'alice',type:'MEMBER',personId:'person-alice',memberId:null,roles:[],permissions:[],allowedApps:[],credentialRevision:1};
const manifest={key:'addon.docker',dependsOn:['core.module-services'],metadata:{moduleServices:{provides:[{id:'archiveTools',version:'bonni.archive-tools/v1',operations:['capability','inspect','extract']}],consumes:[]}}};
const rejects=(code:string)=>(error:unknown)=>(error as {code?:string})?.code===code;
const bytes=Buffer.from('synthetic archive');
const entries=[{id:'a',path:'Dokumente/Bericht.pdf',size:3,type:'file' as const},{id:'empty',path:'Leere Datei.txt',size:0,type:'file' as const}];

test('host archive bridge requires a verified matching personal actor and a live declared provider',async()=>{
  const registry=createModuleServicesRegistry(),scope=registry.stage('addon.docker',manifest);
  let release:((value:unknown)=>void)|undefined;
  scope.runtime.register('archiveTools',{version:'bonni.archive-tools/v1',async invoke(operation,_input,context){
    assert.equal(context.actorAccountId,'alice');assert.equal(context.sourceModule,'core.archive-tools');
    if(operation==='capability')return {installed:true,available:true,privatePath:'/private/not-returned'};
    return new Promise(resolve=>{release=resolve;});
  }});
  await assert.rejects(registry.invokeArchiveTools('alice','capability'),rejects('ARCHIVE_TOOLS_SOURCE_DENIED'));
  await runWithVerifiedRequestIdentity(actor,async()=>{
    await assert.rejects(registry.invokeArchiveTools('alice','capability'),rejects('ARCHIVE_TOOLS_UNAVAILABLE'));
    scope.activate();
    assert.deepEqual(await registry.invokeArchiveTools('alice','capability'),{installed:true,available:true});
    await assert.rejects(registry.invokeArchiveTools('bob','capability'),rejects('ARCHIVE_TOOLS_SOURCE_DENIED'));
    await assert.rejects(registry.invokeArchiveTools('alice','extract',{bytes,entryIds:['a','empty']}),rejects('ARCHIVE_TOOLS_INPUT_INVALID'));
    const pending=registry.invokeArchiveTools('alice','inspect',{bytes});
    await new Promise(resolve=>setImmediate(resolve));scope.dispose();release!({format:'zip',entries});
    await assert.rejects(pending,rejects('ARCHIVE_TOOLS_UNAVAILABLE'));
  });
});

test('host archive bridge bounds provider output before copying it into Core',async()=>{
  const registry=createModuleServicesRegistry(),scope=registry.stage('addon.docker',manifest);
  let result:unknown={format:'zip',entries:[...entries,{id:'oversize',path:'large.bin',size:26*1024*1024,type:'file'}]};
  scope.runtime.register('archiveTools',{version:'bonni.archive-tools/v1',async invoke(){return result;}});scope.activate();
  await runWithVerifiedRequestIdentity(actor,async()=>{
    await assert.rejects(registry.invokeArchiveTools('alice','inspect',{bytes}),rejects('ARCHIVE_TOOLS_RESULT_INVALID'));
    result={files:[{id:'a',path:'Dokumente/Bericht.pdf',size:3,bytes:new Uint8Array([1,2]),private:'hidden'}]};
    await assert.rejects(registry.invokeArchiveTools('alice','extract',{bytes,entryIds:['a']}),rejects('ARCHIVE_TOOLS_RESULT_INVALID'));
    result={format:'zip',entries:entries.map(entry=>({...entry,objectKey:'private'}))};
    assert.deepEqual(await registry.invokeArchiveTools('alice','inspect',{bytes}),{format:'zip',entries});
  });scope.dispose();
});

function fixture(){
  const imported=new Map<string,string>(),saved:Array<{name:string;bytes:Buffer;allowEmpty:boolean}>=[],calls:string[]=[];
  let installed=true,available=true,copyAllowed=true,failId='';
  let listed:unknown={format:'zip',entries};
  const provider:ArchiveToolsProvider={async invoke(accountId,operation,input){
    calls.push(operation+':'+accountId);
    if(operation==='capability')return {installed:installed&&accountId==='alice',available:available&&installed&&accountId==='alice'};
    if(operation==='inspect')return listed;
    const id=(input.entryIds as string[])[0]!;
    if(id===failId)throw Object.assign(new Error('/private/container/debug'),{code:'ARCHIVE_TOOLS_UNAVAILABLE',statusCode:503});
    const entry=entries.find(value=>value.id===id)!;
    return {files:[{...entry,bytes:new Uint8Array(entry.size).fill(65)}]};
  }};
  const documents={
    async status(_accountId:string,id:string){return imported.has(id)?{ok:true,uploaded:true,file:{id:imported.get(id)}}:{ok:true,uploaded:false};},
    async upload(_accountId:string,input:{uploadId:string;bytes:Buffer;originalName:string},internal:{allowEmpty?:boolean}){
      assert.equal(internal.allowEmpty,true);saved.push({name:input.originalName,bytes:input.bytes,allowEmpty:internal.allowEmpty===true});
      const fileId='saved-'+saved.length;imported.set(input.uploadId,fileId);return {ok:true,file:{id:fileId}};
    },
  } as unknown as ArchiveToolsDocumentsPort;
  const service=createArchiveToolsService({provider,documents,source:{async load(accountId,fileId,requireCopy){
    calls.push('source:'+accountId+':'+fileId+':'+requireCopy);
    if(accountId!=='alice'||requireCopy&&!copyAllowed)throw Object.assign(new Error('private storage'),{statusCode:403});
    return {bytes,originalName:'source.zip'};
  }}});
  return {service,calls,saved,imported,setInstalled(value:boolean){installed=value;},setAvailable(value:boolean){available=value;},setCopy(value:boolean){copyAllowed=value;},setFail(value:string){failId=value;},setListing(value:unknown){listed=value;}};
}

test('7-Zip is optional per actor and absence blocks work before source bytes are read',async()=>{
  const f=fixture();
  const absent=await f.service.capability('bob');assert.equal(absent.installed,false);assert.equal(absent.available,false);
  await assert.rejects(f.service.inspect('bob','source'),rejects('ARCHIVE_TOOLS_NOT_INSTALLED'));
  assert.ok(!f.calls.some(call=>call.startsWith('source:')));
  f.setInstalled(false);await assert.rejects(f.service.extract('alice','source',{operationId:randomUUID(),entryIds:['a']}),rejects('ARCHIVE_TOOLS_NOT_INSTALLED'));
  f.setInstalled(true);f.setAvailable(false);await assert.rejects(f.service.inspect('alice','source'),rejects('ARCHIVE_TOOLS_UNAVAILABLE'));
  assert.deepEqual(f.saved,[]);
});

test('inspection returns bounded safe paths and no source storage data',async()=>{
  const f=fixture();assert.deepEqual(await f.service.inspect('alice','source'),{ok:true,sourceFileId:'source',format:'zip',entries});
  for(const path of ['/absolute.txt','../secret','a/../secret','C:/secret','folder\\secret','a//file','a/./file','name\n.txt','x/'.repeat(25)+'file'])assert.throws(()=>safeArchivePath(path),rejects('ARCHIVE_TOOLS_UNSAFE_PATH'));
  for(const invalid of [
    {format:'zip',entries:[{id:'a',path:'../private',size:1,type:'file'}]},
    {format:'zip',entries:[{id:'a',path:'file',size:26*1024*1024,type:'file'}]},
    {format:'zip',entries:[{id:'a',path:'link',size:1,type:'symlink'}]},
    {format:'zip',entries:[entries[0],entries[0]]},
    {format:'zip',entries:new Array(501).fill(entries[0])},
  ]){f.setListing(invalid);await assert.rejects(f.service.inspect('alice','source'));}
  f.setListing({format:'exe',entries:[]});await assert.rejects(f.service.inspect('alice','source'),rejects('ARCHIVE_TOOLS_UNSUPPORTED'));
  assert.deepEqual(f.saved,[]);
});

test('extract imports selected members including empty files, and retries skip confirmed uploads',async()=>{
  const f=fixture(),operationId=randomUUID();
  const first=await f.service.extract('alice','source',{operationId,entryIds:['a','empty']});
  assert.equal(first.completed.length,2);assert.deepEqual(first.pendingEntryIds,[]);
  assert.deepEqual(f.saved.map(value=>[value.name,value.bytes.length,value.allowEmpty]),[['Bericht.pdf',3,true],['Leere Datei.txt',0,true]]);
  assert.ok(f.calls.includes('source:alice:source:true'));
  const extractionCalls=f.calls.filter(call=>call.startsWith('extract:')).length;
  assert.deepEqual(await f.service.extract('alice','source',{operationId,entryIds:['a','empty']}),first);
  assert.equal(f.saved.length,2);assert.equal(f.calls.filter(call=>call.startsWith('extract:')).length,extractionCalls);
  assert.equal(archiveMemberUploadId('alice',operationId,'source','a'),archiveMemberUploadId('alice',operationId,'source','a'));
  assert.notEqual(archiveMemberUploadId('alice',operationId,'source','a'),archiveMemberUploadId('alice',operationId,'source','empty'));
});

test('partial failure retains the exact pending member and the same operation resumes without duplicates',async()=>{
  const f=fixture(),operationId=randomUUID();f.setFail('empty');
  const partial=await f.service.extract('alice','source',{operationId,entryIds:['a','empty']});
  assert.deepEqual(partial.completed,[{entryId:'a',fileId:'saved-1'}]);assert.deepEqual(partial.pendingEntryIds,['empty']);
  assert.ok('error' in partial);assert.ok(!JSON.stringify(partial).includes('/private'));
  f.setFail('');const done=await f.service.extract('alice','source',{operationId,entryIds:['a','empty']});
  assert.equal(done.completed.length,2);assert.equal(f.saved.length,2);
});

test('a slow archive returns resumable pending members before starting more worker calls',async()=>{
  let clock=0;
  const service=createArchiveToolsService({now:()=>clock,
    source:{async load(){return {bytes,originalName:'source.zip'};}},
    provider:{async invoke(_account,operation){
      if(operation==='capability')return {installed:true,available:true};
      if(operation==='inspect'){clock=150_001;return {format:'zip',entries};}
      assert.fail('an expired request must not start another worker');
    }},
    documents:{async status(){assert.fail('an expired request must not import');},async upload(){assert.fail('an expired request must not import');}} as unknown as ArchiveToolsDocumentsPort,
  });
  const result=await service.extract('alice','source',{operationId:randomUUID(),entryIds:['a','empty']});
  assert.deepEqual(result.completed,[]);assert.deepEqual(result.pendingEntryIds,['a','empty']);
  assert.equal(result.error?.code,'ARCHIVE_TOOLS_TIMEOUT');
});

test('copy rights and selected member validation run before any imports',async()=>{
  const f=fixture();f.setCopy(false);
  await assert.rejects(f.service.extract('alice','source',{operationId:randomUUID(),entryIds:['a']}),error=>(error as {statusCode:number}).statusCode===403);
  f.setCopy(true);
  for(const input of [{operationId:randomUUID(),entryIds:['unknown']},{operationId:'bad',entryIds:['a']},{operationId:randomUUID(),entryIds:['a','a']},{operationId:randomUUID(),entryIds:['a'],targetFolderId:'arbitrary'}])await assert.rejects(f.service.extract('alice','source',input),rejects('ARCHIVE_TOOLS_INPUT_INVALID'));
  assert.deepEqual(f.saved,[]);
});

test('actual archive routes authenticate first, reject client destinations, and preserve partial response envelopes',async t=>{
  const f=fixture();let actorId='';const surface=http();
  surface.use(http.json({limit:'16kb'}));
  surface.use('/workspace',createArchiveToolsRouter(f.service,{authenticate(req,_res,next){if(actorId)req.auth={accountId:actorId};return next();}}));
  const app=await surface.createNestApplication(),server=app.getHttpAdapter().getInstance();t.after(()=>app.close());
  let response=await server.inject({method:'GET',url:'/workspace/files/source/archive?ownerId=foreign'});assert.equal(response.statusCode,401);
  assert.deepEqual(f.calls,[]);actorId='alice';
  response=await server.inject({method:'GET',url:'/workspace/archive-tools'});assert.equal(response.statusCode,200);assert.equal(response.json().programId,'sevenzip');assert.equal(response.headers['cache-control'],'no-store');
  response=await server.inject({method:'GET',url:'/workspace/files/source/archive'});assert.equal(response.statusCode,200);assert.equal(response.json().entries.length,2);
  response=await server.inject({method:'GET',url:'/workspace/files/source/archive?ownerId=foreign'});assert.equal(response.statusCode,400);
  response=await server.inject({method:'POST',url:'/workspace/files/source/archive/extract',payload:{operationId:randomUUID(),entryIds:['a'],targetFolderId:'foreign'}});assert.equal(response.statusCode,400);
  f.setFail('empty');response=await server.inject({method:'POST',url:'/workspace/files/source/archive/extract',payload:{operationId:randomUUID(),entryIds:['a','empty']}});
  assert.equal(response.statusCode,200);assert.deepEqual(response.json().pendingEntryIds,['empty']);assert.ok(!response.body.includes('/private'));
});

test('only an internal extraction option enables empty document intake; normal upload remains rejected',async()=>{
  const permissions={read:true,list:true,copy:true,write:true},folder={id:'personal',kind:'PERSONAL',shared:false,readOnly:false,permissions};
  const result:DocumentArchiveSourceFile={id:'empty-file',folderId:'personal',displayName:'empty.txt',originalName:'empty.txt',mimeType:'text/plain',sizeBytes:0,folder};
  let called=0;
  const service=createDocumentArchiveService({
    memberships:{async list(){return [];},registration(){return async()=>{};}},
    uploads:{async find(){return null;},registration(_account,_id,_fingerprint,registration){return registration;}},
    uploadPort:{async workspace(accountId){return {accountId,roots:[folder]};},async upload(_account,_folder,input,_registration,internal){called++;assert.equal(input.bytes.length,0);assert.equal(internal?.allowEmpty,true);return {file:result};}},
  });
  const input={bytes:Buffer.alloc(0),originalName:'empty.txt',mimeType:'text/plain',uploadId:randomUUID()};
  await assert.rejects(service.upload('alice',input),rejects('DOCUMENT_ARCHIVE_UPLOAD_INVALID'));assert.equal(called,0);
  assert.equal((await service.upload('alice',input,{allowEmpty:true})).file.sizeBytes,0);assert.equal(called,1);
});
