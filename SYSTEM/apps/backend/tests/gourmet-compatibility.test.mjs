import test from 'node:test';
import assert from 'node:assert/strict';
import {gourmetCompatibilityIssues} from '../dist/platform/module-manager/compatibility/gourmet-compatibility.js';
import {compareModuleVersions} from '../dist/platform/module-manager/compatibility/module-version.js';
import {versionParts,compareVersions,packageChannel,coreVersionParts} from '../scripts/apps/app-package.mjs';
import {addonArchiveFilename,appArchiveFilename,isAddonArchiveFilename,isAppArchiveFilename} from '../scripts/apps/app-filename.mjs';

const route={method:'PUT',path:'/menu/attendance',body:{type:'json',maxBytes:2048},responseType:'json'};
const base='/api/addons/gourmet';
const frontend=(moduleId,basePath,routes)=>({integration:'iframe',transport:'opaque-rpc-v1',rpcContract:{
  schemaVersion:'bonni.module-rpc/v1',moduleId,basePath,maxBodyBytes:4096,routes}});
const g={key:'addon.gourmet',kind:'addon',version:'0.1.1-x-DEV37+a',dependsOn:['app.stueberlapp'],
  metadata:{coreLine:'x',extensionTarget:{moduleKey:'app.stueberlapp',area:'gourmet',contract:'stueberl.extension/v1',warehouseContract:'stueberl.warehouse.gourmet/v1'},
    database:{mode:'scoped-v1',domain:'gourmet',delegates:['gourmetActivity','gourmetCookbook','gourmetFood','gourmetRecipe','gourmetSettings'],schemaUpgrade:{schema:'bonni.app-schema-upgrade/v1'}}},
  frontend:frontend('addon.gourmet',base,[route])};
const s={key:'app.stueberlapp',kind:'app',version:'0.2.2-x-DEV41+a',metadata:{coreLine:'x'},
  provides:['stueberl.warehouse'],permissions:{provides:['module.app-stueberlapp.manager','module.app-stueberlapp.member']},
  frontend:frontend('app.stueberlapp','/api/apps/stueberlapp',[{...route,path:base+route.path}])};
function check(candidate,modules=[s,g]) {
  const installed=new Map(modules.map(m=>[m.key,{installed:true,enabled:true}]));
  const manifests=new Map(modules.map(m=>[m.key,m]));
  return gourmetCompatibilityIssues(candidate,installed,manifests);
}
test('either package can move ahead while the existing v1 forwarding contract is kept',()=>{
  const next=structuredClone(s);
  next.version='0.2.2-x-DEV100+a';
  next.frontend.rpcContract.routes[0].body.maxBytes*=2;
  next.frontend.rpcContract.routes.push({method:'GET',path:'/new-feature'});
  next.metadata.extensionContracts=['stueberl.extension/v1','stueberl.extension/v2','stueberl.warehouse.gourmet/v1'];
  assert.deepEqual(check(next),[]);
  assert.deepEqual(check({...g,version:'0.1.1-x-DEV89+a'},[next,g]),[]);
  assert.deepEqual(check({...s,frontend:undefined},[s]),[],'Gourmet stays optional');
});
test('a breaking host or addon replacement is refused before a compatible peer is lost',()=>{
  for(const change of [
    m=>m.frontend.rpcContract.routes.splice(0,1),
    m=>m.frontend.rpcContract.routes[0].body.maxBytes--,
    m=>m.frontend.rpcContract.routes[0].method='GET',
    m=>m.frontend.rpcContract.routes[0].responseType='text',
    m=>m.metadata.extensionContracts=['stueberl.extension/v2','stueberl.warehouse.gourmet/v1'],
    m=>m.permissions.provides.pop(),m=>m.provides=[],m=>m.metadata.coreLine='main'
  ]) {
    const next=structuredClone(s);change(next);
    assert.ok(check(next).length);
    assert.ok(check(g,[next,g]).length);
  }
  const next=structuredClone(g);
  next.frontend.rpcContract.routes.push({method:'GET',path:'/new-dependency'});
  assert.ok(check(next).length);
  assert.ok(check(g,[g]).length);
});
test('x development revisions compare numerically, remain dev-only and survive archive name validation',()=>{
  for(const version of ['0.1.1-x-DEV37+a','0.2.2-x-DEV41+a','0.1.22-x-DEV62']) {
    assert.equal(packageChannel(version),'dev');
    assert.ok(isAddonArchiveFilename(addonArchiveFilename('GOURMET',version)));
    assert.ok(isAppArchiveFilename(appArchiveFilename('STUEBERLAPP',version)));
  }
  for(const compare of [compareVersions,compareModuleVersions]){
    assert.equal(compare('0.2.2-x-DEV100+a','0.2.2-x-DEV99+a'),1);
    assert.equal(compare('0.1.22-x-DEV9','0.1.22-x-DEV62'),-1);
    assert.equal(compare('0.1.1-x-DEV37+a','0.1.0+a-DEV.36'),1);
    assert.equal(compare('0.1.1-x-DEV37+a','0.1.1'),-1);
  }
  for(const v of ['0.1.1-x-DEV0+a','0.1.1-x-DEV37+a.foo','0.1.1-x-DEV099','0.1.1-x-DEV37+X'])assert.throws(()=>versionParts(v));
  assert.throws(()=>coreVersionParts(g.version));
});
