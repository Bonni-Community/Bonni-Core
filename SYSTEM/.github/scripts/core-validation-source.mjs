// Verification-only local metadata commit. This file never writes to a remote.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,chmod} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,join} from 'node:path';
import {parseCorePublicationPlan,readCorePublicationVersion,publicationImageVersion} from './core-publication-plan.mjs';
import {stampPublicationFiles} from './core-publication-stamp.mjs';
import {VERIFICATION_REF} from './core-delegated-preflight.mjs';
const ROOT=fileURLToPath(new URL('../../',import.meta.url)),hash=b=>createHash('sha256').update(b).digest('hex');
const git=args=>execFileSync('git',args,{cwd:ROOT,encoding:'utf8',maxBuffer:32*1024*1024,env:Object.fromEntries(Object.entries(process.env).filter(([key])=>['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL','TZ'].includes(key)))}).trim();
function admitted(){assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.GITHUB_REPOSITORY,'Bonni-Community/Bonni-Core');assert.equal(process.env.GITHUB_REF,VERIFICATION_REF);}
export async function prepareVerificationSource(profile){
 admitted();assert.ok(['direct-default','delegated-target','delegated-arm64'].includes(profile));
 const base=process.env.GITHUB_SHA;assert.match(base,/^[a-f0-9]{40}$/u);assert.equal(git(['rev-parse','HEAD']),base);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
 const sourceVersion=await readCorePublicationVersion(ROOT);assert.equal(sourceVersion,'0.1.24');
 const {inspectCheckoutSource}=await import('./core-delegated-publish.mjs');const before=await inspectCheckoutSource(base,ROOT);
 let sourceCommit=base,plan;
 if(profile!=='direct-default'){
  plan=parseCorePublicationPlan({schema:'bonni.core-publication-plan/v1',sourceVersion,version:profile==='delegated-target'?'0.1.25':sourceVersion,releaseNotes:profile==='delegated-target'?'Geprüfte Veröffentlichung 0.1.25.\nEigener Veröffentlichungstext bleibt vollständig erhalten.':'Bonni Core 0.1.24 – vorhandenen Installer auf nativem ARM64 prüfen.',platforms:profile==='delegated-target'?['linux/amd64','linux/arm64']:['linux/arm64']});
  const files=[];for(const entry of before.files)files.push({...entry,bytes:await readFile(join(ROOT,entry.path))});
  const stamped=stampPublicationFiles(files,plan,sourceVersion),previous=new Map(files.map(f=>[f.path,f.sha256])),changed=[];
  for(const entry of stamped)if(previous.get(entry.path)!==entry.sha256){const file=join(ROOT,entry.path);await mkdir(resolve(file,'..'),{recursive:true});await writeFile(file,entry.bytes);await chmod(file,entry.mode==='100755'?0o755:0o644);changed.push(entry.path);}
  assert.ok(changed.length>0);git(['add','--force','--',...changed]);git(['-c','user.name=Bonni isolated verification','-c','user.email=verification@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-m','Synthetic metadata verification fixture '+profile]);
  sourceCommit=git(['rev-parse','HEAD']);assert.equal(git(['rev-parse','HEAD^']),base);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
 }
 const after=await inspectCheckoutSource(sourceCommit,ROOT),version=await readCorePublicationVersion(ROOT);assert.equal(version,plan?.version??sourceVersion);
 const proof={schema:'bonni.synthetic-verification-source/v1',profile,baseCommit:base,derivedCommit:sourceCommit,sourceVersion,targetVersion:version,sourceInventorySha256:after.sha256,baseInventorySha256:before.sha256,plan:plan??null,remoteSourceModified:false,productionPublished:false};
 await mkdir(join(ROOT,'ci-core'),{recursive:true});await writeFile(join(ROOT,'ci-core/verification-source.json'),JSON.stringify(proof,null,2)+'\n');
 if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,'source_commit='+sourceCommit+'\nversion='+version+'\nimage_version='+publicationImageVersion(version)+'\n',{flag:'a'});
 console.info(JSON.stringify(proof));return proof;
}
export async function verifyPlannedAggregateSimulation(){
 admitted();const source=JSON.parse(await readFile(join(ROOT,'ci-core/verification-source.json'),'utf8'));assert.equal(source.profile,'delegated-target');assert.equal(source.targetVersion,'0.1.25');
 const {aggregateInstallationRecord,installerFiles}=await import('./core-delegated-publish.mjs');
 const context={commit:source.derivedCommit,sourceInventorySha256:source.sourceInventorySha256,requestId:'00000000-0000-4000-8000-000000000001',runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT};
 const entries=source.plan.platforms.map(platform=>{const n=installerFiles(platform);return{platform,name:n.name,receiptName:n.receiptName,sha256:hash(Buffer.from('synthetic receipt '+platform)),sizeBytes:1};});
 const record=aggregateInstallationRecord(context,entries,source.plan);assert.deepEqual(record.platforms,['linux/amd64','linux/arm64']);
 const proof={schema:'bonni.synthetic-platform-aggregate-simulation/v1',passed:true,version:source.targetVersion,releaseNotes:source.plan.releaseNotes,record,syntheticReceiptSimulation:true,actualArm64ForThisVersionAsserted:false,productionPublished:false};
 await writeFile(join(ROOT,'ci-core/planned-aggregate-simulation.json'),JSON.stringify(proof,null,2)+'\n');console.info(JSON.stringify(proof));return proof;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){try{if(process.argv[2]==='prepare'&&process.argv.length===4)await prepareVerificationSource(process.argv[3]);else if(process.argv[2]==='aggregate'&&process.argv.length===3)await verifyPlannedAggregateSimulation();else throw Error('VERIFICATION_ARGUMENTS_INVALID');}catch{console.error('ISOLATED_VERIFICATION_SOURCE_REJECTED');process.exitCode=1;}}
