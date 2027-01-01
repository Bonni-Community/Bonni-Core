// Public metadata is part of the reviewed source inventory, never a secret input.
import {readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
export const CORE_PUBLICATION_PLAN_FILE='.release/core-x/PUBLICATION.json';
export const PUBLICATION_VERSION=/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:[-+][0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;
const ORDER=['linux/amd64','linux/arm64','linux/arm/v7'];
const fail=code=>{throw Object.assign(new Error(code),{code});};
export function publicationImageVersion(version){if(typeof version!=='string'||version.length>100||!PUBLICATION_VERSION.test(version))fail('CORE_PUBLICATION_VERSION_INVALID');return version.length<=48?version.replaceAll('+','_'):'v-'+createHash('sha256').update(version).digest('hex').slice(0,24);}
export function canonicalPublicationPlatforms(value){
 if(!Array.isArray(value)||!value.length||value.length>ORDER.length||new Set(value).size!==value.length||value.some(p=>!ORDER.includes(p)))fail('CORE_PUBLICATION_PLATFORMS_INVALID');
 if(value.includes('linux/arm/v7'))fail('CORE_PUBLICATION_ARMV7_UNAVAILABLE');
 return ORDER.filter(p=>value.includes(p));
}
export function parseCorePublicationPlan(value,expectedVersion){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||Object.keys(value).sort().join(',')!=='platforms,releaseNotes,schema,sourceVersion,version'||value.schema!=='bonni.core-publication-plan/v1')fail('CORE_PUBLICATION_PLAN_INVALID');
 for(const field of ['version','sourceVersion'])if(typeof value[field]!=='string'||value[field].length>100||!PUBLICATION_VERSION.test(value[field]))fail('CORE_PUBLICATION_PLAN_INVALID');
 if(expectedVersion!==undefined&&value.version!==expectedVersion)fail('CORE_PUBLICATION_PLAN_VERSION_CHANGED');
 const notes=value.releaseNotes;
 if(typeof notes!=='string'||!notes.trim()||notes.length>16384||Buffer.byteLength(notes,'utf8')>32768||/[\x00-\x08\x0b-\x1f\x7f]/u.test(notes)||notes!==notes.normalize('NFC'))fail('CORE_PUBLICATION_NOTES_INVALID');
 if(/<!--\s*bonni-core-(?:delegated-(?:proof:|publication\/)|x-verified-source-draft\/)/iu.test(notes))fail('CORE_PUBLICATION_NOTES_RESERVED_MARKER');
 const platforms=canonicalPublicationPlatforms(value.platforms);
 if(JSON.stringify(platforms)!==JSON.stringify(value.platforms))fail('CORE_PUBLICATION_PLATFORMS_INVALID');
 return Object.freeze({...value,platforms:Object.freeze(platforms)});
}
function uniqueJson(bytes){
 const text=bytes.toString('utf8');if(!Buffer.from(text).equals(bytes))fail('CORE_PUBLICATION_PLAN_INVALID');
 const value=JSON.parse(text),stack=[];
 for(const match of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/gu)){
  const token=match[0],parent=stack.at(-1);
  if(token==='{'||token==='['){if(stack.length>=8)fail('CORE_PUBLICATION_PLAN_INVALID');stack.push({object:token==='{',key:token==='{',keys:new Set()});}
  else if(token==='}'||token===']')stack.pop();else if(token===','&&parent?.object)parent.key=true;
  else if(token.startsWith('"')&&parent?.object&&parent.key){const key=JSON.parse(token);if(parent.keys.has(key))fail('CORE_PUBLICATION_PLAN_INVALID');parent.keys.add(key);parent.key=false;}
 }
 return value;
}
async function regular(file,max){const before=await lstat(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>max)fail('CORE_PUBLICATION_PLAN_INVALID');const bytes=await readFile(file),after=await lstat(file);for(const key of ['dev','ino','size','mode','mtimeMs','ctimeMs'])if(before[key]!==after[key])fail('CORE_PUBLICATION_PLAN_CHANGED');return bytes;}
export async function readCorePublicationVersion(root){const pkg=uniqueJson(await regular(join(root,'package.json'),1024*1024));if(pkg.name!=='@bonni/core-x'||typeof pkg.version!=='string'||pkg.version.length>100||!PUBLICATION_VERSION.test(pkg.version))fail('CORE_PUBLICATION_VERSION_INVALID');return pkg.version;}
export async function readCorePublicationPlan(root){
 const version=await readCorePublicationVersion(root);let bytes;
 try{bytes=await regular(join(root,CORE_PUBLICATION_PLAN_FILE),64*1024);}catch(e){if(e.code!=='ENOENT')throw e;return Object.freeze({schema:'bonni.core-publication-plan/v1',version,sourceVersion:version,releaseNotes:'Bonni Core '+version+' – geprüfte vollständige Core-Version.',platforms:Object.freeze(['linux/amd64'])});}
 return parseCorePublicationPlan(uniqueJson(bytes),version);
}
