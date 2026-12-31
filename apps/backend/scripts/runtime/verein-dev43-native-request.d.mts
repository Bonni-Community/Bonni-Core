export interface VereinNativeRestoreRequest{readonly schemaVersion:1;readonly status:'pending-restart';readonly backupId:string;readonly backupDirectory:'';readonly requestedAt:string;readonly requestId:string;readonly transitionIntentSha256:string;readonly transitionOperationId:string}
/** No execution authority is granted by this request identity helper. */
export function selectVereinNativeRestoreRequest(existing:unknown|null,binding:{intentSha256:string;operationId:string;backupId:string}):VereinNativeRestoreRequest;

export interface VereinNativePhaseRestoreRequest extends VereinNativeRestoreRequest {readonly transitionRestorePhase:'preserved'|'injected-failure'|'old-runtime-probe'}
export function selectVereinNativePhaseRestoreRequest(existing:unknown|null,binding:{intentSha256:string;operationId:string;backupId:string;phase:'preserved'|'injected-failure'|'old-runtime-probe'}):VereinNativePhaseRestoreRequest;
export function vereinNativeRestorePhasePaths(controlRoot:string,phase:'preserved'|'injected-failure'|'old-runtime-probe'):Readonly<{controlRoot:string;requestRoot:string;gateFile:string}>;
