import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createBarGenerationAdmission } from '../apps/backend/dist/core/realtime/generation-admission.js';
import { revokeBarRealtimeAdmission } from '../apps/backend/dist/core/realtime/admission-state.js';

const scope = 'stueberl.bar.open-tabs';
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-generation-admission-'));
  const programRoot = path.join(root, 'program'), backendRoot = path.join(programRoot, 'apps/backend');
  const stateRoot = path.join(root, 'runtime'), runInstallRoot = path.join(root, 'RUN_INSTALL');
  const file = path.join(runInstallRoot, 'state/app-realtime-admission.json');
  for (const dir of [backendRoot, path.dirname(file), path.join(stateRoot, 'system')]) await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(programRoot, 'CORE-INTEGRITY.json'), '{"syntheticProgram":true}\n', { mode: 0o600 });
  const programSha256 = createHash('sha256').update(await readFile(path.join(programRoot, 'CORE-INTEGRITY.json'))).digest('hex');
  const environment: NodeJS.ProcessEnv = { BONNI_PRODUCT_ROOT: root, BONNI_RUN_INSTALL_ROOT: runInstallRoot,
    BONNI_RUNTIME_STATE_ROOT: stateRoot, STORAGE_ROOT: path.join(root, 'storage'), SYSTEM_SLOT_ROLE: 'active' };
  const identity = { databaseName: 'synthetic_app', databaseOid: '16390', target: 'normal' as const,
    endpointSha256: 'e'.repeat(64), routingRevision: 0, role: 'server' };
  let cursor = { scope, streamId: randomUUID(), revision: '42' };
  const proof = { schema: 'bonni.app-realtime-admission/v1', operation: 'initial', operationId: randomUUID(), planHash: 'a'.repeat(64),
    profileSha256: 'b'.repeat(64), programSha256, allowedProgramSha256: [programSha256], routingHashes: [], scopes: [{
      moduleKey: 'app.stueberlapp', scope, streamId: cursor.streamId, revision: '0', clusterId: '7373737373',
      databaseOid: identity.databaseOid, databaseName: identity.databaseName, canonicalKey: 'normal', target: 'normal', endpointSha256: identity.endpointSha256,
    }] };
  const options = { files: [file], backendRoot, programRoot, stateRoot, environment, readIdentity: async () => ({ ...identity }) };
  const reader = () => Promise.resolve({ ...cursor, scope: scope as 'stueberl.bar.open-tabs' });
  return { root, file, stateRoot, runInstallRoot, proof, identity, environment, options, reader,
    setCursor(value: typeof cursor) { cursor = value; }, getCursor: () => ({ ...cursor }),
    publish: () => writeFile(file, JSON.stringify(proof), { mode: 0o600 }), close: () => rm(root, { recursive: true, force: true }) };
}
test('ordinary startup cannot create admission; explicit external proof survives restart without rotating generation', async () => {
  const f = await fixture();
  try {
    const admitted = createBarGenerationAdmission(f.options);
    assert.equal(await admitted(f.reader), false);
    await f.publish(); assert.equal(await admitted(f.reader), true);
    const restarted = createBarGenerationAdmission(f.options); assert.equal(await restarted(f.reader), true);
    const state = f.getCursor(); f.setCursor({ ...state, revision: '41' });
    assert.equal(await restarted(f.reader), false);
    f.setCursor(state); assert.equal(await restarted(f.reader), true);
  } finally { await f.close(); }
});
test('DB identity, endpoint, route evidence, candidate role and program are all mandatory', async () => {
  const f = await fixture();
  try {
    await f.publish(); const admitted = createBarGenerationAdmission(f.options);
    assert.equal(await admitted(f.reader), true);
    f.identity.databaseOid = '16391'; assert.equal(await admitted(f.reader), false); f.identity.databaseOid = '16390';
    f.identity.endpointSha256 = 'f'.repeat(64); assert.equal(await admitted(f.reader), false); f.identity.endpointSha256 = 'e'.repeat(64);
    f.environment.SYSTEM_SLOT_ROLE = 'candidate'; assert.equal(await admitted(f.reader), false); f.environment.SYSTEM_SLOT_ROLE = 'active';
    f.environment.SYSTEM_UPDATE_PROBE_MODE = 'true'; assert.equal(await admitted(f.reader), false); delete f.environment.SYSTEM_UPDATE_PROBE_MODE;
    const routing = path.join(f.stateRoot, 'system/database-routing.json'); await writeFile(routing, '{}', { mode: 0o600 });
    f.proof.routingHashes.push({ path: routing, sha256: '0'.repeat(64) } as never); await f.publish();
    assert.equal(await admitted(f.reader), false); f.proof.routingHashes.length = 0;
    f.proof.allowedProgramSha256 = ['0'.repeat(64)]; await f.publish(); assert.equal(await admitted(f.reader), false);
  } finally { await f.close(); }
});
test('route/full-sync revocation persists across restart and requires a distinct explicit admission', async () => {
  const f = await fixture();
  try {
    await f.publish(); const admitted = createBarGenerationAdmission(f.options); assert.equal(await admitted(f.reader), true);
    // The production helper uses the same fixed public location as this fixture.
    revokeBarRealtimeAdmission({ productRoot: f.root, runInstallRoot: f.runInstallRoot, stateRoot: f.stateRoot, reason: 'database-full-sync' });
    assert.equal(await admitted(f.reader), false);
    assert.equal(await createBarGenerationAdmission(f.options)(f.reader), false);
    f.proof.operationId = randomUUID(); await f.publish(); assert.equal(await admitted(f.reader), true);
  } finally { await f.close(); }
});
test('host and app mount aliases resolve only the fixed logical routing files', async () => {
  const f = await fixture();
  try {
    const bytes = '{"syntheticRouting":true}\n';
    await writeFile(path.join(f.stateRoot, 'system/database-routing.json'), bytes, { mode: 0o600 });
    f.proof.routingHashes.push({ path: '/target-run-system/system/database-routing.json',
      sha256: createHash('sha256').update(bytes).digest('hex') } as never);
    await f.publish(); const admitted = createBarGenerationAdmission(f.options);
    assert.equal(await admitted(f.reader), true);
    f.proof.routingHashes.push({ path: '/target-run-system/system/unrelated.json', sha256: null } as never);
    await f.publish(); assert.equal(await admitted(f.reader), false);
  } finally { await f.close(); }
});
test('a completed restore admits only its new physical DB and stream; old cursors remain rejected', async () => {
  const f = await fixture();
  try {
    await f.publish(); const admitted = createBarGenerationAdmission(f.options); assert.equal(await admitted(f.reader), true);
    const old = f.getCursor(); f.proof.operation = 'restore'; f.proof.operationId = randomUUID();
    f.proof.scopes[0]!.streamId = randomUUID(); f.proof.scopes[0]!.databaseOid = '16410';
    f.identity.databaseOid = '16410'; f.setCursor({ scope, streamId: f.proof.scopes[0]!.streamId, revision: '0' });
    await f.publish(); assert.equal(await admitted(f.reader), true);
    f.setCursor(old); assert.equal(await admitted(f.reader), false);
  } finally { await f.close(); }
});
test('ambiguous receipts, symlinks, damaged high-water and changes during the async read fail closed', async () => {
  const f = await fixture();
  try {
    await f.publish(); const second = path.join(f.runInstallRoot, 'state/other.json');
    await writeFile(second, JSON.stringify({ ...f.proof, operationId: randomUUID() }), { mode: 0o600 });
    assert.equal(await createBarGenerationAdmission({ ...f.options, files: [f.file, second] })(f.reader), false);
    const link = path.join(f.runInstallRoot, 'state/link.json'); await symlink(f.file, link);
    assert.equal(await createBarGenerationAdmission({ ...f.options, files: [link] })(f.reader), false);
    const admitted = createBarGenerationAdmission(f.options);
    assert.equal(await admitted(async () => { f.identity.routingRevision++; return f.reader(); }), false);
    assert.equal(await admitted(f.reader), true);
    await writeFile(path.join(f.stateRoot, 'system/app-realtime-high-water.json'), '{"broken":true}', { mode: 0o600 });
    assert.equal(await admitted(f.reader), false);
  } finally { await f.close(); }
});
