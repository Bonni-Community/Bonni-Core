import assert from 'node:assert/strict';
import {test,mock} from 'node:test';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,writeFile,readFile,mkdir,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import http from '@bonni/core-http';
import {createUsbFileTransport,usbPath,usbVolumes,usbFdMountId,usbMountPointMatches,assertUsbMountIdentity,type UsbVolume} from '../apps/backend/dist/system/routes/explorer/usb/usb-client.js';
import {createUsbConnectionService,createUsbConnectionsRouter} from '../apps/backend/dist/system/routes/explorer/usb/usb.routes.js';
import {erasePersonalUsbConnections,verifyPersonalUsbConnectionsErased} from '../apps/backend/dist/system/routes/explorer/usb/usb-repository.js';
import {cloudFixture,ALICE,BOB} from './cloud-fixture.js';
import {buildCoreIntegrityPayload,ownCoreRoot} from '../apps/backend/dist/system/integrity/core-integrity.js';
let integrityFailureDiagnostic:unknown;
let integrityFailureSequence=0;
/** Read-only test diagnostics. The real verifier still rejects every change. */
async function recordUsbIntegrityFailure(error:unknown){
 if(!String((error as NodeJS.ErrnoException)?.code||'').startsWith('INTEGRITY_'))return;
 try{
  const root=ownCoreRoot(),manifestBytes=await readFile(path.join(root,'CORE-INTEGRITY.json')),signed=JSON.parse(manifestBytes.toString('utf8')).payload.files;
  const actual=buildCoreIntegrityPayload(root).files,expectedByPath=new Map<string,unknown>(signed.map((row:{path:string})=>[row.path,row]));
  const actualByPath=new Map(actual.map(row=>[row.path,row]));
  const missing=signed.filter((row:{path:string})=>!actualByPath.has(row.path)).map((row:{path:string})=>row.path);
  const added=actual.filter(row=>!expectedByPath.has(row.path)).map(row=>row.path);
  const changed=actual.filter(row=>expectedByPath.has(row.path)&&JSON.stringify(expectedByPath.get(row.path))!==JSON.stringify(row)).map(row=>row.path);
  const details={missing:missing.slice(0,200).map((name:string)=>expectedByPath.get(name)),added:added.slice(0,200).map(name=>actualByPath.get(name)),
   changed:changed.slice(0,200).map(name=>({path:name,signed:expectedByPath.get(name),actual:actualByPath.get(name)}))};
  integrityFailureDiagnostic={schema:'bonni.usb-test-integrity-diagnostic/v1',originalErrorCode:(error as NodeJS.ErrnoException).code,manifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),signedEntries:signed.length,actualEntries:actual.length,missingCount:missing.length,addedCount:added.length,changedCount:changed.length,missing:missing.slice(0,200),added:added.slice(0,200),changed:changed.slice(0,200),details};
  Object.assign(error as object,{usbIntegrityDiagnostic:integrityFailureDiagnostic});
  await mkdir(path.join(root,'docs/verification'),{recursive:true});
  await writeFile(path.join(root,'docs/verification',`usb-integrity-${process.pid}-${++integrityFailureSequence}.json`),JSON.stringify(integrityFailureDiagnostic,null,2)+'\n');
 }catch(diagnosticError){integrityFailureDiagnostic={diagnosticErrorCode:(diagnosticError as NodeJS.ErrnoException)?.code||'UNAVAILABLE'};}
}
function measuredUsbTransport(options:Parameters<typeof createUsbFileTransport>[0]={}):ReturnType<typeof createUsbFileTransport>{
 const transport=createUsbFileTransport(options);
 for(const name of ['probe','list','download','upload','mkdir','rename','remove'] as const){
  const method=transport[name];Reflect.set(transport,name,async(...args:unknown[])=>{
   try{return await Reflect.apply(method,transport,args);}catch(error){await recordUsbIntegrityFailure(error);throw error;}
  });
 }
 return transport;
}
async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){const root=await mkdtemp(path.join(tmpdir(),'bonni-usb-real-test-'));t.after(()=>rm(root,{recursive:true,force:true}));const volume:UsbVolume={id:'test-usb',label:'USB-Testlaufwerk',path:root,readOnly:false,accounts:[ALICE]};return{root,volume,transport:measuredUsbTransport({testOnly:{allowUnmounted:true}})};}
test('USB paths and published volume policies reject host-path injection; absent policy publishes nothing',()=>{
 assert.deepEqual(usbVolumes({}),[]);
 for(const value of ['../secret','/etc/passwd','a/../b','a//b','a\\b','a\u0000b'])assert.throws(()=>usbPath(value),{code:'USB_PATH_INVALID'});
 assert.throws(()=>usbVolumes({BONNI_USB_VOLUMES_JSON:JSON.stringify([{id:'root',label:'unsafe',path:'/',readOnly:false,accounts:['*']}])}),{code:'USB_CONFIG_INVALID'});
 const volumes=usbVolumes({BONNI_USB_VOLUMES_JSON:JSON.stringify([{id:'stick',label:'Stick',path:'/volumeUSB1/usbshare',readOnly:true,accounts:[ALICE]}])});assert.equal(volumes[0]?.readOnly,true);
});
test('actual signed USB worker reads, creates, downloads and renames files without following symlinks',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.root,'original.txt'),'original');await mkdir(path.join(f.root,'Ordner'));
 await f.transport.probe(f.volume);assert.equal((await f.transport.list(f.volume,'')).length,2);
 await f.transport.upload(f.volume,'Ordner/Neu.txt',Buffer.from('neue Datei'));
 assert.equal((await f.transport.download(f.volume,'Ordner/Neu.txt')).toString(),'neue Datei');
 await f.transport.rename(f.volume,'Ordner/Neu.txt','Ordner/Umbenannt.txt');assert.equal(await readFile(path.join(f.root,'Ordner/Umbenannt.txt'),'utf8'),'neue Datei');
 await assert.rejects(f.transport.rename(f.volume,'original.txt','Ordner/Umbenannt.txt'),{code:'USB_TARGET_EXISTS'});
 await f.transport.remove(f.volume,'Ordner/Umbenannt.txt','file');await f.transport.remove(f.volume,'Ordner','directory');
});
test('USB fd traversal rejects an outside symlink and keeps a concurrent exclusive-upload winner intact',async t=>{
 const f=await fixture(t),outside=await mkdtemp(path.join(tmpdir(),'bonni-usb-outside-test-'));t.after(()=>rm(outside,{recursive:true,force:true}));await writeFile(path.join(outside,'secret.txt'),'outside-fixture');await symlink(outside,path.join(f.root,'link'));
 assert.equal((await f.transport.list(f.volume,''))[0]?.type,'symlink');
 await assert.rejects(f.transport.download(f.volume,'link/secret.txt'),{code:'USB_PATH_INVALID'});
 await assert.rejects(f.transport.upload(f.volume,'link/other.txt',Buffer.from('never')),{code:'USB_PATH_INVALID'});
 const result=await Promise.allSettled([f.transport.upload(f.volume,'winner.txt',Buffer.from('one')),f.transport.upload(f.volume,'winner.txt',Buffer.from('two'))]);
 assert.equal(result.filter(value=>value.status==='fulfilled').length,1);assert.ok(['one','two'].includes(await readFile(path.join(f.root,'winner.txt'),'utf8')));
 assert.equal(await readFile(path.join(outside,'secret.txt'),'utf8'),'outside-fixture');
});
test('USB production mount gate, readonly, file size and nonrecursive deletion fail closed',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.root,'full'));await writeFile(path.join(f.root,'full/keep.txt'),'keep');
 await assert.rejects(measuredUsbTransport().probe(f.volume),{code:'USB_VOLUME_UNAVAILABLE'});
 await assert.rejects(f.transport.upload({...f.volume,readOnly:true},'readonly.txt',Buffer.from('no')),{code:'USB_READ_ONLY'});
 await assert.rejects(f.transport.upload(f.volume,'large.bin',Buffer.alloc(25*1024*1024+1)),{code:'USB_FILE_TOO_LARGE'});
 await assert.rejects(f.transport.remove(f.volume,'full','directory'),{code:'USB_DIRECTORY_NOT_EMPTY'});assert.equal(await readFile(path.join(f.root,'full/keep.txt'),'utf8'),'keep');
});
test('USB owned selections keep host paths private, enforce ACLs, serializable quota and local-only erasure',async t=>{
 const f=cloudFixture(t),calls:string[]=[];const volume:UsbVolume={id:'v1',label:'Freigegebener USB-Stick',path:'/never-expose-host-path',readOnly:false,accounts:[ALICE]};
 const transport={async probe(){calls.push('probe');return{ok:true,checkedAt:new Date().toISOString()};},async list(){calls.push('list');return[];},async download(){return Buffer.from('file');},async upload(){calls.push('upload');},async mkdir(){},async rename(){},async remove(){calls.push('remove');}};
 const service=createUsbConnectionService({prisma:f.prisma,volumes:()=>[volume],transport,newId:()=>randomUUID()});
 assert.deepEqual((await service.volumes(BOB)).volumes,[]);await assert.rejects(service.create(BOB,{name:'Other',volumeId:'v1',readOnly:false}),{code:'USB_ACCESS_DENIED'});
 const created=await service.create(ALICE,{name:'Mein USB',volumeId:'v1',readOnly:true});assert.equal(JSON.stringify(created).includes(volume.path),false);
 await assert.rejects(service.entries(BOB,created.connection.id,''),{code:'USB_NOT_FOUND'});const before=calls.length;
 await assert.rejects(service.upload(ALICE,created.connection.id,'a.txt',Buffer.from('x')),{code:'USB_READ_ONLY'});assert.equal(calls.length,before);
 await erasePersonalUsbConnections(f.prisma,[ALICE]);assert.equal(await verifyPersonalUsbConnectionsErased(f.prisma,[ALICE]),true);assert.equal(calls.length,before);
});
test('real USB HTTP surface authenticates before input and serves only public metadata with safe binary download',async t=>{
 const f=cloudFixture(t),volume:UsbVolume={id:'v1',label:'Teststick',path:'/fixture-private',readOnly:false,accounts:[ALICE]};
 const transport={async probe(){return{ok:true,checkedAt:new Date().toISOString()};},async list(){return[{name:'test.html',path:'test.html',type:'file' as const,size:4,modifiedAt:null}];},async download(){return Buffer.from('test');},async upload(){},async mkdir(){},async rename(){},async remove(){}};
 const service=createUsbConnectionService({prisma:f.prisma,volumes:()=>[volume],transport});let actor:string|null=ALICE;const surface=http();surface.use('/usb',createUsbConnectionsRouter(service,{authenticate(req,res,next){if(!actor)return res.status(401).json({error:'UNAUTHORIZED'});req.auth={accountId:actor};return next();}}));const app=await surface.createNestApplication();t.after(()=>app.close());const server=app.getHttpAdapter().getInstance();
 const created=await server.inject({method:'POST',url:'/usb',payload:{name:'Stick',volumeId:'v1',readOnly:false}});assert.equal(created.statusCode,201);assert.equal(created.body.includes(volume.path),false);const id=created.json().connection.id;
 const download=await server.inject({method:'GET',url:`/usb/${id}/download?path=test.html`});assert.equal(download.statusCode,200);assert.match(String(download.headers['content-disposition']),/^attachment;/);assert.equal(download.headers['x-content-type-options'],'nosniff');
 actor=BOB;assert.equal((await server.inject({method:'GET',url:`/usb/${id}/entries`})).statusCode,404);actor=null;assert.equal((await server.inject({method:'POST',url:'/usb',payload:{rootPath:'/'}})).statusCode,401);
});

