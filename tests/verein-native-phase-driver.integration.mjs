import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createVereinOperationalPgFixture,VEREIN_OPERATIONAL_DATABASES} from './fixtures/verein-operational-pg.ts';
import {createPostgresRestoreDriver,createPostgresBackupDriver} from '../apps/backend/scripts/backup/postgres-restore-driver.mjs';
import {restorePlanHash} from '../apps/backend/scripts/backup/restore-operation.mjs';
import {transitionDigest} from '../apps/backend/scripts/runtime/verein-dev43-transition-contract.mjs';
import {selectVereinNativePhaseRestoreRequest} from '../apps/backend/scripts/runtime/verein-dev43-native-request.mjs';
// Actual generic Native-driver coverage for the phase-identity bug. This suite
// does not substitute for the Root supervisor or Legacy App admission proof.
const bin=process.env.BONNI_VEREIN_NATIVE_PG_BIN;assert.ok(bin&&path.isAbsolute(bin));
const tools={pgDump:path.join(bin,'pg_dump'),pgRestore:path.join(bin,'pg_restore'),psql:path.join(bin,'psql')};
test('two stable rollback requests execute two real full Native restores with different new OID generations',{timeout:180000},async()=>{
 const fixture=await createVereinOperationalPgFixture(),directory=await fs.mkdtemp(path.join(tmpdir(),'verein-two-native-phases-'));
 const params=fixture.clients.bonnix.connectionParameters,maintenanceUrl=`postgresql://${encodeURIComponent(params.user)}:${encodeURIComponent(params.password)}@${params.host}:${params.port}/postgres?sslmode=disable`;
 const use=async(database,work)=>{const client=new pg.Client({host:params.host,port:params.port,user:params.user,password:params.password,database});client.on('error',()=>{});await client.connect();try{return await work(client);}finally{await client.end();}};
 const configured=VEREIN_OPERATIONAL_DATABASES.map((database,index)=>({key:index?'verein-redundant':'verein-normal',database,domains:['core','stueberl']}));
 let releaseBackup,releaseRestore;
 try{
  const backup=createPostgresBackupDriver({maintenanceUrl,tools}),original=await backup.inspect(configured),backupPlan={opId:randomUUID(),profileHash:transitionDigest(configured),targets:original};
  for(const client of Object.values(fixture.clients)){client.on('error',()=>{});await client.end();}
  releaseBackup=await backup.acquire(backupPlan);await backup.fence(backupPlan);
  const snapshots=[];for(const target of original)snapshots.push(await backup.snapshot(backupPlan,target,path.join(directory,target.key+'.dump')));
  assert.equal((await backup.verify(backupPlan,snapshots)).verified,true);await backup.releaseOriginalConnections(backupPlan);await releaseBackup();releaseBackup=null;
  const operationId=randomUUID(),binding={operationId,intentSha256:transitionDigest(snapshots),backupId:'backup-verein-'+operationId},history=[];
  for(const phase of ['preserved','injected-failure']){
   const request=selectVereinNativePhaseRestoreRequest(null,{...binding,phase});assert.deepEqual(selectVereinNativePhaseRestoreRequest(JSON.parse(JSON.stringify(request)),{...binding,phase}),request);
   for(const target of original)await use(target.database,client=>client.query('UPDATE core."BusinessFixture" SET value=$1',[phase]));
   const driver=createPostgresRestoreDriver({maintenanceUrl,tools});
   const current=await driver.inspect(configured.map(target=>{const receipt=snapshots.find(value=>value.key===target.key);return{...target,dumpPath:receipt.outputPath,dumpSha256:receipt.dumpSha256};}));
   const targets=current.map(actual=>{const source=original.find(value=>value.key===actual.key);return{...actual,captureSecurity:actual.security,captureSecurityHash:actual.securityHash,security:source.security,securityHash:source.securityHash};});
   const unsigned={opId:request.requestId,manifestHash:transitionDigest(snapshots),targets},plan={...unsigned,planHash:restorePlanHash(unsigned)};
   releaseRestore=await driver.acquire(plan);await driver.fence(plan);const staged=[];for(const target of targets)staged.push(await driver.stage(plan,target));
   await driver.publish(plan,staged);assert.equal((await driver.verify(plan,staged)).verified,true);
   for(const stage of staged){
    assert.notEqual(stage.originalOid,stage.shadowOid);
    await use(targets.find(target=>target.key===stage.key).database,async client=>{
     assert.equal((await client.query('SELECT value FROM core."BusinessFixture" WHERE id=$1',['business-a'])).rows[0].value,'PRIVATE_FIXTURE_BUSINESS');
     assert.deepEqual((await client.query('SELECT receipt FROM _bonni_restore.completion WHERE op_id=$1',[plan.opId])).rows,[{receipt:stage.receipt}]);
    });
   }
   history.push({request,plan,staged,driver});await releaseRestore();releaseRestore=null;
  }
  assert.notEqual(history[0].request.requestId,history[1].request.requestId);assert.notEqual(history[0].plan.planHash,history[1].plan.planHash);
  for(let i=0;i<2;i++){assert.notEqual(history[0].staged[i].shadowOid,history[1].staged[i].shadowOid);assert.equal(history[1].staged[i].originalOid,history[0].staged[i].shadowOid);}
  releaseRestore=await history[0].driver.acquire(history[0].plan);
  await assert.rejects(history[0].driver.verify(history[0].plan,history[0].staged),{code:'RESTORE_PUBLICATION_OID_MISMATCH'});
 }finally{if(releaseRestore)await releaseRestore();if(releaseBackup)await releaseBackup();try{await fixture.close();}finally{await fs.rm(directory,{recursive:true,force:true});}}
});
