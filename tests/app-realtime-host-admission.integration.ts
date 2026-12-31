import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, createHash, randomBytes, createCipheriv } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHostRestoreRuntime, readRestoreMaintenanceProfile, executeHostBackup, type HostRestoreContext } from '../apps/backend/scripts/backup/restore-host-runtime.mjs';
import { readAppSchemaUpgrade } from '../apps/backend/scripts/apps/app-schema-contract.mjs';
import { upgradeAppSchema } from '../apps/backend/scripts/apps/app-schema-upgrade.mjs';
import { installMirrorJournal } from '../apps/backend/dist/core/database/mirror-journal.js';
import { inspectRestoreBootStateSync } from '../apps/backend/scripts/backup/restore-launch-gate.mjs';
const app = process.env.BONNI_RESTORE_TEST_STUEBERL_ROOT;
if (!app || !path.isAbsolute(app)) throw Error('BONNI_RESTORE_TEST_STUEBERL_ROOT_REQUIRED');
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const fixture = await import(new URL('./fixtures/pg17-restore-runtime.mjs', import.meta.url).href);

for (const replicated of [false, true]) test('real host explicit admission, commit/reply loss, restore and re-admission: ' + (replicated ? 'canonical and reserve' : 'single database'), { timeout: 300000 }, async t => {
  const server = await fixture.createPg17TestServer({ prefix: 'bonni-host-app-admission-' });
  const area = await mkdtemp(path.join(tmpdir(), 'bonni-host-app-admission-state-'));
  t.after(async () => { await server.close(); await rm(area, { recursive: true, force: true }); });
  const database = 'app_admission', appRoot = path.join(app, 'apps/app/stueberlapp'), streamId = randomUUID();
  const url = (role = server.user, db = database) => `postgresql://${role}:${server.password}@127.0.0.1:${server.port}/${db}?schema=stueberl&sslmode=disable`;
  async function use<T>(work: (client: any) => Promise<T>, db = database) { const client = await server.connect(db); try { return await work(client); } finally { await client.end(); } }
  await use(async client => { await client.query(`CREATE ROLE stueberl_owner NOLOGIN NOINHERIT; CREATE ROLE stueberl_user LOGIN NOINHERIT PASSWORD '${server.password}'`); await client.query(`CREATE DATABASE ${database}`); }, 'postgres');
  const { default: manifest } = await import(pathToFileURL(path.join(appRoot, 'manifest.ts')).href);
  const migration = await readAppSchemaUpgrade(appRoot, 'app.stueberlapp', manifest.metadata.database); assert.ok(migration);
  const sqlPath = path.join(appRoot, 'database/migrations/open-tabs-restore-v1.sql');
  const descriptor = JSON.parse(await readFile(path.join(appRoot, 'database/migrations/open-tabs-restore-v1.json'), 'utf8'));
  await use(async client => {
    await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC'); await upgradeAppSchema(client, migration); await client.query(await readFile(sqlPath, 'utf8'));
    await client.query('INSERT INTO stueberl."StueberlRealtimeState"(scope,"streamId",revision,"updatedAt") VALUES($1,$2,7,$3)', ['stueberl.bar.open-tabs', streamId, '2025-01-01T00:00:00.000Z']);
    await installMirrorJournal(client, 'stueberl', 'stueberl_owner', 'stueberl_user');
  });
  const storage = path.join(area, 'storage'), configuration = path.join(area, 'configuration'), backups = path.join(area, 'backups'), privateRoot = path.join(area, 'private'), publicRoot = path.join(area, 'public'), programRoot = path.join(area, 'program');
  for (const directory of [storage, configuration, backups, privateRoot, publicRoot, programRoot]) await mkdir(directory, { mode: 0o700 });
  await mkdir(path.join(storage, 'system')); await writeFile(path.join(programRoot, 'CORE-INTEGRITY.json'), 'test-only-host-program');
  const profileFile = path.join(privateRoot, 'profile.json'), controlRoot = path.join(privateRoot, 'control'), gateFile = path.join(publicRoot, 'restore-launch.json');
  const profile = { schemaVersion: 1, protocol: 'bonni.restore-maintenance/v1', maintenanceUrl: server.maintenanceUrl, tools: server.tools, storageRoot: storage, configurationRoot: configuration, backupRoot: backups,
    targets: [{ key: 'main', database, domains: ['stueberl'], bindings: [{ domain: 'stueberl', schema: 'stueberl', role: 'stueberl_user', target: 'normal' }, { domain: 'stueberl', schema: 'stueberl', role: 'stueberl_user', target: 'local' }] }],
    appParticipants: [{ kind: 'stueberl-open-tabs/v1', canonicalKey: 'main', replicaKeys: [] as string[], journalDisposition: 'retain-authoritative', appRoot, manifestSha256: hash(await readFile(path.join(appRoot, 'manifest.ts'))), sqlPath, sqlSha256: descriptor.sql.sha256 }] };
  const master = randomBytes(32).toString('hex'), runtime = path.join(area, 'runtime'), reserveDatabase = 'app_admission_reserve';
  if (replicated) {
    await use(client => client.query(`CREATE DATABASE ${reserveDatabase}`), 'postgres');
    await use(async client => { await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC'); await upgradeAppSchema(client, migration); await client.query(await readFile(sqlPath, 'utf8'));
      await client.query('INSERT INTO stueberl."StueberlRealtimeState"(scope,"streamId",revision,"updatedAt") VALUES($1,$2,7,$3)', ['stueberl.bar.open-tabs', streamId, '2025-01-01T00:00:00.000Z']); await installMirrorJournal(client, 'stueberl', 'stueberl_owner', 'stueberl_user'); }, reserveDatabase);
    profile.targets.push({ key: 'reserve', database: reserveDatabase, domains: ['stueberl'], bindings: [{ domain: 'stueberl', schema: 'stueberl', role: 'stueberl_user', target: 'redundant' }] });
    profile.appParticipants[0]!.replicaKeys.push('reserve'); profile.appParticipants[0]!.journalDisposition = 'replay-to-reserve';
    await mkdir(path.join(runtime, 'system'), { recursive: true, mode: 0o700 });
    const encrypt = (value: string) => { const aad = 'bonni-core:database-routing:v1', iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(master).update(aad).digest(), iv); cipher.setAAD(Buffer.from(aad)); const bytes = Buffer.concat([cipher.update(value), cipher.final()]); return [iv, cipher.getAuthTag(), bytes].map(part => part.toString('base64url')).join('.'); };
    await writeFile(path.join(runtime, 'system/database-routing.json'), JSON.stringify({ version: 1, mode: 'both', normalUrlEncrypted: encrypt(url('stueberl_user')), redundantUrlEncrypted: encrypt(url('stueberl_user', reserveDatabase)) }), { mode: 0o600 });
  }
  await writeFile(profileFile, JSON.stringify({ ...profile, ...(replicated ? { runSystemRoot: runtime, routingMasterKey: master } : {}) }), { mode: 0o600 });
  const context: HostRestoreContext = { profileFile, controlRoot, storageRoot: storage, gateFile, coreVersion: '0.1.23', environment: { DATABASE_URL: url('stueberl_user'), SERVER_DATABASE_URL: url('stueberl_user'), LOCAL_DATABASE_URL: url('stueberl_user') } };
  const host = await createHostRestoreRuntime(context), initialOperation = randomUUID(), admissionFile = path.join(publicRoot, 'app-realtime-admission.json');
  let stops = 0; const stopped = async () => { stops++; };
  await assert.rejects(host.publishInitialAppRealtimeAdmission(programRoot, { operationId: initialOperation, verifyWritersStopped: async () => { throw Error('LIVE_WRITER'); } }), /LIVE_WRITER/);
  const held = await server.connect(database);
  try { await assert.rejects(host.publishInitialAppRealtimeAdmission(programRoot, { operationId: initialOperation, verifyWritersStopped: stopped }), /DATABASE_NOT_QUIESCENT/); } finally { await held.end(); }
  await chmod(publicRoot, 0o777);
  await assert.rejects(host.publishInitialAppRealtimeAdmission(programRoot, { operationId: initialOperation, verifyWritersStopped: stopped }), /PARENT_UNSAFE/);
  const committed = await use(async client => (await client.query('SELECT "streamId"::text,revision::text FROM stueberl."StueberlRealtimeState"')).rows[0]);
  assert.notEqual(committed.streamId, streamId); assert.equal(committed.revision, '0');
  await chmod(publicRoot, 0o700);
  await host.publishInitialAppRealtimeAdmission(programRoot, { operationId: initialOperation, verifyWritersStopped: stopped });
  const initial = JSON.parse(await readFile(admissionFile, 'utf8'));
  assert.equal(initial.operationId, initialOperation); assert.equal(initial.scopes[0].streamId, committed.streamId); assert.ok(stops >= 4);
  assert.ok(!JSON.stringify(initial).includes(server.password));
  await host.publishInitialAppRealtimeAdmission(programRoot, { operationId: initialOperation, verifyWritersStopped: stopped });
  assert.deepEqual(JSON.parse(await readFile(admissionFile, 'utf8')), initial);
  assert.equal((await use(async client => (await client.query('SELECT count(*)::int AS count FROM stueberl."StueberlRealtimeRestoreReceipt"')).rows[0])).count, 1);
  // Merely constructing another runtime is an ordinary restart and rotates nothing.
  await createHostRestoreRuntime(context);
  assert.equal((await use(async client => (await client.query('SELECT "streamId"::text FROM stueberl."StueberlRealtimeState"')).rows[0])).streamId, committed.streamId);
  await use(client => client.query('UPDATE stueberl."StueberlRealtimeState" SET revision=9'));
  const authority = await readRestoreMaintenanceProfile(context), backupId = 'backup-app-admission-' + randomUUID();
  await writeFile(path.join(storage, 'system', 'backup-request.json'), JSON.stringify({ schemaVersion: 1, backupId, profileSha256: authority.profileSha256, status: 'pending-backup', requestedAt: new Date().toISOString() }), { mode: 0o600 });
  assert.equal((await executeHostBackup(context, { verifyWritersStopped: stopped })).processed, true);
  await use(client => client.query('UPDATE stueberl."StueberlRealtimeState" SET revision=12'));
  await writeFile(path.join(storage, 'system', 'restore-request.json'), JSON.stringify({ schemaVersion: 1, backupId, backupPath: path.join(backups, backupId), status: 'pending-restart', requestedAt: new Date().toISOString() }), { mode: 0o600 });
  await assert.rejects(host.publishInitialAppRealtimeAdmission(programRoot, { operationId: randomUUID(), verifyWritersStopped: stopped }), /INITIAL_RESTORE_OR_BACKUP_PENDING/);
  await host.restore({ verifyWritersStopped: stopped }); await host.publishLaunch(programRoot);
  const restored = JSON.parse(await readFile(admissionFile, 'utf8'));
  assert.equal(restored.operation, 'restore'); assert.notEqual(restored.operationId, initialOperation);
  assert.notEqual(restored.scopes[0].streamId, initial.scopes[0].streamId); assert.equal(restored.scopes[0].revision, '0');
  assert.notEqual(restored.scopes[0].databaseOid, initial.scopes[0].databaseOid);
  await host.publishLaunch(programRoot); assert.deepEqual(JSON.parse(await readFile(admissionFile, 'utf8')), restored);
  const reboundOperation = randomUUID();
  await writeFile(path.join(programRoot, 'CORE-INTEGRITY.json'), 'test-only-new-host-program');
  let interrupt: string | null = null;
  const reboundHost = await createHostRestoreRuntime(context, { afterAppRealtimeCheckpoint: async phase => { if (phase === interrupt) { interrupt = null; throw Error('CRASH_' + phase); } } });
  for (const phase of ['published', 'history-sealed', 'claim-retired', 'restore-retired']) {
    interrupt = phase;
    await assert.rejects(reboundHost.publishInitialAppRealtimeAdmission(programRoot, { operationId: reboundOperation, verifyWritersStopped: stopped }), new RegExp('CRASH_' + phase));
  }
  await reboundHost.publishInitialAppRealtimeAdmission(programRoot, { operationId: reboundOperation, verifyWritersStopped: stopped });
  const rebound = JSON.parse(await readFile(admissionFile, 'utf8'));
  assert.equal(rebound.operationId, reboundOperation); assert.notEqual(rebound.scopes[0].streamId, restored.scopes[0].streamId);
  const live = await use(async client => (await client.query('SELECT "streamId"::text,revision::text FROM stueberl."StueberlRealtimeState"')).rows[0]);
  assert.deepEqual(live, { streamId: rebound.scopes[0].streamId, revision: '0' });
  assert.equal((await reboundHost.publishLaunch(programRoot)).required, false);
  assert.equal(await reboundHost.pending(), null);
  const retired = JSON.parse(await readFile(path.join(controlRoot, 'history', `app-realtime-${reboundOperation}.json`), 'utf8'));
  assert.equal(retired.restore.value.plan.opId, restored.operationId); assert.equal(retired.claim.value.opId, restored.operationId);
  const gate = JSON.parse(await readFile(gateFile, 'utf8'));
  assert.equal(gate.phase, 'completed'); assert.equal(gate.opId, restored.operationId);
  assert.ok(gate.allowedProgramSha256.includes(hash('test-only-host-program')));
  assert.ok(gate.allowedProgramSha256.includes(hash('test-only-new-host-program')));
  // The actual ordinary boot reader keeps the old restore gate and accepts
  // the explicitly inspected new Core program after the historical pointers
  // were retired. No new generation is created by a relaunch.
  const runInstall = path.join(area, 'boot-check'); await mkdir(path.join(runInstall, 'state'), { recursive: true });
  await writeFile(path.join(runInstall, 'state', 'restore-launch.json'), JSON.stringify(gate));
  const backendRoot = path.join(programRoot, 'apps/backend'); await mkdir(backendRoot, { recursive: true });
  assert.equal(inspectRestoreBootStateSync({ backendRoot, currentDirectory: backendRoot, environment: { BONNI_PRODUCT_ROOT: programRoot, BONNI_RUN_INSTALL_ROOT: runInstall, BONNI_STORAGE_ROOT: storage } }).handoffRequired, false);
  assert.deepEqual(JSON.parse(await readFile(admissionFile, 'utf8')), rebound);
  if (replicated) {
    const reserve = await use(async client => (await client.query('SELECT "streamId"::text,revision::text FROM stueberl."StueberlRealtimeState"')).rows[0], reserveDatabase);
    assert.deepEqual(reserve, live);
    const receipts = async (db: string) => use(async client => (await client.query('SELECT "operationId"::text,"targetStreamId"::text,"targetDatabaseOid"::text FROM stueberl."StueberlRealtimeRestoreReceipt" ORDER BY "operationId"')).rows, db);
    assert.deepEqual(await receipts(reserveDatabase), await receipts(database));
    const routingFile = path.join(runtime, 'system/database-routing.json');
    const routing = JSON.parse(await readFile(routingFile, 'utf8'));
    await writeFile(routingFile, JSON.stringify({ ...routing, lastFullSync: new Date().toISOString() }), { mode: 0o600 });
    await assert.rejects(reboundHost.publishInitialAppRealtimeAdmission(programRoot, { operationId: randomUUID(), verifyWritersStopped: stopped }), /ROUTING_CHANGED/);
    const freshHost = await createHostRestoreRuntime(context), routingOperation = randomUUID();
    await freshHost.publishInitialAppRealtimeAdmission(programRoot, { operationId: routingOperation, verifyWritersStopped: stopped });
    const synchronized = JSON.parse(await readFile(admissionFile, 'utf8'));
    assert.equal(synchronized.operationId, routingOperation); assert.notEqual(synchronized.scopes[0].streamId, rebound.scopes[0].streamId);
    assert.notDeepEqual(synchronized.routingHashes, rebound.routingHashes);
    assert.equal((await freshHost.publishLaunch(programRoot)).required, false); assert.equal(await freshHost.pending(), null);
  }
});
