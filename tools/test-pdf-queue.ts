import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createPdfQueue, startPdfWorker, persistPdfTask, type PdfTaskStore, type PdfTask } from '../apps/backend/dist/core/background-jobs/pdf-queue.js';

const binary = process.env.BONNI_TEST_REDIS_BINARY;
if (!binary) throw new Error('BONNI_TEST_REDIS_BINARY_REQUIRED');
const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
const port = (socket.address() as any).port; await new Promise<void>(resolve => socket.close(() => resolve()));
const child = spawn(binary, ['--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no'], { stdio: ['ignore', 'pipe', 'pipe'] });
const ready = new Promise<void>((resolve, reject) => {
  child.stdout.on('data', data => { if (data.toString().includes('Ready to accept connections')) resolve(); });
  child.once('error', reject); child.once('exit', code => reject(new Error('REDIS_EXIT_' + code)));
});
await ready;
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
const connection = { host: '127.0.0.1', port };
const producer = createPdfQueue(connection, store);
let renders = 0, checks = 0;
const worker = startPdfWorker(connection, store, {
  authorize: async () => { checks++; },
  process: async task => { renders++; return 'artifact-' + task.id; },
});
worker.on('error', () => {});
try {
  await worker.waitUntilReady();
  const task = await persistPdfTask(store, 'synthetic-user', { documentId: 'synthetic-document', sourceVersion: '1', operation: 'pdf' });
  const completed = once(worker, 'completed');
  await producer.drain(); await completed;
  assert.equal(rows.get(task.id)?.status, 'COMPLETED');
  assert.equal(renders, 1); assert.equal(checks, 1);
  await producer.drain();
  assert.equal(renders, 1);
  console.log('Redis/BullMQ delivery and durable completed-task deduplication: passed (synthetic ledger, no private documents).');
} finally {
  await worker.close(); await producer.close();
  child.kill('SIGTERM'); await once(child, 'exit');
}
