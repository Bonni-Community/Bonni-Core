import assert from 'node:assert/strict';
import test from 'node:test';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';
import { createOutboxDispatcher, type OutboxEvent, type OutboxStore } from '@bonni/outbox';
import { financeDatabaseFixture, type DynamicDatabase } from './fixtures/finance-outbox-databases.ts';

const protocol = 'bonni.finance.kontor.hocket-settlement.released/v1';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
function input(label: string) {
  return { protocol, idempotencyKey: 'finance:' + label, correlationId: 'finance-correlation:' + label,
    sourceRecordId: 'finance-receivable:' + label, payload: { schemaVersion: 1, receivableExternalId: 'finance-receivable:' + label,
      eventId: 'finance-event:' + label, settlementId: 'finance-settlement:' + label, creditorOrganizationId: 'finance-creditor',
      debtorOrganizationId: 'finance-debtor', amountCents: 3200, currency: 'EUR', description: 'SYNTHETIC_PRIVATE_FINANCE_' + label,
      snapshotHash: digest('snapshot:' + label), lineCount: 2, releasedAt: new Date().toISOString(),
      sourceReference: 'hocket:settlement-receivable:' + digest(label) + ':v1' } };
}
async function messageFrom(child: ChildProcess, expected: string) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('FINANCE_WORKER_MESSAGE_TIMEOUT:' + expected)), 30_000);
    const receive = (value: unknown) => {
      if (value && typeof value === 'object' && (value as Record<string, unknown>).code === expected) finish(undefined, value as Record<string, unknown>);
      else if (value && typeof value === 'object' && (value as Record<string, unknown>).code === 'WORKER_FAILED') finish(Error('FINANCE_WORKER_FAILED:' + String((value as Record<string, unknown>).errorCode || 'UNKNOWN')));
    };
    const exited = () => finish(Error('FINANCE_WORKER_EXITED_BEFORE:' + expected));
    const failed = () => finish(Error('FINANCE_WORKER_SPAWN_FAILED'));
    function finish(error?: Error, value?: Record<string, unknown>) {
      clearTimeout(timer); child.off('message', receive); child.off('exit', exited); child.off('error', failed);
      if (error) reject(error); else resolve(value!);
    }
    child.on('message', receive); child.once('exit', exited); child.once('error', failed);
  });
}

