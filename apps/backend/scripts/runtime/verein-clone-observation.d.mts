import type {Client} from 'pg';
export const VEREIN_CLONE_OBSERVATION_SCHEMA:'bonni.verein-clone-observation/v1';
/** Canonical digest input keys, with their ordered Python-probe array values. */
export const VEREIN_CLONE_SCHEMA_PARTS:readonly ['schemas','tables','columns','enums','constraints','indexes','triggers','roles'];
export type VereinCloneClient=Pick<Client,'query'|'getTransactionStatus'>;
export interface VereinCloneDatabaseObservation{
 readonly name:'bonnix'|'bonnix_redundant';readonly oid:number;readonly clusterId:string;
 readonly originalRowsSha256:string;readonly schemaInventorySha256:string;
 readonly baselineSchemaSha256:string;readonly currentSchemaSha256:string;
 readonly runtimeCredentialFingerprint:string;readonly preserved:true;
 readonly currentOriginalRowsSha256:string;readonly operationalDeltaSha256:string|null;
 readonly legacyPublicPassthroughSha256:string|null;
 readonly originalRowsComparison:'exact/v1'|'normalized-exact-authorized-delta/v1';
}
/** The caller supplies an independently signature-bound, fully fingerprinted
 * Python probe report and exclusively held, already connected idle clients. */
export function observeVereinClone(input:{
 clients:{bonnix:VereinCloneClient;bonnix_redundant:VereinCloneClient};sourceBaseline:unknown;deltaPolicy?:unknown;domainPolicy?:unknown;
}):Promise<Readonly<{
 schema:typeof VEREIN_CLONE_OBSERVATION_SCHEMA;readOnly:true;acceptedForDeployment:false;
 databases:Readonly<{bonnix:VereinCloneDatabaseObservation;bonnix_redundant:VereinCloneDatabaseObservation}>;
}>>;
