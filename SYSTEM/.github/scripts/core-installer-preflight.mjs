// Verification harness only: package and execute the existing finished installer.
// It receives only isolated synthetic images, never a production signing key.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {cp,mkdir,readFile,writeFile,readdir,lstat,mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createReadStream} from 'node:fs';
import {platformDescriptor} from '../../apps/backend/scripts/deployment/core-x-container/platform-contract.mjs';
const ROOT=fileURLToPath(new URL('../../',import.meta.url)),ID=/^sha256:[a-f0-9]{64}$/u;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fileHash(file){const hash=createHash('sha256');for await(const bytes of createReadStream(file))hash.update(bytes);return hash.digest('hex');}
async function files(root,prefix=''){
 const result=[];
 for(const name of (await readdir(join(root,prefix))).sort()){
  const relative=prefix?prefix+'/'+name:name,stat=await lstat(join(root,relative));
  assert.ok(!stat.isSymbolicLink());
  if(stat.isDirectory())result.push(...await files(root,relative));
  else{assert.ok(stat.isFile()&&stat.nlink===1);result.push(relative);}
 }
 return result;
}
export async function verifyExistingOfflineInstaller(options,deps={}){
 const target=platformDescriptor(options.platform),version=options.version;
 assert.match(version,/^[0-9A-Za-z.+-]{1,100}$/u);assert.equal(process.platform,'linux');assert.equal(process.arch,target.nodeArch);
 assert.equal(options.verification,true);assert.match(options.signedImage,ID);
 const env={...options.env,COMPOSE_PROJECT_NAME:'bonni-offline-proof-'+randomBytes(12).toString('hex'),BONNI_CONTAINER_PLATFORM:target.platform};
 const run=deps.run??((binary,args,timeout=120000)=>execFileSync(binary,args,{env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout,maxBuffer:8*1024*1024}).trim());
 const docker=(args,timeout)=>run('docker',['--host',env.DOCKER_HOST,...args],timeout);
 const inspect=image=>JSON.parse(docker(['image','inspect',image]))[0];
 const images={core:options.signedImage,database:options.databaseImage,proxy:options.proxyImage},ids={};
 for(const [role,image]of Object.entries(images)){
  const value=inspect(image);assert.match(value.Id,ID);assert.equal(value.Os,'linux');assert.equal(value.Architecture,target.architecture);ids[role]=value.Id;
 }
 assert.equal(docker(['container','ls','-aq','--filter','label=com.docker.compose.project='+env.COMPOSE_PROJECT_NAME]),'');
 assert.equal(docker(['volume','ls','-q','--filter','label=com.docker.compose.project='+env.COMPOSE_PROJECT_NAME]),'');
 const temporary=await mkdtemp(join(tmpdir(),'bonni-offline-installer-proof-')),bundle=join(temporary,'Bonni-Core'),archive=join(temporary,'installer.zip'),extracted=join(temporary,'extracted');
 let cleanupReady=false,result,step='bundle';
 try{
  await mkdir(join(bundle,'images'),{recursive:true});
  const source=deps.sourceRoot??join(ROOT,'deploy/core-x'),preserved={};
  for(const name of ['install.sh','install-app.sh','compose.yaml','nginx.conf','settings.env.example','README-DE.md']){
   await cp(join(source,name),join(bundle,name),{errorOnExist:true,force:false});preserved[name]=digest(await readFile(join(source,name)));
  }
  await cp(join(source,'addon-isolation'),join(bundle,'addon-isolation'),{recursive:true,dereference:false,errorOnExist:true,force:false});
  const signedManifest=await readFile(options.signedManifest);assert.ok(!signedManifest.includes(Buffer.from('PRIVATE KEY')));await writeFile(join(bundle,'CORE-INTEGRITY.json'),signedManifest);
  step='image-export';
  for(const [role,id]of Object.entries(ids)){
   const tar=join(temporary,role+'.tar');docker(['image','save','--output',tar,id],10*60000);
   run('gzip',['-n',tar],10*60000);await cp(tar+'.gz',join(bundle,'images',role+'.tar.gz'));
  }
  await writeFile(join(bundle,'release.env'),['BONNI_CORE_IMAGE='+ids.core,'BONNI_CORE_IMAGE_ID='+ids.core,'BONNI_DATABASE_IMAGE='+images.database,'BONNI_DATABASE_IMAGE_ID='+ids.database,'BONNI_PROXY_IMAGE='+images.proxy,'BONNI_PROXY_IMAGE_ID='+ids.proxy,'SYSTEM_VERSION='+version,'BONNI_CONTAINER_PLATFORM='+target.platform,''].join('\n'));
  step='archive';
  const checks=[];for(const name of await files(bundle))checks.push(await fileHash(join(bundle,name))+'  '+name);
  await writeFile(join(bundle,'SHA256SUMS'),checks.join('\n')+'\n');
  run('python3',['-c',`import pathlib,zipfile,sys,stat
r=pathlib.Path(sys.argv[1]);p=pathlib.Path(sys.argv[2])
with zipfile.ZipFile(p,'w') as z:
 for f in sorted(r.rglob('*')):
  if f.is_file(): z.write(f,r.name+'/'+str(f.relative_to(r)),compress_type=zipfile.ZIP_STORED if f.suffix=='.gz' else zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(p) as z:
 assert z.testzip() is None
 for n in z.namelist():
  f=r.parent/n;assert z.read(n)==f.read_bytes();assert (z.getinfo(n).external_attr>>16)&0o777==stat.S_IMODE(f.stat().st_mode)
`,bundle,archive],120000);
  step='unpack';
  await mkdir(extracted);run('python3',['-c',`import pathlib,zipfile,sys,os
r=pathlib.Path(sys.argv[2]).resolve()
with zipfile.ZipFile(sys.argv[1]) as z:
 for n in z.namelist():
  p=r/n;assert p.resolve().is_relative_to(r);assert not pathlib.PurePosixPath(n).is_absolute();p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(z.read(n));os.chmod(p,(z.getinfo(n).external_attr>>16)&0o777)
`,archive,extracted],120000);
  const directory=join(extracted,'Bonni-Core');for(const[name,hash]of Object.entries(preserved))assert.equal(digest(await readFile(join(directory,name))),hash);
  step='configuration';
  env.BONNI_ADDON_SECCOMP_FILE=join(directory,'addon-isolation',target.seccompFile);
  await mkdir(join(directory,'.secrets'),{mode:0o700});await writeFile(join(directory,'.secrets/admin-password'),'Synthetic-Offline-Installer!'+randomBytes(12).toString('hex'),{mode:0o600});
  await writeFile(join(directory,'.env'),'BONNI_ADDON_ISOLATION_ABI=4\nBONNI_HTTP_BIND=127.0.0.1\nBONNI_HTTP_PORT=0\nBONNI_SYSTEM_NAME=Synthetic-Offline-Installer\n');
  const compose=['compose','--project-name',env.COMPOSE_PROJECT_NAME,'--project-directory',directory,'--env-file',join(directory,'.env'),'--env-file',join(directory,'release.env'),'--env-file',join(directory,'.resolved-images.env'),'-f',join(directory,'compose.yaml'),'-f',join(directory,'addon-isolation/compose-abi4.yaml')];
  cleanupReady=true;
  // The actual same install.sh is executed. No alternative bootstrap is created.
  step='install';
  run('sudo',['--preserve-env=DOCKER_HOST,COMPOSE_PROJECT_NAME,BONNI_CONTAINER_PLATFORM','bash','-c','cd -- "$1" && exec bash install.sh offline','installer',directory],30*60000);
  // Match the existing production smoke: installer-owned private result files
  // are made readable by this disposable verification owner before Compose.
  step='ownership';
  run('sudo',['chown',`${process.getuid()}:${process.getgid()}`,join(directory,'.resolved-images.env'),join(directory,'.addon-host-policy.json')]);
  step='probe';
  const address=docker([...compose,'port','core','8080']);assert.match(address,/^127\.0\.0\.1:[1-9][0-9]*$/u);
  run(process.execPath,[join(source,'smoke-probe.mjs'),'http://'+address,join(directory,'.secrets/admin-password'),join(temporary,'identity.json'),'create'],120000);
  step='restart';
  docker([...compose,'restart','core'],120000);docker([...compose,'up','-d','--wait','--wait-timeout','180','core','proxy'],240000);
  step='resume';
  const resumed=docker([...compose,'port','core','8080']);assert.match(resumed,/^127\.0\.0\.1:[1-9][0-9]*$/u);
  run(process.execPath,[join(source,'smoke-probe.mjs'),'http://'+resumed,join(directory,'.secrets/admin-password'),join(temporary,'identity.json'),'resume'],120000);
  result={schema:'bonni.synthetic-offline-installer-proof/v1',passed:true,version,platform:target.platform,existingInstallerBytesPreserved:true,installerFiles:preserved,archiveReadbackVerified:true,offlineInstallerSmokePassed:true,restartPersistencePassed:true,archiveSha256:await fileHash(archive),imageIds:ids,productionKeyUsed:false,productionPublished:false};
 }catch(error){
  error.installerStep=step;throw error;
 }finally{
  try{
   if(cleanupReady){
    const directory=join(extracted,'Bonni-Core');docker(['compose','--project-name',env.COMPOSE_PROJECT_NAME,'--project-directory',directory,'--env-file',join(directory,'.env'),'--env-file',join(directory,'release.env'),'-f',join(directory,'compose.yaml'),'-f',join(directory,'addon-isolation/compose-abi4.yaml'),'down','--volumes','--remove-orphans'],240000);
    assert.equal(docker(['container','ls','-aq','--filter','label=com.docker.compose.project='+env.COMPOSE_PROJECT_NAME]),'');assert.equal(docker(['volume','ls','-q','--filter','label=com.docker.compose.project='+env.COMPOSE_PROJECT_NAME]),'');
   }
  }catch{throw Object.assign(new Error('CLEANUP_UNCONFIRMED'),{code:'CLEANUP_UNCONFIRMED'});}
  finally{await rm(temporary,{recursive:true,force:true});}
 }
 return result;
}
