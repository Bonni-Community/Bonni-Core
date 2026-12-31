import test from 'node:test';
import assert from 'node:assert/strict';
import {HUB_MODELS, assertHubManifest, assertHubModels, isHubReleaseInstallSql} from '../scripts/signature-release/hub-addon-release-contract.mjs';

const sql = HUB_MODELS.map(name => '-- CreateTable\nCREATE TABLE "' + name + '" ("id" TEXT);\n').join('\n');
const pkg = {name:'bonni-addon-hub',version:'0.0.1',type:'module',peerDependencies:{'@nestjs/common':'^11.2.12','@nestjs/core':'^11.2.12','reflect-metadata':'^0.2.2',rxjs:'^7.8.2'}};
const createManifest = () => ({key:'addon.hub',kind:'addon',version:'0.0.1',backend:{entry:'backend/dist/registerModule.js'},prisma:{source:'prisma'},
  provides:['addon.hub','hub.products','hub.tree','hub.inventory','hub.inventory.asset-reservations'],dependsOn:['core.hub-provider','core.hub-tree-provider','core.hub-inventory-provider'],
  permissions:{provides:['hub.products.read','hub.products.write','hub.stock.read','hub.stock.write','hub.stock.reserve'],requires:[]},navigation:[],
  compatibility:{minimumCoreVersion:'0.1.24',maximumCoreVersion:'0.1.24'},metadata:{database:{mode:'scoped-v1',domain:'hub',delegates:['product','productComponent','stockItem','mutation','treeRecord','inventoryRecord']}}});
