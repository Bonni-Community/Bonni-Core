import assert from 'node:assert/strict';
import test from 'node:test';
import { messageStore } from './helpers/domain-message-store.ts';
process.env.MASTER_KEY ??= 'synthetic-shared-finance-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/shared_finance';
const { createModuleDomainMessageRuntime, createDomainMessageFinanceAdapter } = await import('../apps/backend/dist/core/domain-messages/domain-message-runtime.js');
const { withDiagnosticRequest, getDiagnosticRequest } = await import('../apps/backend/dist/core/logger/diagnostic-context.js');
const durable = 'bonni.finance.kontor.hocket-settlement.released/v1';
const message = (protocol = durable) => ({ protocol, idempotencyKey: 'one-financial-handoff', sourceRecordId: 'one-business-operation', payload: { amountCents: 3200 } });
async function until(check: () => boolean) { const deadline = performance.now() + 3000; while (!check()) {
    if (performance.now() > deadline)
        assert.fail('shared-finance-boundary-timeout');
    await new Promise(resolve => setTimeout(resolve, 5));
} }
const additionalDurable = [
    ['bonni.finance.kontor.hocket-hospitality.reported/v1', 'app.hocketapp', 'app.kontorapp'],
    ['bonni.finance.hocket.hospitality.received/v1', 'app.kontorapp', 'app.hocketapp'],
    ['bonni.finance.pos.cash-transfer.requested/v1', 'app.stueberlapp', 'app.posapp'],
    ['bonni.finance.stueberl.cash-transfer.completed/v1', 'app.posapp', 'app.stueberlapp'],
    ['bonni.finance.stueberl.accounting.completed/v1', 'app.posapp', 'app.stueberlapp'],
    ['bonni.finance.kontor.invoice.requested/v1', 'app.posapp', 'app.kontorapp'],
    ['bonni.finance.pos.invoice.completed/v1', 'app.kontorapp', 'app.posapp'],
    ['bonni.finance.kontor.subledger.reported/v1', 'app.posapp', 'app.kontorapp'],
] as const;
for (const [protocol, sourceModule, targetModule] of additionalDurable)
    test(protocol + ' survives six failed ACKs and more than 30 days without a second booking', async () => {
        const f = messageStore(), ledger = new Map<string, string>(), source = createModuleDomainMessageRuntime(sourceModule, f.db);
        const first = createModuleDomainMessageRuntime(targetModule, f.db, { retrySweepIntervalMs: 3600000 });
        first.subscribe(protocol, async (input) => { if (!ledger.has(input.sourceRecordId!))
            ledger.set(input.sourceRecordId!, 'canonical-booking'); throw Object.assign(Error('ACK_UNAVAILABLE'), { statusCode: 503 }); });
        let id = '';
        try {
            for (let n = 0; n < 6; n++) {
                id = (await source.publish(message(protocol))).id;
                await until(() => f.attempts.length === n + 1 && f.rows.get(id)?.status === 'FAILED');
                assert.ok(f.rows.get(id)?.payloadCiphertext);
            }
            await Promise.all([source.dispose(), first.dispose()]);
            f.age(id);
            const receiver = createModuleDomainMessageRuntime(targetModule, f.db), publisher = createModuleDomainMessageRuntime(sourceModule, f.db);
            let replays = 0;
            receiver.subscribe(protocol, async (input) => { replays++; assert.equal(ledger.get(input.sourceRecordId!), 'canonical-booking'); return { targetRecordId: 'canonical-booking' }; });
            try {
                await until(() => f.rows.get(id)?.status === 'DELIVERED');
                assert.equal((await publisher.publish(message(protocol))).id, id);
                assert.equal(replays, 1);
                assert.equal(ledger.size, 1);
                assert.equal(f.attempts.length, 7);
            }
            finally {
                await Promise.all([receiver.dispose(), publisher.dispose()]);
            }
        }
        finally {
            await Promise.all([source.dispose(), first.dispose()]);
        }
    });
