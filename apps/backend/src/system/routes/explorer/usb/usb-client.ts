import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {readFile,lstat} from 'node:fs/promises';
import {ownCoreRoot,verifyCoreIntegritySync} from '../../../integrity/core-integrity.js';
export type UsbVolume={id:string;label:string;path:string;readOnly:boolean;accounts:string[]};
export type UsbEntry={name:string;path:string;type:'file'|'directory'|'symlink';size:number;modifiedAt:string|null};
const MESSAGES:Record<string,string>={USB_CONFIG_INVALID:'Die USB-Konfiguration ist ungültig.',USB_REQUEST_INVALID:'Die USB-Anfrage ist ungültig.',USB_PATH_INVALID:'Dieser USB-Pfad kann nicht geöffnet werden.',USB_VOLUME_UNAVAILABLE:'Das freigegebene USB-Laufwerk ist nicht verfügbar.',USB_NOT_FOUND:'Die Datei oder der Ordner wurde nicht gefunden.',USB_TARGET_EXISTS:'Am Ziel existiert bereits ein Eintrag mit diesem Namen.',USB_DIRECTORY_NOT_EMPTY:'Der Ordner ist nicht leer und wurde nicht gelöscht.',USB_READ_ONLY:'Dieses USB-Laufwerk ist schreibgeschützt.',USB_ACCESS_DENIED:'Für diese USB-Aktion fehlt die Berechtigung.',USB_FILE_TOO_LARGE:'Die Datei darf höchstens 25 MiB groß sein.',USB_OUTPUT_LIMIT:'Die USB-Antwort ist zu groß.',USB_CHANGED:'Die Datei wurde inzwischen geändert. Lade die Ansicht erneut.',USB_TIMEOUT:'Das USB-Laufwerk hat nicht rechtzeitig geantwortet.',USB_BUSY:'Die USB-Laufwerke sind momentan ausgelastet.',USB_UNSUPPORTED:'Diese USB-Aktion ist auf diesem Server nicht verfügbar.',USB_OPERATION_FAILED:'Die USB-Aktion ist fehlgeschlagen.'};
export class UsbError extends Error{readonly statusCode:number;constructor(readonly code:string){super(MESSAGES[code]??MESSAGES.USB_OPERATION_FAILED);this.name='UsbError';this.statusCode=['USB_CONFIG_INVALID','USB_REQUEST_INVALID','USB_PATH_INVALID'].includes(code)?400:['USB_ACCESS_DENIED','USB_READ_ONLY'].includes(code)?403:code==='USB_NOT_FOUND'?404:['USB_TARGET_EXISTS','USB_DIRECTORY_NOT_EMPTY','USB_CHANGED'].includes(code)?409:code==='USB_FILE_TOO_LARGE'||code==='USB_OUTPUT_LIMIT'?413:code==='USB_TIMEOUT'?504:503;}}
export function usbPath(value:unknown,allowEmpty=true):string{if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>2048||value.startsWith('/')||value.endsWith('/')||value.includes('\\')||/[\u0000-\u001f\u007f]/u.test(value)||!value&&!allowEmpty||value&&value.split('/').some(part=>!part||part==='.'||part==='..'||Buffer.byteLength(part,'utf8')>255))throw new UsbError('USB_PATH_INVALID');return value;}
export function usbVolumes(environment:NodeJS.ProcessEnv=process.env):UsbVolume[]{
 if(!environment.BONNI_USB_VOLUMES_JSON)return[];let value:unknown;try{value=JSON.parse(environment.BONNI_USB_VOLUMES_JSON);}catch{throw new UsbError('USB_CONFIG_INVALID');}
 if(!Array.isArray(value)||value.length>32)throw new UsbError('USB_CONFIG_INVALID');const seen=new Set<string>();
 return value.map((row:Record<string,unknown>)=>{if(!row||typeof row.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/u.test(row.id)||seen.has(row.id)||typeof row.label!=='string'||!row.label.trim()||row.label.length>100||typeof row.path!=='string'||!row.path.startsWith('/')||row.path==='/'||row.path.endsWith('/')||!Array.isArray(row.accounts)||row.accounts.some(id=>typeof id!=='string'||!(/^[A-Za-z0-9_-]{1,64}$/u.test(id)||id==='*'))||typeof row.readOnly!=='boolean')throw new UsbError('USB_CONFIG_INVALID');usbPath(row.path.slice(1),false);seen.add(row.id);return{id:row.id,label:row.label.trim(),path:row.path,readOnly:row.readOnly,accounts:row.accounts as string[]};});
}
/** Linux mount IDs distinguish bind mounts even when st_dev is identical. */
export function usbFdMountId(content:string):string{
 const matches=[...content.matchAll(/^mnt_id:[ \t]+([1-9][0-9]{0,19})[ \t]*$/gmu)];
 if(matches.length!==1)throw new UsbError('USB_VOLUME_UNAVAILABLE');return matches[0]![1]!;
}
export function usbMountPointMatches(content:string,path:string,mountId:string):boolean{
 return content.split('\n').some(line=>{
  const fields=line.split(' - ',1)[0]?.split(' '),encoded=fields?.[4];
  const decoded=encoded?.replace(/\\(040|011|012|134)/gu,(_all,octal:string)=>String.fromCharCode(Number.parseInt(octal,8)));
  return fields?.[0]===mountId&&decoded===path;
 });
}
export function assertUsbMountIdentity(root:{mountId:string;device:number},child:{mountId:string;device:number}):void{
 if(root.mountId!==child.mountId||root.device!==child.device)throw new UsbError('USB_PATH_INVALID');
}
let active=0;
export function createUsbFileTransport(options:{testOnly?:{allowUnmounted:boolean};timeoutMs?:number}={}){
 const worker=fileURLToPath(new URL('./usb-worker.js',import.meta.url));
 async function run(volume:UsbVolume,operation:string,path='',extra:Record<string,unknown>={}){
  usbPath(path);if(active>=2)throw new UsbError('USB_BUSY');active++;
  let released=false,childOwnsSlot=false;
  const release=()=>{if(!released){released=true;active--;}};
  try{
   verifyCoreIntegritySync(ownCoreRoot());
   return await new Promise<Record<string,unknown>>((resolve,reject)=>{
    const child=spawn(process.execPath,['--max-old-space-size=128',worker],{stdio:['pipe','pipe','pipe'],env:{LANG:'C.UTF-8',TZ:'UTC'},windowsHide:true});
    childOwnsSlot=true;
    let size=0,finished=false;const chunks:Buffer[]=[];
    const finish=(error?:UsbError,value?:Record<string,unknown>)=>{
     if(finished)return;finished=true;clearTimeout(timer);
     if(error){child.kill('SIGKILL');reject(error);}else resolve(value!);
    };
    const timer=setTimeout(()=>finish(new UsbError('USB_TIMEOUT')),options.timeoutMs??15000);
    child.stdout.on('data',(value:Buffer)=>{if(finished)return;size+=value.length;if(size>38*1024*1024)finish(new UsbError('USB_OUTPUT_LIMIT'));else chunks.push(value);});
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.on('error',()=>{
     // A failed spawn never owns a live process. Later child errors retain the
     // slot until close, including after a timeout requested SIGKILL.
     if(child.pid===undefined)release();finish(new UsbError('USB_UNSUPPORTED'));
    });
    child.on('close',code=>{
     release();if(finished)return;
     try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(code!==0||!value||value.ok!==true){finish(new UsbError(typeof value?.code==='string'&&MESSAGES[value.code]?value.code:'USB_OPERATION_FAILED'));return;}finish(undefined,value);}
     catch{finish(new UsbError('USB_OPERATION_FAILED'));}
    });
    try{child.stdin.end(JSON.stringify({root:volume.path,operation,path,readOnly:volume.readOnly,requireMount:options.testOnly?.allowUnmounted!==true,...extra}));}
    catch{finish(new UsbError('USB_OPERATION_FAILED'));}
   });
  }finally{
   // Rejected requests may still have an uninterruptible OS worker. Its close
   // event owns release; never admit another worker merely because HTTP ended.
   if(!childOwnsSlot)release();
  }
 }

 return{
  async available(volume:UsbVolume){try{const info=await lstat(volume.path);if(!info.isDirectory()||info.isSymbolicLink())return false;if(options.testOnly?.allowUnmounted)return true;const mountinfo=await readFile('/proc/self/mountinfo','utf8');return mountinfo.split('\n').some(line=>line.split(' - ',1)[0]?.split(' ')[4]?.replace(/\\(040|011|012|134)/gu,(_all,octal:string)=>String.fromCharCode(Number.parseInt(octal,8)))===volume.path);}catch{return false;}},
  async probe(volume:UsbVolume){await run(volume,'probe');return{ok:true,checkedAt:new Date().toISOString()};},
  async list(volume:UsbVolume,path:string):Promise<UsbEntry[]>{const result=await run(volume,'list',usbPath(path));if(!Array.isArray(result.entries)||result.entries.length>5000)throw new UsbError('USB_OUTPUT_LIMIT');return result.entries as UsbEntry[];},
  async download(volume:UsbVolume,path:string){const result=await run(volume,'download',usbPath(path,false));if(typeof result.data!=='string')throw new UsbError('USB_OPERATION_FAILED');const bytes=Buffer.from(result.data,'base64');if(bytes.length>25*1024*1024)throw new UsbError('USB_FILE_TOO_LARGE');return bytes;},
  async upload(volume:UsbVolume,path:string,bytes:Buffer){if(!Buffer.isBuffer(bytes)||bytes.length>25*1024*1024)throw new UsbError('USB_FILE_TOO_LARGE');await run(volume,'upload',usbPath(path,false),{data:bytes.toString('base64')});},
  async mkdir(volume:UsbVolume,path:string){await run(volume,'mkdir',usbPath(path,false));},
  async rename(volume:UsbVolume,from:string,to:string){await run(volume,'rename',usbPath(from,false),{to:usbPath(to,false)});},
  async remove(volume:UsbVolume,path:string,kind:'file'|'directory'){if(!['file','directory'].includes(kind))throw new UsbError('USB_REQUEST_INVALID');await run(volume,'remove',usbPath(path,false),{kind});},
 };
}
export const usbFileTransport=createUsbFileTransport();
