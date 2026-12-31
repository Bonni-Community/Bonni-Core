/** Run updater-tool acceptance in a separately signed disposable Core distribution. */
import {spawn} from 'node:child_process';
import {writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {createIntegrityTestRuntime} from './integrity-test-runtime.ts';

const addon=process.env.BONNI_UPDATE_TOOL_ADDON_ROOT,pgBin=process.env.BONNI_RESTORE_TEST_PG_BIN;
if(!addon||!path.isAbsolute(addon))throw Error('BONNI_UPDATE_TOOL_ADDON_ROOT_REQUIRED');
if(!pgBin||!path.isAbsolute(pgBin))throw Error('BONNI_RESTORE_TEST_PG_BIN_REQUIRED');
await rm(new URL('../docs/verification/core-update-tool-flow-result.json',import.meta.url),{force:true});
console.info('Preparing separately signed disposable Core test distribution.');
const runtime=await createIntegrityTestRuntime('integration');
let failure:unknown;
try{
 await runtime.startupSmoke();console.info('Signed startup and fail-closed checks passed; running native update flow.');
 const chunks:Buffer[]=[];let bytes=0;
 const code=await new Promise<number|null>((resolve,reject)=>{
  const child=spawn(process.execPath,['--import','tsx','--test','tests/core-update-tool-flow.integration.ts'],{cwd:runtime.root,env:{...runtime.environment,BONNI_UPDATE_TOOL_ADDON_ROOT:addon,BONNI_RESTORE_TEST_PG_BIN:pgBin,BONNI_UPDATE_TOOL_MANAGED_NATIVE_BACKUP:process.env.BONNI_UPDATE_TOOL_MANAGED_NATIVE_BACKUP||'0'},stdio:['ignore','pipe','pipe']});
  const timeout=setTimeout(()=>child.kill('SIGTERM'),270000);
  for(const stream of [child.stdout,child.stderr])stream.on('data',(value:Buffer)=>{bytes+=value.length;if(bytes<=8*1024*1024)chunks.push(value);else child.kill('SIGTERM');});
  child.once('error',error=>{clearTimeout(timeout);reject(error);});child.once('close',status=>{clearTimeout(timeout);resolve(status);});
 });
 const output=Buffer.concat(chunks).toString('utf8');await writeFile(path.join(runtime.root,'docs/verification/core-update-tool-flow.log'),output);
 if(code!==0||bytes>8*1024*1024){console.error(output.slice(-16000));throw Error('CORE_UPDATE_TOOL_FLOW_FAILED');}
 const resultFile=path.join(runtime.root,'docs/verification/core-update-tool-flow-result.json');
 const result=JSON.parse(await readFile(resultFile,'utf8'));
 result.integrityStartup=JSON.parse(await readFile(path.join(runtime.root,'docs/verification/integrity-startup-result.json'),'utf8'));
 await writeFile(resultFile,JSON.stringify(result,null,2)+'\n');
 console.info('Core update tool flow: passed (real HTTP, PostgreSQL and files; controlled Docker port).');
}catch(error){
 failure=error;process.exitCode=1;
 const file=path.join(runtime.root,'docs/verification/core-update-tool-flow-result.json');
 const partial=await readFile(file,'utf8').then(value=>JSON.parse(value)).catch(()=>({}));
 await writeFile(file,JSON.stringify({...partial,schema:'bonni.core-update-tool-flow-acceptance/v1',ok:false,phase:'acceptance-failed',actualDockerDaemon:false,productionDataAccessed:false,published:false},null,2)+'\n');
}
finally{try{await runtime.exportVerification();}finally{await runtime.dispose();}}
if(failure)console.error(failure instanceof Error?failure.message:'CORE_UPDATE_TOOL_FLOW_FAILED');
else{
 const file=path.join(runtime.originalRoot,'docs/verification/core-update-tool-flow-result.json');
 const result=JSON.parse(await readFile(file,'utf8'));
 result.cleanup={fixtureProcessesStopped:true,postgresStopped:true,fixtureDataRemoved:true,separatelySignedRuntimeRemoved:true};
 await writeFile(file,JSON.stringify(result,null,2)+'\n');
}
