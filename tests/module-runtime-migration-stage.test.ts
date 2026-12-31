import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run=promisify(execFile),coreRoot=fileURLToPath(new URL('../',import.meta.url));
const script=path.join(coreRoot,'apps/backend/scripts/modules/stage-module-runtime-packages.ts');
const sha256=(value:string)=>createHash('sha256').update(value).digest('hex');
async function fixture(t:{after:(cleanup:()=>Promise<unknown>)=>unknown}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-module-stage-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source=path.join(root,'source'),app=path.join(source,'app/stagecheck'),output=path.join(root,'output');
  async function save(relative:string,bytes:string){const file=path.join(app,relative);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
  const schema='model Example {\n  id Int @id\n}\n';
  const contract=JSON.stringify({version:1,domain:'stueberl',enums:[],tables:[{name:'Example',columns:[{name:'id',definition:'INTEGER NOT NULL',type:'integer',required:true}],
    primaryKey:'PRIMARY KEY (id)',create:'CREATE TABLE "Example" (\n    "id" INTEGER NOT NULL,\n\n    CONSTRAINT "Example_pkey" PRIMARY KEY ("id")\n);'}],indexes:[],constraints:[]});
  const plan=JSON.stringify({schema:'bonni.app-schema-upgrade/v1',moduleKey:'app.stagecheck',domain:'stueberl',id:'20261221-stage-v1',lockId:1,
    source:{directory:'prisma/domains/stagecheck',sha256:sha256(JSON.stringify([['schema.prisma',schema]]))},
    contract:{file:'database/migrations/contract.json',sha256:sha256(contract)},anchors:['Example'],emptyForeignKeyTransitions:[],obsoleteIndexes:[],bootstrap:'empty-schema'});
  const manifest={key:'app.stagecheck',kind:'app',name:'Stage check',version:'0.0.1',backend:{entry:'backend/dist/registerFeatureModule.js'},
    prisma:{source:'prisma/domains/stagecheck'},metadata:{coreLine:'x',database:{mode:'scoped-v1',domain:'stueberl',delegates:['example'],
      schemaUpgrade:{schema:'bonni.app-schema-upgrade/v1',file:'database/migrations/plan.json',sha256:sha256(plan)}}}};
  await save('module.manifest.json',JSON.stringify(manifest));await save('prisma/domains/stagecheck/schema.prisma',schema);
  await save('database/migrations/plan.json',plan);await save('database/migrations/contract.json',contract);
  const marker=path.join(root,'must-not-execute');await save('backend/dist/registerFeatureModule.js',`import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)},'executed'); throw new Error('module runtime executed');\n`);
  const stage=()=>{const env:NodeJS.ProcessEnv={...process.env,BONNI_MODULE_PACKAGE_ROOT:source};delete env.NODE_OPTIONS;delete env.NODE_PATH;
    return run(process.execPath,['--import','tsx',script,output],{cwd:coreRoot,env,timeout:30000,maxBuffer:1024*1024});};
  return {root,app,output,manifest,save,stage,marker};
}
test('normal module stager retains the exact declarative migration closure without executing runtime',async t=>{
  const f=await fixture(t);await f.stage();const target=path.join(f.output,'app/stagecheck');
  for(const file of ['database/migrations/plan.json','database/migrations/contract.json','prisma/domains/stagecheck/schema.prisma','backend/dist/registerFeatureModule.js'])
    assert.deepEqual(await fs.readFile(path.join(target,file)),await fs.readFile(path.join(f.app,file)));
  assert.equal(JSON.parse(await fs.readFile(path.join(target,'package.json'),'utf8')).bonniCoreModule,true);
  assert.equal(await fs.stat(f.marker).then(()=>true,()=>false),false);
});
for(const name of ['plan.json','contract.json'])test('normal module stager rejects a changed '+name+' fingerprint',async t=>{
  const f=await fixture(t);await fs.appendFile(path.join(f.app,'database/migrations',name),'changed');
  await assert.rejects(f.stage());assert.equal(await fs.stat(path.join(f.output,'app/stagecheck/package.json')).then(()=>true,()=>false),false);
});
test('normal module stager rejects a migration source outside its package',async t=>{
  const f=await fixture(t);f.manifest.metadata.database.schemaUpgrade.file='../outside.json';await f.save('module.manifest.json',JSON.stringify(f.manifest));
  await assert.rejects(f.stage());assert.equal(await fs.stat(f.marker).then(()=>true,()=>false),false);
});
test('normal module stager rejects a symbolic-link migration file',async t=>{
  const f=await fixture(t),file=path.join(f.app,'database/migrations/plan.json');await fs.rename(file,file+'.saved');await fs.symlink(file+'.saved',file);
  await assert.rejects(f.stage());assert.equal(await fs.stat(path.join(f.output,'app/stagecheck/package.json')).then(()=>true,()=>false),false);
});
