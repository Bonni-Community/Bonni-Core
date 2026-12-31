import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import http from '@bonni/core-http';
import {cloudFixture,ALICE,BOB,INPUT,ACCESS,REFRESH} from './cloud-fixture.js';
import {createCloudConnectionsRouter,cloudOAuthCallbackRouter} from '../apps/backend/dist/system/routes/explorer/cloud/cloud.routes.js';
import {cloudItemPath,cloudNamePath} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-paths.js';

test('actual cloud router composes auth, one-use OAuth, private store, IDOR, CAS and safe file responses',async t=>{
 const f=cloudFixture(t);let actor:string|undefined=ALICE,admin=false;
 const surface=http();surface.use('/public',cloudOAuthCallbackRouter);surface.use('/cloud',createCloudConnectionsRouter(f.service,{authenticate(req,_res,next){if(actor)req.auth={accountId:actor,roles:admin?['SYSTEM_ADMIN']:[]};req.user={accountId:BOB};return next();},administrator(_req,res,next){if(!admin)return res.status(403).json({error:{code:'FORBIDDEN'}});return next();}}));
 const app=await surface.createNestApplication(),server=app.getHttpAdapter().getInstance();t.after(()=>app.close());
 const request=(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,payload?:any,headers:Record<string,string>={})=>server.inject({method,url:'/cloud'+url,...(payload!==undefined?{payload}:{}),headers:{...(payload!==undefined&&!Buffer.isBuffer(payload)?{'content-type':'application/json'}:{}),...headers}});
 const noSecret=(text:string)=>{for(const secret of [ACCESS,REFRESH,'fixture-client-secret','mpd1.','tokensEncrypted','secretEncrypted'])assert.ok(!text.includes(secret),secret);};
 actor=undefined;for(const[method,url]of [['GET','/'],['POST','/oauth/start'],['POST','/oauth/complete'],['PUT','/providers/google/config'],['GET','/not-owned/entries']]as const){const response=await request(method,url,method==='GET'?undefined:INPUT);assert.equal(response.statusCode,401);}
 assert.equal(f.calls.length,0);actor=ALICE;
 let response=await request('POST','/oauth/start',{...INPUT,ownerId:BOB});assert.equal(response.statusCode,400);assert.equal(f.rows.size,0);
 response=await request('POST','/oauth/start',INPUT);assert.equal(response.statusCode,200);noSecret(response.body);const grant=response.json();
 response=await request('POST','/oauth/complete',{grantId:grant.grantId,provider:grant.provider,state:grant.state,code:'fixture-code'});assert.equal(response.statusCode,201);noSecret(response.body);const own=response.json().connection;
 response=await request('POST','/oauth/complete',{grantId:grant.grantId,provider:grant.provider,state:grant.state,code:'fixture-code'});assert.equal(response.statusCode,404);assert.equal(f.calls.filter(v=>v==='exchange').length,1);
 actor=BOB;const before=f.calls.length;response=await request('GET',`/${own.id}/entries?path=`);assert.equal(response.statusCode,404);assert.equal(f.calls.length,before);
 actor=ALICE;response=await request('GET','/');assert.equal(response.statusCode,200);noSecret(response.body);assert.equal(response.json().providers.find((v:any)=>v.provider==='box').configurationRequired,true);
 response=await request('PUT','/providers/box/config',{clientId:'box-id',clientSecret:'box-secret'},{'if-match':'0'});assert.equal(response.statusCode,403);assert.equal(f.rows.has('cloud-oauth-provider:box'),false);
 admin=true;response=await request('PUT','/providers/box/config',{clientId:'box-id',clientSecret:'box-secret'},{'if-match':'0'});assert.equal(response.statusCode,200);assert.ok(!response.body.includes('box-secret'));assert.equal(response.json().configuration.hasClientSecret,true);
 response=await request('GET','/providers/box/config');assert.equal(response.statusCode,200);assert.equal(response.json().canManageConfiguration,true);
 response=await request('PUT','/providers/box/config',{clientId:'box-id',clientSecret:'new-secret',ownerId:BOB},{'if-match':'1'});assert.equal(response.statusCode,400);
 response=await request('PATCH',`/${own.id}`,{name:'changed'},{'if-match':'1'});assert.equal(response.statusCode,200);assert.equal(response.json().connection.revision,2);
 response=await request('DELETE',`/${own.id}`,undefined,{'if-match':'1'});assert.equal(response.statusCode,409);
 response=await request('GET',`/${own.id}/download?path=${encodeURIComponent(cloudItemPath('','file-id'))}`);assert.equal(response.statusCode,200);assert.equal(response.headers['content-type'],'application/octet-stream');assert.match(String(response.headers['content-disposition']),/^attachment;/);assert.equal(response.headers['x-content-type-options'],'nosniff');assert.equal(response.body,'<html>remote</html>');
 response=await request('POST',`/${own.id}/upload?path=${encodeURIComponent(cloudNamePath('','new.txt'))}`,Buffer.from('binary'),{'content-type':'application/octet-stream'});assert.equal(response.statusCode,200);
 const beforeDelete=f.calls.length;response=await request('DELETE',`/${own.id}/entry?path=${encodeURIComponent(cloudItemPath('','folder-id'))}&kind=directory`);assert.equal(response.statusCode,405);assert.equal(f.calls.length,beforeDelete);
 response=await request('GET',`/${own.id}/entries?path=&accountId=${BOB}`);assert.equal(response.statusCode,400);
 f.accounts.get(ALICE)!.isActive=false;response=await request('GET',`/${own.id}/entries?path=`);assert.equal(response.statusCode,401);f.accounts.get(ALICE)!.isActive=true;
 response=await request('DELETE',`/${own.id}`,undefined,{'if-match':'2'});assert.equal(response.statusCode,200);
});
test('public OAuth callback is a CSP-isolated static same-origin relay, never token exchange or reflected query HTML',async t=>{
 const surface=http();surface.use('/public',cloudOAuthCallbackRouter);const app=await surface.createNestApplication(),server=app.getHttpAdapter().getInstance();t.after(()=>app.close());
 const response=await server.inject({method:'GET',url:'/public/callback/google?state='+'A'.repeat(43)+'&code=%3Cscript%3Efixture%3C%2Fscript%3E'});
 assert.equal(response.statusCode,200);assert.equal(response.headers['cache-control'],'no-store');assert.equal(response.headers['referrer-policy'],'no-referrer');assert.match(String(response.headers['content-security-policy']),/default-src 'none'/);assert.ok(!response.body.includes('<script>fixture'));
 const script=/<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(response.body)![1]!;
 const messages:any[]=[];let cleared=false,closed=false;
 const context={URLSearchParams,location:{search:'?state='+'A'.repeat(43)+'&code=fixture-code',pathname:'/callback/google',origin:'https://bonni.invalid'},history:{replaceState(){cleared=true;}},window:{opener:{postMessage(message:any,origin:string){assert.equal(cleared,true);messages.push({message,origin});}},close(){closed=true;}},document:{getElementById(){return {textContent:''};}}};
 runInNewContext(script,context);assert.equal(messages.length,1);assert.equal(messages[0].origin,'https://bonni.invalid');assert.deepEqual(JSON.parse(JSON.stringify(messages[0].message)),{type:'bonni.cloud-oauth',provider:'google',state:'A'.repeat(43),code:'fixture-code'});assert.equal(closed,true);
 messages.length=0;context.location.search='?state='+'A'.repeat(43)+'&code=bad%20code';runInNewContext(script,context);assert.equal(messages[0].message.error,'oauth_error');assert.equal(messages[0].message.code,undefined);
 messages.length=0;context.location.search='?state='+'A'.repeat(43)+'&state='+'B'.repeat(43)+'&code=fixture';runInNewContext(script,context);assert.equal(messages.length,0);
 const relays:any[]=[];let channelClosed=false;
 const noOpener={...context,location:{...context.location,search:'?state='+'A'.repeat(43)+'&code=fixture-code'},window:{opener:null,close(){closed=true;}},BroadcastChannel:class{constructor(readonly name:string){assert.equal(name,'bonni.cloud-oauth:'+'A'.repeat(43));}postMessage(message:any){assert.equal(cleared,true);relays.push(message);}close(){channelClosed=true;}}};
 closed=false;cleared=false;runInNewContext(script,noOpener);assert.equal(relays.length,1);assert.equal(relays[0].code,'fixture-code');assert.equal(channelClosed,true);assert.equal(closed,true);
 noOpener.location.search='?state=invalid&code=fixture-code';runInNewContext(script,noOpener);assert.equal(relays.length,1,'an invalid state never creates a channel or relays a code');

 const unknown=await server.inject({method:'GET',url:'/public/callback/other'});assert.equal(unknown.statusCode,404);
});
