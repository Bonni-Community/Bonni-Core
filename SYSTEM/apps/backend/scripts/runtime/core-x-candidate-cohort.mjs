// Verify the pinned Core signature before arguments, credentials or state.
import {CORE_INTEGRITY_RECEIPT} from '../../dist/system/integrity/core-integrity-bootstrap.js';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {bootstrapManagedCandidateCohort,createCandidatePostgresPort,migrateManagedCandidateCohort,runCandidateTool} from './core-x-candidate-cohort-lib.mjs';
const mode=process.argv[2];
if(process.argv.length!==3||!['bootstrap','migrate'].includes(mode))throw Error('CORE_X_CANDIDATE_MODE_INVALID');
if(CORE_INTEGRITY_RECEIPT.root!=='/opt/bonni/core'||process.env.BONNI_UPDATE_DEPLOYMENT_PROFILE!=='core-x-managed/v1'||!['16','18'].includes(process.env.BONNI_POSTGRES_MAJOR))throw Error('CORE_X_CANDIDATE_PROFILE_REQUIRED');
for(const name of ['SOURCE_DATABASE_URL','TARGET_DATABASE_URL','SOURCE_STORAGE_ROOT','TARGET_STORAGE_ROOT','SOURCE_RUN_SYSTEM_ROOT','TARGET_RUN_SYSTEM_ROOT'])if(process.env[name]!==undefined)throw Error('CORE_X_CANDIDATE_OVERRIDE_FORBIDDEN');
process.umask(0o077);
async function secret(name){
 const handle=await fs.open('/run/secrets/'+name,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const stat=await handle.stat();if(!stat.isFile()||stat.size<32||stat.size>4096)throw Error('CORE_X_CANDIDATE_SECRET_INVALID');const bytes=await handle.readFile();try{const value=bytes.toString('utf8').replace(/\r?\n$/u,'');if(value.length<32||/[\0\r\n]/.test(value))throw Error('CORE_X_CANDIDATE_SECRET_INVALID');return value;}finally{bytes.fill(0);}}finally{await handle.close();}
}
const masterKey=await secret('master_key'),password=await secret('candidate_database_password');
const url=new URL('postgresql://db-candidate:5432/postgres?sslmode=disable');url.username='bonni_bootstrap';url.password=password;
const coreVersion=CORE_INTEGRITY_RECEIPT.version,postgresMajor=Number(process.env.BONNI_POSTGRES_MAJOR);
if(mode==='bootstrap'){
 await bootstrapManagedCandidateCohort({backupId:process.env.BONNI_UPDATE_BACKUP_ID,masterKey,coreVersion,database:createCandidatePostgresPort({maintenanceUrl:url.href,postgresMajor,tools:{pgDump:'/usr/local/bin/pg_dump',pgRestore:'/usr/local/bin/pg_restore',psql:'/usr/local/bin/psql'}})});
}else{
 url.pathname='/bonni_core';url.searchParams.set('schema','core');
 await migrateManagedCandidateCohort({masterKey,coreVersion,postgresMajor,runMigration:async()=>{
  const state='/candidate-bonni',env={...process.env,MASTER_KEY:masterKey,DATABASE_URL:url.href,SERVER_DATABASE_URL:url.href,LOCAL_DATABASE_URL:url.href,
   BONNI_PROGRAM_ROOT:CORE_INTEGRITY_RECEIPT.root,BONNI_PROJECT_ROOT:CORE_INTEGRITY_RECEIPT.root,BONNI_PRODUCT_ROOT:state+'/product',BONNI_STORAGE_ROOT:state+'/product/storage',BONNI_RUNTIME_STATE_ROOT:state+'/runtime',RUN_SYSTEM_ROOT:state+'/runtime',BONNI_LOG_ROOT:state+'/logs',BONNI_MODULE_PACKAGE_ROOT:'/candidate-modules',BONNI_RUN_INSTALL_ROOT:state+'/install',BONNI_LICENSE_ROOT:state+'/licenses',
   BONNI_OPS_MIGRATE_REDUNDANT:'true',BONNI_OPS_REDUNDANT_DATABASE_URL:undefined,POS_DATABASE_URL:undefined,POS_REDUNDANT_DATABASE_URL:undefined};
  await runCandidateTool(process.execPath,[path.join(CORE_INTEGRITY_RECEIPT.root,'tools/setup-database.ts')],env);
 }});
}
console.info('Core-x candidate '+mode+' completed.');
