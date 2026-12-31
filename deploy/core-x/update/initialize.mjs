// Verify the signature and source admission before credentials or volume access.
import {CORE_INTEGRITY_RECEIPT} from '../../../apps/backend/dist/system/integrity/core-integrity-bootstrap.js';
import {CORE_X_MANAGED_RUNNABLE} from '../../../apps/backend/src/system/update-runner/deployment-profile.mjs';
import {initializeManagedVolumes} from './initialize-lib.mjs';
if(!CORE_X_MANAGED_RUNNABLE)throw Error('UPDATE_CORE_X_MANAGED_PROFILE_DRAFT');
if(CORE_INTEGRITY_RECEIPT.root!=='/opt/bonni/core'||process.argv.length!==2||process.env.BONNI_UPDATE_DEPLOYMENT_PROFILE!=='core-x-managed/v1'||process.getuid()!==0)throw Error('MANAGED_INIT_IDENTITY_INVALID');
process.umask(0o077);
console.log(JSON.stringify(await initializeManagedVolumes({imageId:process.env.BONNI_CORE_IMAGE,version:CORE_INTEGRITY_RECEIPT.version,postgresMajor:Number(process.env.BONNI_POSTGRES_MAJOR)})));
