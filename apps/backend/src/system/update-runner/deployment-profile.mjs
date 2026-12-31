/** Explicit new Core-x installation; never adopt arbitrary host resources. */
export const CORE_X_MANAGED_PROFILE = 'core-x-managed/v1';
// Requires production-migrator/emergency startup and real Docker acceptance.
// Deliberately source-controlled: no environment flag enables a draft profile.
export const CORE_X_MANAGED_RUNNABLE = false;
export const CORE_X_MANAGED_BUNDLE_ROOT = '/opt/bonni-managed-core-x';
export const CORE_X_MANAGED_COMPOSE = '/opt/bonni/core/deploy/core-x/update/compose.yaml';
export const CORE_X_MANAGED_COMPANIONS = Object.freeze(['backend-active-http','backend-emergency-http']);
export const CORE_X_MANAGED_RESTORE_WRITERS = Object.freeze(['runtime-proxy','backend-active','backend-emergency','backend-candidate','database-bootstrap','candidate-bootstrap','candidate-migrator','database-migrator','update-snapshot-create','update-snapshot-restore','update-snapshot-cleanup',...CORE_X_MANAGED_COMPANIONS]);
const fail = code => { throw Object.assign(new Error(code),{code}); };

export function resolveUpdateDeploymentProfile(environment = process.env) {
  const marker = environment.BONNI_UPDATE_DEPLOYMENT_PROFILE;
  if (marker === undefined) return null;
  if (marker !== CORE_X_MANAGED_PROFILE) fail('UPDATE_DEPLOYMENT_PROFILE_UNSUPPORTED');
  const bindings = {
    BONNI_HOST_PROJECT_ROOT: CORE_X_MANAGED_BUNDLE_ROOT,
    BONNI_RUNTIME_ENV_FILE: CORE_X_MANAGED_BUNDLE_ROOT+'/release.env',
    BONNI_STORAGE_ROOT: '/var/lib/bonni/product/storage',
    BONNI_UPDATE_RUNNER_STATE_ROOT: '/run/bonni-update/ipc',
    BONNI_UPDATE_RUNNER_PRIVATE_STATE_ROOT: '/var/lib/bonni-update-runner',
    BONNI_ACTIVE_RELEASE_ENV_FILE: '/var/lib/bonni-active-release/active-release.env',
    BONNI_UPDATE_ROLLBACK_SNAPSHOT_ROOT: '/var/lib/bonni-rollback-snapshots',
    BONNI_UPDATE_ROLLBACK_RESULT_ROOT: '/var/lib/bonni-rollback-results',
    BONNI_UPDATE_REQUEST_SECRET_FILE: '/run/secrets/bonni-update/request.key',
    BONNI_UPDATE_TRUSTED_KEYS_DIR: '/run/secrets/bonni-update-trusted-keys',
  };
  if(!['16','18'].includes(environment.BONNI_POSTGRES_MAJOR))fail('UPDATE_CORE_X_PROFILE_BINDING_INVALID:BONNI_POSTGRES_MAJOR');
  for (const [name,value] of Object.entries(bindings)) if (environment[name] !== value) fail('UPDATE_CORE_X_PROFILE_BINDING_INVALID:'+name);
  for (const [name,value] of Object.entries({BONNI_UPDATE_STORAGE_ROOT:'/var/lib/bonni/product/storage/system/update-center',BONNI_NETWORK_TRANSPORT_GATE_FILE:'/run/bonni-update/ipc/network-transport-gate.json',BONNI_UPDATE_TRANSACTION_FENCE_FILE:'/var/lib/bonni-active-release/update-transaction-fence.json'})) {
    if (environment[name] !== undefined && environment[name] !== value) fail('UPDATE_CORE_X_PROFILE_BINDING_INVALID:'+name);
  }
  if (environment.BONNI_UPDATE_COMPOSE_FILE !== undefined || environment.BONNI_DOCKER_BIN !== undefined || environment.BONNI_UPDATE_RUNNER_VERSION !== undefined) fail('UPDATE_CORE_X_PROFILE_EXECUTABLE_OVERRIDE');
  return Object.freeze({id:marker,composeFile:environment.BONNI_POSTGRES_MAJOR==='18'?CORE_X_MANAGED_COMPOSE.replace(/\.yaml$/,'.pg18.yaml'):CORE_X_MANAGED_COMPOSE,
    healthUrl:'http://127.0.0.1:3110/api/health/ready',candidateHealthUrl:'http://127.0.0.1:3110/api/health/update-probe',moduleHealthUrl:'http://127.0.0.1:3110/api/health/local-update-ready',
    activeCompanion:'backend-active-http',emergencyCompanion:'backend-emergency-http',activeProxyService:'backend-active-http',emergencyProxyService:'backend-emergency-http',proxyBackendPort:'8080',
    restoreWriters:CORE_X_MANAGED_RESTORE_WRITERS,
    candidateVolumes:Object.freeze(['candidate_postgres_data','candidate_storage','candidate_run_system','candidate_logs','candidate_modules'])});
}
