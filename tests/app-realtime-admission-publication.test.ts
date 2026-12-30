import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appRealtimeAdmissionPath, buildRestoreAppRealtimeAdmission, publishAppRealtimeAdmission, prepareInitialAppRealtimeAdmission } from '../apps/backend/scripts/backup/app-realtime-admission.mjs';
import type { RestoreAuthority, HostRestoreContext } from '../apps/backend/scripts/backup/restore-host-runtime.mjs';

const digest = 'a'.repeat(64), program = 'b'.repeat(64);
function fixture(directory = '/synthetic-read-only') {
  const operationId = randomUUID(), streamId = randomUUID();
  const authority = { profileSha256: digest, routingHashes: [], roots: { storageRoot: path.join(directory, 'storage'), configurationRoot: path.join(directory, 'configuration') }, backupRoot: path.join(directory, 'backups'),
    profile: { targets: [{ key: 'main', database: 'stueberl', clusterKey: 'main', bindings: [{ domain: 'stueberl', schema: 'stueberl', role: 'stueberl_user', target: 'normal' }] }] },
    maintenanceProfiles: { main: { maintenanceUrl: 'postgresql://maintenance:unexposed@LOCALHOST:5433/postgres' } } } as unknown as RestoreAuthority;
  const plan = { opId: operationId, planHash: digest, targets: [{ key: 'main', database: 'stueberl', clusterId: '7334567890123456789' }], appParticipants: [{ canonicalKey: 'main', scope: 'stueberl.bar.open-tabs', targetStreamId: streamId }] };
  const proof = { verified: true, planHash: digest };
  const cohorts = { verified: true, planHash: digest, protocol: 'bonni.restore-app-participants/v1', scopes: [{ canonicalKey: 'main', moduleKey: 'app.stueberlapp', scope: 'stueberl.bar.open-tabs', targetStreamId: streamId, canonicalTargetDatabaseOid: 19999,
    receipt: { operationId, planSha256: digest, targetStreamId: streamId, targetDatabaseOid: '19999', targetRevision: '0' } }] };
  const options = { authority, plan, proof, cohorts, programSha256: program, allowedProgramSha256: [program] };
  return { ...options, options, streamId, operationId, context: { controlRoot: path.join(directory, 'private'), gateFile: path.join(directory, 'public', 'restore-launch.json') } as HostRestoreContext };
}
test('verified restore publication binds exact App generation, physical DB and credential-free endpoint', () => {
  const f = fixture(), value = buildRestoreAppRealtimeAdmission(f.options), scope = value.scopes[0]!;
  assert.equal(value.operation, 'restore'); assert.equal(scope.streamId, f.streamId); assert.equal(scope.revision, '0');
  assert.equal(scope.databaseOid, '19999'); assert.equal(scope.databaseName, 'stueberl'); assert.equal(scope.clusterId, '7334567890123456789');
  assert.equal(scope.endpointSha256, createHash('sha256').update(JSON.stringify({ host: 'localhost', port: 5433, database: 'stueberl', role: 'stueberl_user' })).digest('hex'));
  assert.ok(!JSON.stringify(value).includes('unexposed')); assert.ok(!JSON.stringify(value).includes('maintenance:'));
});
test('missing participant verification or mismatched generation/receipt never produces an admission', () => {
  const f = fixture();
  assert.throws(() => buildRestoreAppRealtimeAdmission({ ...f.options, proof: { verified: false, planHash: digest } }), /PROOF_REQUIRED/);
  assert.throws(() => buildRestoreAppRealtimeAdmission({ ...f.options, cohorts: { ...f.cohorts, scopes: [] } }), /PROOF_REQUIRED/);
  for (const change of [{ planSha256: 'c'.repeat(64) }, { targetStreamId: randomUUID() }, { targetDatabaseOid: '20000' }, { targetRevision: '1' }]) {
    const scope = f.cohorts.scopes[0]!;
    assert.throws(() => buildRestoreAppRealtimeAdmission({ ...f.options, cohorts: { ...f.cohorts, scopes: [{ ...scope, receipt: { ...scope.receipt, ...change } }] } }), /SCOPE_MISMATCH/);
  }
});
test('public admission stays outside restored data and rejects unsafe aliases/permissions', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-admission-publish-'));
  try {
    const f = fixture(directory), value = buildRestoreAppRealtimeAdmission(f.options);
    const saved = await publishAppRealtimeAdmission(f.context, f.authority, value);
    assert.equal(saved.file, appRealtimeAdmissionPath(f.context)); assert.deepEqual(JSON.parse(await readFile(saved.file, 'utf8')), value);
    await assert.rejects(publishAppRealtimeAdmission({ ...f.context, gateFile: path.join(f.authority.roots.storageRoot, 'restore-launch.json') }, f.authority, value), /RESTORABLE_ROOT/);
    const alias = path.join(directory, 'alias'); await symlink(path.dirname(saved.file), alias);
    await assert.rejects(publishAppRealtimeAdmission({ ...f.context, gateFile: path.join(alias, 'restore-launch.json') }, f.authority, value), /PARENT_UNSAFE/);
    await chmod(path.dirname(saved.file), 0o777);
    await assert.rejects(publishAppRealtimeAdmission(f.context, f.authority, value), /PARENT_UNSAFE/);
    await chmod(path.dirname(saved.file), 0o755);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('initial admission rejects boolean/no-op authority before opening a database', async () => {
  const f = fixture(), inputs = { context: f.context, authority: f.authority, participants: { preparePlan: () => [] }, operationId: f.operationId, programSha256: program };
  await assert.rejects(prepareInitialAppRealtimeAdmission({ ...inputs, verifyWritersStopped: true as unknown as () => Promise<void> }), /INITIAL_AUTHORITY_REQUIRED/);
  await assert.rejects(prepareInitialAppRealtimeAdmission({ ...inputs, verifyWritersStopped: (async () => false) as unknown as () => Promise<void> }), /INITIAL_AUTHORITY_REQUIRED/);
  await assert.rejects(prepareInitialAppRealtimeAdmission({ ...inputs, verifyWritersStopped: async () => { throw Error('REAL_WRITER_STOP_NOT_CONFIRMED'); } }), /REAL_WRITER_STOP_NOT_CONFIRMED/);
});
