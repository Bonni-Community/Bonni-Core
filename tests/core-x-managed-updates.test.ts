import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile, mkdir, writeFile, mkdtemp, rm, symlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {validateManagedDraft,parseManagedReleaseEnvironment,managedComposeTemplate} from '../deploy/core-x/update/profile-contract.mjs';
import {initializeManagedVolumes,MANAGED_VOLUME_ROOTS} from '../deploy/core-x/update/initialize-lib.mjs';
import {createIntegrityFixture} from './fixtures/core-integrity-fixture.ts';
import {verifyCoreIntegritySync} from '../apps/backend/src/system/integrity/core-integrity.ts';

const profileRoot = new URL('../deploy/core-x/update/', import.meta.url);
const compose = JSON.parse(await readFile(new URL('compose.yaml',profileRoot),'utf8'));
function input() { return {profile:'core-x-managed/v1',hostProjectRoot:'/opt/bonni-managed-core-x',postgresMajor:16,existingResources:[],config:structuredClone(compose)}; }
function rejects(value: unknown, code: string) {
  assert.throws(() => validateManagedDraft(value), error => error instanceof Error && (error as Error & {code?:string}).code === code);
}

test('Operational role commands remain behind source admission; candidate has no public ingress', async () => {
  assert.deepEqual(validateManagedDraft(input()), {profile:'core-x-managed/v1',draftValidated:true,canInstall:false,readiness:'admission-blocked',reason:'CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED'});
  for (const role of ['active','emergency','candidate']) {
    const service=compose.services['backend-'+role];
    assert.deepEqual(service.command,['start']);assert.match(service.entrypoint[1],/managed-update-entrypoint/);
    assert.equal(service.ports,undefined);assert.equal(service.restart,'no');
  }
  assert.deepEqual(compose.services['database-migrator'].command,['restore-helper','production-migrate','${BONNI_PRODUCTION_MIGRATION_JOB_ID:-invalid}']);
  assert.equal(compose.services['runtime-proxy'].ports[0].host_ip,'127.0.0.1');
  const admission=await readFile(new URL('../apps/backend/src/system/update-runner/deployment-profile.mjs',import.meta.url),'utf8');
  assert.match(admission,/CORE_X_MANAGED_RUNNABLE = false/);
  // An explicitly separate source copy can admit a matching sealed layout;
  // request fields and environment flags cannot enroll that admission.
  const copy=await mkdtemp(join(tmpdir(),'bonni-managed-admission-copy-'));
  try{
    const deployment=join(copy,'deploy/core-x/update'),source=join(copy,'apps/backend/src/system/update-runner');
    await mkdir(deployment,{recursive:true});await mkdir(source,{recursive:true});
    await writeFile(join(source,'deployment-profile.mjs'),admission.replace('CORE_X_MANAGED_RUNNABLE = false','CORE_X_MANAGED_RUNNABLE = true'));
    await writeFile(join(deployment,'profile-contract.mjs'),await readFile(new URL('profile-contract.mjs',profileRoot)));
    for(const name of ['compose.yaml','compose.pg18.yaml']){
      const template=JSON.parse(await readFile(new URL(name,profileRoot),'utf8'));template['x-bonni-readiness']='implemented-admitted';
      await writeFile(join(deployment,name),JSON.stringify(template));
    }
    const admitted=await import(pathToFileURL(join(deployment,'profile-contract.mjs')).href);
    for(const major of [16,18]){
      const result=admitted.validateManagedDraft({...input(),postgresMajor:major,config:admitted.managedComposeTemplate(major)});
      assert.equal(result.canInstall,true);assert.equal(result.readiness,'admitted');
    }
  }finally{await rm(copy,{recursive:true,force:true});}
  for(const name of ['install.sh','start.sh']){
    const script=await readFile(new URL(name,profileRoot),'utf8'),check=script.indexOf('"canInstall":true');
    assert.ok(check>0&&check<script.indexOf('exec 9>')&&check<script.indexOf('/host-proof.json'));
  }
});

