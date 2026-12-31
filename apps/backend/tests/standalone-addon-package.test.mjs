import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {canonical,inventory,sha256,verifyApp,verifyAddon,loadAppTrust} from '../scripts/apps/app-package.mjs';
import {createAppInstaller} from '../scripts/apps/app-installer.mjs';
import {appArchiveFilename,addonArchiveFilename} from '../scripts/apps/app-filename.mjs';

const execute=promisify(execFile);

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-standalone-addon-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  // Private keys remain in memory; only ephemeral public fixture trust is saved.
  const release=generateKeyPairSync('ed25519'),addon=generateKeyPairSync('ed25519'),app=generateKeyPairSync('ed25519'),prefixApp=generateKeyPairSync('ed25519');
  const signing={RELEASE:{keyId:'fixture-release',pair:release},'ADDON:DOCKER':{keyId:'fixture-addon',pair:addon},'APP:DOCKER':{keyId:'fixture-app',pair:app},'APP:ADDON-DOCKER':{keyId:'fixture-prefix-app',pair:prefixApp}};
  const trustRoot=path.join(root,'trust');await fs.mkdir(trustRoot,{mode:0o700});
  const trustFile=path.join(trustRoot,'APP-INSTALL-TRUST.json');
  await fs.writeFile(trustFile,JSON.stringify({schema:'bonni.app-install-trust/v1',keys:Object.entries(signing).map(([scope,item])=>({keyId:item.keyId,scopes:[scope],publicKey:item.pair.publicKey.export({type:'spki',format:'pem'})}))}),{mode:0o600});
  const trustedKeys=await loadAppTrust(trustFile);
  async function pack(options={}) {
    const kind=options.kind??'addon',isAddon=kind==='addon',version=options.version??'1.0.0',id=options.id??'DOCKER',slug=id.toLowerCase();
    const directory=path.join(root,'package-'+randomUUID());
    const payloadType=options.payloadType??(isAddon?'ADDON':'APP');
    const payload=path.join(directory,'PAYLOAD',payloadType,slug);await fs.mkdir(payload,{recursive:true});
    const module={key:(isAddon?'addon.':'app.')+slug,kind,version,metadata:{database:{mode:'none'}},...options.module};
    await fs.writeFile(path.join(payload,'module.manifest.json'),JSON.stringify(module));
    await fs.writeFile(path.join(payload,'package.json'),JSON.stringify({name:'fixture-docker',version,...options.package}));
    await fs.writeFile(path.join(payload,'entry.mjs'),options.entry??'export const fixture = "not-production";\n');
    const tree=await inventory(payload);
    const signed={schema:isAddon?'bonni.standalone-addon/v1':'bonni.standalone-app/v1',
      ...(isAddon?{addonId:id}:{appId:id}),directory:slug,version,
      channel:/-dev\./i.test(version)?'dev':'stable',minimumCoreVersion:'0.1.22-x-DEV46',
      releaseSequence:options.sequence??1,createdAt:'2026-12-19T00:00:00.000Z',
      releaseNotes:'Ephemeral local verifier fixture, not a production release.',files:tree.files,treeSha256:tree.treeSha256,
      ...options.signed};
    const domain=options.domain??(isAddon?'BONNI-STANDALONE-ADDON/v1\n':'BONNI-STANDALONE-APP/v1\n');
    const scopes=options.scopes??['RELEASE',(isAddon?'ADDON:':'APP:')+id];
    const envelope={signed,signatures:scopes.map(scope=>({keyId:signing[scope].keyId,scope,signature:sign(null,Buffer.from(domain+canonical(signed)),signing[scope].pair.privateKey).toString('base64')}))};
    if(options.unsigned)envelope.signatures=[];
    const envelopeFile=path.join(directory,isAddon?'ADDON-RELEASE.json':'APP-RELEASE.json');
    await fs.writeFile(envelopeFile,JSON.stringify(envelope));
    async function archive() {
      const file=path.join(root,'archive-'+randomUUID()+'.zip');
      await execute('zip',['-q','-r',file,'.'],{cwd:directory});
      return fs.readFile(file);
    }
    return {root:directory,payload,envelope,envelopeFile,kind,version,id,archive,
      verify:(extra={})=>verifyApp({root:directory,trustedKeys,coreVersion:'0.1.22-x-DEV46',...extra})};
  }
  async function installer(prepareProvenance) {
    const productRoot=path.join(root,'product'),systemRoot=path.join(root,'modules'),backendRoot=path.join(root,'backend'),stateRoot=path.join(root,'state');
    for(const dir of [productRoot,systemRoot,backendRoot,stateRoot])await fs.mkdir(dir);
    await fs.writeFile(path.join(backendRoot,'package.json'),JSON.stringify({version:'0.1.22-x-DEV46'}));
    const state={calls:[],installed:[],failInstall:false};
    const service=createAppInstaller({productRoot,systemRoot,backendRoot,stateRoot,trustRoot,
      prepareProvenance,
      fetchImpl:()=>{throw Error('Network access forbidden in local fixtures');},
      getInstalled:async()=>state.installed,
      preflight:async checked=>{state.calls.push({operation:'preflight',kind:checked.moduleKind,key:checked.moduleKey});return {key:checked.moduleKey};},
      beforeReplace:async checked=>{state.calls.push({operation:'beforeReplace',kind:checked.moduleKind});},
      install:async checked=>{state.calls.push({operation:'install',kind:checked.moduleKind,path:checked.appRoot});
        if(state.failInstall)return {ok:false,error:'FIXTURE_INSTALL_REJECTED'};
        state.installed=[...state.installed.filter(item=>item.key!==checked.moduleKey),{key:checked.moduleKey,version:checked.manifest.version}];return {ok:true};},
      rollback:async checked=>{state.calls.push({operation:'rollback',kind:checked.moduleKind});},
    });
    const settings=await service.settings();
    async function put(pkg,extra={}) {
      const filename=pkg.kind==='addon'?addonArchiveFilename(pkg.id,pkg.version):appArchiveFilename(pkg.id,pkg.version);
      const bytes=await pkg.archive();await fs.writeFile(path.join(settings.inbox,filename),bytes);
      const request={source:'offline',filename,sha256:sha256(bytes),version:pkg.version,
        ...(pkg.kind==='addon'?{moduleKind:'addon',addonId:pkg.id}:{appId:pkg.id}),...extra};
      return request;
    }
    return {service,state,put,productRoot,systemRoot,stateRoot};
  }
  return {root,pack,installer,trustedKeys};
}

