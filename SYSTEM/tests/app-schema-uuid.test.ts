import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {validateSchemaPlan}=await import(pathToFileURL(resolve('apps/backend/scripts/apps/app-schema-contract.mjs')).href) as {validateSchemaPlan(plan:unknown,contract:unknown,context:unknown):unknown};
function fixture(){const contract={version:1,domain:'stueberl',enums:[],tables:[{name:'Example',columns:[{name:'id',definition:'UUID NOT NULL',type:'uuid',required:true}],primaryKey:'PRIMARY KEY (id)',create:'CREATE TABLE "Example" (\n    "id" UUID NOT NULL,\n\n    CONSTRAINT "Example_pkey" PRIMARY KEY ("id")\n);'}],indexes:[],constraints:[]};const plan={schema:'bonni.app-schema-upgrade/v1',moduleKey:'app.stueberlapp',domain:'stueberl',id:'20261211-uuid-v1',lockId:1,source:{},contract:{},anchors:['Example'],emptyForeignKeyTransitions:[],obsoleteIndexes:[],bootstrap:'empty-schema'};return {plan,contract};}
test('existing UUID fields are accepted by the constrained schema contract',()=>{const {plan,contract}=fixture();assert.doesNotThrow(()=>validateSchemaPlan(plan,contract,{moduleKey:'app.stueberlapp',domain:'stueberl'}));});
test('UUID support does not allow injected SQL',()=>{const {plan,contract}=fixture();contract.tables[0]!.columns[0]!.definition='UUID; DROP TABLE "Account"';assert.throws(()=>validateSchemaPlan(plan,contract,{moduleKey:'app.stueberlapp',domain:'stueberl'}));});
test('app schema contracts still cannot target Core data',()=>{const {plan,contract}=fixture();assert.throws(()=>validateSchemaPlan({...plan,domain:'core'},{...contract,domain:'core'},{moduleKey:'app.stueberlapp',domain:'core'}));});