test('Existing five-service/Core43 resources, PostgreSQL18 and custom paths cannot be adopted', async t => {
  for (const [title,patch,code] of [
    ['PG17',{postgresMajor:17},'CORE_X_MANAGED_POSTGRES_MAJOR_REQUIRED'],
    ['PG major from untyped input',{postgresMajor:'16'},'CORE_X_MANAGED_POSTGRES_MAJOR_REQUIRED'],
    ['Core43 bundle',{hostProjectRoot:'/opt/bonni-core43'},'CORE_X_MANAGED_FIXED_BUNDLE_REQUIRED'],
    ['old volume',{existingResources:['bonni-core_bonni']},'CORE_X_MANAGED_FRESH_INSTALL_ONLY'],
    ['custom ten-bind deployment',{existingResources:['core43']},'CORE_X_MANAGED_FRESH_INSTALL_ONLY'],
    ['legacy profile',{profile:'core-x/v1'},'CORE_X_MANAGED_PROFILE_REQUIRED'],
    ['unknown bypass flag',{force:true},'CORE_X_MANAGED_INPUT_INVALID'],
  ] as const) await t.test(title,()=>rejects({...input(),...patch},code));
});

test('Privilege, network, gate and fixed-mount changes fail the exact draft contract', async t => {
  const mutations: [string,(value:ReturnType<typeof input>)=>void][] = [
    ['Docker socket on Active',v=>v.config.services['backend-active'].volumes.push({type:'bind',source:'/var/run/docker.sock',target:'/var/run/docker.sock'})],
    ['candidate production network',v=>v.config.services['backend-candidate'].networks.push('production_database')],
    ['candidate public HTTP',v=>v.config.services['backend-candidate'].ports=['3110:3110']],
    ['mutable host root',v=>v.config.services['update-runner'].volumes[1].source='/'],
    ['unfenced migration',v=>v.config.services['database-migrator'].entrypoint=['sh','-c','true']],
    ['unfenced emergency',v=>v.config.services['backend-emergency'].entrypoint=['node','start']],
    ['missing runtime service',v=>delete v.config.services['restore-profile-init']],
    ['automatic restart',v=>v.config.services['backend-active'].restart='unless-stopped'],
    ['disabled app policy',v=>v.config.services['backend-active'].security_opt=['apparmor=unconfined']],
  ];
  for (const [title,change] of mutations) await t.test(title,()=>{const v=input();change(v);rejects(v,'CORE_X_MANAGED_DRAFT_LAYOUT_MISMATCH');});
});

test('Passive candidate is isolated; production mounts and socket ownership remain bounded', () => {
  const services=compose.services,candidate=services['backend-candidate'];
  assert.deepEqual(candidate.networks,['candidate']);
  assert.equal(compose.networks.candidate.internal,true);
  assert.equal(candidate.environment.SYSTEM_SLOT_NAME,'candidate');
  assert.equal(candidate.environment.SYSTEM_RUNTIME_SLOT,'candidate');
  assert.equal(candidate.environment.SYSTEM_UPDATE_PROBE_MODE,'true');
  assert.ok(candidate.volumes.every((v:{source:string})=>v.source.startsWith('candidate_')));
  for (const name of ['candidate-bootstrap','candidate-migrator']) {
    const sources=services[name].volumes.filter((v:{target:string})=>v.target.startsWith('/source-'));
    assert.equal(sources.length,2); assert.ok(sources.every((v:{read_only:boolean})=>v.read_only));
    assert.deepEqual(services[name].networks,['candidate']);
  }
  assert.ok(services['backend-emergency'].volumes.every((v:{read_only:boolean})=>v.read_only));
  const socketOwners=Object.entries(services).filter(([,s])=>(s as {volumes:{target:string}[]}).volumes.some(v=>v.target==='/var/run/docker.sock')).map(([name])=>name);
  assert.deepEqual(socketOwners,['update-runner']);
  assert.deepEqual(services['update-runner'].cap_add,['DAC_READ_SEARCH']);
});

