import { createHash, randomUUID } from 'node:crypto';
import { Queue, Worker, DelayedError, type ConnectionOptions } from 'bullmq';
import { pdfJobSchema, type PdfJob } from '@bonni/core-contracts';
import { createOutboxDispatcher, outboxError, type OutboxDispatcherOptions, type OutboxMonitorReporter } from '@bonni/outbox';
import type { RegisteredPdfTaskStore } from './prisma-pdf-store.js';
import { withDiagnosticRequest } from '../logger/diagnostic-context.js';

export const PDF_QUEUE = 'bonni-kontor-pdf-v1';
const MAX_ATTEMPTS = 5;
export type PdfTask = PdfJob & { id: string; requestedBy: string; status: string; attemptCount: number; leaseToken: string | null; resultRef: string | null; originRequestId?: string | null;
  leaseUntil?: Date | null;
  processorKey?: string | null; descriptorCiphertext?: string | null; descriptorHash?: string | null;
  authorizationCiphertext?: string | null; authorizationRevision?: number; lastErrorCode?: string | null; lastErrorStatus?: number | null };
export type PdfTaskStore = {
  find(id: string): Promise<PdfTask | null>;
  insert(task: PdfTask): Promise<PdfTask>;
  pending(ids?: readonly string[]): Promise<PdfTask[]>;
  claim(id: string, token: string, authorizationRevision?: number): Promise<boolean>;
  complete(id: string, token: string, resultRef: string): Promise<boolean>;
  fail(id: string, token: string): Promise<void>;
};
export type PdfProcessor = {
  available?(id: string): boolean | Promise<boolean>;
  admit?(task: PdfTask): Promise<boolean>;
  handleFailure?(task: PdfTask, token: string, error: unknown): Promise<boolean>;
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
  if (processor.admit && !await processor.admit(task)) return null;
  if (task.attemptCount >= MAX_ATTEMPTS) throw new Error('PDF_ATTEMPTS_EXHAUSTED');
  const lease = randomUUID();
  if (!await store.claim(id, lease, task.processorKey ? task.authorizationRevision : undefined)) throw new Error('PDF_TASK_BUSY');
  const claimed = { ...task, status: 'PROCESSING', leaseToken: lease };
  try {
    await processor.authorize(claimed);
    const resultRef = await processor.process(claimed);
    if (!resultRef || resultRef.length > 200) throw new Error('PDF_RESULT_REFERENCE_INVALID');
    if (!await store.complete(id, lease, resultRef)) throw new Error('PDF_LEASE_LOST');
    return resultRef;
  } catch (error) {
    if (processor.handleFailure && await processor.handleFailure(claimed, lease, error)) return null;
    await store.fail(id, lease); throw error;
  }
}

export type PdfQueueOptions = Pick<OutboxDispatcherOptions, 'now' | 'intervalMs' | 'monitorIntervalMs' | 'warningRepeatMs' | 'aroundDelivery'> & {
  isActive?: () => boolean;
  legacyIds?: () => readonly string[];
  report?: OutboxMonitorReporter;
};
export type PdfQueueTransport = { drain(ids?: readonly string[]): Promise<void>; close(): Promise<void>; activate?(): void; checkHealth?(): Promise<void> };

