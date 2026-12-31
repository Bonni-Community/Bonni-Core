import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectRestoreBootStateSync } from '../backup/restore-launch-gate.mjs';
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Recovery starts the existing supervisor first; cleanup, JWT changes and
// license seeding must not precede the fenced restore handoff.
if (!inspectRestoreBootStateSync({ backendRoot }).handoffRequired) {
    for (const name of ['local-source-update-start-gate.mjs', 'seed-core-license-catalog.mjs']) {
        const code = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [path.join(backendRoot, 'scripts/runtime', name)], { cwd: backendRoot, env: process.env, stdio: 'inherit' });
            child.once('error', reject);
            child.once('close', resolve);
        });
        if (code !== 0) {
            process.exitCode = typeof code === 'number' ? code : 1;
            break;
        }
    }
}
