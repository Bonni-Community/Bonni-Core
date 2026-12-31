import { createHash } from 'node:crypto';
import { appendOutboxEvent, createPrismaOutboxStore, type OutboxEvent, type OutboxStore } from '@bonni/outbox';
import { PDF_QUEUE, type PdfTask, type PdfTaskStore } from './pdf-queue.js';

type PdfDatabase = { backgroundPdfTask: any; outboxEvent?: any; $transaction?: any };
const failure = (code: string, statusCode = 503) => Object.assign(new Error(code), { code, statusCode });
const immutableFields = ['id', 'requestedBy', 'documentId', 'sourceVersion', 'operation', 'processorKey', 'descriptorHash'] as const;
function assertSameTask(saved: PdfTask, requested: PdfTask) {
  if (immutableFields.some(field => (saved[field] ?? null) !== (requested[field] ?? null))) {
    throw failure(requested.processorKey ? 'PDF_DESCRIPTOR_CONFLICT' : 'PDF_TASK_IDENTITY_CONFLICT', 409);
  }
}
function transportInput(task: PdfTask) {
  return {
    sourceModule: 'app.kontorapp', channel: task.operation === 'ocr' ? 'BULLMQ_OCR' as const : 'BULLMQ_PDF' as const,
    target: PDF_QUEUE, contractVersion: 'bonni.pdf-jobs/v1', idempotencyKey: task.id,
    contentHash: createHash('sha256').update(JSON.stringify(['bonni.core-pdf-outbox/v1',
      ...immutableFields.map(field => task[field] ?? null)])).digest('hex'),
    recordId: task.id, domain: 'core', aggregateId: task.documentId, originRequestId: task.originRequestId ?? null,
  };
}

export type RegisteredPdfTaskStore = PdfTaskStore & {
  /** Shared engine adapter, scoped to this Core client's owning outbox. */
  readonly outbox: OutboxStore & {
    pending(destinations: Parameters<OutboxStore['pending']>[0], now: Date, recordIds?: readonly string[]): Promise<OutboxEvent[]>;
  };
  ensureOutbox(task: PdfTask, rearm?: boolean): Promise<OutboxEvent>;
  /** Stable pages also reach tasks beyond older already delivered references. */
  ready(legacyIds?: readonly string[], afterId?: string): Promise<PdfTask[]>;
  rebind(task: PdfTask, authorizationCiphertext: string): Promise<boolean>;
  waitForAuthorization(task: PdfTask, code: string): Promise<void>;
  heartbeat(task: PdfTask): Promise<boolean>;
  assertLease(task: PdfTask): Promise<void>;
  recordFailure(task: PdfTask, code: string, status: number, terminal: boolean): Promise<void>;
};

