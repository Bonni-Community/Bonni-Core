// This static import verifies the original pinned Core signature before reading
// credentials, loading application/database modules or touching persisted state.
import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = CORE_INTEGRITY_RECEIPT.root;
const mode = process.argv[2] || 'start';
const allowedModes = new Set(['verify', 'bootstrap', 'start', 'install-app', 'addon-probe']);
if (!allowedModes.has(mode) || (mode === 'install-app' ? process.argv.length !== 5 : process.argv.length > 3)) {
  throw new Error('BONNI_CONTAINER_MODE_INVALID');
}
if (mode === 'install-app' && (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}\.zip$/u.test(process.argv[3] || '')
  || !/^[a-f0-9]{64}$/u.test(process.argv[4] || ''))) throw new Error('BONNI_CONTAINER_APP_SELECTION_INVALID');
if (CORE_INTEGRITY_RECEIPT.version !== process.env.BONNI_CORE_IMAGE_VERSION
  || CORE_INTEGRITY_RECEIPT.version !== process.env.SYSTEM_VERSION) throw new Error('BONNI_CONTAINER_VERSION_MISMATCH');
process.umask(0o077);

async function readSecret(name, minimum) {
  const file = `/run/secrets/${name}`;
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error('BONNI_CONTAINER_SECRET_INVALID');
  const bytes = await fs.readFile(file);
  try {
    const value = bytes.toString('utf8').replace(/\r?\n$/u, '');
    if (value.length < minimum || /[\0\r\n]/u.test(value)) throw new Error('BONNI_CONTAINER_SECRET_INVALID');
    return value;
  } finally { bytes.fill(0); }
}

async function runNode(arguments_, cwd = root) {
  await new Promise((accept, reject) => {
    const child = spawn(process.execPath, arguments_, { cwd, env: process.env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? accept() : reject(new Error('BONNI_CONTAINER_BOOTSTRAP_FAILED')));
  });
}

async function prepareState() {
  for (const [name, expected] of Object.entries({
    BONNI_PRODUCT_ROOT: '/var/lib/bonni/product',
    BONNI_STORAGE_ROOT: '/var/lib/bonni/product/storage',
    BONNI_RUNTIME_STATE_ROOT: '/var/lib/bonni/runtime',
    BONNI_LOG_ROOT: '/var/lib/bonni/logs',
    BONNI_MODULE_PACKAGE_ROOT: '/opt/bonni/core/modules',
    BONNI_RUN_INSTALL_ROOT: '/var/lib/bonni/install',
    BONNI_LICENSE_ROOT: '/var/lib/bonni/licenses',
  })) {
    if (process.env[name] !== expected) throw new Error('BONNI_CONTAINER_STATE_PATH_INVALID');
    await fs.mkdir(expected, { recursive: true, mode: 0o700 });
  }
  await fs.mkdir('/tmp/bonni-home', { recursive: true, mode: 0o700 });
  await fs.mkdir('/tmp/bonni-cache', { recursive: true, mode: 0o700 });
  process.env.MASTER_KEY = await readSecret('master_key', 32);
  await runNode(['apps/backend/scripts/runtime/seed-core-license-catalog.mjs']);
}

async function routedDatabase() {
  const database = await import(pathToFileURL(path.join(root, 'apps/backend/dist/core/database/database.js')).href);
  await database.initializeDatabaseRouting();
  return database;
}

async function maintenanceDatabaseUrl() {
  const host = process.env.BONNI_DATABASE_HOST || 'database';
  const databaseName = process.env.BONNI_DATABASE_NAME || 'bonni_core';
  const user = process.env.BONNI_DATABASE_USER || 'bonni_bootstrap';
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/u.test(host)
    || !/^[a-z][a-z0-9_]{0,43}$/u.test(databaseName)
    || !/^[a-z][a-z0-9_]{0,62}$/u.test(user)) throw new Error('BONNI_CONTAINER_DATABASE_TARGET_INVALID');
  const password = await readSecret('database_password', 32);
  const url = new URL(`postgresql://${host}:5432/${databaseName}?schema=core`);
  url.username = user;
  url.password = password;
  return url.href;
}

