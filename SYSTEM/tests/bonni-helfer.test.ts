import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createModuleServicesRegistry} from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import {runWithVerifiedRequestIdentity} from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import {BonniHelferService,HELFER_VERSION} from '../apps/backend/dist/core/helfer/bonni-helfer.js';

const base={goal:'auto',kind:'unknown',rows:[],codes:0,weakText:false};
const helper=new BonniHelferService();
test('Barcode, Beleg und Führerschein sind getrennte Signale',()=>{
  assert.equal(helper.advise(base).action,'retry');
  assert.equal(helper.advise({...base,codes:1}).target,'barcode');
  assert.equal(helper.advise({...base,codes:2}).action,'choose');
  assert.equal(helper.advise({...base,codes:1,kind:'receipt'}).target,'receipt');
  assert.equal(helper.advise({...base,codes:1,kind:'receipt',goal:'barcode'}).target,'barcode');
  assert.equal(helper.advise({...base,kind:'driving_license',codes:1}).action,'guided_scan');
  assert.equal(helper.advise({...base,goal:'driving_license'}).reviewRequired,true);
  assert.equal(helper.advise({...base,kind:'mixed'}).action,'choose');
});
test('Zeilen zählen ab 1, Bilder und Klartext sind keine zulässigen Merkmale',()=>{
  const cable={...base,goal:'cable_table',kind:'cable_table'};
  assert.deepEqual(helper.advise({...cable,rows:[{confidence:70,ambiguousLetter:false},
    {confidence:69,ambiguousLetter:false},{confidence:92,ambiguousLetter:true}]}).checkRows,[2,3]);
  assert.equal(helper.advise(cable).action,'retry');
  for(const payload of [{...base,text:'x'},{...base,image:'x'},{...base,codes:51},{...base,goal:'other'},
    {...cable,rows:[{confidence:90,ambiguousLetter:false,nr:'1'}]},{...cable,rows:new Array(101).fill({})}])
    assert.throws(()=>helper.advise(payload),/HELFER_SIGNALS_INVALID/);
});
test('Nur angemeldete Aufrufe aktiver anfragender Module erreichen den Helfer',()=>{
  const registry=createModuleServicesRegistry();
  const manifest={key:'addon.test',dependsOn:['core.module-services'],metadata:{moduleServices:{provides:[],consumes:[]}}};
  assert.equal(registry.stage(manifest.key,manifest).runtime.helfer,undefined);
  const scope=registry.stage(manifest.key,{...manifest,metadata:{...manifest.metadata,bonniHelfer:HELFER_VERSION}});
  const port=scope.runtime.helfer!;
  assert.throws(()=>port.advise(base),/INACTIVE/);
  scope.activate();
  assert.throws(()=>port.advise(base),/AUTHENTICATION/);
  runWithVerifiedRequestIdentity({accountId:'user',loginName:'test',type:'MEMBER',roles:[],permissions:[],
    allowedApps:[],personId:null,memberId:null,credentialRevision:1},()=>{
    assert.equal(port.advise(base).schema,HELFER_VERSION);
    scope.dispose();
    assert.throws(()=>port.advise(base),/INACTIVE/);
  });
});
