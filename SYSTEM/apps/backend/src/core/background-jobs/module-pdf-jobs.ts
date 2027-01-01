import { getDiagnosticRequest } from '../logger/diagnostic-context.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PrismaClient } from '@prisma/client';
import { createPdfQueue, startPdfWorker, persistPdfTask, type PdfTask } from './pdf-queue.js';
import { createPrismaPdfTaskStore } from './prisma-pdf-store.js';
import { getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance } from '../../platform/auth/request-identity/request-identity-context.js';
import { createModuleCaptureDocuments, type ModuleCaptureDocumentsOptions } from './module-capture-documents.js';
import { createRegisteredPdfJobs, type RegisteredPdfOptions } from './registered-pdf-jobs.js';

type Work = { authorize(): Promise<void>; execute(signal: AbortSignal, authorize: () => Promise<void>): Promise<string> };
export function createModulePdfJobs(moduleKey: string, database: PrismaClient, redisUrl = process.env.BONNI_REDIS_URL, transports = { createPdfQueue, startPdfWorker }, documentsOptions: ModuleCaptureDocumentsOptions = {}, options: RegisteredPdfOptions = {}) {
  if (moduleKey !== 'app.kontorapp') throw new Error('PDF_MODULE_DENIED');
  let active = false, disposed = false;
  let closing: Promise<void> | undefined;
  const pending = new Map<string, { work: Work; context: ReturnType<typeof AsyncLocalStorage.snapshot>; abort: AbortController;
    done(value: string): void; fail(error: unknown): void; actorId: string; sessionId: string; revision: number }>();
  const store = createPrismaPdfTaskStore(database, options.leaseMs);
  function assertActive() { if (!active || disposed) throw new Error('PDF_MODULE_INACTIVE'); }
  const documents = createModuleCaptureDocuments(moduleKey, documentsOptions, assertActive);
  const connection = redisUrl && (process.env.SYSTEM_SLOT_ROLE || 'active') === 'active' ? (() => {
    const url = new URL(redisUrl);
    if (!['redis:', 'rediss:'].includes(url.protocol)) throw new Error('PDF_REDIS_URL_INVALID');
    return { host: url.hostname, port: Number(url.port || 6379), username: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password), db: Number(url.pathname.slice(1) || 0), connectTimeout: 2000,
      ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname } } : {}) };
  })() : null;
  const producer = connection ? transports.createPdfQueue({ ...connection, maxRetriesPerRequest: 1, enableOfflineQueue: false }, store, {
    isActive: () => active && !disposed, legacyIds: () => [...pending.keys()],
  }) : null;
  const registered = createRegisteredPdfJobs(moduleKey, store, {
    assertActive, enabled: Boolean(connection), enqueue: () => drain(),
  }, options);
  async function validateSession(actorId: string, sessionId: string, revision: number) {
    assertActive();
    const session = await database.session.findFirst({ where: { id: sessionId, accountId: actorId,
      credentialRevision: revision, endedAt: null, account: { isActive: true, credentialRevision: revision, passwordRecoveryLockedAt: null } },
      select: { account: { select: { roles: { select: { role: { select: { key: true } } } } } } } });
    if (!session) throw new Error('PDF_SESSION_REVOKED');
    const keys = session.account.roles.map(row => row.role.key.toLowerCase());
    if (!keys.some(key => ['access:app:app-kontorapp:assistant', 'access:app:app-kontorapp:manager', 'module.app-kontorapp.assistant', 'module.app-kontorapp.manager'].includes(key))) throw new Error('PDF_PERMISSION_REVOKED');
  }
  async function checkSession(task: PdfTask) {
    const request = pending.get(task.id);
    if (!request) throw new Error('PDF_FRESH_AUTHORIZATION_REQUIRED');
    await validateSession(request.actorId, request.sessionId, request.revision);
    await request.context(() => request.work.authorize());
  }
  const worker = connection ? transports.startPdfWorker({ ...connection, maxRetriesPerRequest: null }, store, {
    available: async id => {
      if (!active || disposed) return false;
      const task = await store.find(id);
      return task?.processorKey ? registered.available(task) : pending.has(id);
    },
    admit: task => task.processorKey ? registered.admit(task) : Promise.resolve(true),
    authorize: async task => { if (!task.processorKey) await checkSession(task); },
    handleFailure: (task, _token, error) => task.processorKey ? registered.handleFailure(task, error) : Promise.resolve(false),
    process: async task => {
      if (task.processorKey) return registered.execute(task);
      const request = pending.get(task.id);
      if (!request) throw new Error('PDF_FRESH_AUTHORIZATION_REQUIRED');
      assertActive();
      return request.context(() => request.work.execute(request.abort.signal, () => checkSession(task)));
    },
  }) : null;
  // Error details may contain connection data. Only fixed diagnostic codes leave this port.
  worker?.on('error', () => {});
  worker?.on('completed', (job, result) => pending.get(job.id!)?.done(String(result)));
  worker?.on('failed', (job, error) => { if (job && job.attemptsMade >= 5) pending.get(job.id!)?.fail(error); });
  let drainWork: Promise<void> | undefined;
  function drain(): Promise<void> {
    if (drainWork) return drainWork;
    if (!active || disposed || !producer) return Promise.resolve();
    const work = (async () => {
      const tasks = await store.ready([...pending.keys()]);
      if (active && !disposed && tasks.length) await producer.drain(tasks.map(task => task.id));
    })();
    drainWork = work;
    void work.finally(() => { if (drainWork === work) drainWork = undefined; }).catch(() => {});
    return work;
  }
  return {
    runtime: Object.freeze({
      contractVersion: 'bonni.pdf-jobs/v1', enabled: Boolean(connection),
      features: Object.freeze({ registeredProcessors: 'bonni.pdf-registered/v1' as const }),
      ...registered.runtime,
      // Capture remains the independent document transport and parser queue.
      ...(documents ? { invokeDocuments: documents.invokeDocuments } : {}),
      async run(value: unknown, work: Work) {
        assertActive();
        if (!producer) throw new Error('PDF_QUEUE_NOT_CONFIGURED');
        const actor = getVerifiedRequestIdentity(), session = getVerifiedRequestSessionAssurance();
        if (!actor || !session || actor.accountId !== session.accountId || !actor.allowedApps.includes(moduleKey)) throw new Error('PDF_IDENTITY_REQUIRED');
        await validateSession(actor.accountId, session.sessionId, actor.credentialRevision);
        await work.authorize();
        const task = await persistPdfTask(store, actor.accountId, value, getDiagnosticRequest()?.requestId ?? null);
        if (task.status === 'COMPLETED') { if (!task.resultRef) throw new Error('PDF_RESULT_MISSING'); return task.resultRef; }
        if (task.attemptCount >= 5) throw new Error('PDF_ATTEMPTS_EXHAUSTED');
        if (pending.has(task.id)) throw new Error('PDF_TASK_ALREADY_RUNNING');
        if (pending.size >= 5) throw new Error('PDF_CAPACITY_EXCEEDED');
        const context = AsyncLocalStorage.snapshot();
        const abort = new AbortController();
        return new Promise<string>((done, fail) => {
          const timeout = setTimeout(() => { abort.abort(); finish(new Error('PDF_AUTHORIZATION_WINDOW_EXPIRED')); }, 60_000);
          const finish = (error?: unknown, result?: string) => {
            clearTimeout(timeout); pending.delete(task.id);
            if (error) fail(error); else done(result!);
          };
          pending.set(task.id, { work, context, abort, actorId: actor.accountId, sessionId: session.sessionId, revision: actor.credentialRevision,
            done: result => finish(undefined, result), fail: error => finish(error) });
          void drain().catch(() => finish(new Error('PDF_QUEUE_UNAVAILABLE')));
        });
      },
    }),
    activate() { if (disposed) throw new Error('PDF_MODULE_INACTIVE'); active = true; producer?.activate?.(); void drain().catch(() => {}); },
    dispose() {
      if (closing) return closing;
      disposed = true; active = false;
      for (const request of pending.values()) { request.abort.abort(); request.fail(new Error('PDF_MODULE_INACTIVE')); }
      pending.clear();
      const closeProducer = async () => {
        // A timer may already be reading SQL or sending durable outbox IDs.
        // Settle that work before closing its Redis connection.
        const results = await Promise.allSettled([drainWork]);
        await producer?.close();
        if (results.some(result => result.status === 'rejected')) throw new Error('PDF_QUEUE_DRAIN_FAILED');
      };
      closing = Promise.allSettled([worker?.close(), closeProducer(), documents?.close(), registered.close()]).then(results => {
        if (results.some(result => result.status === 'rejected')) throw new Error('PDF_SHUTDOWN_FAILED');
      });
      return closing;
    },
  };
}
