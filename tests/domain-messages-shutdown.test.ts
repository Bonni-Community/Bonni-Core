import assert from 'node:assert/strict';
import test from 'node:test';
import {messageStore} from './helpers/domain-message-store.ts';

process.env.MASTER_KEY ??= 'synthetic-domain-message-shutdown-key';
process.env.DATABASE_URL ??= 'postgresql://synthetic@127.0.0.1:1/domain_shutdown';
const { createModuleDomainMessageRuntime } = await import('../apps/backend/dist/core/domain-messages/domain-message-runtime.js');

const protocol = 'bonni.finance.kontor.hocket-settlement.released/v1';
const firstMessageId='c'+'0'.repeat(24);
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function fixture(hooks:{create?:()=>Promise<void>;readDelivery?:()=>Promise<void>;commit?:()=>Promise<void>;sweep?:()=>Promise<void>;retry?:()=>Promise<void>}={}){
 let backfills=0;return messageStore({...hooks,backfill:async()=>{backfills++;if(backfills===1)await hooks.sweep?.();else await hooks.retry?.();}});
}
const message = () => ({ protocol, idempotencyKey: 'synthetic-settlement-1', payload: { settlement: 'synthetic' } });

test('domain shutdown waits for delivery commit, immediately revokes the port and shares completion', async () => {
  const commitStarted = deferred(), commit = deferred();
  const store = fixture({ commit: async () => { commitStarted.resolve(); await commit.promise; } });
  const sender = createModuleDomainMessageRuntime('app.hocketapp', store.db);
  const receiver = createModuleDomainMessageRuntime('app.kontorapp', store.db);
  let handled = 0;
  receiver.subscribe(protocol, async () => { handled++; });
  try {
    await sender.publish(message()); await commitStarted.promise;
    const stopped = receiver.dispose();
    assert.equal(receiver.dispose(), stopped);
    await assert.rejects(receiver.get(firstMessageId), /DOMAIN_MESSAGE_RUNTIME_DISPOSED/);
    let finished = false;
    void stopped.then(() => { finished = true; });
    await Promise.resolve(); assert.equal(finished, false);
    assert.equal(store.rows.get(firstMessageId)?.status, 'DELIVERING');
    commit.resolve(); await stopped;
    assert.equal(store.rows.get(firstMessageId)?.status, 'DELIVERED');
    assert.equal(handled, 1);
  } finally { commit.resolve(); await Promise.all([receiver.dispose(), sender.dispose()]); }
});

test('domain shutdown waits for a publication already writing its durable record', async () => {
  const started = deferred(), write = deferred();
  const store = fixture({ create: async () => { started.resolve(); await write.promise; } });
  const sender = createModuleDomainMessageRuntime('app.hocketapp', store.db);
  const published = sender.publish(message()); await started.promise;
  const stopped = sender.dispose();
  let finished = false; void stopped.then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false);
  await assert.rejects(sender.publish(message()), /DOMAIN_MESSAGE_RUNTIME_DISPOSED/);
  write.resolve(); await published; await stopped;
  assert.equal(store.rows.size, 1);
});

test('domain shutdown drains the independent initial reconcile and prevents queries after revocation', async () => {
  const started = deferred(), sweep = deferred();
  const store = fixture({ sweep: async () => { started.resolve(); await sweep.promise; } });
  const receiver = createModuleDomainMessageRuntime('app.kontorapp', store.db);
  receiver.subscribe(protocol, async () => {}); await started.promise;
  const queriesBeforeClose=store.pendingQueries();
  const stopped = receiver.dispose();
  let finished = false; void stopped.then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false);
  sweep.resolve(); await stopped;
  assert.equal(store.pendingQueries(), queriesBeforeClose);
});

test('domain shutdown waits for the timed failed-delivery retry and prevents its next query', async () => {
  const started = deferred(), retry = deferred();
  const store = fixture({ retry: async () => { started.resolve(); await retry.promise; } });
  const receiver = createModuleDomainMessageRuntime('app.kontorapp', store.db, { retrySweepIntervalMs: 10 });
  receiver.subscribe(protocol, async () => {});
  // Keep the event loop available for the runtime's unref'ed timer.
  await new Promise<void>(done => setTimeout(done, 25));
  await started.promise;
  const queriesBeforeClose = store.pendingQueries();
  const stopped = receiver.dispose();
  let finished = false; void stopped.then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false);
  retry.resolve(); await stopped;
  assert.equal(store.pendingQueries(), queriesBeforeClose);
});

test('domain shutdown includes delivery spawned by an already admitted publication', async () => {
  const writing = deferred(), write = deferred(), reading = deferred(), read = deferred();
  const store = fixture({
    create: async () => { writing.resolve(); await write.promise; },
    readDelivery: async () => { reading.resolve(); await read.promise; },
  });
  const sender = createModuleDomainMessageRuntime('app.hocketapp', store.db);
  const receiver = createModuleDomainMessageRuntime('app.kontorapp',store.db);
  receiver.subscribe(protocol,async()=>{});
  const published = sender.publish(message()); await writing.promise;
  const stopped = sender.dispose();
  let finished = false; void stopped.then(() => { finished = true; });
  write.resolve(); await published; await reading.promise;
  await Promise.resolve(); await Promise.resolve(); assert.equal(finished, false);
  read.resolve(); await stopped;
  await receiver.dispose();
  assert.equal(store.rows.size, 1);
});

test('domain shutdown reports a fixed failure after a failed final delivery write', async () => {
  const started = deferred(), commit = deferred();
  const store = fixture({ commit: async () => { started.resolve(); await commit.promise; } });
  const update = store.db.domainMessage.update.bind(store.db.domainMessage);
  store.db.domainMessage.update = (async (input: any) => {
    if (input.data.status === 'FAILED') throw Error('private database connection detail');
    return update(input);
  }) as unknown as typeof store.db.domainMessage.update;
  const sender = createModuleDomainMessageRuntime('app.hocketapp', store.db);
  const receiver = createModuleDomainMessageRuntime('app.kontorapp', store.db);
  receiver.subscribe(protocol, async () => {});
  await sender.publish(message()); await started.promise;
  const rejected = assert.rejects(receiver.dispose(), /^Error: DOMAIN_MESSAGE_SHUTDOWN_FAILED$/);
  commit.reject(Error('private database connection detail'));
  await rejected; await sender.dispose();
});
