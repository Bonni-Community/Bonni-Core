import { moduleServicesRegistry } from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from '@bonni/core-http';
import type { PrismaClient } from '@prisma/client';
import { createDocumentArchiveRouter } from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.routes.js';
import { createDocumentAccess, listBusiness, listSharedDocuments, readSharedDocument } from '../apps/backend/dist/system/routes/explorer/document-archive/business.service.js';
import { personalDocumentArchiveKey, visibleArchiveSources } from '../apps/backend/dist/system/routes/explorer/document-archive/document-archive.repository.js';
import { runWithVerifiedRequestIdentity } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

const owner = 'alice', id = 'receipt', target = 'stueberl', personId='person-a';
const source = {id,createdAt:new Date(),createdByAccountId:owner,ownerPersonId:personId,ownerPerson:{displayName:'Alice'},
  folder:{ownerPersonId:personId,storageKey:'key'},sizeBytes:12,originalName:'Rechnung.pdf',displayName:'Test',mimeType:'application/pdf',sha256:'demo'};
const release = {kind:'INVOICE' as const,revision:0,stueberl:true,kontor:false};
const status = (statusCode:number) => (e:unknown) => (e as {statusCode?:number}).statusCode === statusCode;
function fixture() {
  const values = new Map<string,Record<string,unknown>>();
  const membershipKey = personalDocumentArchiveKey(owner,id);
  values.set(membershipKey,{version:1,accountId:owner,sourceFileId:id,createdAt:source.createdAt.toISOString()});
  const audit:string[] = [];
  const db = {
    $queryRaw:async()=>[], $transaction:async(fn:(tx:unknown)=>Promise<unknown>)=>fn(db),
    account:{findUnique:async()=>({personId,isActive:true,type:'MEMBER'}),findMany:async()=>[{id:owner,personId}]},
    archiveFile:{findFirst:async({where}:{where:{id:string;createdByAccountId?:string}})=>
      where.id===id && (!where.createdByAccountId||where.createdByAccountId===owner) ? source : null,findMany:async()=>[source]},
    auditLog:{create:async({data}:{data:{event:string}})=>audit.push(data.event)},
    systemSetting:{
      findUnique:async({where}:{where:{key:string}})=>values.has(where.key)?{key:where.key,value:values.get(where.key)}:null,
      findMany:async({where}:{where:{key:{in?:string[];startsWith?:string};value?:{path:string[]}}})=>
        [...values].filter(([key,value])=>where.key.in ? where.key.in.includes(key) :
          key.startsWith(where.key.startsWith!) && value[where.value!.path[0]!]===true).map(([key,value])=>({key,value})),
      create:async({data}:{data:{key:string;value:Record<string,unknown>}})=>{
        assert.ok(!values.has(data.key)); values.set(data.key,data.value);
      },
      upsert:async({create}:{create:{key:string;value:Record<string,unknown>}})=>values.set(create.key,create.value),
    },
  };
  const client=db as unknown as PrismaClient;
  let reading:()=>Promise<Buffer>=async()=>Buffer.from('%PDF-1.6\nEnd');
  const access=createDocumentAccess(client,()=>reading());
  return {client,values,membershipKey,audit,access,read:(fn:typeof reading)=>{reading=fn;}};
}

test('Personal archive membership is private even with a general folder grant',async()=>{
  const {client}=fixture();
  const ordinary={...source,id:'normal'};
  assert.deepEqual(await visibleArchiveSources(client,'bob',[ordinary,source]),[ordinary]);
  assert.deepEqual(await visibleArchiveSources(client,owner,[ordinary,source]),[ordinary,source]);
});

