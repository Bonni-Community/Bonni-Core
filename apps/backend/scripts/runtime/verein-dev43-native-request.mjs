import {randomUUID} from 'node:crypto';
const fail=()=>{throw Object.assign(new Error('VEREIN_TRANSITION_RESTORE_REQUEST_CHANGED'),{code:'VEREIN_TRANSITION_RESTORE_REQUEST_CHANGED'});};
/** Identity/continuation only, no signature, restore or execution authority. */
export function selectVereinNativeRestoreRequest(existing,{intentSha256,operationId,backupId}){
 if(!/^[a-f0-9]{64}$/.test(intentSha256)||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operationId)
  ||backupId!=='backup-verein-'+operationId)fail();
 if(existing!==null){
  if(!existing||typeof existing!=='object'||Array.isArray(existing)||Object.keys(existing).sort().join(',')!=='backupDirectory,backupId,requestId,requestedAt,schemaVersion,status,transitionIntentSha256,transitionOperationId'
   ||existing.schemaVersion!==1||existing.status!=='pending-restart'||existing.backupId!==backupId||existing.backupDirectory!==''
   ||existing.transitionIntentSha256!==intentSha256||existing.transitionOperationId!==operationId
   ||typeof existing.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(existing.requestId)
   ||typeof existing.requestedAt!=='string'||!Number.isFinite(Date.parse(existing.requestedAt))||new Date(existing.requestedAt).toISOString()!==existing.requestedAt)fail();
  return Object.freeze({...existing});
 }
 return Object.freeze({schemaVersion:1,status:'pending-restart',backupId,backupDirectory:'',requestedAt:new Date().toISOString(),requestId:randomUUID(),transitionIntentSha256:intentSha256,transitionOperationId:operationId});
}
