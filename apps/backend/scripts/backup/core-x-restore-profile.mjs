import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createDecipheriv,createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readRestoreMaintenanceProfile} from './restore-host-runtime.mjs';
import {CORE_X_RESTORE_LAYOUT} from './core-x-restore-layout.mjs';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
async function record(file,optional=false){
  const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch(error=>{if(optional&&error.code==='ENOENT')return null;throw error;});if(!fd)return null;
  try{const before=await fd.stat();if(!before.isFile()||before.nlink!==1||before.size<2||before.size>1024*1024)fail('RESTORE_CORE_X_ROUTING_RECORD_UNSAFE');const bytes=await fd.readFile();const after=await fd.stat();if(before.size!==after.size||before.ctimeMs!==after.ctimeMs||before.mtimeMs!==after.mtimeMs)fail('RESTORE_CORE_X_ROUTING_RECORD_CHANGED');return JSON.parse(bytes.toString('utf8'));}finally{await fd.close();}
}
function decrypt(value,masterKey,aad){
  if(!value)return '';
  const parts=String(value).split('.');if(parts.length!==3)fail('RESTORE_CORE_X_ROUTING_INVALID');
  const key=createHash('sha256').update(masterKey).update(aad).digest(),decoder=createDecipheriv('aes-256-gcm',key,Buffer.from(parts[0],'base64url'));
  try{decoder.setAAD(Buffer.from(aad));decoder.setAuthTag(Buffer.from(parts[1],'base64url'));return Buffer.concat([decoder.update(Buffer.from(parts[2],'base64url')),decoder.final()]).toString('utf8');}finally{key.fill(0);}
}
function identity(value){
  let url;try{url=new URL(value);}catch{fail('RESTORE_CORE_X_ROUTING_INVALID');}
  if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='database'||(url.port&&url.port!=='5432')||url.hash)fail('RESTORE_CORE_X_DATABASE_TOPOLOGY_UNSUPPORTED');
  const database=decodeURIComponent(url.pathname.slice(1)),role=decodeURIComponent(url.username),schema=url.searchParams.get('schema')||'public';
  if(!/^[a-z][a-z0-9_]{0,62}$/.test(database)||role!==schema+'_user'||!url.password||!url.searchParams.has('schema')||!/^[a-z][a-z0-9_]{0,40}$/.test(schema))fail('RESTORE_CORE_X_ROUTING_INVALID');
  for(const [key]of url.searchParams)if(!['schema','sslmode','options'].includes(key)||url.searchParams.getAll(key).length!==1)fail('RESTORE_CORE_X_ROUTING_INVALID');
  if(url.searchParams.has('sslmode')&&!['disable','prefer','require','verify-ca','verify-full'].includes(url.searchParams.get('sslmode')))fail('RESTORE_CORE_X_ROUTING_INVALID');
  if(url.searchParams.has('options')&&!/^\s*-c\s+default_transaction_read_only=on\s*$/i.test(url.searchParams.get('options')))fail('RESTORE_CORE_X_ROUTING_INVALID');
  return {database,role,schema};
}
export function buildCoreXRestoreTargets({normalRecord,domainRecord,masterKey}){
  if(!normalRecord||normalRecord.version!==1||!domainRecord||domainRecord.version!==1||domainRecord.mode!=='isolated')fail('RESTORE_CORE_X_ROUTING_REQUIRED');
  const bindings=new Map();
  const add=(domain,target,value)=>{if(!value)return;if(!/^[a-z][a-z0-9_]{0,40}$/.test(domain)||!['normal','redundant','local'].includes(target))fail('RESTORE_CORE_X_ROUTING_INVALID');const found=identity(value);if(found.schema!==domain)fail('RESTORE_CORE_X_ROUTING_INVALID');const key=domain+':'+target,binding={domain,target,...found};if(bindings.has(key)&&canonical(bindings.get(key))!==canonical(binding))fail('RESTORE_CORE_X_ROUTING_CONFLICT');bindings.set(key,binding);};
  add('core','normal',decrypt(normalRecord.normalUrlEncrypted,masterKey,'bonni-core:database-routing:v1'));
  add('core','redundant',decrypt(normalRecord.redundantUrlEncrypted,masterKey,'bonni-core:database-routing:v1'));
  for(const [domain,targets]of Object.entries(domainRecord.connections||{})){
    if(!targets||typeof targets!=='object'||Array.isArray(targets)||Object.keys(targets).some(key=>!['normal','redundant','local'].includes(key)))fail('RESTORE_CORE_X_ROUTING_INVALID');
    for(const target of ['normal','redundant','local'])add(domain,target,decrypt(targets[target],masterKey,'bonni-core:data-domain-routing:v1'));
  }
  if(!bindings.has('core:normal')||bindings.size>384)fail('RESTORE_CORE_X_ROUTING_REQUIRED');
  const grouped=new Map();for(const {database,...binding}of bindings.values()){
    let target=grouped.get(database);if(!target){target={key:'db_'+createHash('sha256').update(database).digest('hex').slice(0,20),database,domains:[],bindings:[]};grouped.set(database,target);}
    if(!target.domains.includes(binding.domain))target.domains.push(binding.domain);target.bindings.push(binding);
  }
  return [...grouped.values()].sort((a,b)=>a.database.localeCompare(b.database)).map(item=>({...item,domains:item.domains.sort(),bindings:item.bindings.sort((a,b)=>(a.domain+':'+a.target).localeCompare(b.domain+':'+b.target))}));
}
export async function provisionCoreXRestoreProfile({context,masterKey,databasePassword,postgresMajor}){
  if(![16,18].includes(postgresMajor))fail('RESTORE_CORE_X_POSTGRES_MAJOR_UNSUPPORTED');
  if(context.expectedLayout!==CORE_X_RESTORE_LAYOUT||context.profileFile!=='/var/lib/bonni-restore/private/profile.json'||context.storageRoot!=='/target-bonni/product/storage')fail('RESTORE_CORE_X_PROFILE_CONTEXT_INVALID');
  const normalRecord=await record('/target-bonni/runtime/system/database-routing.json'),domainRecord=await record('/target-bonni/runtime/system/data-domain-routing.json');
  const targets=buildCoreXRestoreTargets({normalRecord,domainRecord,masterKey});
  const maintenance=new URL('postgresql://database:5432/postgres');maintenance.username='bonni_bootstrap';maintenance.password=databasePassword;
  const client=new pg.Client({connectionString:maintenance.href,connectionTimeoutMillis:10000,statement_timeout:10000});await client.connect();
  try{
    if(Math.floor(Number((await client.query('SHOW server_version_num')).rows[0].server_version_num)/10000)!==postgresMajor)fail('RESTORE_CORE_X_POSTGRES_MAJOR_UNSUPPORTED');
    for(const binary of ['pg_dump','pg_restore','psql']){
      const {stdout}=await promisify(execFile)('/usr/local/bin/'+binary,['--version'],{timeout:10000,maxBuffer:16384});
      if(!new RegExp('\\(PostgreSQL\\) '+postgresMajor+'(?:\\.|\\s|$)').test(stdout))fail('RESTORE_CORE_X_POSTGRES_CLIENT_UNSUPPORTED');
    }
    const databases=new Set((await client.query('SELECT datname FROM pg_database')).rows.map(row=>row.datname)),roles=new Set((await client.query('SELECT rolname FROM pg_roles')).rows.map(row=>row.rolname));
    if(targets.some(target=>!databases.has(target.database)||target.bindings.some(binding=>!roles.has(binding.role))))fail('RESTORE_CORE_X_DATABASE_BINDING_MISSING');
    if((await client.query("SELECT 1 FROM pg_stat_activity WHERE datname=ANY($1::text[]) AND backend_type='client backend' AND pid<>pg_backend_pid() LIMIT 1",[targets.map(target=>target.database)])).rows.length)fail('RESTORE_CORE_X_WRITERS_MUST_BE_STOPPED');
  }finally{await client.end();}
  const profile={schemaVersion:1,protocol:'bonni.restore-maintenance/v1',layout:CORE_X_RESTORE_LAYOUT,postgresMajor,maintenanceUrl:maintenance.href,
    tools:{pgDump:'/usr/local/bin/pg_dump',pgRestore:'/usr/local/bin/pg_restore',psql:'/usr/local/bin/psql'},runtimeUid:1000,runtimeGid:1000,routingMasterKey:masterKey,
    storageRoot:'/target-bonni/product/storage',configurationRoot:'/target-modules',runSystemRoot:'/target-bonni',backupRoot:'/target-bonni/product/storage/system/backups',targets};
  await fs.mkdir(path.dirname(context.profileFile),{recursive:true,mode:0o700});
  await fs.mkdir(context.controlRoot,{recursive:true,mode:0o700});
  for(const directory of [profile.storageRoot+'/system',profile.storageRoot+'/system/update-center']){
    await fs.mkdir(directory,{recursive:true,mode:0o700});const state=await fs.lstat(directory);
    if(!state.isDirectory()||state.isSymbolicLink()||![0,1000].includes(state.uid))fail('RESTORE_CORE_X_RUNTIME_DIRECTORY_UNSAFE');
    if(state.uid===0)await fs.chown(directory,1000,1000);
  }
  await fs.mkdir(profile.backupRoot,{recursive:true,mode:0o700});
  const backupState=await fs.lstat(profile.backupRoot);
  if(!backupState.isDirectory()||backupState.isSymbolicLink()||backupState.uid!==0)fail('RESTORE_CORE_X_BACKUP_ROOT_UNSAFE');
  await fs.chown(profile.backupRoot,0,1000);await fs.chmod(profile.backupRoot,0o750);
  const previous=await record(context.profileFile,true);
  if(previous){if(canonical(previous)!==canonical(profile))fail('RESTORE_CORE_X_PROFILE_REBIND_REQUIRED');await readRestoreMaintenanceProfile({...context,environment:{}});return{created:false};}
  const temporary=context.profileFile+'.'+randomUUID()+'.tmp';
  const fd=await fs.open(temporary,'wx',0o600);try{await fd.writeFile(JSON.stringify(profile,null,2)+'\n');await fd.sync();}finally{await fd.close();}
  try{await readRestoreMaintenanceProfile({...context,profileFile:temporary,environment:{}});await fs.link(temporary,context.profileFile);const directory=await fs.open(path.dirname(context.profileFile),'r');try{await directory.sync();}finally{await directory.close();}}finally{await fs.unlink(temporary);}
  return{created:true};
}
