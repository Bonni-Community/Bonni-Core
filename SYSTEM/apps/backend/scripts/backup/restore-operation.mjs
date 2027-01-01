import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = /^[a-f0-9]{64}$/;
const phases = new Set(['prepared', 'fenced', 'staging', 'cohorts-completed', 'files-restored', 'published', 'completed']);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const inside = (a, b) => { const r = path.relative(b, a); return r === '' || r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r); };
function canonical(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean')
        return JSON.stringify(value);
    if (typeof value === 'number' && Number.isSafeInteger(value))
        return String(value);
    if (Array.isArray(value))
        return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
        return '{' + Object.keys(value).sort().map(key => {
            if (/^(?:password|connectionString|maintenanceUrl|databaseUrl|dsn)$/i.test(key))
                fail('RESTORE_SECRET_IN_JOURNAL');
            return JSON.stringify(key) + ':' + canonical(value[key]);
        }).join(',') + '}';
    fail('RESTORE_PLAN_INVALID');
}
export function restorePlanHash(plan) { return createHash('sha256').update(canonical(plan)).digest('hex'); }
function checkPlan(plan) {
    if (!plan || typeof plan !== 'object')
        fail('RESTORE_PLAN_INVALID');
    canonical(plan);
    if (plan.schemaVersion !== 1 || !uuid.test(plan.opId) || !digest.test(plan.manifestHash) || !/^backup-[a-zA-Z0-9._-]{4,120}$/.test(plan.backupId)
        || !Array.isArray(plan.targets) || !plan.targets.length || plan.targets.length > 128 || !Array.isArray(plan.restoreRoots) || !plan.restoreRoots.length
        || plan.restoreRoots.some(root => typeof root !== 'string' || !path.isAbsolute(root) || root === path.parse(root).root))
        fail('RESTORE_PLAN_INVALID');
    const keys = new Set();
    for (const target of plan.targets) {
        if (!target || !/^[a-zA-Z0-9._-]{1,100}$/.test(target.key) || keys.has(target.key))
            fail('RESTORE_TARGET_INVALID');
        keys.add(target.key);
    }
    return plan;
}
async function syncDirectory(directory) { const h = await fs.open(directory, 'r'); try {
    await h.sync();
}
finally {
    await h.close();
} }
async function safeRoot(controlRoot, plan, create) {
    if (typeof controlRoot !== 'string' || !path.isAbsolute(controlRoot) || controlRoot === path.parse(controlRoot).root)
        fail('RESTORE_CONTROL_ROOT_INVALID');
    for (const root of [...plan.restoreRoots, ...(plan.backupRoot ? [plan.backupRoot] : [])])
        if (inside(controlRoot, root) || inside(root, controlRoot))
            fail('RESTORE_CONTROL_ROOT_OVERLAP');
    if (create)
        await fs.mkdir(controlRoot, { recursive: true, mode: 0o700 });
    const s = await fs.lstat(controlRoot);
    if (!s.isDirectory() || s.isSymbolicLink() || s.mode & 0o077 || typeof process.getuid === 'function' && s.uid !== process.getuid() && s.uid !== 0)
        fail('RESTORE_CONTROL_ROOT_UNSAFE');
    if (await fs.realpath(controlRoot) !== path.resolve(controlRoot))
        fail('RESTORE_CONTROL_ROOT_UNSAFE');
    return controlRoot;
}
async function readRecord(file) {
    let h;
    try {
        h = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        const s = await h.stat();
        if (!s.isFile() || s.nlink !== 1 || s.mode & 0o077 || s.size < 2 || s.size > 8 * 1024 * 1024 || typeof process.getuid === 'function' && s.uid !== process.getuid() && s.uid !== 0)
            fail('RESTORE_JOURNAL_UNSAFE');
        return JSON.parse(await h.readFile('utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    }
    finally {
        await h?.close();
    }
}
async function atomicRecord(file, value) {
    const content = JSON.stringify(value, null, 2) + '\n';
    if (Buffer.byteLength(content) > 8 * 1024 * 1024)
        fail('RESTORE_JOURNAL_TOO_LARGE');
    const tmp = file + '.' + randomUUID() + '.tmp';
    const h = await fs.open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
        await h.writeFile(content);
        await h.sync();
    }
    finally {
        await h.close();
    }
    await fs.rename(tmp, file);
    await syncDirectory(path.dirname(file));
}
function checkRecord(record) {
    if (!record || record.schemaVersion !== 1 || !phases.has(record.phase) || !Array.isArray(record.staged) || !record.plan || restorePlanHash(checkPlan(record.plan)) !== record.planHash)
        fail('RESTORE_JOURNAL_INVALID');
    if (['staging', 'cohorts-completed', 'files-restored', 'published', 'completed'].includes(record.phase) && (record.safety?.verified !== true || record.safety.planHash !== record.planHash))
        fail('RESTORE_SAFETY_BACKUP_INVALID');
    const keys = new Set();
    for (const entry of record.staged) {
        if (!entry || !record.plan.targets.some(target => target.key === entry.key) || keys.has(entry.key))
            fail('RESTORE_JOURNAL_INVALID');
        keys.add(entry.key);
    }
    if (['files-restored', 'published', 'completed'].includes(record.phase) && (keys.size !== record.plan.targets.length || record.files?.verified !== true || record.files.manifestHash !== record.plan.manifestHash))
        fail('RESTORE_JOURNAL_INVALID');
    if (['cohorts-completed', 'files-restored', 'published', 'completed'].includes(record.phase) && (keys.size !== record.plan.targets.length || record.cohorts?.verified !== true || record.cohorts.planHash !== record.planHash))
        fail('RESTORE_COHORT_COMPLETION_REQUIRED');
    if (record.phase === 'completed' && (record.completion?.verified !== true || record.completion.planHash !== record.planHash))
        fail('RESTORE_JOURNAL_INVALID');
    return record;
}
/** All mutation ports belong to the private supervisor/maintenance process.
 * No booleans or callbacks supplied by HTTP can confer restore authority. */
export async function executeRestoreOperation({ controlRoot, plan, driver, verifyBackup, verifyWritersStopped, restoreFiles, verifyFiles, ensureSafetyBackup, completeCohorts, afterCheckpoint }) {
    checkPlan(plan);
    await safeRoot(controlRoot, plan, true);
    for (const name of ['acquire', 'publicationState', 'fence', 'stage', 'publish', 'verify'])
        if (typeof driver?.[name] !== 'function')
            fail('RESTORE_DRIVER_INCOMPLETE');
    for (const port of [verifyBackup, verifyWritersStopped, restoreFiles, verifyFiles, ensureSafetyBackup, completeCohorts])
        if (typeof port !== 'function')
            fail('RESTORE_PORT_REQUIRED');
    const planHash = restorePlanHash(plan), file = path.join(controlRoot, 'active-operation.json'), bound = { ...plan, planHash };
    const release = await driver.acquire(bound);
    if (typeof release !== 'function')
        fail('RESTORE_DRIVER_LOCK_REQUIRED');
    try {
        let state = await readRecord(file);
        if (state) {
            checkRecord(state);
            if (state.planHash !== planHash) {
                if (state.phase !== 'completed')
                    fail('RESTORE_OPERATION_ALREADY_ACTIVE');
                const history = path.join(controlRoot, 'completed-' + state.plan.opId + '.json'), previous = await readRecord(history);
                if (previous && checkRecord(previous).planHash !== state.planHash)
                    fail('RESTORE_HISTORY_CONFLICT');
                if (!previous)
                    await atomicRecord(history, state);
                state = null;
            }
        }
        if (!state)
            state = { schemaVersion: 1, plan, planHash, phase: 'prepared', staged: [] };
        const checkpoint = async (patch) => { state = { ...state, ...patch, updatedAt: new Date().toISOString() }; checkRecord(state); await atomicRecord(file, state); await afterCheckpoint?.(structuredClone(state)); };
        await checkpoint({});
        const published = await driver.publicationState(bound, state.staged);
        if (!['original', 'publishing', 'published'].includes(published))
            fail('RESTORE_PUBLICATION_AMBIGUOUS');
        // Catalog commit can succeed before the outer checkpoint. Never replay a
        // dump or filesystem copy over data accepted after that commit.
        if (published === 'published' || published === 'publishing') {
            if (!['files-restored', 'published', 'completed'].includes(state.phase))
                fail('RESTORE_PUBLICATION_WITHOUT_FILE_PROOF');
            if (published === 'publishing')
                await driver.publish(bound, state.staged);
            const completion = await driver.verify(bound, state.staged);
            if (completion?.verified !== true || completion.planHash !== planHash)
                fail('RESTORE_COMPLETION_INVALID');
            await checkpoint({ phase: 'completed', completion });
            return state;
        }
        if (['published', 'completed'].includes(state.phase))
            fail('RESTORE_PUBLISHED_BINDING_LOST');
        await verifyBackup(bound);
        await verifyWritersStopped(bound);
        await driver.fence(bound);
        await checkpoint({ phase: 'fenced' });
        const safety = await ensureSafetyBackup(bound, state.safety);
        if (safety?.verified !== true || safety.planHash !== planHash)
            fail('RESTORE_SAFETY_BACKUP_INVALID');
        await checkpoint({ safety });
        for (const target of plan.targets) {
            await verifyWritersStopped(bound);
            const staged = await driver.stage(bound, target);
            if (!staged || staged.key !== target.key)
                fail('RESTORE_STAGED_TARGET_INVALID');
            await checkpoint({ phase: 'staging', staged: [...state.staged.filter(entry => entry.key !== target.key), staged] });
        }
        const cohorts = await completeCohorts(bound, state.staged);
        if (cohorts?.verified !== true || cohorts.planHash !== planHash)
            fail('RESTORE_COHORT_COMPLETION_REQUIRED');
        await checkpoint({ phase: 'cohorts-completed', cohorts });
        await verifyWritersStopped(bound);
        await restoreFiles(bound);
        const files = await verifyFiles(bound);
        if (files?.verified !== true || files.manifestHash !== plan.manifestHash)
            fail('RESTORE_FILES_INVALID');
        await checkpoint({ phase: 'files-restored', files });
        await verifyWritersStopped(bound);
        await driver.publish(bound, state.staged);
        await checkpoint({ phase: 'published' });
        const completion = await driver.verify(bound, state.staged);
        if (completion?.verified !== true || completion.planHash !== planHash)
            fail('RESTORE_COMPLETION_INVALID');
        await checkpoint({ phase: 'completed', completion });
        return state;
    }
    finally {
        await release();
    }
}
/** Must run before bootstrap/migrations and every managed relaunch. Only an
 * actual database-bound completion proof can permit a post-restore launch. */
export async function assertRestoreLaunchAllowed({ controlRoot, restoreRoots, verifyCompleted }) {
    let state;
    try {
        await fs.access(controlRoot);
        await safeRoot(controlRoot, { restoreRoots }, false);
        state = await readRecord(path.join(controlRoot, 'active-operation.json'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { required: false };
        throw error;
    }
    if (!state)
        return { required: false };
    checkRecord(state);
    if (state.phase !== 'completed' || typeof verifyCompleted !== 'function')
        fail('RESTORE_COMPLETION_REQUIRED');
    const proof = await verifyCompleted({ ...state.plan, planHash: state.planHash }, state.staged);
    if (proof?.verified !== true || proof.planHash !== state.planHash)
        fail('RESTORE_COMPLETION_INVALID');
    return { required: true, opId: state.plan.opId, planHash: state.planHash };
}
