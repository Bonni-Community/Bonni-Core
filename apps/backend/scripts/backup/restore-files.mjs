import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {resolveRestoreLayout} from './core-x-restore-layout.mjs';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const inside = (a, b) => { const r = path.relative(b, a); return r === '' || r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r); };
const hash = async (file) => { const h = createHash('sha256'); for await (const chunk of createReadStream(file))
    h.update(chunk); return h.digest('hex'); };
const relative = value => typeof value === 'string' && value.length > 0 && value.length <= 2048 && !/[\x00-\x1f\\]/.test(value) && !path.posix.isAbsolute(value) && value.split('/').every(p => p && p !== '.' && p !== '..');
async function directory(root, create = false) { if (!path.isAbsolute(root) || root === path.parse(root).root)
    fail('RESTORE_FILE_ROOT_INVALID'); if (create)
    await fs.mkdir(root, { recursive: true, mode: 0o700 }); const s = await fs.lstat(root); if (!s.isDirectory() || s.isSymbolicLink() || await fs.realpath(root) !== path.resolve(root))
    fail('RESTORE_FILE_ROOT_UNSAFE'); }
async function inventory(root, protectedPaths = []) {
    const result = [];
    async function walk(current) {
        if (protectedPaths.some(p => inside(current, p)))
            return;
        const s = await fs.lstat(current);
        if (s.isSymbolicLink() || !s.isDirectory() && !s.isFile() || s.isFile() && s.nlink !== 1)
            fail('RESTORE_FILE_UNSAFE');
        if (s.isFile()) {
            result.push({ path: path.relative(root, current).replaceAll('\\', '/'), sizeBytes: s.size, sha256: await hash(current) });
            return;
        }
        for (const name of (await fs.readdir(current)).sort())
            await walk(path.join(current, name));
    }
    await walk(root);
    return result.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
async function clear(root, protectedPaths) {
    const s = await fs.lstat(root);
    if (s.isSymbolicLink())
        fail('RESTORE_FILE_UNSAFE');
    for (const name of await fs.readdir(root)) {
        const current = path.join(root, name);
        if (protectedPaths.some(p => inside(current, p)))
            continue;
        if (protectedPaths.some(p => inside(p, current))) {
            const st = await fs.lstat(current);
            if (!st.isDirectory() || st.isSymbolicLink())
                fail('RESTORE_FILE_UNSAFE');
            await clear(current, protectedPaths);
        }
        else
            await fs.rm(current, { recursive: true, force: true });
    }
}
async function copyTree(source, destination, protectedPaths, owner) {
    if (protectedPaths.some(p => inside(destination, p)))
        return;
    const s = await fs.lstat(source);
    if (s.isSymbolicLink() || !s.isDirectory() && !s.isFile() || s.isFile() && s.nlink !== 1)
        fail('RESTORE_FILE_UNSAFE');
    if (s.isDirectory()) {
        await fs.mkdir(destination, { recursive: true, mode: s.mode & 0o777 });
        for (const name of await fs.readdir(source))
            await copyTree(path.join(source, name), path.join(destination, name), protectedPaths, owner);
    }
    else {
        await fs.copyFile(source, destination);
        const h = await fs.open(destination, 'r');
        try {
            await h.sync();
        }
        finally {
            await h.close();
        }
    }
    await fs.chmod(destination, s.mode & 0o777);
    const uid = owner.uid ?? s.uid, gid = owner.gid ?? s.gid, actual = await fs.stat(destination);
    if (actual.uid !== uid || actual.gid !== gid)
        await fs.chown(destination, uid, gid);
    if (s.isDirectory()) {
        const h = await fs.open(destination, 'r');
        try {
            await h.sync();
        }
        finally {
            await h.close();
        }
    }
}
/** Sources and destinations come from the private frozen host profile, never
 * from HTTP. Host control/routing and the erasure ledger cannot be rolled back. */
export function createRestoreFilesPort({ backupRoot, storageRoot, configurationRoot, runSystemRoot, controllerRoot, runtimeUid, runtimeGid, layout }) {
    for (const value of [runtimeUid, runtimeGid]) {
        if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
            fail('RESTORE_FILE_OWNER_INVALID');
    }
    const mappings = [{ prefix: 'storage', root: storageRoot, protected: ['system/backups', 'system/backup-request.json', 'system/restore-request.json', 'system/restore-result.json', 'system/erasure-ledger.json', 'system/locks', 'system/update-runner', 'system/update-center'] },
        { prefix: 'configuration', root: configurationRoot, protected: ['.bonni-source-update'] }];
    if (runSystemRoot)
        mappings.push({ prefix: 'run-system', root: runSystemRoot, protected: resolveRestoreLayout({layout,storageRoot,configurationRoot,runSystemRoot,backupRoot:path.join(storageRoot,'system','backups'),runtimeUid,runtimeGid}).runSystemProtected });
    const protection = m => [...m.protected.map(p => path.join(m.root, p)), ...(controllerRoot && inside(controllerRoot, m.root) ? [controllerRoot] : []), ...(inside(backupRoot, m.root) ? [backupRoot] : []), ...mappings.filter(n => n !== m && inside(n.root, m.root)).map(n => n.root)];
    function checkBinding(plan) {
        if (plan.backupRoot !== backupRoot || !Array.isArray(plan.restoreRoots) || plan.restoreRoots.length !== mappings.length || mappings.some(m => !plan.restoreRoots.includes(m.root)))
            fail('RESTORE_FILE_BINDING_MISMATCH');
        for (const m of mappings) {
            if (controllerRoot && (!path.isAbsolute(controllerRoot) || inside(m.root, controllerRoot)))
                fail('RESTORE_CONTROLLER_ROOT_OVERLAP');
            if (inside(m.root, backupRoot))
                fail('RESTORE_FILE_ROOT_OVERLAP');
            for (const n of mappings)
                if (m !== n && (m.root === n.root || inside(m.root, n.root) && n.prefix !== 'run-system' || inside(n.root, m.root) && m.prefix !== 'run-system'))
                    fail('RESTORE_FILE_ROOT_OVERLAP');
        }
    }
    async function verifyBackup(plan) {
        checkBinding(plan);
        await directory(backupRoot);
        const mf = path.join(backupRoot, 'manifest.json'), st = await fs.lstat(mf);
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size < 2 || st.size > 128 * 1024 * 1024 || await hash(mf) !== plan.manifestHash)
            fail('RESTORE_MANIFEST_INVALID');
        const manifest = JSON.parse(await fs.readFile(mf, 'utf8'));
        if (manifest.status !== 'completed' || !Array.isArray(manifest.files) || !manifest.files.length
            || (manifest.id !== plan.backupId && manifest.backupId !== plan.backupId) || !Number.isFinite(Date.parse(manifest.createdAt)))
            fail('RESTORE_MANIFEST_INVALID');
        const expected = [], seen = new Set();
        for (const f of manifest.files) {
            if (!relative(f.path) || seen.has(f.path))
                fail('RESTORE_MANIFEST_INVALID');
            seen.add(f.path);
            if (f.kind === 'directory')
                continue;
            if (!Number.isSafeInteger(f.sizeBytes) || f.sizeBytes < 0 || !/^[a-f0-9]{64}$/.test(f.sha256))
                fail('RESTORE_MANIFEST_INVALID');
            expected.push({ path: f.path, sizeBytes: f.sizeBytes, sha256: f.sha256 });
        }
        const actual = (await inventory(backupRoot)).filter(f => f.path !== 'manifest.json');
        expected.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
        if (JSON.stringify(actual) !== JSON.stringify(expected))
            fail('RESTORE_BACKUP_CONTENT_MISMATCH');
        for (const target of plan.targets) {
            const rel = path.relative(backupRoot, target.dumpPath).replaceAll('\\', '/');
            if (!relative(rel) || !expected.some(f => f.path === rel && f.sha256 === target.dumpSha256 && f.sizeBytes > 0))
                fail('RESTORE_DUMP_BINDING_MISMATCH');
        }
        const ledgerFile = path.join(storageRoot, 'system', 'erasure-ledger.json');
        try {
            const ledger = JSON.parse(await fs.readFile(ledgerFile, 'utf8'));
            if (!Array.isArray(ledger.entries) || ledger.entries.some(e => !Number.isFinite(Date.parse(e.completedAt)) || Date.parse(e.completedAt) >= Date.parse(manifest.createdAt)))
                fail('RESTORE_ERASURE_REPLAY_REQUIRED');
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
        return manifest;
    }
    async function restoreFiles(plan) {
        await verifyBackup(plan);
        for (const m of mappings) {
            await directory(m.root, true);
            const owner = await fs.stat(m.root);
            await inventory(m.root, protection(m));
            await clear(m.root, protection(m));
            const source = path.join(backupRoot, m.prefix);
            try {
                await directory(source);
                await copyTree(source, m.root, protection(m), { uid: runtimeUid ?? owner.uid, gid: runtimeGid ?? owner.gid });
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            const actual = await fs.lstat(m.root), uid = runtimeUid ?? owner.uid, gid = runtimeGid ?? owner.gid;
            if (actual.uid !== uid || actual.gid !== gid)
                await fs.chown(m.root, uid, gid);
        }
    }
    async function verifyFiles(plan) {
        const manifest = await verifyBackup(plan);
        for (const m of mappings) {
            await directory(m.root);
            const expected = manifest.files.filter(f => f.kind !== 'directory' && f.path.startsWith(m.prefix + '/')).map(f => ({ path: f.path.slice(m.prefix.length + 1), sizeBytes: f.sizeBytes, sha256: f.sha256 })).filter(f => !protection(m).some(p => inside(path.join(m.root, f.path), p))).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
            if (JSON.stringify(await inventory(m.root, protection(m))) !== JSON.stringify(expected))
                fail('RESTORE_FILES_MISMATCH');
            async function verifyOwner(current) {
                if (protection(m).some(p => inside(current, p))) return;
                const actual = await fs.lstat(current);
                if (runtimeUid !== undefined && actual.uid !== runtimeUid || runtimeGid !== undefined && actual.gid !== runtimeGid)
                    fail('RESTORE_FILE_OWNER_MISMATCH');
                if (actual.isDirectory()) {
                    for (const name of await fs.readdir(current))
                        await verifyOwner(path.join(current, name));
                }
            }
            if (runtimeUid !== undefined || runtimeGid !== undefined)
                await verifyOwner(m.root);
        }
        return { verified: true, manifestHash: plan.manifestHash };
    }
    return { verifyBackup, restoreFiles, verifyFiles };
}
