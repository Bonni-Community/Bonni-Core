import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

export const APP_REALTIME_ADMISSION_SCHEMA = 'bonni.app-realtime-admission/v1';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, HASH = /^[a-f0-9]{64}$/;
const integer = value => /^(0|[1-9][0-9]{0,18})$/.test(String(value)) && BigInt(value) <= 9223372036854775807n;
const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 503 }); };
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object'
  ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const inside = (a, b) => { const r = path.relative(b, a); return r === '' || r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r); };

export function appRealtimeAdmissionPath(context) {
  if (!path.isAbsolute(context.gateFile || '')) fail('APP_REALTIME_PUBLIC_GATE_REQUIRED');
  return path.join(path.dirname(context.gateFile), 'app-realtime-admission.json');
}
function exactBinding(authority, canonicalKey, physical, streamId, revision) {
  const configured = authority.profile.targets.find(target => target.key === canonicalKey);
  if (!configured || configured.database !== physical.database || !/^[1-9][0-9]{0,19}$/.test(String(physical.clusterId)) || !integer(physical.databaseOid)
    || BigInt(physical.databaseOid) === 0n || !UUID.test(streamId || '') || !integer(revision)) fail('APP_REALTIME_PHYSICAL_BINDING_INVALID');
  const maintenance = authority.maintenanceProfiles[configured.clusterKey || 'default'];
  if (!maintenance) fail('APP_REALTIME_PHYSICAL_BINDING_INVALID');
  const endpoint = new URL(maintenance.maintenanceUrl);
  const bindings = configured.bindings.filter(binding => binding.domain === 'stueberl' && binding.schema === 'stueberl' && binding.role === 'stueberl_user');
  if (!bindings.length || bindings.some(binding => !['normal', 'redundant', 'local'].includes(binding.target))) fail('APP_REALTIME_PROFILE_BINDING_REQUIRED');
  return bindings.map(binding => ({ moduleKey: 'app.stueberlapp', scope: 'stueberl.bar.open-tabs', streamId, revision: String(revision),
    clusterId: String(physical.clusterId), databaseOid: String(physical.databaseOid), databaseName: configured.database,
    canonicalKey, target: binding.target,
    endpointSha256: hash(JSON.stringify({ host: endpoint.hostname.toLowerCase(), port: Number(endpoint.port || 5432), database: configured.database, role: binding.role })) }));
}
function record(authority, operation, operationId, planHash, scopes, programSha256, allowedProgramSha256) {
  if (!UUID.test(operationId || '') || !HASH.test(planHash || '') || !HASH.test(authority.profileSha256 || '') || !HASH.test(programSha256 || '')
    || !Array.isArray(allowedProgramSha256) || allowedProgramSha256.length < 1 || allowedProgramSha256.length > 16
    || allowedProgramSha256.some(value => !HASH.test(value)) || !allowedProgramSha256.includes(programSha256)) fail('APP_REALTIME_ADMISSION_INVALID');
  const keys = scopes.map(scope => scope.moduleKey + ':' + scope.scope + ':' + scope.target);
  if (new Set(keys).size !== keys.length) fail('APP_REALTIME_SCOPE_DUPLICATE');
  return { schema: APP_REALTIME_ADMISSION_SCHEMA, operation, operationId, planHash, profileSha256: authority.profileSha256,
    routingHashes: authority.routingHashes, programSha256, allowedProgramSha256, scopes };
}
/** Receives actual driver/participant verification, never HTTP request data. */
export function buildRestoreAppRealtimeAdmission({ authority, plan, proof, cohorts, programSha256, allowedProgramSha256 }) {
  if (proof?.verified !== true || cohorts?.verified !== true || proof.planHash !== plan.planHash || cohorts.planHash !== plan.planHash
    || cohorts.protocol !== 'bonni.restore-app-participants/v1' || !Array.isArray(cohorts.scopes)
    || !Array.isArray(plan.appParticipants) || cohorts.scopes.length !== plan.appParticipants.length) fail('APP_REALTIME_RESTORE_PROOF_REQUIRED');
  const scopes = cohorts.scopes.flatMap(scope => {
    const planned = plan.appParticipants.find(item => item.canonicalKey === scope.canonicalKey && item.scope === scope.scope);
    const target = plan.targets.find(item => item.key === scope.canonicalKey);
    if (!planned || !target || scope.moduleKey !== 'app.stueberlapp' || scope.scope !== 'stueberl.bar.open-tabs'
      || planned.targetStreamId !== scope.targetStreamId || scope.receipt?.operationId !== plan.opId
      || scope.receipt.planSha256 !== plan.planHash || scope.receipt.targetStreamId !== scope.targetStreamId
      || String(scope.receipt.targetDatabaseOid) !== String(scope.canonicalTargetDatabaseOid)
      || String(scope.receipt.targetRevision) !== '0') fail('APP_REALTIME_RESTORE_SCOPE_MISMATCH');
    return exactBinding(authority, scope.canonicalKey, { database: target.database, clusterId: target.clusterId, databaseOid: scope.canonicalTargetDatabaseOid }, scope.targetStreamId, '0');
  });
  return record(authority, 'restore', plan.opId, plan.planHash, scopes, programSha256, allowedProgramSha256);
}
async function safeRecord(file, optional = false, privateFile = false) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => { if (optional && error.code === 'ENOENT') return null; throw error; });
  if (!fd) return null;
  try {
    const before = await fd.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size < 2 || before.size > 65536 || before.mode & (privateFile ? 0o077 : 0o022)
      || process.getuid && before.uid !== process.getuid() && before.uid !== 0) fail('APP_REALTIME_ADMISSION_FILE_UNSAFE');
    const bytes = await fd.readFile(); const after = await fd.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) fail('APP_REALTIME_ADMISSION_FILE_CHANGED');
    return JSON.parse(bytes.toString('utf8'));
  } finally { await fd.close(); }
}
async function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const fd = await fs.open(directory, 'r'); try { await fd.sync(); } finally { await fd.close(); }
}
async function exclusive(file, value) {
  const fd = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await fd.writeFile(JSON.stringify(value, null, 2) + '\n'); await fd.sync(); } finally { await fd.close(); }
  await syncDirectory(path.dirname(file));
}
export async function publishAppRealtimeAdmission(context, authority, value) {
  const file = appRealtimeAdmissionPath(context), directory = path.dirname(file);
  for (const root of [...Object.values(authority.roots), authority.backupRoot]) if (inside(file, root)) fail('APP_REALTIME_ADMISSION_RESTORABLE_ROOT');
  await fs.mkdir(directory, { recursive: true, mode: 0o755 });
  const parent = await fs.lstat(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.mode & 0o022 || await fs.realpath(directory) !== path.resolve(directory)
    || process.getuid && parent.uid !== process.getuid() && parent.uid !== 0) fail('APP_REALTIME_ADMISSION_PARENT_UNSAFE');
  await safeRecord(file, true);
  const bytes = JSON.stringify(value, null, 2) + '\n'; if (Buffer.byteLength(bytes) > 65536) fail('APP_REALTIME_ADMISSION_TOO_LARGE');
  const temporary = file + '.' + randomUUID() + '.tmp', fd = await fs.open(temporary, 'wx', 0o644);
  try { await fd.writeFile(bytes); await fd.sync(); } finally { await fd.close(); }
  await fs.rename(temporary, file); await syncDirectory(directory);
  return { published: true, file };
}