test('real verifier accepts separate certified addon envelope and explicit fixture trust',async t=>{
  const f=await fixture(t),pkg=await f.pack();
  const checked=await pkg.verify();assert.equal(checked.moduleKind,'addon');assert.equal(checked.moduleKey,'addon.docker');
  assert.equal(checked.manifest.addonId,'DOCKER');assert.equal(checked.manifest.appId,undefined);
  assert.equal(checked.appRoot,pkg.payload);assert.equal(checked.manifest.files.length,3);
  assert.equal((await verifyAddon({root:pkg.root,trustedKeys:f.trustedKeys,coreVersion:'0.1.22-x-DEV46'})).moduleKind,'addon');
  assert.equal(addonArchiveFilename('DOCKER','0.0.1+a-DEV.6'),'Bonni-Docker-Addon-v0.0.1a-DEV.6.zip');
});

test('addon requires RELEASE plus ADDON scope and addon signing domain',async t=>{
  const f=await fixture(t);
  for(const options of [{scopes:['RELEASE','APP:DOCKER']},{scopes:['RELEASE','RELEASE']},{scopes:['ADDON:DOCKER','ADDON:DOCKER']},{domain:'BONNI-STANDALONE-APP/v1\n'}]) {
    const pkg=await f.pack(options);await assert.rejects(pkg.verify(),{code:'APP_SIGNATURE_INVALID'});
  }
  const missing=await f.pack({scopes:['ADDON:DOCKER']});await assert.rejects(missing.verify(),{code:'APP_MANIFEST_INVALID'});
  const noAddonTrust=new Map([...f.trustedKeys].filter(([key])=>key!=='fixture-addon'));
  const pkg=await f.pack();await assert.rejects(pkg.verify({trustedKeys:noAddonTrust}),{code:'APP_SIGNATURE_INVALID'});
});

