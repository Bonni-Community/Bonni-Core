import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateCatalog,listGitHubApps,downloadApp} from '../scripts/apps/github-download.mjs';
import {addonArchiveFilename,appArchiveFilename} from '../scripts/apps/app-filename.mjs';
import {sha256,compareCoreVersions} from '../scripts/apps/app-package.mjs';

const repo='example/bonni-fixture',version='0.0.1+a-DEV.6',tag='fixture-dev6';
const body=Buffer.from('fixture-archive-bytes-only');
function entry(addon){
  const filename=addon?addonArchiveFilename('DOCKER',version):appArchiveFilename('RESSORTAPP',version);
  return {schema:addon?'bonni.addon-catalog-entry/v1':'bonni.app-catalog-entry/v1',
    ...(addon?{addonId:'DOCKER'}:{appId:'RESSORTAPP'}),repository:repo,filename,version,
    minimumCoreVersion:addon?'0.1.22-x-DEV46':'0.1.22',channel:'dev',releaseSequence:1,
    sizeBytes:body.length,sha256:sha256(body),releaseTag:tag,releaseNotes:'Fixture release only',
    downloadUrl:'https://github.com/'+repo+'/releases/download/'+tag+'/'+filename};
}
const rejects=(value,code='APP_CATALOG_INVALID')=>assert.throws(()=>validateCatalog(value,repo),{code});

test('catalog validators retain legacy apps and identify addons without app aliases',()=>{
  const app=entry(false);assert.equal(validateCatalog(app,repo),app);
  const addon=validateCatalog(entry(true),repo);
  assert.equal(addon.moduleKind,'addon');assert.equal(addon.moduleKey,'addon.docker');
  assert.equal(addon.addonId,'DOCKER');assert.equal('appId' in addon,false);
  assert.equal(compareCoreVersions('0.1.22-x-DEV46',addon.minimumCoreVersion),0);
  assert.equal(compareCoreVersions('0.1.22-x-DEV9','0.1.22-x-DEV46'),-1);
  assert.equal(compareCoreVersions('0.1.22+x','0.1.21'),1);
  rejects({...entry(true),appId:'DOCKER'});
  rejects({...entry(false),addonId:'RESSORTAPP'});
  rejects({...entry(true),filename:entry(false).filename});
  rejects({...entry(true),channel:'stable'},'APP_CATALOG_CHANNEL_INVALID');
  rejects({...entry(true),downloadUrl:'https://foreign.invalid/package.zip'},'APP_CATALOG_URL_INVALID');
});

test('real discovery reads separate Github metadata assets and downloads only the bound checksum',async()=>{
  const addon=entry(true),app=entry(false),seen=[];
  const releases=[{draft:false,prerelease:true,tag_name:tag,body:'Fixture',assets:[
    {name:'BONNI-APP.json',id:10,size:1000},{name:'BONNI-ADDON.json',id:11,size:1000}]}];
  const fetchImpl=async address=>{
    seen.push(address);
    if(address.startsWith('https://api.github.com/repos/'))return Response.json(releases);
    if(address.endsWith('/BONNI-APP.json'))return Response.json(app);
    if(address.endsWith('/BONNI-ADDON.json'))return Response.json(addon);
    if(address===addon.downloadUrl)return new Response(body);
    return new Response('',{status:404});
  };
  const found=await listGitHubApps(repo,{fetchImpl});assert.equal(found.length,2);
  assert.equal(found[0].appId,'RESSORTAPP');assert.equal(found[1].addonId,'DOCKER');
  assert.equal(found[1].moduleKind,'addon');
  assert.deepEqual(await downloadApp(found[1],repo,{fetchImpl}),body);
  assert.equal(seen.length,4);assert(seen.every(address=>new URL(address).hostname==='api.github.com'||new URL(address).hostname==='github.com'));
  await assert.rejects(downloadApp({...found[1],sha256:'0'.repeat(64)},repo,{fetchImpl}),{code:'APP_DOWNLOAD_CHECKSUM_MISMATCH'});
});

test('a metadata asset cannot change its app/addon identity or manufacture a different release',async()=>{
  const one={draft:false,prerelease:true,tag_name:tag,assets:[{name:'BONNI-APP.json',id:10,size:1000}]};
  const fetchImpl=async address=>address.startsWith('https://api.github.com/')?Response.json([one]):Response.json(entry(true));
  await assert.rejects(listGitHubApps(repo,{fetchImpl}),{code:'APP_CATALOG_INVALID'});
  const different={...entry(true),releaseTag:'different'};
  rejects(different,'APP_CATALOG_URL_INVALID');
});
