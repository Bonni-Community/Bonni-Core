import test from 'node:test';
import assert from 'node:assert/strict';
import {createStagedCustomerAccessRuntime,customerHubIdentity} from '../dist/core/customer-access/module-customer-access.js';
const manifest={key:'app.worksapp',dependsOn:['core.identities','core.customer-access'],metadata:{customerAccess:{contractVersion:'bonni.customer-access/v1'}}};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};

test('customer capabilities expire when the individual request completes',async()=>{
 const staged=createStagedCustomerAccessRuntime('app.worksapp',manifest,{withWriteLock:work=>work(),assertPersonAvailable:async()=>{}});staged.activate();
 const gate=deferred();let escaped,rights;
 await staged.runtime.run({identityId:'person-one',rentalId:'rental-one'},async()=>{
  rights=customerHubIdentity('app.worksapp','snapshot');
  escaped=gate.promise.then(()=>customerHubIdentity('app.worksapp','snapshot'));
 });
 gate.resolve();
 await assert.rejects(escaped,{code:'CUSTOMER_ACCESS_INACTIVE'});
 assert.throws(()=>rights.assertCurrent(),{code:'CUSTOMER_ACCESS_INACTIVE'});
});
test('a rejected customer callback expires retained asynchronous work too',async()=>{
 const staged=createStagedCustomerAccessRuntime('app.worksapp',manifest,{withWriteLock:work=>work(),assertPersonAvailable:async()=>{}});staged.activate();
 const gate=deferred();let escaped;
 await assert.rejects(staged.runtime.run({identityId:'person-one',rentalId:'rental-one'},async()=>{escaped=gate.promise.then(()=>staged.runtime.current());throw Error('callback rejected')}),/callback rejected/);
 gate.resolve();await assert.rejects(escaped,{code:'CUSTOMER_ACCESS_INACTIVE'});
});
test('customer identity and rental are fixed before asynchronous identity validation',async()=>{
 const gate=deferred(),started=deferred(),seen=[];
 const staged=createStagedCustomerAccessRuntime('app.worksapp',manifest,{withWriteLock:work=>work(),assertPersonAvailable:async id=>{seen.push(id);started.resolve();await gate.promise}});staged.activate();
 const input={identityId:'person-one',rentalId:'rental-one'};
 const result=staged.runtime.run(input,async()=>staged.runtime.current());await started.promise;
 input.identityId='person-unchecked';input.rentalId='other-rental';gate.resolve();
 assert.equal((await result).identityId,'person-one');assert.deepEqual(seen,['person-one']);
});
