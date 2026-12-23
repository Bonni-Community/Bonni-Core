import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

const publisher = await import(new URL('../apps/backend/scripts/signature-release/certified-addon-release.mjs', import.meta.url).href);
const cli = await import(new URL('../apps/backend/scripts/signature-release/create-certified-addon-release.mjs', import.meta.url).href);
const keystore = await import(new URL('../apps/backend/scripts/signature-release/bonni-keystore.mjs', import.meta.url).href);
const packages = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href);
const version = '0.1.1-x-DEV37+a', minimumCoreVersion = '0.1.22-x-DEV62';
const password = 'temporary-fixture-password-only';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'gourmet-publisher-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source'), outputDirectory = path.join(root, 'out');
  const save = async (name: string, value: string) => {
    const file = path.join(sourceRoot, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, value);
  };
  const schema = 'bonni.app-schema-upgrade/v1', moduleKey = 'addon.gourmet', domain = 'gourmet';
  const model = 'model GourmetRecipe { id String @id }';
  const table = { name: 'GourmetRecipe', primaryKey: 'PRIMARY KEY ("id")',
    columns: [{name:'id', definition:'TEXT NOT NULL', required:true, type:'text'}],
    create: 'CREATE TABLE "GourmetRecipe" (\n    "id" TEXT NOT NULL,\n\n    CONSTRAINT "GourmetRecipe_pkey" PRIMARY KEY ("id")\n);' };
  const contractFile = 'database/migrations/runtime-schema.json', planFile = 'database/migrations/runtime-v3.json';
  const contract = JSON.stringify({version:1,domain,tables:[table],enums:[],indexes:[],constraints:[]});
  const source = 'prisma/domains/gourmet';
  const plan = JSON.stringify({schema,moduleKey,domain,bootstrap:'empty-schema',id:'20261220-gourmet-runtime-v3',lockId:1,
    source:{directory:source,sha256:packages.sha256(JSON.stringify([['gourmet.prisma',model]]))},
    contract:{file:contractFile,sha256:packages.sha256(contract)},anchors:['GourmetRecipe'],emptyForeignKeyTransitions:[],obsoleteIndexes:[]});
  const mountPath = '/feature-modules/gourmet', frontendEntry = mountPath + '/display-' + version + '.html';
  const manifest = { key:moduleKey,kind:'addon',version,compatibility:{minimumCoreVersion},dependsOn:['app.stueberlapp'],
    backend:{entry:'backend/dist/registerFeatureModule.js'},prisma:{source},security:{requiresAuth:true,requiresAudit:true},
    frontend:{mountPath,publicRoot:'frontend/dist',runtimeEntry:mountPath+'/index-'+version+'.html',transport:'opaque-rpc-v1',rpcContract:'contracts/gourmet-rpc.v1.json'},
    metadata:{coreLine:'x',display:{frontendEntry,contract:'contracts/gourmet-display.v1.json'},
      extensionTarget:{moduleKey:'app.stueberlapp',contract:'stueberl.extension/v1',warehouseContract:'stueberl.warehouse.gourmet/v1'},
      database:{domain,mode:'scoped-v1',schemaUpgrade:{schema,file:planFile,sha256:packages.sha256(plan)}}} };
  await save('package.json',JSON.stringify({name:'bonni-addon-gourmet',version}));
  await save('module.manifest.json',JSON.stringify(manifest));
  for (const dir of ['backend','frontend']) {
    const pkg = {name:dir,version};
    await save(dir+'/package.json',JSON.stringify(pkg));
    await save(dir+'/package-lock.json',JSON.stringify({...pkg,packages:{'':pkg}}));
  }
  await save(planFile,plan); await save(contractFile,contract); await save(source+'/gourmet.prisma',model);
  await save(manifest.backend.entry,'// @bonni/core-http registerModule '+version);
  for (const file of ['THIRD_PARTY_NOTICES.txt','licenses/third-party/react-LICENSE.txt','licenses/third-party/react-dom-LICENSE.txt',
    'frontend/src/main.tsx','frontend/dist/assets/fixture.js', 'database/client/LICENSE','database/client/index.js',
    'database/client/query_compiler_bg.js','database/client/query_compiler_bg.wasm','database/client/runtime/client.js',
    'database/client/schema.prisma','backend/node_modules/dev-only/index.js']) await save(file,'fixture');
  await save('database/client/package.json',JSON.stringify({name:'gourmet-prisma-runtime'}));
  await save(manifest.frontend.rpcContract,JSON.stringify({moduleId:moduleKey,basePath:'/api/addons/gourmet',routes:[{path:'/session'}]}));
  await save(manifest.metadata.display.contract,JSON.stringify({frontend:frontendEntry,globalRequiresAuthRemainsEnabled:true}));
  for (const page of ['index','display']) await save('frontend/dist/'+page+'-'+version+'.html','<script src="./assets/fixture.js"></script>');
  const options = { sourceRoot, outputDirectory, addonId:'GOURMET', minimumCoreVersion, releaseSequence:37, releaseNotes:'Synthetic fixture' };
  return {root,options,save,manifest};
}