// The worker must receive a domain-scoped client. This store does not expose
// generic database operations or fetch document bytes.
export function createPrismaPdfTaskStore(client: PdfDatabase, leaseMs = 120_000): RegisteredPdfTaskStore {
  const model = client.backgroundPdfTask;
  const outbox = createPrismaOutboxStore({ outboxEvent: client.outboxEvent });
  async function transaction<T>(work: (database: PdfDatabase) => Promise<T>, timeout = 30_000): Promise<T> {
    if (!client.outboxEvent || typeof client.$transaction !== 'function') throw failure('PDF_OUTBOX_DATABASE_REQUIRED');
    for (let attempt = 0;; attempt++) {
      try { return await client.$transaction(work, { isolationLevel: 'Serializable', timeout, maxWait: timeout }); }
      catch (error) {
        // Only database serialization/unique races are repeated. No caller or
        // parser callback is inside this owning transaction.
        if (attempt >= 3 || !['P2034', 'P2002'].includes(String((error as { code?: unknown })?.code))) throw error;
      }
    }
  }
  async function append(database: PdfDatabase, task: PdfTask, rearm: boolean) {
    if (!database.outboxEvent) throw failure('PDF_OUTBOX_DATABASE_REQUIRED');
    const event = await appendOutboxEvent({ outboxEvent: database.outboxEvent }, transportInput(task));
    if (rearm && ['PENDING', 'FAILED', 'PROCESSING'].includes(task.status) && task.attemptCount < 5) {
      // Transport intent may be rearmed after Redis loss or fresh authority.
      // Never replace another dispatcher's active lease or retry schedule.
      const changed = await database.outboxEvent.updateMany({ where: { eventId: event.eventId, status: 'DELIVERED' },
        data: { status: 'PENDING', nextAttemptAt: new Date(), deliveredAt: null, lastErrorCode: null } });
      if (changed.count) return await database.outboxEvent.findUnique({ where: { eventId: event.eventId } }) as OutboxEvent;
    }
    return event;
  }
  return {
    outbox: { ...outbox, pending(destinations, now, recordIds?: readonly string[]) {
      if (recordIds === undefined) return outbox.pending(destinations, now);
      // Narrow before the shared engine's page limit; filtering a returned page
      // would starve a selected event behind unrelated pending events.
      return createPrismaOutboxStore({ outboxEvent: { findMany: (args: any) => client.outboxEvent.findMany({
        ...args, where: { AND: [args.where, { recordId: { in: [...recordIds] } }] },
      }) } }).pending(destinations, now);
    } },
    find: id => model.findUnique({ where: { id } }),
    insert: task => transaction(async database => {
      const saved = await database.backgroundPdfTask.upsert({ where: { id: task.id }, create: task, update: {} });
      assertSameTask(saved, task);
      await append(database, saved, false);
      return saved;
    }),
    ensureOutbox: (task, rearm = false) => transaction(async database => {
      const saved = await database.backgroundPdfTask.findUnique({ where: { id: task.id } });
      if (!saved) throw failure('PDF_TASK_MISSING', 404);
      assertSameTask(saved, task);
      return append(database, saved, rearm);
    }, 1_000),
    pending: ids => model.findMany({ where: { ...(ids ? { id: { in: [...ids] } } : {}), status: { in: ['PENDING', 'FAILED', 'PROCESSING'] }, attemptCount: { lt: 5 },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] }, orderBy: { createdAt: 'asc' }, take: 100 }),
    claim: async (id, leaseToken, authorizationRevision) => (await model.updateMany({ where: { id, status: { in: ['PENDING', 'FAILED', 'PROCESSING'] }, attemptCount: { lt: 5 },
      ...(authorizationRevision === undefined ? {} : { authorizationRevision }),
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] }, data: {
        status: 'PROCESSING', leaseToken, leaseUntil: new Date(Date.now() + (authorizationRevision === undefined ? 10 * 60_000 : leaseMs)), attemptCount: { increment: 1 },
      } })).count === 1,
    complete: async (id, leaseToken, resultRef) => (await model.updateMany({ where: { id, leaseToken, status: 'PROCESSING', leaseUntil: { gt: new Date() } },
      data: { status: 'COMPLETED', resultRef, leaseToken: null, leaseUntil: null, lastErrorCode: null, lastErrorStatus: null } })).count === 1,
    fail: async (id, leaseToken) => { await model.updateMany({ where: { id, leaseToken, status: 'PROCESSING' },
      data: { status: 'FAILED', leaseToken: null, leaseUntil: null, lastErrorCode: 'PDF_PROCESSING_FAILED' } }); },
    ready: (legacyIds, afterId) => model.findMany({ where: {
      ...(afterId ? { id: { gt: afterId } } : {}),
      status: { in: ['PENDING', 'FAILED', 'PROCESSING'] }, attemptCount: { lt: 5 },
      AND: [
        { OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
        ...(legacyIds === undefined ? [] : [{ OR: [{ processorKey: { not: null } }, { id: { in: [...legacyIds] } }] }]),
      ],
    }, orderBy: { id: 'asc' }, take: 100 }),
    rebind: (task, authorizationCiphertext) => transaction(async database => {
      const changed = await database.backgroundPdfTask.updateMany({ where: {
        id: task.id, requestedBy: task.requestedBy, authorizationRevision: task.authorizationRevision ?? 0,
        status: { not: 'COMPLETED' }, attemptCount: { lt: 5 },
        OR: [{ status: { not: 'PROCESSING' } }, { leaseUntil: { lt: new Date() } }],
      }, data: { authorizationCiphertext, authorizationRevision: { increment: 1 }, status: 'PENDING',
        leaseToken: null, leaseUntil: null, lastErrorCode: null, lastErrorStatus: null } });
      if (!changed.count) return false;
      const saved = await database.backgroundPdfTask.findUnique({ where: { id: task.id } });
      if (!saved) throw failure('PDF_TASK_MISSING', 404);
      assertSameTask(saved, task);
      await append(database, saved, true);
      return true;
    }),
    waitForAuthorization: async (task, code) => { await model.updateMany({ where: {
      id: task.id, authorizationRevision: task.authorizationRevision ?? 0,
      ...(task.leaseToken ? { status: 'PROCESSING', leaseToken: task.leaseToken }
        : { status: { in: ['PENDING', 'FAILED'] } }),
    }, data: { status: 'WAITING_AUTHORIZATION', authorizationRevision: { increment: 1 },
      leaseToken: null, leaseUntil: null, lastErrorCode: code, lastErrorStatus: 401 } }); },
    heartbeat: async task => (await model.updateMany({ where: { id: task.id, leaseToken: task.leaseToken,
      authorizationRevision: task.authorizationRevision ?? 0, status: 'PROCESSING', leaseUntil: { gt: new Date() } },
      data: { leaseUntil: new Date(Date.now() + leaseMs) } })).count === 1,
    assertLease: async task => {
      const current = await model.findUnique({ where: { id: task.id } });
      if (!current || current.status !== 'PROCESSING' || !task.leaseToken || current.leaseToken !== task.leaseToken
        || current.authorizationRevision !== (task.authorizationRevision ?? 0) || !(current.leaseUntil > new Date())) {
        throw Object.assign(new Error('PDF_LEASE_LOST'), { code: 'PDF_LEASE_LOST', statusCode: 503 });
      }
    },
    recordFailure: async (task, code, status, terminal) => { await model.updateMany({ where: { id: task.id,
      ...(task.leaseToken ? { leaseToken: task.leaseToken, status: 'PROCESSING' } : { status: { in: ['PENDING', 'FAILED'] } }),
      authorizationRevision: task.authorizationRevision ?? 0 },
      data: { status: 'FAILED', leaseToken: null, leaseUntil: null, lastErrorCode: code, lastErrorStatus: status,
        ...(terminal ? { attemptCount: 5 } : !task.leaseToken ? { attemptCount: { increment: 1 } } : {}) } }); },
  };
}
