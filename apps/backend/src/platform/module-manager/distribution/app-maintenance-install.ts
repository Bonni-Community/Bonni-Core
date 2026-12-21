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
import {isHubDatabase} from '../compatibility/hub-database.js';
import {maintenancePackageProfile} from './maintenance-package-profile.js';

const backendRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../..');
const fail=(code:string):never=>{throw Object.assign(new Error(code),{code});};
type Connections=Partial<Record<DataDomain,Partial<Record<'normal'|'redundant'|'local',string>>>>;

/** Operator-only entry point. The guarded container wrapper supplies the
 * temporary administration URL; neither an HTTP request nor app code does.
 */
export async function installSignedAppFromInbox({filename,sha256,maintenanceDatabaseUrl}:{filename:string,sha256:string,maintenanceDatabaseUrl:string}) {
 let activeKey='app.kontorapp';
 try {
  const {isAppArchiveFilename,isAddonArchiveFilename}=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-filename.mjs')).href);
  if((!isAppArchiveFilename(filename)&&!isAddonArchiveFilename(filename))||!/^[a-f0-9]{64}$/u.test(sha256))fail('APP_INSTALL_REQUEST_INVALID');
  await initializeDatabaseRouting();
  const installer=await createCoreAppInstaller({backupDatabaseUrl:maintenanceDatabaseUrl,prepareDatabase:async(checked,context)=>{
    const declaration=context.manifest.metadata?.database;
    const profile=maintenancePackageProfile(checked.moduleKind??'app',checked.moduleKind==='addon'?checked.manifest.addonId:checked.manifest.appId);
    if(!profile)return fail('APP_DATABASE_DOMAIN_DENIED');
    if(context.manifest.key!==profile.key||declaration?.mode!=='scoped-v1'||declaration.domain!==profile.domain)fail('APP_DATABASE_DOMAIN_DENIED');
    if(profile.kind==='addon'&&!isHubDatabase(context.manifest))fail('APP_DATABASE_DECLARATION_INVALID');
    const database=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-database.mjs')).href);
    const hub=profile.kind==='addon'?await import(pathToFileURL(path.join(backendRoot,'scripts/apps/hub-addon-database.mjs')).href):null;
    const data=hub?await hub.readHubAddonDatabase(checked.appRoot):await database.readAppDatabase(checked.appRoot,checked.manifest.appId);
    if(data.prismaVersion!==Prisma.prismaVersion.client)fail('APP_DATABASE_CORE_VERSION_MISMATCH');
    const generated=hub?await hub.loadHubAddonClient(checked.appRoot,data):await database.loadAppClient(checked.appRoot,data);
    const models=generated.Prisma.dmmf.datamodel.models as {name:string,dbName?:string|null}[];
    const delegates=new Set(models.map(model=>model.name[0]!.toLowerCase()+model.name.slice(1)));
    if(!context.database.delegates.length||context.database.delegates.some(delegate=>!delegates.has(delegate)))fail('APP_DATABASE_DELEGATES_MISSING');
    const status=getDataDomainRoutingStatus();
    if(status.lastError)fail('APP_DATABASE_EXISTING_ROUTING_UNREADABLE');
    const connections:Connections={};
    for(const domain of dataDomains)for(const target of ['normal','redundant','local'] as const)if(status.configured[domain]?.[target]) {
      connections[domain]||={};connections[domain]![target]=getDataDomainConnectionString(domain,target,'');
    }
    const provision=await import(pathToFileURL(path.join(backendRoot,'scripts/apps',profile.provision)).href);
    const prepareSchema=profile.kind==='addon'
      ? async(client:Parameters<typeof installMirrorJournal>[0])=>{
        const schema=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/hub-addon-schema.mjs')).href);
        return schema.prepareHubSchema({client,data});
      }
      :checked.manifest.appId==='KONTORAPP'
      ? (client:Parameters<typeof installMirrorJournal>[0])=>database.prepareKontorSchema({client,data,tables:models.map(model=>model.dbName||model.name)})
      : async(client:Parameters<typeof installMirrorJournal>[0])=>{
        const schema=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/stueberl-app-schema.mjs')).href);
        const enums=generated.Prisma.dmmf.datamodel.enums as {name:string,dbName?:string|null}[];
        // Prisma's JS/WASM client omits enum declarations from its runtime
        // DMMF; its generated public enum exports still declare their names.
        const enumNames=enums.length?enums.map(value=>value.dbName||value.name):Object.keys(generated.$Enums||{});
        return schema.prepareStueberlSchema({client,data,tables:models.map(model=>model.dbName||model.name),enums:enumNames});
      };
    await provision[profile.method]({maintenanceDatabaseUrl,
      targets:{normal:getDatabaseTargetConnectionString('normal'),redundant:getDatabaseTargetConnectionString('redundant')},connections,
      persistConnections:(next:Connections)=>configureDataDomainRouting({mode:'isolated',connections:next}),
      prepareSchema,
      installMirror:installMirrorJournal});
  }});
    const listed=await installer.list({online:false});
    const selected=listed.local.filter((item:{filename:string,sha256:string})=>item.filename===filename&&item.sha256===sha256);
    if(selected.length!==1)fail('APP_SELECTION_CHANGED');
    const item=selected[0];
    if(item.error)fail(item.error);
    const kind=item.moduleKind??'app';
    const profile=maintenancePackageProfile(kind,kind==='addon'?item.addonId:item.appId);
    if(!profile||item.signatureVerified!==true||item.channel==='dev')return fail('APP_INSTALL_PACKAGE_NOT_APPROVED');
    if(!(kind==='addon'?isAddonArchiveFilename(filename):isAppArchiveFilename(filename)))fail('APP_INSTALL_REQUEST_INVALID');
    activeKey=profile.key;
    return await installer.apply({source:'offline',filename,sha256,version:item.version,
      ...(kind==='addon'?{moduleKind:'addon',addonId:item.addonId}:{moduleKind:'app',appId:item.appId})});
 } finally {
   try {await deactivateRuntimeModule(activeKey);}
   finally {try {await disconnectPrismaClients();}finally{closeCoreLogging();}}
 }
}
