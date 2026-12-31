import type {VerifiedVereinTransition} from './verein-dev43-transition-contract.mjs';
export interface VereinNativeCloneCohort{readonly authorization:VerifiedVereinTransition;readonly liveReady:false;capture():Promise<unknown>;restoreRoundTrip(input:{phase:'preserved'|'injected-failure'|'old-runtime-probe';deltaPolicy:import('./verein-operational-delta.mjs').VereinOperationalDeltaPolicy}):Promise<unknown>;verifyRestoredRoundTrip():Promise<unknown>;close():Promise<void>}
export function openVereinNativeCloneCohort(input:{envelope:unknown;assertWriterFence:()=>Promise<void>;rootCommand?:unknown;appRoot?:string}):Promise<VereinNativeCloneCohort>;
export function assertVereinNativeCloneCohort(value:unknown):VereinNativeCloneCohort;
export function assertVereinNativeRoundTrip(value:unknown,authorization:VerifiedVereinTransition):unknown;

export interface VereinNativeRestoredObservation{readonly intentSha256:string;readonly restoredObservationSha256:string;readonly restoredSecuritySha256:string;readonly operational:Readonly<Record<'bonnix'|'bonnix_redundant',import('./verein-operational-delta.mjs').VereinNativeOperationalExpectation|import('./verein-operational-delta.mjs').VereinLegacyNativeOperationalExpectation>>}
export function assertVereinNativeRestoredObservation(value:unknown,authorization:VerifiedVereinTransition):VereinNativeRestoredObservation;
export const VEREIN_LEGACY_NATIVE_RESTORE_ADMITTED:false;
export function assertVereinNativeRestoredSecurity(target:unknown,current:unknown,stage:unknown):string;
