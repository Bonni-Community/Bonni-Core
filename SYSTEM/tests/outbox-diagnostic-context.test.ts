import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import {
  getDiagnosticRequest, withDiagnosticRequest, withDiagnosticOutboxAttempt,
} from '../apps/backend/dist/core/logger/diagnostic-context.js';
import { privateValue, privateMessage } from '../apps/backend/scripts/runtime/log-privacy.mjs';

test('parallel outbox attempts restore their persisted origins without inheriting another request context', async () => {
  const parent = { requestId: randomUUID(), method: 'POST', path: '/synthetic/finance' };
  const first = { eventId: randomUUID(), attemptId: randomUUID(), originRequestId: randomUUID(), moduleId: 'app.kontorapp' };
  const second = { eventId: randomUUID(), attemptId: randomUUID(), originRequestId: randomUUID(), moduleId: 'app.stueberlapp' };
  await withDiagnosticRequest(parent, async () => {
    await Promise.all([first, second].map(value => withDiagnosticOutboxAttempt(value, async () => {
      await Promise.resolve(); await Promise.resolve();
      const observed = getDiagnosticRequest();
      assert.equal(observed?.requestId, value.originRequestId);
      assert.equal(observed?.originRequestId, value.originRequestId);
      assert.equal(observed?.eventId, value.eventId);
      assert.equal(observed?.attemptId, value.attemptId);
      assert.equal(observed?.operationId, value.attemptId);
      assert.equal(observed?.moduleId, value.moduleId);
      assert.equal(observed?.method, 'OUTBOX');
      assert.notEqual(observed?.requestId, parent.requestId);
      assert.ok(Object.isFrozen(observed));
    })));
    assert.deepEqual(getDiagnosticRequest(), parent);
  });
  assert.equal(getDiagnosticRequest(), undefined);
});

test('retries keep the event and origin but get distinct attempts, including a rejected async operation', async () => {
  const common = { eventId: randomUUID(), originRequestId: randomUUID() };
  const firstAttempt = randomUUID(), secondAttempt = randomUUID();
  const failure = new Error('synthetic failure');
  await assert.rejects(withDiagnosticOutboxAttempt({ ...common, attemptId: firstAttempt }, async () => {
    await Promise.resolve();
    assert.equal(getDiagnosticRequest()?.attemptId, firstAttempt);
    throw failure;
  }), error => error === failure);
  assert.equal(getDiagnosticRequest(), undefined);
  const result = await withDiagnosticOutboxAttempt({ ...common, attemptId: secondAttempt }, async () => {
    await Promise.resolve();
    assert.equal(getDiagnosticRequest()?.requestId, common.originRequestId);
    assert.equal(getDiagnosticRequest()?.eventId, common.eventId);
    assert.equal(getDiagnosticRequest()?.attemptId, secondAttempt);
    assert.notEqual(getDiagnosticRequest()?.attemptId, firstAttempt);
    return 'same-receipt';
  });
  assert.equal(result, 'same-receipt');
  assert.equal(getDiagnosticRequest(), undefined);
});

test('unknown or invalid historical references remain unknown and cannot leak into a delivery context', () => {
  const eventId = randomUUID(), attemptId = randomUUID();
  const input = { eventId, attemptId, originRequestId: null, leaseToken: 'private-lease-token', payload: 'private-financial-data' };
  withDiagnosticOutboxAttempt(input, () => {
    const observed = getDiagnosticRequest();
    assert.equal(observed?.originRequestId, null);
    assert.equal(observed?.requestId, eventId);
    assert.equal(observed?.attemptId, attemptId);
    assert.ok(!JSON.stringify(observed).includes('private-'));
  });
  const returned = withDiagnosticOutboxAttempt({ eventId: '../private/path', attemptId: 'secret-attempt', originRequestId: 'private-origin' }, () => {
    const observed = getDiagnosticRequest();
    assert.equal(observed?.originRequestId, null);
    assert.equal(observed?.eventId, undefined);
    assert.equal(observed?.attemptId, undefined);
    assert.match(observed?.requestId ?? '', /^[a-f0-9-]{36}$/);
    return 17;
  });
  assert.equal(returned, 17, 'diagnostic corruption must not block an authorized business operation');
});

