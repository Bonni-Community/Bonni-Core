// Signature verification precedes argv/stdin and any mutable state access.
import {CORE_INTEGRITY_RECEIPT} from '../../../apps/backend/dist/system/integrity/core-integrity-bootstrap.js';
import {CORE_X_MANAGED_RUNNABLE} from '../../../apps/backend/src/system/update-runner/deployment-profile.mjs';
import {managedComposeTemplate,parseManagedReleaseEnvironment,validateManagedDraft} from './profile-contract.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
const mode=process.argv[2];
if(process.argv.length!==3||!['template','template18','identity','release','preflight','deployment-info'].includes(mode))throw Error('MANAGED_PROFILE_CLI_ARGUMENTS_INVALID');
if(mode==='template'||mode==='template18')console.log(JSON.stringify(managedComposeTemplate(mode==='template18'?18:16)));
else if(mode==='deployment-info'){
 if(!CORE_X_MANAGED_RUNNABLE||process.getuid()!==0||process.env.COMPOSE_PROJECT_NAME!==managedComposeTemplate().name)throw Error('MANAGED_PROFILE_DEPLOYMENT_INFO_FORBIDDEN');
 const fd=await fs.open('/var/lib/bonni-active-release/active-release.env',constants.O_RDONLY|constants.O_NOFOLLOW);let text;
 try{const state=await fd.stat();if(!state.isFile()||state.nlink!==1||state.mode&0o077||state.size>1024)throw Error('MANAGED_PROFILE_ACTIVE_RELEASE_UNSAFE');text=await fd.readFile('utf8');}finally{await fd.close();}
 const match=/^SYSTEM_IMAGE=([a-z0-9-]+-system:active)\nSYSTEM_VERSION=(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\n$/.exec(text);
 if(!match||match[1]!==managedComposeTemplate().name+'-system:active')throw Error('MANAGED_PROFILE_ACTIVE_RELEASE_INVALID');
 console.log(JSON.stringify({image:match[1],version:match[2]}));
}
else if(mode==='identity'){
 const majors=[];
 for(const tool of ['pg_dump','pg_restore','psql']){
  const {stdout}=await promisify(execFile)('/usr/local/bin/'+tool,['--version'],{timeout:10000,maxBuffer:16384});
  const match=/\(PostgreSQL\) (16|18)(?:\.|\s|$)/.exec(stdout);if(!match)throw Error('MANAGED_PROFILE_CLIENT_MAJOR_INVALID');majors.push(Number(match[1]));
 }
 if(new Set(majors).size!==1)throw Error('MANAGED_PROFILE_CLIENT_MAJOR_MISMATCH');
 console.log(JSON.stringify({profile:'core-x-managed/v1',version:CORE_INTEGRITY_RECEIPT.version,postgresMajor:majors[0],admitted:CORE_X_MANAGED_RUNNABLE}));
}else{
 const chunks=[];let size=0;for await(const chunk of process.stdin){size+=chunk.length;if(size>1024*1024)throw Error('MANAGED_PROFILE_INPUT_TOO_LARGE');chunks.push(chunk);}
 const text=Buffer.concat(chunks).toString('utf8');console.log(JSON.stringify(mode==='release'?parseManagedReleaseEnvironment(text):validateManagedDraft(JSON.parse(text))));
}
