import type {KeyObject} from 'node:crypto';
export const VEREIN_TRANSITION_SCHEMA:'bonni.verein-dev43-stueberl-transition/v1';
export const VEREIN_TRANSITION_SIGNATURE_DOMAIN:string;
export const VEREIN_SOURCE_IMAGE:string;
export const VEREIN_APP_UPGRADE_ID:'20261229-stueberl-purchasing-documents-intake-v1';
export const VEREIN_PAIR:Readonly<{coreFrom:'0.1.22-x-DEV43';coreTo:'0.1.24';moduleKey:'app.stueberlapp';appFrom:'0.2.2-x-DEV31+a';appTo:'0.0.6'}>;
export function canonicalTransition(value:unknown):string;
export function transitionDigest(value:unknown):string;
export type TransitionTrust=Map<string,{publicKey:KeyObject;scopes:string[]}>;
export interface TransitionDatabaseEvidence{name:'bonnix'|'bonnix_redundant';oid:number;clusterId:string;schemaInventorySha256:string;originalRowsSha256:string}
export interface VereinTransitionIntent{
 schema:typeof VEREIN_TRANSITION_SCHEMA;operationId:string;environment:'verein';issuedAt:string;expiresAt:string;transition:typeof VEREIN_PAIR;
 sourceEvidence:{kind:'legacy-digest-operator-attested/v1';coreImageId:string;coreRuntimeManifestSha256:string;appSourceManifestSha256:string;registryManifestSha256:string;snapshotManifestSha256:string;databaseCatalogueSha256:string;fileInventorySha256:string;routingSha256:string;runtimeCredentialFingerprint:string;previousReceiptSha256:string|null;databases:TransitionDatabaseEvidence[]};
 targetEvidence:{coreImageId:string;coreIntegritySha256:string;coreProgramSha256:string;coreKeyId:string;appArchiveSha256:string;appTreeSha256:string;appEnvelopeSha256:string;appReleaseKeyId:string;appKeyId:string;releaseSequence:number};
 migration:{historyInventory:{name:string;sha256:string}[];applyMigrations:string[];sourceOpsLedgerSha256:string;appUpgradePlanSha256:string;sourceSchemaSha256:string;targetSchemaSha256:string;mirrorPolicySha256:string;cohortProfileSha256:string;userFileProfileSha256:string;supervisorPlanSha256:string;legacyDomainPolicySha256:string;codeSha256:string};
 rehearsalPolicy:{requireSuccessfulRehearsal:true;requireRestoreRoundTrip:true;requireOriginalRowsPreserved:true;requireCredentialsPreserved:true};
}
export interface TransitionIntentEnvelope{signed:VereinTransitionIntent;signature:{scope:'RELEASE';keyId:string;signature:string}}
declare const authorizationBrand:unique symbol;
export interface VerifiedVereinTransition{readonly intent:VereinTransitionIntent;readonly intentSha256:string;readonly envelopeSha256:string;readonly releaseKeyId:string;readonly [authorizationBrand]:true}
export function validateVereinTransitionIntent(value:unknown,options?:{now?:Date}):VereinTransitionIntent;
export function verifyVereinTransitionIntent(value:unknown,options:{trustedKeys:TransitionTrust;now?:Date}):VerifiedVereinTransition;
export function assertVerifiedVereinTransition(value:unknown):VerifiedVereinTransition;
export function assertVereinSourceEvidence(authorization:VerifiedVereinTransition,observed:unknown):true;
export function assertVereinTargetEvidence(authorization:VerifiedVereinTransition,observed:unknown):true;
export const REHEARSAL_PHASES:readonly string[];
export function validateVereinRehearsalJournal(authorization:VerifiedVereinTransition,journal:unknown):Readonly<{schema:'bonni.verein-dev43-rehearsal-receipt/v1';operationId:string;intentSha256:string;journalSha256:string;finalEntrySha256:string}>;

export function validateVereinRehearsalPrefix(authorization:VerifiedVereinTransition,journal:unknown):Readonly<{schema:'bonni.verein-dev43-rehearsal-prefix/v1';operationId:string;intentSha256:string;journalSha256:string;finalEntrySha256:string}>;