test('FINANCE_SYNC preserves a real Kontor commit across Core ACK loss, leases, outages and replay', { timeout: 240_000 }, async t => {
  process.env.MASTER_KEY ??= 'synthetic-finance-acceptance-master-key';
  const fixture = await financeDatabaseFixture();
  const db = fixture.core as unknown as DynamicDatabase;
  process.env.DATABASE_URL = fixture.coreUrl; process.env.SERVER_DATABASE_URL = fixture.coreUrl; process.env.LOCAL_DATABASE_URL = fixture.coreUrl;
  const resources = new Set<{ close(): Promise<unknown> }>(), children = new Set<ChildProcess>(), releases = new Set<() => void>();
  const requests = new Map<string, ReturnType<typeof input>>();
  const origins = new Map<string, string>();
  t.after(async () => {
    for (const release of releases) release();
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled([...children].map(child => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : once(child, 'exit')));
    await Promise.allSettled([...resources].map(resource => resource.close())); await fixture.close();
  });
  const { createDomainMessageFinanceAdapter, createModuleDomainMessageRuntime } = await import('../apps/backend/dist/core/domain-messages/domain-message-runtime.js');
  const { withDiagnosticRequest, getDiagnosticRequest } = await import('../apps/backend/dist/core/logger/diagnostic-context.js');
  async function publish(label: string) {
    const sender = createModuleDomainMessageRuntime('app.hocketapp', fixture.core);
    if (!requests.has(label)) requests.set(label, input(label));
    if (!origins.has(label)) origins.set(label, randomUUID());
    try { return await withDiagnosticRequest({ requestId: origins.get(label)!, method: 'POST', path: '[finance-acceptance]' }, () => sender.publish(requests.get(label)!)); }
    finally { await sender.dispose(); }
  }
  async function event(id: string) { return await db.financeOutboxEvent.findUniqueOrThrow({ where: { eventId: id } }); }
  async function target(input: any) {
    const reverse = createModuleDomainMessageRuntime('app.kontorapp', fixture.core);
    try { return await fixture.hocket.processHocketReceivable(fixture.scopedKontor, reverse, fixture.instanceIdentity, input); }
    finally { await reverse.dispose(); }
  }
  function adapter(now: () => Date, handler: (input: any) => Promise<any> = target) {
    const registration = { moduleKey: 'app.kontorapp', handler, inFlight: new Set<Promise<unknown>>() };
    return createDomainMessageFinanceAdapter(fixture.core, { now, handlerFor: value => value === protocol ? registration : undefined });
  }
  function dispatcher(transport: ReturnType<typeof adapter>, saved: OutboxEvent, now: () => Date, store: OutboxStore = transport.store) {
    const engine = createOutboxDispatcher(store, { now, intervalMs: 3_600_000 });
    engine.register({ channel: 'FINANCE_SYNC', target: saved.target }, transport.deliver);
    const resource = { async close() { await engine.stop(); transport.close(); resources.delete(resource); } }; resources.add(resource);
    return { engine, close: resource.close };
  }
  async function oneBooking(label: string, expectedId?: string) {
    const row = await fixture.kontor.kontorHocketReceivable.findUniqueOrThrow({ where: { receivableExternalId: 'finance-receivable:' + label } });
    if (expectedId) assert.equal(row.id, expectedId);
    assert.equal(row.amountCents, 3200); assert.equal(row.revision, 1);
    assert.equal(await fixture.kontor.kontorFinanceEntry.count({ where: { source: 'HOCKET', sourceExternalId: row.receivableExternalId } }), 1);
    assert.equal(await fixture.kontor.kontorFinanceEntryHistory.count({ where: { entryId: row.financeEntryId } }), 1);
    assert.equal(await fixture.kontor.kontorSubledgerItem.count({ where: { financeEntryId: row.financeEntryId } }), 1);
    assert.equal(await fixture.kontor.kontorHocketSettlementOutbox.count({ where: { receivableId: row.id, revision: 1 } }), 1);
    assert.equal(await fixture.kontor.kontorAuditEntry.count({ where: { event: 'hocket.receivable.accepted', targetId: row.id } }), 1);
    assert.equal(await fixture.kontor.kontorHocketPayment.count({ where: { receivableId: row.id } }), 0, 'receivable delivery must not invent a money receipt');
    return row;
  }

  await t.test('runtime roles own separate databases, scoped Kontor cannot reach Core, and publish rollback is atomic', async () => {
    for (const [connectionString, database, schema, role] of [[fixture.coreUrl, 'finance_core', 'core', 'core_user'], [fixture.kontorUrl, 'finance_kontor', 'kontor', 'kontor_user']]) {
      assert.ok(connectionString, 'The fixture must provide an explicit runtime connection.');
      const client = new Client({ connectionString }); await client.connect();
      try {
        const info = await client.query('SELECT current_database() AS database,current_user AS role,rolsuper,rolcreatedb,rolcreaterole,rolinherit FROM pg_roles WHERE rolname=current_user');
        assert.deepEqual(info.rows, [{ database, role, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false }]);
        await assert.rejects(client.query(`CREATE TABLE "${schema}".forbidden_finance_fixture (id text)`), { code: '42501' });
        const denied = new URL(connectionString); denied.pathname = database === 'finance_core' ? '/finance_kontor' : '/finance_core';
        const foreign = new Client({ connectionString: denied.href });
        try { await assert.rejects(foreign.connect(), { code: '42501' }); } finally { await foreign.end().catch(() => undefined); }
      } finally { await client.end(); }
    }
    assert.throws(() => fixture.scope.client.domainMessage, /MODULE_DATABASE_DELEGATE_DENIED/);
    assert.throws(() => fixture.scope.client.$queryRawUnsafe, /MODULE_DATABASE_DELEGATE_DENIED/);
    const restricted = new Client({ connectionString: fixture.kontorUrl }); await restricted.connect();
    try { await assert.rejects(restricted.query('SELECT * FROM kontor._bonni_app_schema'), { code: '42501' }); } finally { await restricted.end(); }
    await fixture.admin('core', async client => {
      await client.query("CREATE FUNCTION core.reject_finance_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_FINANCE_APPEND_REJECTED'; END $$");
      await client.query('CREATE TRIGGER reject_finance_fixture BEFORE INSERT ON core.finance_outbox_events FOR EACH ROW EXECUTE FUNCTION core.reject_finance_fixture()');
    });
    try { await assert.rejects(publish('rolled-back')); } finally {
      await fixture.admin('core', async client => { await client.query('DROP TRIGGER reject_finance_fixture ON core.finance_outbox_events'); await client.query('DROP FUNCTION core.reject_finance_fixture()'); });
    }
    assert.equal(await fixture.core.domainMessage.count({ where: { correlationId: 'finance-correlation:rolled-back' } }), 0);
  });

  await t.test('a killed Core after target commit loses its memory but replays to one persistent Kontor result', async () => {
    const message = await publish('crash');
    assert.equal((await publish('crash')).id, message.id, 'an exact source replay retains the same durable handoff');
    const child = fork(path.resolve('tests/fixtures/finance-outbox-worker.ts'), [], { execArgv: ['--import', 'tsx'],
      env: { ...process.env, DATABASE_URL: fixture.coreUrl, SERVER_DATABASE_URL: fixture.coreUrl, LOCAL_DATABASE_URL: fixture.coreUrl,
        BONNI_FINANCE_WORKER_CORE_URL: fixture.coreUrl, BONNI_FINANCE_WORKER_KONTOR_URL: fixture.kontorUrl, BONNI_FINANCE_WORKER_EVENT_ID: message.id },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }); children.add(child); child.stderr?.resume();
    await messageFrom(child, 'BEFORE_CORE_ACK');
    const booked = await oneBooking('crash'); assert.equal((await event(message.id)).status, 'LEASED');
    const exit = once(child, 'exit'); assert.equal(child.kill('SIGKILL'), true); assert.deepEqual(await exit, [null, 'SIGKILL']); children.delete(child);
    const clock = new Date(Date.now() + 120_001), transport = adapter(() => clock), work = dispatcher(transport, await event(message.id), () => clock);
    await work.engine.drain(); await work.close();
    const publicState = await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } });
    assert.equal(publicState.status, 'DELIVERED'); assert.equal(publicState.targetRecordId, booked.id); await oneBooking('crash', booked.id);
    const attempts = await db.financeOutboxAttempt.findMany({ where: { eventId: message.id }, orderBy: { attemptNumber: 'asc' } });
    assert.equal(attempts.length, 2); assert.deepEqual(attempts.map((row: any) => row.status), ['ABANDONED', 'DELIVERED']);
    assert.ok(attempts.every((row: any) => row.id !== row.leaseToken)); assert.notEqual(attempts[0].id, attempts[1].id);
    assert.equal(attempts[0].messageAttemptId, null); assert.ok(attempts[1].messageAttemptId);
    assert.equal(await fixture.core.domainMessageAttempt.count({ where: { messageId: message.id } }), 1);
  });

  await t.test('a reclaimed token prevents the old ACK from replacing the successful newer receipt', async () => {
    const message = await publish('stolen-token'), entered = deferred(), release = deferred(); releases.add(release.resolve);
    let clock = new Date(), accepted: boolean | undefined;
    const a = adapter(() => clock), guarded: OutboxStore = { ...a.store, async delivered(...args) { entered.resolve(); await release.promise; accepted = await a.store.delivered(...args); return accepted; } };
    const first = dispatcher(a, await event(message.id), () => clock, guarded), sending = first.engine.drain();
    await Promise.race([entered.promise, sending.then(async () => {
      const state = await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } });
      throw Error('FINANCE_ACK_GATE_NOT_REACHED:' + String(state.lastErrorCode || state.status));
    })]);
    const booked = await oneBooking('stolen-token'), originalToken = (await event(message.id)).leaseToken;
    clock = new Date(clock.getTime() + 120_001);
    const b = adapter(() => clock), second = dispatcher(b, await event(message.id), () => clock);
    await second.engine.drain(); const successful = await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } });
    assert.equal(successful.status, 'DELIVERED'); assert.equal(successful.targetRecordId, booked.id);
    release.resolve(); await sending; assert.equal(accepted, false);
    assert.equal((await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } })).targetRecordId, successful.targetRecordId);
    const attempts = await db.financeOutboxAttempt.findMany({ where: { eventId: message.id }, orderBy: { attemptNumber: 'asc' } });
    assert.equal(attempts.length, 2); assert.equal(attempts[0].leaseToken, originalToken); assert.equal(attempts[0].status, 'ABANDONED'); assert.equal(attempts[1].status, 'DELIVERED');
    await oneBooking('stolen-token', booked.id); await Promise.all([first.close(), second.close()]); releases.delete(release.resolve);
  });

  await t.test('an ACK committed before its response is lost cannot be changed into FAILED or retried', async () => {
    const message = await publish('ack-response-lost'); let calls = 0, clock = new Date();
    const transport = adapter(() => clock, async value => { calls++; return target(value); });
    const wrapped: OutboxStore = { ...transport.store, async delivered(...args) {
      const saved = await transport.store.delivered(...args); if (saved) throw Object.assign(Error('SYNTHETIC_PRIVATE_ACK_DETAIL'), { code: 'SYNTHETIC_ACK_RESPONSE_LOST' }); return saved;
    } };
    const work = dispatcher(transport, await event(message.id), () => clock, wrapped); await work.engine.drain();
    assert.equal((await event(message.id)).status, 'DELIVERED'); assert.equal((await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } })).status, 'DELIVERED');
    clock = new Date(clock.getTime() + 120_001); await work.engine.drain(); assert.equal(calls, 1); await oneBooking('ack-response-lost');
    const attempts = await db.financeOutboxAttempt.findMany({ where: { eventId: message.id } }); assert.equal(attempts.length, 1); assert.equal(attempts[0].status, 'DELIVERED');
    await work.close();
  });

  await t.test('more than five transient attempts survive old retention and retain origin while attempt IDs change', async () => {
    const message = await publish('long-outage'); let clock = new Date(), calls = 0;
    const observedAttempts: string[] = [];
    const transport = adapter(() => clock, async value => {
      calls++; const context = getDiagnosticRequest();
      assert.equal(context?.requestId, origins.get('long-outage')); assert.equal(context?.originRequestId, origins.get('long-outage'));
      assert.equal(context?.eventId, message.id); assert.ok(context?.attemptId); observedAttempts.push(context.attemptId);
      if (calls === 1) throw null;
      if (calls <= 7) throw Object.assign(Error('SYNTHETIC_PRIVATE_CONNECTION_DETAIL'), { code: 'SYNTHETIC_OUTAGE', statusCode: 503 });
      return target(value);
    });
    const work = dispatcher(transport, await event(message.id), () => clock);
    for (let attempt = 1; attempt <= 7; attempt++) {
      await work.engine.drain(); const pending = await event(message.id);
      assert.equal(pending.status, 'RETRY'); assert.equal(pending.attemptCount, attempt); assert.equal(pending.originRequestId, origins.get('long-outage'));
      assert.ok(pending.nextAttemptAt.getTime() - clock.getTime() >= 1000 && pending.nextAttemptAt.getTime() - clock.getTime() <= 60_000);
      clock = pending.nextAttemptAt;
    }
    const old = new Date(Date.now() - 70 * 24 * 60 * 60_000);
    await fixture.core.domainMessage.update({ where: { id: message.id }, data: { createdAt: old, expiresAt: new Date(old.getTime() + 30 * 24 * 60 * 60_000) } });
    assert.ok((await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } })).payloadCiphertext);
    await work.engine.drain(); assert.equal((await event(message.id)).status, 'DELIVERED'); await oneBooking('long-outage');
    const attempts = await db.financeOutboxAttempt.findMany({ where: { eventId: message.id }, orderBy: { attemptNumber: 'asc' } });
    assert.equal(attempts.length, 8); assert.equal(new Set(attempts.map((row: any) => row.id)).size, 8); assert.ok(attempts.every((row: any) => row.id !== row.leaseToken));
    assert.deepEqual(observedAttempts, attempts.map((row: any) => row.id));
    assert.equal(attempts.at(-1).status, 'DELIVERED'); assert.equal(JSON.stringify(attempts).includes('SYNTHETIC_PRIVATE_CONNECTION_DETAIL'), false); await work.close();
  });

  await t.test('bounded backfill retains IDs, duplicate publish conflicts, and monitor sees backlog plus real SQL denial/recovery', async () => {
    const message = await publish('backfill'), seed = await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: message.id } });
    await db.financeOutboxEvent.delete({ where: { eventId: message.id } });
    const ids = [message.id, ...Array.from({ length: 1004 }, () => randomUUID())], old = new Date(Date.now() - 360_000);
    await fixture.core.domainMessage.createMany({ data: ids.slice(1).map(id => ({ id, correlationId: seed.correlationId, idempotencyKey: 'legacy-finance:' + id,
      protocol: seed.protocol, sourceDomain: seed.sourceDomain, targetDomain: seed.targetDomain, sourceRecordId: seed.sourceRecordId,
      payloadCiphertext: seed.payloadCiphertext, payloadHash: seed.payloadHash, expiresAt: seed.expiresAt, createdAt: old })) });
    // The expand migration also captures old-writer INSERTs. Removing only its
    // technical rows reproduces messages which predate that trigger.
    await db.financeOutboxEvent.deleteMany({ where: { recordId: { in: ids } } });
    const clock = new Date(), transport = adapter(() => clock);
    await transport.backfill();
    const firstPage = await db.financeOutboxEvent.count({ where: { recordId: { in: ids } } });
    assert.ok(firstPage > 0 && firstPage <= 1000 && firstPage < ids.length, 'one bounded backfill transaction must leave the following page');
    for (let page = 0; page < 20 && await db.financeOutboxEvent.count({ where: { recordId: { in: ids } } }) < ids.length; page++) await transport.backfill();
    assert.equal(await db.financeOutboxEvent.count({ where: { recordId: { in: ids } } }), ids.length);
    await transport.backfill(); assert.equal(await db.financeOutboxEvent.count({ where: { recordId: { in: ids } } }), ids.length);
    const sender = createModuleDomainMessageRuntime('app.hocketapp', fixture.core);
    try { await assert.rejects(sender.publish({ ...input('backfill'), payload: { ...input('backfill').payload, amountCents: 9999 } }), { code: 'DOMAIN_MESSAGE_IDEMPOTENCY_CONFLICT', statusCode: 409 }); }
    finally { await sender.dispose(); }
    const notices: Array<Record<string, unknown>> = [], engine = createOutboxDispatcher(transport.store, { now: () => clock, intervalMs: 3_600_000 });
    const resource = { async close() { await engine.stop(); transport.close(); resources.delete(resource); } }; resources.add(resource);
    engine.watch(notice => { notices.push({ ...notice }); }); await engine.checkHealth();
    assert.ok(notices.some(notice => notice.code === 'OUTBOX_BACKLOG_WARNING' && Number(notice.pending) >= 1004));
    await fixture.admin('core', client => client.query('REVOKE SELECT ON core.finance_outbox_events FROM core_user').then(() => undefined));
    try { await engine.checkHealth(); assert.ok(notices.some(notice => notice.code === 'OUTBOX_MONITOR_UNAVAILABLE')); }
    finally { await fixture.admin('core', client => client.query('GRANT SELECT ON core.finance_outbox_events TO core_user').then(() => undefined)); }
    await engine.checkHealth(); assert.ok(notices.some(notice => notice.code === 'OUTBOX_MONITOR_RECOVERED'));
    assert.equal(JSON.stringify(notices).includes('SYNTHETIC_PRIVATE_FINANCE'), false); assert.ok([...origins.values()].every(id => !JSON.stringify(notices).includes(id)));
    await resource.close();
  });
});
