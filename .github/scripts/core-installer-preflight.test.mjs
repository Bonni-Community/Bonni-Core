import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {verifyExistingOfflineInstaller} from './core-installer-preflight.mjs';
import {platformDescriptor} from '../../apps/backend/scripts/deployment/core-x-container/platform-contract.mjs';
const target=platformDescriptor(process.arch==='arm64'?'linux/arm64':'linux/amd64'),id='sha256:'+'a'.repeat(64),db='postgres@sha256:'+'b'.repeat(64),proxy='nginx@sha256:'+'c'.repeat(64);
async function harness(t,{failInstaller=false,wrongArch=false}={}){
 const root=await mkdtemp(join(tmpdir(),'bonni-offline-harness-'));t.after(()=>rm(root,{recursive:true,force:true}));const manifest=join(root,'CORE-INTEGRITY.json');await writeFile(manifest,JSON.stringify({synthetic:true}));const calls=[];
 const run=(binary,args,timeout)=>{
  calls.push({binary,args});
  if(binary==='docker'){
   const a=args.slice(2);
   if(a[0]==='image'&&a[1]==='inspect')return JSON.stringify([{Id:a[2]===id?id:'sha256:'+(a[2]===db?'b':'c').repeat(64),Os:'linux',Architecture:wrongArch?'foreign':target.architecture}]);
   if(a[0]==='image'&&a[1]==='save'){writeFileSync(a[a.indexOf('--output')+1],'synthetic image archive bytes');return '';}
   if(a[0]==='compose'&&a.includes('port'))return '127.0.0.1:12345';
   return '';
  }
  if(binary==='sudo'&&args[0]==='chown'){assert.equal(args[1],`${process.getuid()}:${process.getgid()}`);assert.ok(args[2].endsWith('/.resolved-images.env'));assert.ok(args[3].endsWith('/.addon-host-policy.json'));return '';}
  if(binary==='sudo'){
   assert.ok(args.includes('cd -- "$1" && exec bash install.sh offline'));
   const file=join(args.at(-1),'install.sh');assert.ok(readFileSync(file,'utf8').includes('mode=${1:-install}'));
   if(failInstaller)throw Error('synthetic installer rejection');return '';
  }
  if(binary===process.execPath){assert.ok(args[0].endsWith('/smoke-probe.mjs'));assert.ok(['create','resume'].includes(args.at(-1)));return '';}
  return execFileSync(binary,args,{encoding:'utf8',timeout,maxBuffer:4*1024*1024}).trim();
 };
 const options={verification:true,platform:target.platform,version:'0.1.25',signedImage:id,databaseImage:db,proxyImage:proxy,signedManifest:manifest,env:{PATH:process.env.PATH,DOCKER_HOST:'unix:///synthetic.sock'}};
 return{calls,options,run};
}
test('verification harness reads back an archive of the exact existing installer and invokes only its offline path',{timeout:30000},async t=>{
 const f=await harness(t),proof=await verifyExistingOfflineInstaller(f.options,{run:f.run});assert.equal(proof.passed,true);assert.equal(proof.existingInstallerBytesPreserved,true);assert.equal(proof.version,'0.1.25');assert.equal(proof.offlineInstallerSmokePassed,true);assert.equal(proof.productionPublished,false);
 const original=await readFile(new URL('../../deploy/core-x/install.sh',import.meta.url));assert.equal(proof.installerFiles['install.sh'],createHash('sha256').update(original).digest('hex'));
 assert.equal(f.calls.filter(c=>c.binary==='sudo'&&c.args[0]!=='chown').length,1);assert.equal(f.calls.filter(c=>c.binary==='sudo'&&c.args[0]==='chown').length,1);assert.ok(f.calls.findIndex(c=>c.binary==='sudo'&&c.args[0]==='chown')<f.calls.findIndex(c=>c.binary==='docker'&&c.args.includes('port')));assert.equal(f.calls.filter(c=>c.binary===process.execPath).length,2);
 assert.ok(f.calls.some(c=>c.binary==='docker'&&c.args.includes('down')&&c.args.includes('--volumes')));
 assert.ok(!f.calls.some(c=>c.binary==='docker'&&c.args.some(a=>['pull','push','login','tag'].includes(a))));
});
test('installer failure still cleans only its random project and cannot return success',async t=>{
 const f=await harness(t,{failInstaller:true});await assert.rejects(verifyExistingOfflineInstaller(f.options,{run:f.run}),/synthetic installer rejection/u);assert.ok(f.calls.some(c=>c.args.includes('down')));assert.ok(!f.calls.some(c=>c.binary===process.execPath));
});
test('wrong image architecture rejects before creating an installer or starting containers',async t=>{
 const f=await harness(t,{wrongArch:true});await assert.rejects(verifyExistingOfflineInstaller(f.options,{run:f.run}));assert.equal(f.calls.length,1);
});

test('installer diagnostics expose only a fixed subphase and never child output',async()=>{const {publicFailure}=await import('./core-x-container-preflight.mjs');const e=Object.assign(new Error('synthetic-private-output'),{installerStep:'ownership',stdout:'synthetic-secret',stderr:'synthetic-secret',status:1});const result=publicFailure('installer',e);assert.equal(result.installerStep,'ownership');assert.doesNotMatch(JSON.stringify(result),/synthetic/);assert.equal(publicFailure('installer',{installerStep:'synthetic-secret'}).installerStep,undefined);});
