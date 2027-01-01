import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStagedCustomerAccessRuntime, customerHubIdentity, validateCustomerAccessManifest, boundedCustomerJson, guardCustomerReservation, guardCustomerFinish, rememberCustomerPreparation } from '../dist/core/customer-access/module-customer-access.js';
import { hubInvocationIdentity } from '../dist/core/network-requests/verified-network-invocation.js';
import { getVerifiedRequestIdentity, runWithVerifiedRequestIdentity } from '../dist/platform/auth/request-identity/request-identity-context.js';

const manifest={key:'app.worksapp',dependsOn:['core.identities','core.customer-access'],metadata:{customerAccess:{contractVersion:'bonni.customer-access/v1'}}};
function fixture(){const seen=[];let frozen=false;const staged=createStagedCustomerAccessRuntime('app.worksapp',manifest,{withWriteLock:work=>work(),async assertPersonAvailable(id){seen.push(id);if(frozen)throw Error('erasure');}});return {staged,seen,freeze:()=>frozen=true};}

test('only the explicitly declared Works customer capability can activate',async()=>{
  assert.deepEqual(validateCustomerAccessManifest(manifest),[]);
  assert.ok(validateCustomerAccessManifest({...manifest,key:'app.hocketapp'}).length);
  assert.ok(validateCustomerAccessManifest({...manifest,dependsOn:['core.customer-access']}).length);
  const f=fixture();await assert.rejects(f.staged.runtime.run({identityId:'p',rentalId:'r'},async()=>1),{code:'CUSTOMER_ACCESS_INACTIVE'});
  f.staged.activate();assert.equal(await f.staged.runtime.run({identityId:'p',rentalId:'r'},async()=>1),1);
  f.staged.dispose();await assert.rejects(f.staged.runtime.run({identityId:'p',rentalId:'r'},async()=>1),{code:'CUSTOMER_ACCESS_INACTIVE'});
});

test('customer invocation clears a logged-in operator and grants only Works reservations, never a Core account',async()=>{
  const f=fixture();f.staged.activate();
  const operator={accountId:'manager',loginName:'Manager',type:'MEMBER',roles:['ADMIN'],permissions:['*'],allowedApps:['app.worksapp'],personId:'operator',memberId:null,credentialRevision:0};
  await runWithVerifiedRequestIdentity(operator,async()=>{
    await f.staged.runtime.run({identityId:'customer-person',rentalId:'booking'},async context=>{
      assert.equal(getVerifiedRequestIdentity(),null);
      assert.ok(context.principalId.startsWith('CUSTOMER_LINK:'));
      const permission=hubInvocationIdentity('app.worksapp',manifest,'prepare');
      assert.deepEqual(permission.permissions,['hub.products.read','hub.stock.read','hub.stock.reserve']);
      assert.equal(permission.permissions.includes('hub.stock.write'),false);
      assert.equal(hubInvocationIdentity('app.hocketapp',manifest,'prepare'),null);
      assert.equal(hubInvocationIdentity('app.worksapp',manifest,'manage'),null);
      assert.equal(hubInvocationIdentity('app.worksapp',manifest,'configure'),null);
      assert.equal(f.staged.runtime.current().identityId,'customer-person');
    });
    assert.equal(getVerifiedRequestIdentity().accountId,'manager');
  });
  assert.equal(customerHubIdentity('app.worksapp','snapshot'),null);assert.deepEqual(f.seen,['customer-person']);
});

test('parallel customers keep separate booking contexts and disposal stops in-flight capability use',async()=>{
  const f=fixture();f.staged.activate();
  await Promise.all(['one','two'].map(identityId=>f.staged.runtime.run({identityId,rentalId:'booking-'+identityId},async()=>{
    await new Promise(resolve=>setImmediate(resolve));assert.equal(f.staged.runtime.current().identityId,identityId);
  })));
  await f.staged.runtime.run({identityId:'one',rentalId:'booking'},async()=>{
    const rights=customerHubIdentity('app.worksapp','prepare');f.staged.dispose();assert.throws(()=>rights.assertCurrent(),{code:'CUSTOMER_ACCESS_INACTIVE'});
  }).catch(error=>assert.equal(error.code,'CUSTOMER_ACCESS_INACTIVE'));
});

test('person erasure and malformed claims stop work before any app callback',async()=>{
  const f=fixture();f.staged.activate();let called=false;f.freeze();
  await assert.rejects(f.staged.runtime.run({identityId:'person',rentalId:'booking'},async()=>{called=true;}),/erasure/);assert.equal(called,false);
  for(const input of [{identityId:'person',rentalId:'../booking'},{identityId:'person',rentalId:'booking',roles:['ADMIN']},{}])await assert.rejects(f.staged.runtime.run(input,async()=>{}),{code:'CUSTOMER_ACCESS_INPUT_INVALID'});
});

test('public customer JSON has a small independent limit without changing other app endpoints',async()=>{
  const app=express();app.use(boundedCustomerJson);app.use(express.json({limit:'1mb'}));
  app.post('/api/apps/worksapp/customer/view',(_req,res)=>res.json({ok:true}));app.post('/api/other',(_req,res)=>res.json({ok:true}));
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:'bounded'}));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  try{
    const body=JSON.stringify({large:'x'.repeat(270000)}),headers={'Content-Type':'application/json'};
    assert.equal((await fetch(origin+'/api/apps/worksapp/customer/view',{method:'POST',headers,body})).status,413);
    assert.equal((await fetch(origin+'/api/other',{method:'POST',headers,body})).status,200);
  }finally{await new Promise(resolve=>server.close(resolve));}
});


