import test from 'node:test';
import assert from 'node:assert/strict';
import { persistPdfTask, processPdfTask, type PdfTask, type PdfTaskStore } from '../apps/backend/dist/core/background-jobs/pdf-queue.js';

function fixture() {
  const rows = new Map<string, PdfTask>();
  const store: PdfTaskStore = {
    find: async id => rows.get(id) ?? null,
    insert: async task => { rows.set(task.id, task); return task; },
    pending: async () => [...rows.values()].filter(row => row.status !== 'COMPLETED'),
    claim: async (id, lease) => { const task = rows.get(id)!; if (task.status === 'PROCESSING') return false;
      task.status = 'PROCESSING'; task.leaseToken = lease; task.attemptCount++; return true; },
    complete: async (id, lease, ref) => { const task = rows.get(id)!; if (task.leaseToken !== lease) return false;
      task.status = 'COMPLETED'; task.resultRef = ref; return true; },
    fail: async id => { rows.get(id)!.status = 'FAILED'; },
  };
  return { rows, store };
}
test('persistent identity survives queue deletion and separates users and document versions', async () => {
  const { store } = fixture(); const input = { documentId: 'd1', sourceVersion: '1', operation: 'pdf' };
  const first = await persistPdfTask(store, 'a', input);
  assert.equal((await persistPdfTask(store, 'a', input)).id, first.id);
  assert.notEqual((await persistPdfTask(store, 'b', input)).id, first.id);
  assert.notEqual((await persistPdfTask(store, 'a', { ...input, sourceVersion: '2' })).id, first.id);
});
test('authorization failure never invokes rendering; an exact retry reuses one artifact', async () => {
  const { store } = fixture();
  const task = await persistPdfTask(store, 'a', { documentId: 'd1', sourceVersion: '1', operation: 'pdf' });
  let allowed = false, calls = 0;
  const processor = { authorize: async () => { if (!allowed) throw Error('denied'); }, process: async () => { calls++; return 'artifact-' + task.id; } };
  await assert.rejects(processPdfTask(store, processor, task.id), /denied/); assert.equal(calls, 0);
  allowed = true;
  const first = await processPdfTask(store, processor, task.id);
  assert.equal(await processPdfTask(store, processor, task.id), first); assert.equal(calls, 1);
});
