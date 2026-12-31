import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFinanceReceiverUpgradeGate, readFinanceReceiverUpgrade, FINANCE_UPGRADE_MODULES, requiresFinanceReceiverUpgrade, fenceFinanceReceiverUpgradeForRecovery } from '../apps/backend/scripts/setup/finance-receiver-upgrade.mjs';
import { requestFinanceUpgrade } from '../apps/backend/scripts/setup/finance-upgrade-ipc-client.mjs';
import { handleFinanceUpgradeMessage } from '../apps/backend/src/system/server/finance-upgrade-ipc.ts';
import { allowsLocalSupervisorShutdown } from '../apps/backend/src/system/server/local-supervisor-shutdown.ts';
import { financeMigrationCandidate } from './fixtures/finance-upgrade-candidate.ts';
const { LocalSourceUpdateSupervisor } = await import(new URL('../apps/backend/scripts/setup/local-source-update-supervisor.mjs', import.meta.url).href);
const { assertLocalCandidateCompatibility } = await import(new URL('../apps/backend/scripts/setup/local-candidate-compatibility.mjs', import.meta.url).href);

const binding = { requestId: 'request-1', updateId: 'update-1', manifestSha256: 'a'.repeat(64), nonce: 'b'.repeat(64) };
test('declared candidate SQL is the apply allowlist while every packaged SQL hash remains mandatory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'finance-candidate-selection-'));
  try {
    const f = await financeMigrationCandidate(root);
    assert.ok(f.allMigrations.some(migration => migration.name === '20260901-hocket-kontor-settlement-bridge.sql'));
    const selected = await f.supervisor.loadVerifiedCandidateOpsMigrationSet(f.candidate, f.compatibility);
    assert.deepEqual(selected.map((migration: { name: string }) => migration.name), [f.finance.name]);
    assert.ok(Object.isFrozen(selected));
    const plan = await f.supervisor.loadVerifiedCandidateOpsMigrationPlan(f.candidate, f.compatibility);
    assert.deepEqual(plan.historyInventory, f.allMigrations);
    assert.deepEqual(plan.applyMigrations, selected);
    assert.ok(Object.isFrozen(plan)); assert.ok(Object.isFrozen(plan.historyInventory));
    await assert.rejects(f.supervisor.loadVerifiedCandidateOpsMigrationSet(f.candidate, { ...f.compatibility,
      opsMigrationSha256: { ...f.compatibility.opsMigrationSha256, undeclared: 'c'.repeat(64) } }), { code: 'SUPERVISOR_CANDIDATE_MIGRATION_CONTRACT_INVALID' });
    const bridge = f.candidate.receipt.files.find(file => file.path.endsWith('20260901-hocket-kontor-settlement-bridge.sql'))!;
    bridge.sha256 = 'c'.repeat(64);
    await assert.rejects(f.supervisor.loadVerifiedCandidateOpsMigrationSet(f.candidate, f.compatibility), { code: 'SUPERVISOR_CANDIDATE_MIGRATION_HASH_MISMATCH' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('code-only candidate keeps the complete SQL inventory check and never invokes the migration runner', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'finance-candidate-code-only-'));
  try {
    const f = await financeMigrationCandidate(root), databaseUrl = 'postgresql://test@localhost/unused';
    f.supervisor.localRunOps.runOpsMigrations = async () => { throw new Error('CODE_ONLY_MUST_NOT_RUN_SQL'); };
    const clone = { candidateDatabaseUrl: databaseUrl, candidateEnvironment: { DATABASE_URL: databaseUrl } };
    assert.deepEqual(await f.supervisor.migrateLocalRunCandidateDatabase({}, f.candidate, clone, { migrationCompatibility: 'none' }), []);
    assert.deepEqual(await f.supervisor.migrateLocalRunProductionDatabase({}, f.candidate, { migrationCompatibility: 'none' }), []);
    f.candidate.receipt.files.pop();
    await assert.rejects(f.supervisor.migrateLocalRunCandidateDatabase({}, f.candidate, clone, { migrationCompatibility: 'none' }), { code: 'SUPERVISOR_CANDIDATE_MIGRATION_SET_MISMATCH' });
    await assert.rejects(f.supervisor.migrateLocalRunProductionDatabase({}, f.candidate, { migrationCompatibility: 'none' }), { code: 'SUPERVISOR_CANDIDATE_MIGRATION_SET_MISMATCH' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('all supervisor migration adapters pass complete verified history separately from the authorized delta', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'finance-candidate-plan-ports-'));
  try {
    const f = await financeMigrationCandidate(root), databaseUrl = 'postgresql://test@localhost/unused';
    const calls: Array<{ historyInventory: unknown[]; applyMigrations: unknown[] }> = [];
    f.supervisor.localRunOps.runOpsMigrations = async (options: { historyInventory: unknown[]; applyMigrations: unknown[] }) => { calls.push(options); return []; };
    await f.supervisor.migrateLocalRunCandidateDatabase({}, f.candidate, { candidateDatabaseUrl: databaseUrl, candidateEnvironment: { DATABASE_URL: databaseUrl } }, f.compatibility);
    f.supervisor.productionDatabaseUrl = databaseUrl; f.supervisor.assertBackendOnline = () => {}; f.supervisor.verifyBackendHealth = async () => {};
    await f.supervisor.migrateLocalRunProductionDatabase({}, f.candidate, f.compatibility);
    f.supervisor.backendChild = null; f.supervisor.candidateChild = null; f.supervisor.backendLifecycle = 'offline-for-update';
    f.supervisor.waitForPreviousCoreChildExit = async () => {};
    f.supervisor.localRunOps.resolveDatabaseTargets = async () => ({ databaseUrl });
    f.supervisor.localRunOps.upgradeFinanceDatabase = async (options: { historyInventory: unknown[]; applyMigrations: unknown[]; assertStopped(): Promise<void> }) => {
      await options.assertStopped(); calls.push(options); return {};
    };
    await f.supervisor.migrateStoppedLocalRunFinance({}, f.candidate, f.compatibility);
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.deepEqual(call.historyInventory, f.allMigrations);
      assert.deepEqual(call.applyMigrations, [f.finance]);
      assert.equal(Object.hasOwn(call, 'migrations'), false);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('only each explicitly marked local fork receives its own shutdown authority', () => {
  const active = { nodeEnv: 'development', slotRole: 'active', supervisorFlag: '1', connected: true };
  const candidate = { ...active, slotRole: 'candidate' };
  assert.equal(allowsLocalSupervisorShutdown(active, 'local-source-update'), true);
  assert.equal(allowsLocalSupervisorShutdown(candidate, 'local-candidate-probe'), true);
  assert.equal(allowsLocalSupervisorShutdown(candidate, 'local-source-update'), false);
  assert.equal(allowsLocalSupervisorShutdown(active, 'local-candidate-probe'), false);
  for (const change of [{ connected: false }, { supervisorFlag: undefined }, { nodeEnv: 'production' }]) {
    assert.equal(allowsLocalSupervisorShutdown({ ...candidate, ...change }, 'local-candidate-probe'), false);
    assert.equal(allowsLocalSupervisorShutdown({ ...active, ...change }, 'local-source-update'), false);
  }
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'finance-upgrade-unit-'));
  const file = path.join(root, 'system', 'finance-receiver-upgrade.json');
  const rows = FINANCE_UPGRADE_MODULES.map((key, index) => ({ key, id: 'module-' + index, version: '1.0.0', installed: true, enabled: index !== 2 }));
  const operations: string[] = [];
  let drain: (key: string) => Promise<void> = async key => { operations.push('drain:' + key); };
  let activation: (key: string) => Promise<{ ok: boolean }> = async key => { operations.push('activate:' + key); rows.find(row => row.key === key)!.enabled = true; return { ok: true }; };
  const make = () => createFinanceReceiverUpgradeGate({ file, listModules: async () => rows.map(row => ({ ...row })),
    setStatus: async key => { rows.find(row => row.key === key)!.enabled = false; operations.push('disable:' + key); },
    deactivate: key => drain(key), activate: key => activation(key) });
  return { root, file, rows, operations, make, setDrain(value: typeof drain) { drain = value; }, setActivation(value: typeof activation) { activation = value; },
    dispose: () => rm(root, { recursive: true, force: true }) };
}

test('finance upgrade participants equal both sides of the actual fixed protocol policy', async () => {
  const source = await readFile(new URL('../apps/backend/src/core/domain-messages/domain-message-runtime.ts', import.meta.url), 'utf8');
  const participants = [...new Set([...source.matchAll(/(?:sourceModule|targetModule):\s*"(app\.[a-z]+)"/g)].map(match => match[1]))].sort();
  assert.deepEqual([...FINANCE_UPGRADE_MODULES].sort(), participants);
  assert.ok(FINANCE_UPGRADE_MODULES.includes('app.jeldapp'));
  assert.equal(requiresFinanceReceiverUpgrade({ migrationCompatibility: 'expand-contract', opsMigrations: ['system/backend/ops/migrations/20261224-core-finance-outbox.sql'] }), true);
  assert.equal(requiresFinanceReceiverUpgrade({ migrationCompatibility: 'none' }), false);
});

test('accepted path casing always enters the finance gate while malformed path aliases are rejected', async () => {
  const canonical = 'system/backend/ops/migrations/20261224-core-finance-outbox.sql';
  const manifest = (migrationPath: string) => ({
    components: [{ path: 'SYSTEM/backend', key: '@bonni/core-backend-x', mode: 'managed' }, { path: 'SYSTEM/frontend', key: '@bonni/core-frontend-x', mode: 'managed' }],
    files: [{ path: 'SYSTEM/backend/prisma/models/runtime.prisma', expectedPreviousSha256: 'a'.repeat(64), sha256: 'b'.repeat(64) },
      { path: migrationPath, expectedPreviousSha256: null, sha256: 'c'.repeat(64) }], delete: [],
  });
  for (const migrationPath of [canonical, canonical.toUpperCase(), canonical.replace('system/backend', 'SYSTEM/Backend')]) {
    const compatibility = assertLocalCandidateCompatibility(manifest(migrationPath));
    assert.deepEqual(compatibility.opsMigrations, [canonical]);
    assert.equal(requiresFinanceReceiverUpgrade(compatibility), true);
    assert.equal(requiresFinanceReceiverUpgrade({ ...compatibility, opsMigrations: [migrationPath] }), true, 'the gate matches every path casing accepted by the verified descriptor loader');
  }
  for (const migrationPath of [canonical.replace('/ops/', '//ops/'), canonical.replace('/ops/', '/./ops/'), canonical.replace('/ops/', '/../ops/'), canonical.replaceAll('/', '\\')]) {
    assert.throws(() => assertLocalCandidateCompatibility(manifest(migrationPath)), { code: 'LOCAL_CANDIDATE_MANIFEST_PATH_INVALID' });
  }
  const root = await mkdtemp(path.join(tmpdir(), 'finance-candidate-case-gate-'));
  try {
    const f = await financeMigrationCandidate(root);
    const upper = { ...f.compatibility, opsMigrations: [canonical.toUpperCase()] };
    assert.equal(requiresFinanceReceiverUpgrade(upper), true);
    assert.deepEqual((await f.supervisor.loadVerifiedCandidateOpsMigrationPlan(f.candidate, upper)).applyMigrations, [f.finance]);
    for (const migrationPath of [canonical.replace('/ops/', '//ops/'), canonical.replace('/ops/', '/./ops/'), canonical.replaceAll('/', '\\')]) {
      await assert.rejects(f.supervisor.loadVerifiedCandidateOpsMigrationPlan(f.candidate, { ...f.compatibility, opsMigrations: [migrationPath] }), { code: 'SUPERVISOR_CANDIDATE_MIGRATION_CONTRACT_MISMATCH' });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('all financial sources and receivers are persistently disabled before the full ACK drain can complete', async () => {
  const f = await fixture();
  try {
    let finish!: () => void;
    const acknowledgement = new Promise<void>(resolve => { finish = resolve; });
    let reached!: () => void;
    const started = new Promise<void>(resolve => { reached = resolve; });
    f.setDrain(async () => { reached(); await acknowledgement; });
    const gate = f.make(); let done = false;
    const pending = gate.prepare(binding).then(value => { done = true; return value; });
    await started;
    assert.ok(f.rows.every(row => !row.enabled));
    assert.equal((await readFinanceReceiverUpgrade(f.file))?.state, 'quiescing');
    assert.equal(done, false);
    for (const key of FINANCE_UPGRADE_MODULES) await assert.rejects(gate.assertMutable(key), { code: 'FINANCE_UPGRADE_IN_PROGRESS', statusCode: 503 });
    await gate.assertMutable('app.meetapp');
    finish(); assert.equal((await pending).state, 'drained');
    await gate.release(binding);
    assert.deepEqual(f.rows.map(row => row.enabled), [true, true, false, true, true]);
    const count = f.operations.length; await gate.release(binding); assert.equal(f.operations.length, count);
  } finally { await f.dispose(); }
});

test('failed dispose survives restart, retains the original enabled state and blocks an unrelated request', async () => {
  const f = await fixture();
  try {
    f.setDrain(async () => { throw new Error('ACK unavailable'); });
    await assert.rejects(f.make().prepare(binding));
    assert.equal((await readFinanceReceiverUpgrade(f.file))?.state, 'quiescing');
    await assert.rejects(f.make().prepare({ ...binding, nonce: 'c'.repeat(64) }), { code: 'FINANCE_UPGRADE_BINDING_CONFLICT' });
    await assert.rejects(f.make().release(binding), { code: 'FINANCE_UPGRADE_NOT_DRAINED' });
    f.setDrain(async () => {});
    assert.equal((await f.make().recover())?.state, 'drained');
    await f.make().release(binding);
    assert.deepEqual(f.rows.map(row => row.enabled), [true, true, false, true, true]);
  } finally { await f.dispose(); }
});

test('failed reactivation is re-quiesced on startup, and crash recovery cannot invent module state', async () => {
  const f = await fixture();
  try {
    const gate = f.make(); await gate.prepare(binding);
    f.setActivation(async key => { f.rows.find(row => row.key === key)!.enabled = true; throw new Error('activation failed'); });
    await assert.rejects(gate.release(binding));
    assert.equal((await readFinanceReceiverUpgrade(f.file))?.state, 'releasing');
    await f.make().recover(); assert.ok(f.rows.every(row => !row.enabled));
    f.setActivation(async key => { f.rows.find(row => row.key === key)!.enabled = true; return { ok: true }; });
    await f.make().release(binding);
    await fenceFinanceReceiverUpgradeForRecovery(f.file, binding);
    await f.make().recover(); assert.ok(f.rows.every(row => !row.enabled));
    await assert.rejects(fenceFinanceReceiverUpgradeForRecovery(f.file, { ...binding, requestId: 'other' }), { code: 'FINANCE_UPGRADE_BINDING_CONFLICT' });
    f.rows[0]!.version = '2.0.0';
    await assert.rejects(f.make().release(binding), { code: 'FINANCE_UPGRADE_MODULE_CHANGED' });
  } finally { await f.dispose(); }
});

test('unsafe or malformed recovery files fail closed', async () => {
  const f = await fixture();
  try {
    await f.make().prepare(binding);
    await writeFile(f.file, '{"schema":"untrusted"}');
    await assert.rejects(f.make().recover(), { code: 'FINANCE_UPGRADE_JOURNAL_INVALID' });
    await rm(f.file); const destination = path.join(f.root, 'outside'); await writeFile(destination, '{}'); await symlink(destination, f.file);
    await assert.rejects(f.make().recover(), { code: 'FINANCE_UPGRADE_JOURNAL_UNSAFE' });
  } finally { await f.dispose(); }
});

test('IPC keeps parent/process authority and exact binding; no public authentication context is restored', async () => {
  const calls: string[] = []; const replies: unknown[] = [];
  const ports = { authorized: () => false, prepare: async () => { calls.push('prepare'); return { state: 'drained' }; }, release: async () => ({ state: 'released' }), send: async (value: unknown) => { replies.push(value); } };
  const message = { type: 'BONNI_FINANCE_UPGRADE', action: 'prepare', binding };
  await handleFinanceUpgradeMessage(message, ports); assert.equal(calls.length, 0); assert.equal(replies.length, 0);
  ports.authorized = () => true;
  await handleFinanceUpgradeMessage({ ...message, identity: { role: 'admin' } }, ports); assert.equal(calls.length, 0);
  await handleFinanceUpgradeMessage(message, ports); assert.deepEqual(calls, ['prepare']);
  assert.deepEqual(replies, [{ type: 'BONNI_FINANCE_UPGRADE_RESULT', action: 'prepare', binding, ok: true, state: 'drained' }]);
  class Child extends EventEmitter { connected = true; send(value: { action: string }, callback: (error: Error | null) => void) {
    callback(null);
    this.emit('message', { type: 'BONNI_FINANCE_UPGRADE_RESULT', action: value.action, binding: { ...binding, nonce: 'c'.repeat(64) }, ok: true, state: 'drained' });
    queueMicrotask(() => this.emit('message', replies[0]));
  } }
  const child = new Child(); assert.deepEqual(await requestFinanceUpgrade(child, 'prepare', binding, 100), { state: 'drained' });
  assert.equal(child.listenerCount('message'), 0); assert.equal(child.listenerCount('exit'), 0);
  const old = new EventEmitter() as EventEmitter & { connected: boolean; send: (_value: unknown, callback: (error: Error | null) => void) => void };
  old.connected = true; old.send = (_value, callback) => callback(null);
  await assert.rejects(requestFinanceUpgrade(old, 'prepare', binding, 5), { code: 'FINANCE_UPGRADE_IPC_UNSUPPORTED_OR_TIMEOUT' });
});

const compatibility = { migrationCompatibility: 'expand-contract', opsMigrations: ['system/backend/ops/migrations/20261224-core-finance-outbox.sql'] };
const request = { requestId: binding.requestId, updateId: binding.updateId, manifestSha256: binding.manifestSha256 };
function supervisorFixture(log: string[]) {
  const supervisor = Object.create(LocalSourceUpdateSupervisor.prototype);
  const candidate = { slotId: 'new', targetVersion: '0.1.23', programRoot: '/candidate' };
  const proxy = { status: () => ({ mode: 'active' }), fence: () => log.push('fence'), drain: async () => { log.push('http-drained'); return { drained: true, pending: { requests: 0, tunnels: 0 } }; },
    resume: () => log.push('resume'), commitActiveTarget: async () => { log.push('proxy-commit'); return {}; } };
  Object.assign(supervisor, { backendChild: { pid: 1 }, backendGracefulTimeoutMs: 100, localRunConfirmationTtlMs: 60_000,
    activeLaunchPlan: { proxyTarget: {} }, localRunControllerStateRoot: '/controller', now: () => Date.now(),
    localRunCutover: { request, candidate, promotion: null },
    ensureLocalRunProxy: async () => proxy,
    resolveActiveLaunchPlan: async () => ({ proxyTarget: {} }),
    localRunFinanceBinding: async () => binding,
    stopBackend: async () => { log.push('stop-confirmed'); supervisor.backendChild = null; supervisor.backendLifecycle = 'offline-for-update'; },
    startBackend: async () => { log.push('start'); supervisor.backendChild = { pid: 2 }; },
    migrateStoppedLocalRunFinance: async () => { assert.equal(supervisor.backendChild, null); log.push('schema-and-capture'); },
    verifyBackendHealth: async () => { log.push('health'); },
    verifyFrontendHealth: async () => {},
    localRunOps: { requestFinanceUpgrade: async (_child: unknown, action: string) => { log.push(action); },
      promoteCandidateProgramSlot: async () => { log.push('promote'); return { transaction: { transactionId: 'promotion', oldActiveSlotId: 'old', newActiveSlotId: 'new' } }; },
      rollbackCandidatePromotion: async () => { log.push('rollback-program'); },
      resolveProgramSlot: async () => candidate, armAcceptanceGateAfterProxyCommit: async () => ({ receipt: { binding: {} } }) },
  });
  return { supervisor, candidate };
}

test('supervisor orders durable financial drain, complete shutdown, capture, activation and proxy commit', async () => {
  const log: string[] = [], f = supervisorFixture(log);
  await f.supervisor.performLocalRunCutover(request, f.candidate, { attempt: 1, token: 'monitor', compatibility });
  assert.deepEqual(log, ['fence', 'http-drained', 'prepare', 'stop-confirmed', 'schema-and-capture', 'promote', 'start', 'health', 'release', 'health', 'proxy-commit', 'resume']);
  const failureLog: string[] = [], old = supervisorFixture(failureLog);
  old.supervisor.localRunOps.requestFinanceUpgrade = async () => { failureLog.push('unsupported-ipc'); throw new Error('unsupported'); };
  old.supervisor.rollbackLocalRunCutover = async () => { failureLog.push('rollback-attempt'); };
  await assert.rejects(old.supervisor.performLocalRunCutover(request, old.candidate, { attempt: 1, token: 'monitor', compatibility }));
  assert.deepEqual(failureLog, ['fence', 'http-drained', 'unsupported-ipc', 'rollback-attempt']);
});

test('supervisor rollback re-quiesces the new receiver and re-proves captures before restoring the old program', async () => {
  const f = await fixture();
  try {
    await f.make().prepare(binding); await f.make().release(binding);
    const log: string[] = [], s = supervisorFixture(log);
    s.supervisor.productionRunSystemRoot = f.root;
    Object.assign(s.supervisor.localRunCutover, { compatibility, financeBinding: binding,
      promotion: { transaction: { transactionId: 'promotion', oldActiveSlotId: 'old', newActiveSlotId: 'new' } } });
    s.supervisor.localRunOps.requestFinanceUpgrade = async (_child: unknown, action: 'prepare' | 'release') => { log.push(action); return f.make()[action](binding); };
    await s.supervisor.rollbackLocalRunCutover(s.supervisor.localRunCutover);
    assert.deepEqual(log, ['fence', 'http-drained', 'prepare', 'stop-confirmed', 'schema-and-capture', 'rollback-program', 'start', 'health', 'release', 'health', 'proxy-commit', 'resume']);
    assert.deepEqual(f.rows.map(row => row.enabled), [true, true, false, true, true]);
    log.length = 0;
    s.supervisor.migrateStoppedLocalRunFinance = async () => { log.push('capture-failed'); throw new Error('capture unavailable'); };
    await assert.rejects(s.supervisor.rollbackLocalRunCutover(s.supervisor.localRunCutover));
    assert.deepEqual(log, ['fence', 'http-drained', 'prepare', 'stop-confirmed', 'capture-failed']);
    assert.ok(f.rows.every(row => !row.enabled));
    assert.equal((await readFinanceReceiverUpgrade(f.file))?.state, 'drained');
  } finally { await f.dispose(); }
});
