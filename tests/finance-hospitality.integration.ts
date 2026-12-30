import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { financeDatabaseFixture } from './fixtures/finance-outbox-databases.ts';

const REPORTED = 'bonni.finance.kontor.hocket-hospitality.reported/v1';
const RECEIVED = 'bonni.finance.hocket.hospitality.received/v1';
const transferId = (character: string) => `hocket-hospitality-${character.repeat(48)}`;
function payload(character: string) {
  return { schemaVersion: 1, tenantId: 'finance-creditor', organizationId: 'finance-creditor', eventId: 'hospitality-event-' + character,
    eventTitle: 'Synthetische Bewirtung', transferId: transferId(character), sourceOperationId: 'hospitality-operation-' + character,
    kind: 'PAYMENT', method: 'CARD', currency: 'EUR', amountCents: 1250, occurredAt: new Date().toISOString(),
    recordedByAccountId: 'hospitality-operator', evidenceReference: 'synthetic-terminal-evidence-' + character,
    parts: [{ id: 'food', lineId: 'line-food', category: 'FOOD', description: 'Synthetische Speisen', amountCents: 1000 },
      { id: 'tip', lineId: null, category: 'TIP', description: 'Synthetisches Trinkgeld', amountCents: 250 }] };
}
function envelope(value: ReturnType<typeof payload>) {
  return { protocol: REPORTED, sourceDomain: 'hocket', correlationId: value.transferId, sourceRecordId: value.transferId, payload: value };
}

