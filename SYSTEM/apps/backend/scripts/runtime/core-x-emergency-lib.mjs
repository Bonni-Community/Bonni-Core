/** Managed Emergency: no production writers or administrative database secret. */
import pg from 'pg';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {encryptManagedRouting,decryptManagedRouting} from './core-x-candidate-cohort-lib.mjs';
import {provisionEmergencyAuthRole} from '../auth/emergency-auth-database.mjs';
export const EMERGENCY_SCHEMA='bonni.core-x-emergency-routing/v1';
export const EMERGENCY_FILE='runtime/system/core-x-emergency-routing.json';
const AAD='bonni-core:managed-emergency:v1',DOMAIN='bonni-core:data-domain-routing:v1',BASE='bonni-core:database-routing:v1';
const known=new Set(['core','people','organization','privacy','hocket','kontor','meet','stueberl','pos','hub','gourmet','capture','paypal','works','ressort']);
const fail=code=>{throw Object.assign(new Error(code),{code});},q=value=>'"'+String(value).replaceAll('"','""')+'"';
const hash=value=>createHash('sha256').update(value).digest('hex');
async function readJson(file,optional=false){
 let fd;try{fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);}catch(error){if(optional&&error.code==='ENOENT')return null;throw error;}
 try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size<2||s.size>1024*1024)fail('EMERGENCY_ROUTING_FILE_UNSAFE');return JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}
}
async function atomicJson(file,value,runtimeReadable=false){await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});const tmp=file+'.'+randomBytes(12).toString('hex')+'.tmp',fd=await fs.open(tmp,'wx',0o600);try{await fd.writeFile(JSON.stringify(value)+'\n');if(runtimeReadable){await fd.chown(-1,1000);await fd.chmod(0o640);}await fd.sync();}finally{await fd.close();}await fs.rename(tmp,file);}
function sourceConnections(record,masterKey){
 if(record?.version!==1||record.mode!=='isolated'||!record.connections)fail('EMERGENCY_SOURCE_ROUTING_UNSUPPORTED');const output=[];
 for(const [domain,targets]of Object.entries(record.connections)){
  if(!known.has(domain)||!targets.normal||!targets.redundant||Object.keys(targets).some(target=>!['normal','redundant','local'].includes(target)))fail('EMERGENCY_SOURCE_ROUTING_UNSUPPORTED');
  for(const [target,encrypted]of Object.entries(targets)){if(!encrypted)continue;const url=new URL(decryptManagedRouting(encrypted,masterKey,DOMAIN)),db=(domain==='pos'?'bonni_core_pos':'bonni_core')+(target==='redundant'?'_redundant':'');
   if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='database'||(url.port&&url.port!=='5432')||url.hash||decodeURIComponent(url.username)!==domain+'_user'||decodeURIComponent(url.pathname.slice(1))!==db||url.searchParams.get('schema')!==domain||!url.password)fail('EMERGENCY_SOURCE_ROUTING_UNSUPPORTED');
   for(const [key]of url.searchParams)if(!['schema','sslmode'].includes(key)||url.searchParams.getAll(key).length!==1)fail('EMERGENCY_SOURCE_ROUTING_UNSUPPORTED');
   output.push({domain,target,database:db,url});
  }
 }
 for(const domain of ['core','people','organization','privacy'])if(!output.some(item=>item.domain===domain))fail('EMERGENCY_SOURCE_ROUTING_UNSUPPORTED');return output;
}
function decodeRecord(record,masterKey){
 if(record?.schema!==EMERGENCY_SCHEMA||record.profile!=='core-x-managed/v1'||![16,18].includes(record.postgresMajor)||!Array.isArray(record.connections)||!record.connections.length||record.connections.length>45)fail('EMERGENCY_ROUTING_INVALID');
 const seen=new Set(),connections=record.connections.map(item=>{
  const url=new URL(decryptManagedRouting(item.encrypted,masterKey,AAD)),role=item.domain+'_emergency_reader',db=(item.domain==='pos'?'bonni_core_pos':'bonni_core')+(item.target==='redundant'?'_redundant':'');
  if(!known.has(item.domain)||!['normal','redundant','local'].includes(item.target)||seen.has(item.domain+':'+item.target)||!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='database'||(url.port&&url.port!=='5432')||url.hash||decodeURIComponent(url.username)!==role||decodeURIComponent(url.pathname.slice(1))!==db||url.searchParams.get('schema')!==item.domain||!url.password||[...url.searchParams.keys()].some(key=>!['schema','sslmode'].includes(key)))fail('EMERGENCY_ROUTING_INVALID');
  seen.add(item.domain+':'+item.target);return{...item,url,role,database:db};
 });
 for(const domain of new Set(connections.map(item=>item.domain)))if(!seen.has(domain+':normal')||!seen.has(domain+':redundant'))fail('EMERGENCY_ROUTING_INVALID');
 for(const domain of ['core','people','organization','privacy'])if(!seen.has(domain+':normal'))fail('EMERGENCY_ROUTING_INVALID');
 return{record,connections};
}
export async function assertEmergencyReaderPrivileges(client,{role,domain,postgresMajor}){
 const own=(await client.query(`SELECT current_user AS role,session_user AS session_role,r.*,current_setting('default_transaction_read_only') AS readonly,current_setting('server_version_num') AS version,
 EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS memberships,
 has_database_privilege(current_user,current_database(),'CREATE') AS db_create,has_database_privilege(current_user,current_database(),'CONNECT WITH GRANT OPTION') AS db_grant FROM pg_roles r WHERE rolname=current_user`)).rows[0];
 if(!own||own.role!==role||own.session_role!==role||!own.rolcanlogin||own.rolsuper||own.rolcreatedb||own.rolcreaterole||own.rolinherit||own.rolreplication||own.rolbypassrls||own.memberships||own.db_create||own.db_grant||own.readonly!=='on'||Math.floor(Number(own.version)/10000)!==postgresMajor)fail('EMERGENCY_READER_ROLE_UNSAFE');
 const unsafe=(await client.query(`SELECT
 EXISTS(SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS database_owner,
 EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND (n.nspowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR has_schema_privilege(current_user,n.oid,'CREATE') OR has_schema_privilege(current_user,n.oid,'USAGE WITH GRANT OPTION'))) AS schema_ddl,
 EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND (c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR c.relkind='S' AND has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE'))) AS relation_authority,
 EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND (p.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR (p.prosecdef OR p.provolatile='v') AND has_function_privilege(current_user,p.oid,'EXECUTE'))) AS function_authority,
 EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND t.typowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS type_owner`)).rows[0];
 if(!unsafe||Object.values(unsafe).some(Boolean))fail('EMERGENCY_READER_ROLE_UNSAFE');
 const tables=(await client.query(`SELECT n.nspname AS schema,c.relname AS name,
 has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES') AS writes,
 has_any_column_privilege(current_user,c.oid,'SELECT') AS readable,has_table_privilege(current_user,c.oid,'SELECT') AS full_read,
 EXISTS(SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee IN (0,(SELECT oid FROM pg_roles WHERE rolname=current_user)) AND a.is_grantable) OR EXISTS(SELECT 1 FROM pg_attribute att CROSS JOIN LATERAL aclexplode(att.attacl) a WHERE att.attrelid=c.oid AND a.grantee IN (0,(SELECT oid FROM pg_roles WHERE rolname=current_user)) AND a.is_grantable) AS grantable
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')`)).rows;
 if(!tables.some(item=>item.schema===domain)||tables.some(item=>item.writes||item.grantable||item.schema===domain&&!item.full_read||item.schema!==domain&&item.readable))fail('EMERGENCY_READER_PRIVILEGES_UNSAFE');
 return{role,domain,readOnly:true};
}
function connectFor(url,maintenanceUrl){const endpoint=new URL(maintenanceUrl||url);return new pg.Client({host:endpoint.hostname,port:Number(endpoint.port||5432),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),ssl:false,connectionTimeoutMillis:1500,statement_timeout:2000,application_name:'bonni-managed-emergency'});}
export async function provisionManagedEmergencyRouting({stateRoot,masterKey,maintenanceUrl,postgresMajor,verifyWritersStopped,connectionsFenced=false}){
 if(![16,18].includes(postgresMajor)||typeof verifyWritersStopped!=='function')fail('EMERGENCY_PROVISION_AUTHORITY_REQUIRED');
 await verifyWritersStopped();const file=path.join(stateRoot,EMERGENCY_FILE),pendingFile=file+'.pending',previous=await readJson(file,true),pending=await readJson(pendingFile,true),authority=pending||previous,prior=authority?decodeRecord(authority,masterKey):null;
 const sourceFile=path.join(stateRoot,'runtime/system/data-domain-routing.json'),sourceBytes=await fs.readFile(sourceFile),connections=sourceConnections(JSON.parse(sourceBytes.toString()),masterKey),passwords=new Map();
 if(prior)for(const item of prior.connections){const password=decodeURIComponent(item.url.password);if(passwords.has(item.domain)&&passwords.get(item.domain)!==password)fail('EMERGENCY_PROVISION_INTENT_CHANGED');passwords.set(item.domain,password);}
 const readers=[],maintenance=new URL(maintenanceUrl),createdRoles=new Set();
 for(const domain of new Set(connections.map(item=>item.domain)))if(!passwords.has(domain))passwords.set(domain,randomBytes(36).toString('base64url'));
 for(const item of connections){const url=new URL(item.url);url.username=item.domain+'_emergency_reader';url.password=passwords.get(item.domain);url.searchParams.set('sslmode','disable');readers.push({domain:item.domain,target:item.target,encrypted:encryptManagedRouting(url.href,masterKey,AAD)});}
 const core=connections.find(item=>item.domain==='core'&&item.target==='normal'),authUrl=authority?.authenticationEncrypted?new URL(decryptManagedRouting(authority.authenticationEncrypted,masterKey,AAD)):new URL(core.url);
 if(!authority?.authenticationEncrypted){authUrl.username='core_emergency_auth';authUrl.password=randomBytes(36).toString('base64url');}
 const planned={schema:EMERGENCY_SCHEMA,profile:'core-x-managed/v1',postgresMajor,connections:readers,authenticationEncrypted:encryptManagedRouting(authUrl.href,masterKey,AAD),updatedAt:new Date().toISOString()};
 if(prior&&prior.record.postgresMajor!==postgresMajor)fail('EMERGENCY_PROVISION_INTENT_CHANGED');
 // Persist new credentials before any cluster-global role can be committed.
 // A retry can recover a partially provisioned cohort without rotating roles.
 const journalConnections=[...(prior?.record.connections||[]).filter(old=>!readers.some(item=>item.domain===old.domain&&item.target===old.target)),...readers];
 await atomicJson(pendingFile,{...planned,connections:journalConnections});

 for(const database of new Set(connections.map(item=>item.database))){
  await verifyWritersStopped();const adminUrl=new URL(maintenance);adminUrl.pathname='/'+database;const client=connectFor(adminUrl);await client.connect();
  try{
   const identity=(await client.query('SELECT rolsuper,current_setting(\'server_version_num\') AS version FROM pg_roles WHERE rolname=current_user')).rows[0];if(!identity?.rolsuper||Math.floor(Number(identity.version)/10000)!==postgresMajor)fail('EMERGENCY_PROVISION_AUTHORITY_REQUIRED');
   await client.query('BEGIN');
   for(const domain of new Set(connections.filter(item=>item.database===database).map(item=>item.domain))){
    const role=domain+'_emergency_reader',existing=(await client.query("SELECT *,shobj_description(oid,'pg_authid') AS marker FROM pg_roles WHERE rolname=$1",[role])).rows[0];
    if(existing&&(existing.marker!==EMERGENCY_SCHEMA||!prior&&!createdRoles.has(role)||existing.rolsuper||existing.rolinherit||existing.rolcreatedb||existing.rolcreaterole||existing.rolreplication||existing.rolbypassrls||!existing.rolcanlogin))fail('EMERGENCY_READER_ROLE_UNSAFE');
    if(!existing){const sql=(await client.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) AS sql",[role,passwords.get(domain)])).rows[0].sql;await client.query(sql);await client.query(`COMMENT ON ROLE ${q(role)} IS '${EMERGENCY_SCHEMA}'`);createdRoles.add(role);}
    await client.query(`ALTER ROLE ${q(role)} SET default_transaction_read_only=on`);
    await client.query(`GRANT CONNECT ON DATABASE ${q(database)} TO ${q(role)}`);await client.query(`GRANT USAGE ON SCHEMA ${q(domain)} TO ${q(role)}`);await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${q(domain)} TO ${q(role)}`);
    await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${q(domain+'_owner')} IN SCHEMA ${q(domain)} GRANT SELECT ON TABLES TO ${q(role)}`);
    await client.query(`ALTER ROLE ${q(role)} IN DATABASE ${q(database)} SET search_path TO ${q(domain)}`);
   }
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}finally{await client.end();}
 }
 for(const item of decodeRecord(planned,masterKey).connections){
  const admin=new URL(maintenance);admin.pathname='/'+item.database;const client=connectionsFenced?connectFor(admin):connectFor(item.url,maintenanceUrl);await client.connect();
  try{if(connectionsFenced){await client.query(`SET SESSION AUTHORIZATION ${q(item.role)}`);await client.query('SET default_transaction_read_only=on');}await assertEmergencyReaderPrivileges(client,{role:item.role,domain:item.domain,postgresMajor});}
  finally{if(connectionsFenced){await client.query('SET SESSION AUTHORIZATION DEFAULT');await client.query('SET default_transaction_read_only=off');}await client.end();}
 }
 const authAdmin=new URL(maintenance);authAdmin.pathname='/'+core.database;const authClient=connectFor(authAdmin);await authClient.connect();try{await provisionEmergencyAuthRole({client:authClient,authoritativeUrl:core.url.href,authenticationUrl:authUrl.href});}finally{await authClient.end();}
 await verifyWritersStopped();if(hash(await fs.readFile(sourceFile))!==hash(sourceBytes))fail('EMERGENCY_SOURCE_ROUTING_CHANGED');
 await atomicJson(file,planned,true);return{ready:true,domains:passwords.size};
}
export async function inspectManagedEmergencyRouting({record,masterKey,connect}){
 const decoded=decodeRecord(record,masterKey);await Promise.all(decoded.connections.map(async item=>{
  const client=connect?connect(item.url):connectFor(item.url);client.on?.('error',()=>{});
  try{await client.connect();await assertEmergencyReaderPrivileges(client,{role:item.role,domain:item.domain,postgresMajor:record.postgresMajor});}finally{await client.end().catch(()=>{});}
 }));return{ready:true,domains:new Set(decoded.connections.map(item=>item.domain)).size};
}
export async function prepareManagedEmergency({sourceRoot='/source-bonni',stateRoot='/var/lib/bonni',masterKey,environment=process.env}){
 if(path.resolve(sourceRoot)===path.resolve(stateRoot)||path.resolve(stateRoot).startsWith(path.resolve(sourceRoot)+path.sep))fail('EMERGENCY_STATE_OVERLAP');
 const source=await fs.lstat(sourceRoot);if(!source.isDirectory()||source.isSymbolicLink()||await fs.realpath(sourceRoot)!==path.resolve(sourceRoot))fail('EMERGENCY_SOURCE_UNSAFE');
 const target=await fs.lstat(stateRoot);if(!target.isDirectory()||target.isSymbolicLink()||await fs.realpath(stateRoot)!==path.resolve(stateRoot))fail('EMERGENCY_STATE_UNSAFE');
 const {record,connections}=decodeRecord(await readJson(path.join(sourceRoot,EMERGENCY_FILE)),masterKey);
 const current=sourceConnections(await readJson(path.join(sourceRoot,'runtime/system/data-domain-routing.json')),masterKey);
 if(connections.length!==current.length||current.some(item=>!connections.some(reader=>reader.domain===item.domain&&reader.target===item.target&&reader.database===item.database)))fail('EMERGENCY_SOURCE_ROUTING_CHANGED');
 for(const name of ['runtime/system','logs','product','install']){let dir=path.resolve(stateRoot);for(const component of name.split('/')){dir=path.join(dir,component);await fs.mkdir(dir,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});const stat=await fs.lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||await fs.realpath(dir)!==path.resolve(dir))fail('EMERGENCY_STATE_UNSAFE');}}
 const domain={version:1,mode:'isolated',connections:{},updatedAt:new Date().toISOString()};
 for(const item of connections)(domain.connections[item.domain]||={})[item.target]=encryptManagedRouting(item.url.href,masterKey,DOMAIN);
 const normal=connections.find(item=>item.domain==='core'&&item.target==='normal').url.href,redundant=connections.find(item=>item.domain==='core'&&item.target==='redundant').url.href;
 // Emergency uses one read authority. It never schedules mirror propagation.
 const base={version:1,mode:'normal',jsonEmergencyEnabled:false,normalUrlEncrypted:encryptManagedRouting(normal,masterKey,BASE),redundantUrlEncrypted:encryptManagedRouting(redundant,masterKey,BASE),updatedAt:new Date().toISOString(),lastFullSync:null};
 await atomicJson(path.join(stateRoot,'runtime/system/data-domain-routing.json'),domain);await atomicJson(path.join(stateRoot,'runtime/system/database-routing.json'),base);await atomicJson(path.join(stateRoot,EMERGENCY_FILE),record);
 const auth=decryptManagedRouting(record.authenticationEncrypted,masterKey,AAD),authUrl=new URL(auth),normalUrl=new URL(normal);
 if(authUrl.hostname!==normalUrl.hostname||authUrl.port!==normalUrl.port||authUrl.pathname!==normalUrl.pathname||decodeURIComponent(authUrl.username)!=='core_emergency_auth'||authUrl.searchParams.get('schema')!=='core'||!authUrl.password||[...authUrl.searchParams.keys()].some(key=>!['schema','sslmode'].includes(key)))fail('EMERGENCY_AUTH_ROUTING_INVALID');
 const authFile=path.join(stateRoot,'runtime/system/emergency-auth-url');await fs.writeFile(authFile,auth+'\n',{mode:0o600});
 for(const name of ['BONNI_EMERGENCY_AUTH_DATABASE_URL','POS_DATABASE_URL','POS_REDUNDANT_DATABASE_URL','BONNI_DATABASE_ADMIN_URL','BONNI_BOOTSTRAP_ADMIN_PASSWORD'])if(environment[name]!==undefined)fail('EMERGENCY_WRITE_CREDENTIAL_OVERRIDE');
 Object.assign(environment,{MASTER_KEY:masterKey,SYSTEM_SLOT_ROLE:'emergency',SYSTEM_SLOT_NAME:'backend-emergency',SYSTEM_RUNTIME_SOURCE:'json',SYSTEM_UPDATE_PROBE_MODE:'false',DATABASE_URL:normal,SERVER_DATABASE_URL:normal,LOCAL_DATABASE_URL:normal,BONNI_PRODUCT_ROOT:path.join(stateRoot,'product'),BONNI_STORAGE_ROOT:path.join(sourceRoot,'product/storage'),BONNI_RUNTIME_STATE_ROOT:path.join(stateRoot,'runtime'),RUN_SYSTEM_ROOT:path.join(stateRoot,'runtime'),BONNI_LOG_ROOT:path.join(stateRoot,'logs'),BONNI_RUN_INSTALL_ROOT:path.join(stateRoot,'install'),BONNI_LICENSE_ROOT:path.join(sourceRoot,'licenses'),RUNCONTAINER_ROOT:path.join(sourceRoot,'runtime/system'),BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE:authFile});
 return{readerDomains:new Set(connections.map(item=>item.domain)).size};
}
export async function getManagedEmergencyReadiness(environment=process.env){
 if(environment.BONNI_UPDATE_DEPLOYMENT_PROFILE!=='core-x-managed/v1'||environment.SYSTEM_SLOT_ROLE!=='emergency')return null;
 try{return await inspectManagedEmergencyRouting({record:await readJson(path.join(environment.BONNI_RUNTIME_STATE_ROOT,'system/core-x-emergency-routing.json')),masterKey:environment.MASTER_KEY});}
 catch(error){const unavailable=['ECONNREFUSED','ETIMEDOUT','ENOTFOUND','ECONNRESET','57P03','57P01'].includes(error.code);return{ready:false,securityDenied:!unavailable,code:unavailable?'EMERGENCY_DATABASE_UNAVAILABLE':'EMERGENCY_READER_NOT_SAFE'};}
}

