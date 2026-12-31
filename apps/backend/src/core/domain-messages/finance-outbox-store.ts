import { randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma, DomainMessage } from '@prisma/client';
import { appendOutboxEvent, createPrismaOutboxStore, outboxError, type OutboxEvent, type OutboxStore } from '@bonni/outbox';
type FinanceDelegate = 'domainMessage' | 'domainMessageAttempt' | 'financeOutboxEvent' | 'financeOutboxAttempt' | '$executeRawUnsafe' | '$queryRawUnsafe';
export type FinanceTransactionDatabase = Pick<Prisma.TransactionClient, FinanceDelegate>;
export type FinanceDatabase = Pick<PrismaClient, FinanceDelegate | '$transaction'>;
export type FinanceMessage = DomainMessage;
export type FinanceClaim = OutboxEvent & {
    attemptId: string;
};
export type FinanceOutcome = {
    kind: 'delivered';
    targetRecordId: string | null;
    resultHash: string;
    remoteIdentity: string;
} | {
    kind: 'failed';
    code: string;
    rejected: boolean;
    remoteIdentity: string;
} | {
    kind: 'expired' | 'exhausted' | 'inactive';
    code: string;
} | {
    kind: 'settled';
    status: 'DELIVERED' | 'REJECTED' | 'EXPIRED';
};
export const FINANCE_MAX_ATTEMPTS_ERROR = 'DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED';
const MAX_RETENTION_MS = 30 * 24 * 60 * 60000;
const safeCode = (code: string) => /^[A-Z][A-Z0-9_]{0,99}$/.test(code) ? code : 'DOMAIN_MESSAGE_HANDLER_FAILED';
export async function financeTransaction<T>(database: FinanceDatabase, work: (transaction: FinanceTransactionDatabase) => Promise<T>): Promise<T> {
    if (!database.financeOutboxEvent || !database.financeOutboxAttempt || typeof database.$transaction !== 'function')
        throw outboxError('DOMAIN_MESSAGE_OUTBOX_DATABASE_REQUIRED');
    for (let attempt = 0;; attempt++) {
        // Only database serialization/unique races repeat; no app callback is inside.
        try {
            return await database.$transaction(transaction => work(transaction), { isolationLevel: 'Serializable', timeout: 1000, maxWait: 1000 });
        }
        catch (error) {
            if (attempt >= 3 || !['P2034', 'P2002'].includes(String((error as {
                code?: unknown;
            })?.code)))
                throw error;
        }
    }
}
export async function appendFinanceOutboxEvent(database: FinanceTransactionDatabase, message: FinanceMessage, sourceModule: string, rearm = false) {
    const terminal = ['REJECTED', 'EXPIRED'].includes(message.status) || message.status === 'FAILED' && message.lastErrorCode === FINANCE_MAX_ATTEMPTS_ERROR;
    const delivered = message.status === 'DELIVERED';
    const event = await appendOutboxEvent({ outboxEvent: { upsert: (input: Prisma.FinanceOutboxEventUpsertArgs) => database.financeOutboxEvent.upsert({ ...input, create: { ...input.create,
                    createdAt: message.createdAt, status: delivered ? 'DELIVERED' : terminal ? 'REJECTED' : message.status === 'DELIVERING' ? 'RETRY' : 'PENDING',
                    nextAttemptAt: message.status === 'DELIVERING' ? new Date(message.updatedAt.getTime() + 300000) : new Date(), deliveredAt: delivered ? message.deliveredAt : null,
                    lastErrorCode: terminal ? safeCode(message.lastErrorCode || 'DOMAIN_MESSAGE_EXPIRED') : null } }) } }, {
        eventId: message.id, sourceModule, channel: 'FINANCE_SYNC', target: message.protocol, contractVersion: 'bonni.domain-messages/v1', idempotencyKey: message.idempotencyKey,
        contentHash: message.payloadHash, recordId: message.id, domain: 'core', aggregateId: message.sourceRecordId ?? null, originRequestId: message.originRequestId ?? null,
    });
    if (delivered || terminal)
        await database.financeOutboxEvent.updateMany({ where: { eventId: event.eventId, status: { in: ['PENDING', 'RETRY', 'DELIVERED', 'REJECTED'] } },
            data: { status: delivered ? 'DELIVERED' : 'REJECTED', deliveredAt: delivered ? message.deliveredAt : null, lastErrorCode: delivered ? null : safeCode(message.lastErrorCode || 'DOMAIN_MESSAGE_EXPIRED') } });
    if (rearm && message.status === 'PENDING')
        await database.financeOutboxEvent.updateMany({ where: { eventId: event.eventId, status: { in: ['PENDING', 'RETRY', 'REJECTED', 'DELIVERED'] } },
            data: { status: 'PENDING', nextAttemptAt: new Date(), deliveredAt: null, lastErrorCode: null } });
    return event;
}
export function createFinanceOutboxStore(database: FinanceDatabase, outcomes: Map<string, FinanceOutcome>, options: {
    durable(protocol: string): boolean;
    now?: () => Date;
    afterDelivered?(message: FinanceMessage): void;
}): OutboxStore {
    const now = options.now ?? (() => new Date()), shared = createPrismaOutboxStore({ outboxEvent: database.financeOutboxEvent });
    async function finish(eventId: string, token: string, next: Date | null, suppliedCode: string, terminal: boolean) {
        const outcome = outcomes.get(token) ?? { kind: 'inactive' as const, code: 'DOMAIN_MESSAGE_HANDLER_REVOKED' };
        let deliveredMessage: FinanceMessage | undefined;
        const result = await financeTransaction(database, async (transaction) => {
            const timestamp = now();
            // Lock the owning event before writing any public status or attempt proof.
            const fenced = await transaction.financeOutboxEvent.updateMany({ where: { eventId, leaseToken: token, status: 'LEASED', leaseUntil: { gt: timestamp } }, data: { leaseToken: token } });
            if (fenced.count !== 1)
                return false;
            const event = await transaction.financeOutboxEvent.findUnique({ where: { eventId } });
            if (!event)
                throw outboxError('DOMAIN_MESSAGE_OUTBOX_REFERENCE_INVALID');
            const message = await transaction.domainMessage.findUnique({ where: { id: event.recordId } });
            if (!message)
                throw outboxError('DOMAIN_MESSAGE_OUTBOX_REFERENCE_INVALID');
            let state = next ? terminal ? 'REJECTED' : 'RETRY' : 'DELIVERED', code = suppliedCode;
            let technicalState = state === 'DELIVERED' ? 'DELIVERED' : state === 'REJECTED' ? 'REJECTED' : 'FAILED';
            let messageAttemptId: string | null = null, changes: Prisma.DomainMessageUpdateInput | undefined;
            if (['DELIVERED', 'REJECTED', 'EXPIRED'].includes(message.status)) {
                state = message.status === 'DELIVERED' ? 'DELIVERED' : 'REJECTED';
                technicalState = state;
                code = message.lastErrorCode || suppliedCode;
            }
            else if (outcome.kind === 'delivered' || outcome.kind === 'failed') {
                const attemptNumber = await transaction.domainMessageAttempt.count({ where: { messageId: message.id } }) + 1;
                const rejected = outcome.kind === 'failed' && outcome.rejected;
                const exhausted = outcome.kind === 'failed' && !rejected && !options.durable(message.protocol) && attemptNumber >= 5;
                const receipt = await transaction.domainMessageAttempt.create({ data: { messageId: message.id, attemptNumber,
                        decision: outcome.kind === 'delivered' ? 'DELIVERED' : rejected ? 'REJECTED' : 'FAILED', resultCode: outcome.kind === 'delivered' ? 'OK' : outcome.code,
                        ...(outcome.kind === 'delivered' ? { resultHash: outcome.resultHash } : {}), remoteIdentity: outcome.remoteIdentity } });
                messageAttemptId = receipt.id;
                if (outcome.kind === 'delivered') {
                    state = technicalState = 'DELIVERED';
                    code = '';
                    deliveredMessage = message;
                    changes = { status: 'DELIVERED', targetRecordId: outcome.targetRecordId, payloadCiphertext: null, deliveredAt: timestamp, lastErrorCode: null };
                }
                else if (rejected) {
                    state = technicalState = 'REJECTED';
                    code = safeCode(outcome.code);
                    changes = { status: 'REJECTED', payloadCiphertext: null, rejectedAt: timestamp, lastErrorCode: outcome.code };
                }
                else {
                    state = exhausted ? 'REJECTED' : 'RETRY';
                    technicalState = exhausted ? 'REJECTED' : 'FAILED';
                    code = exhausted ? FINANCE_MAX_ATTEMPTS_ERROR : safeCode(outcome.code);
                    changes = { status: 'FAILED', failedAt: timestamp, lastErrorCode: exhausted ? FINANCE_MAX_ATTEMPTS_ERROR : outcome.code,
                        ...(exhausted ? { payloadCiphertext: null } : {}), ...(options.durable(message.protocol) && message.expiresAt <= timestamp ? { expiresAt: new Date(timestamp.getTime() + MAX_RETENTION_MS) } : {}) };
                }
            }
            else if (outcome.kind === 'expired' || outcome.kind === 'exhausted') {
                state = technicalState = 'REJECTED';
                code = outcome.code;
                changes = { status: outcome.kind === 'expired' ? 'EXPIRED' : 'FAILED', payloadCiphertext: null, failedAt: timestamp, lastErrorCode: outcome.code };
            }
            else if (outcome.kind === 'inactive') {
                state = 'RETRY';
                technicalState = 'FAILED';
                code = outcome.code;
                changes = { status: 'PENDING', lastErrorCode: outcome.code };
            }
            if (changes)
                await transaction.domainMessage.update({ where: { id: message.id }, data: changes });
            const completed = await transaction.financeOutboxEvent.updateMany({ where: { eventId, leaseToken: token, status: 'LEASED' }, data: { status: state, leaseToken: null, leaseUntil: null,
                    nextAttemptAt: next ?? timestamp, deliveredAt: state === 'DELIVERED' ? timestamp : null, lastErrorCode: state === 'DELIVERED' ? null : safeCode(code || 'DOMAIN_MESSAGE_HANDLER_FAILED') } });
            const audited = await transaction.financeOutboxAttempt.updateMany({ where: { eventId, leaseToken: token, status: 'CLAIMED' }, data: { status: technicalState, finishedAt: timestamp,
                    lastErrorCode: state === 'DELIVERED' ? null : safeCode(code || 'DOMAIN_MESSAGE_HANDLER_FAILED'), messageAttemptId } });
            if (completed.count !== 1 || audited.count !== 1)
                throw outboxError('DOMAIN_MESSAGE_DELIVERY_LEASE_LOST');
            return true;
        });
        if (result && deliveredMessage) {
            try {
                options.afterDelivered?.(deliveredMessage);
            }
            catch { /* Committed delivery is final. */ }
        }
        return result;
    }
    return {
        pending: shared.pending, monitor: shared.monitor,
        claim: (eventId, token, timestamp, until) => financeTransaction(database, async (transaction) => {
            const event = await createPrismaOutboxStore({ outboxEvent: transaction.financeOutboxEvent }).claim(eventId, token, timestamp, until);
            if (!event)
                return null;
            const message = await transaction.domainMessage.findUnique({ where: { id: event.recordId } });
            if (!message)
                throw outboxError('DOMAIN_MESSAGE_OUTBOX_REFERENCE_INVALID');
            await transaction.financeOutboxAttempt.updateMany({ where: { eventId, status: 'CLAIMED', leaseToken: { not: token } },
                data: { status: 'ABANDONED', finishedAt: timestamp, lastErrorCode: 'DOMAIN_MESSAGE_DELIVERY_LEASE_RECOVERED' } });
            const attemptId = randomUUID();
            await transaction.financeOutboxAttempt.create({ data: { id: attemptId, eventId, leaseToken: token, attemptNumber: event.attemptCount, status: 'CLAIMED' } });
            await transaction.domainMessage.updateMany({ where: { id: message.id, status: { in: ['PENDING', 'FAILED', 'DELIVERING'] } }, data: { status: 'DELIVERING', lastErrorCode: null, failedAt: null } });
            return { ...event, attemptId } as FinanceClaim;
        }),
        async delivered(eventId, token) {
            try {
                const result = await finish(eventId, token, null, '', false);
                outcomes.delete(token);
                return result;
            }
            catch (error) {
                // The app may have committed; retry its idempotent operation after ACK loss.
                const previous = outcomes.get(token);
                if (previous?.kind === 'delivered')
                    outcomes.set(token, { kind: 'failed', rejected: false,
                        code: String((error as {
                            code?: unknown;
                        })?.code || (error as Error)?.message || 'DOMAIN_MESSAGE_HANDLER_FAILED').slice(0, 180), remoteIdentity: previous.remoteIdentity });
                throw error;
            }
        },
        async retry(eventId, token, next, code, terminal) { try {
            return await finish(eventId, token, next, code, terminal);
        }
        finally {
            outcomes.delete(token);
        } },
    };
}