test('business inbox cursor binds a finite timestamp and exact row id before issuing its query', async () => {
  const { client, access } = fixture();
  const queries: unknown[] = [];
  Object.defineProperty(client.systemSetting, 'findMany', {
    value: async (input: unknown) => { queries.push(input); return []; },
  });
  const stamp = new Date(1700000000123);
  assert.deepEqual(await access.inbox('stueberl', '1700000000123_row-id'), { ok: true, documents: [], next: null });
  assert.deepEqual(queries[0], {
    where: {
      key: { startsWith: 'personal-document-access:' }, value: { path: ['stueberl'], equals: true },
      OR: [{ updatedAt: { lt: stamp } }, { updatedAt: stamp, id: { lt: 'row-id' } }],
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 51,
  });
  for (const cursor of ['', '1700000000123_', '1700000000123_row/id', '1234567890123456_row-id']) {
    await assert.rejects(access.inbox('stueberl', cursor), status(400));
  }
  assert.equal(queries.length, 1, 'Invalid cursors must fail before touching the database.');
});

test('Grants never copy file contents, and both roles can be revoked independently',async()=>{
  const {client,access,audit,values,membershipKey}=fixture();
  assert.equal((await listBusiness(owner,[id],client)).size,0);
  await assert.rejects(access.update('bob',id,release),status(404));
  await assert.rejects(access.update(owner,id,{...release,owner:'bob'}),status(400));
  await assert.rejects(access.update(owner,id,{...release,kind:null}),status(400));
  assert.deepEqual((await access.inbox(target)).documents,[]);
  await assert.rejects(access.download('reader',target,id),status(404));
  const result=await access.update(owner,id,release);
  assert.equal(result.documentArchivePath,'documents/invoices');
  assert.equal((await listBusiness(owner,[id],client)).get(id)?.revision,1);
  assert.equal((await access.inbox(target)).documents[0]?.sharedBy,'Alice');
  assert.equal((await access.inbox('kontor')).documents.length,0);
  assert.equal((await access.download('reader',target,id)).data.toString(),'%PDF-1.6\nEnd');
  await assert.rejects(access.download('reader','kontor',id),status(404));
  await assert.rejects(access.update(owner,id,release),status(409));
  await access.update(owner,id,{...release,revision:1,kontor:true});
  await access.update(owner,id,{...release,revision:2,stueberl:false,kontor:true});
  await assert.rejects(access.download('reader',target,id),status(404));
  assert.equal((await access.download('manager','kontor',id)).mimeType,'application/pdf');
  assert.equal(audit.filter(a=>a==='DOCUMENT_ARCHIVE_SHARED_READ').length,2);
  assert.equal(audit.filter(a=>a==='DOCUMENT_ARCHIVE_ACCESS_CHANGED').length,3);
  assert.equal(values.size,2);
  assert.doesNotMatch(JSON.stringify([...values.values()]),/PDF-1|Rechnung.pdf/);
  values.delete(membershipKey);
  await assert.rejects(access.download('manager','kontor',id),status(404));
  assert.equal((await access.inbox('kontor')).documents.length,0);
});

test('Changed access during reading prevents delivery, revocation needs no file or key',async()=>{
  const {access,audit,read}=fixture();
  read(async()=>Buffer.from('not a PDF'));
  await assert.rejects(access.update(owner,id,release),status(415));
  read(async()=>Buffer.from('%PDF-1.6'));
  await access.update(owner,id,release);
  const bytes=Buffer.from('%PDF-1.6');
  read(async()=>{
    await access.update(owner,id,{...release,stueberl:false,revision:1});
    return bytes;
  });
  await assert.rejects(access.download('reader',target,id),status(404));
  assert.ok(bytes.every(n=>n===0));
  assert.equal(audit.includes('DOCUMENT_ARCHIVE_SHARED_READ'),false);
});

test('The module port rejects missing session, credentials from another app and unrelated roles before any read',async()=>{
  const identity={accountId:'reader',personId:'individual',loginName:'reader',type:'MEMBER' as const,memberId:'member',
    roles:[],permissions:['module.app-stueberlapp.expense-reviewer'],allowedApps:[],credentialRevision:1};
  await assert.rejects(listSharedDocuments('app.kontorapp',{target}),status(403));
  await runWithVerifiedRequestIdentity(identity,async()=>{
    await assert.rejects(listSharedDocuments('app.stueberlapp',{target}),status(403));
    await assert.rejects(readSharedDocument('app.kontorapp',{target:'kontor',documentId:id}),status(403));
  });
});

test('Only the authenticated account and exact business route can change a grant',async t=>{
  const {access}=fixture();
  let actor:string|undefined;
  const surface=http();
  surface.use('/archive',createDocumentArchiveRouter(undefined,{
    authenticate(req,_res,next){if(actor)req.auth={accountId:actor};return next();},changeAccess:access.update,
  }));
  const app=await surface.createNestApplication(),server=app.getHttpAdapter().getInstance();
  t.after(()=>app.close());
  const request={method:'POST' as const,url:'/archive/files/receipt/business',headers:{'content-type':'application/json'},payload:JSON.stringify(release)};
  assert.equal((await server.inject(request)).statusCode,401);
  actor='bob';
  assert.equal((await server.inject(request)).statusCode,404);
  actor=owner;
  assert.equal((await server.inject({...request,url:request.url+'?accountId=bob'})).statusCode,400);
  assert.equal((await server.inject({...request,method:'DELETE'})).statusCode,405);
  const response=await server.inject(request);
  assert.equal(response.statusCode,200,response.body);
  assert.equal(response.headers['cache-control'],'no-store');
  assert.equal(response.json().business.stueberl,true);
  assert.equal((await server.inject(request)).statusCode,409);
});

test('Classification is initial, private and separate from grants, and accepts only signals',async t=>{
  const actor={accountId:owner,personId,loginName:owner,type:'MEMBER' as const,memberId:'member',
    roles:[],permissions:[],allowedApps:[],credentialRevision:1};
  const module='addon.bonni-helfer',version='bonni.document-classification/v1',service='documentClassification';
  const registration=moduleServicesRegistry.stage(module,{key:module,dependsOn:['core.module-services'],
    metadata:{moduleServices:{provides:[{id:service,version,operations:['classify']}]}}});
  t.after(()=>registration.dispose());
  const features={pages:[3285],revision:0};
  let reply:()=>Promise<unknown>=async()=>({kind:'TILL',reason:'clear'});
  let calls=0;
  registration.runtime.register(service,{version,async invoke(operation,input,context){
    context.assertActive();
    assert.equal(context.sourceModule,'core.document-archive');
    assert.equal(context.actorAccountId,owner);
    assert.deepEqual(input,{pages:[3285]});
    assert.equal(operation,'classify');
    calls++;
    return reply();
  }});
  const {client,access,audit,values,read}=fixture();
  read(async()=>{throw new Error('No file should be read during recognition');});
  const recognize=()=>access.recognize(owner,id,features);
  await assert.rejects(recognize(),status(403));
  await runWithVerifiedRequestIdentity({...actor,accountId:'bob'},async()=>assert.rejects(recognize(),status(403)));
  await runWithVerifiedRequestIdentity({...actor,type:'TERMINAL'},async()=>assert.rejects(recognize(),status(403)));
  await runWithVerifiedRequestIdentity(actor,async()=>{
    assert.equal(moduleServicesRegistry.documentClassificationAvailable(owner),false);
    await assert.rejects(recognize(),status(503));
    registration.activate();
    assert.equal(moduleServicesRegistry.documentClassificationAvailable(owner),true);
    for(const input of [null,{...features,owner},{...features,revision:1},{...features,stueberl:true},
      {...features,kind:'INVOICE'},{...features,text:'sensitive'},...[
        [],['3285'],[1.2],[-1],[2**30],[null],[1,1,1,1,1]
      ].map(pages=>({revision:0,pages}))]){
      await assert.rejects(access.recognize(owner,id,input),status(400));
    }
    await assert.rejects(access.recognize('bob',id,features),status(404));
    await assert.rejects(moduleServicesRegistry.invokeDocumentClassification(owner,{pages:[1],text:'x'}),status(400));
    assert.equal(calls,0);
    for(const invalid of [{kind:'TILL',reason:'clear',kontor:true},{kind:null,reason:'clear'},
      {kind:'TILL',reason:'uncertain'},{kind:'other',reason:'clear'}]){
      reply=async()=>invalid;
      await assert.rejects(recognize(),status(503));
    }
    for (const reason of ['empty','uncertain','conflict']) {
      reply=async()=>({reason,kind:null});
      assert.deepEqual(await recognize(),{ok:true,outcome:reason,business:null,documentArchivePath:null});
    }
    assert.deepEqual(audit,[]);
    assert.equal(values.size,1);
    reply=async()=>({kind:'TILL',reason:'clear'});
    const saved=await recognize();
    assert.deepEqual(saved.business,{kind:'TILL',revision:1,source:'helper',stueberl:false,kontor:false});
    assert.equal(saved.documentArchivePath,'documents/receipts');
    assert.deepEqual((await listBusiness(owner,[id],client)).get(id),saved.business);
    assert.doesNotMatch(JSON.stringify([...values.values()]),/3285|pages|\.pdf/);
    assert.deepEqual(audit,['DOCUMENT_ARCHIVE_CLASSIFIED']);
    assert.deepEqual((await access.inbox('stueberl')).documents,[]);
    assert.deepEqual((await access.inbox('kontor')).documents,[]);
    await assert.rejects(recognize(),status(409));
    const correction=await access.update(owner,id,{...release,revision:1,stueberl:false});
    assert.equal(correction.business.source,undefined);
    assert.equal(correction.business.kind,'INVOICE');
    await assert.rejects(recognize(),status(409));
    const concurrent=fixture();
    reply=async()=>{
      await concurrent.access.update(owner,id,{...release,kind:null,stueberl:false});
      return {kind:'TILL',reason:'clear'};
    };
    await assert.rejects(concurrent.access.recognize(owner,id,features),status(409));
    assert.deepEqual(concurrent.audit,['DOCUMENT_ARCHIVE_ACCESS_CHANGED']);
    assert.equal((await listBusiness(owner,[id],concurrent.client)).get(id)?.kind,null);
    const inactive=fixture();
    reply=async()=>{registration.dispose();return {kind:'TILL',reason:'clear'};};
    await assert.rejects(inactive.access.recognize(owner,id,features),status(503));
    assert.equal(inactive.values.size,1);
  });
});
