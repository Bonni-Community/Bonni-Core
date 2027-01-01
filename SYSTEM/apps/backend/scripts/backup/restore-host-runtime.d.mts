import type {BoundRestoreTarget,PostgresRestorePlan,RestoreTargetInput} from './postgres-restore-driver.mjs';
import type {createPostgresCohortRestoreDriver,createPostgresCohortBackupDriver} from './postgres-cohort-driver.mjs';
export interface HostRestoreContext {profileFile:string;controlRoot:string;storageRoot:string;gateFile:string;requestRoot?:string;controllerRoot?:string;backendRoot?:string;coreVersion?:string;environment?:NodeJS.ProcessEnv}
export interface PhysicalRestoreBinding {domain:string;target:'normal'|'redundant'|'local';schema:string;role:string}
export interface MaintenanceTarget {key:string;clusterKey?:string;database:string;domains:string[];bindings:PhysicalRestoreBinding[]}
export interface MaintenanceCluster {maintenanceUrl:string;tools:{psql:string;pgRestore:string;pgDump:string}}
export interface RestoreMaintenanceProfile {schemaVersion:1;protocol:'bonni.restore-maintenance/v1';maintenanceUrl?:string;tools?:MaintenanceCluster['tools'];maintenanceProfiles?:Record<string,MaintenanceCluster>;storageRoot:string;configurationRoot:string;runSystemRoot?:string;backupRoot:string;runtimeUid?:number;runtimeGid?:number;routingMasterKey?:string;targets:MaintenanceTarget[];appParticipants?:readonly Record<string,unknown>[]}
export interface RestoreAuthority {profile:RestoreMaintenanceProfile;profileSha256:string;privateProfileIdentity?:{dev:number;ino:number};protectedControlRoots:readonly string[];roots:{storageRoot:string;configurationRoot:string;runSystemRoot?:string};backupRoot:string;routingHashes:readonly {path:string;sha256:string|null}[];coreVersion:string;maintenanceProfiles:Record<string,MaintenanceCluster>}
export interface HostRestorePlan extends PostgresRestorePlan {schemaVersion:1;backupId:string;backupRoot:string;restoreRoots:readonly string[];profileSha256:string;routingHashes:readonly {path:string;sha256:string|null}[]}
export function localRestorePaths(options:{productRoot:string;runInstallRoot?:string}):{profileFile:string;controlRoot:string};
export function hasHostRestoreWork(context:Pick<HostRestoreContext,'controlRoot'|'storageRoot'|'requestRoot'>):Promise<boolean>;
export function hasHostBackupWork(context:Pick<HostRestoreContext,'controlRoot'|'storageRoot'|'requestRoot'>):Promise<boolean>;
export function readRestoreMaintenanceProfile(context:HostRestoreContext):Promise<RestoreAuthority>;
export function inspectHostRestoreCapability(context:HostRestoreContext):Promise<{protocol:string;ready:boolean;profileSha256:string|null;physicalKeys:string[];backupRootSha256?:string}>;
export function publishBackupArchiveReadAccess(options:{backupRoot:string;archiveRoot:string;runtimeGid?:number}):Promise<{published:boolean}>;
export function executeHostBackup(context:HostRestoreContext,ports:{verifyWritersStopped:(plan:unknown)=>Promise<void>;driverFactory?:typeof createPostgresCohortBackupDriver}):Promise<{processed:boolean;backupId?:string;proof?:Readonly<Record<string,unknown>>}>;
export function createHostRestoreRuntime(context:HostRestoreContext,ports?:{driverFactory?:typeof createPostgresCohortRestoreDriver;
 afterAppRealtimeCheckpoint?:(phase:'published'|'history-sealed'|'claim-retired'|'restore-retired')=>Promise<void>;
 resolveBackupLocation?:(backupId:string)=>Promise<{absolutePath:string;directory:string}|null>;
 bindRestoreTargets?:(targets:Array<BoundRestoreTarget&{clusterKey:string}>,context:{manifest:Readonly<Record<string,unknown>>;authority:RestoreAuthority&{backupLocation:string}})=>Promise<Array<BoundRestoreTarget&{clusterKey:string}>>;
}):Promise<{
 authority:RestoreAuthority;
 pending():Promise<Readonly<Record<string,unknown>>|null>;
 restore(ports:{verifyWritersStopped:(plan:unknown)=>Promise<void>}):Promise<{processed:boolean;result?:Readonly<Record<string,unknown>>}>;
 launchAllowed():Promise<{required:boolean;opId?:string;planHash?:string}>;
 publishLaunch(programRoot:string):Promise<{required:boolean;opId?:string;planHash?:string}>;
 publishInitialAppRealtimeAdmission(programRoot:string,options:{operationId:string;verifyWritersStopped:(plan?:unknown)=>Promise<void>}):Promise<{published:true;operationId:string;planHash:string}>;
}>;
export function assertHostRestoreLaunch(context:HostRestoreContext):Promise<{required:boolean;opId?:string;planHash?:string}>;
export function validateHostRestoreTopology(manifest:Readonly<Record<string,unknown>>,authority:RestoreAuthority&{backupLocation:string}):Array<RestoreTargetInput&{clusterKey:string}>;
