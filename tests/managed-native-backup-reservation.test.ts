import {test} from 'node:test';
import assert from 'node:assert/strict';
import {managedNativeBackupMode,reserveManagedNativeBackup,supportsManagedNativeBackup} from '../apps/backend/src/system/routes/control-api/update-center/managed-backup-reservation.ts';
test('managed reservation requires explicit new runner version and advertised capability',()=>{
 for(const runner of [{available:true,version:'0.6.0',capabilities:['managed-native-backup-v1']},{available:true,version:'0.7.0',capabilities:[]},{available:false,version:'0.7.0',capabilities:['managed-native-backup-v1']},{available:true,version:'invalid',capabilities:['managed-native-backup-v1']}])assert.throws(()=>reserveManagedNativeBackup(runner,'before-update:0.1.24'),/MANAGED_NATIVE_BACKUP_RUNNER_REQUIRED/);
 const runner={available:true,version:'0.7.0',capabilities:['managed-native-backup-v1']};assert.equal(supportsManagedNativeBackup(runner),true);const one=reserveManagedNativeBackup(runner,'before-update:0.1.24'),two=reserveManagedNativeBackup(runner,'before-update:0.1.24');assert.match(one.backupId,/^backup-managed-/);assert.notEqual(one.backupId,two.backupId);assert.equal(one.reason,'before-update:0.1.24');
});
test('legacy leaves inline behavior selected, unknown profiles fail closed',()=>{assert.equal(managedNativeBackupMode({}),false);assert.equal(managedNativeBackupMode({BONNI_UPDATE_DEPLOYMENT_PROFILE:'core-x-managed/v1'}),true);assert.throws(()=>managedNativeBackupMode({BONNI_UPDATE_DEPLOYMENT_PROFILE:'custom43'}));});
