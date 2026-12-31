import assert from 'node:assert/strict';
import { before, after, beforeEach, test, mock } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { LocalSourceUpdateSupervisor, validateInstallRequest } from '../../apps/backend/scripts/setup/local-source-update-supervisor.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = await fs.mkdtemp(path.join(tmpdir(), 'bonni-emergency-repair-'));
const product = path.join(directory, 'product'), state = path.join(product, 'SYSTEM', '.bonni-source-update');
const control = path.join(state, 'control-center'), storage = path.join(directory, 'storage');
const runtime = path.join(directory, 'runtime'), instanceId = randomUUID();
const adminPassword = randomBytes(24).toString('hex'), readerPassword = randomBytes(24).toString('hex');
let postgres, sql, server, origin, backend, dbContext, authContext, config, lifecycle, runtimePort, updateCenter, monitoring;
let backupCalls = [], backupFailure = false, foreignHealth = false, malformedHealth = false, oversizedHealth = false, swapOnHealth = false;
const url = (user, password, port) => `postgresql://${user}:${password}@127.0.0.1:${port}/emergency_repair?schema=core`;
const holdId = 'hold-emergency-1234', rollbackUpdateId = 'emergency-rollback-01', sourceUpdateId = 'emergency-forward-01';
let receipt, manifest, manifestSha256;
async function writeJson(file, value) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, JSON.stringify(value) + '\n'); }
async function readJson(file) { return JSON.parse(await fs.readFile(file, 'utf8')); }
async function missing(file) { await assert.rejects(fs.stat(file), { code: 'ENOENT' }); }
async function heartbeat(changes = {}) {
  await writeJson(path.join(control, 'heartbeat.json'), { schemaVersion: 'bonni.local-source-update-heartbeat/v1',
    instanceId, updatedAt: new Date().toISOString(), available: true, state: 'ready', version: '1.1.2',
    monitor: { available: true, origin }, ...changes });
}
function emergency(work) { return authContext.runWithEmergencyAdministration(() => dbContext.runWithDatabaseContext(dbContext.createDatabaseContext('local'), work)); }

before(async () => {
  const listener = createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'emergency_admin', password: adminPassword, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog() {}, onError() {} });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('emergency_repair');
  sql = new pg.Client({ connectionString: url('emergency_admin', adminPassword, port) }); await sql.connect();
  await sql.query(`CREATE SCHEMA core;
    CREATE TABLE core."SystemSetting" (id TEXT PRIMARY KEY,key TEXT UNIQUE NOT NULL,value JSONB NOT NULL,"createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE ROLE rescue_reader LOGIN PASSWORD '${readerPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
    ALTER ROLE rescue_reader SET default_transaction_read_only=on;
    GRANT CONNECT ON DATABASE emergency_repair TO rescue_reader;
    GRANT USAGE ON SCHEMA core TO rescue_reader; GRANT SELECT ON core."SystemSetting" TO rescue_reader;`);
  await sql.query('INSERT INTO core."SystemSetting"(id,key,value) VALUES($1,$2,$3)', ['configured-host', 'runtime.database.host', JSON.stringify('configured.invalid')]);
  Object.assign(process.env, { NODE_ENV: 'test', MASTER_KEY: randomBytes(32).toString('hex'), JWT_SECRET: randomBytes(32).toString('hex'),
    DATABASE_URL: url('rescue_reader', readerPassword, port), SERVER_DATABASE_URL: url('rescue_reader', readerPassword, port), LOCAL_DATABASE_URL: url('rescue_reader', readerPassword, port),
    BONNI_PROGRAM_ROOT: root, BONNI_PROJECT_ROOT: root, BONNI_PRODUCT_ROOT: product, BONNI_RUNTIME_STATE_ROOT: runtime,
    RUN_SYSTEM_ROOT: runtime, BONNI_STORAGE_ROOT: storage, BONNI_BACKUP_ROOT: path.join(storage, 'system', 'backups'), BONNI_LOG_ROOT: path.join(directory, 'logs'),
    BONNI_LOCAL_SOURCE_UPDATES: 'true', DOTENV_CONFIG_PATH: path.join(directory, 'absent.env') });
  delete process.env.BONNI_DEPLOYMENT_MODE;
  for (const key of ['PRISMA_QUERY_ENGINE_LIBRARY', 'PRISMA_QUERY_ENGINE_BINARY', 'PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_MIGRATION_ENGINE_BINARY']) delete process.env[key];
  backend = await import('../../apps/backend/dist/core/database/database.js');
  dbContext = await import('../../apps/backend/dist/core/database/database-context.js');
  authContext = await import('../../apps/backend/dist/platform/auth/emergency-admin/emergency-auth-context.js');
  config = await import('../../apps/backend/dist/system/routes/config/system-config.service.js');
  // Only the pre-existing safety-backup seam is controlled here. No pg_dump
  // executable is supplied by this repository's disposable PostgreSQL bundle.
  // Real SQL readers, filesystem staging, monitor and signed queue are used.
  const backupUrl = new URL('../../apps/backend/dist/system/routes/control-api/backup/index.js', import.meta.url);
  const backups = await import(backupUrl.href);
  mock.module(backupUrl.href, { namedExports: { ...backups,
    async createSystemBackup(options) { backupCalls.push(options); return backupFailure ? { ok: false, message: 'controlled backup unavailable' }
      : { ok: true, backup: { id: 'controlled-safety-backup', reason: options.reason } }; },
    async validateSystemBackup(id) { return { ok: true, id, backup: { id, reason: backupCalls.at(-1)?.reason } }; },
  } });
  lifecycle = await import('../../apps/backend/dist/system/routes/control-api/update-center/local-source-deployment.service.js');
  runtimePort = await import('../../apps/backend/dist/system/routes/control-api/update-center/emergency-rollback-runtime.js');
  updateCenter = await import('../../apps/backend/dist/system/routes/control-api/update-center/update-center.service.js');
  monitoring = await import('../../apps/backend/dist/system/routes/control-api/monitoring/monitoring.service.js');
  const supervisor = new LocalSourceUpdateSupervisor({ productRoot: product, backendRoot: path.join(root, 'apps/backend'), instanceId });
  server = createServer(async (req, res) => {
    if (swapOnHealth) { swapOnHealth = false; await heartbeat({ instanceId: randomUUID() }); }
    if (oversizedHealth) { res.end('x'.repeat(4_097)); return; }
    if (foreignHealth || malformedHealth) {
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ schemaVersion: 'bonni.local-source-update-monitor/v1', ok: true,
        role: malformedHealth ? 'foreign-server' : 'installation-server', state: 'ready', supervisorInstanceId: foreignHealth ? randomUUID() : instanceId })); return;
    }
    await supervisor.handleMonitorRequest(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
  supervisor.installationMonitorOrigin = origin;
});

