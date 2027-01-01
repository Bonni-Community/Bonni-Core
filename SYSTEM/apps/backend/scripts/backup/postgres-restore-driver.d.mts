export interface RestoreTargetInput { key: string; database: string; dumpPath: string; dumpSha256: string; domains: readonly string[] }
export interface BoundRestoreTarget extends RestoreTargetInput {
  clusterId: string; originalOid: number; owner: string; ownerOid: number; acl: readonly Record<string, unknown>[];
  connectionLimit: number; security: readonly Record<string, unknown>[]; securityHash: string;
  encoding: string; collate: string; ctype: string; provider: string;
  settings: readonly {roleOid:number;role:string;values:readonly string[]}[];
  captureSecurity?:readonly Record<string,unknown>[];captureSecurityHash?:string;
}
export interface PostgresRestorePlan { opId: string; planHash: string; manifestHash: string; targets: readonly BoundRestoreTarget[] }
export interface StagedRestoreTarget {
  key: string; originalOid: number; shadowOid: number; shadowDatabase: string; quarantineDatabase: string;
  receipt: Readonly<Record<string, unknown>>;
}
export interface PostgresRestoreTools { pgRestore: string; psql: string; pgDump?: string }
export interface RestoreExtraObject {
  kind:'schema'|'table'|'sequence'|'function'|'column'|'type';schema:string;name:string;arguments:string;owner:string;
  grants:readonly {grantee:string;privilege:string;grantable:false}[];
}
export interface RestoreAppSql { path: string; sha256: string; variables?: Readonly<Record<string, string>>;extraObjects?:readonly RestoreExtraObject[] }
export function createPostgresRestoreDriver(options: {
  maintenanceUrl: string; tools: PostgresRestoreTools;
  deferRelease?:boolean;
  checkpoint?: (event: Readonly<Record<string, unknown>>) => Promise<void>;
  beforeReceipt?: (context: { plan: PostgresRestorePlan; target: BoundRestoreTarget; shadowOid: number; targetUuid: string }) => Promise<readonly RestoreAppSql[]>;
}): {
  inspect(targets: readonly RestoreTargetInput[]): Promise<BoundRestoreTarget[]>;
  acquire(plan: PostgresRestorePlan): Promise<() => Promise<void>>;
  publicationState(plan: PostgresRestorePlan, staged: readonly StagedRestoreTarget[]): Promise<'original' | 'published'>;
  fence(plan: PostgresRestorePlan): Promise<void>;
  stage(plan: PostgresRestorePlan, target: BoundRestoreTarget): Promise<StagedRestoreTarget>;
  publish(plan: PostgresRestorePlan, staged: readonly StagedRestoreTarget[]): Promise<void>;
  verify(plan: PostgresRestorePlan, staged: readonly StagedRestoreTarget[]): Promise<Readonly<Record<string, unknown>>>;
  verifyPublication(plan: PostgresRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<Readonly<Record<string,unknown>>>;
  releaseState(plan:PostgresRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<'closed'|'released'>;
  releasePublished(plan:PostgresRestorePlan,staged:readonly StagedRestoreTarget[]):Promise<Readonly<Record<string,unknown>>>;
  snapshot(plan: PostgresRestorePlan, target: BoundRestoreTarget, outputPath: string): Promise<Readonly<Record<string, unknown>>>;
};
export type BackupTargetInput = Omit<RestoreTargetInput, 'dumpPath' | 'dumpSha256'>;
export type BoundBackupTarget = Omit<BoundRestoreTarget, 'dumpPath' | 'dumpSha256'>;
export interface PostgresBackupPlan { opId: string; profileHash: string; targets: readonly BoundBackupTarget[] }
export function createPostgresBackupDriver(options: { maintenanceUrl: string; tools: PostgresRestoreTools; checkpoint?: (event: Readonly<Record<string, unknown>>) => Promise<void> }): {
  inspect(targets: readonly BackupTargetInput[]): Promise<BoundBackupTarget[]>;
  acquire(plan: PostgresBackupPlan): Promise<() => Promise<void>>;
  fence(plan: PostgresBackupPlan): Promise<void>;
  snapshot(plan: PostgresBackupPlan, target: BoundBackupTarget, outputPath: string): Promise<Readonly<Record<string, unknown>>>;
  verify(plan: PostgresBackupPlan, receipts: readonly Readonly<Record<string, unknown>>[]): Promise<Readonly<Record<string, unknown>>>;
  releaseOriginalConnections(plan: PostgresBackupPlan): Promise<void>;
};
