import { createHash } from 'node:crypto';
import { moduleServicesRegistry } from '../../../../core/module-services/module-services-runtime.js';
import { createDocumentArchiveService, type DocumentArchiveService } from '../document-archive/document-archive.service.js';

const MAX_FILE=25*1024*1024,MAX_TOTAL=100*1024*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const FILE_ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;
const object=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
export class ArchiveToolsError extends Error {
  constructor(readonly code:string,readonly statusCode:number){super(code);this.name='ArchiveToolsError';}
}
const fail=(code:string,statusCode=400):never=>{throw new ArchiveToolsError(code,statusCode);};
export const ARCHIVE_TOOLS_MESSAGES:Readonly<Record<string,string>>=Object.freeze({
  UNAUTHENTICATED:'Eine aktive persönliche Anmeldung ist erforderlich.',
  ARCHIVE_TOOLS_NOT_INSTALLED:'Installiere 7-Zip zuerst für dein Benutzerkonto im Store.',
  ARCHIVE_TOOLS_UNAVAILABLE:'Das Archivprogramm ist momentan nicht verfügbar.',
  ARCHIVE_TOOLS_SOURCE_DENIED:'Für dieses Archiv fehlt die erforderliche Berechtigung.',
  ARCHIVE_TOOLS_INPUT_INVALID:'Die Archivanfrage ist ungültig.',
  ARCHIVE_TOOLS_RESULT_INVALID:'Das Archivprogramm hat keine gültige Antwort geliefert.',
  ARCHIVE_TOOLS_LIMIT:'Das Archiv überschreitet die zugelassene Anzahl oder Größe.',
  ARCHIVE_TOOLS_UNSAFE_PATH:'Das Archiv enthält nicht unterstützte Dateipfade.',
  ARCHIVE_TOOLS_UNSUPPORTED:'Dieses Archivformat wird noch nicht unterstützt.',
  ARCHIVE_TOOLS_ENCRYPTED:'Passwortgeschützte Archive werden hier noch nicht unterstützt.',
  ARCHIVE_TOOLS_BUSY:'Es werden gerade andere Archive bearbeitet. Versuche es erneut.',
  ARCHIVE_TOOLS_TIMEOUT:'Der Entpackauftrag hat sein Zeitlimit erreicht. Du kannst die offenen Dateien fortsetzen.',
  ARCHIVE_TOOLS_IMPORT_FAILED:'Eine Datei konnte noch nicht übernommen werden. Du kannst den Auftrag fortsetzen.',
});
export function archiveToolsError(error:unknown):{code:string;message:string;statusCode:number}{
  const value=error as {code?:unknown;statusCode?:unknown;status?:unknown}|null;
  const code=typeof value?.code==='string'&&Object.hasOwn(ARCHIVE_TOOLS_MESSAGES,value.code)?value.code
    :value?.code==='DOCUMENT_ARCHIVE_LIMIT'?'ARCHIVE_TOOLS_LIMIT'
    :value?.code==='DOCUMENT_ARCHIVE_UPLOAD_STALE'?'ARCHIVE_TOOLS_IMPORT_FAILED'
    :value?.statusCode===401||value?.status===401?'UNAUTHENTICATED'
    :value?.statusCode===403||value?.status===403?'ARCHIVE_TOOLS_SOURCE_DENIED'
    :value?.statusCode===413||value?.status===413?'ARCHIVE_TOOLS_LIMIT':'ARCHIVE_TOOLS_UNAVAILABLE';
  const supplied=value?.statusCode??value?.status;
  const fallback=code==='UNAUTHENTICATED'?401:code==='ARCHIVE_TOOLS_NOT_INSTALLED'||code==='ARCHIVE_TOOLS_SOURCE_DENIED'?403
    :code==='ARCHIVE_TOOLS_LIMIT'?413:code==='ARCHIVE_TOOLS_ENCRYPTED'||code==='ARCHIVE_TOOLS_UNSUPPORTED'?415
    :['ARCHIVE_TOOLS_INPUT_INVALID','ARCHIVE_TOOLS_UNSAFE_PATH'].includes(code)?400:503;
  return {code,message:ARCHIVE_TOOLS_MESSAGES[code]!,statusCode:typeof supplied==='number'&&Number.isInteger(supplied)&&supplied>=400&&supplied<=599?supplied:fallback};
}
export type ArchiveToolEntry={id:string;path:string;size:number;type:'file'|'directory'};
export interface ArchiveToolsProvider {invoke(accountId:string,operation:'capability'|'inspect'|'extract',input:Record<string,unknown>):Promise<unknown>}
export interface ArchiveToolsSourcePort {load(accountId:string,fileId:string,requireCopy:boolean):Promise<{bytes:Uint8Array;originalName:string}>}
export type ArchiveToolsDocumentsPort=Pick<DocumentArchiveService,'status'|'upload'>;
const defaultSource:ArchiveToolsSourcePort={async load(accountId,fileId,requireCopy){
  const {getPrismaClient}=await import('../../../../core/database/database.js');
  const file=await getPrismaClient().archiveFile.findFirst({where:{id:fileId,deletedAt:null},select:{id:true,folderId:true,sizeBytes:true,originalName:true}});
  if(!file)return fail('ARCHIVE_TOOLS_SOURCE_DENIED',403);
  if(file.sizeBytes>MAX_FILE)return fail('ARCHIVE_TOOLS_LIMIT',413);
  const {getArchiveFolderAccessContext}=await import('../archive-account.service.js');
  const context=await getArchiveFolderAccessContext(accountId,file.folderId);
  if(requireCopy?!context.permissions.copy:!context.permissions.read)return fail('ARCHIVE_TOOLS_SOURCE_DENIED',403);
  const {downloadArchiveFile}=await import('../archive-file.service.js');
  const result=await downloadArchiveFile(accountId,fileId);
  return {bytes:result.bytes,originalName:file.originalName};
}};
function identity(value:string){if(typeof value!=='string'||!FILE_ID.test(value))fail('UNAUTHENTICATED',401);return value;}
function sourceId(value:unknown){if(typeof value!=='string'||!FILE_ID.test(value))return fail('ARCHIVE_TOOLS_INPUT_INVALID');return value;}
export function safeArchivePath(value:unknown):string{
  if(typeof value!=='string'||!value||value.length>1024||/[\\:\u0000-\u001f\u007f]/u.test(value)||value.startsWith('/'))return fail('ARCHIVE_TOOLS_UNSAFE_PATH');
  const normalized=value.normalize('NFC');
  const segments=normalized.split('/');
  if(segments.length>24||segments.some(segment=>!segment||segment==='.'||segment==='..'||segment.length>255))return fail('ARCHIVE_TOOLS_UNSAFE_PATH');
  return normalized;
}
function listing(value:unknown):{format:'zip'|'rar'|'7z';entries:ArchiveToolEntry[]}{
  if(!object(value)||typeof value.format!=='string'||!['zip','rar','7z'].includes(value.format.toLowerCase()))return fail('ARCHIVE_TOOLS_UNSUPPORTED',415);
  if(!Array.isArray(value.entries)||value.entries.length>500)return fail('ARCHIVE_TOOLS_LIMIT',413);
  const ids=new Set<string>(),paths=new Set<string>();let total=0;
  const entries=value.entries.map(raw=>{
    if(!object(raw)||typeof raw.id!=='string'||!ID.test(raw.id)||ids.has(raw.id)||!['file','directory'].includes(String(raw.type))
      ||typeof raw.size!=='number'||!Number.isSafeInteger(raw.size)||raw.size<0)return fail('ARCHIVE_TOOLS_RESULT_INVALID',503);
    const path=safeArchivePath(raw.path),type=raw.type as 'file'|'directory';
    if(paths.has(path))return fail('ARCHIVE_TOOLS_UNSAFE_PATH');
    if(raw.size>MAX_FILE||type==='directory'&&raw.size!==0)return fail('ARCHIVE_TOOLS_LIMIT',413);
    ids.add(raw.id);paths.add(path);if(type==='file')total+=raw.size;
    if(total>MAX_TOTAL)return fail('ARCHIVE_TOOLS_LIMIT',413);
    return {id:raw.id,path,size:raw.size,type};
  });
  return {format:value.format.toLowerCase() as 'zip'|'rar'|'7z',entries};
}
/** A stable per-member receipt ID; repeated extraction requests reuse existing document uploads. */
export function archiveMemberUploadId(accountId:string,operationId:string,fileId:string,entryId:string):string{
  const bytes=createHash('sha256').update('bonni:archive-extract/v1\0').update(JSON.stringify([accountId,operationId,fileId,entryId])).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;
  const hex=bytes.toString('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function mime(name:string):string{
  const extension=name.split('.').at(-1)?.toLowerCase();
  return ({pdf:'application/pdf',txt:'text/plain',csv:'text/csv',json:'application/json',xml:'application/xml',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml',mp3:'audio/mpeg',mp4:'video/mp4',zip:'application/zip',rar:'application/vnd.rar','7z':'application/x-7z-compressed'} as Record<string,string>)[extension||'']||'application/octet-stream';
}
export function createArchiveToolsService(options:{provider?:ArchiveToolsProvider;source?:ArchiveToolsSourcePort;documents?:ArchiveToolsDocumentsPort;maxConcurrent?:number;now?:()=>number}={}){
  const provider=options.provider??{invoke:(accountId,operation,input)=>moduleServicesRegistry.invokeArchiveTools(accountId,operation,input)};
  const source=options.source??defaultSource;
  const documents=options.documents??createDocumentArchiveService();
  const maxConcurrent=options.maxConcurrent??2;
  const now=options.now??Date.now;
  if(!Number.isSafeInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>10)throw new TypeError('Invalid archive concurrency');
  let active=0;
  async function capability(accountId:string){
    identity(accountId);
    try{
      const value=await provider.invoke(accountId,'capability',{});
      if(!object(value)||typeof value.installed!=='boolean'||typeof value.available!=='boolean'||value.available&&!value.installed)return fail('ARCHIVE_TOOLS_RESULT_INVALID',503);
      return {ok:true as const,programId:'sevenzip' as const,installed:value.installed,available:value.available,
        message:typeof value.message==='string'?value.message.replace(/[\u0000-\u001f\u007f]/gu,'').slice(0,300)
          :value.available?'7-Zip ist verfügbar.':value.installed?'Das Archivprogramm ist momentan nicht verfügbar.':'Installiere 7-Zip für dein Benutzerkonto im Store.'};
    }catch(error){
      const failure=archiveToolsError(error);
      if(failure.code==='ARCHIVE_TOOLS_UNAVAILABLE')return {ok:true as const,programId:'sevenzip' as const,installed:false,available:false,message:failure.message};
      throw error;
    }
  }
  async function requireAvailable(accountId:string){const value=await capability(accountId);if(!value.installed)fail('ARCHIVE_TOOLS_NOT_INSTALLED',403);if(!value.available)fail('ARCHIVE_TOOLS_UNAVAILABLE',503);}
  async function read(accountId:string,fileId:string,copy:boolean){
    const value=await source.load(accountId,fileId,copy);
    if(!(value.bytes instanceof Uint8Array)||!value.bytes.byteLength||value.bytes.byteLength>MAX_FILE)return fail('ARCHIVE_TOOLS_LIMIT',413);
    return value;
  }
  async function bounded<T>(run:()=>Promise<T>){if(active>=maxConcurrent)return fail('ARCHIVE_TOOLS_BUSY',503);active++;try{return await run();}finally{active--;}}
  return {
    capability,
    async inspect(accountId:string,fileIdValue:unknown){
      identity(accountId);const fileId=sourceId(fileIdValue);
      return bounded(async()=>{await requireAvailable(accountId);const file=await read(accountId,fileId,false);
        return {ok:true as const,sourceFileId:fileId,...listing(await provider.invoke(accountId,'inspect',{bytes:file.bytes}))};});
    },
    async extract(accountId:string,fileIdValue:unknown,input:unknown){
      identity(accountId);const fileId=sourceId(fileIdValue);
      if(!object(input)||Object.keys(input).some(key=>!['operationId','entryIds'].includes(key))||typeof input.operationId!=='string'||!UUID.test(input.operationId)
        ||!Array.isArray(input.entryIds)||!input.entryIds.length||input.entryIds.length>100||input.entryIds.some(id=>typeof id!=='string'||!ID.test(id))
        ||new Set(input.entryIds).size!==input.entryIds.length)return fail('ARCHIVE_TOOLS_INPUT_INVALID');
      const operationId=input.operationId,selected=input.entryIds as string[];
      return bounded(async()=>{
        // Leave time for one bounded runner call (120 s) and the response
        // before the browser's five-minute request deadline.
        const deadline=now()+150_000;
        await requireAvailable(accountId);const file=await read(accountId,fileId,true);
        const index=listing(await provider.invoke(accountId,'inspect',{bytes:file.bytes}));
        const byId=new Map(index.entries.filter(entry=>entry.type==='file').map(entry=>[entry.id,entry]));
        if(selected.some(id=>!byId.has(id)))return fail('ARCHIVE_TOOLS_INPUT_INVALID');
        const completed:Array<{entryId:string;fileId:string}>=[];
        for(const entryId of selected){
          if(now()>=deadline)return {ok:true as const,completed,pendingEntryIds:selected.filter(id=>!completed.some(done=>done.entryId===id)),
            error:{code:'ARCHIVE_TOOLS_TIMEOUT',message:ARCHIVE_TOOLS_MESSAGES.ARCHIVE_TOOLS_TIMEOUT!}};
          const entry=byId.get(entryId)!;
          try{
            const uploadId=archiveMemberUploadId(accountId,operationId,fileId,entryId);
            const status=await documents.status(accountId,uploadId);
            if(status.uploaded&&'file' in status){completed.push({entryId,fileId:status.file.id});continue;}
            const output=await provider.invoke(accountId,'extract',{bytes:file.bytes,entryIds:[entryId]});
            if(!object(output)||!Array.isArray(output.files)||output.files.length!==1)return fail('ARCHIVE_TOOLS_RESULT_INVALID',503);
            const extracted=output.files[0];
            if(!object(extracted)||extracted.id!==entry.id||safeArchivePath(extracted.path)!==entry.path||extracted.size!==entry.size
              ||!(extracted.bytes instanceof Uint8Array)||extracted.bytes.byteLength!==entry.size||extracted.bytes.byteLength>MAX_FILE)return fail('ARCHIVE_TOOLS_RESULT_INVALID',503);
            const name=entry.path.split('/').at(-1)!;
            const stored=await documents.upload(accountId,{bytes:Buffer.from(extracted.bytes),originalName:name,displayName:name.slice(0,180),mimeType:mime(name),uploadId},{allowEmpty:true});
            completed.push({entryId,fileId:stored.file.id});
          }catch(error){
            const problem=archiveToolsError(error);
            return {ok:true as const,completed,pendingEntryIds:selected.filter(id=>!completed.some(done=>done.entryId===id)),error:{code:problem.code,message:problem.message}};
          }
        }
        return {ok:true as const,completed,pendingEntryIds:[] as string[]};
      });
    },
  };
}
export type ArchiveToolsService=ReturnType<typeof createArchiveToolsService>;