/** Initial maintenance uses the same cluster advisory lease as cohort restore. */
export async function provisionInitialManagedEmergency({context,postgresMajor,verifyWritersStopped}){
 if(![16,18].includes(postgresMajor)||typeof verifyWritersStopped!=='function')fail('EMERGENCY_PROVISION_AUTHORITY_REQUIRED');
 await verifyWritersStopped();
 const {readRestoreMaintenanceProfile}=await import('../backup/restore-host-runtime.mjs');
 const authority=await readRestoreMaintenanceProfile(context),profiles=Object.values(authority.maintenanceProfiles);
 if(profiles.length!==1||authority.profile.layout!=='core-x-managed/v1')fail('EMERGENCY_PROVISION_TOPOLOGY_UNSUPPORTED');
 const maintenanceUrl=profiles[0].maintenanceUrl,client=connectFor(new URL(maintenanceUrl));await client.connect();
 const journalFile=path.join(context.controlRoot,'initial-emergency-provision.json');let locked=false,journal,journalBound=false;
 try{
  const lockedRow=(await client.query('SELECT pg_try_advisory_lock(1826745121,172081) AS locked')).rows[0];if(!lockedRow.locked)fail('EMERGENCY_PROVISION_BUSY');locked=true;
  const identity=(await client.query("SELECT system_identifier::text AS cluster_id,current_setting('server_version_num') AS version,pg_is_in_recovery() AS recovery FROM pg_control_system()")).rows[0];
  if(identity.recovery||Math.floor(Number(identity.version)/10000)!==postgresMajor)fail('EMERGENCY_PROVISION_AUTHORITY_REQUIRED');
  const names=authority.profile.targets.map(item=>item.database).sort(),previous=await readJson(journalFile,true);journal=previous;
  if(journal&&(journal.schema!=='bonni.initial-emergency-provision/v1'||journal.clusterId!==identity.cluster_id||journal.postgresMajor!==postgresMajor||!Array.isArray(journal.targets)||journal.targets.some(item=>!Number.isSafeInteger(item.oid)||!Number.isInteger(item.limit)||item.limit< -1||item.limit>2147483647)||JSON.stringify(journal.targets.map(item=>item.database).sort())!==JSON.stringify(names)))fail('EMERGENCY_PROVISION_JOURNAL_CHANGED');
  if(!journal||journal.state==='completed'){
   const rows=(await client.query('SELECT datname AS database,oid::int AS oid,datconnlimit AS limit,datallowconn AS allowed FROM pg_database WHERE datname=ANY($1::text[])',[names])).rows;
   if(rows.length!==names.length||rows.some(item=>!item.allowed))fail('EMERGENCY_PROVISION_DATABASE_UNAVAILABLE');
   journal={schema:'bonni.initial-emergency-provision/v1',state:'prepared',clusterId:identity.cluster_id,postgresMajor,targets:rows};await atomicJson(journalFile,journal);
  }
  journalBound=true;await verifyWritersStopped();
  for(const target of journal.targets){const actual=(await client.query('SELECT oid::int AS oid FROM pg_database WHERE datname=$1',[target.database])).rows[0];if(actual?.oid!==target.oid)fail('EMERGENCY_PROVISION_DATABASE_CHANGED');await client.query(`ALTER DATABASE ${q(target.database)} CONNECTION LIMIT 0`);}
  await client.query('SELECT pg_terminate_backend(pid,1000) FROM pg_stat_activity WHERE datname=ANY($1::text[]) AND pid<>pg_backend_pid()',[names]);
  if((await client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=ANY($1::text[]) AND pid<>pg_backend_pid()',[names])).rows[0].count)fail('EMERGENCY_PROVISION_WRITERS_REMAIN');
  await provisionManagedEmergencyRouting({stateRoot:authority.roots.runSystemRoot,masterKey:context.environment?.MASTER_KEY,maintenanceUrl,postgresMajor,verifyWritersStopped,connectionsFenced:true});
  await verifyWritersStopped();journal.state='verified';await atomicJson(journalFile,journal);
  for(const target of journal.targets)await client.query(`ALTER DATABASE ${q(target.database)} CONNECTION LIMIT ${Number(target.limit)}`);
  journal.state='completed';await atomicJson(journalFile,journal);return{ready:true,postgresMajor};
 }catch(error){if(journalBound&&journal&&journal.state!=='completed'){for(const target of journal.targets)await client.query(`ALTER DATABASE ${q(target.database)} CONNECTION LIMIT 0`).catch(()=>{});journal.state='failed';await atomicJson(journalFile,journal).catch(()=>{});}throw error;}
 finally{if(locked)await client.query('SELECT pg_advisory_unlock(1826745121,172081)').catch(()=>{});await client.end();}
}
