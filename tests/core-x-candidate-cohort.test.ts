import assert from 'node:assert/strict';
import {test} from 'node:test';
const {planManagedCandidateCohort,encryptManagedRouting,decryptManagedRouting}=await import(new URL('../apps/backend/scripts/runtime/core-x-candidate-cohort-lib.mjs',import.meta.url).href);
const masterKey='synthetic-key-for-candidate-routing-only-'.repeat(2),aad='bonni-core:data-domain-routing:v1',baseAad='bonni-core:database-routing:v1';
type Json=Record<string,any>;
function fixture(pos=false){
 const active=['core','people','organization','privacy',...(pos?['pos']:[])],connections:Json={},physical:Json[]=[];
 for(const domain of active){connections[domain]={};for(const target of ['normal','redundant'])connections[domain][target]=encryptManagedRouting(`postgresql://${domain}_user:synthetic-password-for-routing@database:5432/${domain==='pos'?'bonni_core_pos':'bonni_core'}${target==='redundant'?'_redundant':''}?schema=${domain}&sslmode=disable`,masterKey,aad);}
 for(const group of ['main',...(pos?['pos']:[])])for(const target of ['normal','redundant']){const selected=active.filter(domain=>group==='pos'?domain==='pos':domain!=='pos'),key=group+'-'+target;physical.push({key,database:(group==='pos'?'bonni_core_pos':'bonni_core')+(target==='redundant'?'_redundant':''),domains:selected,bindings:selected.map(domain=>({domain,target,schema:domain,role:domain+'_user'})),dumpPath:'database/physical/'+key+'.dump',dumpSha256:'a'.repeat(64),dumpSizeBytes:10,sourceClusterId:'1234'});}
 const domainRouting={version:1,mode:'isolated',connections},baseRouting={version:1,mode:'both',normalUrlEncrypted:encryptManagedRouting(decryptManagedRouting(connections.core.normal,masterKey,aad),masterKey,baseAad),redundantUrlEncrypted:encryptManagedRouting(decryptManagedRouting(connections.core.redundant,masterKey,aad),masterKey,baseAad)},manifest={id:'backup-managed-0001',status:'completed',capture:{planHash:'b'.repeat(64),profileSha256:'c'.repeat(64)},restoreTopology:{schemaVersion:1,profileSha256:'c'.repeat(64),physicalDatabases:physical},files:physical.map(item=>({path:item.dumpPath,sha256:item.dumpSha256,sizeBytes:item.dumpSizeBytes}))};
 return{masterKey,domainRouting,baseRouting,manifest};
}
test('fixed managed normal/reserve and optional POS physical cohorts are complete',()=>{for(const pos of [false,true]){const value=planManagedCandidateCohort(fixture(pos));assert.equal(value.physicalDatabases.length,pos?4:2);assert.equal(value.connections.length,pos?10:8);}});
const cases:Array<[string,(value:Json)=>void]>=[
 ['legacy single database',value=>{value.manifest.restoreTopology.physicalDatabases.pop();}],
 ['missing full-cohort binding',value=>{delete value.manifest.capture;}],
 ['unbound dump hash',value=>{value.manifest.restoreTopology.physicalDatabases[0].dumpSha256='f'.repeat(64);}],
 ['custom Core43 database',value=>{value.manifest.restoreTopology.physicalDatabases[0].database='bonni_core_43';}],
 ['source host override',value=>{value.domainRouting.connections.core.normal=encryptManagedRouting('postgresql://core_user:synthetic-password@custom43:5432/bonni_core?schema=core',masterKey,aad);}],
 ['schema override',value=>{value.domainRouting.connections.people.normal=encryptManagedRouting('postgresql://people_user:synthetic-password@database:5432/bonni_core?schema=core',masterKey,aad);}],
 ['administrative fallback',value=>{value.domainRouting.connections.core.normal=encryptManagedRouting('postgresql://bonni_bootstrap:synthetic-password@database:5432/bonni_core?schema=core',masterKey,aad);}],
 ['missing reserve route',value=>{delete value.domainRouting.connections.people.redundant;}],
 ['unknown target kind',value=>{value.domainRouting.connections.people.remote=value.domainRouting.connections.people.normal;}],
 ['duplicate physical key',value=>{value.manifest.restoreTopology.physicalDatabases[1].key=value.manifest.restoreTopology.physicalDatabases[0].key;}],
 ['duplicate binding',value=>{value.manifest.restoreTopology.physicalDatabases[0].bindings.push(value.manifest.restoreTopology.physicalDatabases[0].bindings[0]);}],
 ['multiple source clusters',value=>{value.manifest.restoreTopology.physicalDatabases[1].sourceClusterId='5678';}],
 ['missing required base domain',value=>{delete value.domainRouting.connections.privacy;}],
 ['wrong master',value=>{value.masterKey='different-synthetic-master-key'.repeat(2);}],
];
for(const [name,mutate]of cases)test('candidate rejects '+name+' before any database operation',()=>{const value=fixture();mutate(value);assert.throws(()=>planManagedCandidateCohort(value),/CORE_X_CANDIDATE_/);});
