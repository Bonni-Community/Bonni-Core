import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, readdir, stat, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRestoreFilesPort } from '../apps/backend/scripts/backup/restore-files.mjs';
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
async function fixture() {
    const root = await mkdtemp(path.join(tmpdir(), 'bonni-restore-files-')), backupRoot = path.join(root, 'backup'), storageRoot = path.join(root, 'data'), configurationRoot = path.join(root, 'config');
    async function put(name: string, value: string) { const file = path.join(root, name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, value); }
    await put('backup/database/database.dump', 'verified dump bytes');
    await put('backup/storage/media/document', 'restored document');
    await put('backup/configuration/appearance.json', '{"name":"saved"}');
    await put('backup/storage/system/backup-request.json', 'old backup request');
    await put('backup/storage/system/restore-request.json', 'old request');
    await put('backup/storage/system/update-runner/authority', 'old authority');
    await put('data/stale', 'remove me');
    await put('data/system/backups/keep', 'safety backup');
    await put('data/system/backup-request.json', 'current backup request');
    await put('data/system/restore-request.json', 'current request');
    await put('data/system/update-runner/authority', 'current authority');
    await put('data/system/erasure-ledger.json', '{"entries":[]}');
    await put('config/stale', 'remove me');
    const files: Array<{
        path: string;
        sizeBytes: number;
        sha256: string;
    }> = [];
    async function walk(dir: string) { for (const name of await readdir(dir)) {
        const f = path.join(dir, name), s = await stat(f);
        if (s.isDirectory())
            await walk(f);
        else
            files.push({ path: path.relative(backupRoot, f).replaceAll('\\', '/'), sizeBytes: s.size, sha256: sha(await readFile(f)) });
    } }
    await walk(backupRoot);
    const manifest = { schemaVersion: 1, id: 'backup-fs-testing', status: 'completed', createdAt: '2026-12-25T00:00:00.000Z', files };
    const mf = path.join(backupRoot, 'manifest.json');
    await writeFile(mf, JSON.stringify(manifest));
    const plan = { opId: randomUUID(), planHash: 'b'.repeat(64), manifestHash: sha(await readFile(mf)), backupId: manifest.id, backupRoot, restoreRoots: [storageRoot, configurationRoot], targets: [{ key: 'core', database: 'core', dumpPath: path.join(backupRoot, 'database/database.dump'), dumpSha256: sha('verified dump bytes'), domains: ['core'], clusterId: '1234', originalOid: 40, owner: 'owner', ownerOid: 10, acl: [], connectionLimit: -1, security: [], securityHash: 'c'.repeat(64), encoding: 'UTF8', collate: 'C', ctype: 'C', provider: 'c', settings: [] }] };
    const ports = createRestoreFilesPort({ backupRoot, storageRoot, configurationRoot });
    return { root, backupRoot, storageRoot, configurationRoot, manifest, mf, plan, ports, put, dispose: () => rm(root, { recursive: true, force: true }) };
}
test('full filesystem replacement removes stale data and preserves current host authority, request, ledger and backup', async () => {
    const f = await fixture();
    try {
        await f.ports.restoreFiles(f.plan);
        assert.equal((await f.ports.verifyFiles(f.plan)).verified, true);
        assert.equal(await readFile(path.join(f.storageRoot, 'media/document'), 'utf8'), 'restored document');
        for (const name of ['data/stale', 'config/stale'])
            await assert.rejects(readFile(path.join(f.root, name)), { code: 'ENOENT' });
        for (const [name, value] of [['data/system/backups/keep', 'safety backup'], ['data/system/backup-request.json', 'current backup request'], ['data/system/restore-request.json', 'current request'], ['data/system/update-runner/authority', 'current authority'], ['data/system/erasure-ledger.json', '{"entries":[]}']])
            assert.equal(await readFile(path.join(f.root, name!), 'utf8'), value);
        await f.ports.restoreFiles(f.plan);
        assert.equal((await f.ports.verifyFiles(f.plan)).verified, true);
    }
    finally {
        await f.dispose();
    }
});
test('changed dump or manifest, unknown file and mismatched target roots fail before replacement', async () => {
    const f = await fixture();
    try {
        await assert.rejects(f.ports.restoreFiles({ ...f.plan, restoreRoots: [f.storageRoot] }), { code: 'RESTORE_FILE_BINDING_MISMATCH' });
        await f.put('backup/unlisted', 'unlisted');
        await assert.rejects(f.ports.restoreFiles(f.plan), { code: 'RESTORE_BACKUP_CONTENT_MISMATCH' });
        await rm(path.join(f.backupRoot, 'unlisted'));
        await f.put('backup/database/database.dump', 'changed dump');
        await assert.rejects(f.ports.restoreFiles(f.plan), { code: 'RESTORE_BACKUP_CONTENT_MISMATCH' });
        assert.equal(await readFile(path.join(f.storageRoot, 'stale'), 'utf8'), 'remove me');
    }
    finally {
        await f.dispose();
    }
});
test('current erasure ledger cannot be rolled back or bypassed with a valid old backup', async () => {
    const f = await fixture();
    try {
        await f.put('data/system/erasure-ledger.json', '{"entries":[{"completedAt":"2026-12-25T00:00:00.000Z"}]}');
        await assert.rejects(f.ports.restoreFiles(f.plan), { code: 'RESTORE_ERASURE_REPLAY_REQUIRED' });
        assert.equal(await readFile(path.join(f.storageRoot, 'stale'), 'utf8'), 'remove me');
    }
    finally {
        await f.dispose();
    }
});
test('redirected source or destination is refused without touching the outside tree', async () => {
    const f = await fixture();
    try {
        await f.put('outside/keep', 'outside data');
        await symlink(path.join(f.root, 'outside'), path.join(f.storageRoot, 'redirect'));
        await assert.rejects(f.ports.restoreFiles(f.plan), { code: 'RESTORE_FILE_UNSAFE' });
        assert.equal(await readFile(path.join(f.root, 'outside/keep'), 'utf8'), 'outside data');
        await rm(path.join(f.storageRoot, 'redirect'));
        await symlink(path.join(f.root, 'outside'), path.join(f.backupRoot, 'redirect'));
        await assert.rejects(f.ports.verifyBackup(f.plan), { code: 'RESTORE_FILE_UNSAFE' });
    }
    finally {
        await f.dispose();
    }
});
test('the existing nested RUN_SYSTEM storage layout is replaced once while runtime host routing remains authoritative', async () => {
    const f = await fixture();
    try {
        const runtime = path.join(f.root, 'runtime'), nested = path.join(runtime, 'storage');
        await mkdir(runtime);
        const { rename } = await import('node:fs/promises');
        await rename(f.storageRoot, nested);
        await f.put('backup/run-system/runtime-file', 'saved runtime');
        await f.put('backup/run-system/storage/media/document', 'restored document');
        await f.put('backup/run-system/system/database-routing.json', 'old routing');
        await f.put('runtime/system/database-routing.json', 'current routing');
        for (const [name, value] of [['run-system/runtime-file', 'saved runtime'], ['run-system/storage/media/document', 'restored document'], ['run-system/system/database-routing.json', 'old routing']])
            f.manifest.files.push({ path: name!, sizeBytes: Buffer.byteLength(value!), sha256: sha(value!) });
        await writeFile(f.mf, JSON.stringify(f.manifest));
        const plan = { ...f.plan, manifestHash: sha(await readFile(f.mf)), restoreRoots: [nested, f.configurationRoot, runtime] };
        const port = createRestoreFilesPort({ backupRoot: f.backupRoot, storageRoot: nested, configurationRoot: f.configurationRoot, runSystemRoot: runtime });
        await port.restoreFiles(plan);
        assert.equal((await port.verifyFiles(plan)).verified, true);
        assert.equal(await readFile(path.join(nested, 'media/document'), 'utf8'), 'restored document');
        assert.equal(await readFile(path.join(runtime, 'system/database-routing.json'), 'utf8'), 'current routing');
    }
    finally {
        await f.dispose();
    }
});
test('empty filesystem prefixes still enforce and verify the configured runtime owner', async () => {
    const f = await fixture();
    try {
        await rm(path.join(f.backupRoot, 'storage'), { recursive: true });
        await rm(path.join(f.backupRoot, 'configuration'), { recursive: true });
        f.manifest.files = f.manifest.files.filter(file => file.path.startsWith('database/'));
        await writeFile(f.mf, JSON.stringify(f.manifest));
        const plan = { ...f.plan, manifestHash: sha(await readFile(f.mf)) };
        const owner = await stat(f.storageRoot);
        const port = createRestoreFilesPort({ backupRoot: f.backupRoot, storageRoot: f.storageRoot, configurationRoot: f.configurationRoot, runtimeUid: owner.uid, runtimeGid: owner.gid });
        await port.restoreFiles(plan);
        assert.equal((await port.verifyFiles(plan)).verified, true);
        const wrongOwner = createRestoreFilesPort({ backupRoot: f.backupRoot, storageRoot: f.storageRoot, configurationRoot: f.configurationRoot, runtimeUid: owner.uid + 1 });
        await assert.rejects(wrongOwner.verifyFiles(plan), { code: 'RESTORE_FILE_OWNER_MISMATCH' });
        if (typeof process.getuid === 'function' && process.getuid() !== 0)
            await assert.rejects(wrongOwner.restoreFiles(plan), (error: NodeJS.ErrnoException) => ['EPERM', 'EINVAL'].includes(error.code ?? ''));
        else {
            await wrongOwner.restoreFiles(plan);
            assert.equal((await wrongOwner.verifyFiles(plan)).verified, true);
        }
    } finally { await f.dispose(); }
});
test('a running supervisor lock and active controller/program slots are never rolled back', async () => {
    const f = await fixture();
    try {
        const runSystemRoot = path.join(f.root, 'run');
        for (const [prefix, tail] of [['configuration', '.bonni-source-update/control-center/supervisor.lock.json'], ['configuration', 'custom-control/active.json'], ['run-system', 'controller/active.json'], ['run-system', 'program-slots/active/receipt.json']]) {
            const relative = `${prefix}/${tail}`;
            await f.put(`backup/${relative}`, 'old authority');
            f.manifest.files.push({ path: relative, sizeBytes: Buffer.byteLength('old authority'), sha256: sha('old authority') });
            await f.put(`${prefix === 'configuration' ? 'config' : 'run'}/${tail}`, 'current authority');
        }
        await writeFile(f.mf, JSON.stringify(f.manifest));
        const lock = path.join(f.configurationRoot, '.bonni-source-update/control-center/supervisor.lock.json'), identity = await stat(lock);
        const plan = { ...f.plan, manifestHash: sha(await readFile(f.mf)), restoreRoots: [...f.plan.restoreRoots, runSystemRoot] };
        const port = createRestoreFilesPort({ backupRoot: f.backupRoot, storageRoot: f.storageRoot, configurationRoot: f.configurationRoot, runSystemRoot, controllerRoot: path.join(f.configurationRoot, 'custom-control') });
        await port.restoreFiles(plan);
        assert.equal((await port.verifyFiles(plan)).verified, true);
        assert.equal((await stat(lock)).ino, identity.ino);
        for (const filename of [lock, path.join(f.configurationRoot, 'custom-control/active.json'), path.join(runSystemRoot, 'controller/active.json'), path.join(runSystemRoot, 'program-slots/active/receipt.json')])
            assert.equal(await readFile(filename, 'utf8'), 'current authority');
        const unsafe = createRestoreFilesPort({ backupRoot: f.backupRoot, storageRoot: f.storageRoot, configurationRoot: f.configurationRoot, runSystemRoot, controllerRoot: f.configurationRoot });
        await assert.rejects(unsafe.verifyBackup(plan), { code: 'RESTORE_CONTROLLER_ROOT_OVERLAP' });
    } finally { await f.dispose(); }
});
