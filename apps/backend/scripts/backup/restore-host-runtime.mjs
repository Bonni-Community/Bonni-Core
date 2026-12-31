import { createHash, createDecipheriv, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { executeRestoreOperation, assertRestoreLaunchAllowed, restorePlanHash } from './restore-operation.mjs';
import { createRestoreFilesPort } from './restore-files.mjs';
import { assertNativeCaptureOperationSafe } from './native-capture-operation-gate.mjs';
import { findBackupLocation, resolveBackupFolder } from './backup-paths.mjs';
import { buildRestoreAppRealtimeAdmission, publishAppRealtimeAdmission, prepareInitialAppRealtimeAdmission } from './app-realtime-admission.mjs';
import {resolveRestoreLayout} from './core-x-restore-layout.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const sha = /^[a-f0-9]{64}$/u;
const keyPattern = /^[a-z][a-z0-9_-]{0,62}$/u;
const identifier = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/u;
const domainPattern = /^[a-z][a-z0-9_]{0,40}$/u;
function fail(code) { throw Object.assign(new Error(code), { code, statusCode: 503 }); }
function inside(candidate, parent) { const relative = path.relative(parent, candidate); return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)); }
function absoluteRoot(value) { if (typeof value !== 'string' || !path.isAbsolute(value) || path.resolve(value) === path.parse(value).root) fail('RESTORE_PROFILE_ROOT_INVALID'); return path.resolve(value); }
function canonical(value) { if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'; if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'; return JSON.stringify(value); }
function maintenanceProfiles(profile) {
  const profiles = profile.maintenanceProfiles || { default: { maintenanceUrl: profile.maintenanceUrl, tools: profile.tools } };
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles) || !Object.keys(profiles).length || Object.keys(profiles).length > 32) fail('RESTORE_MAINTENANCE_PROFILES_INVALID');
  for (const [key, value] of Object.entries(profiles)) {
    if (!keyPattern.test(key) || !value || typeof value !== 'object' || !value.tools || !path.isAbsolute(value.tools.psql || '')
      || !path.isAbsolute(value.tools.pgRestore || '') || !path.isAbsolute(value.tools.pgDump || '')) fail('RESTORE_MAINTENANCE_PROFILES_INVALID');
    connectionIdentity(value.maintenanceUrl, false);
  }
  return profiles;
}
async function backupRootBinding(root) { const state = await fs.stat(root, { bigint: true }); if (!state.isDirectory()) fail('RESTORE_BACKUP_ROOT_UNSAFE'); return hash(state.dev.toString() + ':' + state.ino.toString()); }

export function localRestorePaths({ productRoot, runInstallRoot = path.join(productRoot, 'RUN_INSTALL') }) {
  const root = path.join(absoluteRoot(runInstallRoot), 'state', 'restore');
  return { profileFile: path.join(root, 'profile.json'), controlRoot: path.join(root, 'control') };
}

function dataRequestCandidates(context, name) {
  return [...new Set([context.requestRoot && path.join(absoluteRoot(context.requestRoot), name), path.join(context.storageRoot, 'system', name)].filter(Boolean))];
}
async function readDataRequest(context, name) {
  const found = [];
  for (const file of dataRequestCandidates(context, name)) {
    const parent = path.dirname(file), stat = await fs.lstat(parent).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!stat) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o022 || await fs.realpath(parent) !== path.resolve(parent)) fail('RESTORE_REQUEST_ROOT_UNSAFE');
    const record = await readJson(file, { optional: true, privateFile: true, privateOwnerUid: stat.uid });
    if (record) found.push({ file, ...record });
  }
  if (found.length > 1) fail('RESTORE_REQUEST_SOURCE_CONFLICT');
  return found[0] || null;
}
export async function hasHostRestoreWork(context) {
  const { controlRoot } = context;
  for (const file of [path.join(controlRoot, 'active-operation.json'), path.join(controlRoot, 'request.json'),
    path.join(controlRoot, 'next-request.json'), ...dataRequestCandidates(context, 'restore-request.json')]) {
    if (await fs.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) return true;
  }
  return false;
}
export async function hasHostBackupWork(context) {
  for (const file of [path.join(context.controlRoot, 'backup-operation.json'), ...dataRequestCandidates(context, 'backup-request.json')]) {
    if (await fs.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) return true;
  }
  return false;
}

export async function inspectHostRestoreCapability(context) {
  try {
    const authority = await readRestoreMaintenanceProfile(context);
    for (const profile of Object.values(authority.maintenanceProfiles)) for (const tool of Object.values(profile.tools)) await fs.access(tool, constants.X_OK);
    const { createPostgresCohortBackupDriver } = await import('./postgres-cohort-driver.mjs');
    const inspected = await createPostgresCohortBackupDriver({ maintenanceProfiles: authority.maintenanceProfiles })
      .inspect(authority.profile.targets.map(({ key, database, domains, clusterKey = 'default' }) => ({ key, database, domains, clusterKey })));
    verifyTargetDomainCoverage(inspected);
    return { protocol: 'bonni.restore-host/v1', ready: true, profileSha256: authority.profileSha256,
      physicalKeys: authority.profile.targets.map(target => target.key), backupRootSha256: await backupRootBinding(authority.backupRoot) };
  } catch { return { protocol: 'bonni.restore-host/v1', ready: false, profileSha256: null, physicalKeys: [] }; }
}