test('privacy keeps only validated outbox IDs and aggregate monitoring fields', () => {
  const ids = { requestId: randomUUID(), originRequestId: randomUUID(), eventId: randomUUID(), attemptId: randomUUID() };
  const safe = privateValue({ ...ids, channel: 'FINANCE_SYNC', pending: 101, oldestAgeMs: 300001,
    warning: true, attemptCount: 6, leaseToken: randomUUID(), payload: { amount: 12345, password: 'private' }, unknown: 'private' });
  assert.deepEqual(safe, { ...ids, channel: 'FINANCE_SYNC', pending: 101, oldestAgeMs: 300001, warning: true, attemptCount: 6 });
  assert.deepEqual(privateValue({ eventId: 'private-event', originRequestId: 'private-origin', attemptId: 'private-attempt',
    channel: 'private-channel', oldestAgeMs: Infinity, pending: NaN }), {});
  for (const code of ['OUTBOX_BACKLOG_WARNING', 'OUTBOX_BACKLOG_RECOVERED', 'OUTBOX_MONITOR_UNAVAILABLE', 'OUTBOX_MONITOR_RECOVERED']) {
    assert.equal(privateMessage(code), code);
  }
});

test('Core CUID event references remain visible without widening request, account or attempt identifiers', () => {
  const eventId = 'c' + 'a'.repeat(24), attemptId = randomUUID();
  withDiagnosticOutboxAttempt({ eventId, attemptId, originRequestId: null }, () => {
    const observed = getDiagnosticRequest();
    assert.equal(observed?.eventId, eventId);
    assert.equal(observed?.attemptId, attemptId);
    assert.equal(observed?.originRequestId, null);
    assert.notEqual(observed?.requestId, eventId);
    assert.match(observed?.requestId ?? '', /^[a-f0-9-]{36}$/);
  });
  assert.deepEqual(privateValue({ eventId, requestId: eventId, attemptId: eventId, originRequestId: eventId,
    accountId: eventId, id: eventId }), { eventId });
});

test('Winston uses the persisted attempt context rather than caller-supplied trace fields', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-finance-diagnostic-'));
  process.env.BONNI_LOG_ROOT = directory;
  process.env.MASTER_KEY ??= 'synthetic-finance-diagnostic-key';
  process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/finance_diagnostic_unit';
  process.env.LOG_LEVEL = 'info';
  const { logger, closeCoreLogging } = await import('../apps/backend/dist/core/logger/logger.js');
  try {
    const context = { eventId: 'c' + 'b'.repeat(24), attemptId: randomUUID(), originRequestId: randomUUID() };
    const recorded = new Promise<Record<PropertyKey, unknown>>(resolve => logger.once('data', resolve));
    withDiagnosticOutboxAttempt(context, () => logger.warn('OUTBOX_BACKLOG_WARNING', {
      eventId: randomUUID(), attemptId: randomUUID(), originRequestId: randomUUID(), requestId: randomUUID(),
      pending: 101, oldestAgeMs: 300001, channel: 'FINANCE_SYNC', leaseToken: 'private-lease-token', payload: 'private-payload',
    }));
    const record = await recorded;
    for (const key of ['eventId', 'attemptId', 'originRequestId'] as const) assert.equal(record[key], context[key]);
    assert.equal(record.requestId, context.originRequestId);
    const symbol = Object.getOwnPropertySymbols(record).find(value => value.description === 'bonni-core-line');
    assert.ok(symbol);
    const line = String(record[symbol]);
    for (const value of Object.values(context)) assert.ok(line.includes(value));
    assert.ok(line.includes('OUTBOX_BACKLOG_WARNING'));
    assert.ok(line.includes('"pending":101'));
    assert.ok(!line.includes('private-lease-token'));
    assert.ok(!line.includes('private-payload'));
  } finally {
    closeCoreLogging({ rotate: false });
    await rm(directory, { recursive: true, force: true });
  }
});
