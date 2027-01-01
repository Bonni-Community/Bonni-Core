// Pure metadata stamping shared by the client and the isolated Core checkout.
import {createHash} from 'node:crypto';
const CORE_PUBLICATION_PLAN_FILE='.release/core-x/PUBLICATION.json';
const VERSION=/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:[-+][0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const sourceHash=value=>createHash('sha256').update(value).digest('hex');
const sourceBlobHash=value=>createHash('sha1').update(Buffer.from('blob '+value.length+'\0')).update(value).digest('hex');
const WORKSPACES=['apps/api','packages/contracts','packages/http','apps/backend','apps/frontend','packages/sdk'];
const DEPENDENCIES=['dependencies','devDependencies','optionalDependencies','peerDependencies'];
export function stampPublicationFiles(files,plan,sourceVersion=plan?.sourceVersion){
 if(!plan||plan.schema!=='bonni.core-publication-plan/v1'||sourceVersion!==plan.sourceVersion||![plan.version,sourceVersion].every(value=>typeof value==='string'&&value.length<=100&&VERSION.test(value)))fail('CORE_PUBLICATION_PLAN_INVALID');
 const byPath=new Map(files.map(file=>[file.path,file]));
 const original=plan.sourceVersion,target=plan.version;
 function read(name){const file=byPath.get(name);if(!file)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');const text=file.bytes.toString('utf8');if(!Buffer.from(text).equals(file.bytes))fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');return text;}
 function json(name){try{const value=JSON.parse(read(name));if(!value||Object.getPrototypeOf(value)!==Object.prototype)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');return value;}catch{fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');}}
 function put(name,value){const bytes=Buffer.isBuffer(value)?value:Buffer.from(typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');const previous=byPath.get(name);const file={path:name,mode:previous?.mode??'100644',bytes,sizeBytes:bytes.length,sha256:sourceHash(bytes),gitSha:sourceBlobHash(bytes)};byPath.set(name,file);}
 const manifests=['package.json',...WORKSPACES.map(name=>name+'/package.json')].map(name=>[name,json(name)]);
 const internal=new Set(manifests.map(([,value])=>value.name));if(internal.size!==manifests.length||manifests[0][1].name!=='@bonni/core-x')fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');
 function dependencies(value){for(const key of DEPENDENCIES)for(const[name,version]of Object.entries(value[key]??{}))if(internal.has(name)){if(version!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');value[key][name]=target;}}
 for(const[name,value]of manifests){if(value.version!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');value.version=target;dependencies(value);if(target!==original)put(name,value);}
 const lock=json('package-lock.json');if(lock.name!=='@bonni/core-x'||lock.version!==original||!lock.packages||lock.packages['']?.version!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');lock.version=target;
 for(const name of ['',...WORKSPACES]){const value=lock.packages[name];if(!value||value.version!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');value.version=target;}
 for(const value of Object.values(lock.packages))dependencies(value);dependencies(lock);if(target!==original)put('package-lock.json',lock);
 const contract='packages/contracts/src/index.ts',text=read(contract),matches=[...text.matchAll(/export const CORE_X_VERSION = (['"])([^'"\r\n]+)\1 as const;/gu)];
 if(matches.length!==1||matches[0][2]!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');if(target!==original)put(contract,text.replace(matches[0][0],"export const CORE_X_VERSION = '"+target+"' as const;"));
 const openapi=json('packages/sdk/openapi.json');if(openapi.info?.version!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');if(target!==original){openapi.info.version=target;put('packages/sdk/openapi.json',openapi);}
 const provenance=json('RELEASE-PROVENANCE.json');if(provenance.schema!=='bonni.core-release-source-provenance/v1'||provenance.targetVersion!==original)fail('CORE_PUBLICATION_VERSION_METADATA_INVALID');
 if(target!==original){provenance.targetVersion=target;provenance.releaseVersionStamp={schema:'bonni.core-release-version-stamp/v1',sourceVersion:original,targetVersion:target};put('RELEASE-PROVENANCE.json',provenance);}
 put(CORE_PUBLICATION_PLAN_FILE,plan);const stamped=[...byPath.values()];if(stamped.length>20000||stamped.some(file=>file.sizeBytes>8*1024*1024)||stamped.reduce((sum,file)=>sum+file.sizeBytes,0)>192*1024*1024)fail('CORE_PUBLICATION_SOURCE_LIMIT');return stamped;
}
