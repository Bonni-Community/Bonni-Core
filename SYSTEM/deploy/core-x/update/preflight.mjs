// Signature verification precedes arguments, stdin and mutable input.
import '../../../apps/backend/dist/system/integrity/core-integrity-bootstrap.js';
import {validateManagedDraft} from './profile-contract.mjs';
let size=0; const chunks=[];
try {
  if (process.argv.length !== 2) throw new Error('CORE_X_MANAGED_PREFLIGHT_ARGUMENTS_INVALID');
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024*1024) throw new Error('CORE_X_MANAGED_PREFLIGHT_INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  console.log(JSON.stringify(validateManagedDraft(JSON.parse(Buffer.concat(chunks).toString('utf8')))));
} catch (error) {
  console.error(error?.code || error?.message || 'CORE_X_MANAGED_PREFLIGHT_FAILED');
  process.exitCode=1;
}