/** Internal maintenance reader, called while the host owns its writer fence. */
export async function readInitialAppRealtimeScope(authority, canonicalKey, target, { allowRestoreHistory = false } = {}) {
  const configured = authority.profile.targets.find(item => item.key === canonicalKey);
  if (!target || !configured) fail('APP_REALTIME_PHYSICAL_BINDING_INVALID');
  const base = new URL(authority.maintenanceProfiles[configured.clusterKey || 'default'].maintenanceUrl); base.pathname = '/' + encodeURIComponent(target.database); base.searchParams.delete('schema');
  const client = new pg.Client({ connectionString: base.href, connectionTimeoutMillis: 3000, statement_timeout: 10000, application_name: 'bonni-app-realtime-initial-admission' });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const physical = (await client.query(`SELECT current_database() AS database,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
      (SELECT system_identifier::text FROM pg_control_system()) AS cluster,
      EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid()) AS other_sessions,
      pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='stueberl."StueberlRealtimeState"'::regclass)) AS owner`)).rows[0];
    if (physical.database !== target.database || physical.oid !== String(target.originalOid) || physical.cluster !== target.clusterId
      || physical.other_sessions || physical.owner !== 'stueberl_owner') fail('APP_REALTIME_INITIAL_DATABASE_NOT_QUIESCENT');
    const history = (await client.query('SELECT count(*)::int AS count FROM stueberl."StueberlRealtimeRestoreReceipt"')).rows[0];
    if (history.count && !allowRestoreHistory) fail('APP_REALTIME_INITIAL_RESTORE_HISTORY_PRESENT');
    const rows = (await client.query('SELECT "streamId"::text,revision::text FROM stueberl."StueberlRealtimeState" WHERE scope=$1 LIMIT 2', ['stueberl.bar.open-tabs'])).rows;
    if (rows.length !== 1) fail('APP_REALTIME_INITIAL_STATE_REQUIRED');
    const result = exactBinding(authority, canonicalKey, { database: target.database, clusterId: target.clusterId, databaseOid: target.originalOid }, rows[0].streamId, rows[0].revision);
    await client.query('COMMIT'); return result;
  } finally { await client.end(); }
}

