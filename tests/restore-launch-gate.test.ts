import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertRestoreBootAllowedSync, inspectRestoreBootStateSync } from '../apps/backend/scripts/backup/restore-launch-gate.mjs';
async function fixture() {
    const root = await mkdtemp(path.join(tmpdir(), 'bonni-restore-boot-')), backendRoot = path.join(root, 'SYSTEM/backend'), storage = path.join(root, 'data'), state = path.join(root, 'RUN_INSTALL/state');
    await mkdir(backendRoot, { recursive: true });
    await mkdir(storage);
    await mkdir(state, { recursive: true, mode: 0o755 });
    const manifest = 'signed manifest fixture bytes';
    await writeFile(path.join(root, 'CORE-INTEGRITY.json'), manifest);
    const options = { backendRoot, environment: { BONNI_PRODUCT_ROOT: root, BONNI_STORAGE_ROOT: storage, BONNI_RESTORE_COMPLETE: '1', BONNI_RESTORE_BYPASS: '1' } };
    const gate = { schemaVersion: 1, opId: randomUUID(), planHash: 'a'.repeat(64), phase: 'completed', programSha256: createHash('sha256').update(manifest).digest('hex') };
    const gateFile = path.join(state, 'restore-launch.json');
    return { root, storage, options, gate, gateFile, save: () => writeFile(gateFile, JSON.stringify(gate), { mode: 0o644 }), dispose: () => rm(root, { recursive: true, force: true }) };
}
test('normal boot is unchanged and a real completed gate is bound to the exact program', async () => {
    const f = await fixture();
    try {
        assert.equal(assertRestoreBootAllowedSync(f.options).state, 'clear');
        await f.save();
        assert.equal(assertRestoreBootAllowedSync(f.options).state, 'completed');
        await writeFile(path.join(f.root, 'CORE-INTEGRITY.json'), 'different signed program');
        assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_LAUNCH_PROGRAM_MISMATCH' });
    }
    finally {
        await f.dispose();
    }
});
test('open restore blocks boot regardless of environment claims and hands off only to the supervisor', async () => {
    const f = await fixture();
    try {
        f.gate.phase = 'blocked';
        await f.save();
        assert.equal(inspectRestoreBootStateSync(f.options).handoffRequired, true);
        assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_COMPLETION_REQUIRED' });
    }
    finally {
        await f.dispose();
    }
});
test('every legacy pending record blocks cleanup and bootstrap, including completed-but-not-validated and failed records', async () => {
    const f = await fixture();
    try {
        await f.save();
        const directory = path.join(f.storage, 'system');
        await mkdir(directory);
        for (const status of ['pending-restart', 'running', 'failed', 'completed', 'unknown']) {
            await writeFile(path.join(directory, 'restore-request.json'), JSON.stringify({ schemaVersion: 1, status, backupId: 'backup-testing' }));
            assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_PENDING_REQUIRES_SUPERVISOR' });
        }
        await writeFile(path.join(directory, 'restore-request.json'), 'malformed');
        assert.throws(() => assertRestoreBootAllowedSync(f.options));
    }
    finally {
        await f.dispose();
    }
});
test('public completion cannot be missing program proof, writable or redirected', async () => {
    const f = await fixture();
    try {
        f.gate.programSha256 = '';
        await f.save();
        assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_LAUNCH_PROGRAM_REQUIRED' });
        f.gate.phase = 'blocked';
        f.gate.programSha256 = 'b'.repeat(64);
        await f.save();
        await chmod(f.gateFile, 0o666);
        assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_LAUNCH_GATE_UNSAFE' });
        await rm(f.gateFile);
        const actual = f.gateFile + '.actual';
        await writeFile(actual, JSON.stringify(f.gate), { mode: 0o644 });
        await symlink(actual, f.gateFile);
        assert.throws(() => assertRestoreBootAllowedSync(f.options));
    }
    finally {
        await f.dispose();
    }
});
test('sixteen distinct approved programs accept the current hash alias and reject a seventeenth', async () => {
    const f = await fixture();
    try {
        const gate = { ...f.gate, allowedProgramSha256: [f.gate.programSha256, ...Array.from({ length: 15 }, (_, i) => shaFor(i))] };
        await writeFile(f.gateFile, JSON.stringify(gate), { mode: 0o644 });
        assert.equal(assertRestoreBootAllowedSync(f.options).state, 'completed');
        gate.allowedProgramSha256.push(shaFor(16));
        await writeFile(f.gateFile, JSON.stringify(gate));
        assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_LAUNCH_PROGRAM_REQUIRED' });
    } finally { await f.dispose(); }
});
function shaFor(value: number) { return createHash('sha256').update(String(value)).digest('hex'); }
test('a pending full capture hands off before any normal bootstrap writes', async () => {
    const f = await fixture();
    try {
        await mkdir(path.join(f.storage, 'system'));
        await writeFile(path.join(f.storage, 'system/backup-request.json'), JSON.stringify({ status: 'pending', schemaVersion: 1 }));
        assert.equal(inspectRestoreBootStateSync(f.options).handoffRequired, true);
        assert.throws(() => assertRestoreBootAllowedSync(f.options), { code: 'RESTORE_PENDING_REQUIRES_SUPERVISOR' });
    } finally { await f.dispose(); }
});
