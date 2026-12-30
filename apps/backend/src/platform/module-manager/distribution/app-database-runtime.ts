import {migrateGourmetDatabase} from './gourmet-database.js';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
import {Prisma} from '@prisma/client';
import pg from 'pg';
import type {ModuleManifestSummary} from '../types.js';
import {moduleDatabaseDomain} from '../loader/module-database-runtime.js';
import {assertRessortDatabaseModels,registerAppDatabaseClient,normalizePrismaConnectionString} from '../../../core/database/prisma.js';
import {getDataDomainConnectionString} from '../../../core/database/data-domain-routing.js';
import {getDatabaseWriteOrder,getDatabaseTargetConnectionString} from '../../../core/database/database-routing.js';
import {getActiveDatabaseRole} from '../../../core/database/database-context.js';
import {dataDomainForModule} from '../../../core/database/data-domains.js';
import {env} from '../../../core/config/env.js';
import {assertFirstPartyExecutionImage,type FirstPartyExecutionImage} from '../security/first-party-execution-image.js';
import {readDeclaredAppUpgrade,applyDeclaredAppUpgrade} from './app-schema-runtime-upgrade.js';
import {isHubDatabase} from '../compatibility/hub-database.js';
const backendRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../..');
const loaded=new Map<string,{hash:string,domain:ReturnType<typeof moduleDatabaseDomain>,image:FirstPartyExecutionImage}>();
async function helper(){return import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-database.mjs')).href);}
function connections(domain:NonNullable<ReturnType<typeof moduleDatabaseDomain>>) {
 return getActiveDatabaseRole()==='local'
  ?[getDataDomainConnectionString(domain,'local',env.LOCAL_DATABASE_URL||'')]
  :getDatabaseWriteOrder().map(target=>getDataDomainConnectionString(domain,target,getDatabaseTargetConnectionString(target)));
}
const gourmetDelegates = ['gourmetActivity','gourmetCookbook','gourmetFood','gourmetRecipe','gourmetSettings'];
function checkRessortDelegates(values:string[]) {
 if(!Array.isArray(values)||values.length!==1||values[0]!=='ressortRecord')throw new Error('APP_DATABASE_DELEGATES_INVALID');
}
function checkGourmetDelegates(values:string[]) {
 if(!Array.isArray(values)||values.length!==gourmetDelegates.length
    ||[...values].sort().some((name,i)=>name!==gourmetDelegates[i]))throw new Error('APP_DATABASE_DELEGATES_INVALID');
}
// Gourmet owns its portable generated client. Migrations use the validated
// declarative plan only, never raw install.sql or a module-supplied callback.
async function gourmetRuntime(appRoot:string,manifest:ModuleManifestSummary,install:boolean) {
 const database=manifest.metadata?.database;
 if(manifest.key!=='addon.gourmet'||manifest.kind!=='addon'||database?.mode!=='scoped-v1'
    ||database.domain!=='gourmet'||!database.schemaUpgrade)throw new Error('APP_DATABASE_DECLARATION_INVALID');
 checkGourmetDelegates(database.delegates);
 const contract=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-schema-contract.mjs')).href);
 const upgrade=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-schema-upgrade.mjs')).href);
 const migration=await contract.readAppSchemaUpgrade(appRoot,manifest.key,database);
 const client=await (await helper()).loadAppClient(appRoot,{prismaVersion:Prisma.prismaVersion.client});
 const tables=new Set(migration.contract.tables.map((t:{name:string})=>t.name));
 const models=client.Prisma.dmmf.datamodel.models;
 if(tables.size!==models.length||models.some((m:any)=>!/^Gourmet[A-Za-z0-9_]+$/.test(m.name)
   ||!tables.has(m.name)||m.dbName&&m.dbName!==m.name||m.schema&&m.schema!=='gourmet')
   ||gourmetDelegates.some(name=>!tables.has('G'+name.slice(1))))throw new Error('APP_DATABASE_DELEGATES_MISSING');
 await migrateGourmetDatabase(migration,upgrade,install);
 return {client,hash:migration.sha256};
}
export async function prepareInstalledAppDatabase(image:FirstPartyExecutionImage,appId:string,delegates:string[],manifest:ModuleManifestSummary) {
 assertFirstPartyExecutionImage(image);const appRoot=image.packageRoot;
 if(image.moduleKey!==manifest.key||image.version!==manifest.version)throw new Error('APP_DATABASE_PACKAGE_CHANGED');
 const domain=moduleDatabaseDomain(manifest.key,manifest);if(!domain)throw new Error('APP_DATABASE_DECLARATION_INVALID');
 if(domain==='hub') {
  if(appId!=='HUB'||!isHubDatabase(manifest))throw new Error('APP_DATABASE_DOMAIN_DENIED');
  // The certified package is prepared through the fixed one-shot Hub adapter;
  // a runtime request never receives the operator's administrative credential.
  throw new Error('APP_DATABASE_PREPARATION_REQUIRED');
 }
 if(domain==='gourmet') {
  if(appId!=='GOURMET')throw new Error('APP_DATABASE_DOMAIN_DENIED');
  checkGourmetDelegates(delegates);
  await gourmetRuntime(appRoot,manifest,true);return;
 }
 const h=await helper(),data=await h.readAppDatabase(appRoot,appId);
 if(data.domain!==domain)throw new Error('APP_DATABASE_DOMAIN_DENIED');
 if(data.prismaVersion!==Prisma.prismaVersion.client)throw new Error('APP_DATABASE_CORE_VERSION_MISMATCH');
 const declaredUpgrade=appId==='STUEBERLAPP'
   ? await readDeclaredAppUpgrade(appRoot,manifest.key,manifest.metadata?.database) : null;
 const generated=await h.loadAppClient(appRoot,data);
 if(domain==='ressort') {checkRessortDelegates(delegates);assertRessortDatabaseModels(generated.Prisma.dmmf.datamodel.models);}
 const models=new Set(generated.Prisma.dmmf.datamodel.models.map((m:any)=>m.name[0].toLowerCase()+m.name.slice(1)));
 if(!delegates.length||delegates.some(d=>!models.has(d)))throw new Error('APP_DATABASE_DELEGATES_MISSING');
 if(declaredUpgrade) {
  await applyDeclaredAppUpgrade({migration:declaredUpgrade,moduleKey:manifest.key,domain,runtimeUrls:connections(domain),maintenanceUrl:env.DATABASE_URL});
  return data;
 }
 if(appId==='KONTORAPP') {
  if(domain!=='kontor'||manifest.key!=='app.kontorapp')throw new Error('APP_DATABASE_DOMAIN_DENIED');
  const {appSchemaUpgradeConnection}=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-schema-contract.mjs')).href);
  const route=getActiveDatabaseRole()==='local'
    ? [{target:'local' as const,base:env.LOCAL_DATABASE_URL||''}]
    : getDatabaseWriteOrder().map(target=>({target,base:getDatabaseTargetConnectionString(target)}));
  const urls=new Set(route.map(({target,base})=>appSchemaUpgradeConnection(getDataDomainConnectionString(domain,target,base),base,domain)));
  if(!urls.size)throw new Error('APP_DATABASE_ROUTING_REQUIRED');
  const tables=generated.Prisma.dmmf.datamodel.models.map((model:any)=>model.dbName||model.name);
  for(const url of urls) {
   const client=new pg.Client({connectionString:normalizePrismaConnectionString(url),connectionTimeoutMillis:15000});
   try{await client.connect();await h.prepareKontorSchema({client,data,tables});}finally{await client.end();}
  }
  return data;
 }
 for(const url of new Set(connections(domain))) {
  const client=new pg.Client({connectionString:normalizePrismaConnectionString(url),connectionTimeoutMillis:15000});
  try{await client.connect();await h.prepareAppSchema({client,data});}finally{await client.end();}
 }
 return data;
}
export async function ensureAppDatabaseRuntime(image:FirstPartyExecutionImage,key:string,manifest:ModuleManifestSummary|null,force=false) {
 assertFirstPartyExecutionImage(image);const appRoot=image.packageRoot;
 if(image.moduleKey!==key||image.version!==manifest?.version)throw new Error('APP_DATABASE_PACKAGE_CHANGED');
 const declaration=manifest?.metadata?.database;
 if(!declaration||declaration.mode==='none')return;
 if(manifest?.key!==key)throw new Error('APP_DATABASE_DECLARATION_INVALID');
 const domain=moduleDatabaseDomain(key,manifest);if(!domain)return;
 if(domain==='ressort')checkRessortDelegates(declaration.delegates);
 if(domain==='gourmet') {
  const {client,hash}=await gourmetRuntime(appRoot,manifest,false);
  const cached=loaded.get(key);
  if(!force&&cached&&cached.hash===hash&&cached.image.treeSha256===image.treeSha256&&cached.image.packageRoot===image.packageRoot)return;
  await registerAppDatabaseClient(domain,client.PrismaClient,client.Prisma.dmmf.datamodel.models,client.Prisma);
  loaded.set(key,{hash,domain,image});return;
 }
 if(domain==='hub'&&existsSync(path.join(appRoot,'APP-DATABASE.json'))) {
  if(!isHubDatabase(manifest))throw new Error('APP_DATABASE_DECLARATION_INVALID');
  const hub=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/hub-addon-database.mjs')).href);
  const data=await hub.readHubAddonDatabase(appRoot);
  if(data.prismaVersion!==Prisma.prismaVersion.client)throw new Error('APP_DATABASE_CORE_VERSION_MISMATCH');
  const cached=loaded.get(key);
  if(!force&&cached&&cached.hash===data.modelsSha256&&cached.image.treeSha256===image.treeSha256&&cached.image.packageRoot===image.packageRoot)return;
  const client=await hub.loadHubAddonClient(appRoot,data);
  await registerAppDatabaseClient(domain,client.PrismaClient,client.Prisma.dmmf.datamodel.models,client.Prisma);
  loaded.set(key,{hash:data.modelsSha256,domain,image});return;
 }
 if(!existsSync(path.join(appRoot,'APP-DATABASE.json'))) {
  // App-owned declarative migrations are fingerprinted and validated before
  // any connection is opened. No privileged client is passed to app code.
  if(!declaration.schemaUpgrade)return;
  if(dataDomainForModule(key)!==domain)throw new Error('APP_DATABASE_DOMAIN_DENIED');
  const contract=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-schema-contract.mjs')).href);
  const upgrade=await import(pathToFileURL(path.join(backendRoot,'scripts/apps/app-schema-upgrade.mjs')).href);
  const migration=await contract.readAppSchemaUpgrade(appRoot,key,declaration);
  for(const url of [...new Set(connections(domain))].reverse()) {
   const maintenance=contract.appSchemaUpgradeConnection(url,env.DATABASE_URL,domain);
   const client=new pg.Client({connectionString:normalizePrismaConnectionString(maintenance),connectionTimeoutMillis:15000});
   let phase='database-connect';
   try {
    await client.connect();phase='schema-upgrade';
    const result=await upgrade.upgradeAppSchema(client,migration);
    console.info('[AppSchema] Datenbank-Erweiterung abgeschlossen',result);
   }catch(error) {
    if(error instanceof Error) {
     const value=error as Error&{diagnostic?:Record<string,unknown>};
     const databaseTarget=getActiveDatabaseRole()==='local'?'local':getDatabaseWriteOrder().find(target=>getDataDomainConnectionString(domain,target,getDatabaseTargetConnectionString(target))===url)||'configured';
     value.diagnostic={...value.diagnostic,databaseDomain:domain,databaseTarget,connectionPhase:phase,migrationId:migration.id};
    }
    throw error;
   }finally{await client.end();}
  }
  return;
 }
 const h=await helper(),data=await h.readAppDatabase(appRoot,key.slice(4).toUpperCase());
 if(dataDomainForModule(key)!==domain)throw new Error('APP_DATABASE_DOMAIN_DENIED');
 if(data.domain!==domain)throw new Error('APP_DATABASE_DOMAIN_DENIED');
 if(data.prismaVersion!==Prisma.prismaVersion.client)throw new Error('APP_DATABASE_CORE_VERSION_MISMATCH');
 // A prebuilt client does not make an occupied old schema current. Validate
 // and apply the owning App's additive plan before the cache or registration.
 const declaredUpgrade=key==='app.stueberlapp'
   ? await readDeclaredAppUpgrade(appRoot,key,declaration) : null;
 if(declaredUpgrade)await applyDeclaredAppUpgrade({migration:declaredUpgrade,moduleKey:key,domain,runtimeUrls:connections(domain),maintenanceUrl:env.DATABASE_URL});
 const cached=loaded.get(key);
 if(!force&&cached&&cached.hash===data.modelsSha256&&cached.image.treeSha256===image.treeSha256&&cached.image.packageRoot===image.packageRoot)return;
 const client=await h.loadAppClient(appRoot,data);
 await registerAppDatabaseClient(domain,client.PrismaClient,client.Prisma.dmmf.datamodel.models,client.Prisma);
 loaded.set(key,{hash:data.modelsSha256,domain,image});
}
export async function forgetAppDatabaseRuntime(key:string) {
 const value=loaded.get(key);loaded.delete(key);
 if(value?.domain)await registerAppDatabaseClient(value.domain,null,[]);
}
