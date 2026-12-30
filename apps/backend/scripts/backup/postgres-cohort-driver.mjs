import { restorePlanHash } from './restore-operation.mjs';
import { createPostgresRestoreDriver, createPostgresBackupDriver } from './postgres-restore-driver.mjs';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const keyPattern = /^[a-z][a-z0-9_-]{0,62}$/;
/** Coordinates independent PostgreSQL clusters without pretending that their
 * catalogs share one transaction. All shadow data and files must be verified
 * before the first publication. A partial publication resumes forward only. */
function cohort(options, backup) {
    if (!options.maintenanceProfiles || typeof options.maintenanceProfiles !== 'object' || Array.isArray(options.maintenanceProfiles))
        fail('RESTORE_COHORT_PROFILES_INVALID');
    const configurations = Object.entries(options.maintenanceProfiles);
    if (!configurations.length || configurations.length > 32 || configurations.some(([key, value]) => !keyPattern.test(key) || !value || typeof value !== 'object'))
        fail('RESTORE_COHORT_PROFILES_INVALID');
    let active = null;
    const drivers = new Map(configurations.map(([clusterKey, config]) => [clusterKey, (options.driverFactory || (backup ? createPostgresBackupDriver : createPostgresRestoreDriver))({ ...config,
            ...(!backup ? { deferRelease: true } : {}),
            checkpoint: options.checkpoint ? event => options.checkpoint({ ...event, clusterKey }) : undefined,
            ...(!backup && options.beforeReceipt ? { beforeReceipt: context => options.beforeReceipt({ ...context, plan: active?.plan ?? context.plan, clusterKey }) } : {}) })]));
    function groups(targets) {
        if (!Array.isArray(targets) || !targets.length)
            fail('RESTORE_COHORT_TARGETS_INVALID');
        const result = new Map(), keys = new Set();
        for (const target of targets) {
            if (!target || !drivers.has(target.clusterKey) || keys.has(target.key))
                fail('RESTORE_COHORT_TARGETS_INVALID');
            keys.add(target.key);
            if (!result.has(target.clusterKey))
                result.set(target.clusterKey, []);
            result.get(target.clusterKey).push(target);
        }
        return result;
    }
    function parts(plan) { return [...groups(plan.targets)].map(([key, targets]) => ({ key, driver: drivers.get(key), plan: { ...plan, targets } })).sort((a, b) => a.plan.targets[0].clusterId.localeCompare(b.plan.targets[0].clusterId) || a.key.localeCompare(b.key)); }
    function owned(plan) { if (!active || active.signature !== restorePlanHash(plan) || active.plan.opId !== plan.opId || (backup ? active.plan.profileHash !== plan.profileHash : active.plan.planHash !== plan.planHash))
        fail('RESTORE_COHORT_LEASE_REQUIRED'); return parts(plan); }
    const forPart = (items, key) => items.filter(item => active.plan.targets.find(target => target.key === item.key)?.clusterKey === key);
    async function inspect(targets) {
        const output = [], actualClusters = new Set();
        for (const [clusterKey, inputs] of groups(targets)) {
            const bound = await drivers.get(clusterKey).inspect(inputs), ids = new Set(bound.map(item => item.clusterId));
            if (ids.size !== 1 || actualClusters.has(bound[0]?.clusterId))
                fail('RESTORE_DUPLICATE_CLUSTER_PROFILE');
            actualClusters.add(bound[0].clusterId);
            output.push(...bound.map(target => ({ ...target, clusterKey })));
        }
        return targets.map(target => output.find(item => item.key === target.key));
    }
    async function acquire(plan) {
        if (active)
            fail('RESTORE_COHORT_ALREADY_ACQUIRED');
        const releases = [];
        try {
            for (const part of parts(plan))
                releases.push(await part.driver.acquire(part.plan));
        }
        catch (error) {
            const failures = [];
            for (const release of releases.reverse()) {
                try { await release(); } catch (cleanup) { failures.push(cleanup); }
            }
            if (failures.length) throw new AggregateError([error, ...failures], 'RESTORE_COHORT_ACQUIRE_FAILED');
            throw error;
        }
        active = { plan, releases, signature: restorePlanHash(plan) };
        const lease = active;
        return async () => { if (active !== lease)
            return; active = null; const errors = []; for (const release of releases.reverse())
            try {
                await release();
            }
            catch (error) {
                errors.push(error);
            } if (errors.length)
            throw new AggregateError(errors, 'RESTORE_COHORT_RELEASE_FAILED'); };
    }
    async function publicationState(plan, staged) {
        const states = [];
        for (const part of owned(plan))
            states.push(await part.driver.publicationState(part.plan, forPart(staged, part.key)));
        if (states.every(state => state === 'original'))
            return 'original';
        if (states.every(state => state === 'published')) {
            const releases = [];
            for (const part of owned(plan))
                releases.push(await part.driver.releaseState(part.plan, forPart(staged, part.key)));
            return releases.every(state => state === 'released') ? 'published' : 'publishing';
        }
        if (states.every(state => ['published', 'original'].includes(state)))
            return 'publishing';
        fail('RESTORE_COHORT_STATE_INVALID');
    }
    async function fence(plan) { for (const part of owned(plan))
        await part.driver.fence(part.plan); }
    async function stage(plan, target) { const part = owned(plan).find(item => item.key === target.clusterKey); if (!part || !part.plan.targets.some(item => item.key === target.key))
        fail('RESTORE_COHORT_TARGET_INVALID'); return part.driver.stage(part.plan, target); }
    async function publish(plan, staged) {
        const list = owned(plan);
        if (staged.length !== plan.targets.length)
            fail('RESTORE_COHORT_STAGED_INCOMPLETE');
        // Re-inspect every cluster before committing any remaining catalog.
        for (const part of list)
            await part.driver.publicationState(part.plan, forPart(staged, part.key));
        for (const part of list) {
            const saved = forPart(staged, part.key), state = await part.driver.publicationState(part.plan, saved);
            if (state === 'original')
                await part.driver.publish(part.plan, saved);
            else
                await part.driver.verifyPublication(part.plan, saved);
        }
        // Every cluster now has the new names and verified staged data. Only then
        // may any original credential reconnect; unreleased clusters stay closed.
        for (const part of list) {
            const proof = await part.driver.verifyPublication(part.plan, forPart(staged, part.key));
            if (proof?.verified !== true || proof.planHash !== plan.planHash)
                fail('RESTORE_COHORT_PUBLICATION_INVALID');
        }
        for (const part of list)
            await part.driver.releasePublished(part.plan, forPart(staged, part.key));
    }
    async function verify(plan, staged) { const proofs = []; for (const part of owned(plan))
        proofs.push({ clusterKey: part.key, proof: await part.driver.verify(part.plan, forPart(staged, part.key)) }); if (proofs.some(item => item.proof?.verified !== true || item.proof.planHash !== plan.planHash))
        fail('RESTORE_COHORT_PROOF_INVALID'); return { verified: true, planHash: plan.planHash, opId: plan.opId, clusters: proofs }; }
    async function snapshot(plan, target, output) { const part = owned(plan).find(item => item.key === target.clusterKey); if (!part)
        fail('RESTORE_COHORT_TARGET_INVALID'); return part.driver.snapshot(part.plan, target, output); }
    async function verifyBackups(plan, receipts) { const proofs = []; for (const part of owned(plan))
        proofs.push({ clusterKey: part.key, proof: await part.driver.verify(part.plan, forPart(receipts, part.key)) }); if (proofs.some(item => item.proof?.verified !== true))
        fail('RESTORE_COHORT_PROOF_INVALID'); return { verified: true, opId: plan.opId, profileHash: plan.profileHash, planHash: restorePlanHash(plan), clusters: proofs }; }
    async function releaseOriginalConnections(plan) { for (const part of owned(plan))
        await part.driver.releaseOriginalConnections(part.plan); }
    return backup ? { inspect, acquire, fence, snapshot, verify: verifyBackups, releaseOriginalConnections } : { inspect, acquire, publicationState, fence, stage, publish, verify, snapshot };
}
export function createPostgresCohortRestoreDriver(options) { return cohort(options, false); }
export function createPostgresCohortBackupDriver(options) { return cohort(options, true); }
