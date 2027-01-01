import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBarOpenTabsState } from '../apps/frontend/src/system/feature-modules/barOpenTabsState.js';
const scope = 'stueberl.bar.open-tabs';
const snapshot = (revision: string, streamId = 'a') => ({ type: 'snapshot' as const, scope: scope as typeof scope, streamId, revision, generatedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 60000).toISOString(), data: { openBierdeckelByMember: {} } });
const event = (revision: string, streamId = 'a') => ({ type: 'invalidate' as const, scope: scope as typeof scope, streamId, revision, eventId: `${streamId}-${revision}` });
const deferred = () => { let resolve!: (value: any) => void; const promise = new Promise<any>(done => { resolve = done; }); return { promise, resolve }; };

test('observing a revision never applies data; a stale in-flight snapshot cannot overwrite newer observation', async () => {
  const first = deferred(), applied: string[] = []; let calls = 0;
  const state = createBarOpenTabsState({ fetchSnapshot: () => ++calls === 1 ? first.promise : Promise.resolve(snapshot('3')), fetchDelta: async () => ({ scope, streamId: 'a', revision: '0', type: 'delta' as const, afterRevision: '0', reset: true, events: [], hasMore: false }), onSnapshot: (v: any) => applied.push(v.revision) });
  const work = state.refresh(); state.observe(event('3')); assert.equal(state.inspect().applied, null);
  first.resolve(snapshot('1')); await work;
  assert.deepEqual(applied, ['3']); assert.equal(state.inspect().buffered, 0); state.close();
});
test('out of order and duplicate events use bounded delta recovery; only owning snapshot advances data', async () => {
  let value = '10'; const deltas: any[] = [], applied: string[] = [];
  const state = createBarOpenTabsState({ fetchSnapshot: async () => snapshot(value), fetchDelta: async (q: any) => { deltas.push(q); return { type: 'delta' as const, afterRevision: q.afterRevision, scope, streamId: 'a', revision: '13', reset: false, hasMore: false, events: [event('11'), event('12'), event('13')] }; }, onSnapshot: (v: any) => applied.push(v.revision) });
  await state.refresh(); value = '13'; state.observe(event('13')); state.observe(event('11')); state.observe(event('13')); await state.refresh();
  assert.ok(deltas.some(v => v.afterRevision === '10')); assert.equal(applied.at(-1), '13'); assert.equal(state.inspect().buffered, 0); state.close();
});
test('1001 events during snapshot discard the in-flight generation and resnapshot without growing memory', async () => {
  const first = deferred(), applied: string[] = []; let calls = 0;
  const state = createBarOpenTabsState({ fetchSnapshot: () => ++calls === 1 ? first.promise : Promise.resolve(snapshot('1001')), fetchDelta: async () => ({ scope, streamId: 'a', revision: '0', type: 'delta' as const, afterRevision: '0', reset: true, events: [], hasMore: false }), onSnapshot: (v: any) => applied.push(v.revision) });
  const work = state.refresh(); for (let i = 1; i <= 1001; i++) state.observe(event(String(i)));
  assert.ok(state.inspect().buffered <= 1000); first.resolve(snapshot('0')); await work;
  assert.deepEqual(applied, ['1001']); state.close();
});
test('offline response and old-generation replay cannot restore stale data after recovery', async () => {
  const first = deferred(), applied: string[] = []; let calls = 0;
  const state = createBarOpenTabsState({ fetchSnapshot: () => ++calls === 1 ? first.promise : Promise.resolve(snapshot('0', 'b')), fetchDelta: async () => ({ scope, streamId: 'a', revision: '0', type: 'delta' as const, afterRevision: '0', reset: true, events: [], hasMore: false }), onSnapshot: (v: any) => applied.push(v.streamId + ':' + v.revision) });
  const work = state.refresh(); state.offline(); first.resolve(snapshot('90')); await work; assert.deepEqual(applied, []);
  state.observe({ scope, streamId: 'b', revision: '0' }); await state.online(); state.observe(event('999', 'a')); await state.refresh();
  assert.equal(applied.at(-1), 'b:0'); assert.equal(state.inspect().applied?.streamId, 'b'); state.close();
});
test('missing 24h delta history always recovers through a new snapshot', async () => {
  let value = '1', resets = 0;
  const state = createBarOpenTabsState({ fetchSnapshot: async () => snapshot(value), fetchDelta: async q => { resets++; return { type: 'delta' as const, afterRevision: q.afterRevision, scope, streamId: 'a', revision: '70', reset: true, events: [], hasMore: false }; }, onSnapshot() {} });
  await state.refresh(); value = '70'; state.observe(event('70')); await state.refresh(); assert.ok(resets); assert.equal(state.inspect().applied?.revision, '70'); state.close();
});