async function readJson(file, { optional = false, privateFile = false, privateOwnerUid = typeof process.getuid === 'function' ? process.getuid() : undefined, limit = 1024 * 1024 } = {}) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!fd) return null;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 2 || stat.size > limit
      || (privateFile && ((stat.mode & 0o077) !== 0 || (privateOwnerUid !== undefined && stat.uid !== privateOwnerUid && stat.uid !== 0)))) fail('RESTORE_PROFILE_FILE_UNSAFE');
    const bytes = Buffer.alloc(limit + 1); let length = 0;
    while (length < bytes.length) { const read = await fd.read(bytes, length, bytes.length - length, length); if (!read.bytesRead) break; length += read.bytesRead; }
    const after = await fd.stat();
    if (length !== stat.size || length > limit || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) fail('RESTORE_PROFILE_FILE_CHANGED');
    const raw = bytes.subarray(0, length); const value = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('RESTORE_PROFILE_INVALID');
    return { value, sha256: hash(raw), identity: { dev: stat.dev, ino: stat.ino } };
  } finally { await fd.close(); }
}
async function atomicJson(file, value, mode = 0o600) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: mode === 0o644 ? 0o755 : 0o700 });
  const temporary = file + '.' + randomUUID() + '.tmp', fd = await fs.open(temporary, 'wx', mode);
  try { await fd.writeFile(JSON.stringify(value, null, 2) + '\n'); await fd.sync(); } finally { await fd.close(); }
  await fs.rename(temporary, file); if (process.platform !== 'win32') { const directory = await fs.open(path.dirname(file), 'r'); try { await directory.sync(); } finally { await directory.close(); } }
}
async function durableUnlink(file) {
  await fs.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (process.platform !== 'win32') { const directory = await fs.open(path.dirname(file), 'r'); try { await directory.sync(); } finally { await directory.close(); } }
}
async function immutableJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const parent = await fs.lstat(path.dirname(file));
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.mode & 0o077 || await fs.realpath(path.dirname(file)) !== path.resolve(path.dirname(file))
    || process.getuid && parent.uid !== process.getuid() && parent.uid !== 0) fail('APP_REALTIME_COMPLETION_HISTORY_UNSAFE');
  const previous = await readJson(file, { optional: true, privateFile: true, limit: 32 * 1024 * 1024 });
  if (previous) { if (canonical(previous.value) !== canonical(value)) fail('APP_REALTIME_COMPLETION_HISTORY_CONFLICT'); return previous; }
  const fd = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await fd.writeFile(JSON.stringify(value, null, 2) + '\n'); await fd.sync(); } finally { await fd.close(); }
  if (process.platform !== 'win32') { const directory = await fs.open(path.dirname(file), 'r'); try { await directory.sync(); } finally { await directory.close(); } }
  return readJson(file, { privateFile: true, limit: 32 * 1024 * 1024 });
}
async function fileDigest(file) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const stat = await fd.stat(); if (!stat.isFile() || stat.nlink !== 1) fail('RESTORE_SOURCE_FILE_UNSAFE');
    const digest = createHash('sha256'); for await (const chunk of fd.createReadStream()) digest.update(chunk); return { sizeBytes: stat.size, sha256: digest.digest('hex') };
  } finally { await fd.close().catch(() => undefined); }
}
async function copySnapshotTree(source, target, exclusions, privateProfileIdentity) {
  const resolved = path.resolve(source);
  if (exclusions.some(root => inside(resolved, root))) return;
  const stat = await fs.lstat(resolved);
  if (privateProfileIdentity && stat.dev === privateProfileIdentity.dev && stat.ino === privateProfileIdentity.ino) fail('RESTORE_PRIVATE_PROFILE_SNAPSHOT_ALIAS');
  if (stat.isSymbolicLink()) fail('RESTORE_SNAPSHOT_SOURCE_UNSAFE');
  if (stat.isDirectory()) { await fs.mkdir(target, { recursive: true, mode: 0o700 }); for (const entry of await fs.readdir(source)) await copySnapshotTree(path.join(source, entry), path.join(target, entry), exclusions, privateProfileIdentity); }
  else if (stat.isFile() && stat.nlink === 1) { await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 }); await fs.copyFile(source, target); const fd = await fs.open(target, 'r'); try { await fd.sync(); } finally { await fd.close(); } }
  else fail('RESTORE_SNAPSHOT_SOURCE_UNSAFE');
}
async function inventorySnapshot(root, current = root) {
  const result = [];
  for (const entry of await fs.readdir(current, { withFileTypes: true })) {
    const file = path.join(current, entry.name);
    if (entry.isDirectory()) result.push(...await inventorySnapshot(root, file));
    else if (entry.isFile()) result.push({ path: path.relative(root, file).split(path.sep).join('/'), ...await fileDigest(file) });
    else fail('RESTORE_SNAPSHOT_SOURCE_UNSAFE');
  }
  return result.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

/** Read-only group publication of an already sealed, maintenance-owned archive. */
export async function publishBackupArchiveReadAccess({ backupRoot, archiveRoot, runtimeGid }) {
  if (runtimeGid === undefined) return { published: false };
  if (!Number.isSafeInteger(runtimeGid) || runtimeGid < 0 || runtimeGid > 4_294_967_294) fail('RESTORE_PROFILE_RUNTIME_OWNER_INVALID');
  const base = absoluteRoot(backupRoot), archive = absoluteRoot(archiveRoot), uid = process.getuid?.();
  if (base === archive || !inside(archive, base)) fail('RESTORE_BACKUP_ACCESS_ROOT_INVALID');
  async function checked(file) {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)
      || uid !== undefined && stat.uid !== uid || await fs.realpath(file) !== path.resolve(file)) fail('RESTORE_BACKUP_ACCESS_UNSAFE');
    return stat;
  }
  const parents = []; let parent = path.dirname(archive);
  for (;;) { if (!(await checked(parent)).isDirectory()) fail('RESTORE_BACKUP_ACCESS_UNSAFE'); parents.push(parent); if (parent === base) break; parent = path.dirname(parent); }
  async function apply(file, stat) {
    const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const current = await fd.stat(), mode = stat.isDirectory() ? 0o750 : 0o640;
      if (current.dev !== stat.dev || current.ino !== stat.ino) fail('RESTORE_BACKUP_ACCESS_CHANGED');
      if (current.gid !== runtimeGid) await fd.chown(current.uid, runtimeGid);
      await fd.chmod(mode); await fd.sync(); const after = await fd.stat();
      if (after.uid !== stat.uid || after.gid !== runtimeGid || (after.mode & 0o777) !== mode) fail('RESTORE_BACKUP_ACCESS_CHANGED');
    } finally { await fd.close(); }
  }
  async function walk(file) { const stat = await checked(file); if (stat.isDirectory()) for (const name of await fs.readdir(file)) await walk(path.join(file, name)); await apply(file, stat); }
  await walk(archive);
  for (const directory of parents) await apply(directory, await checked(directory));
  return { published: true };
}

/** Host-only capture. Sources remain DB-fenced until all full dumps and files
 * are flushed and their common manifest has been sealed. */
