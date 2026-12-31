import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {assertVereinRootProcess,assertVereinRootCommand,assertVereinWriterFence} from './verein-transition-root-issuer.mjs';
import {transitionDigest} from './verein-dev43-transition-contract.mjs';
const fail=code=>{throw Object.assign(new Error(code),{code});};

/** Only this Root-issued private pipe crosses into the ordinary lifecycle UID.
 * Business imports execute as1000, never with the migration administration URL. */
export async function runVereinNormalLifecycle(command,packageManifest){
 assertVereinRootProcess();const authority=assertVereinRootCommand(command);await assertVereinWriterFence(command);
 const childFile=path.join(authority.original.root,'apps/backend/scripts/runtime/verein-transition-lifecycle-child.mjs');
 const stat=await fs.readFile('/proc/self/stat','utf8'),startTicks=stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/)[19];
 const nonce=randomBytes(32).toString('hex');
 const request={schema:'bonni.verein-private-lifecycle-request/v1',nonce,parentPid:process.pid,parentStartTicks:startTicks,command:command.command,operationId:command.operationId,intentSha256:command.intentSha256,envelope:authority.envelope,packageManifest};
 const child=spawn(process.execPath,[childFile],{cwd:path.join(authority.original.root,'apps/backend'),uid:1000,gid:1000,env:{...process.env,HOME:'/home/node'},stdio:['ignore','pipe','pipe','pipe','pipe']});
 const limit=256*1024;let output='',diagnosticBytes=0,interrupted=null,checking=false;
 child.stdio[4].on('data',bytes=>{output+=bytes.toString('utf8');if(Buffer.byteLength(output)>limit){interrupted='VEREIN_TRANSITION_LIFECYCLE_RESULT_LIMIT';child.kill('SIGTERM');}});
 for(const stream of [child.stdout,child.stderr])stream.on('data',bytes=>{diagnosticBytes+=bytes.length;if(diagnosticBytes>limit){interrupted='VEREIN_TRANSITION_LIFECYCLE_DIAGNOSTIC_LIMIT';child.kill('SIGTERM');}});
 const timer=setInterval(async()=>{if(checking)return;checking=true;try{await assertVereinWriterFence(command);}catch{interrupted='VEREIN_TRANSITION_LIFECYCLE_FENCE_WITHDRAWN';child.kill('SIGTERM');}finally{checking=false;}},1000);
 const deadline=setTimeout(()=>{interrupted='VEREIN_TRANSITION_LIFECYCLE_DEADLINE';child.kill('SIGTERM');},180000);
 try{
  child.stdio[3].on('error',()=>{interrupted='VEREIN_TRANSITION_LIFECYCLE_PIPE_CLOSED';child.kill('SIGTERM');});
  child.stdio[3].end(JSON.stringify(request)+'\n');
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  if(interrupted)fail(interrupted);if(code!==0)fail('VEREIN_TRANSITION_NORMAL_LIFECYCLE_FAILED');
  let value;try{value=JSON.parse(output);}catch{fail('VEREIN_TRANSITION_LIFECYCLE_RESULT_INVALID');}
  if(Object.keys(value).sort().join(',')!=='appTreeSha256,intentSha256,lifecycleSha256,nonce,operationId,schema'||value.schema!=='bonni.verein-private-lifecycle-result/v1'||value.nonce!==nonce||value.operationId!==command.operationId||value.intentSha256!==command.intentSha256||value.appTreeSha256!==authority.authorization.intent.targetEvidence.appTreeSha256||!/^[a-f0-9]{64}$/.test(value.lifecycleSha256||''))fail('VEREIN_TRANSITION_LIFECYCLE_RESULT_INVALID');
  await assertVereinWriterFence(command);return Object.freeze({schema:'bonni.verein-normal-lifecycle-receipt/v1',operationId:command.operationId,intentSha256:command.intentSha256,appTreeSha256:value.appTreeSha256,lifecycleSha256:value.lifecycleSha256,receiptSha256:transitionDigest(value),uid:1000,gid:1000});
 }finally{clearInterval(timer);clearTimeout(deadline);if(child.exitCode===null)child.kill('SIGTERM');}
}
