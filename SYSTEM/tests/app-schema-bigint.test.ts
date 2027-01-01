import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

const {validateSchemaPlan}=await import(pathToFileURL(resolve('apps/backend/scripts/apps/app-schema-contract.mjs')).href) as {validateSchemaPlan(plan:unknown,contract:unknown,context:unknown):unknown};
const context={moduleKey:'addon.capture',domain:'capture'};
function fixture(definition='BIGINT',type='bigint'){
 const columns=[{name:'eventId',definition:'TEXT NOT NULL',type:'text',required:true},{name:'revision',definition,type,required:false},
  {name:'metadata',definition:"JSONB NOT NULL DEFAULT '{}'",type:'jsonb',required:true}];
 const contract={version:1,domain:'capture',enums:[],tables:[{name:'outbox_events',columns,primaryKey:'PRIMARY KEY ("eventId")',
  create:`CREATE TABLE "outbox_events" (\n${columns.map(column=>'    "'+column.name+'" '+column.definition+',').join('\n')}\n\n    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("eventId")\n);`}],indexes:[],constraints:[]};
 const plan={schema:'bonni.app-schema-upgrade/v1',...context,id:'20261223-capture-document-processing-v2',lockId:1798064102,source:{},contract:{},anchors:['outbox_events'],emptyForeignKeyTransitions:[],obsoleteIndexes:[],bootstrap:'empty-schema'};
 return {plan,contract};
}
test('Capture outbox BIGINT revisions and existing quoted JSONB defaults are valid declarative columns',()=>{
 for(const definition of ['BIGINT','BIGINT DEFAULT 0','BIGINT DEFAULT -1']){
  const {plan,contract}=fixture(definition);assert.doesNotThrow(()=>validateSchemaPlan(plan,contract,context));
 }
});
test('BIGINT remains an exact builtin type and must match its catalog type',()=>{
 for(const definition of ['BIGINTX','BIGINT[]','BIGINT(20)','BIGINT; DROP TABLE "Account"','BIGINT REFERENCES "core"."Account"("id")']){
  const {plan,contract}=fixture(definition);assert.throws(()=>validateSchemaPlan(plan,contract,context),{code:'APP_SCHEMA_SQL_NOT_ISOLATED'});
 }
 const {plan,contract}=fixture('BIGINT','integer');assert.throws(()=>validateSchemaPlan(plan,contract,context),{code:'APP_SCHEMA_CONTRACT_INVALID'});
});
test('BIGINT does not permit SQL expressions, casts, comments or statements in a default',()=>{
 for(const definition of ["BIGINT DEFAULT nextval('core.sequence')",'BIGINT DEFAULT (SELECT 1)','BIGINT DEFAULT 0::bigint',
  'BIGINT DEFAULT 0; DROP SCHEMA core CASCADE','BIGINT DEFAULT 0 -- comment','BIGINT DEFAULT 0 /* comment */']){
  const {plan,contract}=fixture(definition);assert.throws(()=>validateSchemaPlan(plan,contract,context),{code:'APP_SCHEMA_SQL_NOT_ISOLATED'});
 }
});
test('BIGINT support cannot target Core schemas or bypass exact CREATE TABLE reconstruction',()=>{
 const {plan,contract}=fixture();assert.throws(()=>validateSchemaPlan({...plan,domain:'core'},{...contract,domain:'core'},{...context,domain:'core'}),{code:'APP_SCHEMA_CONTRACT_INVALID'});
 contract.tables[0]!.create+=' SELECT pg_sleep(10);';assert.throws(()=>validateSchemaPlan(plan,contract,context),{code:'APP_SCHEMA_SQL_NOT_ISOLATED'});
});
function indexedFixture(catalogName='capture_outbox_revision'){
 const {plan,contract}=fixture();
 const index={name:'capture_outbox_revision',table:'outbox_events',create:'CREATE INDEX "capture_outbox_revision" ON "outbox_events"("revision");',
  definition:`CREATE INDEX ${catalogName} ON capture.outbox_events USING btree (revision)`};
 return {plan,contract:{...contract,indexes:[index]},index};
}
test('lowercase PostgreSQL catalog index names accept their canonical unquoted spelling',()=>{
 for(const name of ['capture_outbox_revision','"capture_outbox_revision"']){
  const {plan,contract}=indexedFixture(name);assert.doesNotThrow(()=>validateSchemaPlan(plan,contract,context));
 }
});
test('catalog spelling support cannot change the index identity or executable index DDL',()=>{
 for(const name of ['core.capture_outbox_revision','capture_outbox_revision_extra','CAPTURE_OUTBOX_REVISION','capture_outbox_revision; SELECT 1','lower(capture_outbox_revision)']){
  const {plan,contract}=indexedFixture(name);assert.throws(()=>validateSchemaPlan(plan,contract,context),{code:'APP_SCHEMA_CONTRACT_INVALID'});
 }
 const {plan,contract,index}=indexedFixture();index.create='CREATE INDEX "capture_outbox_revision" ON "outbox_events"((SELECT 1));';
 assert.throws(()=>validateSchemaPlan(plan,contract,context),{code:'APP_SCHEMA_SQL_NOT_ISOLATED'});
});