export async function captureFullDatabaseBackup({ authority, backupId, backupDirectory = '', sourcePlan, sourceTargets, driver, verifyWritersStopped, reason = 'manual-full-cohort', previous }) {
  const folder = await resolveBackupFolder(authority.backupRoot, backupDirectory, { create: true });
  const destination = path.join(folder.absolutePath, backupId);
  if (!/^backup-[a-zA-Z0-9._-]{4,120}$/u.test(backupId)) fail('RESTORE_BACKUP_ID_INVALID');
  const capture = { opId: sourcePlan.opId, planHash: sourcePlan.planHash || restorePlanHash(sourcePlan), profileSha256: authority.profileSha256 };
  const sealed = await readJson(path.join(destination, 'manifest.json'), { optional: true, limit: 128 * 1024 * 1024 });
  if (previous || sealed) {
    const manifest = await readJson(path.join(destination, 'manifest.json'), { limit: 128 * 1024 * 1024 });
    if (canonical(manifest.value.capture) !== canonical(capture) || previous && (previous.manifestHash !== manifest.sha256
      || previous.verified !== true || previous.profileSha256 !== authority.profileSha256)) fail('RESTORE_SAFETY_BACKUP_INVALID');
    verifyLegacyCoreDump(manifest.value, authority.profile);
    for (const entry of manifest.value.files) { const proof = await fileDigest(path.join(destination, entry.path)); if (proof.sha256 !== entry.sha256 || proof.sizeBytes !== entry.sizeBytes) fail('RESTORE_SAFETY_BACKUP_INVALID'); }
    await publishBackupArchiveReadAccess({ backupRoot: authority.backupRoot, archiveRoot: destination, runtimeGid: authority.profile.runtimeGid });
    return previous || { verified: true, ...capture, backupId, manifestHash: manifest.sha256,
      receipts: await Promise.all(sourceTargets.map(target => readJson(path.join(destination, `database/physical/${target.key}.dump.receipt.json`)).then(record => record.value))) };
  }
  await verifyWritersStopped(sourcePlan);
  const draftFile = path.join(destination, 'capture-intent.json');
  const draft = await readJson(draftFile, { optional: true, privateFile: true });
  if (draft) { if (canonical(draft.value) !== canonical(capture)) fail('RESTORE_BACKUP_CAPTURE_CONFLICT'); }
  else { await fs.mkdir(destination, { mode: 0o700 }); await atomicJson(draftFile, capture); }
  const physicalDatabases = [], receipts = [];
  for (const target of sourceTargets) {
    await verifyWritersStopped(sourcePlan);
    const relative = `database/physical/${target.key}.dump`, dump = path.join(destination, relative);
    await fs.mkdir(path.dirname(dump), { recursive: true, mode: 0o700 });
    receipts.push(await driver.snapshot(sourcePlan, target, dump));
    const proof = await fileDigest(dump), configured = authority.profile.targets.find(entry => entry.key === target.key);
    physicalDatabases.push({ key: target.key, clusterKey: configured.clusterKey || 'default', database: target.database, domains: configured.domains, bindings: configured.bindings,
      dumpPath: relative, dumpSha256: proof.sha256, dumpSizeBytes: proof.sizeBytes, sourceClusterId: target.clusterId, sourceDatabaseOid: target.originalOid });
  }
  const coreDump = physicalDatabases.find(target => target.bindings.some(binding => binding.domain === 'core' && binding.target === 'normal'));
  if (coreDump) {
    const legacy = path.join(destination, 'database', 'database.dump');
    await fs.copyFile(path.join(destination, coreDump.dumpPath), legacy);
    const fd = await fs.open(legacy, 'r'); try { await fd.sync(); } finally { await fd.close(); }
    const proof = await fileDigest(legacy);
    if (proof.sha256 !== coreDump.dumpSha256 || proof.sizeBytes !== coreDump.dumpSizeBytes) fail('RESTORE_LEGACY_CORE_DUMP_MISMATCH');
  }
  await verifyWritersStopped(sourcePlan);
  for (const [name, root] of Object.entries(authority.roots)) {
    const prefix = name === 'storageRoot' ? 'storage' : name === 'configurationRoot' ? 'configuration' : 'run-system';
    await copySnapshotTree(root, path.join(destination, prefix), [authority.backupRoot,
      ...(authority.snapshotExclusions || []),
      ...authority.protectedControlRoots,
      ...['backup-request.json', 'restore-request.json', 'restore-result.json'].map(file => path.join(authority.roots.storageRoot, 'system', file)),
      ...Object.values(authority.roots).filter(child => child !== root && inside(child, root))], authority.privateProfileIdentity);
  }
  const manifest = { schemaVersion: 1, id: backupId, status: 'completed', reason, coreVersion: authority.coreVersion, createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    ...(folder.relativePath ? { directory: folder.relativePath } : {}),
    components: [{ key: 'database', label: 'Vollständige Datenbankkohorte', status: 'completed', relativePath: 'database' },
      { key: 'configuration', label: 'Systemkonfiguration', status: 'completed', relativePath: 'configuration' },
      { key: 'storage', label: 'Persistente Dateien', status: 'completed', relativePath: 'storage' }],
    files: await inventorySnapshot(destination), capture, restoreTopology: { schemaVersion: 1, profileSha256: authority.profileSha256, physicalDatabases } };
  await atomicJson(path.join(destination, 'manifest.json'), manifest);
  const proof = await readJson(path.join(destination, 'manifest.json'), { limit: 128 * 1024 * 1024 });
  await publishBackupArchiveReadAccess({ backupRoot: authority.backupRoot, archiveRoot: destination, runtimeGid: authority.profile.runtimeGid });
  return { verified: true, ...capture, backupId, manifestHash: proof.sha256, receipts };
}

/** New full-cohort backup intent: source targets are inspected without any
 * invented restore dump hash. Only this port can reopen the fenced sources. */
