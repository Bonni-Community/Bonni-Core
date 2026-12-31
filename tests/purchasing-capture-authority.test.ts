import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {captureInputDigest} from '@bonni/capture-sdk';
import {captureInvocationSchema} from '@bonni/capture-contracts';
import {createModuleServicesRegistry} from '../apps/backend/src/core/module-services/module-services-runtime.ts';
import {createCaptureProcessingAuthority} from '../apps/backend/src/core/module-services/processing-authority-runtime.ts';
import {runWithVerifiedRequestIdentity} from '../apps/backend/src/platform/auth/request-identity/request-identity-context.ts';
test('the additive purchasing operation receives only a real actor/session/input-bound processing reference',async()=>{
 const permission='module.app-stueberlapp.storeman',actor={accountId:'purchasing-reviewer',personId:'purchasing-person',memberId:null,type:'MEMBER' as const,loginName:'test',roles:[],permissions:[permission],allowedApps:['app.stueberlapp'],credentialRevision:1};
 const session={sessionId:'purchasing-session',accountId:actor.accountId,credentialRevision:1,mfaVerifiedAt:null,mfaProviderId:null,mfaMethod:null,expiresAt:new Date(Date.now()+300000).toISOString()};
 const rows=new Map<string,any>(),registry=createModuleServicesRegistry();let revoked=false;
 const authority=createCaptureProcessingAuthority({socketPath:'/run/bonni/test-purchasing.sock',token:'t'.repeat(48)},{
  store:{async create(id,value){rows.set(id,structuredClone(value));},async read(id){return structuredClone(rows.get(id));},async remove(id){rows.delete(id);}},
  async reloadSession(){if(revoked)throw Object.assign(Error('revoked'),{code:'CAPTURE_SESSION_REVOKED'});return actor;},
  async readInstance(){return {organizationId:'organization:purchasing',tenantId:'tenant:purchasing'};},async assertAvailable(){},async readPublicWeb(){throw Error('unused');},async invokeModuleService(){throw Error('unused');},
 });
 const offer={id:'purchasingCapture',version:'bonni.capture.purchasing/v1',operations:['extract','detail','retry','cancel']};
 const provider=registry.stage('addon.capture',{key:'addon.capture',dependsOn:['core.module-services'],metadata:{moduleServices:{provides:[offer]}}});
 provider.runtime.register(offer.id,{version:offer.version,async invoke(operation,input,context){
  const origin={callId:randomUUID(),service:offer.id,version:offer.version,operation,inputDigest:captureInputDigest(input)};
  const reference=await authority.runtime.capture(origin,context);
  assert.equal(captureInvocationSchema.safeParse({schema:'bonni.capture.invoke/v1',...origin,input,authorizationRef:reference}).success,true);
  return {origin,reference};
 }});
 const caller=registry.stage('app.stueberlapp',{key:'app.stueberlapp',dependsOn:['core.module-services'],permissions:{requires:[permission]},metadata:{moduleServices:{consumes:[{...offer,provider:'addon.capture',permission}]}}});
 provider.activate();caller.activate();authority.activate();
 try{
  const call=await runWithVerifiedRequestIdentity(actor,()=>caller.runtime.invoke('addon.capture',offer.id,offer.version,'extract',{id:'actual-job',sha256:'a'.repeat(64)}),session);
  const request={schema:'bonni.capture.authorize/v1' as const,...call.origin,reference:call.reference,stage:'read' as const};
  const verified=await authority.authorize(request);assert.equal(verified.sourceModule,'app.stueberlapp');assert.equal(verified.actorAccountId,actor.accountId);
  await assert.rejects(authority.authorize({...request,operation:'evaluate'}),{code:'CAPTURE_REFERENCE_EXPIRED_OR_CHANGED'});
  revoked=true;await assert.rejects(authority.authorize({...request,stage:'commit'}),{code:'CAPTURE_SESSION_REVOKED'});
 }finally{authority.dispose();await provider.dispose();await caller.dispose();}
});
