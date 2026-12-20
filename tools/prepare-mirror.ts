import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = process.env.BONNI_ENV_FILE || join(root, '.env');
if (existsSync(envFile)) loadEnvFile(envFile);
process.env.BONNI_MODULE_PACKAGE_ROOT ??= join(root, 'apps');
process.env.BONNI_PROGRAM_ROOT ??= root;
process.env.BONNI_PROJECT_ROOT ??= root;
const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/database/prepare-mirror-journals.ts'], {
  cwd: join(root, 'apps/backend'), env: process.env, stdio: 'inherit',
});
child.once('error', () => { console.error('MIRROR_PREPARATION_FAILED'); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code || 0; });
