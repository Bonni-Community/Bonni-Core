import type {HostRestoreContext} from './restore-host-runtime.mjs';
import type {createPostgresCohortBackupDriver} from './postgres-cohort-driver.mjs';
export interface CutoverIntent {snapshotId:string;workflowId:string;backupId:string;currentVersion:string;restoreAttemptId?:string;manifestSha256?:string}
export function createFullCohortCutover(options:{context:HostRestoreContext;snapshotBase:string;resultBase:string;programRoot:string;imageId:string;verifyWritersStopped:()=>Promise<void>;ports?:{backupFactory?:typeof createPostgresCohortBackupDriver}}):{
 create(payload:CutoverIntent):Promise<{ok:true;manifestSha256:string}>;
 restore(payload:CutoverIntent):Promise<{ok:true;manifestSha256:string}>;
};
