import assert from 'node:assert/strict';
import {test} from 'node:test';
import express from 'express';
import {createIdentitiesManagementRouter} from '../dist/platform/security/identities/http.js';
import {IdentityError} from '../dist/platform/security/identities/service.js';

test('management HTTP routes are strict, uncached and never accept request-supplied operator or role',async()=>{
 const calls=[];let authenticated=true;
 const service={async listPeople(input,actor){calls.push(['list',input,actor]);return{identities:[],nextCursor:null}},async createPerson(input,actor){calls.push(['create',input,actor]);return{identityId:'person-one',personId:'person-one',displayName:input.displayName}},async identify(code,actor){calls.push(['identify',code,actor]);return{identityId:'person-one',personId:'person-one'}},async listCodes(id){calls.push(['codes',id]);return[]},async issueCode(id,input){calls.push(['issue',id,input]);return{credential:{id:'code-one'},code:'test-code',qrCodeDataUrl:'test-image'}},async revokeCode(id,codeId){calls.push(['revoke',id,codeId]);return{revoked:true}},async get(id){return{identityId:id,personId:id}}};
 const app=express();app.use(express.json({limit:'16kb'}));app.use('/identities',createIdentitiesManagementRouter(service,()=>{if(!authenticated)throw new IdentityError('IDENTITY_UNAUTHENTICATED',401);return{accountId:'verified-operator',roles:[],permissions:['auth.users.write']}},work=>work()));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});const base=`http://127.0.0.1:${server.address().port}/identities`;
 const post=(path,input)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':'7ad1a96b-4e75-4235-ad00-4ac777244cc4'},body:JSON.stringify(input)});
 try{
 let response=await post('',{displayName:'Ohne Account'});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).identityId,'person-one');assert.equal(calls.at(-1)[2].accountId,'verified-operator');
 const count=calls.length;response=await post('',{displayName:'X',accountId:'victim',roles:['ADMIN']});assert.equal(response.status,400);assert.equal(calls.length,count);
 response=await post('/identify',{code:'code',personId:'victim'});assert.equal(response.status,400);assert.equal(calls.length,count);
 response=await post('/identify',{code:'code'});assert.equal(response.status,200);assert.equal(calls.at(-1)[2].accountId,'verified-operator');
 response=await post('/person-one/codes',{label:'Ausweis',expiresAt:null});assert.equal(response.status,200);assert.deepEqual(calls.at(-1),['issue','person-one',{label:'Ausweis',expiresAt:null}]);
 response=await post('/person-one/codes/code-one/revoke',{});assert.equal(response.status,200);assert.deepEqual(calls.at(-1),['revoke','person-one','code-one']);
 authenticated=false;response=await post('/identify',{code:'code'});assert.equal(response.status,401);assert.equal((await response.json()).code,'IDENTITY_UNAUTHENTICATED');
 }finally{await new Promise(resolve=>server.close(resolve))}
});