beforeEach(async () => {
  backupCalls = []; backupFailure = false; foreignHealth = false; malformedHealth = false; oversizedHealth = false; swapOnHealth = false;
  process.env.NODE_ENV = 'test'; process.env.BONNI_LOCAL_SOURCE_UPDATES = 'true';
  await fs.rm(product, { recursive: true, force: true }); await fs.rm(runtime, { recursive: true, force: true });
  await fs.mkdir(control, { recursive: true, mode: 0o700 }); await fs.mkdir(path.join(product, 'UPDATE', 'inbox'), { recursive: true });
  await fs.mkdir(process.env.BONNI_BACKUP_ROOT, { recursive: true }); await fs.mkdir(runtime, { recursive: true });
  const fromVersion = await readJson(path.join(root, 'SYSTEM', 'backend', 'package.json')).then(value => value.version).catch(() => '0.0.0');
  manifest = { schemaVersion: 'bonni.local-source-update/v1', status: 'UNPUBLISHED_TEST_UPDATE', channel: 'development', updateId: rollbackUpdateId,
    createdAt: new Date().toISOString(), payloadLayout: 'tree-full-v1', requires: null,
    from: { coreVersion: fromVersion, kontorAppVersion: '0.0.0' }, to: { coreVersion: '0.0.1', kontorAppVersion: '0.0.0' },
    components: [{ key: 'core', path: 'SYSTEM/backend', mode: 'managed' }], files: [], delete: [] };
  const raw = JSON.stringify(manifest) + '\n'; manifestSha256 = createHash('sha256').update(raw).digest('hex');
  const activated = Date.now() - 60_000;
  receipt = { schemaVersion: 'bonni.local-source-deployment-lifecycle/v1', protocol: 'bonni-deployment-lifecycle/1', mode: 'local-source',
    status: 'holding', state: 'holding', generation: 1, holdId, holdDays: 14, activatedAt: new Date(activated).toISOString(),
    holdUntil: new Date(activated + 14 * 24 * 60 * 60_000).toISOString(), previousVersion: '0.0.1', targetVersion: fromVersion, activeVersion: fromVersion,
    sourceUpdateId, sourceManifestSha256: 'a'.repeat(64), rollbackUpdateId, rollbackManifestSha256: manifestSha256,
    holdPath: `deployment-holds/${holdId}`, blocksUpdates: true, followUpdatesBlocked: true, canFinalize: true, canRollback: true, blockReason: 'protected hold' };
  await writeJson(path.join(state, 'deployment-lifecycle.json'), receipt);
  await writeJson(path.join(state, 'active-manifest.json'), { updateId: sourceUpdateId, manifestSha256: receipt.sourceManifestSha256, versions: { coreVersion: fromVersion } });
  const held = path.join(state, 'deployment-holds', holdId, 'package'); await fs.mkdir(held, { recursive: true });
  await fs.writeFile(path.join(held, 'bonni-source-update.json'), raw); await heartbeat();
});