test('booking context permits its own return buffer and safety block while preserving all unrelated claims',async()=>{
  const f=fixture();f.staged.activate();
  const claim={key:'rental:booking',productId:'p',stockItemId:'stock',quantity:'1',startsAt:'2026-12-10T09:00:00.000Z',endsAt:'2026-12-10T10:00:00.000Z',state:'RESERVED',purpose:'RENTAL',sourceModule:'app.worksapp',scope:'materials'};
  const other={...claim,key:'rental:other',stockItemId:'other-stock'};
  const snapshot={claims:[claim,other]};
  await f.staged.runtime.run({identityId:'person',rentalId:'booking'},async()=>{
    const buffer={...claim,key:'rental-buffer:booking',purpose:'BUFFER'};
    const block={...claim,key:'block:stock',purpose:'SERVICE',state:'QUARANTINED',endsAt:null};
    const input={operationId:'op',claimScope:'materials',changes:[],claims:[buffer,block,other]};
    assert.equal(guardCustomerReservation('app.worksapp',input,snapshot,0),true);
    assert.throws(()=>guardCustomerReservation('app.worksapp',{...input,changes:[{productId:'p',delta:'-1'}]},snapshot,0),{code:'HUB_PERMISSION_DENIED'});
    assert.throws(()=>guardCustomerReservation('app.worksapp',{...input,claims:[buffer,block]},snapshot,0),{code:'HUB_PERMISSION_DENIED'});
    assert.throws(()=>guardCustomerReservation('app.worksapp',{...input,claims:[buffer,{...block,stockItemId:'other-stock'},other]},snapshot,0),{code:'HUB_PERMISSION_DENIED'});
    assert.throws(()=>guardCustomerReservation('app.worksapp',{...input,claims:[buffer,other]},{claims:[claim,block,other]},0),{code:'HUB_PERMISSION_DENIED'});
    assert.throws(()=>guardCustomerFinish('app.worksapp',{operationId:'guessed'}),{code:'HUB_PERMISSION_DENIED'});
    rememberCustomerPreparation('app.worksapp','op');assert.equal(guardCustomerFinish('app.worksapp',{operationId:'op'}),true);
  });
});

test('the actual Hub registry accepts a customer return buffer but rejects stock changes and unrelated finish calls',async()=>{
  const {createHubInventoryRegistry}=await import('../dist/core/hub/hub-inventory-registry.js');
  const f=fixture();f.staged.activate();
  let claims=[{key:'rental:booking',productId:'product',stockItemId:'stock',quantity:'1',startsAt:'2090-01-01T09:00:00.000Z',endsAt:'2090-01-01T10:00:00.000Z',state:'RESERVED',purpose:'RENTAL',sourceModule:'app.worksapp',scope:'materials'}];
  const registry=createHubInventoryRegistry({mode:async()=>({mode:'HUB',pendingApps:[]}),sourceInstanceId:async()=> 'instance'}),intents=new Map();
  const provider=registry.stage('addon.hub',{key:'addon.hub',kind:'addon',dependsOn:['core.hub-inventory-provider']});
  provider.providerRuntime.register({contractVersion:'hub.inventory/v1',async invoke(operation,input,context){
    if(operation==='snapshot')return {revision:0,claims:structuredClone(claims),products:[]};
    if(operation==='prepare'){assert.equal(context.reservationOnly,false);intents.set(input.operationId,input);return {state:'PREPARED',operationId:input.operationId};}
    if(operation==='finish'){const intent=intents.get(input.operationId);assert.ok(intent);claims=intent.claims.map(claim=>({...claim,sourceModule:'app.worksapp',scope:'materials'}));return {state:'COMMITTED',operationId:input.operationId};}
    throw Error(operation);
  }});provider.activate();
  const consumer=registry.stage('app.worksapp',{key:'app.worksapp',dependsOn:['core.hub-inventory'],permissions:{requires:['hub.products.read','hub.stock.read','hub.stock.write','hub.stock.reserve']},metadata:{hubInventory:{contractVersion:'hub.inventory/v1',operations:['snapshot','prepare','finish']}}});consumer.activate();
  await f.staged.runtime.run({identityId:'person',rentalId:'booking'},async()=>{
    const buffer={...claims[0],key:'rental-buffer:booking',purpose:'BUFFER'};delete buffer.scope;delete buffer.sourceModule;
    await assert.rejects(consumer.client.prepare({operationId:'bad',claimScope:'materials',changes:[{productId:'product',delta:'-1'}],claims:[buffer]}),{code:'HUB_PERMISSION_DENIED'});
    await consumer.client.prepare({operationId:'good',claimScope:'materials',changes:[],claims:[buffer],expectedRevision:0});
    await assert.rejects(consumer.client.finish({operationId:'other',decision:'COMMIT'}),{code:'HUB_PERMISSION_DENIED'});
    await consumer.client.finish({operationId:'good',decision:'COMMIT'});
  });
  assert.equal(claims[0].purpose,'BUFFER');consumer.dispose();provider.dispose();
});
