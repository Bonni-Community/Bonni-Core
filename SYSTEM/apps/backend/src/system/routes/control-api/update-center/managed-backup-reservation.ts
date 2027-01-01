import crypto from 'node:crypto';
import {compareStrictSemVer} from '../../../update-runner/contract.mjs';
export const MANAGED_NATIVE_BACKUP_CAPABILITY='managed-native-backup-v1';
export const MANAGED_NATIVE_BACKUP_RUNNER='0.7.0';
export function managedNativeBackupMode(environment:NodeJS.ProcessEnv=process.env){
 const profile=environment.BONNI_UPDATE_DEPLOYMENT_PROFILE;
 if(profile!==undefined&&profile!=='core-x-managed/v1')throw Error('UPDATE_DEPLOYMENT_PROFILE_UNSUPPORTED');
 return profile==='core-x-managed/v1';
}
export function supportsManagedNativeBackup(runner:{version?:unknown;capabilities?:unknown}){
 try{return typeof runner.version==='string'&&compareStrictSemVer(runner.version,MANAGED_NATIVE_BACKUP_RUNNER)>=0&&Array.isArray(runner.capabilities)&&runner.capabilities.includes(MANAGED_NATIVE_BACKUP_CAPABILITY);}catch{return false;}
}
export function reserveManagedNativeBackup(runner:{available:boolean;version?:unknown;capabilities?:unknown},reason:string){
 if(!runner.available||!supportsManagedNativeBackup(runner))throw Error('MANAGED_NATIVE_BACKUP_RUNNER_REQUIRED');
 if(typeof reason!=='string'||!reason||reason.length>512||/[\0\r\n]/.test(reason))throw Error('MANAGED_NATIVE_BACKUP_REASON_INVALID');
 return{backupId:'backup-managed-'+crypto.randomUUID(),reason,protocol:'bonni.core-x-native-backup/v1' as const};
}