after(async () => {
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await backend?.disconnectPrismaClients(); await sql?.end(); await postgres?.stop(); await fs.rm(directory, { recursive: true, force: true });
});

test('trusted emergency context survives async work and never comes from headers', async () => {
  assert.equal(authContext.isEmergencyAdministration(), false);
  await emergency(async () => { await Promise.resolve(); assert.equal(authContext.isEmergencyAdministration(), true); });
  assert.equal(authContext.isEmergencyAdministration(), false);
});

test('successful database targets read is pure and database ping runs against a read-only real PostgreSQL role', async () => {
  const jsonQueue = await import('../../apps/backend/dist/core/database/json-emergency-store.js');
  await jsonQueue.enqueueJsonEmergencyWrite({ modelProperty: 'systemSetting', operation: 'update', args: [{ where: { id: 'existing' }, data: { value: 'pending' } }] });
  const queuePath = jsonQueue.jsonEmergencyStorePath(), queueBefore = await fs.readFile(queuePath);
  const before = backend.getDatabaseRoutingStatus();
  const status = await emergency(() => config.getSystemDatabaseTargets());
  assert.equal(status.targets.normal.host, 'configured.invalid');
  assert.deepEqual(backend.getDatabaseRoutingStatus(), before, 'a persisted target must not change runtime routing during a status GET');
  const db = new URL(process.env.DATABASE_URL);
  const ping = await emergency(() => config.pingSystemDatabase({ target: 'normal', config: { host: db.hostname, port: db.port,
    database: 'emergency_repair', user: 'rescue_reader', password: readerPassword, schema: 'core', sslMode: 'disable' } }));
  assert.equal(ping.ok, true); assert.equal(ping.available, true);
  assert.equal(Number((await sql.query('SELECT COUNT(*) AS count FROM core."SystemSetting"')).rows[0].count), 1);
  await missing(path.join(runtime, 'system', 'database-routing.json'));
  assert.deepEqual(await fs.readFile(queuePath), queueBefore, 'a successful rescue read/probe must not mark the pending business queue recovered');
  assert.equal((await jsonQueue.getJsonEmergencyStatus()).active, true);
});

test('Lifecycle, UpdateCenter and Monitoring GETs preserve an expired protected hold and create no rollback/finalize receipt', async () => {
  receipt.activatedAt = new Date(Date.now() - 15 * 24 * 60 * 60_000).toISOString();
  receipt.holdUntil = new Date(Date.parse(receipt.activatedAt) + 14 * 24 * 60 * 60_000).toISOString();
  const lifecyclePath = path.join(state, 'deployment-lifecycle.json'); await writeJson(lifecyclePath, receipt);
  const before = await fs.readFile(lifecyclePath, 'utf8');
  assert.equal((await emergency(() => lifecycle.getLocalSourceDeploymentLifecycle())).state, 'holding');
  assert.equal((await emergency(() => updateCenter.getCoreUpdateCenterStatus())).deploymentLifecycle.state, 'holding');
  const monitored = await emergency(() => monitoring.getSystemMonitoringStatus());
  assert.ok(monitored.components.some(component => component.key === 'database'));
  assert.equal(await fs.readFile(lifecyclePath, 'utf8'), before);
  await fs.stat(path.join(state, receipt.holdPath)); await missing(path.join(state, 'deployment-lifecycle.lock'));
  await missing(path.join(control, 'request.json')); await missing(path.join(state, 'rollback-intent.json'));
  assert.equal(backupCalls.length, 0);
});

