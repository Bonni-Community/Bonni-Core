export interface VereinNativeRestoreRequest{readonly schemaVersion:1;readonly status:'pending-restart';readonly backupId:string;readonly backupDirectory:'';readonly requestedAt:string;readonly requestId:string;readonly transitionIntentSha256:string;readonly transitionOperationId:string}
/** No execution authority is granted by this request identity helper. */
export function selectVereinNativeRestoreRequest(existing:unknown|null,binding:{intentSha256:string;operationId:string;backupId:string}):VereinNativeRestoreRequest;