test('message and transport intent roll back together when append fails', async () => {
    const f = messageStore(), source = createModuleDomainMessageRuntime('app.hocketapp', f.db), model = (f.db as any).financeOutboxEvent, upsert = model.upsert;
    model.upsert = async () => { throw Error('OUTBOX_WRITE_UNAVAILABLE'); };
    try {
        await assert.rejects(source.publish(message()), /OUTBOX_WRITE_UNAVAILABLE/);
        assert.equal(f.rows.size, 0);
        assert.equal(f.events.size, 0);
        model.upsert = upsert;
        const published = await source.publish(message());
        assert.equal(f.rows.size, 1);
        assert.equal(f.events.size, 1);
        assert.equal(f.events.get(published.id)?.recordId, published.id);
    }
    finally {
        model.upsert = upsert;
        await source.dispose();
    }
});
test('original request identity survives replay and each claim has a different attempt ID and lease token', async () => {
    const f = messageStore(), contexts: any[] = [], source = createModuleDomainMessageRuntime('app.hocketapp', f.db), receiver = createModuleDomainMessageRuntime('app.kontorapp', f.db, { retrySweepIntervalMs: 3600000 });
    receiver.subscribe(durable, async () => { contexts.push(getDiagnosticRequest()); if (contexts.length === 1)
        throw Error('ACK_UNAVAILABLE'); return { targetRecordId: 'one-result' }; });
    try {
        const published = await withDiagnosticRequest({ requestId: '11111111-1111-4111-8111-111111111111', method: 'POST', path: '/finance' }, () => source.publish(message()));
        await until(() => f.rows.get(published.id)?.status === 'FAILED');
        assert.equal('originRequestId' in published, false);
        await withDiagnosticRequest({ requestId: '22222222-2222-4222-8222-222222222222', method: 'POST', path: '/finance' }, () => source.publish(message()));
        await until(() => f.rows.get(published.id)?.status === 'DELIVERED');
        assert.equal(f.rows.get(published.id)?.originRequestId, '11111111-1111-4111-8111-111111111111');
        assert.equal(f.events.get(published.id)?.originRequestId, '11111111-1111-4111-8111-111111111111');
        assert.equal(contexts.length, 2);
        assert.ok(contexts.every(context => context.originRequestId === '11111111-1111-4111-8111-111111111111' && context.requestId === '11111111-1111-4111-8111-111111111111' && context.eventId === published.id));
        const attempts = [...f.technical.values()];
        assert.equal(attempts.length, 2);
        assert.notEqual(attempts[0]!.id, attempts[1]!.id);
        for (const attempt of attempts) {
            assert.notEqual(attempt.id, attempt.leaseToken);
            assert.ok(contexts.some(context => context.attemptId === attempt.id));
            assert.ok(attempt.messageAttemptId);
        }
    }
    finally {
        await Promise.all([source.dispose(), receiver.dispose()]);
    }
});
test('a stale lease cannot overwrite the newer receipt or add another public attempt', async () => {
    const f = messageStore(), publisher = createModuleDomainMessageRuntime('app.hocketapp', f.db), published = await publisher.publish(message());
    await publisher.dispose();
    let clock = new Date(), calls = 0;
    const ledger = new Set<string>(), registration = { moduleKey: 'app.kontorapp', handler: async (input: any) => { calls++; ledger.add(input.sourceRecordId); return { targetRecordId: 'canonical-booking' }; } };
    const adapter = createDomainMessageFinanceAdapter(f.db, { now: () => clock, handlerFor: () => registration });
    try {
        const first = await adapter.store.claim(published.id, 'first-lease', clock, new Date(clock.getTime() + 120000));
        assert.ok(first);
        await adapter.deliver(first);
        clock = new Date(clock.getTime() + 121000);
        const second = await adapter.store.claim(published.id, 'second-lease', clock, new Date(clock.getTime() + 120000));
        assert.ok(second);
        await adapter.deliver(second);
        assert.equal(await adapter.store.delivered(second.eventId, 'second-lease', clock), true);
        assert.equal(await adapter.store.delivered(first.eventId, 'first-lease', clock), false);
        assert.equal(f.rows.get(published.id)?.status, 'DELIVERED');
        assert.equal(f.attempts.length, 1);
        assert.equal(ledger.size, 1);
        assert.equal(calls, 2);
        const attempts = [...f.technical.values()];
        assert.deepEqual(attempts.map(row => row.status), ['ABANDONED', 'DELIVERED']);
        assert.ok(attempts.every(row => row.id !== row.leaseToken));
    }
    finally {
        adapter.close();
    }
});
test('backfill and oldest-age monitoring work without an available receiver', async () => {
    const f = messageStore(), notices: any[] = [], source = createModuleDomainMessageRuntime('app.hocketapp', f.db, { monitorIntervalMs: 10, report: notice => { notices.push(notice); } });
    try {
        const published = await source.publish(message());
        f.age(published.id);
        f.events.delete(published.id);
        await until(() => notices.some(notice => notice.code === 'OUTBOX_BACKLOG_WARNING'));
        assert.equal(f.events.size, 1);
        assert.equal(f.attempts.length, 0);
        assert.equal(f.technical.size, 0);
        const notice = notices.find(value => value.code === 'OUTBOX_BACKLOG_WARNING');
        assert.equal(notice.pending, 1);
        assert.ok(notice.oldestAgeMs > 300000);
    }
    finally {
        await source.dispose();
    }
});
test('history exchange stops at five handler failures and its public FAILED state remains unchanged', async () => {
    const protocol = 'bonni.finance.stueberl.history.requested/v1', f = messageStore(), source = createModuleDomainMessageRuntime('app.kontorapp', f.db), receiver = createModuleDomainMessageRuntime('app.stueberlapp', f.db);
    let calls = 0, id = '';
    receiver.subscribe(protocol, async () => { calls++; throw Error('TEMPORARY_HISTORY_FAILURE'); });
    try {
        for (let n = 0; n < 5; n++) {
            id = (await source.publish(message(protocol))).id;
            await until(() => f.attempts.length === n + 1 && f.rows.get(id)?.status === 'FAILED');
        }
        const replay = await source.publish(message(protocol));
        assert.equal(replay.status, 'FAILED');
        assert.equal(replay.lastErrorCode, 'DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED');
        assert.equal(f.rows.get(id)?.payloadCiphertext, null);
        assert.equal(f.events.get(id)?.status, 'REJECTED');
        assert.equal(calls, 5);
        assert.equal(f.attempts.length, 5);
    }
    finally {
        await Promise.all([source.dispose(), receiver.dispose()]);
    }
});
test('an exact owning replay repairs legacy bytes during an admitted lease without replacing that lease', async () => {
    let reads = 0, release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), inside = new Promise<void>(resolve => { entered = resolve; });
    const f = messageStore({ readDelivery: async () => { if (++reads === 2) {
            entered();
            await gate;
        } } }), source = createModuleDomainMessageRuntime('app.hocketapp', f.db);
    const published = await source.publish(message());
    Object.assign(f.rows.get(published.id)!, { status: 'FAILED', payloadCiphertext: null });
    const receiver = createModuleDomainMessageRuntime('app.kontorapp', f.db);
    let calls = 0;
    receiver.subscribe(durable, async () => { calls++; return { targetRecordId: 'one-result' }; });
    try {
        await inside;
        const token = f.events.get(published.id)?.leaseToken;
        assert.ok(token);
        await assert.rejects(source.publish({ ...message(), payload: { amountCents: 9999 } }), { code: 'DOMAIN_MESSAGE_IDEMPOTENCY_CONFLICT' });
        assert.equal(f.rows.get(published.id)?.payloadCiphertext, null);
        const replay = await source.publish(message());
        assert.equal(replay.status, 'DELIVERING');
        assert.equal(f.events.get(published.id)?.leaseToken, token);
        assert.ok(f.rows.get(published.id)?.payloadCiphertext);
        release();
        await until(() => f.rows.get(published.id)?.status === 'DELIVERED');
        assert.equal(calls, 1);
        assert.equal(f.attempts.length, 1);
    }
    finally {
        release();
        await Promise.all([source.dispose(), receiver.dispose()]);
    }
});
test('failed historical reconciliation does not block existing delivery or pure backlog monitoring and reports recovery', async () => {
    let down = true;
    const notices: any[] = [], reconciles: any[] = [], f = messageStore({ backfill: async () => { if (down)
            throw Error('HISTORICAL_BACKFILL_UNAVAILABLE'); } });
    const source = createModuleDomainMessageRuntime('app.hocketapp', f.db, { retrySweepIntervalMs: 10, monitorIntervalMs: 10,
        report: notice => { notices.push(notice); }, reportReconcile: notice => { reconciles.push(notice); } });
    let receiver: ReturnType<typeof createModuleDomainMessageRuntime> | undefined;
    try {
        const old = await source.publish(message());
        await f.db.$transaction(async () => { f.age(old.id); });
        await until(() => notices.some(notice => notice.code === 'OUTBOX_BACKLOG_WARNING'));
        assert.equal(reconciles.filter(notice => notice.code === 'FINANCE_OUTBOX_RECONCILE_UNAVAILABLE').length, 1);
        receiver = createModuleDomainMessageRuntime('app.kontorapp', f.db);
        receiver.subscribe(durable, async () => ({ targetRecordId: 'one-result' }));
        const fresh = await source.publish({ ...message(), idempotencyKey: 'fresh-finance' });
        await until(() => f.rows.get(fresh.id)?.status === 'DELIVERED');
        assert.equal(down, true);
        down = false;
        await until(() => reconciles.some(notice => notice.code === 'FINANCE_OUTBOX_RECONCILE_RECOVERED'));
    }
    finally {
        await Promise.all([source.dispose(), receiver?.dispose()]);
    }
});
