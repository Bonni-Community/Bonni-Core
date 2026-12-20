import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import express from 'express';
import { runWithVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
const VERSION = 'bonni.customer-access/v1';
const contexts = new AsyncLocalStorage();
const fail = (code, statusCode = 503) => { throw Object.assign(new Error(code), { code, statusCode }); };
const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(value);
export function validateCustomerAccessManifest(manifest) {
    const declared = manifest.dependsOn?.includes('core.customer-access'), metadata = manifest.metadata?.customerAccess;
    if (!declared && metadata === undefined)
        return [];
    return declared && manifest.key === 'app.worksapp' && manifest.dependsOn.includes('core.identities') &&
        metadata?.contractVersion === VERSION && Object.keys(metadata).length === 1 ? [] : ['Kundenzugang benötigt den ausdrücklich deklarierten Works- und Identitätsanschluss.'];
}
/** Module-owned booking tokens are verified by Works. Core verifies the Person
 * and supplies only reservation-level Hub access, never a user login or roles. */
export function createStagedCustomerAccessRuntime(moduleKey, manifest, options) {
    if (manifest.key !== moduleKey || !manifest.dependsOn?.includes('core.customer-access') || validateCustomerAccessManifest(manifest).length)
        fail('CUSTOMER_ACCESS_MANIFEST_INVALID');
    let active = false, disposed = false;
    const assertActive = () => { if (!active || disposed)
        fail('CUSTOMER_ACCESS_INACTIVE'); };
    return Object.freeze({
        runtime: Object.freeze({ contractVersion: VERSION,
            current() { const context = contexts.getStore(); if (!context || context.moduleKey !== moduleKey)
                return null; context.assertActive(); return { identityId: context.identityId, rentalId: context.rentalId, accountId: context.principalId }; },
            async run(input, work) {
                assertActive();
                if (!input || Object.keys(input).some(key => !['identityId', 'rentalId'].includes(key)) || !identifier(input.identityId) || !identifier(input.rentalId) || typeof work !== 'function')
                    fail('CUSTOMER_ACCESS_INPUT_INVALID', 400);
                // Capture the validated values before waiting for a lock or database.
                const identityId = input.identityId, rentalId = input.rentalId;
                return options.withWriteLock(async () => {
                    await options.assertPersonAvailable(identityId);
                    assertActive();
                    let requestActive = true;
                    const assertRequestActive = () => { assertActive(); if (!requestActive)
                        fail('CUSTOMER_ACCESS_INACTIVE'); };
                    const principalId = 'CUSTOMER_LINK:' + createHash('sha256').update(JSON.stringify([moduleKey, identityId, rentalId])).digest('hex');
                    const context = Object.freeze({ moduleKey, identityId, rentalId, principalId, prepared: new Set(), assertActive: assertRequestActive });
                    try {
                        return await contexts.run(context, () => runWithVerifiedRequestIdentity(null, async () => { const result = await work({ principalId }); assertRequestActive(); return result; }));
                    }
                    finally {
                        // AsyncLocalStorage survives in scheduled continuations. Those
                        // continuations must lose customer rights once this call ends.
                        requestActive = false;
                    }
                });
            },
        }),
        activate() { if (disposed)
            fail('CUSTOMER_ACCESS_INACTIVE'); active = true; },
        dispose() { active = false; disposed = true; },
    });
}
export function customerHubIdentity(moduleKey, operation) {
    const context = contexts.getStore();
    if (!context || context.moduleKey !== moduleKey || !['get', 'list', 'getStockItem', 'listStockItems', 'snapshot', 'prepare', 'finish'].includes(operation))
        return null;
    context.assertActive();
    return { accountId: context.principalId, permissions: ['hub.products.read', 'hub.stock.read', 'hub.stock.reserve'], assertCurrent: context.assertActive };
}
const customerJson = express.json({ limit: '256kb', inflate: false });
export const boundedCustomerJson = (req, res, next) => {
    if (/^\/api\/apps\/worksapp\/customer(?:\/|$)/i.test(req.path))
        customerJson(req, res, next);
    else
        next();
};
/** Reservation-only customers may update only their own rental and its safety
 * consequences. Existing material, workshop and other customers' claims stay fixed. */
export function customerInventoryContext(moduleKey) { const context = contexts.getStore(); if (!context || context.moduleKey !== moduleKey)
    return null; context.assertActive(); return context; }
export function guardCustomerReservation(moduleKey, input, snapshot, now = Date.now()) {
    const context = customerInventoryContext(moduleKey);
    if (!context)
        return false;
    if (input?.claimScope !== 'materials' || !Array.isArray(input.changes) || input.changes.length || !Array.isArray(input.claims))
        fail('HUB_PERMISSION_DENIED', 403);
    if (input.expectedRevision !== undefined && input.expectedRevision !== snapshot.revision)
        fail('HUB_INVENTORY_CHANGED', 409);
    const previous = (snapshot.claims || []).filter((claim) => claim.sourceModule === moduleKey && claim.scope === 'materials');
    const keys = ['rental:' + context.rentalId, 'rental-buffer:' + context.rentalId];
    const reference = previous.find((claim) => keys.includes(claim.key));
    if (!reference?.stockItemId)
        fail('HUB_PERMISSION_DENIED', 403);
    const related = (claim) => claim.stockItemId === reference.stockItemId && (keys.includes(claim.key) || claim.key === 'block:' + reference.stockItemId);
    const live = (claim) => !(claim.state === 'RESERVED' && !claim.inUse && claim.endsAt && Date.parse(claim.endsAt) <= now);
    const canonical = (claim) => [claim.key, claim.productId, claim.stockItemId || null, claim.quantity, claim.startsAt, claim.endsAt ?? null, claim.state, claim.purpose, !!claim.inUse];
    const unrelated = (list) => list.filter(claim => !related(claim) && live(claim)).map(canonical).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    if (JSON.stringify(unrelated(previous)) !== JSON.stringify(unrelated(input.claims)))
        fail('HUB_PERMISSION_DENIED', 403);
    for (const claim of input.claims.filter(related)) {
        const kind = claim.key === keys[0] ? 'RENTAL' : claim.key === keys[1] ? 'BUFFER' : 'SERVICE';
        if (claim.productId !== reference.productId || claim.quantity !== '1' || claim.purpose !== kind || claim.state !== (kind === 'SERVICE' ? 'QUARANTINED' : 'RESERVED') || (kind === 'SERVICE' && claim.endsAt !== null))
            fail('HUB_PERMISSION_DENIED', 403);
    }
    const oldBlock = previous.find((claim) => claim.key === 'block:' + reference.stockItemId);
    if (oldBlock) {
        const next = input.claims.find((claim) => claim.key === oldBlock.key);
        if (!next || JSON.stringify(canonical(oldBlock)) !== JSON.stringify(canonical(next)))
            fail('HUB_PERMISSION_DENIED', 403);
    }
    return true;
}
export function rememberCustomerPreparation(moduleKey, operationId) { const context = customerInventoryContext(moduleKey); if (context)
    context.prepared.add(operationId); }
export function guardCustomerFinish(moduleKey, input) { const context = customerInventoryContext(moduleKey); if (!context)
    return false; if (!context.prepared.has(input?.operationId))
    fail('HUB_PERMISSION_DENIED', 403); return true; }