test('certified addon payload key, kind, module version and package version must match',async t=>{
  const f=await fixture(t);
  for(const module of [{kind:'app'},{key:'app.docker'},{key:'addon.other'},{version:'1.0.1'}]) {
    const pkg=await f.pack({module});await assert.rejects(pkg.verify(),{code:'APP_MODULE_MANIFEST_MISMATCH'});
  }
  const pkg=await f.pack({package:{version:'1.0.1'}});await assert.rejects(pkg.verify(),{code:'APP_VERSION_MISMATCH'});
  const wrongSchema=await f.pack({signed:{schema:'bonni.standalone-app/v1'}});await assert.rejects(wrongSchema.verify(),{code:'APP_MANIFEST_INVALID'});
  const wrongPayload=await f.pack({payloadType:'APP'});await assert.rejects(wrongPayload.verify(),{code:'ENOENT'});
});

test('tampering, mixed identities/envelopes, replay and unlisted outer files are rejected',async t=>{
  const f=await fixture(t),tampered=await f.pack();
  await fs.appendFile(path.join(tampered.payload,'entry.mjs'),'// changed after signing\n');
  await assert.rejects(tampered.verify(),{code:'APP_PAYLOAD_CHANGED'});
  const signatureTamper=await f.pack(),signature=Buffer.from(signatureTamper.envelope.signatures[1].signature,'base64');
  signature[0]^=1;signatureTamper.envelope.signatures[1].signature=signature.toString('base64');
  await fs.writeFile(signatureTamper.envelopeFile,JSON.stringify(signatureTamper.envelope));
  await assert.rejects(signatureTamper.verify(),{code:'APP_SIGNATURE_INVALID'});
  const mixedIdentity=await f.pack({signed:{appId:'DOCKER'}});await assert.rejects(mixedIdentity.verify(),{code:'APP_MANIFEST_INVALID'});
  const mixedEnvelope=await f.pack();await fs.writeFile(path.join(mixedEnvelope.root,'APP-RELEASE.json'),JSON.stringify(mixedEnvelope.envelope));
  await assert.rejects(mixedEnvelope.verify(),{code:'APP_MANIFEST_INVALID'});
  const extra=await f.pack();await fs.writeFile(path.join(extra.root,'EXTRA.txt'),'not inventoried');
  await assert.rejects(extra.verify(),{code:'APP_UNEXPECTED_FILE'});
  const replay=await f.pack();await assert.rejects(replay.verify({lastSequence:1}),{code:'APP_RELEASE_REPLAY'});
  const tooNew=await f.pack({signed:{minimumCoreVersion:'0.1.22-x-DEV47'}});await assert.rejects(tooNew.verify(),{code:'APP_CORE_TOO_OLD'});
});