export async function executeHostBackup(context, { verifyWritersStopped, driverFactory } = {}) {
  const authority = await readRestoreMaintenanceProfile(context), recordFile = path.join(context.controlRoot, 'backup-operation.json');
  assertNativeCaptureOperationSafe('host-full-backup', { storageRoot: authority.roots.storageRoot });
  const old = await readJson(recordFile, { optional: true, privateFile: true, limit: 8 * 1024 * 1024 });
  const proposed = await readDataRequest(context, 'backup-request.json');
  if (!old && !proposed) return { processed: false };
  const request = old?.value.request || proposed.value;
  const requestFile = old?.value.requestFile || proposed?.file || dataRequestCandidates(context, 'backup-request.json')[0];
  if (!dataRequestCandidates(context, 'backup-request.json').includes(requestFile)) fail('RESTORE_REQUEST_SOURCE_INVALID');
  if (request.schemaVersion !== 1 || request.status !== 'pending-backup' || !/^backup-[a-zA-Z0-9._-]{4,120}$/u.test(request.backupId)
    || request.profileSha256 !== authority.profileSha256 || (request.directory !== undefined && typeof request.directory !== 'string')) fail('RESTORE_BACKUP_REQUEST_INVALID');
  const { createPostgresCohortBackupDriver } = driverFactory ? { createPostgresCohortBackupDriver: driverFactory } : await import('./postgres-cohort-driver.mjs');
  const driver = createPostgresCohortBackupDriver({ maintenanceProfiles: authority.maintenanceProfiles });
  const plan = old?.value.plan || { opId: randomUUID(), profileHash: authority.profileSha256,
    protectedControlRoots: authority.protectedControlRoots,
    targets: await driver.inspect(authority.profile.targets.map(({ key, database, domains, clusterKey = 'default' }) => ({ key, database, domains, clusterKey }))) };
  verifyTargetDomainCoverage(plan.targets);
  if (plan.profileHash !== authority.profileSha256) fail('RESTORE_PROFILE_CHANGED');
  if (canonical(plan.protectedControlRoots) !== canonical(authority.protectedControlRoots)) fail('RESTORE_RUNTIME_CONTROL_CHANGED');
  const planHash = restorePlanHash(plan);
  let state = old?.value || { schemaVersion: 1, phase: 'prepared', request, requestFile, plan, planHash };
  if (!old) {
    const previous = await readJson(context.gateFile, { optional: true });
    if (previous && previous.value.phase !== 'completed') fail('RESTORE_BACKUP_OPERATION_CONFLICT');
    state.previousGate = previous?.value || null;
  }
  if (state.planHash !== planHash) fail('RESTORE_BACKUP_PLAN_CHANGED');
  await atomicJson(recordFile, state);
  await atomicJson(context.gateFile, { schemaVersion: 1, opId: plan.opId, planHash, phase: 'blocked' }, 0o644);
  const release = await driver.acquire(plan);
  try {
    let safety = state.safety;
    if (!['sealed', 'completed'].includes(state.phase)) {
      await verifyWritersStopped(plan); await driver.fence(plan);
      await atomicJson(recordFile, { ...state, phase: 'fenced' });
      safety = await captureFullDatabaseBackup({ authority, backupId: request.backupId, sourcePlan: plan, sourceTargets: plan.targets,
        backupDirectory: request.directory || '', driver, verifyWritersStopped, previous: state.safety, reason: request.reason || 'manual-full-cohort' });
    } else if (safety?.verified !== true) fail('RESTORE_BACKUP_SEALED_PROOF_REQUIRED');
    await driver.verify(plan, safety.receipts);
    state = { ...state, phase: 'sealed', safety }; await atomicJson(recordFile, state);
    await verifyWritersStopped(plan); await driver.releaseOriginalConnections(plan);
    await atomicJson(recordFile, { ...state, phase: 'completed' });
    const remaining = await readDataRequest(context, 'backup-request.json');
    if (remaining && (remaining.file !== requestFile || canonical(remaining.value) !== canonical(request))) fail('RESTORE_REQUEST_SOURCE_CHANGED');
    await durableUnlink(requestFile);
    const currentGate = await readJson(context.gateFile);
    if (currentGate.value.opId !== plan.opId || currentGate.value.planHash !== planHash) fail('RESTORE_PUBLIC_GATE_CHANGED');
    if (state.previousGate) await atomicJson(context.gateFile, state.previousGate, 0o644);
    else await durableUnlink(context.gateFile);
    await atomicJson(path.join(context.controlRoot, 'history', `backup-${plan.opId}.json`), { ...state, phase: 'completed' });
    await durableUnlink(recordFile);
    return { processed: true, backupId: request.backupId, proof: safety };
  } finally { await release(); }
}
function decodeRouting(value, master, aad) {
  if (!value) return '';
  if (!master) fail('RESTORE_ROUTING_KEY_REQUIRED');
  const parts = value.split('.'); if (parts.length !== 3) fail('RESTORE_ROUTING_INVALID');
  const decoder = createDecipheriv('aes-256-gcm', createHash('sha256').update(master).update(aad).digest(), Buffer.from(parts[0], 'base64url'));
  decoder.setAAD(Buffer.from(aad)); decoder.setAuthTag(Buffer.from(parts[1], 'base64url'));
  return Buffer.concat([decoder.update(Buffer.from(parts[2], 'base64url')), decoder.final()]).toString('utf8');
}
function connectionIdentity(value, allowReadOnlyOptions = true) {
  let parsed, database, role;
  try { parsed = new URL(value); database = decodeURIComponent(parsed.pathname.slice(1)); role = decodeURIComponent(parsed.username); }
  catch { fail('RESTORE_ROUTING_INVALID'); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || parsed.hash
    || !identifier.test(database) || !identifier.test(role)) fail('RESTORE_ROUTING_INVALID');
  // pg query aliases can replace the visible authority (including credentials,
  // host and database). Validate every reference before comparing any targets.
  for (const [key] of parsed.searchParams) {
    if (!['schema', 'sslmode', ...(allowReadOnlyOptions ? ['options'] : [])].includes(key)
      || parsed.searchParams.getAll(key).length !== 1) fail('RESTORE_ROUTING_INVALID');
  }
  if (parsed.searchParams.has('schema') && !identifier.test(parsed.searchParams.get('schema'))) fail('RESTORE_ROUTING_INVALID');
  if (parsed.searchParams.has('sslmode') && !['disable', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(parsed.searchParams.get('sslmode'))) fail('RESTORE_ROUTING_INVALID');
  if (parsed.searchParams.has('options') && !/^\s*-c\s+default_transaction_read_only=on\s*$/i.test(parsed.searchParams.get('options'))) fail('RESTORE_ROUTING_INVALID');
  return { host: parsed.hostname.toLowerCase(), port: Number(parsed.port || 5432), database,
    schema: parsed.searchParams.get('schema') || 'public', role };
}
function verifyTargetDomainCoverage(targets) {
  for (const target of targets) {
    const allowed = new Set(['public', 'bonni_ops', '_bonni_restore', ...target.domains.flatMap(domain => [domain, domain + '_mirror'])]);
    for (const object of target.security || []) if (object.kind === 'schema' && !allowed.has(object.schema)) fail('RESTORE_PROFILE_SCHEMA_COHORT_INCOMPLETE');
  }
}

export async function readRestoreMaintenanceProfile({ profileFile, controlRoot, storageRoot, requestRoot, controllerRoot, backendRoot, coreVersion: suppliedVersion, expectedLayout, environment = process.env }) {
  const source = await readJson(profileFile, { privateFile: true }); const profile = source.value;
  if (profile.schemaVersion !== 1 || profile.protocol !== 'bonni.restore-maintenance/v1'
    || !Array.isArray(profile.targets) || !profile.targets.length || profile.targets.length > 128) fail('RESTORE_PROFILE_INVALID');
  for (const value of [profile.runtimeUid, profile.runtimeGid]) if (value !== undefined
    && (!Number.isSafeInteger(value) || value < 0 || value > 4_294_967_294)) fail('RESTORE_PROFILE_RUNTIME_OWNER_INVALID');
  const profiles = maintenanceProfiles(profile);
  const layout = resolveRestoreLayout(profile,expectedLayout);
  const roots = { storageRoot: absoluteRoot(profile.storageRoot), configurationRoot: absoluteRoot(profile.configurationRoot),
    ...(profile.runSystemRoot ? { runSystemRoot: absoluteRoot(profile.runSystemRoot) } : {}) };
  if (storageRoot && roots.storageRoot !== path.resolve(storageRoot)) fail('RESTORE_PROFILE_STORAGE_MISMATCH');
  const backupRoot = absoluteRoot(profile.backupRoot), control = absoluteRoot(controlRoot);
  for (const root of [...Object.values(roots), backupRoot]) if (inside(control, root) || inside(root, control)) fail('RESTORE_PROFILE_CONTROL_OVERLAP');
  const actualProfile = await fs.realpath(profileFile);
  for (const root of [...Object.values(roots), backupRoot]) if (inside(actualProfile, await fs.realpath(root))) fail('RESTORE_PRIVATE_PROFILE_ROOT_OVERLAP');
  if (backendRoot) {
    const actualBackend = await fs.realpath(backendRoot);
    for (const root of [roots.configurationRoot, roots.runSystemRoot].filter(Boolean)) if (inside(actualBackend, await fs.realpath(root))) fail('RESTORE_PROGRAM_ROOT_OVERLAP');
  }
  const protectedControlRoots = [path.join(roots.configurationRoot, '.bonni-source-update'),
    ...(roots.runSystemRoot ? layout.runSystemControl.map(relative=>path.join(roots.runSystemRoot,relative)) : []),
    ...(controllerRoot ? [absoluteRoot(controllerRoot)] : [])];
  if (controllerRoot) for (const root of Object.values(roots)) if (inside(root, absoluteRoot(controllerRoot))) fail('RESTORE_CONTROLLER_ROOT_OVERLAP');
  if (requestRoot && absoluteRoot(requestRoot) !== path.join(roots.storageRoot, 'system')) {
    for (const root of [...Object.values(roots), backupRoot]) if (inside(path.resolve(requestRoot), root) || inside(root, path.resolve(requestRoot))) fail('RESTORE_REQUEST_ROOT_OVERLAP');
  }
  const physical = new Map(), bindings = new Map(), clusterCounts = new Map();
  for (const target of profile.targets) {
    const clusterKey = target.clusterKey || 'default', maintenance = profiles[clusterKey] && connectionIdentity(profiles[clusterKey].maintenanceUrl, false);
    if (!keyPattern.test(target.key || '') || !identifier.test(target.database || '') || physical.has(target.key)
      || !Array.isArray(target.domains) || !target.domains.length || target.domains.some(domain => !domainPattern.test(domain))
      || new Set(target.domains).size !== target.domains.length || !Array.isArray(target.bindings) || !target.bindings.length
      || !maintenance || target.database === maintenance.database) fail('RESTORE_PROFILE_TARGET_INVALID');
    if ([...physical.values()].some(entry => entry.database === target.database && entry.clusterKey === clusterKey)) fail('RESTORE_PROFILE_PHYSICAL_DUPLICATE');
    const clusterCount = (clusterCounts.get(clusterKey) || 0) + 1;
    if (clusterCount > 64) fail('RESTORE_PROFILE_CLUSTER_TARGET_LIMIT');
    clusterCounts.set(clusterKey, clusterCount);
    for (const binding of target.bindings) {
      const key = binding.domain + ':' + binding.target;
      if (!target.domains.includes(binding.schema) || !domainPattern.test(binding.domain || '') || !identifier.test(binding.role || '')
        || !['normal', 'redundant', 'local'].includes(binding.target) || bindings.has(key)) fail('RESTORE_PROFILE_BINDING_INVALID');
      bindings.set(key, { ...binding, physicalKey: target.key, database: target.database, clusterKey });
    }
    physical.set(target.key, { ...target, clusterKey });
  }
  const routingHashes = [], configured = new Map(), master = profile.routingMasterKey || environment.MASTER_KEY;
  let normal = environment.SERVER_DATABASE_URL || environment.DATABASE_URL || '', redundant = '';
  const local = environment.LOCAL_DATABASE_URL || environment.DATABASE_URL || '';
  if (roots.runSystemRoot) {
    const normalFile = path.join(layout.routingRoot, 'system', 'database-routing.json');
    const normalRecord = await readJson(normalFile, { optional: true }); routingHashes.push({ path: normalFile, sha256: normalRecord?.sha256 || null });
    if (normalRecord) {
      if (normalRecord.value.version !== 1) fail('RESTORE_ROUTING_INVALID');
      normal = decodeRouting(normalRecord.value.normalUrlEncrypted, master, 'bonni-core:database-routing:v1');
      redundant = decodeRouting(normalRecord.value.redundantUrlEncrypted, master, 'bonni-core:database-routing:v1');
    }
    const domainFile = path.join(layout.routingRoot, 'system', 'data-domain-routing.json');
    const domainRecord = await readJson(domainFile, { optional: true }); routingHashes.push({ path: domainFile, sha256: domainRecord?.sha256 || null });
    if (domainRecord) {
      if (domainRecord.value.version !== 1 || domainRecord.value.mode !== 'isolated') fail('RESTORE_ROUTING_INVALID');
      for (const [domain, targets] of Object.entries(domainRecord.value.connections || {})) for (const target of ['normal', 'redundant', 'local']) {
        const url = decodeRouting(targets[target], master, 'bonni-core:data-domain-routing:v1'); if (url) configured.set(domain + ':' + target, connectionIdentity(url));
      }
    }
  }
  for (const [key, identity] of configured) if (!bindings.has(key)) fail('RESTORE_PROFILE_ROUTING_INCOMPLETE');
  for (const [key, binding] of bindings) {
    const maintenance = connectionIdentity(profiles[binding.clusterKey].maintenanceUrl, false);
    const base = binding.target === 'normal' ? normal : binding.target === 'local' ? local : redundant;
    const identity = configured.get(key) || (base ? { ...connectionIdentity(base), schema: binding.schema } : null);
    if (!identity || identity.host !== maintenance.host || identity.port !== maintenance.port || identity.database !== binding.database
      || identity.schema !== binding.schema || identity.role !== binding.role) fail('RESTORE_PROFILE_ROUTING_MISMATCH');
  }
  // Every configured base/POS physical database must be represented as well,
  // including a local or reserve DB not selected as the current read target.
  for (const value of [normal, redundant, local, environment.DATABASE_URL, environment.SERVER_DATABASE_URL,
    environment.LOCAL_DATABASE_URL, environment.POS_DATABASE_URL, environment.POS_REDUNDANT_DATABASE_URL].filter(Boolean)) {
    const identity = connectionIdentity(value);
    if (![...physical.values()].some(target => { const maintenance = connectionIdentity(profiles[target.clusterKey].maintenanceUrl, false);
      return identity.host === maintenance.host && identity.port === maintenance.port && target.database === identity.database; })) fail('RESTORE_PROFILE_ROUTING_INCOMPLETE');
  }
  const packageRecord = backendRoot ? await readJson(path.join(backendRoot, 'package.json'), { optional: true }) : null;
  const coreVersion = suppliedVersion || packageRecord?.value.version || 'unknown';
  coreRestoreAuthorities(profile);
  return { profile, profileSha256: source.sha256, privateProfileIdentity: source.identity, protectedControlRoots, snapshotExclusions:layout.snapshotExclusions || [], roots, backupRoot, routingHashes, coreVersion, maintenanceProfiles: profiles };
}

function validateTopology(manifest, authority) {
  const topology = manifest.restoreTopology;
  if (!topology && !manifest.domainDatabases?.length && authority.profile.targets.length === 1) {
    const target = authority.profile.targets[0], entry = manifest.files.find(file => file.path === 'database/database.dump');
    if (!entry || entry.sizeBytes <= 0 || !sha.test(entry.sha256 || '')) fail('RESTORE_FULL_DATABASE_DUMP_REQUIRED');
    return [{ key: target.key, clusterKey: target.clusterKey || 'default', database: target.database, domains: target.domains,
      dumpPath: path.join(authority.backupLocation, entry.path), dumpSha256: entry.sha256 }];
  }
  if (!topology || topology.schemaVersion !== 1 || topology.profileSha256 !== authority.profileSha256
    || !Array.isArray(topology.physicalDatabases) || topology.physicalDatabases.length !== authority.profile.targets.length) fail('RESTORE_FULL_DATABASE_COHORT_REQUIRED');
  verifyLegacyCoreDump(manifest, authority.profile);
  const keys = new Set();
  return authority.profile.targets.map(target => {
    const source = topology.physicalDatabases.find(entry => entry.key === target.key);
    const dumpPath = `database/physical/${target.key}.dump`;
    const entry = manifest.files.find(file => file.path === dumpPath);
    if (!source || keys.has(source.key) || (source.clusterKey || 'default') !== (target.clusterKey || 'default') || source.database !== target.database || source.dumpPath !== dumpPath
      || canonical(source.domains) !== canonical(target.domains) || canonical(source.bindings) !== canonical(target.bindings)
      || !sha.test(source.dumpSha256 || '') || !entry || entry.sha256 !== source.dumpSha256 || entry.sizeBytes !== source.dumpSizeBytes
      || typeof source.sourceClusterId !== 'string' || !Number.isSafeInteger(source.sourceDatabaseOid)) fail('RESTORE_FULL_DATABASE_COHORT_INVALID');
    keys.add(source.key);
    return { key: target.key, clusterKey: target.clusterKey || 'default', database: target.database, domains: target.domains,
      dumpPath: path.join(authority.backupLocation, dumpPath), dumpSha256: source.dumpSha256 };
  });
}

function verifyLegacyCoreDump(manifest, profile) {
  const canonical = profile.targets.find(target => target.bindings.some(binding => binding.domain === 'core' && binding.target === 'normal'));
  if (!canonical) return;
  const physical = manifest.restoreTopology?.physicalDatabases?.find(target => target.key === canonical.key);
  const legacy = manifest.files?.find(file => file.path === 'database/database.dump');
  if (!physical || !legacy || legacy.sha256 !== physical.dumpSha256 || legacy.sizeBytes !== physical.dumpSizeBytes) fail('RESTORE_LEGACY_CORE_DUMP_MISMATCH');
}

function coreRestoreAuthorities(profile) {
  const targets = profile.targets.filter(target => target.domains.includes('core'));
  if (!targets.length) return [];
  const canonical = targets.find(target => target.bindings.some(binding => binding.domain === 'core' && binding.target === 'normal'));
  const replica = targets.find(target => target.bindings.some(binding => binding.domain === 'core' && binding.target === 'redundant'));
  const local = targets.find(target => target.bindings.some(binding => binding.domain === 'core' && binding.target === 'local'));
  if (!canonical) fail('RESTORE_CORE_AUTHORITY_REQUIRED');
  const replicaKeys = replica && replica.key !== canonical.key ? [replica.key] : [];
  const authorities = [{ canonicalKey: canonical.key, replicaKeys, journalDisposition: replicaKeys.length ? 'replay-to-reserve' : 'retain-authoritative' }];
  const assigned = new Set([canonical.key, ...replicaKeys]);
  if (local && !assigned.has(local.key)) {
    authorities.push({ canonicalKey: local.key, replicaKeys: [], journalDisposition: 'retain-authoritative' }); assigned.add(local.key);
  }
  if (targets.some(target => !assigned.has(target.key))) fail('RESTORE_CORE_AUTHORITY_INCOMPLETE');
  return authorities;
}

export async function createHostRestoreRuntime(context, ports = {}) {
  const authority = await readRestoreMaintenanceProfile(context);
  const { createRestoreAppParticipants } = ports.appParticipantsFactory ? { createRestoreAppParticipants: ports.appParticipantsFactory }
    : await import('./restore-app-participants.mjs');
  const participants = await createRestoreAppParticipants({ maintenanceUrl: authority.profile.maintenanceUrl,
    maintenanceProfiles: authority.maintenanceProfiles, stateRoot: path.join(context.controlRoot, 'app-participants'), participants: authority.profile.appParticipants || [],
    coreAuthorities: coreRestoreAuthorities(authority.profile) });
  const { createPostgresCohortRestoreDriver } = ports.driverFactory ? { createPostgresCohortRestoreDriver: ports.driverFactory } : await import('./postgres-cohort-driver.mjs');
  const driver = createPostgresCohortRestoreDriver({ maintenanceProfiles: authority.maintenanceProfiles,
    beforeReceipt: ports.beforeReceipt || participants.beforeReceipt });
  const controlRoot = context.controlRoot;
  async function frozenRouting() {
    const current = await readRestoreMaintenanceProfile(context);
    if (current.profileSha256 !== authority.profileSha256 || canonical(current.routingHashes) !== canonical(authority.routingHashes)) fail('RESTORE_RUNTIME_ROUTING_CHANGED');
    if (canonical(current.protectedControlRoots) !== canonical(authority.protectedControlRoots)) fail('RESTORE_RUNTIME_CONTROL_CHANGED');
  }
  async function verifiedLaunch() {
    await frozenRouting();
    let verified;
    const result = await assertRestoreLaunchAllowed({ controlRoot, restoreRoots: Object.values(authority.roots), verifyCompleted: async (plan, staged) => {
      if (plan.profileSha256 !== authority.profileSha256 || canonical(plan.routingHashes) !== canonical(authority.routingHashes)) fail('RESTORE_RUNTIME_ROUTING_CHANGED');
      if (canonical(plan.protectedControlRoots) !== canonical(authority.protectedControlRoots)) fail('RESTORE_RUNTIME_CONTROL_CHANGED');
      const release = await driver.acquire(plan);
      try {
        const proof = await driver.verify(plan, staged);
        const cohorts = await participants.verifyCohorts(plan, staged);
        if (cohorts?.verified !== true || cohorts.planHash !== plan.planHash) fail('RESTORE_APP_COHORTS_INVALID');
        verified = { plan, proof, cohorts };
        return proof;
      } finally { await release(); }
    } });
    return { result, verified };
  }
  async function launchAllowed() { return (await verifiedLaunch()).result; }
  async function publishLaunch(programRoot) {
    const { result: proof, verified } = await verifiedLaunch();
    if (proof.required) {
      if (!context.gateFile || !programRoot) fail('RESTORE_PROGRAM_BINDING_REQUIRED');
      const program = await fileDigest(path.join(programRoot, 'CORE-INTEGRITY.json'));
      const approvalFile = path.join(controlRoot, 'launch-programs.json');
      const previous = await readJson(approvalFile, { optional: true, privateFile: true });
      const hashes = previous && previous.value.opId === proof.opId && previous.value.planHash === proof.planHash
        ? previous.value.allowedProgramSha256 : [];
      if (!Array.isArray(hashes) || hashes.some(value => !sha.test(value)) || new Set(hashes).size !== hashes.length) fail('RESTORE_PROGRAM_APPROVAL_INVALID');
      const allowedProgramSha256 = [...new Set([...hashes, program.sha256])];
      if (allowedProgramSha256.length > 16) fail('RESTORE_PROGRAM_APPROVAL_LIMIT');
      await atomicJson(approvalFile, { schemaVersion: 1, opId: proof.opId, planHash: proof.planHash, allowedProgramSha256 });
      await atomicJson(context.gateFile, { schemaVersion: 1, opId: proof.opId, planHash: proof.planHash, phase: 'completed',
        programSha256: program.sha256, allowedProgramSha256 }, 0o644);
      if (!verified) fail('APP_REALTIME_RESTORE_PROOF_REQUIRED');
      const admission = buildRestoreAppRealtimeAdmission({ authority, ...verified, programSha256: program.sha256, allowedProgramSha256 });
      await publishAppRealtimeAdmission(context, authority, admission);
    }
    return proof;
  }
  async function publishInitialAppRealtimeAdmission(programRoot, { operationId, verifyWritersStopped } = {}) {
    assertNativeCaptureOperationSafe('app-realtime-initial-admission', { storageRoot: authority.roots.storageRoot });
    if (await readDataRequest(context, 'restore-request.json') || await readDataRequest(context, 'backup-request.json')
      || await readJson(path.join(controlRoot, 'next-request.json'), { optional: true, privateFile: true })
      || await readJson(path.join(controlRoot, 'backup-operation.json'), { optional: true, privateFile: true })) fail('APP_REALTIME_INITIAL_RESTORE_OR_BACKUP_PENDING');
    const history = await readJson(path.join(controlRoot, 'active-operation.json'), { optional: true, privateFile: true, limit: 8 * 1024 * 1024 });
    // This explicit action does not authorize relaunch of an old restore.
    // Its protected completed journal may precede a later full-sync/route
    // transition which legitimately changed physical receipt placement.
    // checkRecord still checks the entire persisted completion chain. The new
    // action independently inspects current DBs and rotates a fresh App epoch.
    await assertRestoreLaunchAllowed({ controlRoot, restoreRoots: Object.values(authority.roots), verifyCompleted: async plan => {
      if (!history || history.value.planHash !== plan.planHash || history.value.plan?.opId !== plan.opId) fail('APP_REALTIME_INITIAL_RESTORE_OR_BACKUP_PENDING');
      return history.value.completion;
    } });
    const claim = await readJson(path.join(controlRoot, 'request.json'), { optional: true, privateFile: true });
    if (claim && (!history || history.value.phase !== 'completed' || history.value.plan?.opId !== claim.value.opId)) fail('APP_REALTIME_INITIAL_RESTORE_OR_BACKUP_PENDING');
    await frozenRouting();
    const program = await fileDigest(path.join(programRoot, 'CORE-INTEGRITY.json'));
    const admission = await prepareInitialAppRealtimeAdmission({ context, authority, participants, operationId, programSha256: program.sha256, verifyWritersStopped });
    await frozenRouting(); await verifyWritersStopped();
    // Keep the generic post-restore boot gate and authorize this inspected
    // program through the same bounded private approval ledger. An explicit
    // App rebind must not delete an older completed restore's boot protection.
    const gate = await readJson(context.gateFile, { optional: true });
    if (gate) {
      const state = await fs.lstat(context.gateFile), parent = await fs.lstat(path.dirname(context.gateFile));
      if (state.mode & 0o022 || parent.mode & 0o022 || !parent.isDirectory() || parent.isSymbolicLink()
        || await fs.realpath(path.dirname(context.gateFile)) !== path.resolve(path.dirname(context.gateFile))
        || process.getuid && (state.uid !== process.getuid() && state.uid !== 0 || parent.uid !== process.getuid() && parent.uid !== 0)) fail('RESTORE_PROGRAM_APPROVAL_INVALID');
      const approvalFile = path.join(controlRoot, 'launch-programs.json');
      const approvals = await readJson(approvalFile, { privateFile: true });
      const hashes = approvals.value.allowedProgramSha256;
      const gateHashes = gate.value.allowedProgramSha256;
      if (gate.value.schemaVersion !== 1 || gate.value.phase !== 'completed' || !sha.test(gate.value.planHash || '')
        || gate.value.opId !== approvals.value.opId || gate.value.planHash !== approvals.value.planHash
        || history && (gate.value.opId !== history.value.plan.opId || gate.value.planHash !== history.value.planHash)
        || !Array.isArray(hashes) || !hashes.length || hashes.some(value => !sha.test(value)) || new Set(hashes).size !== hashes.length
        || !hashes.includes(gate.value.programSha256) || !Array.isArray(gateHashes) || !gateHashes.length
        || gateHashes.some(value => !sha.test(value) || !hashes.includes(value)) || new Set(gateHashes).size !== gateHashes.length) fail('RESTORE_PROGRAM_APPROVAL_INVALID');
      const allowedProgramSha256 = [...new Set([...hashes, program.sha256])];
      if (allowedProgramSha256.length > 16) fail('RESTORE_PROGRAM_APPROVAL_LIMIT');
      await atomicJson(approvalFile, { ...approvals.value, allowedProgramSha256 });
      await atomicJson(context.gateFile, { ...gate.value, programSha256: program.sha256, allowedProgramSha256 }, 0o644);
    } else if (history) fail('RESTORE_PROGRAM_BINDING_REQUIRED');
    await publishAppRealtimeAdmission(context, authority, admission);
    await ports.afterAppRealtimeCheckpoint?.('published');
    // A completed restore is now historical: its App receipt deliberately
    // predates the new explicit epoch. Preserve the entire immutable journal
    // and request claim before retiring the active pointers. This order keeps
    // every interrupted transition retryable and prevents pending() from
    // replaying an old claim against an already admitted generation.
    const completionFile = path.join(controlRoot, 'history', `app-realtime-${admission.operationId}.json`);
    const completed = await readJson(completionFile, { optional: true, privateFile: true, limit: 32 * 1024 * 1024 });
    const completion = completed?.value || { schema: 'bonni.app-realtime-host-completion/v1', operationId: admission.operationId,
      planHash: admission.planHash, admissionSha256: hash(canonical(admission)),
      restore: history ? { value: history.value, sha256: history.sha256 } : null,
      claim: claim ? { value: claim.value, sha256: claim.sha256 } : null };
    if (completion.schema !== 'bonni.app-realtime-host-completion/v1' || completion.operationId !== admission.operationId
      || completion.planHash !== admission.planHash || completion.admissionSha256 !== hash(canonical(admission))
      || history && completion.restore?.sha256 !== history.sha256 || claim && completion.claim?.sha256 !== claim.sha256) fail('APP_REALTIME_COMPLETION_HISTORY_CONFLICT');
    await immutableJson(completionFile, completion);
    await ports.afterAppRealtimeCheckpoint?.('history-sealed');
    await frozenRouting(); await verifyWritersStopped();
    for (const [file, observed, saved] of [
      [path.join(controlRoot, 'request.json'), claim, completion.claim],
      [path.join(controlRoot, 'active-operation.json'), history, completion.restore],
    ]) {
      const current = await readJson(file, { optional: true, privateFile: true, limit: 8 * 1024 * 1024 });
      if (current && (!observed || current.sha256 !== observed.sha256 || current.sha256 !== saved?.sha256)) fail('APP_REALTIME_COMPLETION_HISTORY_CONFLICT');
      if (current) await durableUnlink(file);
      await ports.afterAppRealtimeCheckpoint?.(file.endsWith('request.json') ? 'claim-retired' : 'restore-retired');
    }
    return { published: true, operationId: admission.operationId, planHash: admission.planHash };
  }
  async function pending() {
    const transitionFile = path.join(controlRoot, 'next-request.json');
    let transition = await readJson(transitionFile, { optional: true, privateFile: true });
    const claim = await readJson(path.join(controlRoot, 'request.json'), { optional: true, privateFile: true });
    const source = await readDataRequest(context, 'restore-request.json');
    const state = await readJson(path.join(controlRoot, 'active-operation.json'), { optional: true, privateFile: true, limit: 8 * 1024 * 1024 });
    if (!transition && claim) {
      if (!source && state?.value.phase === 'completed') return null;
      if (source && state?.value.phase === 'completed' && source.sha256 !== claim.value.requestSha256) {
        if (source.value.schemaVersion !== 1 || source.value.status !== 'pending-restart') fail('RESTORE_INCOMPLETE_START_BLOCKED');
        await launchAllowed();
        const next = { schemaVersion: 1, opId: randomUUID(), request: source.value, requestFile: source.file, requestSha256: source.sha256, profileSha256: authority.profileSha256 };
        await atomicJson(transitionFile, next); transition = { value: next };
      } else return claim.value;
    }
    if (transition) {
      if (!source || transition.value.requestSha256 !== source.sha256 || transition.value.profileSha256 !== authority.profileSha256) fail('RESTORE_REQUEST_TRANSITION_INVALID');
      if (state) {
        if (state.value.phase !== 'completed') fail('RESTORE_OPERATION_ALREADY_ACTIVE');
        await launchAllowed();
        await atomicJson(path.join(controlRoot, 'history', `restore-${state.value.plan.opId}.json`), state.value);
        await durableUnlink(path.join(controlRoot, 'active-operation.json'));
      }
      await atomicJson(path.join(controlRoot, 'request.json'), transition.value);
      await durableUnlink(transitionFile);
      return transition.value;
    }
    if (!source) return null;
    if (source.value.schemaVersion !== 1 || source.value.status !== 'pending-restart') fail('RESTORE_INCOMPLETE_START_BLOCKED');
    return { schemaVersion: 1, opId: randomUUID(), request: source.value, requestFile: source.file, requestSha256: source.sha256, profileSha256: authority.profileSha256 };
  }
  async function restore({ verifyWritersStopped, ensureSafetyBackup }) {
    assertNativeCaptureOperationSafe('host-full-restore', { storageRoot: authority.roots.storageRoot });
    const claim = await pending(); if (!claim) { await launchAllowed(); return { processed: false }; }
    if (claim.profileSha256 !== authority.profileSha256) fail('RESTORE_PROFILE_CHANGED');
    const requestFile = claim.requestFile || path.join(authority.roots.storageRoot, 'system', 'restore-request.json');
    if (!dataRequestCandidates(context, 'restore-request.json').includes(requestFile)) fail('RESTORE_REQUEST_SOURCE_INVALID');
    const existing = await readJson(path.join(controlRoot, 'active-operation.json'), { optional: true, privateFile: true, limit: 8 * 1024 * 1024 });
    let plan = existing?.value.plan;
    const location = ports.resolveBackupLocation ? await ports.resolveBackupLocation(claim.request.backupId)
      : await findBackupLocation(authority.backupRoot, claim.request.backupId);
    if (!location || location.directory !== (claim.request.backupDirectory || '')) fail('RESTORE_BACKUP_LOCATION_CHANGED');
    authority.backupLocation = location.absolutePath;
    const manifestRecord = await readJson(path.join(location.absolutePath, 'manifest.json'), { limit: 128 * 1024 * 1024 });
    const manifest = manifestRecord.value;
    if (manifest.id !== claim.request.backupId || manifest.status !== 'completed') fail('RESTORE_BACKUP_INVALID');
    const inputs = validateTopology(manifest, authority);
    if (!plan) {
      const inspected = await driver.inspect(inputs);
      const targets = ports.bindRestoreTargets ? await ports.bindRestoreTargets(inspected, { manifest, authority }) : inspected;
      verifyTargetDomainCoverage(targets);
      plan = { schemaVersion: 1, opId: claim.opId, backupId: manifest.id, manifestHash: manifestRecord.sha256,
        backupRoot: location.absolutePath, restoreRoots: Object.values(authority.roots), profileSha256: authority.profileSha256,
        routingHashes: authority.routingHashes, protectedControlRoots: authority.protectedControlRoots, targets, appParticipants: await participants.preparePlan(claim.opId, targets),
        captureParticipants: await participants.prepareCapturePlan(targets), coreParticipants: await participants.prepareCorePlan(targets) };
      await atomicJson(path.join(controlRoot, 'request.json'), claim);
    } else if (plan.opId !== claim.opId || plan.profileSha256 !== authority.profileSha256 || plan.manifestHash !== manifestRecord.sha256) fail('RESTORE_RESUME_BINDING_CHANGED');
    if (canonical(plan.protectedControlRoots) !== canonical(authority.protectedControlRoots)) fail('RESTORE_RUNTIME_CONTROL_CHANGED');
    if (canonical(plan.appParticipants) !== canonical(await participants.preparePlan(plan.opId, plan.targets))) fail('RESTORE_APP_PARTICIPANTS_CHANGED');
    if (canonical(plan.captureParticipants) !== canonical(await participants.prepareCapturePlan(plan.targets))) fail('RESTORE_CAPTURE_PARTICIPANTS_CHANGED');
    if (canonical(plan.coreParticipants) !== canonical(await participants.prepareCorePlan(plan.targets))) fail('RESTORE_CORE_PARTICIPANTS_CHANGED');
    if (!context.gateFile) fail('RESTORE_PUBLIC_GATE_REQUIRED');
    await atomicJson(context.gateFile, { schemaVersion: 1, opId: plan.opId, planHash: restorePlanHash(plan), phase: 'blocked' }, 0o644);
    const files = (ports.filesFactory || createRestoreFilesPort)({ backupRoot: location.absolutePath, ...authority.roots,
      runtimeUid: authority.profile.runtimeUid, runtimeGid: authority.profile.runtimeGid, controllerRoot: context.controllerRoot, layout: authority.profile.layout });
    const result = await executeRestoreOperation({ controlRoot, plan, driver, ...files,
      verifyWritersStopped: async bound => { await frozenRouting(); await verifyWritersStopped(bound); },
      ensureSafetyBackup: ensureSafetyBackup || ((bound, previous) => captureFullDatabaseBackup({ authority,
        backupId: `backup-safety-${bound.opId}`, sourcePlan: bound, sourceTargets: bound.targets, driver,
        verifyWritersStopped, previous, reason: `before-restore:${bound.opId}` })),
      completeCohorts: ports.completeCohorts || participants.completeCohorts });
    await launchAllowed();
    await atomicJson(path.join(authority.roots.storageRoot, 'system', 'restore-result.json'), { ok: true, schemaVersion: 3,
      status: 'completed', operationId: plan.opId, backupId: plan.backupId, manifestHash: plan.manifestHash, restoredAt: new Date().toISOString() });
    const remaining = await readDataRequest(context, 'restore-request.json');
    if (remaining && (remaining.file !== requestFile || remaining.sha256 !== claim.requestSha256)) fail('RESTORE_REQUEST_SOURCE_CHANGED');
    await durableUnlink(requestFile);
    return { processed: true, result };
  }
  return { authority, driver, pending, restore, launchAllowed, publishLaunch, publishInitialAppRealtimeAdmission };
}

export async function assertHostRestoreLaunch(context, ports) {
  if (!await hasHostRestoreWork(context)) return { required: false };
  const runtime = await createHostRestoreRuntime(context, ports);
  if (await runtime.pending()) fail('RESTORE_COMPLETION_REQUIRED');
  return runtime.launchAllowed();
}

export { validateTopology as validateHostRestoreTopology };