test('Gourmet x can be prepared offline, reviewed and signed with isolated fixture scopes only', async t => {
  const {root,options} = await fixture(t);
  const notesFile = path.join(root,'notes.txt');
  await writeFile(notesFile,options.releaseNotes);
  const prepared = await cli.runAddonReleaseCli(['prepare','--source',options.sourceRoot,'--output',options.outputDirectory,
    '--addon-id','GOURMET','--minimum-core-version',minimumCoreVersion,'--sequence','37','--notes-file',notesFile]);
  assert.equal(prepared.signed,false); assert.equal(prepared.channel,'dev');
  const input = JSON.parse(await readFile(prepared.inputFile,'utf8'));
  assert.equal(input.signed.addonId,'GOURMET');
  assert.ok(input.signed.files.every((f: {path:string}) => !f.path.includes('node_modules')));
  const store = await keystore.createBonniKeystore({password,keyDefinitions:[
    {keyId:'fixture-offline',scope:'offline-root'},{keyId:'fixture-release',scope:'release-set'},
    {keyId:'fixture-docker',scope:'addon:docker'},{keyId:'fixture-gourmet',scope:'addon:gourmet'}]});
  const keyStore = path.join(root,'test.bonni'); await writeFile(keyStore,store,{mode:0o600});
  const unlocked = await keystore.unlockBonniKeystore(store,password);
  const release = unlocked.keys.find((k:{scope:string})=>k.scope==='release-set');
  const exported = JSON.stringify(keystore.publicTrustExport(unlocked));
  const existing = JSON.stringify({schema:'bonni.app-install-trust/v1',keys:[{keyId:release.keyId,scopes:['RELEASE'],publicKey:release.publicKeyPem}]});
  const baseFile = path.join(root,'base.json'), exportFile = path.join(root,'export.json'), trustFile = path.join(root,'candidate.json');
  await writeFile(baseFile,existing); await writeFile(exportFile,exported);
  const candidate = await cli.runAddonReleaseCli(['trust-candidate','--addon-id','GOURMET','--existing-trust',baseFile,
    '--existing-trust-sha256',packages.sha256(existing),'--public-trust',exportFile,'--public-trust-sha256',packages.sha256(exported),'--output',trustFile]);
  assert.equal(candidate.addonScope,'ADDON:GOURMET'); assert.equal(candidate.trustEnrolledByThisCommand,false);
  assert.equal(await readFile(baseFile,'utf8'),existing);
  const params = {inputDirectory:options.outputDirectory,expectedInputSha256:prepared.inputSha256,
    keyStore,masterPassword:password,trustFile,expectedTrustSha256:candidate.sha256,coreVersion:minimumCoreVersion};
  await assert.rejects(publisher.signAddonRelease({...params,trustFile:baseFile,expectedTrustSha256:packages.sha256(existing)}),
    {code:'ADDON_PUBLISH_SIGNER_NOT_ENROLLED'});
  const result = await publisher.signAddonRelease(params);
  assert.equal(path.basename(result.outputFile),'Bonni-Gourmet-Addon-v'+version+'.zip');
  assert.equal(result.extractedArchiveVerified,true);
  const verified = await packages.verifyAddon({root:path.join(options.outputDirectory,'verified-package'),
    trustedKeys:await packages.loadAppTrust(trustFile),coreVersion:minimumCoreVersion,lastSequence:36});
  assert.equal(verified.moduleKey,'addon.gourmet');
  assert.deepEqual(verified.packageManifest.signatures.map((s:{scope:string})=>s.scope),['RELEASE','ADDON:GOURMET']);
});

test('reject incorrect identity, old Core, missing UI assets or schema changes before signing',async t=>{
  const {root,options,save,manifest} = await fixture(t);
  const prepare = (name:string,overrides:Record<string,string>={}) => publisher.prepareAddonSigningInput({
    ...options,outputDirectory:path.join(root,name),...overrides});
  await assert.rejects(prepare('id',{addonId:'gourmet'}),{code:'ADDON_PUBLISH_TARGET_UNSUPPORTED'});
  await assert.rejects(prepare('old',{minimumCoreVersion:'0.1.22-x-DEV61'}),{code:'ADDON_PUBLISH_CORE_TOO_OLD'});
  await save('module.manifest.json',JSON.stringify({...manifest,key:'app.gourmet'}));
  await assert.rejects(prepare('wrong-kind'),{code:'ADDON_PUBLISH_IDENTITY_MISMATCH'});
  await save('module.manifest.json',JSON.stringify(manifest));
  await save('frontend/dist/assets/fixture.js','');
  await assert.rejects(prepare('missing-asset'),{code:'ADDON_PUBLISH_RUNTIME_INCOMPLETE'});
  await save('frontend/dist/assets/fixture.js','fixture');
  await save('prisma/domains/gourmet/gourmet.prisma','changed');
  await assert.rejects(prepare('changed'),{code:'APP_SCHEMA_SOURCE_CHANGED'});
  await save('backend/dist/.env','synthetic');
  await assert.rejects(prepare('secret'),{code:'ADDON_PUBLISH_SECRET_FILE_IN_PAYLOAD'});
});