async function bootstrap() {
  const url = await maintenanceDatabaseUrl();
  process.env.DATABASE_URL = url;
  process.env.SERVER_DATABASE_URL = url;
  process.env.LOCAL_DATABASE_URL = url;
  await runNode(['tools/setup-database.ts']);
  const database = await routedDatabase();
  const existing = await database.getDatabaseTargetPrismaClient('normal', 'core').account.findUnique({
    where: { loginName: 'admin' }, select: { id: true },
  });
  // Schema updates preserve an operator's current password. Only a genuinely
  // new administrator uses the explicitly provided installation password.
  if (!existing) process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD = await readSecret('initial_admin_password', 8);
  else delete process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD;
  const { seedSystemDatabase } = await import(pathToFileURL(path.join(root, 'apps/backend/dist/system/database/seed-system.js')).href);
  await seedSystemDatabase();
  await database.disconnectPrismaClients();
  delete process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD;
  delete process.env.DATABASE_URL;
  delete process.env.SERVER_DATABASE_URL;
  delete process.env.LOCAL_DATABASE_URL;
  console.log(`Bonni Core ${CORE_INTEGRITY_RECEIPT.version}: database bootstrap and administrator verified.`);
}

async function installApp() {
  const filename = process.argv[3];
  const expectedSha256 = process.argv[4];
  const { isAppArchiveFilename } = await import('../../apps/app-filename.mjs');
  if (!isAppArchiveFilename(filename)) throw new Error('APP_FILENAME_INVALID');
  const packageFile = '/run/bonni-install-package.zip';
  const mounted = await fs.lstat(packageFile).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (mounted) {
    const { readFile, sha256 } = await import('../../apps/app-package.mjs');
    const bytes = await readFile(packageFile, 512 * 1024 * 1024);
    try {
      if (sha256(bytes) !== expectedSha256) throw new Error('APP_SELECTION_CHANGED');
      const inbox = path.join(process.env.BONNI_PRODUCT_ROOT, 'UPDATE');
      await fs.mkdir(inbox, { recursive: true, mode: 0o700 });
      const temporary = path.join(inbox, `.container-input-${process.pid}-${randomUUID()}.part`);
      const destination = path.join(inbox, filename);
      await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      try {
        await fs.link(temporary, destination).catch(async error => {
          if (error.code !== 'EEXIST') throw error;
          if (sha256(await readFile(destination, 512 * 1024 * 1024)) !== expectedSha256) throw new Error('APP_INBOX_FILENAME_CONFLICT');
        });
      } finally { await fs.unlink(temporary); }
    } finally { bytes.fill(0); }
  }
  const maintenanceUrl = await maintenanceDatabaseUrl();
  // Keep the administrative identity out of process.env and normal Core.
  // Only the Core-owned, signature-checking maintenance adapter receives it.
  const { installSignedAppFromInbox } = await import(pathToFileURL(path.join(root,
    'apps/backend/dist/platform/module-manager/distribution/app-maintenance-install.js')).href);
  const result = await installSignedAppFromInbox({ filename, sha256: expectedSha256, maintenanceDatabaseUrl: maintenanceUrl });
  console.log(JSON.stringify(result));
}

async function start() {
  if (Object.hasOwn(process.env, 'BONNI_BOOTSTRAP_ADMIN_PASSWORD')) throw new Error('BONNI_CONTAINER_ADMIN_SECRET_NOT_RUNTIME');
  const database = await routedDatabase();
  try {
    const account = await database.getDatabaseTargetPrismaClient('normal', 'core').account.findUnique({
      where: { loginName: 'admin' }, select: { id: true },
    });
    if (!account) throw new Error('BONNI_CONTAINER_BOOTSTRAP_REQUIRED');
  } finally { await database.disconnectPrismaClients(); }
  await import(pathToFileURL(path.join(root, 'apps/api/dist/main.js')).href);
}

if (mode === 'verify') {
  console.log(JSON.stringify({ version: CORE_INTEGRITY_RECEIPT.version, integrityVerified: true }));
} else if (mode === 'addon-probe') {
  await import('./addon-probe.mjs');
} else {
  await prepareState();
  if (mode === 'bootstrap') await bootstrap();
  else if (mode === 'install-app') await installApp();
  else await start();
}
