import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hubInstallationPolicy,hubRemovalBlock} from '../apps/backend/dist/core/hub/hub-installation-policy.js';
const warehouse = (key:string)=>({ key, kind:'app', installed:true, enabled:false,
  dependsOn:['core.hub-products','core.hub-inventory'],
  metadata:{hubInventory:{contractVersion:'hub.inventory/v1'},
    hubProducts:{contractVersion:'hub.products/v2', operations:['get']}} });
const hub = {key:'addon.hub',kind:'addon',installed:true,enabled:true};
test('Hub belongs to the first warehouse app, including while disabled',()=>{
  for(const key of ['app.hocketapp','app.stueberlapp','app.worksapp']){
    const app = warehouse(key);
    assert.equal(hubInstallationPolicy([],app).required,true);
    assert.equal(hubInstallationPolicy([hub,app]).enabled,true);
    assert.deepEqual(hubRemovalBlock(hub.key,[hub,app])?.appKeys,[key]);
    assert.equal(hubRemovalBlock(app.key,[hub,app]),null);
    assert.equal(hubRemovalBlock(hub.key,[hub,{...app,installed:false}]),null);
  }
});
test('Two clients share one Hub, unrelated modules remain independent',()=>{
  const irrelevant = { key:'app.other',kind:'app',installed:true,enabled:true };
  const rows=[hub,irrelevant,warehouse('app.stueberlapp'),warehouse('app.hocketapp')];
  assert.deepEqual(hubInstallationPolicy(rows).appKeys,['app.hocketapp','app.stueberlapp']);
  assert.equal(hubInstallationPolicy([irrelevant]).required,false);
  assert.equal(hubInstallationPolicy([hub,irrelevant]).required,false);
});