test('Hub identity is an independent addon requiring only its Core providers',()=>{
  const m=createManifest();assertHubManifest(pkg,m,'0.1.24');assert.equal(m.kind,'addon');assert.ok(m.dependsOn.every(v=>v.startsWith('core.')));
});
for(const [name,change] of [
 ['app kind',m=>{m.kind='app';}],['app dependency',m=>{m.dependsOn.push('app.stueberlapp');}],
 ['foreign database',m=>{m.metadata.database.domain='core';}],['extra delegate',m=>{m.metadata.database.delegates.push('account');}],
 ['Core delegates',m=>{m.metadata.database.coreDelegates=['account'];}],['app delegates',m=>{m.metadata.database.appDelegates=['stueberlProduct'];}],
 ['minimum Core mismatch',m=>{m.compatibility.minimumCoreVersion='0.1.23';}],['maximum Core missing',m=>{delete m.compatibility.maximumCoreVersion;}],
 ['frontend',m=>{m.frontend={};}],
]) test('Hub refuses '+name,()=>{const m=createManifest();change(m);assert.throws(()=>assertHubManifest(pkg,m,'0.1.24'),{code:'ADDON_PUBLISH_HUB_IDENTITY_INVALID'});});
const models=HUB_MODELS.map(name=>'model '+name+' {\n id String @id\n}').join('\n');
test('Hub accepts exactly six models without foreign schema',()=>assertHubModels(models));
for(const bad of [models+'\nmodel Account { id String @id }',models.replace('InventoryRecord','ForeignRecord'),models+'\nenum X { A }',models+'\n@@schema("core")',models+'\n@@map("Account")']) {
 test('Hub refuses extra or foreign schema declarations '+bad.slice(-30),()=>assert.throws(()=>assertHubModels(bad),{code:'ADDON_PUBLISH_HUB_MODELS_INVALID'}));
}
for(const target of ['"CoreAccount" ("id")','CoreAccount("id")','"core"."Account"("id")','"Product"; SELECT 1;']) {
 test('Hub SQL rejects foreign/malformed target '+target,()=>assert.equal(isHubReleaseInstallSql(sql+'\n-- AddForeignKey\nALTER TABLE "Mutation" ADD CONSTRAINT "fk" FOREIGN KEY ("id") REFERENCES '+target+';\n'),false));
}
test('Hub SQL accepts permitted whitespace references and quoted keyword columns',()=>{
 assert.equal(isHubReleaseInstallSql(sql+'\n-- AddForeignKey\nALTER TABLE "Mutation" ADD CONSTRAINT "fk" FOREIGN KEY ("id") references\n "Product" ("id");\n'),true);
 assert.equal(isHubReleaseInstallSql(sql.replace('"id" TEXT','"REFERENCES" TEXT')),true);
 assert.equal(isHubReleaseInstallSql(sql+'\n-- CreateTable\nCREATE TABLE "Account" ("id" TEXT);\n'),false);
});
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {sha256,inventory} from '../scripts/apps/app-package.mjs';
import {prepareAddonSigningInput} from '../scripts/signature-release/certified-addon-release.mjs';
async function payloadFixture(t) {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hub-public-prepare-')),root=path.join(dir,'source');await fs.mkdir(root);
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const write=async(file,bytes)=>{const p=path.join(root,file);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,bytes);};
 const json=(file,v)=>write(file,JSON.stringify(v));
 const part=[models,'// products fixture','// tree fixture'],joined=part.join('\n');
 await json('package.json',pkg);await json('module.manifest.json',createManifest());
 await json('package-lock.json',{name:pkg.name,version:pkg.version,packages:{'':pkg}});
 for(const leaf of ['README.md','INSTALLATION.md','REGELWERK.md','VERTRAG.md'])await write(leaf,'Unsigned public fixture.');
 for(let i=0;i<3;i++)await write('prisma/'+['inventory','products','tree'][i]+'.prisma',part[i]);
 await write('database/models.prisma',joined);await write('database/install.sql',sql);await write('database/PRISMA-LICENSE.txt','License fixture');
 await json('APP-DATABASE.json',{schema:'bonni.app-database/v1',appId:'HUB',domain:'hub',prismaVersion:'6.19.3',client:'database/client/index.js',modelsSha256:sha256(joined),sqlSha256:sha256(sql)});
 await json('database/client/package.json',{name:'public-fixture',version:'6.19.3'});
 await write('database/client/index.js','throw new Error("CLIENT_MUST_NOT_EXECUTE");\n// PrismaClient 6.19.3 '+HUB_MODELS.join(' '));
 await write('database/client/schema.prisma','generator client { engineType = "client" }\n'+joined);
 for(const leaf of ['index.d.ts','runtime/client.js','query_compiler_bg.js','query_compiler_bg.wasm'])await write('database/client/'+leaf,'Public fixture');
 await write('backend/dist/registerModule.js','throw new Error("ADDON_MUST_NOT_EXECUTE");\n// registerModule hub.products/v2 hub.tree/v1 hub.inventory/v1');
 for(const file of ['backend/dist/hub.module.js','backend/dist/application/hub.service.js','contracts/products-v2.js','contracts/tree-v1.js','contracts/inventory-v1.js'])await write(file,'export const fixture=true;');
 const prepare=()=>prepareAddonSigningInput({sourceRoot:root,outputDirectory:path.join(dir,'prepared'),addonId:'HUB',minimumCoreVersion:'0.1.24',releaseSequence:1,releaseNotes:'Public unsigned test fixture'});
 return{root,dir,write,json,prepare};
}
test('Hub prepare reads public bytes without executing addon/client or requiring an app',async t=>{
 const f=await payloadFixture(t),r=await f.prepare();assert.equal(r.signed,false);assert.equal(r.moduleKey,'addon.hub');assert.equal(r.privateKeysIncluded,false);
 const v=JSON.parse(await fs.readFile(r.inputFile));assert.equal(v.signed.schema,'bonni.standalone-addon/v1');assert.equal(v.signed.addonId,'HUB');assert.equal(v.productionSigned,false);
 assert.equal((await inventory(path.join(f.dir,'prepared/package/PAYLOAD/ADDON/hub'))).treeSha256,r.treeSha256);
 await assert.rejects(fs.stat(path.join(f.dir,'prepared/package/ADDON-RELEASE.json')),{code:'ENOENT'});
});
test('Hub prepare refuses changed database hashes',async t=>{const f=await payloadFixture(t);await f.write('database/models.prisma',models+'\n');await assert.rejects(f.prepare(),{code:'ADDON_PUBLISH_HUB_DATABASE_CHANGED'});});
test('Hub prepare refuses missing portable client runtime',async t=>{const f=await payloadFixture(t);await fs.unlink(path.join(f.root,'database/client/runtime/client.js'));await assert.rejects(f.prepare(),{code:'ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'});});
test('Hub prepare refuses mismatched lockfile versions',async t=>{const f=await payloadFixture(t);await f.json('package-lock.json',{name:pkg.name,version:'0.0.2',packages:{'':pkg}});await assert.rejects(f.prepare(),{code:'ADDON_PUBLISH_HUB_IDENTITY_INVALID'});});
import {buildHubAddonDatabase} from '../scripts/signature-release/hub-addon-database-build.mjs';
test('Hub builder refuses to replace an existing database kit',async t=>{const f=await payloadFixture(t),p=path.join(f.root,'APP-DATABASE.json'),before=await fs.readFile(p);await assert.rejects(buildHubAddonDatabase({addonRoot:f.root,backendRoot:f.dir}),{code:'ADDON_PUBLISH_HUB_DATABASE_CONFLICT'});assert.deepEqual(await fs.readFile(p),before);});
test('Hub rejects a future Core preparation target',async t=>{const f=await payloadFixture(t);await assert.rejects(prepareAddonSigningInput({sourceRoot:f.root,outputDirectory:path.join(f.dir,'future'),addonId:'HUB',minimumCoreVersion:'0.1.25',releaseSequence:1,releaseNotes:'Fixture'}),{code:'ADDON_PUBLISH_HUB_IDENTITY_INVALID'});});
test('existing Docker unsigned prepare remains available',async t=>{
 const f=await payloadFixture(t),p={name:'bonni-addon-docker',version:'0.0.1',type:'module',dependencies:{ws:'8.18.3'}};
 await f.json('package.json',p);await f.json('module.manifest.json',{key:'addon.docker',kind:'addon',version:'0.0.1'});await f.json('package-lock.json',{packages:{'node_modules/ws':{version:'8.18.3'}}});
 for(const leaf of ['module.entry.mjs','rpc-contract.json','viewer-auth.mjs','frontend/package.json','frontend/package-lock.json','THIRD_PARTY_NOTICES.md','frontend/THIRD_PARTY_NOTICES.md'])await f.write(leaf,'{}');
 for(const dir of ['dist','frontend/dist','frontend/src','frontend/licenses','viewer','licenses'])await f.write(dir+'/fixture.txt','Public fixture');
 await f.json('node_modules/ws/package.json',{name:'ws',version:'8.18.3'});
 const r=await prepareAddonSigningInput({sourceRoot:f.root,outputDirectory:path.join(f.dir,'docker'),addonId:'DOCKER',minimumCoreVersion:'0.1.24',releaseSequence:1,releaseNotes:'Docker fixture'});assert.equal(r.moduleKey,'addon.docker');assert.equal(r.signed,false);
});
test('existing Gourmet preflight remains separate from Hub',async t=>{const f=await payloadFixture(t);await f.json('module.manifest.json',{key:'addon.gourmet',kind:'addon',version:'0.0.1'});await assert.rejects(prepareAddonSigningInput({sourceRoot:f.root,outputDirectory:path.join(f.dir,'gourmet'),addonId:'GOURMET',minimumCoreVersion:'0.1.24',releaseSequence:1,releaseNotes:'Fixture'}),{code:'ADDON_PUBLISH_IDENTITY_MISMATCH'});});
