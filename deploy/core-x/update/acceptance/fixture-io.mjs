// Test-only fixture operations, authenticated by the normal signed Core image.
import {CORE_INTEGRITY_RECEIPT} from '../../../../apps/backend/dist/system/integrity/core-integrity-bootstrap.js';
import {CORE_X_MANAGED_BUNDLE_ROOT} from '../../../../apps/backend/src/system/update-runner/deployment-profile.mjs';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const fail=code=>{throw Object.assign(new Error(code),{code});};
function identity(){if(CORE_INTEGRITY_RECEIPT.root!=='/opt/bonni/core'||!/^\/opt\/bonni-managed-core-x-acceptance\/runtime(?:16|18)$/.test(CORE_X_MANAGED_BUNDLE_ROOT)||!/^bonni-core-x-managed-test(?:16|18)$/.test(process.env.COMPOSE_PROJECT_NAME||''))fail('ACCEPTANCE_FIXTURE_TESTCOPY_REQUIRED');}
async function privateJson(file){const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size<2||s.size>16384||s.mode&0o077)fail('ACCEPTANCE_FIXTURE_PRIVATE_FILE_REQUIRED');return JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}}
async function master(){const value=process.env.MASTER_KEY||await fs.readFile('/run/secrets/master_key','utf8');const key=value.replace(/\r?\n$/,'');if(key.length<32||/[\0\r\n]/.test(key))fail('ACCEPTANCE_FIXTURE_MASTER_INVALID');return key;}
async function database(root){
 identity();if(!['/target-bonni','/var/lib/bonni'].includes(root))fail('ACCEPTANCE_FIXTURE_ROOT_INVALID');
 Object.assign(process.env,{MASTER_KEY:await master(),BONNI_PRODUCT_ROOT:root+'/product',BONNI_STORAGE_ROOT:root+'/product/storage',BONNI_RUNTIME_STATE_ROOT:root+'/runtime',RUN_SYSTEM_ROOT:root+'/runtime',BONNI_LOG_ROOT:'/tmp/acceptance-logs',BONNI_LICENSE_ROOT:root+'/licenses',BONNI_RUN_INSTALL_ROOT:root+'/install',BONNI_MODULE_PACKAGE_ROOT:root==='/target-bonni'?'/target-modules':'/opt/bonni/core/modules'});
 const api=await import('../../../../apps/backend/dist/core/database/database.js');await api.initializeDatabaseRouting();return{api,db:api.getDatabaseTargetPrismaClient('normal','core')};
}
async function sentinel(root,value){const file=root+'/product/storage/acceptance-business.txt';await fs.writeFile(file,value,{mode:0o600});await fs.chown(file,1000,1000);await fs.chmod(file,0o600);}
async function writeBusiness(root,value){const {api,db}=await database(root);try{await db.$executeRawUnsafe('INSERT INTO core."ManagedAcceptanceBusiness"(id,value) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET value=EXCLUDED.value',value);await sentinel(root,value);}finally{await api.disconnectPrismaClients();}}
export async function poisonActiveFixture(){identity();await writeBusiness('/var/lib/bonni','failed-target-writes');await fs.writeFile('/run/bonni-update/ipc/requests/acceptance-poison.fixture',JSON.stringify({schema:'bonni.acceptance-poison/v1',version:CORE_INTEGRITY_RECEIPT.version,databaseWritten:true,fileWritten:true})+'\n',{mode:0o600});}
async function seed(){
 const credentials=await privateJson('/fixture-credentials.json');if(credentials.login!=='admin'||typeof credentials.totpSecret!=='string')fail('ACCEPTANCE_FIXTURE_CREDENTIALS_INVALID');
 const {api,db}=await database('/target-bonni');
 try{
  const account=await db.account.findUniqueOrThrow({where:{loginName:'admin'}});if(account.type!=='ADMIN')fail('ACCEPTANCE_FIXTURE_ADMIN_REQUIRED');
  const role=await db.role.upsert({where:{key:'managed-acceptance-admin'},create:{key:'managed-acceptance-admin',label:'Private acceptance administrator'},update:{}});
  await db.accountRole.upsert({where:{accountId_roleId:{accountId:account.id,roleId:role.id}},create:{accountId:account.id,roleId:role.id},update:{}});
  for(const key of ['SYSTEM_ADMIN','addon.bonni-network.access','addon.bonni-network.root']){const permission=await db.permission.upsert({where:{key},create:{key,label:key},update:{}});await db.rolePermission.upsert({where:{roleId_permissionId:{roleId:role.id,permissionId:permission.id}},create:{roleId:role.id,permissionId:permission.id},update:{}});}
  const totp=await import('../../../../apps/backend/dist/platform/security/two-factor/services/totp.js');
  await db.account.update({where:{id:account.id},data:{twoFactorProviderId:'local',twoFactorEnrolledAt:new Date(),privateDataTwoFactorEnrolledAt:new Date()}});
  await db.securityTwoFactorCredential.deleteMany({where:{accountId:account.id}});
  await db.securityTwoFactorCredential.create({data:{accountId:account.id,method:'TOTP',status:'ACTIVE',enrollmentSlot:account.id,credentialRevision:account.credentialRevision,secretEncrypted:totp.encryptSecret(credentials.totpSecret),confirmedAt:new Date()}});
 }finally{await api.disconnectPrismaClients();}
 await writeBusiness('/target-bonni','baseline');return{seeded:true};
}
async function snapshot(){
 const {api,db}=await database('/target-bonni');let rows;
 try{rows=await db.$queryRawUnsafe('SELECT value FROM core."ManagedAcceptanceBusiness" WHERE id=1');}finally{await api.disconnectPrismaClients();}
 const data=await fs.readFile('/target-bonni/product/storage/acceptance-business.txt','utf8');
 const backups=[];const root='/target-bonni/product/storage/system/backups';
 for(const name of (await fs.readdir(root)).filter(name=>name.startsWith('backup-')).sort()){
  const file=root+'/'+name+'/manifest.json';let manifest;try{manifest=JSON.parse(await fs.readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')continue;throw error;}
  backups.push({name,status:manifest.status,sha256:createHash('sha256').update(await fs.readFile(file)).digest('hex')});
 }
 let poison;try{poison=JSON.parse(await fs.readFile('/fixture-ipc/acceptance-poison.fixture','utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
 return{databaseValue:rows[0]?.value,fileValue:data,backups,failedTargetPoisonObserved:poison?.schema==='bonni.acceptance-poison/v1'&&poison.version==='0.1.25'&&poison.databaseWritten===true&&poison.fileWritten===true};
}
async function publish(name){
 if(!['target','failed'].includes(name))fail('ACCEPTANCE_FIXTURE_RELEASE_INVALID');
 const major=process.env.BONNI_POSTGRES_MAJOR;if(!['16','18'].includes(major))fail('ACCEPTANCE_FIXTURE_MAJOR_INVALID');
 const destination='/target-bonni/product/storage/system/update-center/offline';await fs.mkdir(destination,{recursive:true,mode:0o700});await fs.chown(destination,1000,1000);
 for(const [source,target]of [[name+major+'.bonni',name+major+'.bonni'],[name+major+'.json','manifest.json']]){
  const from='/fixture-artifacts/'+source,s=await fs.lstat(from);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)fail('ACCEPTANCE_FIXTURE_ARTIFACT_UNSAFE');
  await fs.copyFile(from,destination+'/'+target);await fs.chown(destination+'/'+target,1000,1000);await fs.chmod(destination+'/'+target,0o600);
 }
 return{published:true,release:name};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 identity();const command=process.argv[2];if(process.argv.length!==3||!['seed','mutate','snapshot','publish-target','publish-failed'].includes(command))fail('ACCEPTANCE_FIXTURE_COMMAND_INVALID');
 let result;if(command==='seed')result=await seed();else if(command==='mutate'){await writeBusiness('/target-bonni','accepted-after-upgrade');result={mutated:true};}else if(command==='snapshot')result=await snapshot();else result=await publish(command.slice('publish-'.length));
 console.log('BONNI_ACCEPTANCE_RESULT '+JSON.stringify(result));
}
