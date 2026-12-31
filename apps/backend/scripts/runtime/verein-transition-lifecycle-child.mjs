#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifyVereinTransitionIntent,VEREIN_PAIR,transitionDigest} from './verein-dev43-transition-contract.mjs';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const backendRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');

async function rootPipeRequest(){
 if(process.platform!=='linux'||process.getuid?.()!==1000||process.geteuid?.()!==1000||process.getgid?.()!==1000||process.getegid?.()!==1000||process.env.NODE_OPTIONS||process.execArgv.length)fail('VEREIN_TRANSITION_ORDINARY_LIFECYCLE_UID_REQUIRED');
 const pipe=fs.fstatSync(3),reply=fs.fstatSync(4);
 if((!pipe.isFIFO()&&!pipe.isSocket())||(!reply.isFIFO()&&!reply.isSocket())||pipe.uid!==0||reply.uid!==0)fail('VEREIN_TRANSITION_ROOT_PIPE_REQUIRED');
 const status=await fsp.readFile('/proc/'+process.ppid+'/status','utf8');
 if(!/^Uid:\s+0\s+0\s+0\s+0$/m.test(status)||!/^Gid:\s+0\s+0\s+0\s+0$/m.test(status))fail('VEREIN_TRANSITION_ROOT_PARENT_REQUIRED');
 const argv=(await fsp.readFile('/proc/'+process.ppid+'/cmdline','utf8')).split('\0').filter(Boolean);
 if(argv.length!==4||path.resolve(argv[1])!==path.join(backendRoot,'scripts/runtime/verein-transition-cli.mjs')||!['rehearse','promote'].includes(argv[2]))fail('VEREIN_TRANSITION_PROTECTED_PARENT_REQUIRED');
 const data=await new Promise((resolve,reject)=>{let text='';const input=fs.createReadStream(null,{fd:3,autoClose:false});const timer=setTimeout(()=>{input.destroy();reject(Object.assign(new Error(),{code:'VEREIN_TRANSITION_ROOT_PIPE_TIMEOUT'}));},10000);input.on('data',bytes=>{text+=bytes.toString('utf8');if(Buffer.byteLength(text)>64*1024*1024)input.destroy(Object.assign(new Error(),{code:'VEREIN_TRANSITION_ROOT_PIPE_LIMIT'}));});input.once('error',reject);input.once('end',()=>{clearTimeout(timer);resolve(text);});});
 let request;try{request=JSON.parse(data);}catch{fail('VEREIN_TRANSITION_ROOT_PIPE_FORMAT_INVALID');}
 if(Object.keys(request).sort().join(',')!=='command,envelope,intentSha256,nonce,operationId,packageManifest,parentPid,parentStartTicks,schema'||request.schema!=='bonni.verein-private-lifecycle-request/v1'||request.parentPid!==process.ppid||request.command!==argv[2]||request.operationId!==argv[3]||!/^[a-f0-9]{64}$/.test(request.nonce||''))fail('VEREIN_TRANSITION_ROOT_PIPE_BINDING_INVALID');
 const stat=await fsp.readFile('/proc/'+process.ppid+'/stat','utf8');
 if(stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/)[19]!==request.parentStartTicks)fail('VEREIN_TRANSITION_ROOT_PARENT_CHANGED');
 return request;
}

async function execute(){
 const request=await rootPipeRequest();
 // No private configuration, database or App imports precede the Root pipe,
 // original integrity and purpose-separated RELEASE verification.
 const {CORE_INTEGRITY_RECEIPT:original}=await import('../../dist/system/integrity/core-integrity-bootstrap.js');
 const h=await import('../apps/app-package.mjs'),trustedKeys=await h.loadAppTrust(path.join(original.root,'apps/APP-INSTALL-TRUST.json'));
 const authorization=verifyVereinTransitionIntent(request.envelope,{trustedKeys}),intent=authorization.intent;
 const core=await h.readFile(path.join(original.root,'CORE-INTEGRITY.json'),32*1024*1024);
 if(original.version!==VEREIN_PAIR.coreTo||authorization.intentSha256!==request.intentSha256||intent.operationId!==request.operationId||h.sha256(core)!==intent.targetEvidence.coreIntegritySha256||transitionDigest(JSON.parse(core.toString()).payload)!==intent.targetEvidence.coreProgramSha256||original.keyId!==intent.targetEvidence.coreKeyId)fail('VEREIN_TRANSITION_TARGET_CHANGED');
 const {resolveBonniProjectRoot}=await import('../../dist/platform/module-manager/project-root.js');
 const destination=path.join(resolveBonniProjectRoot(),'app/stueberlapp');
 const checked=await h.verifyInstalledApp({packageManifest:request.packageManifest,appRoot:destination,trustedKeys,coreVersion:VEREIN_PAIR.coreTo});
 if(checked.moduleKey!==VEREIN_PAIR.moduleKey||checked.manifest.version!==VEREIN_PAIR.appTo||checked.manifest.treeSha256!==intent.targetEvidence.appTreeSha256||checked.manifestSha256!==intent.targetEvidence.appEnvelopeSha256||checked.manifest.releaseSequence!==intent.targetEvidence.releaseSequence||!checked.packageManifest.signatures.some(s=>s.scope==='RELEASE'&&s.keyId===intent.targetEvidence.appReleaseKeyId)||!checked.packageManifest.signatures.some(s=>s.scope==='APP:STUEBERLAPP'&&s.keyId===intent.targetEvidence.appKeyId))fail('VEREIN_TRANSITION_APP_SIGNATURE_BINDING_INVALID');
 const [{prepareModuleInstallationProvenance},{installModulePackage,activateModulePackage},{initializeDatabaseRouting,disconnectPrismaClients},{deactivateRuntimeModule},{closeCoreLogging}]=await Promise.all([
  import('../../dist/platform/module-manager/security/module-execution-policy.js'),import('../../dist/platform/module-manager/install/module-install.service.js'),import('../../dist/core/database/database.js'),import('../../dist/platform/module-manager/loader/index.js'),import('../../dist/core/logger/logger.js'),
 ]);
 await initializeDatabaseRouting();const provenance=await prepareModuleInstallationProvenance(checked,{destination,archiveSha256:intent.targetEvidence.appArchiveSha256});let committed=false;
 try{
  const lifecycle=await provenance.run(async()=>{const installed=await installModulePackage(VEREIN_PAIR.moduleKey);if(installed.ok!==true)fail('VEREIN_TRANSITION_NORMAL_INSTALL_FAILED');const activated=await activateModulePackage(VEREIN_PAIR.moduleKey);if(activated.ok!==true||activated.runtime?.status!=='loaded')fail('VEREIN_TRANSITION_NORMAL_ACTIVATION_FAILED');return {installed,activated};});
  await provenance.commit();committed=true;
  return {schema:'bonni.verein-private-lifecycle-result/v1',nonce:request.nonce,operationId:request.operationId,intentSha256:request.intentSha256,appTreeSha256:intent.targetEvidence.appTreeSha256,lifecycleSha256:transitionDigest(lifecycle)};
 }finally{if(!committed)await provenance.rollback();try{await deactivateRuntimeModule(VEREIN_PAIR.moduleKey);}finally{try{await disconnectPrismaClients();}finally{closeCoreLogging();}}}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 try{fs.writeSync(4,JSON.stringify(await execute())+'\n');}
 catch(error){process.stderr.write((/^[A-Z0-9_]+$/.test(error?.code||'')?error.code:'VEREIN_TRANSITION_LIFECYCLE_FAILED')+'\n');process.exitCode=1;}
}
