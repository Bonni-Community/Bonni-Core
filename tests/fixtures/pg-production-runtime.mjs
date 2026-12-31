import pg from 'pg';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';

/** Real, private same-major PostgreSQL16/18 test cluster; no product clients/schema or
 * system installation. Set BONNI_CANDIDATE_TEST_PG16_BIN to matching server/tools. */
export async function createProductionPgTestServer({major,binRoot,prefix='bonni-pg16-restore-'}={}){
  if(![16,18].includes(major))throw Error('TEST_PG_MAJOR_UNSUPPORTED');
  if(typeof binRoot!=='string'||!path.isAbsolute(binRoot))throw Error('TEST_PG16_BIN_REQUIRED');
  const directory=await mkdtemp(path.join(tmpdir(),prefix)),password=randomBytes(24).toString('hex'),user='restore_admin',connections=new Set();
  const tools={pgDump:path.join(binRoot,'pg_dump'),pgRestore:path.join(binRoot,'pg_restore'),psql:path.join(binRoot,'psql')};
  const listener=createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  let server,closed=false;
  const environment=database=>({...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG'))),CHECKPOINT_DISABLE:'1',PGHOST:'127.0.0.1',PGPORT:String(port),PGUSER:user,PGPASSWORD:password,PGDATABASE:database,PGSSLMODE:'disable'});
  async function run(command,args,database='postgres',capture=false){
    return new Promise((resolve,reject)=>{
      const child=spawn(command,args,{env:environment(database),stdio:['ignore',capture?'pipe':'ignore','pipe']});let diagnostic='',output='',killDeadline;
      child.stdout?.on('data',chunk=>{if(output.length<65536)output+=String(chunk);});
      child.stderr.on('data',chunk=>{if(diagnostic.length<16384)diagnostic+=String(chunk);});
      const deadline=setTimeout(()=>{child.kill('SIGTERM');killDeadline=setTimeout(()=>child.kill('SIGKILL'),3000);},30000);
      child.once('error',error=>{clearTimeout(deadline);clearTimeout(killDeadline);reject(error);});
      child.once('close',code=>{clearTimeout(deadline);clearTimeout(killDeadline);code===0?resolve(output):reject(Error('TEST_PG16_TOOL_FAILED:'+path.basename(command)+':'+code+':'+diagnostic.replaceAll(password,'[test-secret]')));});
    });
  }
  async function close(){
    if(closed)return;closed=true;const failures=[];
    for(const result of await Promise.allSettled([...connections].map(client=>client.end())))if(result.status==='rejected')failures.push(result.reason);
    if(server&&server.exitCode===null&&server.signalCode===null){
      const stopped=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGINT');const deadline=setTimeout(()=>server.kill('SIGKILL'),5000);await stopped;clearTimeout(deadline);
      if(server.signalCode==='SIGKILL')failures.push(Error('TEST_PG16_STOP_TIMEOUT'));
    }
    await rm(directory,{recursive:true,force:true});if(failures.length)throw new AggregateError(failures,'TEST_PG16_CLEANUP_FAILED');
  }
  try{
    for(const filename of [path.join(binRoot,'postgres'),path.join(binRoot,'initdb'),...Object.values(tools)])if(!new RegExp('PostgreSQL\\)?\\s+'+major+'\\.').test(await run(filename,['--version'],'postgres',true)))throw Error('TEST_PG16_TOOL_VERSION_MISMATCH');
    const secret=path.join(directory,'password');await writeFile(secret,password,{mode:0o600});
    await run(path.join(binRoot,'initdb'),['-D',path.join(directory,'pg'),'--username='+user,'--pwfile='+secret,'--auth=scram-sha-256','--locale=C','--encoding=UTF8','--no-instructions']);
    server=spawn(path.join(binRoot,'postgres'),['-D',path.join(directory,'pg'),'-h','127.0.0.1','-p',String(port),'-c','unix_socket_directories=','-c','max_prepared_transactions=8'],{env:environment('postgres'),stdio:['ignore','ignore','pipe']});
    await new Promise((resolve,reject)=>{let diagnostic='';const deadline=setTimeout(()=>reject(Error('TEST_PG16_START_TIMEOUT')),20000);server.stderr.on('data',chunk=>{diagnostic=(diagnostic+String(chunk)).slice(-16384);if(diagnostic.includes('ready to accept connections')){clearTimeout(deadline);resolve();}});server.once('error',error=>{clearTimeout(deadline);reject(error);});server.once('exit',code=>{clearTimeout(deadline);reject(Error('TEST_PG16_START_FAILED:'+code+':'+diagnostic.replaceAll(password,'[test-secret]')));});});
  }catch(error){await close();throw error;}
  return {directory,host:'127.0.0.1',port,user,password,tools,connections,run,close,
    maintenanceUrl:`postgresql://${user}:${password}@127.0.0.1:${port}/postgres?sslmode=disable`,
    async connect(database='postgres',role=user){const client=new pg.Client({host:'127.0.0.1',port,user:role,password,database,ssl:false,connectionTimeoutMillis:1000});client.on('error',()=>{});connections.add(client);try{await client.connect();return client;}catch(error){await client.end();connections.delete(client);throw error;}}
  };
}
