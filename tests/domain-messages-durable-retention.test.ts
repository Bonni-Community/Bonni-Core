import assert from 'node:assert/strict';
import test from 'node:test';
import {messageStore} from './helpers/domain-message-store.ts';

process.env.MASTER_KEY ??= 'synthetic-finance-retention-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/finance_retention';
const { createModuleDomainMessageRuntime } = await import('../apps/backend/dist/core/domain-messages/domain-message-runtime.js');
const durable = 'bonni.finance.kontor.hocket-settlement.released/v1';
const temporary = 'bonni.finance.stueberl.history.requested/v1';
const DAY = 24 * 60 * 60_000;
function fixture(){return messageStore();}
async function until(check: () => boolean) {
  const deadline = performance.now() + 3000;
  while (!check()) { if (performance.now() > deadline) assert.fail('durable-retention-boundary-timeout'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
const message = (protocol = durable) => ({ protocol, idempotencyKey: 'finance-transfer-once', correlationId: 'finance-correlation',
  sourceRecordId: 'confirmed-source-record', payload: { amountCents: 3200, revision: 1 } });

test('a pending financial handoff remains deliverable after its original 30-day timestamp and runtime restart', async () => {
  const f = fixture(), old = createModuleDomainMessageRuntime('app.hocketapp', f.db);
  const initial = await old.publish(message()); await old.dispose();
  const aged = f.age(initial.id), ciphertext = aged.payloadCiphertext;
  assert.ok(aged.expiresAt.getTime() < Date.now() - 30 * DAY);
  const receiver = createModuleDomainMessageRuntime('app.kontorapp', f.db), sender = createModuleDomainMessageRuntime('app.hocketapp', f.db);
  let bookings = 0;
  receiver.subscribe(durable, async input => { assert.equal(input.sourceRecordId, message().sourceRecordId); bookings++; return { targetRecordId: 'one-financial-entry' }; });
  try {
    assert.ok(ciphertext); await until(() => f.rows.get(initial.id)?.status === 'DELIVERED');
    const replay = await sender.publish(message());
    assert.equal(replay.id, initial.id); assert.equal(replay.status, 'DELIVERED');
    assert.equal(bookings, 1); assert.equal(f.rows.size, 1); assert.equal(f.attempts.length, 1);
  } finally { await Promise.all([receiver.dispose(), sender.dispose()]); }
});

test('failed finance survives a long outage, retries after restart and reuses an already committed booking', async () => {
  const f = fixture(), ledger = new Map<string, string>();
  const sender = createModuleDomainMessageRuntime('app.hocketapp', f.db);
  const first = createModuleDomainMessageRuntime('app.kontorapp', f.db, { retrySweepIntervalMs: 3_600_000 });
  first.subscribe(durable, async input => { ledger.set(input.sourceRecordId!, 'canonical-booking'); throw Object.assign(Error('TEMPORARY_ACK_FAILURE'), { statusCode: 503 }); });
  const initial = await sender.publish(message()); await until(() => f.rows.get(initial.id)?.status === 'FAILED');
  await Promise.all([first.dispose(), sender.dispose()]);
  const aged = f.age(initial.id), ciphertext = aged.payloadCiphertext;
  const restarted = createModuleDomainMessageRuntime('app.kontorapp', f.db, { retryBackoffMs: 10, retrySweepIntervalMs: 10 });
  let replays = 0;
  restarted.subscribe(durable, async input => {
    replays++; assert.equal(ledger.get(input.sourceRecordId!), 'canonical-booking');
    return { targetRecordId: ledger.get(input.sourceRecordId!)! };
  });
  const publisher = createModuleDomainMessageRuntime('app.hocketapp', f.db);
  try {
    assert.ok(ciphertext); await until(() => f.rows.get(initial.id)?.status === 'DELIVERED');
    const replay = await publisher.publish(message());
    assert.equal(replay.id, initial.id); assert.equal(replay.status, 'DELIVERED');
    assert.equal(replays, 1); assert.equal(ledger.size, 1); assert.equal(f.attempts.length, 2);
  } finally { await Promise.all([restarted.dispose(), publisher.dispose()]); }
});

for (const status of ['EXPIRED', 'FAILED']) test(`legacy ${status} finance is restored only by the owning exact publish, with one result under concurrent replay`, async () => {
  const f = fixture(), old = createModuleDomainMessageRuntime('app.hocketapp', f.db);
  const initial = await old.publish(message()); await old.dispose();
  Object.assign(f.age(initial.id), { status, payloadCiphertext: null, lastErrorCode: 'DOMAIN_MESSAGE_EXPIRED' });
  // This is a pre-transport legacy row: the new outbox did not exist then.
  f.events.delete(initial.id);
  const sender = createModuleDomainMessageRuntime('app.hocketapp', f.db), receiver = createModuleDomainMessageRuntime('app.kontorapp', f.db);
  let bookings = 0; receiver.subscribe(durable, async () => { bookings++; return { targetRecordId: 'one-restored-booking' }; });
  try {
    await assert.rejects(sender.publish({ ...message(), payload: { amountCents: 9999, revision: 1 } }), { code: 'DOMAIN_MESSAGE_IDEMPOTENCY_CONFLICT', statusCode: 409 });
    assert.equal(f.rows.get(initial.id)?.payloadCiphertext, null); assert.equal(bookings, 0);
    const results = await Promise.all([sender.publish(message()), sender.publish(message())]);
    assert.ok(results.every(row => row.id === initial.id)); await until(() => f.rows.get(initial.id)?.status === 'DELIVERED');
    assert.equal(bookings, 1); assert.equal(f.rows.size, 1); assert.equal(f.attempts.length, 1);
  } finally { await Promise.all([sender.dispose(), receiver.dispose()]); }
});

test('a rejected financial handoff never restarts after expiry or an identical publish', async () => {
  const f = fixture(), first = createModuleDomainMessageRuntime('app.kontorapp', f.db);
  const sender = createModuleDomainMessageRuntime('app.hocketapp', f.db);
  first.subscribe(durable, async () => { throw Object.assign(Error('FINANCE_FORBIDDEN'), { statusCode: 403 }); });
  const initial = await sender.publish(message()); await until(() => f.rows.get(initial.id)?.status === 'REJECTED');
  await Promise.all([sender.dispose(), first.dispose()]); f.age(initial.id);
  const next = createModuleDomainMessageRuntime('app.kontorapp', f.db, { retryBackoffMs: 10, retrySweepIntervalMs: 10 });
  const publisher = createModuleDomainMessageRuntime('app.hocketapp', f.db); let unexpected = 0;
  next.subscribe(durable, async () => { unexpected++; });
  try {
    const replay = await publisher.publish(message()); await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(replay.status, 'REJECTED'); assert.equal(f.rows.get(initial.id)?.status, 'REJECTED');
    assert.equal(f.rows.get(initial.id)?.payloadCiphertext, null); assert.equal(unexpected, 0); assert.equal(f.attempts.length, 1);
  } finally { await Promise.all([next.dispose(), publisher.dispose()]); }
});

for (const failed of [false, true]) test(`temporary ${failed ? 'failed' : 'pending'} history exchange retains ordinary TTL and cannot be revived by replay`, async () => {
  const f = fixture(), sender = createModuleDomainMessageRuntime('app.kontorapp', f.db);
  let first: ReturnType<typeof createModuleDomainMessageRuntime> | undefined;
  if (failed) {
    first = createModuleDomainMessageRuntime('app.stueberlapp', f.db, { retrySweepIntervalMs: 3_600_000 });
    first.subscribe(temporary, async () => { throw Object.assign(Error('TEMPORARY_HISTORY_FAILURE'), { statusCode: 503 }); });
  }
  const initial = await sender.publish(message(temporary));
  if (failed) await until(() => f.rows.get(initial.id)?.status === 'FAILED');
  await Promise.all([sender.dispose(), first?.dispose()]); f.age(initial.id);
  const receiver = createModuleDomainMessageRuntime('app.stueberlapp', f.db, { retryBackoffMs: 10, retrySweepIntervalMs: 10 });
  const publisher = createModuleDomainMessageRuntime('app.kontorapp', f.db); let unexpected = 0;
  receiver.subscribe(temporary, async () => { unexpected++; });
  try {
    await until(() => f.rows.get(initial.id)?.status === 'EXPIRED');
    const replay = await publisher.publish(message(temporary));
    assert.equal(replay.status, 'EXPIRED'); assert.equal(f.rows.get(initial.id)?.payloadCiphertext, null);
    assert.equal(unexpected, 0); assert.equal(f.attempts.length, failed ? 1 : 0);
  } finally { await Promise.all([receiver.dispose(), publisher.dispose()]); }
});