test('real Hocket hospitality import preserves its committed receipt and rolls back all financial writes atomically', { timeout: 180_000 }, async t => {
  process.env.MASTER_KEY ??= 'synthetic-finance-acceptance-master-key';
  const fixture = await financeDatabaseFixture();
  const runtimes: Array<{ dispose(): Promise<void> }> = [];
  t.after(async () => { await Promise.allSettled(runtimes.map(runtime => runtime.dispose())); await fixture.close(); });
  process.env.DATABASE_URL = fixture.coreUrl; process.env.SERVER_DATABASE_URL = fixture.coreUrl; process.env.LOCAL_DATABASE_URL = fixture.coreUrl;
  const { createModuleDomainMessageRuntime } = await import('../apps/backend/dist/core/domain-messages/domain-message-runtime.js');
  const source = createModuleDomainMessageRuntime('app.hocketapp', fixture.core);
  const reverse = createModuleDomainMessageRuntime('app.kontorapp', fixture.core);
  runtimes.push(source, reverse);
  const kontorRoot = process.env.BONNI_FINANCE_TEST_KONTOR_ROOT!;
  const hospitality = await import(pathToFileURL(path.join(kontorRoot, 'backend/src/modules/hocket-hospitality-service.ts')).href);
  assert.equal(hospitality.HOCKET_HOSPITALITY_REPORTED, REPORTED); assert.equal(hospitality.HOCKET_HOSPITALITY_RECEIVED, RECEIVED);
  assert.equal(typeof hospitality.processHocketHospitality, 'function');
  const original = payload('a'), rollback = payload('b');
  let firstReceipt: Record<string, unknown> | undefined, firstCoreReceiptId: string | undefined;
  const booking = async (id: string) => {
    const subledger = await fixture.kontor.kontorSubledger.findUnique({ where: { key: 'app.hocketapp.hospitality' } });
    return subledger ? fixture.kontor.kontorSubledgerItem.findUnique({ where: { subledgerId_sourceModuleKey_sourceExternalId: {
      subledgerId: subledger.id, sourceModuleKey: 'app.hocketapp', sourceExternalId: id,
    } } }) : null;
  };
  const snapshot = async () => ({
    entries: await fixture.kontor.kontorFinanceEntry.count(), allocations: await fixture.kontor.kontorFinancePaymentAllocation.count(),
    histories: await fixture.kontor.kontorFinanceEntryHistory.count(), audits: await fixture.kontor.kontorAuditEntry.count(),
    items: await fixture.kontor.kontorSubledgerItem.count(), counters: await fixture.kontor.kontorCounter.findMany({ orderBy: { key: 'asc' }, select: { key: true, value: true } }),
  });
  const publishSource = (value: ReturnType<typeof payload>) => source.publish({ protocol: REPORTED, correlationId: value.transferId,
    idempotencyKey: value.transferId, sourceRecordId: value.transferId, payload: value });

  await t.test('scoped Kontor role commits components before a real Core receipt publish loses its response, then replays exactly', async () => {
    const restricted = new Client({ connectionString: fixture.kontorUrl }); await restricted.connect();
    try {
      const identity = await restricted.query('SELECT current_database() AS database,current_user AS role,rolsuper,rolcreatedb,rolcreaterole,rolinherit FROM pg_roles WHERE rolname=current_user');
      assert.deepEqual(identity.rows, [{ database: 'finance_kontor', role: 'kontor_user', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false }]);
      await assert.rejects(restricted.query('CREATE TABLE kontor.hospitality_forbidden_fixture (id text)'), { code: '42501' });
      assert.throws(() => fixture.scope.client.domainMessage, /MODULE_DATABASE_DELEGATE_DENIED/);
      assert.throws(() => fixture.scope.client.$queryRawUnsafe, /MODULE_DATABASE_DELEGATE_DENIED/);
      const forward = await publishSource(original);
      let publications = 0;
      const lossy = { async publish(input: Parameters<typeof reverse.publish>[0]) {
        publications++;
        // A separate restricted PostgreSQL connection can already observe all
        // target rows before publication, proving the business commit occurred.
        const committed = await restricted.query('SELECT count(*)::int AS count FROM kontor."KontorFinanceEntry" WHERE source=$1 AND "sourceExternalId" LIKE $2', ['HOCKET_HOSPITALITY', original.transferId + ':%']);
        assert.equal(committed.rows[0].count, 2);
        const item = await booking(original.transferId); assert.ok(item);
        assert.deepEqual(input.payload, item.details.receipt);
        firstReceipt = structuredClone(input.payload);
        const result = await reverse.publish(input); firstCoreReceiptId = result.id;
        throw Object.assign(new Error('SYNTHETIC_HOSPITALITY_RECEIPT_RESPONSE_LOST'), { code: 'SYNTHETIC_HOSPITALITY_RECEIPT_RESPONSE_LOST' });
      } };
      await assert.rejects(hospitality.processHocketHospitality(fixture.scopedKontor, lossy, fixture.instanceIdentity, envelope(original)), { code: 'SYNTHETIC_HOSPITALITY_RECEIPT_RESPONSE_LOST' });
      assert.equal(publications, 1);
      assert.ok(firstCoreReceiptId); assert.ok(firstReceipt);
      const accepted = await booking(original.transferId); assert.ok(accepted);
      assert.equal(accepted.status, 'CLARIFICATION'); assert.equal(accepted.movementType, 'RECEIPT');
      assert.equal(accepted.details.contract, 'hocket.hospitality-finance/v1');
      assert.equal(accepted.details.sourcePayloadHash, hospitality.hospitalityDigest(original));
      assert.deepEqual(accepted.details.sourcePayload, original);
      assert.deepEqual(accepted.details.receipt, firstReceipt);
      assert.equal(accepted.details.receipt.journalState, 'UNCLASSIFIED');
      const entries = await fixture.kontor.kontorFinanceEntry.findMany({ where: { source: 'HOCKET_HOSPITALITY', sourceExternalId: { startsWith: original.transferId + ':' } }, orderBy: { sequenceNumber: 'asc' } });
      assert.equal(entries.length, 2);
      assert.deepEqual(entries.map((entry: { sourceExternalId: string }) => entry.sourceExternalId), original.parts.map(part => original.transferId + ':' + part.id));
      assert.ok(entries.every((entry: { postingState: string; settlementState: string; ledgerAccountId: string | null; taxRateId: string | null }) => entry.postingState === 'LEGACY_UNRESOLVED' && entry.settlementState === 'PAID' && entry.ledgerAccountId === null && entry.taxRateId === null));
      assert.deepEqual(entries.map((entry: { amount: { toString(): string } }) => entry.amount.toString()), ['10', '2.5']);
      const beforeReplay = await snapshot();
      assert.deepEqual({ entries: beforeReplay.entries, allocations: beforeReplay.allocations, histories: beforeReplay.histories, audits: beforeReplay.audits, items: beforeReplay.items }, { entries: 2, allocations: 2, histories: 2, audits: 2, items: 1 });
      const replay = await hospitality.processHocketHospitality(fixture.scopedKontor, reverse, fixture.instanceIdentity, envelope(structuredClone(original)));
      assert.equal(replay.targetRecordId, original.transferId); assert.deepEqual(replay.result.entries, accepted.details.receipt.entries);
      assert.deepEqual(await snapshot(), beforeReplay, 'receipt replay cannot allocate new counters, entries, payments, history or audit');
      assert.deepEqual((await booking(original.transferId)).details.receipt, firstReceipt);
      const coreReceipts = await fixture.core.domainMessage.findMany({ where: { protocol: RECEIVED, correlationId: original.transferId } });
      assert.equal(coreReceipts.length, 1); assert.equal(coreReceipts[0]!.id, firstCoreReceiptId);
      assert.equal(coreReceipts[0]!.sourceDomain, 'kontor'); assert.equal(coreReceipts[0]!.targetDomain, 'hocket');
      assert.equal(coreReceipts[0]!.sourceRecordId, original.transferId); assert.ok(coreReceipts[0]!.payloadCiphertext);
      assert.equal(await fixture.core.financeOutboxEvent.count({ where: { recordId: firstCoreReceiptId } }), 1);
      assert.equal((await fixture.core.domainMessage.findUniqueOrThrow({ where: { id: forward.id } })).status, 'PENDING', 'this test invokes the receiver directly; no unperformed Core ACK is claimed');
    } finally { await restricted.end(); }
  });

  await t.test('the same transfer with a different source hash fails 409 without extra target rows or receipts', async () => {
    const before = await snapshot();
    const receipts = await fixture.core.domainMessage.count({ where: { protocol: RECEIVED, correlationId: original.transferId } });
    await assert.rejects(hospitality.processHocketHospitality(fixture.scopedKontor, reverse, fixture.instanceIdentity,
      envelope({ ...original, eventTitle: 'Conflicting synthetic event title' })), { code: 'KONTOR_HOSPITALITY_REPLAY_CONFLICT', statusCode: 409 });
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual((await booking(original.transferId)).details.receipt, firstReceipt);
    assert.equal(await fixture.core.domainMessage.count({ where: { protocol: RECEIVED, correlationId: original.transferId } }), receipts);
  });

  await t.test('a real SQL trigger failure at the final subledger receipt rolls back components, allocations, history, audit and numbering', async () => {
    await publishSource(rollback);
    const before = await snapshot();
    await fixture.admin('kontor', async client => {
      await client.query(`CREATE FUNCTION kontor.reject_hospitality_fixture() RETURNS trigger LANGUAGE plpgsql AS $fixture$
        BEGIN IF NEW."sourceModuleKey"='app.hocketapp' AND NEW."sourceExternalId"='${transferId('b')}' THEN
          RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='SYNTHETIC_HOSPITALITY_RECEIPT_REJECTED';
        END IF; RETURN NEW; END $fixture$`);
      await client.query('CREATE TRIGGER reject_hospitality_fixture BEFORE INSERT OR UPDATE ON kontor."KontorSubledgerItem" FOR EACH ROW EXECUTE FUNCTION kontor.reject_hospitality_fixture()');
    });
    try {
      await assert.rejects(hospitality.processHocketHospitality(fixture.scopedKontor, reverse, fixture.instanceIdentity, envelope(rollback)), error => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /SYNTHETIC_HOSPITALITY_RECEIPT_REJECTED/u, 'the real final-write PostgreSQL trigger must cause the rollback');
        return true;
      });
      assert.deepEqual(await snapshot(), before, 'all actual SQL business writes and booking counters must roll back');
      assert.equal(await booking(rollback.transferId), null);
      assert.equal(await fixture.kontor.kontorFinanceEntry.count({ where: { source: 'HOCKET_HOSPITALITY', sourceExternalId: { startsWith: rollback.transferId + ':' } } }), 0);
      assert.equal(await fixture.core.domainMessage.count({ where: { protocol: RECEIVED, correlationId: rollback.transferId } }), 0, 'a failed target transaction must not publish a receipt');
    } finally {
      await fixture.admin('kontor', async client => {
        await client.query('DROP TRIGGER IF EXISTS reject_hospitality_fixture ON kontor."KontorSubledgerItem"');
        await client.query('DROP FUNCTION IF EXISTS kontor.reject_hospitality_fixture()');
      });
    }
    await hospitality.processHocketHospitality(fixture.scopedKontor, reverse, fixture.instanceIdentity, envelope(rollback));
    const after = await snapshot();
    assert.equal(after.entries, before.entries + 2); assert.equal(after.allocations, before.allocations + 2);
    assert.equal(after.histories, before.histories + 2); assert.equal(after.audits, before.audits + 2); assert.equal(after.items, before.items + 1);
    for (const counter of before.counters) assert.equal(after.counters.find((row: { key: string }) => row.key === counter.key)?.value, counter.value + 2);
    assert.equal(await fixture.core.domainMessage.count({ where: { protocol: RECEIVED, correlationId: rollback.transferId } }), 1);
  });
});