test('legacy app verify/install and same-ID addon retain separate directories and receipts',async t=>{
  const f=await fixture(t),app=await f.pack({kind:'app'}),addon=await f.pack(),runtime=await f.installer();
  assert.equal((await app.verify()).moduleKind,'app');
  await assert.rejects(verifyAddon({root:app.root,trustedKeys:f.trustedKeys}),{code:'APP_MODULE_MANIFEST_MISMATCH'});
  const appRequest=await runtime.put(app),addonRequest=await runtime.put(addon);
  assert.equal((await runtime.service.apply(appRequest)).appId,'DOCKER');
  const result=await runtime.service.apply(addonRequest);assert.equal(result.addonId,'DOCKER');assert.equal(result.moduleKind,'addon');assert.equal(result.appId,undefined);
  for(const parent of ['app','addons'])assert.ok((await fs.stat(path.join(runtime.systemRoot,parent,'docker/entry.mjs'))).isFile());
  const receipts=path.join(runtime.stateRoot,'app-install');
  const appReceipt=JSON.parse(await fs.readFile(path.join(receipts,'docker.json'),'utf8'));
  const addonReceipt=JSON.parse(await fs.readFile(path.join(receipts,'addons/docker.json'),'utf8'));
  assert.equal(appReceipt.appId,'DOCKER');assert.equal(addonReceipt.addonId,'DOCKER');
  const listing=await runtime.service.list();assert.equal(listing.local.length,2);
  assert.deepEqual(listing.local.map(item=>item.moduleKey).sort(),['addon.docker','app.docker']);
  const addonItem=listing.local.find(item=>item.moduleKind==='addon');assert.equal(addonItem.addonId,'DOCKER');assert.equal(addonItem.appId,undefined);assert.equal(addonItem.versionStatus,'installed');
  const repeat=await runtime.service.apply(addonRequest);assert.equal(repeat.alreadyInstalled,true);
  assert.equal(repeat.moduleKind,'addon');assert.equal(repeat.addonId,'DOCKER');assert.equal(repeat.moduleKey,'addon.docker');assert.equal(repeat.appId,undefined);
});

test('DEV confirmation is explicit and unsigned or malformed requests never reach adapters',async t=>{
  const f=await fixture(t),runtime=await f.installer(),dev=await f.pack({version:'0.0.1+a-DEV.6'});
  const request=await runtime.put(dev);
  await assert.rejects(runtime.service.apply(request),{code:'APP_DEV_CONFIRMATION_REQUIRED'});assert.equal(runtime.state.calls.length,0);
  const result=await runtime.service.apply({...request,acceptDevRisk:true});assert.equal(result.ok,true);
  const unsigned=await f.pack({version:'1.0.1',unsigned:true}),unsignedRequest=await runtime.put(unsigned),calls=runtime.state.calls.length;
  await assert.rejects(runtime.service.apply(unsignedRequest),{code:'APP_MANIFEST_INVALID'});assert.equal(runtime.state.calls.length,calls);
  for(const bad of [{...request,moduleKind:undefined},{...request,appId:'DOCKER'},{...request,moduleKind:'plugin'},{...request,moduleKind:'app'}]) {
    await assert.rejects(runtime.service.apply(bad),{code:'APP_INSTALL_REQUEST_INVALID'});assert.equal(runtime.state.calls.length,calls);
  }
});

test('actual archive extraction rejects unlisted files before installation and changed-sequence replay',async t=>{
  const f=await fixture(t),runtime=await f.installer(),extra=await f.pack();
  await fs.writeFile(path.join(extra.root,'unlisted.txt'),'fixture');const extraRequest=await runtime.put(extra);
  await assert.rejects(runtime.service.apply(extraRequest),{code:'APP_UNEXPECTED_FILE'});assert.equal(runtime.state.calls.length,0);
  const first=await f.pack({version:'1.0.1',sequence:2});await runtime.service.apply(await runtime.put(first));
  const replay=await f.pack({version:'1.0.2',sequence:2}),before=runtime.state.calls.length;
  await assert.rejects(runtime.service.apply(await runtime.put(replay)),{code:'APP_RELEASE_REPLAY'});assert.equal(runtime.state.calls.length,before);
});

