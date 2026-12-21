// This static import verifies the original pinned Core signature before reading
// credentials, loading application/database modules or touching persisted state.
import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = CORE_INTEGRITY_RECEIPT.root;
const mode = process.argv[2] || 'start';
if (!['verify', 'bootstrap', 'start'].includes(mode) || process.argv.length > 3) {
  throw new Error('BONNI_CONTAINER_MODE_INVALID');
}
if (CORE_INTEGRITY_RECEIPT.version !== process.env.BONNI_CORE_IMAGE_VERSION) {
  throw new Error('BONNI_CONTAINER_VERSION_MISMATCH');
}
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
  // Keep the entire startup path in the protected backend/scripts inventory.
  await runNode(['--import', 'tsx', 'scripts/database/bootstrap-isolated-databases.ts'],
    path.join(root, 'apps/backend'));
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
  console.log('Bonni Core x database bootstrap and administrator verified.');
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
} else {
  await prepareState();
  if (mode === 'bootstrap') await bootstrap();
  else await start();
}
