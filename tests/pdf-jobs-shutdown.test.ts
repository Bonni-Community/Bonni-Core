import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import type { PrismaClient } from '@prisma/client';
import { createModulePdfJobs } from '../apps/backend/dist/core/background-jobs/module-pdf-jobs.js';
import { startPdfWorker } from '../apps/backend/dist/core/background-jobs/pdf-queue.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('PDF shutdown waits for worker and producer and shares one completion promise', async () => {
  const work = deferred(), producer = deferred();
  let workerCalls = 0, producerCalls = 0;
  const worker = new EventEmitter() as ReturnType<typeof startPdfWorker>;
  worker.close = ((force?: boolean) => { assert.notEqual(force, true); workerCalls++; return work.promise; });
  const runtime = createModulePdfJobs('app.kontorapp', { backgroundPdfTask: { findMany: async () => [] } } as unknown as PrismaClient, 'redis://127.0.0.1:6379', {
    createPdfQueue: () => ({ drain: async () => {}, close: () => { producerCalls++; return producer.promise; } }),
    startPdfWorker: (() => worker) as typeof startPdfWorker,
  });
  runtime.activate();
  const stopped = runtime.dispose();
  assert.equal(runtime.dispose(), stopped);
  assert.throws(() => runtime.activate(), /PDF_MODULE_INACTIVE/);
  let finished = false;
  void stopped.then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false);
  work.resolve(); await Promise.resolve(); await Promise.resolve(); assert.equal(finished, false);
  producer.resolve(); await stopped;
  assert.equal(finished, true); assert.equal(workerCalls, 1); assert.equal(producerCalls, 1);
});

test('PDF shutdown reports a fixed failure after all resources settle', async () => {
  const work = deferred();
  const worker = new EventEmitter() as ReturnType<typeof startPdfWorker>;
  worker.close = () => work.promise;
  const runtime = createModulePdfJobs('app.kontorapp', { backgroundPdfTask: {} } as unknown as PrismaClient, 'redis://127.0.0.1:6379', {
    createPdfQueue: () => ({ drain: async () => {}, close: async () => { throw Error('private connection detail'); } }),
    startPdfWorker: (() => worker) as typeof startPdfWorker,
  });
  const stopped = runtime.dispose();
  const rejected = assert.rejects(stopped, /^Error: PDF_SHUTDOWN_FAILED$/);
  work.resolve(); await rejected;
});

test('PDF shutdown waits for an admitted SQL scan and never enqueues after deactivation', async () => {
  const scanned = deferred(), scanning = deferred();
  let producerClosed = false, enqueueCalls = 0;
  const worker = new EventEmitter() as ReturnType<typeof startPdfWorker>;
  worker.close = async () => {};
  const runtime = createModulePdfJobs('app.kontorapp', {
    backgroundPdfTask: { findMany: async () => { scanning.resolve(); await scanned.promise; return [{ id: 'durable-task' }]; } },
  } as unknown as PrismaClient, 'redis://127.0.0.1:6379', {
    createPdfQueue: () => ({ drain: async () => { enqueueCalls++; }, close: async () => { producerClosed = true; } }),
    startPdfWorker: (() => worker) as typeof startPdfWorker,
  });
  runtime.activate(); await scanning.promise;
  const stopped = runtime.dispose();
  let finished = false; void stopped.then(() => { finished = true; });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(finished, false); assert.equal(producerClosed, false);
  scanned.resolve(); await stopped;
  assert.equal(producerClosed, true); assert.equal(enqueueCalls, 0);
});

test('PDF shutdown waits for an admitted Redis drain before closing its connection', async () => {
  const enqueued = deferred(), enqueuing = deferred();
  let producerClosed = false;
  const worker = new EventEmitter() as ReturnType<typeof startPdfWorker>;
  worker.close = async () => {};
  const runtime = createModulePdfJobs('app.kontorapp', {
    backgroundPdfTask: { findMany: async () => [{ id: 'durable-task' }] },
  } as unknown as PrismaClient, 'redis://127.0.0.1:6379', {
    createPdfQueue: () => ({ drain: async () => { enqueuing.resolve(); await enqueued.promise; assert.equal(producerClosed, false); }, close: async () => { producerClosed = true; } }),
    startPdfWorker: (() => worker) as typeof startPdfWorker,
  });
  runtime.activate(); await enqueuing.promise;
  const stopped = runtime.dispose();
  await Promise.resolve(); assert.equal(producerClosed, false);
  enqueued.resolve(); await stopped;
  assert.equal(producerClosed, true);
});
