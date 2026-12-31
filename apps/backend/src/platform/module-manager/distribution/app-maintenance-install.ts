import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Prisma} from '@prisma/client';
import {initializeDatabaseRouting,getDatabaseTargetConnectionString,disconnectPrismaClients} from '../../../core/database/database.js';
import {dataDomains,type DataDomain} from '../../../core/database/data-domains.js';
import {getDataDomainRoutingStatus,getDataDomainConnectionString,configureDataDomainRouting} from '../../../core/database/data-domain-routing.js';
import {installMirrorJournal} from '../../../core/database/mirror-journal.js';
import {createCoreAppInstaller} from './app-distribution.routes.js';
import {deactivateRuntimeModule} from '../loader/index.js';
import {closeCoreLogging} from '../../../core/logger/logger.js';

const backendRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../..');
const fail=(code:string):never=>{throw Object.assign(new Error(code),{code});};
type Connections=Partial<Record<DataDomain,Partial<Record<'normal'|'redundant'|'local',string>>>>;

/** Operator-only entry point. The guarded container wrapper supplies the
 * temporary administration URL; neither an HTTP request nor app code does.
 */
export async function installSignedAppFromInbox({filename,sha256,maintenanceDatabaseUrl}:{filename:string,sha256:string,maintenanceDatabaseUrl:string}) {
 try {
  const {isAppArchiveFilename}=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-filename.mjs')).href);
  if(!isAppArchiveFilename(filename)||!/^[a-f0-9]{64}$/u.test(sha256))fail('APP_INSTALL_REQUEST_INVALID');
  await initializeDatabaseRouting();
  const installer=await createCoreAppInstaller({backupDatabaseUrl:maintenanceDatabaseUrl,prepareDatabase:async(checked,context)=>{
    const declaration=context.manifest.metadata?.database;
    if(checked.manifest.appId!=='KONTORAPP'||context.manifest.key!=='app.kontorapp'||declaration?.mode!=='scoped-v1'||declaration.domain!=='kontor')fail('APP_DATABASE_DOMAIN_DENIED');
    const database=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-database.mjs')).href);
    const data=await database.readAppDatabase(checked.appRoot,'KONTORAPP');
    if(data.prismaVersion!==Prisma.prismaVersion.client)fail('APP_DATABASE_CORE_VERSION_MISMATCH');
    const generated=await database.loadAppClient(checked.appRoot,data);
    const models=generated.Prisma.dmmf.datamodel.models as {name:string,dbName?:string|null}[];
    const delegates=new Set(models.map(model=>model.name[0]!.toLowerCase()+model.name.slice(1)));
    if(!context.database.delegates.length||context.database.delegates.some(delegate=>!delegates.has(delegate)))fail('APP_DATABASE_DELEGATES_MISSING');
    const status=getDataDomainRoutingStatus();
    if(status.lastError)fail('APP_DATABASE_EXISTING_ROUTING_UNREADABLE');
    const connections:Connections={};
    for(const domain of dataDomains)for(const target of ['normal','redundant','local'] as const)if(status.configured[domain]?.[target]) {
      connections[domain]||={};connections[domain]![target]=getDataDomainConnectionString(domain,target,'');
    }
    const provision=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/provision-kontor-domain.mjs')).href);
    await provision.provisionKontorDomain({maintenanceDatabaseUrl,
      targets:{normal:getDatabaseTargetConnectionString('normal'),redundant:getDatabaseTargetConnectionString('redundant')},connections,
      persistConnections:(next:Connections)=>configureDataDomainRouting({mode:'isolated',connections:next}),
      prepareSchema:(client:Parameters<typeof installMirrorJournal>[0])=>database.prepareKontorSchema({client,data,tables:models.map(model=>model.dbName||model.name)}),
      installMirror:installMirrorJournal});
  }});
    const listed=await installer.list({online:false});
    const selected=listed.local.filter((item:{filename:string,sha256:string})=>item.filename===filename&&item.sha256===sha256);
    if(selected.length!==1)fail('APP_SELECTION_CHANGED');
    const item=selected[0];
    if(item.error)fail(item.error);
    if(item.appId!=='KONTORAPP'||item.signatureVerified!==true||item.channel==='dev')fail('APP_INSTALL_PACKAGE_NOT_APPROVED');
    return await installer.apply({source:'offline',filename,sha256,appId:item.appId,version:item.version,moduleKind:'app'});
 } finally {
   try {await deactivateRuntimeModule('app.kontorapp');}
   finally {try {await disconnectPrismaClients();}finally{closeCoreLogging();}}
 }
}