async function owningSql(entry) {
  if (!path.isAbsolute(entry.sqlPath || '') || !HASH.test(entry.sqlSha256 || '')) fail('APP_REALTIME_OWNING_SQL_REQUIRED');
  const fd = await fs.open(entry.sqlPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await fd.stat();
    if (!before.isFile() || before.nlink !== 1 || before.mode & 0o022 || before.size > 1048576) fail('APP_REALTIME_OWNING_SQL_UNSAFE');
    const bytes = await fd.readFile(), after = await fd.stat();
    if (hash(bytes) !== entry.sqlSha256 || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) fail('APP_REALTIME_OWNING_SQL_CHANGED');
    const { unwrapRestoreAppSql } = await import('./restore-app-participants.mjs');
    return unwrapRestoreAppSql(bytes.toString('utf8'));
  } finally { await fd.close(); }
}
function maintenanceUrl(authority, target) {
  const profile = authority.maintenanceProfiles[target.clusterKey || 'default'];
  if (!profile) fail('APP_REALTIME_PHYSICAL_BINDING_INVALID');
  const base = new URL(profile.maintenanceUrl); base.pathname = '/' + encodeURIComponent(target.database); base.searchParams.delete('schema'); return base.href;
}
async function installAndRotate(authority, target, sql, intent, planHash) {
  const client = new pg.Client({ connectionString: maintenanceUrl(authority, target), connectionTimeoutMillis: 3000, statement_timeout: 10000 });
  await client.connect();
  try {
    await client.query('BEGIN'); await client.query("SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='5s'");
    const busy = (await client.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid()) AS present')).rows[0].present;
    if (busy) fail('APP_REALTIME_INITIAL_DATABASE_NOT_QUIESCENT');
    await client.query(sql);
    const mirror = await import('../../dist/core/database/mirror-journal.js');
    await mirror.installMirrorJournal(client, 'stueberl', 'stueberl_owner', 'stueberl_user', { transaction: 'existing' });
    if (intent) {
      await client.query('SET LOCAL ROLE stueberl_owner');
      const actual = (await client.query('SELECT * FROM stueberl.complete_open_tabs_restore_v1($1::uuid,$2::text,$3::uuid,$4::bigint,$5::uuid,$6::bigint)',
        [intent.operationId, planHash, intent.sourceStreamId, intent.sourceRevision, intent.targetStreamId, String(target.originalOid)])).rows[0];
      if (!actual || actual.targetStreamId !== intent.targetStreamId || String(actual.targetDatabaseOid) !== String(target.originalOid)) fail('APP_REALTIME_ROTATION_RECEIPT_INVALID');
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
  finally { await client.end(); }
}
async function mirrorGeneration(authority, source, replicas, targetStreamId) {
  const mirror = await import('../../dist/core/database/mirror-journal.js');
  const pools = [];
  // Authenticate using maintenance, then run the ordinary row-image replay as
  // the existing narrow App role. No new runtime or reserve-writer rights.
  const pool = target => { const result = new pg.Pool({ connectionString: maintenanceUrl(authority, target), options: '-c role=stueberl_user', max: 2, connectionTimeoutMillis: 3000, statement_timeout: 10000 }); pools.push(result); return result; };
  const primary = pool(source);
  try {
    for (const target of replicas) {
      const replica = pool(target);
      if ((await replica.query('SELECT count(*)::int AS count FROM stueberl_mirror.batch')).rows[0].count) fail('APP_REALTIME_REPLICA_WRITER_PRESENT');
      let result;
      for (let page = 0; page < 1000; page++) { result = await mirror.drainMirrorJournal(primary, replica, 'stueberl', 100); if (result.error) throw Object.assign(new Error('APP_REALTIME_MIRROR_REPLAY_FAILED'), { code: 'APP_REALTIME_MIRROR_REPLAY_FAILED', mirrorCode: result.error, databaseCode: result.databaseCode }); if (result.pending === 0) break; if (result.applied === 0) fail('APP_REALTIME_MIRROR_REPLAY_BUSY'); }
      if (result?.pending !== 0) fail('APP_REALTIME_MIRROR_REPLAY_INCOMPLETE');
      const current = (await replica.query('SELECT "streamId"::text FROM stueberl."StueberlRealtimeState" WHERE scope=$1', ['stueberl.bar.open-tabs'])).rows[0];
      if (current?.streamId !== targetStreamId) fail('APP_REALTIME_REPLICA_GENERATION_MISMATCH');
    }
  } finally { await Promise.allSettled(pools.map(value => value.end())); }
}

/** Explicit stopped-writer baseline/re-admission. A new operation rotates the
 * App generation atomically with its owning maintenance receipt; never startup. */
export async function prepareInitialAppRealtimeAdmission({ context, authority, participants, operationId, programSha256, verifyWritersStopped }) {
  if (!UUID.test(operationId || '') || typeof verifyWritersStopped !== 'function') fail('APP_REALTIME_INITIAL_AUTHORITY_REQUIRED');
  const stopped = async plan => { if (await verifyWritersStopped(plan) !== undefined) fail('APP_REALTIME_INITIAL_AUTHORITY_REQUIRED'); };
  await stopped();
  const { createPostgresCohortBackupDriver } = await import('./postgres-cohort-driver.mjs');
  const driver = createPostgresCohortBackupDriver({ maintenanceProfiles: authority.maintenanceProfiles });
  const targets = await driver.inspect(authority.profile.targets.map(({ key, database, domains, clusterKey = 'default' }) => ({ key, database, domains, clusterKey })));
  const plan = { opId: operationId, profileHash: authority.profileSha256, targets }, release = await driver.acquire(plan);
  try {
    const declared = participants.preparePlan(operationId, targets), scopes = [];
    for (const entry of declared) {
      await stopped(plan);
      const target = targets.find(item => item.key === entry.canonicalKey);
      scopes.push(...await readInitialAppRealtimeScope(authority, entry.canonicalKey, target, { allowRestoreHistory: true }));
    }
    if (!scopes.length) fail('APP_REALTIME_INITIAL_SCOPE_REQUIRED');
    await stopped(plan);
    const directory = path.join(context.controlRoot, 'app-realtime-intents'); await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const state = await fs.lstat(directory);
    if (!state.isDirectory() || state.isSymbolicLink() || state.mode & 0o077 || await fs.realpath(directory) !== path.resolve(directory)
      || process.getuid && state.uid !== process.getuid() && state.uid !== 0) fail('APP_REALTIME_INITIAL_CONTROL_UNSAFE');
    const rotations = declared.map(entry => {
      const source = scopes.find(scope => scope.canonicalKey === entry.canonicalKey);
      return { canonicalKey: entry.canonicalKey, sourceStreamId: source.streamId, sourceRevision: source.revision, targetStreamId: randomUUID() };
    });
    const intent = { schema: 'bonni.app-realtime-initial-intent/v1', operationId, profileSha256: authority.profileSha256, routingHashes: authority.routingHashes, scopes, rotations };
    const intentFile = path.join(directory, operationId + '.json');
    let existing = await safeRecord(intentFile, true, true);
    if (!existing) { try { await exclusive(intentFile, intent); } catch (error) { if (error.code !== 'EEXIST') throw error; } existing = await safeRecord(intentFile, false, true); }
    if (existing.schema !== intent.schema || existing.operationId !== operationId || existing.profileSha256 !== authority.profileSha256
      || canonical(existing.routingHashes) !== canonical(authority.routingHashes) || !Array.isArray(existing.scopes) || !Array.isArray(existing.rotations)
      || existing.scopes.length !== scopes.length || existing.rotations.length !== declared.length) fail('APP_REALTIME_INITIAL_INTENT_CHANGED');
    for (const scope of scopes) {
      const saved = existing.scopes.find(value => value.canonicalKey === scope.canonicalKey && value.target === scope.target);
      const rotation = existing.rotations.find(value => value.canonicalKey === scope.canonicalKey);
      if (!saved || !rotation || !UUID.test(rotation.targetStreamId || '') || rotation.sourceStreamId !== saved.streamId || rotation.sourceRevision !== saved.revision
        || canonical({ ...scope, streamId: saved.streamId, revision: saved.revision }) !== canonical(saved)
        || !(scope.streamId === saved.streamId && scope.revision === saved.revision || scope.streamId === rotation.targetStreamId)) fail('APP_REALTIME_INITIAL_INTENT_CHANGED');
    }
    const planHash = hash(canonical(existing));
    for (const entry of declared) {
      await stopped(plan);
      const owned = authority.profile.appParticipants.find(value => value.canonicalKey === entry.canonicalKey);
      if (!owned) fail('APP_REALTIME_OWNING_SQL_REQUIRED');
      const sql = await owningSql(owned), target = targets.find(value => value.key === entry.canonicalKey);
      const replicas = entry.replicaKeys.map(key => targets.find(value => value.key === key));
      if (!target || replicas.some(value => !value)) fail('APP_REALTIME_PHYSICAL_BINDING_INVALID');
      for (const replica of replicas) { await stopped(plan); await installAndRotate(authority, replica, sql, null, planHash); }
      const rotation = existing.rotations.find(value => value.canonicalKey === entry.canonicalKey);
      await installAndRotate(authority, target, sql, { ...rotation, operationId }, planHash);
      await mirrorGeneration(authority, target, replicas, rotation.targetStreamId);
      const actual = await readInitialAppRealtimeScope(authority, entry.canonicalKey, target, { allowRestoreHistory: true });
      if (actual.some(value => value.streamId !== rotation.targetStreamId)) fail('APP_REALTIME_ROTATION_RECEIPT_INVALID');
    }
    await stopped(plan);
    const published = existing.scopes.map(scope => ({ ...scope, streamId: existing.rotations.find(value => value.canonicalKey === scope.canonicalKey).targetStreamId, revision: '0' }));
    return record(authority, 'initial', operationId, planHash, published, programSha256, [programSha256]);
  } finally { await release(); }
}
