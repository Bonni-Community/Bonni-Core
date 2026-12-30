import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeRestoreOperation, assertRestoreLaunchAllowed, restorePlanHash, type RestoreOperationPlan, type RestoreOperationRecord } from '../apps/backend/scripts/backup/restore-operation.mjs';
import type { StagedRestoreTarget, PostgresRestorePlan } from '../apps/backend/scripts/backup/postgres-restore-driver.mjs';
async function fixture() {
    const root = await mkdtemp(path.join(tmpdir(), 'bonni-restore-journal-'));
    const controlRoot = path.join(root, 'private'), dataRoot = path.join(root, 'data');
    await mkdir(dataRoot);
    const plan: RestoreOperationPlan = { schemaVersion: 1, opId: randomUUID(), manifestHash: 'a'.repeat(64), backupId: 'backup-testing-001', restoreRoots: [dataRoot], targets: ['core', 'stueberl'].map((key, i) => ({ key, database: key, dumpPath: path.join(root, key + '.dump'), dumpSha256: 'b'.repeat(64), domains: [key], clusterId: '1234', originalOid: 40 + i, owner: 'owner', ownerOid: 10, acl: [], connectionLimit: -1, security: [], securityHash: 'c'.repeat(64), encoding: 'UTF8', collate: 'C', ctype: 'C', provider: 'c', settings: [] })) };
    let published = false, liveValue = 'before', writerStopped = true, failPublish = false;
    const calls: string[] = [];
    const staged = new Map<string, StagedRestoreTarget>();
    const driver = { inspect: async () => [...plan.targets], acquire: async () => { calls.push('lock'); return async () => { calls.push('unlock'); }; },
        publicationState: async () => published ? 'published' as const : 'original' as const,
        fence: async () => { calls.push('fence'); },
        stage: async (_: PostgresRestorePlan, target: RestoreOperationPlan['targets'][number]) => {
            calls.push('stage:' + target.key);
            let row = staged.get(target.key);
            if (!row) {
                row = { key: target.key, originalOid: target.originalOid, shadowOid: target.originalOid + 100, shadowDatabase: 'shadow_' + target.key, quarantineDatabase: 'old_' + target.key, receipt: { operationId: plan.opId } };
                staged.set(target.key, row);
            }
            return row;
        }, publish: async () => { calls.push('publish'); published = true; liveValue = 'restored'; if (failPublish)
            throw Error('response lost'); },
        verify: async (p: PostgresRestorePlan) => ({ verified: published, planHash: p.planHash }),
    };
    const options = { controlRoot, plan, driver, verifyBackup: async () => { calls.push('backup'); },
        verifyWritersStopped: async () => { calls.push('writers'); if (!writerStopped)
            throw Error('writer alive'); },
        completeCohorts: async (p: PostgresRestorePlan) => ({ verified: true, planHash: p.planHash }),
        ensureSafetyBackup: async (p: PostgresRestorePlan) => { calls.push('safety'); return { verified: true, planHash: p.planHash }; },
        restoreFiles: async () => { calls.push('files'); await writeFile(path.join(dataRoot, 'value'), 'restored'); },
        verifyFiles: async () => { calls.push('verify-files'); assert.equal(await readFile(path.join(dataRoot, 'value'), 'utf8'), 'restored'); return { verified: true as const, manifestHash: plan.manifestHash }; },
    };
    const launch = () => assertRestoreLaunchAllowed({ controlRoot, restoreRoots: plan.restoreRoots, verifyCompleted: driver.verify });
    return { root, options, calls, launch, get liveValue() { return liveValue; }, set liveValue(v: string) { liveValue = v; }, set failPublish(v: boolean) { failPublish = v; }, set writerStopped(v: boolean) { writerStopped = v; }, dispose: () => rm(root, { recursive: true, force: true }) };
}
test('restore journal binds two databases, safety and files before publication and requires actual completion for launch', async () => {
    const f = await fixture();
    try {
        assert.deepEqual(await f.launch(), { required: false });
        const state = await executeRestoreOperation(f.options);
        assert.equal(state.phase, 'completed');
        assert.equal(state.staged.length, 2);
        assert.equal(f.liveValue, 'restored');
        assert.ok(f.calls.indexOf('backup') < f.calls.indexOf('fence'));
        assert.ok(f.calls.indexOf('safety') < f.calls.indexOf('stage:core'));
        assert.ok(f.calls.indexOf('verify-files') < f.calls.indexOf('publish'));
        assert.equal(f.calls.at(-1), 'unlock');
        assert.equal((await f.launch()).opId, f.options.plan.opId);
        await assert.rejects(assertRestoreLaunchAllowed({ controlRoot: f.options.controlRoot, restoreRoots: f.options.plan.restoreRoots }), { code: 'RESTORE_COMPLETION_REQUIRED' });
    }
    finally {
        await f.dispose();
    }
});
test('every durable phase resumes the same operation without opening a partially restored runtime', async () => {
    for (const phase of ['prepared', 'fenced', 'staging', 'cohorts-completed', 'files-restored', 'published', 'completed']) {
        const f = await fixture();
        let crashed = false;
        try {
            await assert.rejects(executeRestoreOperation({ ...f.options, afterCheckpoint: async (state) => { if (!crashed && state.phase === phase) {
                    crashed = true;
                    throw Error('crash:' + phase);
                } } }), new RegExp('crash:' + phase));
            assert.equal(crashed, true);
            if (phase !== 'completed')
                await assert.rejects(f.launch(), { code: 'RESTORE_COMPLETION_REQUIRED' });
            assert.equal((await executeRestoreOperation(f.options)).phase, 'completed');
            assert.equal((await f.launch()).required, true);
        }
        finally {
            await f.dispose();
        }
    }
});
test('lost catalog commit response never replays dumps or files over newly accepted writes', async () => {
    const f = await fixture();
    try {
        f.failPublish = true;
        await assert.rejects(executeRestoreOperation(f.options), /response lost/);
        f.liveValue = 'new real write';
        await writeFile(path.join(f.options.plan.restoreRoots[0]!, 'value'), 'new real file');
        const count = f.calls.length;
        f.failPublish = false;
        assert.equal((await executeRestoreOperation(f.options)).phase, 'completed');
        assert.equal(f.liveValue, 'new real write');
        assert.equal(await readFile(path.join(f.options.plan.restoreRoots[0]!, 'value'), 'utf8'), 'new real file');
        assert.ok(!f.calls.slice(count).some(x => x === 'files' || x === 'fence' || x.startsWith('stage:')));
    }
    finally {
        await f.dispose();
    }
});
test('live writer, failed file verification and different operation remain closed and retain the original binding', async () => {
    const f = await fixture();
    try {
        f.writerStopped = false;
        await assert.rejects(executeRestoreOperation(f.options), /writer alive/);
        assert.equal(f.liveValue, 'before');
        assert.ok(!f.calls.includes('fence'));
        await assert.rejects(executeRestoreOperation({ ...f.options, plan: { ...f.options.plan, opId: randomUUID() } }), { code: 'RESTORE_OPERATION_ALREADY_ACTIVE' });
        f.writerStopped = true;
        await assert.rejects(executeRestoreOperation({ ...f.options, verifyFiles: async () => { throw Error('bad files'); } }), /bad files/);
        assert.ok(!f.calls.includes('publish'));
        await assert.rejects(f.launch(), { code: 'RESTORE_COMPLETION_REQUIRED' });
        assert.equal((await executeRestoreOperation(f.options)).phase, 'completed');
    }
    finally {
        await f.dispose();
    }
});
test('corrupt, redirected, public and self-restored journals cannot authorize startup', async () => {
    const f = await fixture();
    try {
        await executeRestoreOperation(f.options);
        const file = path.join(f.options.controlRoot, 'active-operation.json'), original = await readFile(file, 'utf8');
        const corrupt = JSON.parse(original) as RestoreOperationRecord;
        corrupt.planHash = '0'.repeat(64);
        await writeFile(file, JSON.stringify(corrupt), { mode: 0o600 });
        await assert.rejects(f.launch(), { code: 'RESTORE_JOURNAL_INVALID' });
        await writeFile(file, original);
        await chmod(file, 0o644);
        await assert.rejects(f.launch(), { code: 'RESTORE_JOURNAL_UNSAFE' });
        await chmod(file, 0o600);
        const renamed = file + '.real';
        await writeFile(renamed, original, { mode: 0o600 });
        await rm(file);
        await symlink(renamed, file);
        await assert.rejects(f.launch());
        await assert.rejects(executeRestoreOperation({ ...f.options, controlRoot: path.join(f.options.plan.restoreRoots[0]!, 'journal') }), { code: 'RESTORE_CONTROL_ROOT_OVERLAP' });
        assert.throws(() => restorePlanHash({ ...f.options.plan, password: 'must-not-persist' } as RestoreOperationPlan), { code: 'RESTORE_SECRET_IN_JOURNAL' });
    }
    finally {
        await f.dispose();
    }
});
test('a completed restore permits a later independent restore while preserving the previous immutable journal', async () => {
    const f = await fixture();
    try {
        const first = await executeRestoreOperation(f.options), next = { ...f.options.plan, opId: randomUUID() };
        const second = await executeRestoreOperation({ ...f.options, plan: next, driver: { ...f.options.driver, publicationState: async () => 'original' as const } });
        assert.equal(second.plan.opId, next.opId);
        const old = JSON.parse(await readFile(path.join(f.options.controlRoot, 'completed-' + first.plan.opId + '.json'), 'utf8')) as RestoreOperationRecord;
        assert.equal(old.phase, 'completed');
        assert.equal(old.planHash, first.planHash);
    }
    finally {
        await f.dispose();
    }
});
test('unverified cohort convergence cannot publish either database', async () => {
    const f = await fixture();
    try {
        await assert.rejects(executeRestoreOperation({ ...f.options, completeCohorts: async () => ({ verified: false, planHash: restorePlanHash(f.options.plan) }) }), { code: 'RESTORE_COHORT_COMPLETION_REQUIRED' });
        assert.ok(!f.calls.includes('publish'));
        assert.ok(!f.calls.includes('files'));
        await assert.rejects(f.launch(), { code: 'RESTORE_COMPLETION_REQUIRED' });
    }
    finally {
        await f.dispose();
    }
});
