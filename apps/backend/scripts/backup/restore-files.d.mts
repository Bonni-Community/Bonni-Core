import type {PostgresRestorePlan} from './postgres-restore-driver.mjs';
export function createRestoreFilesPort(options:{backupRoot:string;storageRoot:string;configurationRoot:string;runSystemRoot?:string;controllerRoot?:string;runtimeUid?:number;runtimeGid?:number}):{
 verifyBackup(plan:PostgresRestorePlan&{backupRoot?:string;backupId:string;restoreRoots:readonly string[]}):Promise<Readonly<Record<string,unknown>>>;
 restoreFiles(plan:PostgresRestorePlan&{backupRoot?:string;backupId:string;restoreRoots:readonly string[]}):Promise<void>;
 verifyFiles(plan:PostgresRestorePlan&{backupRoot?:string;backupId:string;restoreRoots:readonly string[]}):Promise<{verified:true;manifestHash:string}>;
};
