/** Fixed managed Core-x candidate data. The source cluster/files are read-only. */
import pg from 'pg';
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {verifyBackup} from '../../src/system/update-runner/release-verifier.mjs';

export const MANAGED_CANDIDATE_SCHEMA='bonni.core-x-candidate-cohort/v1';
export const MANAGED_CANDIDATE_RECEIPT='runtime/system/core-x-candidate-cohort.json';
export const MANAGED_CANDIDATE_ROOTS=Object.freeze({sourceBonni:'/source-bonni',sourceModules:'/source-modules',candidateBonni:'/candidate-bonni',candidateModules:'/candidate-modules'});
const domains=['core','people','organization','privacy','hocket','kontor','meet','stueberl','pos','hub','gourmet','capture','paypal','works','ressort'];
const HASH=/^[a-f0-9]{64}$/,KEY=/^[a-z][a-z0-9_-]{0,62}$/,AAD_DOMAIN='bonni-core:data-domain-routing:v1',AAD_BASE='bonni-core:database-routing:v1';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const hash=value=>createHash('sha256').update(value).digest('hex');
const q=value=>'"'+String(value).replaceAll('"','""')+'"';
const literal=value=>"'"+String(value).replaceAll("'","''")+"'";
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
function cipherKey(master,aad){
 if(typeof master!=='string'||master.length<32||/[\0\r\n]/.test(master))fail('CORE_X_CANDIDATE_MASTER_INVALID');
 return createHash('sha256').update(master).update(aad).digest();
}
export function decryptManagedRouting(value,master,aad){
 try{
  if(typeof value!=='string'||value.length>16384)throw Error();
  const pieces=value.split('.');if(pieces.length!==3||pieces.some(part=>!part||!/^[A-Za-z0-9_-]+$/.test(part)))throw Error();
  const [iv,tag,data]=pieces.map(part=>Buffer.from(part,'base64url'));if(iv.length!==12||tag.length!==16)throw Error();
  const decipher=createDecipheriv('aes-256-gcm',cipherKey(master,aad),iv);decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
 }catch{fail('CORE_X_CANDIDATE_ROUTING_UNREADABLE');}
}
export function encryptManagedRouting(value,master,aad){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',cipherKey(master,aad),iv);cipher.setAAD(Buffer.from(aad));
 const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return[iv,cipher.getAuthTag(),data].map(part=>part.toString('base64url')).join('.');
}
function connection(raw,domain,target){
 let url;try{url=new URL(raw);}catch{fail('CORE_X_CANDIDATE_SOURCE_ROUTING_UNSUPPORTED');}
 const database=decodeURIComponent(url.pathname.slice(1)),expected=domain==='pos'?'bonni_core_pos':'bonni_core';
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='database'||(url.port&&url.port!=='5432')||url.hash||decodeURIComponent(url.username)!==domain+'_user'||!url.password
  ||url.searchParams.get('schema')!==domain||database!==(target==='redundant'?expected+'_redundant':expected))fail('CORE_X_CANDIDATE_SOURCE_ROUTING_UNSUPPORTED');
 for(const [key]of url.searchParams)if(!['schema','sslmode'].includes(key)||url.searchParams.getAll(key).length!==1)fail('CORE_X_CANDIDATE_SOURCE_ROUTING_UNSUPPORTED');
 if(url.searchParams.has('sslmode')&&!['disable','prefer'].includes(url.searchParams.get('sslmode')))fail('CORE_X_CANDIDATE_SOURCE_ROUTING_UNSUPPORTED');
 return{url,database,domain,target,role:domain+'_user',schema:domain};
}
/** Only the default managed database family is admitted. No automatic adoption. */
export function planManagedCandidateCohort({manifest,domainRouting,baseRouting,masterKey}){
 if(!manifest||manifest.status!=='completed'||!/^backup-[A-Za-z0-9._-]{4,120}$/.test(manifest.id||'')||!Array.isArray(manifest.files)
  ||!manifest.capture||!HASH.test(manifest.capture.planHash||'')||!HASH.test(manifest.capture.profileSha256||''))fail('CORE_X_CANDIDATE_FULL_COHORT_REQUIRED');
 const topology=manifest.restoreTopology;
 if(!topology||topology.schemaVersion!==1||topology.profileSha256!==manifest.capture.profileSha256||!Array.isArray(topology.physicalDatabases)||![2,4].includes(topology.physicalDatabases.length))fail('CORE_X_CANDIDATE_FULL_COHORT_REQUIRED');
 if(domainRouting?.version!==1||domainRouting.mode!=='isolated'||!domainRouting.connections||typeof domainRouting.connections!=='object'||Array.isArray(domainRouting.connections)
  ||baseRouting?.version!==1||!['normal','redundant','both'].includes(baseRouting.mode))fail('CORE_X_CANDIDATE_ROUTING_UNSUPPORTED');
 const connections=[];
 for(const [domain,targets]of Object.entries(domainRouting.connections)){
  if(!domains.includes(domain)||!targets||typeof targets!=='object'||Array.isArray(targets)||Object.keys(targets).some(target=>!['normal','redundant','local'].includes(target))||!targets.normal||!targets.redundant)fail('CORE_X_CANDIDATE_ROUTING_UNSUPPORTED');
  for(const [target,encrypted]of Object.entries(targets))if(encrypted)connections.push(connection(decryptManagedRouting(encrypted,masterKey,AAD_DOMAIN),domain,target));
 }
 for(const domain of ['core','people','organization','privacy'])if(!connections.some(item=>item.domain===domain))fail('CORE_X_CANDIDATE_ROUTING_UNSUPPORTED');
 for(const target of ['normal','redundant']){
  const base=connection(decryptManagedRouting(baseRouting[target+'UrlEncrypted'],masterKey,AAD_BASE),'core',target),domain=connections.find(item=>item.domain==='core'&&item.target===target);
  if(canonical([...base.url.searchParams].sort())!==canonical([...domain.url.searchParams].sort())||decodeURIComponent(base.url.password)!==decodeURIComponent(domain.url.password))fail('CORE_X_CANDIDATE_ROUTING_MISMATCH');
 }
 const databases=new Set(),keys=new Set(),bindings=new Set(),clusters=new Set();
 for(const physical of topology.physicalDatabases){
  if(!physical||!KEY.test(physical.key||'')||keys.has(physical.key)||databases.has(physical.database)||!['bonni_core','bonni_core_redundant','bonni_core_pos','bonni_core_pos_redundant'].includes(physical.database)
   ||!Array.isArray(physical.domains)||!physical.domains.length||new Set(physical.domains).size!==physical.domains.length||physical.domains.some(domain=>!domains.includes(domain))
   ||!Array.isArray(physical.bindings)||!physical.bindings.length||physical.dumpPath!=='database/physical/'+physical.key+'.dump'||!HASH.test(physical.dumpSha256||'')||!Number.isSafeInteger(physical.dumpSizeBytes)||physical.dumpSizeBytes<1||!/^\d+$/.test(physical.sourceClusterId||''))fail('CORE_X_CANDIDATE_TOPOLOGY_UNSUPPORTED');
  const file=manifest.files.find(item=>item.path===physical.dumpPath);
  if(!file||file.sha256!==physical.dumpSha256||file.sizeBytes!==physical.dumpSizeBytes)fail('CORE_X_CANDIDATE_DUMP_BINDING_INVALID');
  for(const binding of physical.bindings){const key=binding.domain+':'+binding.target,expected=connections.find(item=>item.domain===binding.domain&&item.target===binding.target);
   if(bindings.has(key)||!expected||binding.schema!==expected.schema||binding.role!==expected.role||physical.database!==expected.database||!physical.domains.includes(binding.schema))fail('CORE_X_CANDIDATE_TOPOLOGY_UNSUPPORTED');bindings.add(key);}
  if(physical.domains.some(domain=>!physical.bindings.some(binding=>binding.schema===domain)))fail('CORE_X_CANDIDATE_TOPOLOGY_UNSUPPORTED');
  databases.add(physical.database);keys.add(physical.key);clusters.add(physical.sourceClusterId);
 }
 if(clusters.size!==1||bindings.size!==connections.length||connections.some(item=>!bindings.has(item.domain+':'+item.target)))fail('CORE_X_CANDIDATE_TOPOLOGY_UNSUPPORTED');
 if(topology.physicalDatabases.length!==(connections.some(item=>item.domain==='pos')?4:2))fail('CORE_X_CANDIDATE_TOPOLOGY_UNSUPPORTED');
 return{backupId:manifest.id,sourceClusterId:[...clusters][0],physicalDatabases:topology.physicalDatabases,connections,domains:[...new Set(connections.map(item=>item.domain))].sort(),baseMode:baseRouting.mode,jsonEmergencyEnabled:baseRouting.jsonEmergencyEnabled===true};
}
async function plainRoot(root){
 let current=path.parse(path.resolve(root)).root;
 for(const part of path.resolve(root).slice(current.length).split(path.sep).filter(Boolean)){current=path.join(current,part);const stat=await fs.lstat(current);if(stat.isSymbolicLink()||!stat.isDirectory())fail('CORE_X_CANDIDATE_ROOT_UNSAFE');}
}
async function readJson(file){
 const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size<2||stat.size>32*1024*1024)fail('CORE_X_CANDIDATE_FILE_UNSAFE');return JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
}
async function atomicJson(file,value){
 await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
 const temporary=file+'.'+randomBytes(12).toString('hex')+'.tmp',handle=await fs.open(temporary,'wx',0o600);
 try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}
 await fs.rename(temporary,file);
}
async function copyTree(source,target,relative='',excluded=new Set()){
 if(excluded.has(relative))return;
 const stat=await fs.lstat(source);
 if(stat.isSymbolicLink()||!stat.isDirectory()&&!stat.isFile()||stat.isFile()&&stat.nlink!==1)fail('CORE_X_CANDIDATE_SOURCE_UNSAFE');
 if(stat.isDirectory()){await fs.mkdir(target,{recursive:true,mode:0o700});for(const name of await fs.readdir(source))await copyTree(path.join(source,name),path.join(target,name),relative?relative+'/'+name:name,excluded);}
 else{await fs.copyFile(source,target,constants.COPYFILE_EXCL);await fs.chmod(target,(stat.mode&0o700)|0o600);}
}
export async function runCandidateTool(command,args,environment={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(command,args,{env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG'))),...environment},stdio:['ignore','pipe','pipe']});let output='',bytes=0;
  const timeout=setTimeout(()=>child.kill('SIGTERM'),180000);
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{bytes+=chunk.length;if(bytes>1024*1024)child.kill('SIGTERM');else output+=String(chunk);});
  child.once('error',()=>{clearTimeout(timeout);reject(new Error('CORE_X_CANDIDATE_TOOL_FAILED'));});
  child.once('close',code=>{clearTimeout(timeout);code===0&&bytes<=1024*1024?resolve(output):reject(new Error('CORE_X_CANDIDATE_TOOL_FAILED:'+path.basename(command)+':'+code+':'+[...new Set([...(output.match(/\b(?:DATA_DOMAIN_[A-Z_]+|DATABASE_[A-Z_]+|DOMAIN_SCHEMA_[A-Z_]+|CORE_[A-Z_]+|P[0-9]{4})\b/g)||[]),...['data loss','drop','permission denied','does not exist','non-interactive','Prisma schema','Error validating'].filter(text=>output.includes(text)).map(text=>text.toUpperCase().replaceAll(/[^A-Z]+/g,'_')),...(output.match(/(?:Error|ERROR):[^\r\n]{1,250}/g)||[]).filter(line=>!/[A-Za-z0-9_-]{24,}|:\/\//.test(line)).slice(-3)])].join(',')));});
 });
}
/** CLI fixes the authority; the port permits separate loopback PG16 fixtures. */
export function createCandidatePostgresPort({maintenanceUrl,tools,postgresMajor=16,runTool=runCandidateTool}){
 if(![16,18].includes(postgresMajor))fail('CORE_X_CANDIDATE_POSTGRES_MAJOR_UNSUPPORTED');
 const url=new URL(maintenanceUrl);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username||!url.password||url.pathname!=='/postgres'||url.hash)fail('CORE_X_CANDIDATE_DATABASE_INVALID');
 const environment=database=>({PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:database,PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'10'});
 async function connect(database='postgres'){
  const client=new pg.Client({host:url.hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database,ssl:false,connectionTimeoutMillis:10000});client.on('error',()=>{});await client.connect();return client;
 }
 return{
  async prepare(plan,backupRoot){
   for(const name of ['pgRestore','psql','pgDump'])if(!path.isAbsolute(tools[name]||'')||Number(/PostgreSQL\)?\s+(\d+)\./.exec(await runTool(tools[name],['--version'],environment('postgres')))?.[1])!==postgresMajor)fail('CORE_X_CANDIDATE_PG'+postgresMajor+'_REQUIRED');
   for(const physical of plan.physicalDatabases){const inventory=await runTool(tools.pgRestore,['--list',path.join(backupRoot,physical.dumpPath)],environment('postgres'));if(Number(/Dumped from database version: (\d+)\./.exec(inventory)?.[1])!==postgresMajor||Number(/Dumped by pg_dump version: (\d+)\./.exec(inventory)?.[1])!==postgresMajor)fail('CORE_X_CANDIDATE_SOURCE_PG'+postgresMajor+'_REQUIRED');}
   const client=await connect();
   try{
    const version=Number((await client.query('SHOW server_version_num')).rows[0].server_version_num),identity=(await client.query('SELECT system_identifier::text AS id,pg_is_in_recovery() AS recovery FROM pg_control_system()')).rows[0],role=(await client.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0];
    if(Math.floor(version/10000)!==postgresMajor)fail('CORE_X_CANDIDATE_PG'+postgresMajor+'_REQUIRED');
    if(!role?.rolsuper||identity.recovery||identity.id===plan.sourceClusterId)fail('CORE_X_CANDIDATE_CLUSTER_NOT_ISOLATED');
    const dbs=(await client.query("SELECT datname FROM pg_database WHERE datname NOT IN ('postgres','template0','template1')")).rows.map(row=>row.datname);
    if(dbs.some(name=>name!=='bonni_core')||(await client.query("SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_' AND rolname NOT IN (current_user,'postgres')")).rows.length)fail('CORE_X_CANDIDATE_CLUSTER_NOT_FRESH');
    if(dbs.length){const initial=await connect('bonni_core');try{if((await initial.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'")).rows[0].count)fail('CORE_X_CANDIDATE_CLUSTER_NOT_FRESH');}finally{await initial.end();}}
    const passwords=Object.fromEntries(plan.domains.map(domain=>[domain,randomBytes(36).toString('base64url')]));
    for(const domain of plan.domains){
     await client.query(`CREATE ROLE ${q(domain+'_owner')} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
     await client.query(`CREATE ROLE ${q(domain+'_user')} LOGIN PASSWORD ${literal(passwords[domain])} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    }
    for(const physical of plan.physicalDatabases)if(!dbs.includes(physical.database))await client.query(`CREATE DATABASE ${q(physical.database)} TEMPLATE template0 ENCODING 'UTF8'`);
    return{clusterId:identity.id,passwords,postgresMajor};
   }finally{await client.end();}
  },
  async restore(plan,backupRoot){
   for(const physical of plan.physicalDatabases){
    await runTool(tools.pgRestore,['--exit-on-error','--no-owner','--no-privileges','--single-transaction','--dbname='+physical.database,path.join(backupRoot,physical.dumpPath)],environment(physical.database));
    const client=await connect(physical.database);
    try{
     await client.query('BEGIN');
     for(const domain of physical.domains){
      const owner=domain+'_owner';
      for(const schema of [domain,domain+'_mirror']){
       if(!(await client.query('SELECT 1 FROM pg_namespace WHERE nspname=$1',[schema])).rows.length){if(schema===domain)fail('CORE_X_CANDIDATE_SCHEMA_MISSING');continue;}
       await client.query(`ALTER SCHEMA ${q(schema)} OWNER TO ${q(owner)}`);await client.query(`REVOKE ALL ON SCHEMA ${q(schema)} FROM PUBLIC`);
       const relations=(await client.query("SELECT c.relkind AS kind,c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p','S','v','m') AND (c.relkind<>'S' OR NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i'))) ORDER BY CASE WHEN c.relkind='S' THEN 1 ELSE 0 END",[schema])).rows;
       for(const relation of relations){const kind=relation.kind==='S'?'SEQUENCE':relation.kind==='v'?'VIEW':relation.kind==='m'?'MATERIALIZED VIEW':'TABLE';await client.query(`ALTER ${kind} ${q(schema)}.${q(relation.name)} OWNER TO ${q(owner)}`);}
       for(const type of (await client.query("SELECT t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1 AND t.typtype IN ('e','d')",[schema])).rows)await client.query(`ALTER TYPE ${q(schema)}.${q(type.name)} OWNER TO ${q(owner)}`);
       for(const fn of (await client.query("SELECT p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prokind='f'",[schema])).rows)await client.query(`ALTER FUNCTION ${q(schema)}.${q(fn.name)}(${fn.arguments}) OWNER TO ${q(owner)}`);
      }
     }
     await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}finally{await client.end();}
   }
  },
 };
}
export async function bootstrapManagedCandidateCohort({sourceBonni=MANAGED_CANDIDATE_ROOTS.sourceBonni,sourceModules=MANAGED_CANDIDATE_ROOTS.sourceModules,candidateBonni=MANAGED_CANDIDATE_ROOTS.candidateBonni,candidateModules=MANAGED_CANDIDATE_ROOTS.candidateModules,backupId,masterKey,database,coreVersion}){
 if(!/^backup-[A-Za-z0-9._-]{4,120}$/.test(backupId||''))fail('CORE_X_CANDIDATE_BACKUP_REQUIRED');
 for(const root of [sourceBonni,sourceModules,candidateBonni,candidateModules])await plainRoot(root);
 const sourceRoots=[path.resolve(sourceBonni),path.resolve(sourceModules)],targetRoots=[path.resolve(candidateBonni),path.resolve(candidateModules)];
 for(const left of sourceRoots)for(const right of targetRoots)if(left===right||left.startsWith(right+path.sep)||right.startsWith(left+path.sep))fail('CORE_X_CANDIDATE_ROOT_OVERLAP');
 const targetEntries=await fs.readdir(candidateBonni);
 if(targetEntries.some(name=>name!=='product')||(await fs.readdir(candidateModules)).length)fail('CORE_X_CANDIDATE_TARGET_NOT_EMPTY');
 if(targetEntries.includes('product')){
  if((await fs.readdir(path.join(candidateBonni,'product'))).some(name=>name!=='storage')||(await fs.readdir(path.join(candidateBonni,'product/storage'))).length)fail('CORE_X_CANDIDATE_TARGET_NOT_EMPTY');
  await plainRoot(path.join(candidateBonni,'product/storage'));
 }
 const checked=await verifyBackup({storageRoot:path.join(sourceBonni,'product/storage'),backupId}),manifestFile=path.join(checked.backupRoot,'manifest.json'),manifest=await readJson(manifestFile),manifestSha=hash(await fs.readFile(manifestFile));
 // Native snapshots exclude host-authoritative routing. Read it only from the
 // source mount, then prove its identities against the sealed physical cohort.
 const domainRouting=await readJson(path.join(sourceBonni,'runtime/system/data-domain-routing.json')),baseRouting=await readJson(path.join(sourceBonni,'runtime/system/database-routing.json'));
 const sourceRoutingSha={domain:hash(canonical(domainRouting)),base:hash(canonical(baseRouting))};
 const plan=planManagedCandidateCohort({manifest,domainRouting,baseRouting,masterKey}),prepared=await database.prepare(plan,checked.backupRoot);
 await database.restore(plan,checked.backupRoot);
 const excluded=new Set(['runtime/system/database-routing.json','runtime/system/data-domain-routing.json','runtime/system/core-x-candidate-cohort.json','runtime/system/update-center','logs','install','runtime/.bonni-source-update','runtime/controller','runtime/program-slots','runtime/logs','runtime/locks','runtime/tmp']);
 await copyTree(path.join(checked.backupRoot,'run-system'),candidateBonni,'',excluded);
 await copyTree(path.join(checked.backupRoot,'storage'),path.join(candidateBonni,'product/storage'));
 await copyTree(path.join(checked.backupRoot,'configuration'),candidateModules);
 // Bind the copied bytes to the already checked archive even if its source was
 // concurrently replaced after the initial verification.
 for(const entry of manifest.files){
  const prefix=entry.path.startsWith('run-system/')?'run-system':entry.path.startsWith('storage/')?'storage':entry.path.startsWith('configuration/')?'configuration':null;
  if(!prefix)continue;const relative=entry.path.slice(prefix.length+1);
  if(prefix==='run-system'&&[...excluded].some(value=>relative===value||relative.startsWith(value+'/')))continue;
  const target=path.join(prefix==='run-system'?candidateBonni:prefix==='storage'?path.join(candidateBonni,'product/storage'):candidateModules,relative),stat=await fs.lstat(target);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==entry.sizeBytes||hash(await fs.readFile(target))!==entry.sha256)fail('CORE_X_CANDIDATE_COPIED_FILE_MISMATCH');
 }
 const candidateConnections={};
 for(const item of plan.connections){const url=new URL(item.url);url.hostname='db-candidate';url.port='5432';url.password=prepared.passwords[item.domain];url.searchParams.set('sslmode','disable');(candidateConnections[item.domain]||={})[item.target]=url.href;}
 const timestamp=new Date().toISOString();
 const domainFile={version:1,mode:'isolated',connections:Object.fromEntries(Object.entries(candidateConnections).map(([domain,targets])=>[domain,Object.fromEntries(Object.entries(targets).map(([target,url])=>[target,encryptManagedRouting(url,masterKey,AAD_DOMAIN)]))])),updatedAt:timestamp};
 const baseFile={version:1,mode:plan.baseMode,jsonEmergencyEnabled:plan.jsonEmergencyEnabled,normalUrlEncrypted:encryptManagedRouting(candidateConnections.core.normal,masterKey,AAD_BASE),redundantUrlEncrypted:encryptManagedRouting(candidateConnections.core.redundant,masterKey,AAD_BASE),updatedAt:timestamp,lastFullSync:null};
 // Refuse a live configuration rotation before making the candidate launchable.
 if(hash(canonical(await readJson(path.join(sourceBonni,'runtime/system/data-domain-routing.json'))))!==sourceRoutingSha.domain||hash(canonical(await readJson(path.join(sourceBonni,'runtime/system/database-routing.json'))))!==sourceRoutingSha.base||hash(await fs.readFile(manifestFile))!==manifestSha)fail('CORE_X_CANDIDATE_SOURCE_CHANGED');
 await atomicJson(path.join(candidateBonni,'runtime/system/data-domain-routing.json'),domainFile);
 await atomicJson(path.join(candidateBonni,'runtime/system/database-routing.json'),baseFile);
 const receipt={schema:MANAGED_CANDIDATE_SCHEMA,state:'cloned',backupId,backupManifestSha256:manifestSha,coreVersion,postgresMajor:prepared.postgresMajor,clusterId:prepared.clusterId,databases:plan.physicalDatabases.map(item=>item.database).sort(),domains:plan.domains,credentialSha256:Object.fromEntries(Object.entries(prepared.passwords).map(([domain,password])=>[domain,hash(password)])),routingSha256:{domain:hash(canonical(domainFile)),base:hash(canonical(baseFile))},clonedAt:timestamp};
 await atomicJson(path.join(candidateBonni,MANAGED_CANDIDATE_RECEIPT),receipt);return receipt;
}
export async function assertManagedCandidateReady({stateRoot='/var/lib/bonni',masterKey,coreVersion,postgresMajor,requireMigrated=true}={}){
 await plainRoot(stateRoot);
 const receipt=await readJson(path.join(stateRoot,MANAGED_CANDIDATE_RECEIPT));
 if(receipt.schema!==MANAGED_CANDIDATE_SCHEMA||postgresMajor!==undefined&&receipt.postgresMajor!==postgresMajor||![16,18].includes(receipt.postgresMajor)||!['cloned','migrated'].includes(receipt.state)||requireMigrated&&receipt.state!=='migrated'||coreVersion!==undefined&&receipt.coreVersion!==coreVersion)fail('CORE_X_CANDIDATE_NOT_READY');
 const domain=await readJson(path.join(stateRoot,'runtime/system/data-domain-routing.json')),base=await readJson(path.join(stateRoot,'runtime/system/database-routing.json'));
 if(hash(canonical(domain))!==receipt.routingSha256?.domain||hash(canonical(base))!==receipt.routingSha256?.base)fail('CORE_X_CANDIDATE_ROUTING_CHANGED');
 if(!Array.isArray(receipt.databases)||!Array.isArray(receipt.domains)||![2,4].includes(receipt.databases.length)||new Set(receipt.databases).size!==receipt.databases.length||receipt.databases.some(name=>!['bonni_core','bonni_core_redundant','bonni_core_pos','bonni_core_pos_redundant'].includes(name))||new Set(receipt.domains).size!==receipt.domains.length||receipt.domains.some(name=>!domains.includes(name))||['core','people','organization','privacy'].some(name=>!receipt.domains.includes(name))||!domain.connections||domain.version!==1||domain.mode!=='isolated'||Object.keys(domain.connections).length!==receipt.domains.length)fail('CORE_X_CANDIDATE_NOT_READY');
 for(const name of receipt.domains)if(!domain.connections[name]?.normal||!domain.connections[name]?.redundant||!HASH.test(receipt.credentialSha256?.[name]||''))fail('CORE_X_CANDIDATE_NOT_READY');
 for(const [name,targets]of Object.entries(domain.connections))for(const [target,value]of Object.entries(targets)){
  const url=new URL(decryptManagedRouting(value,masterKey,AAD_DOMAIN)),expected=name==='pos'?'bonni_core_pos':'bonni_core';
  if(!receipt.domains.includes(name)||!['normal','redundant','local'].includes(target)||url.hostname!=='db-candidate'||(url.port&&url.port!=='5432')||decodeURIComponent(url.username)!==name+'_user'||!url.password||url.searchParams.get('schema')!==name||decodeURIComponent(url.pathname.slice(1))!==(target==='redundant'?expected+'_redundant':expected)||!receipt.databases.includes(decodeURIComponent(url.pathname.slice(1)))||hash(decodeURIComponent(url.password))!==receipt.credentialSha256[name])fail('CORE_X_CANDIDATE_ROUTING_NOT_ISOLATED');
 }
 for(const target of ['normal','redundant'])if(new URL(decryptManagedRouting(base[target+'UrlEncrypted'],masterKey,AAD_BASE)).href!==new URL(decryptManagedRouting(domain.connections.core[target],masterKey,AAD_DOMAIN)).href)fail('CORE_X_CANDIDATE_ROUTING_NOT_ISOLATED');
 return receipt;
}
export async function migrateManagedCandidateCohort({stateRoot=MANAGED_CANDIDATE_ROOTS.candidateBonni,masterKey,coreVersion,postgresMajor,runMigration}){
 const receipt=await assertManagedCandidateReady({stateRoot,masterKey,coreVersion,postgresMajor,requireMigrated:false});
 if(receipt.state==='migrated')fail('CORE_X_CANDIDATE_ALREADY_MIGRATED');
 await runMigration();await assertManagedCandidateReady({stateRoot,masterKey,coreVersion,postgresMajor,requireMigrated:false});
 const migrated={...receipt,state:'migrated',migratedAt:new Date().toISOString()};await atomicJson(path.join(stateRoot,MANAGED_CANDIDATE_RECEIPT),migrated);return migrated;
}
