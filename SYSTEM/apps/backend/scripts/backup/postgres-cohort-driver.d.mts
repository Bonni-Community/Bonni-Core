import type {BoundRestoreTarget,BoundBackupTarget,RestoreTargetInput,BackupTargetInput,PostgresRestorePlan,PostgresBackupPlan,PostgresRestoreTools,RestoreAppSql,StagedRestoreTarget} from './postgres-restore-driver.mjs';
export type CohortTarget<T> = T&{clusterKey:string};
export interface CohortOptions{maintenanceProfiles:Readonly<Record<string,{maintenanceUrl:string;tools:PostgresRestoreTools}>>;
 checkpoint?:(event:Readonly<Record<string,unknown>>)=>Promise<void>;
 beforeReceipt?:(context:{plan:PostgresRestorePlan;target:BoundRestoreTarget;shadowOid:number;targetUuid:string;clusterKey:string})=>Promise<readonly RestoreAppSql[]>;
}
export function createPostgresCohortRestoreDriver(options:CohortOptions):{
 inspect(targets:readonly CohortTarget<RestoreTargetInput>[]):Promise<CohortTarget<BoundRestoreTarget>[]>;
 acquire(plan:PostgresRestorePlan):Promise<()=>Promise<void>>;
 publicationState(plan:PostgresRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<'original'|'publishing'|'published'>;
 fence(plan:PostgresRestorePlan):Promise<void>;stage(plan:PostgresRestorePlan,target:BoundRestoreTarget):Promise<StagedRestoreTarget>;
 publish(plan:PostgresRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<void>;
 verify(plan:PostgresRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<Readonly<Record<string,unknown>>>;
 snapshot(plan:PostgresRestorePlan,target:BoundRestoreTarget,output:string):Promise<Readonly<Record<string,unknown>>>;
};
export function createPostgresCohortBackupDriver(options:Omit<CohortOptions,'beforeReceipt'>):{
 inspect(targets:readonly CohortTarget<BackupTargetInput>[]):Promise<CohortTarget<BoundBackupTarget>[]>;
 acquire(plan:PostgresBackupPlan):Promise<()=>Promise<void>>;fence(plan:PostgresBackupPlan):Promise<void>;
 snapshot(plan:PostgresBackupPlan,target:BoundBackupTarget,output:string):Promise<Readonly<Record<string,unknown>>>;
 verify(plan:PostgresBackupPlan,receipts:readonly Readonly<Record<string,unknown>>[]):Promise<Readonly<Record<string,unknown>>>;
 releaseOriginalConnections(plan:PostgresBackupPlan):Promise<void>;
};
