/** Actual Emergency server in a separately signed disposable distribution. */
import {spawn} from 'node:child_process';
import {writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createIntegrityTestRuntime} from './integrity-test-runtime.ts';
const runtime=await createIntegrityTestRuntime('integration');let failure:unknown;
try{
 await runtime.startupSmoke();
 const chunks:Buffer[]=[];let bytes=0;
 const code=await new Promise<number|null>((resolve,reject)=>{
  const child=spawn(process.execPath,['--import','tsx','--test','tests/core-x-emergency.integration.ts'],{cwd:runtime.root,env:{...runtime.environment,BONNI_CANDIDATE_TEST_PG16_BIN:process.env.BONNI_CANDIDATE_TEST_PG16_BIN,BONNI_CANDIDATE_TEST_PG18_BIN:process.env.BONNI_CANDIDATE_TEST_PG18_BIN,BONNI_EMERGENCY_TEST_MAJOR:process.env.BONNI_EMERGENCY_TEST_MAJOR||'16'},stdio:['ignore','pipe','pipe']});const timeout=setTimeout(()=>child.kill('SIGTERM'),180000);
  for(const stream of [child.stdout,child.stderr])stream.on('data',(value:Buffer)=>{bytes+=value.length;if(bytes<1024*1024)chunks.push(value);else child.kill('SIGTERM');});
  child.once('error',error=>{clearTimeout(timeout);reject(error);});child.once('close',status=>{clearTimeout(timeout);resolve(status);});
 });
 const output=Buffer.concat(chunks).toString();await writeFile(path.join(runtime.root,'docs/verification/core-x-emergency-'+(process.env.BONNI_EMERGENCY_TEST_MAJOR||'16')+'.log'),output);
 if(code!==0){console.error(output);throw Error('CORE_X_EMERGENCY_ACCEPTANCE_FAILED');}
 console.info('Managed Emergency native HTTP acceptance passed.');
}catch(error){failure=error;process.exitCode=1;await writeFile(path.join(runtime.root,'docs/verification/core-x-emergency-result.json'),JSON.stringify({ok:false,actualDockerDaemon:false,published:false})+'\n');}
finally{try{await runtime.exportVerification();}finally{await runtime.dispose();}}
if(failure)console.error(failure instanceof Error?failure.message:'CORE_X_EMERGENCY_ACCEPTANCE_FAILED');
