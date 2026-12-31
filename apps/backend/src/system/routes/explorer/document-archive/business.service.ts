import { moduleServicesRegistry, validDocumentPages } from '../../../../core/module-services/module-services-runtime.js';
import type { ArchiveFile, Prisma, PrismaClient } from '@prisma/client';
import { getVerifiedRequestIdentity } from '../../../../platform/auth/request-identity/request-identity-context.js';
import { BUSINESS_FOLDERS, businessEligible, documentArchiveCategory, type Business } from './document-archive.service.js';
import { DocumentArchiveError, documentArchiveId } from './document-archive.contracts.js';
import { BUSINESS_PREFIX, personalDocumentArchiveKey, parsePersonalDocumentArchiveMembership } from './document-archive.repository.js';

type Db = Pick<Prisma.TransactionClient,'account'|'archiveFile'|'systemSetting'|'auditLog'>;
type Source = ArchiveFile & { folder:{ storageKey:string; ownerPersonId:string }; ownerPerson:{displayName:string} };
type State = Omit<Business,'suggested'> & { version:1; accountId:string; sourceFileId:string; stueberlAt:string|null; kontorAt:string|null };
type Setting = { key:string; value:Prisma.JsonValue };
type Target = 'stueberl'|'kontor';
const pageSize = 50;
const refusal = (code:string, status:number): never => { throw new DocumentArchiveError(code,status); };
function missing(): never { return refusal('DOCUMENT_ARCHIVE_FILE_MISSING',404); }
function invalid(): never { return refusal('DOCUMENT_ARCHIVE_REQUEST_INVALID',400); }
function damaged(): never { return refusal('DOCUMENT_ARCHIVE_SOURCE_INVALID',409); }
function key(owner:string, id:string) {
  if (!documentArchiveId(owner) || !documentArchiveId(id)) return invalid();
  return BUSINESS_PREFIX + owner + ':' + id;
}
const isKind = (kind:unknown) => kind === null || BUSINESS_FOLDERS.some(folder => folder.kind === kind);
function validate(row:Setting) {
  const value = row.value as State|null;
  if (!value || value.version !== 1 || row.key !== key(value.accountId,value.sourceFileId)
      || (value.source !== undefined && (value.source !== 'helper' || !value.kind))
      || !Number.isSafeInteger(value.revision) || value.revision < 1 || !isKind(value.kind)) return damaged();
  for (const target of ['stueberl','kontor'] as const) {
    const stamp = value[`${target}At`];
    if (typeof value[target] !== 'boolean' || (value[target]
      ? !value.kind || typeof stamp !== 'string' || !Number.isFinite(Date.parse(stamp))
      : stamp !== null)) return damaged();
  }
  return value;
}
function summary({kind,revision,stueberl,kontor,source}:State):Business {
  return {kind,revision,stueberl,kontor,...(source ? {source} : {})};
}
const database = async () => (await import('../../../../core/database/database.js')).getPrismaClient();
export async function listBusiness(owner:string, ids:readonly string[], client?:Db):Promise<Map<string,Business>> {
  if (!ids.length) return new Map();
  const rows = await (client ?? await database()).systemSetting.findMany({
    where:{key:{in:ids.map(id => key(owner,id))}},select:{key:true,value:true},
  });
  return new Map(rows.map(row => {
    const saved = validate(row);
    if (saved.accountId !== owner) return damaged();
    return [saved.sourceFileId,summary(saved)];
  }));
}
const sourceInclude = {folder:{select:{storageKey:true,ownerPersonId:true}},ownerPerson:{select:{displayName:true}}} as const;
const sourceScope = {deletedAt:null,folder:{deletedAt:null,kind:'PERSONAL'}} as const;
function permitted(file:Source, owner:string, personId:string|null, membership?:Setting) {
  if (!membership || !personId || file.createdByAccountId !== owner || file.ownerPersonId !== personId
      || file.folder.ownerPersonId !== personId || !businessEligible(file.originalName,file.mimeType) || file.sizeBytes <= 0) return false;
  const entry = parsePersonalDocumentArchiveMembership(membership.value,membership.key,owner);
  return file.id === entry.sourceFileId && file.createdAt.toISOString() === entry.createdAt;
}
async function source(tx:Db, fileId:string, expectedOwner?:string) {
  const file = await tx.archiveFile.findFirst({where:{id:fileId,...sourceScope,...(expectedOwner?{createdByAccountId:expectedOwner}:{})},include:sourceInclude});
  if (!file?.createdByAccountId) return missing();
  const owner = file.createdByAccountId;
  const account = await tx.account.findUnique({where:{id:owner},select:{personId:true,type:true,isActive:true}});
  const member = await tx.systemSetting.findUnique({where:{key:personalDocumentArchiveKey(owner,fileId)}});
  if (!account?.isActive || !['MEMBER','ADMIN'].includes(account.type) || !permitted(file,owner,account.personId,member ?? undefined)) return missing();
  const saved = await tx.systemSetting.findUnique({where:{key:key(owner,fileId)}});
  return {file,owner,state:saved ? validate(saved) : null};
}
function contentType(name:string, bytes:Buffer) {
  const ext = name.split('.').pop()?.toLowerCase();
  if (ext === 'pdf' && bytes.subarray(0,5).toString('ascii') === '%PDF-') return 'application/pdf';
  if ((ext === 'jpeg' || ext === 'jpg') && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'image/jpeg';
  if (ext === 'png' && bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (ext === 'webp' && bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP') return 'image/webp';
  return refusal('DOCUMENT_ARCHIVE_FORMAT_INVALID',415);
}
async function readOriginal(file:Source) {
  return (await import('../archive-file.service.js')).readVerifiedArchiveBytes(file);
}
function audit(tx:Db, accountId:string, fileId:string,event:string,metadataJson:Prisma.InputJsonObject) {
  return tx.auditLog.create({data:{category:'DATA',event,result:'SUCCESS',accountId,targetType:'ArchiveFile',targetId:fileId,metadataJson}});
}

export function createDocumentAccess(client: PrismaClient, read = readOriginal) {
  return {
    async recognize(owner:string,fileId:string,body:unknown) {
      if (!documentArchiveId(owner) || !documentArchiveId(fileId) || !body || typeof body !== 'object'
          || Object.keys(body).sort().join(',') !== 'pages,revision') return invalid();
      const {pages,revision}=body as {pages:unknown;revision:unknown};
      if (revision !== 0 || !validDocumentPages(pages)) return invalid();
      const {file,state}=await source(client,fileId,owner);
      if (state) return refusal('DOCUMENT_ARCHIVE_REVISION_CHANGED',409);
      const result=await moduleServicesRegistry.invokeDocumentClassification(owner,{pages});
      if (result.kind === null) return {ok:true,outcome:result.reason,business:null,documentArchivePath:null};
      const folder=BUSINESS_FOLDERS.find(f=>f.kind===result.kind);
      if (!folder) return damaged();
      // Same lock as explicit changes. A correction or grant made during OCR always wins.
      return client.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${owner} FOR NO KEY UPDATE`;
        const latest=await source(tx,fileId,owner);
        if (latest.state || latest.file.sha256!==file.sha256) return refusal('DOCUMENT_ARCHIVE_REVISION_CHANGED',409);
        const value:State={version:1,accountId:owner,sourceFileId:fileId,kind:folder.kind,revision:1,source:'helper',
          stueberl:false,kontor:false,stueberlAt:null,kontorAt:null};
        await tx.systemSetting.create({data:{key:key(owner,fileId),value}});
        await audit(tx,owner,fileId,'DOCUMENT_ARCHIVE_CLASSIFIED',{revision:1});
        return {ok:true,outcome:'classified',business:summary(value),documentArchivePath:folder.path};
      });
    },
    async update(owner:string, fileId:string, body:unknown) {
      if (!documentArchiveId(owner) || !documentArchiveId(fileId) || !body || typeof body !== 'object' ||
          Object.keys(body).sort().join(',') !== 'kind,kontor,revision,stueberl') return invalid();
      const {kind,revision,stueberl,kontor} = body as Business;
      if (!Number.isSafeInteger(revision) || revision < 0 || !isKind(kind) || typeof stueberl !== 'boolean' ||
          typeof kontor !== 'boolean' || (!kind && (stueberl || kontor))) return invalid();
      const {file,state} = await source(client,fileId,owner);
      if ((state?.revision ?? 0) !== revision) return refusal('DOCUMENT_ARCHIVE_REVISION_CHANGED',409);
      // Revoking access never depends on being able to open the encrypted file.
      if ((stueberl && !state?.stueberl) || (kontor && !state?.kontor)) {
        const bytes = await read(file);
        try { contentType(file.originalName,bytes); } finally { bytes.fill(0); }
      }
      return client.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${owner} FOR NO KEY UPDATE`;
        const latest = await source(tx,fileId,owner);
        if ((latest.state?.revision ?? 0) !== revision || latest.file.sha256 !== file.sha256) return refusal('DOCUMENT_ARCHIVE_REVISION_CHANGED',409);
        const now = new Date().toISOString();
        const value:State = {version:1,accountId:owner,sourceFileId:fileId,kind,revision:revision+1,stueberl,kontor,
          ...(state?.source==='helper' && kind===state.kind ? {source:state.source} : {}),
          stueberlAt:stueberl ? state?.stueberlAt ?? now : null,kontorAt:kontor ? state?.kontorAt ?? now : null};
        await tx.systemSetting.upsert({where:{key:key(owner,fileId)},create:{key:key(owner,fileId),value},update:{value}});
        await audit(tx,owner,fileId,'DOCUMENT_ARCHIVE_ACCESS_CHANGED',{revision:value.revision,stueberl,kontor});
        const documentArchivePath = BUSINESS_FOLDERS.find(f=>f.kind===kind)?.path ?? documentArchiveCategory(file.originalName,file.mimeType);
        return {ok:true,business:summary(value),documentArchivePath};
      });
    },
    async inbox(target:Target, after?:string) {
      const match = typeof after === 'string' && /^(\d{1,15})_([A-Za-z0-9_-]{1,64})$/u.exec(after);
      if (after !== undefined && !match) return invalid();
      let cursor: { stamp: Date; id: string } | null = null;
      if (match) {
        const timestamp = match[1], id = match[2];
        if (typeof timestamp !== 'string' || typeof id !== 'string') return invalid();
        const stamp = new Date(Number(timestamp));
        if (!Number.isFinite(stamp.getTime())) return invalid();
        cursor = { stamp, id };
      }
      const rows = await client.systemSetting.findMany({
        where:{key:{startsWith:BUSINESS_PREFIX},value:{path:[target],equals:true},
          ...(cursor ? {OR:[{updatedAt:{lt:cursor.stamp}},{updatedAt:cursor.stamp,id:{lt:cursor.id}}]} : {})},
        orderBy:[{updatedAt:'desc'},{id:'desc'}],take:pageSize+1,
      });
      const page = rows.slice(0,pageSize).map(validate);
      const last = rows[pageSize-1];
      const next = last && rows.length>pageSize ? last.updatedAt.getTime()+'_'+last.id : null;
      if (!page.length) return {ok:true,documents:[],next};
      const [files,accounts,memberships] = await Promise.all([
        client.archiveFile.findMany({where:{...sourceScope,id:{in:page.map(r=>r.sourceFileId)}},include:sourceInclude}),
        client.account.findMany({where:{id:{in:page.map(r=>r.accountId)},isActive:true,type:{in:['MEMBER','ADMIN']}},select:{id:true,personId:true}}),
        client.systemSetting.findMany({where:{key:{in:page.map(r=>personalDocumentArchiveKey(r.accountId,r.sourceFileId))}},select:{key:true,value:true}}),
      ]);
      const documents = page.flatMap(row=>{
        const file=files.find(f=>f.id===row.sourceFileId), account=accounts.find(a=>a.id===row.accountId);
        const membership=memberships.find(m=>m.key===personalDocumentArchiveKey(row.accountId,row.sourceFileId));
        if (!row[target] || !file || !account || !permitted(file,row.accountId,account.personId,membership)) return [];
        return [{id:file.id,title:file.displayName,kind:row.kind,fileName:file.originalName,sizeInBytes:file.sizeBytes,
          sharedBy:file.ownerPerson.displayName?.trim() || 'Mitglied',sharedAt:row[`${target}At`]}];
      });
      return {ok:true,documents,next};
    },
    async download(actorId:string,target:Target,documentId:string) {
      if (!documentArchiveId(documentId)) return invalid();
      const {state,file,owner} = await source(client,documentId);
      if (!state?.[target]) return missing();
      const data = await read(file);
      try {
        const mimeType = contentType(file.originalName,data);
        await client.$transaction(async tx => {
          await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${owner} FOR NO KEY UPDATE`;
          const current = await source(tx,documentId,owner);
          if (!current.state?.[target] || current.state.revision !== state.revision || current.file.sha256 !== file.sha256) return missing();
          await audit(tx,actorId,documentId,'DOCUMENT_ARCHIVE_SHARED_READ',{target,revision:state.revision});
        });
        return {fileName:file.originalName,mimeType,data};
      } catch (error) { data.fill(0); throw error; }
    },
  };
}

export async function recognizeDocument(accountId:string,fileId:string,body:unknown) {
  return createDocumentAccess(await database()).recognize(accountId,fileId,body);
}
export async function changeDocumentAccess(accountId:string,fileId:string,body:unknown) {
  return createDocumentAccess(await database()).update(accountId,fileId,body);
}

function reviewer(moduleKey:string, target:unknown) {
  const actor = getVerifiedRequestIdentity();
  if (!actor?.accountId || !actor.personId || actor.type === 'TERMINAL' || moduleKey !== 'app.kontorapp' ||
     (target!=='stueberl' && target!=='kontor') ||
     !actor.permissions.includes(target==='stueberl'?'module.app-stueberlapp.expense-reviewer':'module.app-kontorapp.manager')) {
    return refusal('DOCUMENT_ARCHIVE_REVIEW_DENIED',403);
  }
  return actor;
}

export async function listSharedDocuments(moduleKey:string,input:{target:Target;after?:string}) {
  const target=input?.target;
  reviewer(moduleKey,target);
  return createDocumentAccess(await database()).inbox(target,input.after);
}
export async function readSharedDocument(moduleKey:string,input:{target:Target;documentId:string}) {
  const target=input?.target;
  const actor=reviewer(moduleKey,target);
  return createDocumentAccess(await database()).download(actor.accountId,target,input.documentId);
}
