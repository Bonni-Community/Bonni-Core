import type {VereinCloneClient} from './verein-clone-observation.mjs';
import type {VerifiedVereinTransition} from './verein-dev43-transition-contract.mjs';
export interface VereinOperationalRows{readonly capturedAt:string;readonly eligibleSessions:readonly {idSha:string;sourceMutableText:string}[];readonly eligibleChallenges:readonly {idSha:string;sourceMutableText:string}[];readonly realtime:readonly {idSha:string;sourceMutableText:string}[];readonly presentTables:readonly string[];readonly emptyPendingMirrors:boolean}
export interface VereinNativeOperationalExpectation{operationId:string;planSha256:string;fromUtc:string;toUtc:string;completionReceipt:unknown;scopeReceipt:Record<string,string>;scopeAbsenceReceipt?:never;mirrorAcknowledged:{core:string[];stueberl:string[]}}
export interface VereinLegacyNativeOperationalExpectation extends Omit<VereinNativeOperationalExpectation,'scopeReceipt'|'scopeAbsenceReceipt'>{scopeReceipt?:never;scopeAbsenceReceipt:import('./verein-dev43-domain-adapter.mjs').VereinLegacyNativeAbsence}
export function captureVereinOperationalRows(client:VereinCloneClient):Promise<VereinOperationalRows>;
/** Observations only. No native, Root, installer or promotion authority. */
export function fingerprintVereinOperationalTable(input:{client:VereinCloneClient;table:string;columns:string[];beforeRecords:VereinOperationalRows;mode:'app-migrated'|'native-restored';appMigrationSha256:string;nativeExpected?:VereinNativeOperationalExpectation|VereinLegacyNativeOperationalExpectation}):Promise<null|Readonly<{count:number;sha256:string;currentCount:number;currentRowsSha256:string;delta:unknown;authTimes:readonly string[]}>>;
declare const policyBrand:unique symbol;
export interface VereinOperationalDeltaPolicy{readonly schema:'bonni.verein-operational-read-policy/v1';readonly intentSha256:string;readonly [policyBrand]:true}
export function captureVereinOperationalDeltaPolicy(input:{authorization:VerifiedVereinTransition;clients:{bonnix:VereinCloneClient;bonnix_redundant:VereinCloneClient};sourceBaseline:unknown;domainPolicy?:unknown}):Promise<VereinOperationalDeltaPolicy>;
export function bindVereinNativeOperationalDelta(policy:VereinOperationalDeltaPolicy,nativeRoundTrip:unknown):Promise<void>;
