import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {CORE_X_VERSION,CORE_X_REVIEWED_PROFILE_BASE} from '@bonni/core-contracts';
import {reviewedCoreProfile,reviewedCurrentBuildCoreProfile} from '../apps/backend/dist/platform/module-manager/compatibility/core-module-api.js';
process.env.DATABASE_URL??='postgresql://test:test@127.0.0.1:1/test';process.env.MASTER_KEY??=randomBytes(32).toString('hex');
const {planCoreUpgrade}=await import('../apps/backend/dist/platform/module-manager/compatibility/index.js');
const modules=JSON.parse(await readFile(new URL('./fixtures/core-api-preservation/modules-dev64.json',import.meta.url),'utf8'));
test('only the exact compiled current build reuses unchanged reviewed consumer profiles',()=>{
 assert.equal(CORE_X_REVIEWED_PROFILE_BASE,'0.1.24');
 const next=String(BigInt(CORE_X_VERSION.split('.')[0]!)+1n)+'.0.0';
 for(const source of modules.filter((m:{key:string})=>['app.stueberlapp','app.worksapp','app.ressortapp'].includes(m.key))){
  const {minimumCoreVersion:min,maximumCoreVersion:max}=source.compatibility,expected=reviewedCoreProfile(source,'0.1.24',min,max);
  assert.ok(expected);assert.equal(reviewedCurrentBuildCoreProfile(source,CORE_X_VERSION,min,max),expected);
  assert.equal(reviewedCurrentBuildCoreProfile(source,next,min,max),null);
  assert.equal(reviewedCurrentBuildCoreProfile({...source,permissions:{provides:['unreviewed']}},CORE_X_VERSION,min,max),null);
  assert.equal(reviewedCurrentBuildCoreProfile(source,CORE_X_VERSION,min,'99.0.0'),null);
  assert.equal(reviewedCoreProfile(source,'0.1.25',min,max),null);
 }
});
test('the internal upgrade consumer uses the bounded current-build adapter without changing stored manifests',()=>{
 const rows=modules.map((m:{key:string,kind:string,name:string,version:string})=>({key:m.key,kind:m.kind,name:m.name,label:m.name,version:m.version,status:'enabled',installed:true,enabled:true,manifestJson:structuredClone(m)}));
 const before=JSON.stringify({modules,rows});const check=planCoreUpgrade(CORE_X_VERSION,rows,modules);assert.equal(check.ok,true,JSON.stringify(check.incompatible));assert.ok(check.modules.every((m:{state:string})=>m.state==='unchanged'));assert.equal(JSON.stringify({modules,rows}),before);
});
