import type {VerifiedVereinTransition} from './verein-dev43-transition-contract.mjs';
export interface VereinNativeCloneCohort{readonly authorization:VerifiedVereinTransition;readonly liveReady:false;capture():Promise<unknown>;restoreRoundTrip():Promise<unknown>;verifyRestoredRoundTrip():Promise<unknown>;close():Promise<void>}
export function openVereinNativeCloneCohort(input:{envelope:unknown;assertWriterFence:()=>Promise<void>;rootCommand?:unknown;appRoot?:string}):Promise<VereinNativeCloneCohort>;
export function assertVereinNativeCloneCohort(value:unknown):VereinNativeCloneCohort;
export function assertVereinNativeRoundTrip(value:unknown,authorization:VerifiedVereinTransition):unknown;
