import {test} from 'node:test';import assert from 'node:assert/strict';
import {validMemberNavigation,resolveMemberNavigation,enabledMemberNavigation} from '../apps/backend/src/platform/module-manager/manifests/member-navigation.ts';
import type {ModuleManifestSummary,InstalledModuleSummary} from '../apps/backend/src/platform/module-manager/types.ts';
test('application presentation is explicit and validates the only supported value',()=>{
 const entry={section:'member',label:'Member',profiles:['member']};
 assert.equal(validMemberNavigation([entry]),true);
 assert.equal(validMemberNavigation([{...entry,presentation:'application'}]),true);
 for(const presentation of ['fullscreen','',null,true])assert.equal(validMemberNavigation([{...entry,presentation}]),false);
});
test('application framing keeps access, installed version and live member sections gated',async()=>{
 const manifest={key:'app.example',name:'Example',version:'1.0.0',kind:'app',metadata:{memberNavigation:[{section:'member',label:'Member',profiles:['member'],presentation:'application'}]}} as ModuleManifestSummary;
 const installed=[{key:'app.example',kind:'app',installed:true,enabled:true,version:'1.0.0'}] as InstalledModuleSummary[];
 const assignment={kind:'app',moduleKey:'app.example',moduleName:'Example',profiles:[{key:'member'}]};
 const result=resolveMemberNavigation([manifest],installed,[assignment]);
 assert.equal(result[0]?.presentation,'application');
 assert.equal(resolveMemberNavigation([manifest],installed,[{...assignment,profiles:[]}]).length,0);
 assert.equal(resolveMemberNavigation([manifest],[{...installed[0]!,version:'0.9.0'}],[assignment]).length,0);
 assert.deepEqual(await enabledMemberNavigation(result,async()=>({enabled:true,sections:['member'],privacy:{version:'1',text:'Notice',acknowledged:true}})),result);
 assert.deepEqual(await enabledMemberNavigation(result,async()=>({enabled:true,sections:[],privacy:{version:'1',text:'Notice',acknowledged:true}})),[]);
 assert.deepEqual(await enabledMemberNavigation(result,async()=>{throw Error('offline')}),[]);
});
