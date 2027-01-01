import { customerHubIdentity } from '../customer-access/module-customer-access.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { getVerifiedRequestIdentity, runWithVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
const invocations = new AsyncLocalStorage();
/** Core calls this only after its transport, peer, recipient and module policy checks. */
export function runWithVerifiedNetworkInvocation(input, work) {
    const value = Object.freeze({ ...input, peer: Object.freeze({ ...input.peer }) });
    return invocations.run(value, () => runWithVerifiedRequestIdentity(null, work));
}
/** A network invocation never impersonates a local member or grants setup rights. */
export function hubInvocationIdentity(moduleKey, manifest, operation) {
    const customer = customerHubIdentity(moduleKey, operation);
    if (customer)
        return customer;
    const human = getVerifiedRequestIdentity();
    if (human)
        return { ...human, assertCurrent() { } };
    const invocation = invocations.getStore();
    if (!invocation || invocation.moduleKey !== moduleKey || !['get', 'list', 'getStockItem', 'listStockItems', 'snapshot', 'prepare', 'finish'].includes(operation))
        return null;
    const grants = manifest.metadata?.hubInventory?.networkPermissions?.[invocation.protocol];
    if (!Array.isArray(grants))
        return null;
    const actorHash = createHash('sha256').update(JSON.stringify([invocation.peer, invocation.remoteActorAccountId])).digest('hex');
    return { accountId: `CORE_NETWORK:${actorHash}`, permissions: grants, networkOrigin: { ...invocation.peer, remoteActorAccountId: invocation.remoteActorAccountId, requestId: invocation.requestId }, assertCurrent() { if (invocation.signal.aborted)
            throw Object.assign(new Error('HUB_CALL_CANCELLED'), { code: 'HUB_CALL_CANCELLED', statusCode: 503 }); } };
}
