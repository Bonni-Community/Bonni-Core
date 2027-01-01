import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const {ACCEPTANCE_ROOT,validateAcceptancePlan,validateOwnedResource}=await import(new URL('../deploy/core-x/update/acceptance/contract.mjs',import.meta.url).href);
function plan(){return{schema:'bonni.managed-docker-acceptance-plan/v1',root:ACCEPTANCE_ROOT,nonce:'a'.repeat(24),sourceSha256:'b'.repeat(64),preparedAt:new Date().toISOString(),files:[{path:'source.tar',sha256:'c'.repeat(64)}],cases:[16,18].map(major=>({major,root:ACCEPTANCE_ROOT+'/runtime'+major,project:'bonni-core-x-managed-test'+major,port:34000+major,images:Object.fromEntries(['shipped','current','target','failed','runner','httpProxy','runtimeProxy','database'].map(role=>[role,'sha256:'+'1'.repeat(64)])),artifacts:Object.fromEntries(['target','failed'].map(name=>[name,{archive:ACCEPTANCE_ROOT+'/artifacts/'+name+major+'.bonni',manifest:ACCEPTANCE_ROOT+'/artifacts/'+name+major+'.json'}])),credentialsFile:ACCEPTANCE_ROOT+'/private/credentials'+major+'.json'}))};}
test('Acceptance plan binds only two isolated fixed test namespaces and pinned images',()=>{assert.equal(validateAcceptancePlan(plan()).cases.length,2);});
test('Production roots, arbitrary commands and image tags cannot enter the test plan',()=>{
 for(const mutate of [(p:any)=>p.root='/opt/bonni-core43',(p:any)=>p.cases[0].root='/opt/bonni-managed-core-x',(p:any)=>p.cases[0].project='bonni-core',(p:any)=>p.cases[0].images.current='latest',(p:any)=>p.files[0].path='../production',(p:any)=>p.shell='unsafe',(p:any)=>p.cases[0].port=8080]){const value=plan();mutate(value);assert.throws(()=>validateAcceptancePlan(value));}
});
test('Cleanup requires both exact project and nonce ownership',()=>{
 const p=plan(),c=p.cases[0];assert.equal(validateOwnedResource({Labels:{'com.docker.compose.project':c!.project,'org.bonni.acceptance.nonce':p.nonce}},c,p.nonce),true);
 for(const labels of [{},{'com.docker.compose.project':c!.project},{'com.docker.compose.project':'production','org.bonni.acceptance.nonce':p.nonce}])assert.throws(()=>validateOwnedResource({Labels:labels},c,p.nonce));
});
test('Boot and installer scripts reject all execution before Docker in shipped source',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'bonni-acceptance-host-gate-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await writeFile(join(directory,'docker'),'#!/bin/sh\ntouch "'+join(directory,'called')+'"\n',{mode:0o755});
 for(const name of ['install.sh','start.sh']){const result=spawnSync('bash',[new URL('../deploy/core-x/update/'+name,import.meta.url).pathname,'--force'],{cwd:directory,encoding:'utf8',env:{...process.env,PATH:directory+':'+process.env.PATH,MANAGED_INSTALLATION_ADMITTED:'true'}});assert.equal(result.status,78);assert.match(result.stderr,/CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED/);}
 await assert.rejects(readFile(join(directory,'called')),{code:'ENOENT'});
});
test('Acceptance HTTP client is byte-identical to the actual login/identity test driver',async()=>{assert.deepEqual(await readFile(new URL('../deploy/core-x/update/acceptance/http-client.ts',import.meta.url)),await readFile(new URL('./fixtures/docker-update-tool-client.ts',import.meta.url)));});
