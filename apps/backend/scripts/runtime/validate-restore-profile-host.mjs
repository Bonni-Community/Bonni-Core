import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const fail=()=>{throw new Error('RESTORE_HOST_PROFILE_MUST_BE_PRIVATE_AND_OUTSIDE_RESTORE_ROOTS');};
export function validateDockerRestoreRuntimeGroup(profile){if(profile?.runtimeGid!==1000)throw new Error('RESTORE_DOCKER_RUNTIME_GID_REQUIRED');}
export async function validateDockerRestoreProfileHost(environment=process.env){
  const backend=await fs.realpath(environment.BONNI_BACKEND_ROOT);
  for(const name of ['BONNI_HOST_CONFIGURATION_ROOT','BONNI_HOST_RUN_SYSTEM_ROOT']){
    const root=await fs.realpath(environment[name]).catch(error=>error.code==='ENOENT'?path.resolve(environment[name]):Promise.reject(error)),relative=path.relative(root,backend);
    if(relative===''||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative))fail();
  }
  let value=environment.BONNI_RESTORE_PROFILE_HOST_FILE;
  if(value===undefined){const source=await fs.readFile(environment.BONNI_RUNTIME_ENV_FILE,'utf8'),lines=[...source.matchAll(/^\s*BONNI_RESTORE_PROFILE_HOST_FILE\s*=\s*(.*?)\s*$/gm)];if(lines.length>1)fail();value=lines[0]?.[1]||'';}
  if(!value)return{configured:false};
  if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);else if(/[\s#]/.test(value))fail();
  if(!path.isAbsolute(value)||/[\x00-\x1f$]/.test(value))fail();
  const stat=await fs.lstat(value);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(stat.mode&0o777)!==0o600||stat.uid!==0)fail();const actual=await fs.realpath(value);
  validateDockerRestoreRuntimeGroup(JSON.parse(await fs.readFile(value,'utf8')));
  for(const name of ['BONNI_HOST_PROJECT_ROOT','BONNI_HOST_RUN_SYSTEM_ROOT','BONNI_HOST_RUNTIME_ROOT','BONNI_HOST_CONFIGURATION_ROOT']){if(!environment[name])fail();const root=await fs.realpath(environment[name]).catch(error=>error.code==='ENOENT'?path.resolve(environment[name]):Promise.reject(error)),relative=path.relative(root,actual);if(relative===''||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative))fail();}
  return{configured:true};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{await validateDockerRestoreProfileHost();}catch{console.error('RESTORE_HOST_PROFILE_MUST_BE_PRIVATE_AND_OUTSIDE_RESTORE_ROOTS');process.exitCode=1;}}
