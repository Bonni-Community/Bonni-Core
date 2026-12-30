/** Fixed transformations of an ephemeral TESTCOPY, before its own signature. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function transformImage(root,major,version,admitted,failed){
 if(![16,18].includes(major)||!['0.1.23','0.1.24','0.1.25'].includes(version)||typeof admitted!=='boolean'||typeof failed!=='boolean'||failed!==(version==='0.1.25'))fail('MANAGED_ACCEPTANCE_TRANSFORM_INVALID');
 const productionRoot='/opt/bonni-managed-core-x',testRoot=productionRoot+'-acceptance/runtime'+major,productionProject='bonni-core-x-managed',testProject=productionProject+'-test'+major;
 // Only these production bindings are changed. Acceptance guards are preserved.
 for(const relative of ['apps/backend/src/system/update-runner/deployment-profile.mjs','deploy/core-x/update/profile-contract.mjs','deploy/core-x/update/profile-contract.d.mts','deploy/core-x/update/initialize-lib.mjs','deploy/core-x/update/install.sh','deploy/core-x/update/start.sh','deploy/core-x/update/compose.yaml','deploy/core-x/update/compose.pg18.yaml']){
  const file=path.join(root,relative);let text=await fs.readFile(file,'utf8');
  text=text.replaceAll(productionRoot,testRoot).replaceAll(productionProject,testProject);
  if((relative.endsWith('/install.sh')||relative.endsWith('/start.sh'))&&admitted){if(!text.includes('readonly MANAGED_INSTALLATION_ADMITTED=false'))fail('MANAGED_ACCEPTANCE_INSTALLER_GATE_CHANGED');text=text.replace('readonly MANAGED_INSTALLATION_ADMITTED=false','readonly MANAGED_INSTALLATION_ADMITTED=true');}
  if(relative.endsWith('/deployment-profile.mjs')){
   if(!text.includes('export const CORE_X_MANAGED_RUNNABLE = false;'))fail('MANAGED_ACCEPTANCE_SOURCE_GATE_CHANGED');
   if(admitted)text=text.replace('export const CORE_X_MANAGED_RUNNABLE = false;','export const CORE_X_MANAGED_RUNNABLE = true;');
  }
  await fs.writeFile(file,text);
 }
 const nonce=process.env.BONNI_ACCEPTANCE_BUILD_NONCE;
 if(!/^[a-f0-9]{24}$/.test(nonce||''))fail('MANAGED_ACCEPTANCE_TRANSFORM_NONCE_REQUIRED');
 for(const name of ['compose.yaml','compose.pg18.yaml']){
  const composeFile=path.join(root,'deploy/core-x/update',name),compose=JSON.parse(await fs.readFile(composeFile,'utf8'));
  compose['x-bonni-readiness']=admitted?'implemented-admitted':'implemented-admission-blocked';
  for(const section of ['services','volumes','networks'])for(const item of Object.values(compose[section]||{}))item.labels={...(item.labels||{}),'org.bonni.acceptance.nonce':nonce};
  const helper=compose.services['restore-helper'];if(!helper?.volumes)fail('MANAGED_ACCEPTANCE_RESTORE_HELPER_REQUIRED');helper.volumes.push({type:'volume',source:'update_runner_inbox',target:'/fixture-ipc',read_only:true});
  await fs.writeFile(composeFile,JSON.stringify(compose,null,2)+'\n');
 }
 for(const relative of ['package.json','apps/api/package.json','apps/backend/package.json','apps/frontend/package.json']){
  const file=path.join(root,relative),value=JSON.parse(await fs.readFile(file,'utf8'));if(value.version!=='0.1.23')fail('MANAGED_ACCEPTANCE_SOURCE_VERSION_CHANGED');value.version=version;await fs.writeFile(file,JSON.stringify(value,null,2)+'\n');
 }
 const lockFile=path.join(root,'package-lock.json'),lock=JSON.parse(await fs.readFile(lockFile,'utf8'));lock.version=version;
 for(const name of ['','apps/api','apps/backend','apps/frontend'])if(lock.packages?.[name]?.version==='0.1.23')lock.packages[name].version=version;
 await fs.writeFile(lockFile,JSON.stringify(lock,null,2)+'\n');
 for(const name of ['entrypoint.mjs','addon-probe.mjs','host-policy.mjs','health.mjs']){
  const file=path.join(root,'apps/backend/scripts/deployment/core-x-container',name);let text=await fs.readFile(file,'utf8');text=text.replaceAll('0.1.23',version);
  if(failed&&name==='entrypoint.mjs'){
   const marker='  await prepareState();';if(text.split(marker).length!==2)fail('MANAGED_ACCEPTANCE_FAILED_OVERLAY_CHANGED');
   text=text.replace(marker,marker+"\n  if(mode==='start'&&process.env.SYSTEM_SLOT_ROLE==='active'){const fixture=await import('../../../../../deploy/core-x/update/acceptance/fixture-io.mjs');await fixture.poisonActiveFixture();throw Error('MANAGED_ACCEPTANCE_INTENTIONAL_ACTIVE_FAILURE');}");
  }await fs.writeFile(file,text);
 }
 const migrations=path.join(root,'apps/backend/ops/migrations'),historyInventory=[];
 for(const name of (await fs.readdir(migrations)).filter(name=>name.endsWith('.sql')).sort())historyInventory.push({name,sha256:hash(await fs.readFile(path.join(migrations,name)))});
 const plans=path.join(root,'apps/backend/ops/managed-update-plans');await fs.mkdir(plans,{recursive:true});
 for(const currentVersion of ['0.1.23','0.1.24'])if(currentVersion!==version)await fs.writeFile(path.join(plans,currentVersion+'--'+version+'.json'),JSON.stringify({protocol:'bonni.core-x-migration-plan/v1',currentVersion,targetVersion:version,historyInventory,applyMigrations:[]},null,2)+'\n');
 if(version!=='0.1.23'){
  const licenses=path.resolve(root,'..','licenses'),target=licenses+'/platform/bonni-core/'+version;await fs.cp(licenses+'/platform/bonni-core/0.1.23',target,{recursive:true,errorOnExist:true,force:false});
  for(const component of ['backend','frontend']){
   const directory=target+'/'+component,bundleFile=directory+'/THIRD_PARTY_BUNDLES.json',bundle=JSON.parse(await fs.readFile(bundleFile,'utf8'));bundle.productVersion=version;const bytes=JSON.stringify(bundle,null,2)+'\n';await fs.chmod(bundleFile,0o644);await fs.writeFile(bundleFile,bytes);await fs.chmod(bundleFile,0o444);
   const receiptFile=directory+'/COMPONENT_RECEIPT.json',receipt=JSON.parse(await fs.readFile(receiptFile,'utf8'));receipt.productVersion=version;receipt.inventorySha256=hash(bytes);await fs.chmod(receiptFile,0o644);await fs.writeFile(receiptFile,JSON.stringify(receipt,null,2)+'\n');await fs.chmod(receiptFile,0o444);
  }
  await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[path.join(root,'apps/backend/scripts/licenses/finalize-core-license-payload.mjs'),'--license-root',licenses,'--version',version,'--notice',path.join(root,'apps/backend/legal/BONNI_CORE_LICENSE_NOTICE.md')],{cwd:root,stdio:'inherit'});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('MANAGED_ACCEPTANCE_LICENSE_FINALIZE_FAILED')));});
 }
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const [major,version,admitted,failed]=process.argv.slice(2);if(process.argv.length!==6||!['true','false'].includes(admitted)||!['true','false'].includes(failed))fail('MANAGED_ACCEPTANCE_TRANSFORM_ARGUMENTS_INVALID');
 await transformImage('/opt/bonni/core',Number(major),version,admitted==='true',failed==='true');
}