test('failed addon replacement restores previous tree and leaves its receipt intact',async t=>{
  const f=await fixture(t),runtime=await f.installer(),first=await f.pack({entry:'export const version="first";\n'});
  await runtime.service.apply(await runtime.put(first));
  const receiptFile=path.join(runtime.stateRoot,'app-install/addons/docker.json'),receiptBefore=await fs.readFile(receiptFile);
  const next=await f.pack({version:'1.0.1',sequence:2,entry:'export const version="second";\n'});runtime.state.failInstall=true;
  await assert.rejects(runtime.service.apply(await runtime.put(next)),{code:'FIXTURE_INSTALL_REJECTED'});
  assert.equal(await fs.readFile(path.join(runtime.systemRoot,'addons/docker/entry.mjs'),'utf8'),'export const version="first";\n');
  assert.deepEqual(await fs.readFile(receiptFile),receiptBefore);
  assert.equal(runtime.state.calls.at(-1).operation,'rollback');
});

test('addon receipts cannot collide with a legacy APP identifier beginning ADDON-',async t=>{
  const f=await fixture(t),runtime=await f.installer(),legacy=await f.pack({kind:'app',id:'ADDON-DOCKER'}),addon=await f.pack();
  await runtime.service.apply(await runtime.put(legacy));await runtime.service.apply(await runtime.put(addon));
  const home=path.join(runtime.stateRoot,'app-install');
  const legacyReceipt=JSON.parse(await fs.readFile(path.join(home,'addon-docker.json'),'utf8'));
  const addonReceipt=JSON.parse(await fs.readFile(path.join(home,'addons/docker.json'),'utf8'));
  assert.equal(legacyReceipt.appId,'ADDON-DOCKER');assert.equal(addonReceipt.addonId,'DOCKER');
  assert.ok((await fs.stat(path.join(runtime.systemRoot,'app/addon-docker/entry.mjs'))).isFile());
  assert.ok((await fs.stat(path.join(runtime.systemRoot,'addons/docker/entry.mjs'))).isFile());
});

test('verified install staging scopes activation and identical-archive backfill never reexecutes adapters',async t=>{
  const f=await fixture(t),events=[];
  const runtime=await f.installer(async(checked,input)=>{
    assert.equal(checked.packageManifest.signatures.length,2);
    assert.equal(input.destination,path.join(runtime.systemRoot,'addons/docker'));
    assert.match(input.archiveSha256,/^[a-f0-9]{64}$/);
    events.push('prepare');
    return {run:async work=>{events.push('run');return work();},commit:async()=>{events.push('commit');},rollback:async()=>{events.push('rollback');}};
  });
  const pkg=await f.pack(),request=await runtime.put(pkg);
  await runtime.service.apply(request);assert.deepEqual(events,['prepare','run','commit']);
  const previousCalls=runtime.state.calls.length;events.length=0;
  const repeat=await runtime.service.apply(request);assert.equal(repeat.alreadyInstalled,true);
  assert.deepEqual(events,['prepare','commit']);assert.equal(runtime.state.calls.length,previousCalls);
});

test('installation failure restores provenance before invoking the old runtime rollback adapter',async t=>{
  const f=await fixture(t);let runtime;
  runtime=await f.installer(async()=>({run:work=>work(),commit:async()=>{},rollback:async()=>{runtime.state.calls.push({operation:'provenanceRollback'});}}));
  const first=await f.pack();await runtime.service.apply(await runtime.put(first));runtime.state.failInstall=true;
  const next=await f.pack({version:'1.0.1',sequence:2});
  await assert.rejects(runtime.service.apply(await runtime.put(next)),{code:'FIXTURE_INSTALL_REJECTED'});
  assert.deepEqual(runtime.state.calls.slice(-2).map(call=>call.operation),['provenanceRollback','rollback']);
});

test('failed provenance issuance cannot reach database preflight, replacement or activation',async t=>{
  const f=await fixture(t),runtime=await f.installer(async()=>{throw Object.assign(new Error('PROOF_DENIED'),{code:'PROOF_DENIED'});});
  await assert.rejects(runtime.service.apply(await runtime.put(await f.pack())),{code:'PROOF_DENIED'});
  assert.equal(runtime.state.calls.length,0);
  await assert.rejects(fs.stat(path.join(runtime.systemRoot,'addons/docker')),{code:'ENOENT'});
});
