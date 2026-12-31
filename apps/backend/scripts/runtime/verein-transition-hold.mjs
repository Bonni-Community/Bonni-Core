#!/usr/bin/env node
import fs from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {assertVereinRootProcess,issueVereinRootCommand,validateVereinCommand} from './verein-transition-root-issuer.mjs';

// The container exists before its measured namespace enters the signed plan.
// Waiting grants no DB/config import or execution authority.
try{
 assertVereinRootProcess();const [command,operationId,...extra]=process.argv.slice(2);
 if(extra.length||!['rehearse','promote'].includes(command))throw Object.assign(new Error(),{code:'VEREIN_TRANSITION_COMMAND_INVALID'});
 validateVereinCommand(command,operationId);
 const deadline=Date.now()+15*60*1000;let verified=false;
 while(Date.now()<deadline){
  if(!verified){
   try{await fs.access('/run/bonni-transition/transition-intent.json');await fs.access('/run/bonni-transition/supervisor-plan.json');await issueVereinRootCommand(command,operationId);verified=true;}
   catch(error){if(error?.code!=='ENOENT')throw error;}
  }
  await delay(500);
 }
 throw Object.assign(new Error(),{code:'VEREIN_TRANSITION_HOLDER_DEADLINE_EXCEEDED'});
}catch(error){process.stderr.write((/^[A-Z0-9_]+$/.test(error?.code||'')?error.code:'VEREIN_TRANSITION_HOLDER_FAILED')+'\n');process.exitCode=1;}
