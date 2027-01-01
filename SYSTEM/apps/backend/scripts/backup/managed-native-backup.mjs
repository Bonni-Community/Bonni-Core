/** Native pre-update backup, owned by a fresh authenticated stopped-writer job. */
import pg from 'pg';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readRestoreMaintenanceProfile,executeHostBackup} from './restore-host-runtime.mjs';
import {verifyBackup} from '../../src/system/update-runner/release-verifier.mjs';
export const MANAGED_BACKUP_PROTOCOL='bonni.core-x-native-backup/v1';
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const fail=code=>{throw Object.assign(new Error(code),{code});},hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function read(file,optional=false){const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch(error=>{if(optional&&error.code==='ENOENT')return null;throw error;});if(!fd)return null;try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size<2||s.size>16*1024*1024)fail('MANAGED_BACKUP_RECORD_UNSAFE');return JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}}
async function writeExclusive(file,value){await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});const fd=await fs.open(file,'wx',0o600);try{await fd.writeFile(JSON.stringify(value)+'\n');await fd.sync();}finally{await fd.close();}}
function validate(payload){
 if(!payload||payload.protocol!==MANAGED_BACKUP_PROTOCOL||Object.keys(payload).some(key=>!['protocol','backupId','reason','currentVersion','previousVersion','moduleVersions'].includes(key))||!/^backup-[A-Za-z0-9._-]{4,120}$/.test(payload.backupId||'')||typeof payload.reason!=='string'||!payload.reason||payload.reason.length>512||/[\0\r\n]/.test(payload.reason)||!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(payload.currentVersion||''))fail('MANAGED_BACKUP_PAYLOAD_INVALID');
 if(payload.previousVersion!==undefined&&(!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(payload.previousVersion)||!Array.isArray(payload.moduleVersions)))fail('MANAGED_BACKUP_ROLLBACK_PROOF_REQUIRED');
 if(payload.moduleVersions!==undefined&&!Array.isArray(payload.moduleVersions))fail('MANAGED_BACKUP_ROLLBACK_PROOF_REQUIRED');return payload;
}
async function modules(authority,payload,programRoot,context){
 if(payload.previousVersion===undefined)return;
 const target=authority.profile.targets.find(item=>item.bindings.some(binding=>binding.domain==='core'&&binding.target==='normal'));if(!target)fail('MANAGED_BACKUP_CORE_AUTHORITY_REQUIRED');
 const config=authority.maintenanceProfiles[target.clusterKey||'default'],url=new URL(config.maintenanceUrl);url.pathname='/'+target.database;
 const client=new pg.Client({connectionString:url.href,connectionTimeoutMillis:3000});await client.connect();let rows;
 try{rows=(await client.query(`SELECT key,kind,name,version,status,"manifestJson","sourcePath","installPath","backendEntry" FROM core."InstalledModule" WHERE status::text=ANY($1::text[]) ORDER BY key`,[['INSTALLED','ENABLED','DISABLED','UPDATE_AVAILABLE','UPDATE_FAILED','ERROR']])).rows;}finally{await client.end();}
 if(rows.length===0){if(payload.moduleVersions.length)fail('MANAGED_BACKUP_MODULES_CHANGED');return;}
 // Only the confirmed signed helper's existing manifest/compatibility services
 // are loaded. They read packages; no application server or worker is started.
 const master=context.environment?.MASTER_KEY||authority.profile.routingMasterKey||process.env.MASTER_KEY;if(!master)fail('MANAGED_BACKUP_ROUTING_KEY_REQUIRED');process.env.MASTER_KEY=master;
 process.env.DATABASE_URL??='postgresql://bonni_no_fallback@database:5432/bonni_core?schema=core';
 process.env.BONNI_MODULE_PACKAGE_ROOT=authority.roots.configurationRoot;
 const {listModuleManifests}=await import(pathToFileURL(path.join(programRoot,'apps/backend/dist/platform/module-manager/manifests/index.js')).href);
 const {evaluateModuleCompatibility}=await import(pathToFileURL(path.join(programRoot,'apps/backend/dist/platform/module-manager/compatibility/index.js')).href);
 const manifests=await listModuleManifests({strict:true}),installed=rows.map(row=>({...row,kind:String(row.manifestJson?.kind||row.kind).toLowerCase().replaceAll('_','-').replace('add-on','addon').replace('plug-in','plugin'),installed:true,enabled:row.status==='ENABLED',manifest:row.manifestJson}));
 const actual=installed.map(item=>{
  const manifest=manifests.find(value=>value.key===item.key);
  if(!manifest||manifest.version!==item.version||!evaluateModuleCompatibility(manifest,{coreVersion:payload.previousVersion,installedModules:installed,manifests,requireDependenciesEnabled:item.enabled}).ok)fail('MANAGED_BACKUP_MODULES_INCOMPATIBLE');
  const runtime=!item.enabled?'disabled':manifest.backend?.entry||item.backendEntry?'backend':manifest.frontend?'frontend-only':null;
  if(!runtime)fail('MANAGED_BACKUP_MODULE_RUNTIME_UNSUPPORTED');return{key:item.key,version:item.version,enabled:item.enabled,runtime};
 }).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
 if(canonical(actual)!==canonical(payload.moduleVersions))fail('MANAGED_BACKUP_MODULES_CHANGED');
}
export async function createManagedNativeBackup({context,payload,programRoot,verifyWritersStopped,ports={}}){
 validate(payload);await verifyWritersStopped();const authority=await(ports.authority||readRestoreMaintenanceProfile)(context);
 if(authority.profile.layout!=='core-x-managed/v1'||authority.coreVersion!==payload.currentVersion)fail('MANAGED_BACKUP_AUTHORITY_MISMATCH');
 if(![16,18].includes(authority.profile.postgresMajor))fail('MANAGED_BACKUP_POSTGRES_MAJOR_UNSUPPORTED');
 for(const config of Object.values(authority.maintenanceProfiles)){const client=new pg.Client({connectionString:config.maintenanceUrl,connectionTimeoutMillis:3000});await client.connect();try{if(Math.floor(Number((await client.query('SHOW server_version_num')).rows[0].server_version_num)/10000)!==authority.profile.postgresMajor)fail('MANAGED_BACKUP_POSTGRES_MAJOR_MISMATCH');}finally{await client.end();}}
 const ownerFile=path.join(context.controlRoot,'native-backup-owners',payload.backupId+'.json'),owned={protocol:MANAGED_BACKUP_PROTOCOL,...payload,profileHash:authority.profileSha256};
 const previous=await read(ownerFile,true);if(previous&&canonical(previous)!==canonical(owned))fail('MANAGED_BACKUP_RESERVATION_CHANGED');
 await(ports.modules||modules)(authority,payload,programRoot,context);
 const backupRoot=path.join(authority.backupRoot,payload.backupId),existing=await read(path.join(backupRoot,'manifest.json'),true);
 if(!previous&&existing)fail('MANAGED_BACKUP_UNOWNED_ARCHIVE');
 const roots=[...new Set([context.requestRoot,path.join(context.storageRoot,'system')].filter(Boolean))];
 const active=await read(path.join(context.controlRoot,'backup-operation.json'),true);
 if(active&&(active.request?.backupId!==payload.backupId||active.request?.reason!==payload.reason||active.request?.profileSha256!==authority.profileSha256))fail('MANAGED_BACKUP_OPERATION_CONFLICT');
 const found=[];for(const root of roots){const request=await read(path.join(root,'backup-request.json'),true);if(request)found.push({root,request});}
 if(found.length>1||found.some(item=>item.request.backupId!==payload.backupId||item.request.reason!==payload.reason||item.request.profileSha256!==authority.profileSha256))fail('MANAGED_BACKUP_OPERATION_CONFLICT');
 if(!previous&&(active||found.length))fail('MANAGED_BACKUP_UNOWNED_OPERATION');
 if(!previous)await writeExclusive(ownerFile,owned);
 if(!existing||active||found.length){
  if(!found.length&&!active)await writeExclusive(path.join(context.requestRoot||path.join(context.storageRoot,'system'),'backup-request.json'),{schemaVersion:1,status:'pending-backup',backupId:payload.backupId,reason:payload.reason,profileSha256:authority.profileSha256,controlOperationId:randomUUID()});
  const result=await(ports.execute||executeHostBackup)(context,{verifyWritersStopped});if(result.processed!==true||result.backupId!==payload.backupId)fail('MANAGED_BACKUP_COMPLETION_REQUIRED');
 }
 await verifyWritersStopped();await(ports.modules||modules)(authority,payload,programRoot,context);
 const checked=await verifyBackup({storageRoot:context.storageRoot,backupId:payload.backupId}),bytes=await fs.readFile(path.join(checked.backupRoot,'manifest.json')),manifest=JSON.parse(bytes.toString());
 if(manifest.id!==payload.backupId||manifest.reason!==payload.reason||manifest.coreVersion!==payload.currentVersion||manifest.capture?.profileSha256!==authority.profileSha256||manifest.restoreTopology?.profileSha256!==authority.profileSha256||!Array.isArray(manifest.restoreTopology.physicalDatabases)||manifest.restoreTopology.physicalDatabases.length!==authority.profile.targets.length)fail('MANAGED_BACKUP_NATIVE_COHORT_REQUIRED');
 return{protocol:MANAGED_BACKUP_PROTOCOL,ok:true,backupId:payload.backupId,reason:payload.reason,currentVersion:payload.currentVersion,profileHash:authority.profileSha256,manifestHash:hash(bytes)};
}
