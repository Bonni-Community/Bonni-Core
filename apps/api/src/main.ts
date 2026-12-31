import { assertCoreRuntimeBindings } from '../../backend/dist/system/integrity/core-integrity-bootstrap.js';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRuntimeConfig } from './config/runtime.config.js';
import { CORE_X_VERSION } from '@bonni/core-contracts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
try {
  if (process.argv.includes('--addon-runtime-probe')) {
    if (process.argv.length !== 3 || process.argv[2] !== '--addon-runtime-probe') throw new Error('BONNI_ADDON_PROBE_ARGUMENTS_INVALID');
    const { runAddonRuntimeProbe } = await import('../../backend/dist/platform/module-manager/external-runtime/runtime-probe.js');
    const result = await runAddonRuntimeProbe();
    console.log(JSON.stringify(result));
    if (!result.ready) process.exitCode = 1;
  } else {
    const environmentFile = process.env.BONNI_ENV_FILE || join(root, '.env');
    if (existsSync(environmentFile)) loadEnvFile(environmentFile);
    assertCoreRuntimeBindings();
    const config = readRuntimeConfig();
    process.env.PORT = String(config.port);
    process.env.SYSTEM_SERVER_BIND = config.host;
    process.env.LOCAL_AUTH_PORT ??= String(config.port + 1);
    process.env.LOCAL_AUTH_BIND ??= config.host;
    process.env.SYSTEM_VERSION = CORE_X_VERSION;
    process.env.BONNI_PROGRAM_ROOT ??= root;
    process.env.BONNI_PROJECT_ROOT ??= root;
    process.env.BONNI_MODULE_PACKAGE_ROOT ??= join(root, 'apps');
    process.env.FRONTEND_DIST_ROOT ??= join(root, 'apps/backend/public');
    process.chdir(join(root, 'apps/backend'));
    await import('@bonni/core-backend-x/server');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Bonni Core x konnte nicht starten.');
  process.exitCode = 1;
}
