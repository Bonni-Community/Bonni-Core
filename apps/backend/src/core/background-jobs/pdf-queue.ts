import { createHash, randomUUID } from 'node:crypto';
import { Queue, Worker, DelayedError, type ConnectionOptions } from 'bullmq';
import { pdfJobSchema, type PdfJob } from '@bonni/core-contracts';

export const PDF_QUEUE = 'bonni-kontor-pdf-v1';
const MAX_ATTEMPTS = 5;
export type PdfTask = PdfJob & { id: string; requestedBy: string; status: string; attemptCount: number; leaseToken: string | null; resultRef: string | null; originRequestId?: string | null };
export type PdfTaskStore = {
  find(id: string): Promise<PdfTask | null>;
  insert(task: PdfTask): Promise<PdfTask>;
  pending(ids?: readonly string[]): Promise<PdfTask[]>;
  claim(id: string, token: string): Promise<boolean>;
  complete(id: string, token: string, resultRef: string): Promise<boolean>;
  fail(id: string, token: string): Promise<void>;
};
export type PdfProcessor = {
  available?(id: string): boolean;
  // Must recheck document ownership, current version, erasure and applicable
  // private-document grants before reading bytes, on every attempt.
  authorize(task: PdfTask): Promise<void>;
  // Must use task.id as the permanent artifact key and atomically reuse or
  // finish that artifact after a crash. Never create financial postings here.
  process(task: PdfTask): Promise<string>;
};

export function pdfTaskId(requestedBy: string, input: PdfJob) {
  return createHash('sha256').update(JSON.stringify(['app.kontorapp', requestedBy, input.documentId, input.sourceVersion, input.operation])).digest('hex');
}
export async function persistPdfTask(store: PdfTaskStore, requestedBy: string, value: unknown, originRequestId: string | null = null) {
  if (!requestedBy) throw new Error('PDF_IDENTITY_REQUIRED');
  const input = pdfJobSchema.parse(value);
  const id = pdfTaskId(requestedBy, input);
  const existing = await store.find(id);
  if (existing) return existing;
  return store.insert({ ...input, id, requestedBy, originRequestId, status: 'PENDING', attemptCount: 0, leaseToken: null, resultRef: null });
}
export async function processPdfTask(store: PdfTaskStore, processor: PdfProcessor, id: string) {
  const task = await store.find(id);
  if (!task) throw new Error('PDF_TASK_MISSING');
  if (task.status === 'COMPLETED') return task.resultRef;
  if (task.attemptCount >= MAX_ATTEMPTS) throw new Error('PDF_ATTEMPTS_EXHAUSTED');
  const lease = randomUUID();
  if (!await store.claim(id, lease)) throw new Error('PDF_TASK_BUSY');
  try {
    await processor.authorize(task);
    const resultRef = await processor.process(task);
    if (!resultRef || resultRef.length > 200) throw new Error('PDF_RESULT_REFERENCE_INVALID');
    if (!await store.complete(id, lease, resultRef)) throw new Error('PDF_LEASE_LOST');
    return resultRef;
  } catch (error) { await store.fail(id, lease); throw error; }
}

export function createPdfQueue(connection: ConnectionOptions, store: PdfTaskStore) {
  const queue = new Queue(PDF_QUEUE, { connection });
  queue.on('error', () => {}); // Caller observes availability through drain/status.
  async function drain(ids?: readonly string[]) {
    for (const task of await store.pending(ids)) {
      // Redis holds an opaque ID and optional technical request ID, never document data. PostgreSQL owns state and reconstruction.
      const current = await queue.getJob(task.id);
      if (current && await current.getState() === 'failed') await current.retry();
      else await queue.add('document', { id: task.id, originRequestId: task.originRequestId ?? null }, { jobId: task.id,
        attempts: MAX_ATTEMPTS, backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { count: 100 }, removeOnFail: { count: 1000 } });
    }
  }
  return { drain, close: () => queue.close() };
}

// Invoke only from a separate Kontor worker process with its own limited
// document capability. Never start CPU-heavy processing in the Core API.
export function startPdfWorker(connection: ConnectionOptions, store: PdfTaskStore, processor: PdfProcessor) {
  return new Worker(PDF_QUEUE, async (job, token) => {
    if (!/^[a-f0-9]{64}$/.test(String(job.data?.id))) throw new Error('PDF_JOB_REFERENCE_INVALID');
    if (processor.available && !processor.available(job.data.id)) {
      await job.moveToDelayed(Date.now() + 15000, token);
      throw new DelayedError();
    }
    return processPdfTask(store, processor, job.data.id);
  }, { connection, concurrency: 1, lockDuration: 60_000 });
}
