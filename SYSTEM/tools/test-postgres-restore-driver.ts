import { spawn } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),chunks:Buffer[]=[];
const status=await new Promise<number|null>((resolve,reject)=>{
  const child=spawn(process.execPath,['--import','tsx','--test','tests/postgres-restore-driver.integration.ts'],{cwd:root,env:process.env,stdio:['ignore','pipe','pipe']});
  const deadline=setTimeout(()=>child.kill('SIGTERM'),180000);
  for(const stream of [child.stdout,child.stderr])stream.on('data',(chunk:Buffer)=>{chunks.push(chunk);process.stdout.write(chunk);});
  child.once('error',error=>{clearTimeout(deadline);reject(error);});child.once('close',code=>{clearTimeout(deadline);resolve(code);});
});
await mkdir(path.join(root,'docs/verification'),{recursive:true});await writeFile(path.join(root,'docs/verification/postgres-restore-driver.log'),Buffer.concat(chunks).toString('utf8'));
if(status!==0)throw Error('POSTGRES_RESTORE_DRIVER_ACCEPTANCE_FAILED');
