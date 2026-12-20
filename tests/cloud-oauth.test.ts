import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cloudFixture} from './cloud-fixture.js';
import {createCloudOAuth} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-oauth.js';
import {createCloudProviderConfig,CLOUD_OAUTH_METADATA} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-config.js';
import {CLOUD_PROVIDERS} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-contracts.js';
import {createModulePrivateDataRuntime} from '../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js';

test('all providers use fixed HTTPS endpoints, library state+S256 PKCE, exact registered redirect and server-only token exchange',async()=>{
 for(const provider of CLOUD_PROVIDERS){
  const calls:{url:string;body:URLSearchParams;policy:string|undefined}[]=[];
  const oauth=createCloudOAuth({now:()=>new Date('2026-12-19T10:00:00Z'),request:async(url,options)=>{
   calls.push({url:String(url),body:new URLSearchParams(String(options?.body)),policy:options?.policy});
   return {status:200,headers:{'content-type':'application/json'},bytes:Buffer.from(JSON.stringify({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600,token_type:'bearer'}))};
  }});
  const client={provider,clientId:'fixture-id',clientSecret:'fixture-secret',redirectUri:`https://bonni.invalid/api/system/explorer/workspace/cloud-oauth/callback/${provider}`,binding:'a'.repeat(64)};
  const started=await oauth.begin(client,{name:'Cloud',provider,folder:'',readOnly:false}),url=new URL(started.authorizationUrl);
  assert.equal(url.origin,new URL(CLOUD_OAUTH_METADATA[provider].authorization_endpoint).origin);assert.equal(url.searchParams.get('redirect_uri'),client.redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.match(url.searchParams.get('code_challenge')!,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.searchParams.get('state'),started.state);assert.equal(url.searchParams.has('client_secret'),false);assert.equal(started.authorizationUrl.includes(started.secret.verifier),false);
  await assert.rejects(()=>oauth.exchange(client,started.secret,{state:'B'.repeat(43),code:'fixture-code'}),{code:'CLOUD_OAUTH_FAILED'});assert.equal(calls.length,0);
  const received=await oauth.exchange(client,started.secret,{state:started.state,code:'fixture-code'});assert.equal(received.tokenType,'Bearer');assert.equal(received.expiresAt,'2026-12-19T11:00:00.000Z');
  assert.equal(calls[0]!.url,CLOUD_OAUTH_METADATA[provider].token_endpoint);assert.equal(calls[0]!.policy,'oauth');assert.equal(calls[0]!.body.get('code_verifier'),started.secret.verifier);assert.equal(calls[0]!.body.get('client_secret'),'fixture-secret');
  await oauth.refresh(client,received);assert.equal(calls[1]!.body.get('grant_type'),'refresh_token');assert.equal(calls[1]!.body.get('refresh_token'),'fixture-refresh');
 }
});
test('invalid token type/provider rejection cannot become a connection and raw OAuth error details stay private',async()=>{
 const oauth=createCloudOAuth({request:async()=>({status:400,headers:{'content-type':'application/json'},bytes:Buffer.from(JSON.stringify({error:'invalid_grant',error_description:'private token and upstream detail'}))})});
 const client={provider:'google' as const,clientId:'fixture',clientSecret:'private',redirectUri:'https://bonni.invalid/callback',binding:'a'.repeat(64)},started=await oauth.begin(client,{name:'Cloud',provider:'google',folder:'',readOnly:true});
 await assert.rejects(()=>oauth.exchange(client,started.secret,{state:started.state,code:'code'}),error=>{assert.equal((error as any).code,'CLOUD_OAUTH_FAILED');assert.ok(!String(error).includes('private token'));return true;});
});
test('empty optional Compose credentials keep admin setup available; partial environment profiles never mix secrets',async t=>{
 const f=cloudFixture(t),base={PUBLIC_BASE_URL:'https://bonni.example.invalid'};
 const stored=createCloudProviderConfig({prisma:f.prisma,env:base});
 await stored.update('box',{clientId:'database-client',clientSecret:'database-secret'},0);
 const optional=createCloudProviderConfig({prisma:f.prisma,env:{...base,BONNI_CLOUD_BOX_CLIENT_ID:'',BONNI_CLOUD_BOX_CLIENT_SECRET:''}});
 const status=await optional.status('box',true);assert.equal(status.source,'database');assert.equal(status.writable,true);assert.equal(status.configured,true);
 assert.equal((await optional.resolve('box')).clientSecret,'database-secret');
 for(const partial of [{BONNI_CLOUD_BOX_CLIENT_ID:'operator-client',BONNI_CLOUD_BOX_CLIENT_SECRET:''},{BONNI_CLOUD_BOX_CLIENT_ID:'',BONNI_CLOUD_BOX_CLIENT_SECRET:'operator-secret'},{BONNI_CLOUD_BOX_CLIENT_ID:'operator-client'},{BONNI_CLOUD_BOX_CLIENT_ID:' '}]){
  const config=createCloudProviderConfig({prisma:f.prisma,env:{...base,...partial}}),value=await config.status('box',true);
  assert.equal(value.source,'environment');assert.equal(value.configured,false);assert.equal(value.writable,false);
  await assert.rejects(config.resolve('box'),{code:'CLOUD_CONFIGURATION_REQUIRED'});
  await assert.rejects(config.update('box',{clientId:'x',clientSecret:'y'},0),{code:'CLOUD_CONFIG_ENV_MANAGED'});
 }
});
test('operator client profiles are encrypted CAS records with environment precedence and no Host-derived callback',async t=>{
 const f=cloudFixture(t),env={PUBLIC_BASE_URL:'https://bonni.example.invalid'},config=createCloudProviderConfig({prisma:f.prisma,env});
 const empty=await config.status('box',true);assert.equal(empty.configurationRequired,true);assert.equal(empty.redirectUri,'https://bonni.example.invalid/api/system/explorer/workspace/cloud-oauth/callback/box');
 const created=await config.update('box',{clientId:'box-fixture-client',clientSecret:'box-fixture-secret'},0);assert.equal(created.configuration.revision,1);assert.equal(created.configuration.hasClientSecret,true);
 const row=f.rows.get('cloud-oauth-provider:box');assert.match(row.encrypted,/^mpd1\./);assert.ok(!JSON.stringify(row).includes('box-fixture-secret'));assert.ok(!JSON.stringify(created).includes('box-fixture-secret'));
 await assert.rejects(()=>config.update('box',{clientId:'changed'},1),{code:'CLOUD_CLIENT_SECRET_REQUIRED'});
 const binding=(await config.resolve('box')).binding;await config.update('box',{clientId:'box-fixture-client'},1);assert.notEqual((await config.resolve('box')).binding,binding);
 await assert.rejects(()=>config.update('box',{clientId:'box-fixture-client'},1),{code:'CLOUD_REVISION_CONFLICT'});
 const overridden=createCloudProviderConfig({prisma:f.prisma,env:{...env,BONNI_CLOUD_BOX_CLIENT_ID:'env-client',BONNI_CLOUD_BOX_CLIENT_SECRET:'env-secret'}});assert.equal((await overridden.status('box',true)).writable,false);
 await assert.rejects(()=>overridden.update('box',{clientId:'other',clientSecret:'other'},2),{code:'CLOUD_CONFIG_ENV_MANAGED'});
 for(const base of ['http://bonni.invalid','https://user:pass@bonni.invalid','https://bonni.invalid/path','https://bonni.invalid?return=other'])assert.equal((await createCloudProviderConfig({prisma:f.prisma,env:{PUBLIC_BASE_URL:base}}).status('box')).configured,false);
 const wrongNamespace=createModulePrivateDataRuntime('core.cloud-connections').encrypt('box','oauth.client.v1',JSON.stringify({clientId:'id',clientSecret:'secret'}));f.rows.get('cloud-oauth-provider:box').encrypted=wrongNamespace;
 await assert.rejects(()=>config.resolve('box'),{code:'CLOUD_STORAGE_UNAVAILABLE'});
});