test('Core app policy exactly retains the existing isolation options', async () => {
  const original=JSON.parse(await readFile(new URL('../deploy/core-x/addon-isolation/compose-abi4.yaml',import.meta.url),'utf8')).services.core;
  const pinnedSeccomp=JSON.parse(await readFile(new URL('../deploy/core-x/addon-isolation/seccomp-amd64.json',import.meta.url),'utf8'));
  // The inactive managed profile keeps its published inline representation.
  // The direct Compose overlay now carries the same policy by a fixed file.
  // Normalize only this transport; every other option and its order stay exact.
  const normalizeSeccompTransport=(options:readonly string[])=>{
    assert.equal(options.filter(option=>option.startsWith('seccomp=')).length,1);
    return options.map(option=>{
      if(!option.startsWith('seccomp='))return option;
      const value=option.slice('seccomp='.length);
      const policy=value==='${BONNI_ADDON_SECCOMP_FILE:?Verified policy path missing}'?pinnedSeccomp:JSON.parse(value);
      assert.deepEqual(policy,pinnedSeccomp);
      return {seccomp:policy};
    });
  };
  const effective=['no-new-privileges:true',...original.security_opt];
  const expected=normalizeSeccompTransport(effective);
  for (const name of ['backend-active','backend-emergency','backend-candidate','database-bootstrap','app-install']) {
    const s=compose.services[name];assert.deepEqual(normalizeSeccompTransport(s.security_opt),expected);
    assert.equal(s.user,'1000:1000');assert.deepEqual(s.cap_drop,['ALL']);assert.equal(s.cap_add,undefined);assert.equal(s.read_only,true);
  }
  for(const changed of ['seccomp=unconfined','seccomp=/foreign/seccomp-amd64.json',
    'seccomp='+JSON.stringify({...pinnedSeccomp,defaultAction:'SCMP_ACT_ALLOW'})]){
    assert.throws(()=>normalizeSeccompTransport(effective.map((option:string)=>option.startsWith('seccomp=')?changed:option)));
  }
  assert.throws(()=>assert.deepEqual(normalizeSeccompTransport(effective.map((option:string)=>option==='apparmor=bonni-core-addons-v1'?'apparmor=unconfined':option)),expected));
  assert.throws(()=>normalizeSeccompTransport(effective.filter((option:string)=>!option.startsWith('seccomp='))));
  assert.throws(()=>normalizeSeccompTransport([...effective,'seccomp=./addon-isolation/seccomp-amd64.json']));
});

