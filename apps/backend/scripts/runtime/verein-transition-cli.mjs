#!/usr/bin/env node
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertVereinRootProcess,issueVereinRootCommand,assertVereinWriterFence} from './verein-transition-root-issuer.mjs';

/** Fixed positional maintenance CLI. No paths, role, SQL or bypass switches. */
export async function runVereinTransitionCli(argv){
 assertVereinRootProcess();
 const verifyOnly=argv[0]==='verify';
 if(argv.length!==(verifyOnly?3:2))throw Object.assign(new Error('VEREIN_TRANSITION_COMMAND_INVALID'),{code:'VEREIN_TRANSITION_COMMAND_INVALID'});
 const command=verifyOnly?argv[1]:argv[0],operationId=verifyOnly?argv[2]:argv[1];
 const verified=await issueVereinRootCommand(command,operationId);
 if(verifyOnly)return verified;
 await assertVereinWriterFence(verified);
 const {executeVereinSupervisedCommand}=await import('./verein-dev43-transition.mjs');
 return executeVereinSupervisedCommand(verified);
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 try{const result=await runVereinTransitionCli(process.argv.slice(2));process.stdout.write(JSON.stringify(result)+'\n');}
 catch(error){process.stderr.write((/^[A-Z0-9_]+$/.test(error?.code||'')?error.code:'VEREIN_TRANSITION_COMMAND_FAILED')+'\n');process.exitCode=1;}
}
