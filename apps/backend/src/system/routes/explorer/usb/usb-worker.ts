/** Isolated Linux USB worker. All user path traversal starts from pinned directory FDs. */
import { assertCoreRuntimeBindings } from '../../../integrity/core-integrity-bootstrap.js';
import { constants } from 'node:fs';
import { open, opendir, lstat, mkdir, rename, unlink, rmdir, readFile, type FileHandle } from 'node:fs/promises';
import {UsbError,usbFdMountId,usbMountPointMatches,assertUsbMountIdentity} from './usb-client.js';
type Input={operation:string;root:string;path?:string;to?:string;kind?:string;data?:string;readOnly:boolean;requireMount:boolean};
const MAX=25*1024*1024, FLAGS=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
// Linux UAPI asm-generic/fcntl.h: O_PATH=010000000. Node does not export it.
// This worker is Linux-only; O_PATH pins metadata without requiring file-read
// permission or following a symlink/device while listing or checking a source.
const PATH_FLAGS=0o10000000|constants.O_NOFOLLOW;
type PinnedRoot={handle:FileHandle;mountId:string;device:number};
assertCoreRuntimeBindings();
const fail=(code:string):never=>{throw Object.assign(new Error(code),{usbCode:code});};
function parts(value:unknown):string[]{
 if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>2048||value.startsWith('/')||value.endsWith('/')||value.includes('\\'))return fail('USB_PATH_INVALID');
 const result=value?value.split('/'):[];
 if(result.some(part=>!part||part==='.'||part==='..'||Buffer.byteLength(part,'utf8')>255||/[\u0000-\u001f\u007f]/u.test(part)))return fail('USB_PATH_INVALID');
 return result;
}
const pathAt=(fd:FileHandle,name='')=>`/proc/self/fd/${fd.fd}${name?'/'+name:''}`;
async function identity(handle:FileHandle):Promise<{mountId:string;device:number}>{
 return{mountId:usbFdMountId(await readFile(`/proc/self/fdinfo/${handle.fd}`,'utf8')),device:(await handle.stat()).dev};
}
async function sameMount(root:PinnedRoot,handle:FileHandle){assertUsbMountIdentity(root,await identity(handle));}
async function rootHandle(value:string,requireMount:boolean):Promise<PinnedRoot>{
 if(process.platform!=='linux'||typeof value!=='string'||!value.startsWith('/')||value==='/'||value.endsWith('/'))return fail('USB_VOLUME_UNAVAILABLE');
 const sequence=parts(value.slice(1));let handle=await open('/',FLAGS);
 try{
  for(const name of sequence){const next=await open(pathAt(handle,name),FLAGS);await handle.close();handle=next;}
  const pinned=await identity(handle);
  // Check AFTER pinning. An unplug/unmount/remount cannot authorize the host
  // directory underneath or a replacement mount under the same textual path.
  if(requireMount&&!usbMountPointMatches(await readFile('/proc/self/mountinfo','utf8'),value,pinned.mountId))return fail('USB_VOLUME_UNAVAILABLE');
  return{handle,...pinned};
 }catch(error){await handle.close();throw error;}
}
async function directory(root:PinnedRoot,sequence:string[]):Promise<FileHandle>{
 // The procFD anchor is a trusted kernel link; apply NOFOLLOW to '.', not
 // that anchor, while retaining NOFOLLOW for every user-controlled component.
 let handle=await open(`${pathAt(root.handle)}/.`,FLAGS);
 try{
  await sameMount(root,handle);
  for(const name of sequence){
   const next=await open(pathAt(handle,name),FLAGS);
   try{await sameMount(root,next);}catch(error){await next.close();throw error;}
   await handle.close();handle=next;
  }
  return handle;
 }catch(error){await handle.close();throw error;}
}
async function execute(input:Input):Promise<Record<string,unknown>>{
 if(!['probe','list','download','upload','mkdir','rename','remove'].includes(input.operation))return fail('USB_REQUEST_INVALID');
 if(input.readOnly&&!['probe','list','download'].includes(input.operation))return fail('USB_READ_ONLY');
 const sequence=parts(input.path??'');
 if(!['probe','list'].includes(input.operation)&&!sequence.length)return fail('USB_PATH_INVALID');
 const root=await rootHandle(input.root,input.requireMount), held:FileHandle[]=[];
 try{
  if(input.operation==='probe')return{};
  if(input.operation==='list'){
   const parent=await directory(root,sequence);held.push(parent);
   const stream=await opendir(pathAt(parent),{bufferSize:32}),entries:Record<string,unknown>[]=[];
   for await(const entry of stream){
    parts(entry.name);const metadata=await open(pathAt(parent,entry.name),PATH_FLAGS);
    let info;try{await sameMount(root,metadata);info=await metadata.stat();}finally{await metadata.close();}
    entries.push({name:entry.name,path:input.path?`${input.path}/${entry.name}`:entry.name,type:info.isDirectory()?'directory':info.isFile()?'file':'symlink',size:info.isFile()?info.size:0,modifiedAt:info.mtime.toISOString()});
    if(entries.length>5000)return fail('USB_OUTPUT_LIMIT');
   }
   return{entries};
  }
  const parent=await directory(root,sequence.slice(0,-1));held.push(parent);const name=sequence.at(-1)!,target=pathAt(parent,name);
  if(input.operation==='download'){
   const handle=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);held.push(handle);
   await sameMount(root,handle);const before=await handle.stat();if(!before.isFile())return fail('USB_PATH_INVALID');if(before.size>MAX)return fail('USB_FILE_TOO_LARGE');
   const buffer=Buffer.alloc(before.size),extra=Buffer.alloc(1);let offset=0;
   while(offset<buffer.length){const value=await handle.read(buffer,offset,buffer.length-offset,offset);if(!value.bytesRead)break;offset+=value.bytesRead;}
   const tail=await handle.read(extra,0,1,offset),after=await handle.stat();
   if(offset!==before.size||tail.bytesRead||after.size!==before.size||after.mtimeMs!==before.mtimeMs)return fail('USB_CHANGED');
   return{data:buffer.toString('base64')};
  }
  if(input.operation==='upload'){
   if(typeof input.data!=='string')return fail('USB_REQUEST_INVALID');
   const bytes=Buffer.from(input.data,'base64');if(bytes.length>MAX)return fail('USB_FILE_TOO_LARGE');if(bytes.toString('base64')!==input.data)return fail('USB_REQUEST_INVALID');
   const handle=await open(target,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);held.push(handle);
   await sameMount(root,handle);let offset=0;while(offset<bytes.length){const value=await handle.write(bytes,offset,bytes.length-offset,offset);if(!value.bytesWritten)return fail('USB_OPERATION_FAILED');offset+=value.bytesWritten;}
   await handle.sync();return{};
  }
  if(input.operation==='mkdir'){await mkdir(target,{mode:0o700});const created=await open(target,PATH_FLAGS);held.push(created);await sameMount(root,created);return{};}
  const sourceHandle=await open(target,PATH_FLAGS);held.push(sourceHandle);await sameMount(root,sourceHandle);const source=await sourceHandle.stat();if(!source.isFile()&&!source.isDirectory())return fail('USB_PATH_INVALID');
  if(input.operation==='rename'){
   const destination=parts(input.to);if(!destination.length||input.to===input.path||input.to?.startsWith(`${input.path}/`))return fail('USB_PATH_INVALID');
   const targetParent=await directory(root,destination.slice(0,-1));held.push(targetParent);const newPath=pathAt(targetParent,destination.at(-1)!);
   try{await lstat(newPath);return fail('USB_TARGET_EXISTS');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
   // Node exposes ordinary POSIX rename, not RENAME_NOREPLACE. Existing
   // destinations are checked; a concurrent OS change can still race it.
   await rename(target,newPath);return{};
  }
  if(input.kind==='directory'&&source.isDirectory()){await rmdir(target);return{};}
  if(input.kind==='file'&&source.isFile()){await unlink(target);return{};}
  return fail('USB_PATH_INVALID');
 }finally{for(const handle of held.reverse())await handle.close().catch(()=>{});await root.handle.close().catch(()=>{});}
}
const ERRORS:Record<string,string>={ENOENT:'USB_NOT_FOUND',ENOTDIR:'USB_PATH_INVALID',ELOOP:'USB_PATH_INVALID',EEXIST:'USB_TARGET_EXISTS',ENOTEMPTY:'USB_DIRECTORY_NOT_EMPTY',EACCES:'USB_ACCESS_DENIED',EPERM:'USB_ACCESS_DENIED',EROFS:'USB_READ_ONLY',ENODEV:'USB_VOLUME_UNAVAILABLE',EIO:'USB_VOLUME_UNAVAILABLE',EXDEV:'USB_PATH_INVALID'};
try{
 let size=0;const chunks:Buffer[]=[];for await(const chunk of process.stdin){const value=Buffer.from(chunk as Uint8Array);size+=value.length;if(size>36*1024*1024)fail('USB_FILE_TOO_LARGE');chunks.push(value);}
 const result=await execute(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Input);process.stdout.write(JSON.stringify({ok:true,...result}));
}catch(error){const value=error as {usbCode?:string;code?:string};process.stdout.write(JSON.stringify({ok:false,code:error instanceof UsbError?error.code:value.usbCode??ERRORS[value.code??'']??'USB_OPERATION_FAILED'}));}