export function createPdfQueue(connection: ConnectionOptions, store: RegisteredPdfTaskStore, options: PdfQueueOptions = {}): PdfQueueTransport {
  const queue = new Queue(PDF_QUEUE, { connection });
  queue.on('error', () => {}); // Caller observes availability through drain/status.
  let stopped = false, started = false, cursor: string | undefined, closing: Promise<void> | undefined;
  let selection: readonly string[] | undefined;
  let selectedDrains: Promise<void> = Promise.resolve();
  const hints = new Set<string>(), releases: Array<() => Promise<void>> = [];
  const active = () => !stopped && (options.isActive?.() ?? true);
  const eligible = (task: PdfTask, legacyIds: ReadonlySet<string>) => ['PENDING', 'FAILED', 'PROCESSING'].includes(task.status)
    && task.attemptCount < MAX_ATTEMPTS && (!task.leaseUntil || task.leaseUntil <= new Date())
    && (Boolean(task.processorKey) || legacyIds.has(task.id));
  async function reconstruct() {
    if (!active()) return;
    const requested = [...hints]; hints.clear();
    // Explicit standalone selections retain their historical transport meaning.
    // The module runtime supplies its own live callback IDs instead.
    const legacy = new Set(options.legacyIds?.() ?? requested);
    const page = await store.ready(options.legacyIds ? [...legacy] : undefined, cursor);
    cursor = page.length === 100 ? page.at(-1)!.id : undefined;
    const tasks = new Map(page.filter(task => options.legacyIds || selection === undefined || selection.includes(task.id))
      .map(task => [task.id, task]));
    for (const id of requested) {
      const task = await store.find(id);
      if (task && eligible(task, legacy)) tasks.set(id, task);
    }
    let redisAvailable = true;
    for (const task of tasks.values()) {
      if (!active()) return;
      await store.ensureOutbox(task);
      if (!redisAvailable) continue;
      try {
        const job = await queue.getJob(task.id), state = job && await job.getState();
        if (!active()) return;
        if (!job || state === 'failed' || state === 'completed' || state === 'unknown'
          || state === 'delayed' && requested.includes(task.id)) await store.ensureOutbox(task, true);
      } catch { redisAvailable = false; }
    }
  }
  const dispatcher = createOutboxDispatcher({ ...store.outbox,
    pending: (destinations, now) => store.outbox.pending(destinations, now, selection),
  }, {
    ...options, beforeDrain: reconstruct,
    aroundDelivery: options.aroundDelivery ?? ((event, _lease, work) => withDiagnosticRequest({
      requestId: event.originRequestId || event.eventId, method: 'OUTBOX', path: '[pdf-outbox]',
      moduleId: 'app.kontorapp', operationId: event.eventId,
    }, work)),
  });
  async function send(event: import('@bonni/outbox').OutboxEvent) {
    if (!active()) throw outboxError('PDF_QUEUE_INACTIVE');
    const task = await store.find(event.recordId);
    if (!task) throw outboxError('PDF_TASK_MISSING', true);
    const canonical = await store.ensureOutbox(task);
    if (canonical.eventId !== event.eventId) throw outboxError('PDF_OUTBOX_REFERENCE_INVALID', true);
    if (['COMPLETED', 'WAITING_AUTHORIZATION'].includes(task.status) || task.attemptCount >= MAX_ATTEMPTS) return;
    try {
      const current = await queue.getJob(task.id), state = current && await current.getState();
      if (!active()) throw outboxError('PDF_QUEUE_INACTIVE');
      if (current && state === 'failed') await current.retry();
      else if (current && state === 'delayed') await current.promote();
      else if (!current || state === 'completed' || state === 'unknown') {
        if (current && state !== 'unknown') await current.remove();
        await queue.add('document', { id: task.id, originRequestId: task.originRequestId ?? null }, { jobId: task.id,
          attempts: MAX_ATTEMPTS, backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: { count: 100 }, removeOnFail: { count: 1000 } });
      }
    } catch { throw outboxError('PDF_QUEUE_UNAVAILABLE'); }
  }
  function start() {
    if (started || !active()) return;
    started = true;
    for (const channel of ['BULLMQ_PDF', 'BULLMQ_OCR'] as const) releases.push(dispatcher.register({ channel, target: PDF_QUEUE }, send));
    releases.push(dispatcher.watch(options.report ?? (async notice => {
      const { logger } = await import('../logger/logger.js');
      logger[notice.level](notice.code, { domain: 'core', target: PDF_QUEUE,
        ...('pending' in notice ? { pending: notice.pending, oldestAgeMs: notice.oldestAgeMs } : {}) });
    })));
  }
  return {
    activate: start,
    drain(ids) {
      if (!active()) return Promise.resolve();
      const selected = ids ? [...ids] : undefined;
      if (selected?.some(id => !/^[a-f0-9]{64}$/.test(id))) return Promise.reject(outboxError('PDF_JOB_REFERENCE_INVALID', true));
      const run = async () => {
        if (!active()) return;
        if (!options.legacyIds) selection = selected;
        for (const id of selected ?? []) hints.add(id);
        start(); await dispatcher.drain();
        // A scheduled cycle may already have passed its pending read. Start
        // a fresh cycle before a later standalone selection can replace ours.
        if (!options.legacyIds && active()) await dispatcher.drain();
      };
      if (options.legacyIds) return run();
      return selectedDrains = selectedDrains.catch(() => {}).then(run);
    },
    async checkHealth() { if (active()) { start(); await dispatcher.checkHealth(); } },
    close() {
      if (closing) return closing;
      stopped = true;
      closing = Promise.allSettled([...releases.map(release => release()), dispatcher.stop(), selectedDrains]).then(async results => {
        await queue.close();
        if (results.some(result => result.status === 'rejected')) throw outboxError('PDF_QUEUE_SHUTDOWN_FAILED');
      });
      return closing;
    },
  };
}

// This coordinates trusted app continuations. PDF/image/OCR parsing remains
// behind Capture's isolated parser boundary, outside the Core process.
export function startPdfWorker(connection: ConnectionOptions, store: PdfTaskStore, processor: PdfProcessor) {
  return new Worker(PDF_QUEUE, async (job, token) => {
    try {
    if (!/^[a-f0-9]{64}$/.test(String(job.data?.id))) throw new Error('PDF_JOB_REFERENCE_INVALID');
    if (processor.available && !await processor.available(job.data.id)) {
      await job.moveToDelayed(Date.now() + 15000, token);
      throw new DelayedError();
    }
    return await processPdfTask(store, processor, job.data.id);
    } catch (error) {
      if (error instanceof DelayedError) throw error;
      const failure = error as { code?: unknown; message?: unknown; statusCode?: number };
      const raw = typeof failure?.code === 'string' ? failure.code : failure?.message;
      const code = typeof raw === 'string' && /^(?:PDF|KONTOR|CAPTURE|CORE|IDENTITY|ERASURE|PROTECTED_ORGANIZATION|MODULE_SERVICE|PROCESSING)_[A-Z0-9_]{1,140}$/.test(raw) ? raw : 'PDF_PROCESSING_FAILED';
      const status = Number(failure?.statusCode);
      throw Object.assign(new Error(code), { code, statusCode: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 503 });
    }
  }, { connection, concurrency: 1, lockDuration: 60_000 });
}
