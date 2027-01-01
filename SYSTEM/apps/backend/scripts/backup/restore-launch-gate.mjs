import { createHash } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePersistentStorageRoot } from '../storage/persistent-storage-root.mjs';
const backendDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fail = code => { throw Object.assign(new Error(code), { code }); };
function regularJson(file, publicFile = false) {
    let fd;
    try {
        fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        const s = fstatSync(fd), named = lstatSync(file);
        if (!s.isFile() || named.isSymbolicLink() || s.nlink !== 1 || s.size < 2 || s.size > 64 * 1024 || s.dev !== named.dev || s.ino !== named.ino)
            fail('RESTORE_LAUNCH_GATE_UNSAFE');
        if (publicFile) {
            const parent = path.dirname(file), p = lstatSync(parent);
            if (s.mode & 0o022 || p.mode & 0o022 || p.isSymbolicLink() || realpathSync(parent) !== path.resolve(parent)
                || typeof process.getuid === 'function' && s.uid !== 0 && s.uid !== process.getuid())
                fail('RESTORE_LAUNCH_GATE_UNSAFE');
        }
        const data = readFileSync(fd), after = fstatSync(fd), current = lstatSync(file);
        if (after.ino !== s.ino || after.size !== s.size || after.mtimeMs !== s.mtimeMs || current.ino !== s.ino || current.dev !== s.dev)
            fail('RESTORE_LAUNCH_GATE_CHANGED');
        const value = JSON.parse(data.toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value))
            fail('RESTORE_LAUNCH_GATE_INVALID');
        return value;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    }
    finally {
        if (fd !== undefined)
            closeSync(fd);
    }
}
function readEnvironment(backendRoot, environment) {
    const filename = path.join(backendRoot, '.env');
    let local = {};
    try {
        local = createRequire(import.meta.url)('dotenv').parse(readFileSync(filename));
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    return { ...local, ...environment };
}
export function inspectRestoreBootStateSync({ backendRoot = backendDefault, environment = process.env, currentDirectory = backendRoot } = {}) {
    const effective = readEnvironment(backendRoot, environment), productRoot = path.resolve(effective.BONNI_PRODUCT_ROOT || path.resolve(backendRoot, '../..'));
    const runInstall = path.resolve(effective.BONNI_RUN_INSTALL_ROOT || path.join(productRoot, 'RUN_INSTALL'));
    const localGate = path.join(runInstall, 'state', 'restore-launch.json');
    const inbox = path.join(resolvePersistentStorageRoot({ environment: effective, currentDirectory }), 'system');
    for (const root of [inbox, '/run/bonni-restore/requests']) {
        for (const name of ['restore-request.json', 'backup-request.json']) {
            if (regularJson(path.join(root, name)))
                return { state: 'blocked', handoffRequired: true, reason: 'RESTORE_PENDING_REQUIRES_SUPERVISOR' };
        }
    }
    const candidates = [localGate, '/run/bonni-restore/launch-gate.json'];
    let completed = false;
    for (const filename of [...new Set(candidates)]) {
        const gate = regularJson(filename, true);
        if (!gate)
            continue;
        if (gate.schemaVersion !== 1 || !['blocked', 'completed'].includes(gate.phase) || !/^[a-f0-9]{64}$/.test(gate.planHash || '')
            || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(gate.opId || ''))
            fail('RESTORE_LAUNCH_GATE_INVALID');
        if (gate.phase !== 'completed')
            return { state: 'blocked', handoffRequired: true, reason: 'RESTORE_COMPLETION_REQUIRED' };
        const programs = [...new Set([...(gate.programSha256 ? [gate.programSha256] : []), ...(Array.isArray(gate.allowedProgramSha256) ? gate.allowedProgramSha256 : [])])];
        if (!programs.length || programs.length > 16 || programs.some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)))
            fail('RESTORE_LAUNCH_PROGRAM_REQUIRED');
        const manifest = path.resolve(backendRoot, '../../CORE-INTEGRITY.json');
        const s = lstatSync(manifest);
        if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > 32 * 1024 * 1024)
            fail('RESTORE_LAUNCH_PROGRAM_INVALID');
        if (!programs.includes(createHash('sha256').update(readFileSync(manifest)).digest('hex')))
            fail('RESTORE_LAUNCH_PROGRAM_MISMATCH');
        completed = true;
    }
    return { state: completed ? 'completed' : 'clear', handoffRequired: false };
}
export function assertRestoreBootAllowedSync(options) { const state = inspectRestoreBootStateSync(options); if (state.handoffRequired)
    fail(state.reason); return state; }