test('Local-Source preflight requires the real monitor instance and existing private writable handoff directories', async () => {
  const binding = await runtimePort.assertEmergencyRollbackRuntime(); assert.deepEqual(binding, { instanceId, monitorOrigin: origin });
  foreignHealth = true; await assert.rejects(runtimePort.assertEmergencyRollbackRuntime(), { code: 'EMERGENCY_ROLLBACK_RUNTIME_UNAVAILABLE' }); foreignHealth = false;
  malformedHealth = true; await assert.rejects(runtimePort.assertEmergencyRollbackRuntime(), { code: 'EMERGENCY_ROLLBACK_RUNTIME_UNAVAILABLE' }); malformedHealth = false;
  oversizedHealth = true; await assert.rejects(runtimePort.assertEmergencyRollbackRuntime(), { code: 'EMERGENCY_ROLLBACK_RUNTIME_UNAVAILABLE' }); oversizedHealth = false;
  await assert.rejects(runtimePort.assertEmergencyRollbackRuntime({ instanceId: randomUUID(), monitorOrigin: origin }), { code: 'EMERGENCY_ROLLBACK_SUPERVISOR_CHANGED', statusCode: 409 });
  await fs.rmdir(path.join(product, 'UPDATE', 'inbox')); await fs.symlink(directory, path.join(product, 'UPDATE', 'inbox'));
  await assert.rejects(runtimePort.assertEmergencyRollbackRuntime(), { code: 'EMERGENCY_ROLLBACK_RUNTIME_UNAVAILABLE' });
  await missing(path.join(control, 'request.json')); assert.equal(backupCalls.length, 0);
});

test('stale, unavailable, foreign or replaced receivers fail before safety backup and before any queue intent', async () => {
  for (const change of [{ updatedAt: new Date(Date.now() - 60_000).toISOString() }, { monitor: { available: true, origin: 'http://127.0.0.1:1' } },
    { monitor: { available: true, origin: 'https://remote.invalid' } }]) {
    await heartbeat(change);
    await assert.rejects(emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 1 })), { statusCode: 503 });
    await missing(path.join(state, 'rollback-intent.json')); await missing(path.join(control, 'request.json'));
  }
  await heartbeat(); swapOnHealth = true;
  await assert.rejects(emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 1 })), { code: 'EMERGENCY_ROLLBACK_SUPERVISOR_CHANGED', statusCode: 409 });
  assert.equal(backupCalls.length, 0); await missing(path.join(state, 'rollback-intent.json'));
});

test('unsupported production/Docker rescue fails without making a useless inbox or backup request', async () => {
  process.env.NODE_ENV = 'production';
  await assert.rejects(emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 1 })), { statusCode: 503 });
  assert.equal(backupCalls.length, 0); await missing(path.join(state, 'rollback-intent.json')); await missing(path.join(control, 'request.json'));
  assert.equal((await readJson(path.join(state, 'deployment-lifecycle.json'))).state, 'holding');
});

test('rollback rejects stale UI proof and failed safety backup before publishing, and expired hold remains preserved', async () => {
  await assert.rejects(emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 2 })), { statusCode: 409 });
  assert.equal(backupCalls.length, 0);
  backupFailure = true;
  assert.equal((await emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 1 }))).error, 'LOCAL_DEPLOYMENT_ROLLBACK_BACKUP_FAILED');
  await missing(path.join(state, 'rollback-intent.json')); await missing(path.join(control, 'request.json'));
  receipt.activatedAt = new Date(Date.now() - 15 * 24 * 60 * 60_000).toISOString();
  receipt.holdUntil = new Date(Date.parse(receipt.activatedAt) + 14 * 24 * 60 * 60_000).toISOString(); await writeJson(path.join(state, 'deployment-lifecycle.json'), receipt);
  await assert.rejects(emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 1 })), { code: 'LOCAL_DEPLOYMENT_LIFECYCLE_HOLD_EXPIRED' });
  assert.equal((await readJson(path.join(state, 'deployment-lifecycle.json'))).state, 'holding'); await fs.stat(path.join(state, receipt.holdPath));
});

test('prepared rollback uses existing CAS, safety-backup identity and exact supervisor queue protocol; no data restore is performed', async () => {
  const result = await emergency(() => lifecycle.rollbackLocalSourceDeploymentLifecycle({ holdId, generation: 1 }));
  assert.equal(result.ok, true); assert.equal(result.accepted, true); assert.equal(result.backupId, 'controlled-safety-backup');
  assert.equal(backupCalls.length, 1); assert.equal(backupCalls[0].reason, `before-local-source-rollback:${rollbackUpdateId}:${manifestSha256}`);
  const committed = await readJson(path.join(state, 'deployment-lifecycle.json'));
  assert.equal(committed.state, 'rolling-back'); assert.equal(committed.generation, 2);
  const request = await readJson(path.join(control, 'request.json'));
  assert.equal(validateInstallRequest(request, { instanceId }).updateId, rollbackUpdateId);
  assert.equal(request.manifestSha256, manifestSha256); assert.equal(request.supervisorInstanceId, instanceId);
  assert.equal(createHash('sha256').update(await fs.readFile(path.join(product, 'UPDATE', 'inbox', rollbackUpdateId, 'bonni-source-update.json'))).digest('hex'), manifestSha256);
  await missing(path.join(storage, 'system', 'restore-request.json')); await missing(path.join(state, 'rollback-intent.json'));
});