test('USB pinned mount identity rejects a remounted path and same-device bind mounts',()=>{
 const mountinfo='41 11 8:1 / /media/USB\\040Stick rw - vfat /dev/example rw\n';
 assert.equal(usbFdMountId('pos:\t0\nmnt_id:\t41\nino:\t12\n'),'41');
 assert.equal(usbMountPointMatches(mountinfo,'/media/USB Stick','41'),true);
 assert.equal(usbMountPointMatches(mountinfo,'/media/USB Stick','42'),false,'a different mount under the same name cannot authorize an old or underlying FD');
 assert.equal(usbMountPointMatches(mountinfo,'/media/USB','41'),false);
 assert.doesNotThrow(()=>assertUsbMountIdentity({mountId:'41',device:77},{mountId:'41',device:77}));
 assert.throws(()=>assertUsbMountIdentity({mountId:'41',device:77},{mountId:'42',device:77}),{code:'USB_PATH_INVALID'},'bind mounts can share st_dev but must stay outside the published root');
 assert.throws(()=>assertUsbMountIdentity({mountId:'41',device:77},{mountId:'41',device:78}),{code:'USB_PATH_INVALID'});
 for(const info of ['', 'mnt_id: not-an-id\n','mnt_id: 0\n','mnt_id: 41\nmnt_id: 42\n'])assert.throws(()=>usbFdMountId(info),{code:'USB_VOLUME_UNAVAILABLE'});
});
test('USB timeout keeps a live worker slot until actual close and never inherits secrets or invokes a shell',async()=>{
 // Integrity is still checked by the real transport before this process-port
 // fixture is used; this test therefore runs inside the signed unit package.
 class Child extends EventEmitter{
  pid=12345;stdout=new PassThrough();stderr=new PassThrough();stdin=new PassThrough();kills=0;
  kill(signal:string){assert.equal(signal,'SIGKILL');this.kills++;return true;}
 }
 const children:Child[]=[];
 const stub=mock.method(childProcess,'spawn',((command:string,args:string[],options:any)=>{
  assert.equal(command,process.execPath);assert.equal(args[0],'--max-old-space-size=128');assert.ok(args[1]?.endsWith('/usb-worker.js'));
  assert.deepEqual(options.env,{LANG:'C.UTF-8',TZ:'UTC'});assert.equal(options.shell,undefined);
  const child=new Child();children.push(child);return child;
 })as unknown as typeof childProcess.spawn);
 syncBuiltinESMExports();
 const volume:UsbVolume={id:'fixture',label:'Fixture',path:'/fixture-unused',readOnly:true,accounts:[ALICE]};
 const transport=measuredUsbTransport({timeoutMs:1,testOnly:{allowUnmounted:true}});
 try{
  const first=await Promise.allSettled([transport.probe(volume),transport.probe(volume)]);
  assert.equal(children.length,2,JSON.stringify({integrityFailureDiagnostic,errors:first.filter(value=>value.status==='rejected').map(value=>(value as PromiseRejectedResult).reason?.code)}));assert.equal(first.filter(value=>value.status==='rejected'&&value.reason.code==='USB_TIMEOUT').length,2);
  assert.equal(children.every(child=>child.kills===1),true);
  await assert.rejects(transport.probe(volume),{code:'USB_BUSY'});assert.equal(children.length,2);
  children[0]!.emit('close',null);
  await assert.rejects(transport.probe(volume),{code:'USB_TIMEOUT'});assert.equal(children.length,3,'actual close frees exactly one worker slot');
  await assert.rejects(transport.probe(volume),{code:'USB_BUSY'});
 }finally{for(const child of children)child.emit('close',null);stub.mock.restore();syncBuiltinESMExports();}
});
