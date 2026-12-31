import type {VereinCloneClient} from './verein-clone-observation.mjs';
import type {VerifiedVereinTransition} from './verein-dev43-transition-contract.mjs';
import type {BoundRestoreTarget} from '../backup/postgres-restore-driver.mjs';
export const VEREIN_CORE_OPS_DELTA:readonly Readonly<{name:string;sha256:string}>[];
export const VEREIN_CORE_FUTURE_DEFAULT_DELTA:readonly Readonly<{schema:'core';table:string;name:string;from:string|null;to:string}>[];
export function assertVereinCoreOpsSelection(authorization:VerifiedVereinTransition,opsPlan?:{historyInventory:readonly {name:string;sha256:string}[];applyMigrations:readonly (string|{name:string;sha256:string})[]}):typeof VEREIN_CORE_OPS_DELTA;
export function compareVereinCoreFutureDefault(before:unknown,current:unknown):null|Readonly<{kind:'core-future-default-only/v1';schema:'core';table:string;column:string;from:string|null;to:string}>;
export function observeVereinCoreOpsLedger(input:{authorization:VerifiedVereinTransition;client:VereinCloneClient;sourceCatalogue:unknown;capturedAt:string}):Promise<Readonly<{kind:'new-core-ops-ledger-exact-five/v1';inventory:typeof VEREIN_CORE_OPS_DELTA;observedRows:5;sqlExecutionProvenByThisObservation:false}>>;
export interface VereinLegacyAbsenceCandidates{readonly schema:'bonni.verein-legacy-absence-candidates/v1';readonly appTreeSha256:string;readonly appUpgradePlanSha256:string;readonly tableNames:readonly string[]}
declare const absenceBrand:unique symbol;
export interface VereinLegacyAbsenceProof{readonly schema:'bonni.verein-observed-legacy-absence/v1';readonly intentSha256:string;readonly sourceCatalogueSha256:string;readonly appTreeSha256:string;readonly tableNames:readonly string[];readonly sourceGeneration:'absent';readonly historicalGenerationCreated:false;readonly observationSha256:string;readonly [absenceBrand]:true}
export function readVereinLegacyAbsenceCandidates(input:{authorization:VerifiedVereinTransition;appRoot:string}):Promise<VereinLegacyAbsenceCandidates>;
export function captureVereinLegacyAbsenceProof(input:{authorization:VerifiedVereinTransition;clients:{bonnix:VereinCloneClient;bonnix_redundant:VereinCloneClient};sourceBaselineBytes:Buffer;appRoot:string;domainPolicy?:unknown}):Promise<VereinLegacyAbsenceProof>;
export function assertVereinLegacyAbsenceProof(proof:unknown,authorization:VerifiedVereinTransition):VereinLegacyAbsenceProof;
/** Technical definition/ACL only, produced inside a READ ONLY PG transaction. */
export function readVereinPublicLegacyMetadata(client:VereinCloneClient):Promise<readonly Readonly<Record<string,unknown>>[]>;
export interface VereinLegacyDomainPolicyInput{schema:'bonni.verein-legacy-domain-policy/v1';sourceCatalogueSha256:string;coreOps:typeof VEREIN_CORE_OPS_DELTA;futureDefaults:typeof VEREIN_CORE_FUTURE_DEFAULT_DELTA;publicPassthrough:{bonnix:readonly Readonly<Record<string,unknown>>[];bonnix_redundant:readonly Readonly<Record<string,unknown>>[]};newRuntimeRoles:readonly []}
declare const policyBrand:unique symbol;
export interface VereinLegacyDomainObservationPolicy{readonly schema:'bonni.verein-legacy-domain-observation-policy/v1';readonly intentSha256:string;readonly policySha256:string;readonly [policyBrand]:true}
export function verifyVereinLegacyDomainPolicy(authorization:VerifiedVereinTransition,input:{policy:VereinLegacyDomainPolicyInput;normal:VereinCloneClient;reserve:VereinCloneClient}):Promise<VereinLegacyDomainObservationPolicy>;
export function assertVereinPublicLegacyPassthrough(token:unknown,database:'bonnix'|'bonnix_redundant',client:VereinCloneClient,sourceBaseline:unknown):Promise<Readonly<{kind:'exact-legacy-public-passthrough/v1';policySha256:string;database:string;tableNames:readonly ['InventoryRecord','TreeRecord']}>>;
declare const participantBrand:unique symbol;
export interface VereinLegacyParticipantAdmission{readonly schema:'bonni.verein-observed-legacy-participant-admission/v1';readonly intentSha256:string;readonly sourceAbsenceReceiptSha256:string;readonly legacyDomainPolicySha256:string;readonly [participantBrand]:true}
export function createVereinLegacyParticipantAdmission(input:{authorization:VerifiedVereinTransition;absenceProof:VereinLegacyAbsenceProof;domainPolicy:VereinLegacyDomainObservationPolicy;targets:readonly BoundRestoreTarget[]}):VereinLegacyParticipantAdmission;
export function assertVereinLegacyParticipantAdmission(token:unknown):Readonly<{sourceAbsenceReceipt:VereinLegacyAbsenceProof;allowsAbsentAppTarget:(target:unknown)=>boolean;allowsPublicSecurityObject:(target:unknown,object:unknown)=>boolean;assertTargets:(targets:unknown)=>true}>;

export interface VereinLegacyNativeAbsence{readonly kind:'legacy-open-tabs-absent/v1';readonly operationId:string;readonly planSha256:string;readonly key:string;readonly clusterId:string;readonly targetDatabaseOid:number;readonly sourceAbsenceReceiptSha256:string;readonly appTreeSha256:string;readonly appUpgradePlanSha256:string;readonly tableNames:readonly string[];readonly nativeReceiptSha256:string;readonly sourceGeneration:'absent';readonly restoredGeneration:'absent';readonly historicalGenerationCreated:false}
export function observeVereinLegacyNativeAbsence(input:{admission:VereinLegacyParticipantAdmission;client:VereinCloneClient;plan:import('../backup/restore-app-participants.mjs').AppRestorePlan;target:BoundRestoreTarget;stage:import('../backup/postgres-restore-driver.mjs').StagedRestoreTarget;appRoot:string}):Promise<VereinLegacyNativeAbsence>;
export function rebindVereinLegacyParticipantAdmission(admission:VereinLegacyParticipantAdmission,nativeRoundTrip:unknown):Promise<VereinLegacyParticipantAdmission>;
