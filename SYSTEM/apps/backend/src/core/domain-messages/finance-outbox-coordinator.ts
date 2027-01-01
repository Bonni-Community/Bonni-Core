import { createOutboxDispatcher, outboxError, type OutboxEvent, type OutboxMonitorReporter, type OutboxStore } from '@bonni/outbox';
import { financeTransaction, type FinanceDatabase } from './finance-outbox-store.js';
export async function backfillFinanceOutbox(database: FinanceDatabase, isActive: () => boolean = () => true) {
    if (!isActive())
        return;
    await financeTransaction(database, async (transaction) => {
        if (typeof transaction.$executeRawUnsafe !== 'function' || typeof transaction.$queryRawUnsafe !== 'function')
            throw outboxError('DOMAIN_MESSAGE_OUTBOX_BACKFILL_REQUIRED');
        await transaction.$executeRawUnsafe("SET LOCAL lock_timeout = '1s'");
        if (!isActive())
            return;
        await transaction.$executeRawUnsafe("SET LOCAL statement_timeout = '1s'");
        if (!isActive())
            return;
        await transaction.$queryRawUnsafe('SELECT core.backfill_finance_outbox_events(1000)');
    });
}
export type FinanceAdapter = {
    store: OutboxStore;
    deliver(event: OutboxEvent): Promise<void>;
    backfill(): Promise<void>;
    close(): void;
};
export type FinanceReconcileReporter = (notice: {
    code: 'FINANCE_OUTBOX_RECONCILE_UNAVAILABLE' | 'FINANCE_OUTBOX_RECONCILE_RECOVERED';
    level: 'warn' | 'info';
}) => void | Promise<void>;
export function createFinanceOutboxCoordinator(database: FinanceDatabase, adapter: FinanceAdapter, options: {
    now?: () => Date;
    intervalMs?: number;
    monitorIntervalMs?: number;
    report?: OutboxMonitorReporter;
    reportReconcile?: FinanceReconcileReporter;
} = {}) {
    let owners = 0, closed = false, closing: Promise<void> | undefined, releaseWatch: (() => Promise<void>) | undefined;
    let reconciling: Promise<void> | undefined, unavailable = false, lastWarning = 0;
    const active = () => owners > 0 && !closed;
    async function reportReconcile(recovered: boolean) {
        if (!active())
            return;
        const notice = { code: recovered ? 'FINANCE_OUTBOX_RECONCILE_RECOVERED' as const : 'FINANCE_OUTBOX_RECONCILE_UNAVAILABLE' as const, level: recovered ? 'info' as const : 'warn' as const };
        try {
            if (options.reportReconcile)
                await options.reportReconcile(notice);
            else {
                const { logger } = await import('../logger/logger.js');
                logger[notice.level](notice.code, { domain: 'core', channel: 'FINANCE_SYNC' });
            }
        }
        catch { /* Diagnostics cannot block financial delivery. */ }
    }
    function reconcile() {
        if (!active())
            return Promise.resolve();
        if (reconciling)
            return reconciling;
        reconciling = backfillFinanceOutbox(database, active).then(async () => {
            if (unavailable) {
                await reportReconcile(true);
                unavailable = false;
            }
        }).catch(async () => {
            const timestamp = (options.now?.() ?? new Date()).getTime();
            if (!unavailable || timestamp < lastWarning || timestamp - lastWarning >= 300000) {
                await reportReconcile(false);
                lastWarning = timestamp;
            }
            unavailable = true;
        }).finally(() => { reconciling = undefined; });
        return reconciling;
    }
    const dispatcher = createOutboxDispatcher({ ...adapter.store, monitor: async (timestamp) => {
            void reconcile();
            return adapter.store.monitor(timestamp);
        } }, { now: options.now, intervalMs: options.intervalMs, monitorIntervalMs: options.monitorIntervalMs,
        beforeDrain: () => { void reconcile(); return Promise.resolve(); } });
    return {
        get closed() { return closed; },
        retain() {
            if (closed)
                throw outboxError('DOMAIN_MESSAGE_RUNTIME_DISPOSED');
            owners++;
            if (!releaseWatch)
                releaseWatch = dispatcher.watch(options.report ?? (async (notice) => {
                    const { logger } = await import('../logger/logger.js');
                    logger[notice.level](notice.code, { domain: 'core', channel: 'FINANCE_SYNC',
                        ...('pending' in notice ? { pending: notice.pending, oldestAgeMs: notice.oldestAgeMs } : {}) });
                }));
            let released = false;
            return () => {
                if (released)
                    return closing ?? Promise.resolve();
                released = true;
                owners--;
                if (owners)
                    return Promise.resolve();
                closed = true;
                closing = Promise.allSettled([releaseWatch?.(), dispatcher.stop(), reconciling]).then(results => {
                    adapter.close();
                    if (results.some(value => value.status === 'rejected'))
                        throw outboxError('DOMAIN_MESSAGE_SHUTDOWN_FAILED');
                });
                return closing;
            };
        },
        register(protocol: string) { return dispatcher.register({ channel: 'FINANCE_SYNC', target: protocol }, adapter.deliver); },
        kick() { return active() ? dispatcher.drain() : Promise.resolve(); },
        checkHealth() { return active() ? dispatcher.checkHealth() : Promise.resolve(); },
    };
}
