import type {BoundRestoreTarget,PostgresRestorePlan,StagedRestoreTarget,RestoreAppSql} from './postgres-restore-driver.mjs';
export interface StueberlRestoreParticipant{kind:'stueberl-open-tabs/v1';canonicalKey:string;replicaKeys:readonly string[];journalDisposition?:'replay-to-reserve'|'retain-authoritative';appRoot:string;manifestSha256:string;sqlPath:string;sqlSha256:string}
export interface PlannedRestoreParticipant{kind:'stueberl-open-tabs/v1';moduleKey:'app.stueberlapp';scope:'stueberl.bar.open-tabs';canonicalKey:string;replicaKeys:readonly string[];journalDisposition:'replay-to-reserve'|'retain-authoritative';sqlSha256:string;manifestSha256:string;descriptorSha256:string;schemaSha256:string;sourceSha256:string;migrationSha256:string;targetStreamId:string}
export interface PlannedCaptureParticipant{key:string;clusterKey:string;domains:readonly {schema:string;owner:string;runtimeRole:string}[];contractSha256:string}
export interface CoreRestoreAuthority{canonicalKey:string;replicaKeys:readonly string[];journalDisposition:'replay-to-reserve'|'retain-authoritative'}
export interface PlannedCoreParticipant extends CoreRestoreAuthority{protocol:'bonni.core-auth-restore/v1';contractSha256:string}
export type AppRestorePlan=PostgresRestorePlan&{appParticipants:readonly PlannedRestoreParticipant[];captureParticipants:readonly PlannedCaptureParticipant[];coreParticipants:readonly PlannedCoreParticipant[];restoreRoots?:readonly string[]};
export interface RestoreCohortsProof{verified:true;planHash:string;protocol:'bonni.restore-app-participants/v1';core:readonly Readonly<Record<string,unknown>>[];scopes:readonly Readonly<Record<string,unknown>>[];legacyAbsences?:readonly import('../runtime/verein-dev43-domain-adapter.mjs').VereinLegacyNativeAbsence[]}
export function unwrapRestoreAppSql(source:string):string;
export function createRestoreAppParticipants(options:{maintenanceUrl?:string;maintenanceProfiles?:Readonly<Record<string,{maintenanceUrl:string;tools?:unknown}>>;stateRoot:string;participants?:readonly StueberlRestoreParticipant[];coreAuthorities?:readonly CoreRestoreAuthority[];vereinLegacyAdmission?:import('../runtime/verein-dev43-domain-adapter.mjs').VereinLegacyParticipantAdmission;vereinLegacyAppRoot?:string}):Promise<{
  preparePlan(opId:string,targets:readonly Pick<BoundRestoreTarget,'key'|'domains'>[]):readonly PlannedRestoreParticipant[];
  prepareCorePlan(targets:readonly Pick<BoundRestoreTarget,'key'|'domains'>[]):readonly PlannedCoreParticipant[];
  prepareCapturePlan(targets:readonly BoundRestoreTarget[]):readonly PlannedCaptureParticipant[];
  beforeReceipt(context:{plan:PostgresRestorePlan;target:BoundRestoreTarget;shadowOid:number;targetUuid?:string}):Promise<readonly RestoreAppSql[]>;
  completeCohorts(plan:AppRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<RestoreCohortsProof>;
  verifyCohorts(plan:AppRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<RestoreCohortsProof>;
}>;