test('Installer blocks before Docker, secrets or host mutations and has no override', async t => {
  const directory=await mkdtemp(join(tmpdir(),'bonni-managed-install-gate-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const marker=join(directory,'docker-called');
  await writeFile(join(directory,'docker'),'#!/bin/sh\ntouch "'+marker+'"\nexit 0\n',{mode:0o755});
  const result=spawnSync('bash',[new URL('install.sh',profileRoot).pathname,'--force','--adopt'],{cwd:directory,encoding:'utf8',env:{...process.env,PATH:directory+':'+process.env.PATH,BONNI_MANAGED_BYPASS:'true'}});
  assert.equal(result.status,78);assert.match(result.stderr,/CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED/);
  await assert.rejects(readFile(marker),{code:'ENOENT'});
  await assert.rejects(readFile(join(directory,'.secrets/master_key')),{code:'ENOENT'});
});

test('Explicit PG16/18 profiles accept only pinned, non-executable release data',()=>{
 for(const major of [16,18]){
  assert.equal(validateManagedDraft({...input(),postgresMajor:major,config:managedComposeTemplate(major as 16|18)}).canInstall,false);
  const text=['BONNI_UPDATE_DEPLOYMENT_PROFILE=core-x-managed/v1','BONNI_POSTGRES_MAJOR='+major,
   ...['CORE','RESTORE_HELPER','UPDATE_RUNNER','HTTP_PROXY','RUNTIME_PROXY','DATABASE'].map(name=>'BONNI_'+name+'_IMAGE=sha256:'+'1'.repeat(64)),
   'SYSTEM_VERSION=0.1.23','BONNI_HTTP_PORT=8080','BONNI_ADDON_APPARMOR_ABI=4'].join('\n')+'\n';
  assert.equal(parseManagedReleaseEnvironment(text).BONNI_POSTGRES_MAJOR,String(major));
  for(const changed of [text+'BONNI_DOCKER_BIN=other\n',text.replace('BONNI_POSTGRES_MAJOR='+major,'BONNI_POSTGRES_MAJOR=17'),text.replace('SYSTEM_VERSION=0.1.23','SYSTEM_VERSION=$(id)'),text+'SYSTEM_VERSION=0.1.23\n',text.replace('sha256:'+'1'.repeat(64),'latest')])assert.throws(()=>parseManagedReleaseEnvironment(changed));
 }
});

test('Fresh managed initialization creates real private modes and refuses rebind/adoption',async t=>{
 const base=await mkdtemp(join(tmpdir(),'bonni-managed-init-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const roots=Object.fromEntries(Object.keys(MANAGED_VOLUME_ROOTS).map(key=>[key,join(base,key)]));
 const uid=process.getuid!(),gid=process.getgid!(),owner={root:uid,runtime:uid,group:gid,runtimeGroup:gid};
 for(const major of [16,18]){
  const selected=Object.fromEntries(Object.entries(roots).map(([key,file])=>[key,file+'-'+major]));
  const args={roots:selected,imageId:'sha256:'+'2'.repeat(64),version:'0.1.23',postgresMajor:major,owner};
  assert.equal((await initializeManagedVolumes(args)).initialized,true);
  assert.equal((await stat(selected.inbox!)).mode&0o777,0o770);
  assert.equal((await stat(selected.inbox!+'/lifecycle')).mode&0o777,0o770);
  assert.equal((await stat(selected.restoreInbox!)).mode&0o777,0o700);
  assert.equal((await stat(selected.outbox!)).mode&0o777,0o755);
  assert.equal((await stat(selected.secret!+'/request.key')).mode&0o777,0o600);
  const key=await readFile(selected.secret!+'/request.key');assert.equal(key.length,64);
  assert.equal(await readFile(selected.active!+'/active-release.env','utf8'),'SYSTEM_IMAGE=bonni-core-x-managed-system:active\nSYSTEM_VERSION=0.1.23\n');
  await assert.rejects(initializeManagedVolumes({...args,imageId:'sha256:'+'3'.repeat(64)}),/MANAGED_INIT_EXISTING/);
  assert.deepEqual(await readFile(selected.secret!+'/request.key'),key);
 }
});

test('Present managed deployment bytes are protected, including deletion and added files', async t => {
  const f=await createIntegrityFixture(t),file='deploy/core-x/update/compose.yaml';
  verifyCoreIntegritySync(f.root,{trustedKeys:f.trustedKeys});
  await f.write(file,'{"changed":true}\n');
  assert.throws(()=>verifyCoreIntegritySync(f.root,{trustedKeys:f.trustedKeys}),/INTEGRITY_MISMATCH/);
  await f.seal();await f.write('deploy/core-x/update/injected.mjs','export const injected=true;');
  assert.throws(()=>verifyCoreIntegritySync(f.root,{trustedKeys:f.trustedKeys}),/INTEGRITY_MISMATCH/);
  await f.seal();await rm(join(f.root,'deploy'),{recursive:true});
  assert.throws(()=>verifyCoreIntegritySync(f.root,{trustedKeys:f.trustedKeys}),/INTEGRITY_MISMATCH/);
  // A separately sealed desktop distribution may omit the entire deploy tree.
  await f.seal();verifyCoreIntegritySync(f.root,{trustedKeys:f.trustedKeys});
});

test('Managed deployment symlink ancestors never enter a signed profile', async t => {
  const f=await createIntegrityFixture(t),outside=await mkdtemp(join(tmpdir(),'bonni-managed-outside-'));t.after(()=>rm(outside,{recursive:true,force:true}));
  await mkdir(join(outside,'core-x/update'),{recursive:true});await writeFile(join(outside,'core-x/update/compose.yaml'),'{}');
  await rm(join(f.root,'deploy'),{recursive:true});await symlink(outside,join(f.root,'deploy'));
  await assert.rejects(f.seal(),/INTEGRITY_PATH/);
});
