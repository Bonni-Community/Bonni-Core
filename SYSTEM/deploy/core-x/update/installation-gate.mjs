// This draft is deliberately unable to install or migrate a deployment.
// It must stay closed until real signed Docker acceptance and both missing
// production entrypoints have been implemented and independently reviewed.
import '../../../apps/backend/dist/system/integrity/core-integrity-bootstrap.js';
console.error('CORE_X_MANAGED_INSTALLATION_NOT_READY: production migration, emergency startup and signed Docker acceptance are pending');
process.exitCode = 78;
