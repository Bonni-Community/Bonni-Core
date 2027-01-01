// Protected standalone entry: signature first, no .env, secrets or DB bootstrap.
import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';
import { runAddonRuntimeProbe } from '../../../dist/platform/module-manager/external-runtime/runtime-probe.js';
if (CORE_INTEGRITY_RECEIPT.version !== process.env.BONNI_CORE_IMAGE_VERSION
  || !(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === 'addon-probe'))) throw new Error('BONNI_ADDON_PROBE_ARGUMENTS_INVALID');
process.umask(0o077);
const result = await runAddonRuntimeProbe();
console.log(JSON.stringify(result));
if (!result.ready) process.exitCode = 1;
