import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
type Row = Record<string, any>;
export type MessageStoreHooks = {
    create?: () => Promise<void>;
    readDelivery?: () => Promise<void>;
    commit?: () => Promise<void>;
    backfill?: () => Promise<void>;
};
const copy = <T>(value: T): T => structuredClone(value);
export function messageStore(hooks: MessageStoreHooks = {}) {
    const rows = new Map<string, Row>(), events = new Map<string, Row>(), technical = new Map<string, Row>(), attempts: Row[] = [];
    let queue = Promise.resolve(), pendingQueries = 0;
    const matches = (row: Row, where: Row): boolean => Object.entries(where).every(([key, value]) => {
        if (key === 'OR')
            return (value as Row[]).some(part => matches(row, part));
        if (key === 'AND')
            return (Array.isArray(value) ? value : [value]).every(part => matches(row, part));
        if (key === 'sourceModule_channel_idempotencyKey')
            return matches(row, value as Row);
        if (value && typeof value === 'object' && !(value instanceof Date)) {
            const bounds = value as Row, current = row[key];
            return (!('in' in bounds) || bounds.in.includes(current)) && (!('not' in bounds) || current !== bounds.not)
                && (!('lt' in bounds) || current != null && current < bounds.lt) && (!('lte' in bounds) || current != null && current <= bounds.lte)
                && (!('gt' in bounds) || current != null && current > bounds.gt) && (!('gte' in bounds) || current != null && current >= bounds.gte);
        }
        return value instanceof Date ? Number(row[key]) === Number(value) : row[key] === value;
    });
    const apply = (row: Row, data: Row) => { for (const [key, value] of Object.entries(copy(data)))
        row[key] = value && typeof value === 'object' && 'increment' in value ? Number(row[key] || 0) + value.increment : value; row.updatedAt = new Date(); };
    const list = (values: Iterable<Row>, input: Row) => {
        const found = [...values].filter(row => matches(row, input.where || {})), order = input.orderBy ?? { createdAt: 'asc' };
        found.sort((left, right) => { for (const [key, direction] of Object.entries(order)) {
            const a = left[key], b = right[key], comparison = a instanceof Date ? Number(a) - Number(b) : String(a).localeCompare(String(b));
            if (comparison)
                return direction === 'desc' ? -comparison : comparison;
        } return 0; });
        return copy(found.slice(0, input.take));
    };
    const eventCreate = (data: Row) => {
        const row: Row = { attemptCount: 0, leaseToken: null, leaseUntil: null, nextAttemptAt: new Date(), createdAt: new Date(), deliveredAt: null, lastErrorCode: null,
            aggregateId: null, streamId: null, revision: null, originRequestId: null, status: 'PENDING', ...copy(data) };
        events.set(row.eventId, row);
        return copy(row);
    };
    const db = {
        domainMessage: {
            async findUnique({ where }: Row) { if (where.id)
                await hooks.readDelivery?.(); return copy([...rows.values()].find(row => matches(row, where)) ?? null); },
            async findMany(input: Row) { return list(rows.values(), input); },
            async create({ data }: Row) {
                await hooks.create?.();
                if ([...rows.values()].some(row => row.idempotencyKey === data.idempotencyKey))
                    throw Object.assign(Error('unique'), { code: 'P2002' });
                const row: Row = { ...copy(data), id: 'c' + String(rows.size).padStart(24, '0'), status: 'PENDING', createdAt: new Date(), updatedAt: new Date(), deliveredAt: null, rejectedAt: null,
                    failedAt: null, lastErrorCode: null, targetRecordId: null, originRequestId: null, ...copy(data) };
                rows.set(row.id, row);
                return copy(row);
            },
            async updateMany({ where, data }: Row) { const found = [...rows.values()].filter(row => matches(row, where)); for (const row of found)
                apply(row, data); return { count: found.length }; },
            async update({ where, data }: Row) { if (data.status === 'DELIVERED')
                await hooks.commit?.(); const row = rows.get(where.id); assert.ok(row); apply(row, data); return copy(row); },
        },
        domainMessageAttempt: {
            async count({ where }: Row) { return attempts.filter(row => matches(row, where)).length; },
            async create({ data }: Row) {
                if (attempts.some(row => row.messageId === data.messageId && row.attemptNumber === data.attemptNumber))
                    throw Object.assign(Error('unique'), { code: 'P2002' });
                const row: Row = { id: randomUUID(), ...copy(data) };
                attempts.push(row);
                return copy(row);
            },
        },
        financeOutboxEvent: {
            async upsert({ where, create }: Row) {
                const row = [...events.values()].find(value => matches(value, where));
                if (row)
                    return copy(row);
                if ([...events.values()].some(value => value.recordId === create.recordId))
                    throw Object.assign(Error('unique'), { code: 'P2002' });
                return eventCreate(create);
            },
            async findUnique({ where }: Row) { return copy([...events.values()].find(row => matches(row, where)) ?? null); },
            async findFirst(input: Row) { return list(events.values(), input)[0] ?? null; },
            async findMany(input: Row) { pendingQueries++; return list(events.values(), input); },
            async count({ where }: Row) { return [...events.values()].filter(row => matches(row, where)).length; },
            async updateMany({ where, data }: Row) { const found = [...events.values()].filter(row => matches(row, where)); for (const row of found)
                apply(row, data); return { count: found.length }; },
        },
        financeOutboxAttempt: {
            async create({ data }: Row) { const row: Row = { createdAt: new Date(), finishedAt: null, lastErrorCode: null, messageAttemptId: null, ...copy(data) }; technical.set(row.id, row); return copy(row); },
            async updateMany({ where, data }: Row) { const found = [...technical.values()].filter(row => matches(row, where)); for (const row of found)
                apply(row, data); return { count: found.length }; },
            async findUnique({ where }: Row) { return copy([...technical.values()].find(row => matches(row, where)) ?? null); },
        },
        async $executeRawUnsafe(_sql: string) { return 0; },
        async $queryRawUnsafe(_sql: string) {
            await hooks.backfill?.();
            let count = 0;
            for (const row of rows.values()) {
                const temporary = row.protocol.endsWith('history.requested/v1') || row.protocol.endsWith('history.page/v1');
                if (count >= 1000 || events.has(row.id) || !['PENDING', 'FAILED', 'DELIVERING'].includes(row.status) || !row.payloadCiphertext
                    || temporary && (row.expiresAt <= new Date() || row.lastErrorCode === 'DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED'))
                    continue;
                const sourceModule = row.sourceDomain === 'pos' ? (row.protocol.includes('card-payment') ? 'app.jeldapp' : 'app.posapp') : 'app.' + row.sourceDomain + 'app';
                eventCreate({ eventId: row.id, sourceModule, channel: 'FINANCE_SYNC', target: row.protocol, contractVersion: 'bonni.domain-messages/v1', idempotencyKey: row.idempotencyKey,
                    contentHash: row.payloadHash, recordId: row.id, domain: 'core', aggregateId: row.sourceRecordId ?? null, originRequestId: row.originRequestId ?? null, createdAt: row.createdAt,
                    status: row.status === 'DELIVERING' ? 'RETRY' : 'PENDING', nextAttemptAt: row.status === 'DELIVERING' ? new Date(row.updatedAt.getTime() + 300000) : new Date() });
                count++;
            }
            return [{ backfill_finance_outbox_events: count }];
        },
        async $transaction<T>(work: (transaction: unknown) => Promise<T>): Promise<T> {
            const run = queue.then(async () => {
                const before = copy({ rows, events, technical, attempts });
                try {
                    return await work(db);
                }
                catch (error) {
                    for (const [target, saved] of [[rows, before.rows], [events, before.events], [technical, before.technical]] as const) {
                        target.clear();
                        for (const [key, value] of saved)
                            target.set(key, value);
                    }
                    attempts.splice(0, attempts.length, ...before.attempts);
                    throw error;
                }
            });
            queue = run.then(() => undefined, () => undefined);
            return run;
        },
    };
    const age = (messageId: string) => {
        const row = rows.get(messageId);
        assert.ok(row);
        row.createdAt = new Date(Date.now() - 70 * 86400000);
        row.expiresAt = new Date(row.createdAt.getTime() + 30 * 86400000);
        if (row.failedAt)
            row.failedAt = new Date(row.createdAt.getTime() + 86400000);
        const event = events.get(messageId);
        if (event) {
            event.createdAt = row.createdAt;
            event.nextAttemptAt = new Date(0);
        }
        return row;
    };
    return { db: db as unknown as PrismaClient, rows, events, technical, attempts, age, pendingQueries: () => pendingQueries };
}
