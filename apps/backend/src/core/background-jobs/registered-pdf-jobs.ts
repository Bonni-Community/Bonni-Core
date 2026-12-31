import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pdfJobSchema } from '@bonni/core-contracts';
import { encryptAes256Gcm, decryptAes256GcmToUtf8 } from '../../platform/security/crypto/symmetric.js';
import { getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance, runWithVerifiedRequestIdentity,
  type RequestIdentity, type RequestSessionAssurance } from '../../platform/auth/request-identity/request-identity-context.js';
import { getDiagnosticRequest, withDiagnosticRequest } from '../logger/diagnostic-context.js';
import { withProcessingJobAuthorization } from './job-authority-context.js';
import type { PdfTask } from './pdf-queue.js';
import type { RegisteredPdfTaskStore } from './prisma-pdf-store.js';

const MAX_DESCRIPTOR_BYTES = 512 * 1024, MAX_ATTEMPTS = 5;
const instanceSchema = z.object({ organizationId: z.string().min(8).max(160), tenantId: z.string().min(8).max(160) }).strict();
const assuranceSchema = z.object({ sessionId: z.string().min(1).max(180), accountId: z.string().min(1).max(180),
  credentialRevision: z.number().int().nonnegative(), mfaVerifiedAt: z.string().nullable(), mfaProviderId: z.string().nullable(),
  mfaMethod: z.string().nullable(), expiresAt: z.iso.datetime(), tokenHash: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict();
const bindingSchema = z.object({ schema: z.literal('bonni.registered-pdf-authorization/v1'), session: assuranceSchema,
  instance: instanceSchema, requiresFreshGrant: z.boolean() }).strict();
type Binding = z.infer<typeof bindingSchema>;
type Descriptor = Readonly<Record<string, unknown>> & { schema: string };
export type RegisteredPdfContext = Readonly<{ signal: AbortSignal; authorize(): Promise<void>;
  actor: Readonly<{ accountId: string; loginName: string }>; grantToken: string | null }>;
export type RegisteredPdfProcessor = Readonly<{
  authorize(descriptor: any, context: RegisteredPdfContext): Promise<unknown>;
  execute(descriptor: any, context: RegisteredPdfContext): Promise<string>;
}>;
export type RegisteredPdfOptions = Readonly<{
  reloadSession?: (assurance: RequestSessionAssurance) => Promise<RequestIdentity>;
  readInstance?: () => Promise<{ organizationId: string; tenantId: string }>;
  encryptionKey?: Buffer; waitTimeoutMs?: number; pollIntervalMs?: number; leaseMs?: number;
}>;
type Registration = { processor: RegisteredPdfProcessor; active: boolean; work: Set<Promise<unknown>>;
  controllers: Set<AbortController>; closing?: Promise<void> };
type Caller = { binding: Binding; grantToken: string | null };
const failure = (code: string, statusCode = 503) => Object.assign(new Error(code), { code, statusCode });
function safeFailure(error: unknown) {
  const value = error as { code?: unknown; message?: unknown; statusCode?: unknown; status?: unknown } | null;
  const candidate = value?.code ?? value?.message;
  const code = typeof candidate === 'string' && /^(?:PDF|KONTOR|CAPTURE|CORE|IDENTITY|ERASURE|PROTECTED_ORGANIZATION|MODULE_SERVICE|PROCESSING)_[A-Z0-9_]{1,140}$/.test(candidate)
    ? candidate : 'PDF_PROCESSOR_FAILED';
  const requested = Number(value?.statusCode ?? value?.status);
  return failure(code, Number.isInteger(requested) && requested >= 400 && requested <= 599 ? requested : 503);
}
function authorizationFailure(error: { code: string; statusCode: number }) {
  return error.statusCode === 401 || error.statusCode === 403 || /(?:SESSION|PERMISSION|IDENTITY|AUTHORIZATION|GRANT|TENANT|ERASURE)/.test(error.code);
}
function terminalFailure(error: { code: string; statusCode: number }) {
  return error.statusCode >= 400 && error.statusCode < 500 && ![408, 429].includes(error.statusCode)
    && error.code !== 'KONTOR_CONCURRENT_MUTATION';
}
function bounded(value: number | undefined, fallback: number, minimum: number, maximum: number) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw failure('PDF_OPTIONS_INVALID', 500);
  return value;
}
function canonical(value: unknown, depth = 0): unknown {
  if (depth > 32) throw failure('PDF_DESCRIPTOR_INVALID', 400);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw failure('PDF_DESCRIPTOR_INVALID', 400);
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en'));
  if (entries.some(([name]) => ['__proto__', 'constructor', 'prototype', 'grantToken'].includes(name))) throw failure('PDF_DESCRIPTOR_INVALID', 400);
  return Object.fromEntries(entries.map(([name, item]) => [name, canonical(item, depth + 1)]));
}
function descriptorJson(value: unknown) {
  const json = JSON.stringify(canonical(value));
  if (Buffer.byteLength(json) > MAX_DESCRIPTOR_BYTES) throw failure('PDF_DESCRIPTOR_TOO_LARGE', 413);
  const descriptor = JSON.parse(json) as Descriptor;
  if (!descriptor || Array.isArray(descriptor) || typeof descriptor.schema !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9./:_+-]{0,179}$/.test(descriptor.schema)) throw failure('PDF_DESCRIPTOR_INVALID', 400);
  const freeze = (item: unknown): void => { if (item && typeof item === 'object') { for (const child of Object.values(item)) freeze(child); Object.freeze(item); } };
  freeze(descriptor);
  return { json, descriptor };
}
function track<T>(sets: readonly Set<Promise<unknown>>[], value: Promise<T>): Promise<T> {
  for (const set of sets) set.add(value);
  void value.then(() => { for (const set of sets) set.delete(value); }, () => { for (const set of sets) set.delete(value); });
  return value;
}
async function drain(work: Set<Promise<unknown>>) { while (work.size) await Promise.allSettled([...work]); }

/** Durable application continuations only. Parsing stays behind Capture's
 * document capability; neither executable closures nor grants enter storage. */
export function createRegisteredPdfJobs(moduleKey: string, store: RegisteredPdfTaskStore,
  host: { assertActive(): void; enqueue(): Promise<void>; enabled: boolean }, options: RegisteredPdfOptions = {}) {
  if (moduleKey !== 'app.kontorapp') throw failure('PDF_MODULE_DENIED', 403);
  const registrations = new Map<string, Registration>(), work = new Set<Promise<unknown>>();
  const grants = new Map<string, { revision: number; token: string }>();
  const waitTimeout = bounded(options.waitTimeoutMs, 60_000, 100, 300_000), pollInterval = bounded(options.pollIntervalMs, 250, 10, 5_000);
  const leaseMs = bounded(options.leaseMs, 120_000, 100, 600_000);
  let stopped = false, closing: Promise<void> | undefined, encryptionKey: Buffer | undefined;
  if (options.encryptionKey) {
    if (!Buffer.isBuffer(options.encryptionKey) || options.encryptionKey.length !== 32) throw failure('PDF_ENCRYPTION_KEY_INVALID', 500);
    encryptionKey = Buffer.from(options.encryptionKey);
  }
  async function key() {
    if (!encryptionKey) {
      const { env } = await import('../config/env.js');
      encryptionKey ??= createHash('sha256').update('bonni.registered-pdf-key/v1\0').update(env.MASTER_KEY).digest();
    }
    return encryptionKey;
  }
  const aad = (task: PdfTask, field: string) => JSON.stringify(['bonni.registered-pdf/v1', moduleKey, task.id, task.requestedBy, task.processorKey, field]);
  const encrypt = async (task: PdfTask, field: string, text: string) => encryptAes256Gcm(text, await key(), aad(task, field));
  async function decrypt(task: PdfTask, field: string, text: string) {
    try { return decryptAes256GcmToUtf8(text, await key(), aad(task, field)); }
    catch { throw failure('PDF_STORED_AUTHORITY_INVALID', 500); }
  }
  function assertLive(registration?: Registration, signal?: AbortSignal) {
    if (stopped) throw failure('PDF_MODULE_INACTIVE');
    host.assertActive();
    if (registration && (!registration.active || ![...registrations.values()].includes(registration))) throw failure('PDF_PROCESSOR_INACTIVE');
    if (signal?.aborted) throw safeFailure(signal.reason ?? failure('PDF_PROCESSOR_ABORTED'));
  }
  function registrationFor(task: PdfTask) {
    const registration = task.processorKey ? registrations.get(task.processorKey) : undefined;
    if (!registration?.active) throw failure('PDF_PROCESSOR_UNAVAILABLE');
    return registration;
  }
  async function reload(session: RequestSessionAssurance) {
    if (options.reloadSession) return options.reloadSession(session);
    const [{ reloadVerifiedRequestSession }, { assertAccountNotErasing }] = await Promise.all([
      import('../../platform/auth/middleware/current-user.middleware.js'), import('../../platform/auth/users/erasure-write-barrier.js'),
    ]);
    const actor = await reloadVerifiedRequestSession(session);
    await assertAccountNotErasing(actor.accountId);
    return actor;
  }
  async function instance() {
    if (options.readInstance) return instanceSchema.parse(await options.readInstance());
    const { getServerPrismaClient } = await import('../database/database.js');
    const rows = await getServerPrismaClient('core').systemSetting.findMany({ where: {
      key: { in: ['system.instance.organizationId', 'system.instance.tenantId'] },
    } });
    const values = new Map(rows.map(row => [row.key, row.value]));
    return instanceSchema.parse({ organizationId: values.get('system.instance.organizationId'), tenantId: values.get('system.instance.tenantId') });
  }
  async function fresh(binding: Binding, owner: string) {
    if (binding.session.accountId !== owner || !(Date.parse(binding.session.expiresAt) > Date.now())) throw failure('PDF_SESSION_REVOKED', 403);
    const actor = await reload(binding.session);
    if (actor.accountId !== owner || actor.credentialRevision !== binding.session.credentialRevision) throw failure('PDF_SESSION_REVOKED', 403);
    if (!actor.allowedApps.includes(moduleKey) || !actor.permissions.some(permission => ['module.app-kontorapp.manager', 'module.app-kontorapp.assistant'].includes(permission))) throw failure('PDF_PERMISSION_REVOKED', 403);
    const current = await instance();
    if (current.organizationId !== binding.instance.organizationId || current.tenantId !== binding.instance.tenantId) throw failure('PDF_TENANT_CHANGED', 403);
    if (!(Date.parse(binding.session.expiresAt) > Date.now())) throw failure('PDF_SESSION_REVOKED', 403);
    return actor;
  }
  async function saved(task: PdfTask) {
    if (!task.processorKey || !task.descriptorCiphertext || !task.descriptorHash || !task.authorizationCiphertext) throw failure('PDF_STORED_DESCRIPTOR_INVALID', 500);
    const serialized = await decrypt(task, 'descriptor', task.descriptorCiphertext);
    if (createHash('sha256').update(serialized).digest('hex') !== task.descriptorHash) throw failure('PDF_STORED_DESCRIPTOR_INVALID', 500);
    try {
      const parsed = descriptorJson(JSON.parse(serialized));
      if (parsed.descriptor.schema !== task.processorKey || parsed.json !== serialized) throw failure('PDF_STORED_DESCRIPTOR_INVALID', 500);
      const binding = bindingSchema.parse(JSON.parse(await decrypt(task, 'authorization', task.authorizationCiphertext)));
      return { descriptor: parsed.descriptor, binding };
    } catch { throw failure('PDF_STORED_DESCRIPTOR_INVALID', 500); }
  }
  async function caller(grantToken?: string | null): Promise<Caller> {
    assertLive();
    const actor = getVerifiedRequestIdentity(), assurance = getVerifiedRequestSessionAssurance();
    if (!actor || !assurance || actor.accountId !== assurance.accountId || actor.credentialRevision !== assurance.credentialRevision) throw failure('PDF_IDENTITY_REQUIRED', 401);
    if (grantToken !== undefined && grantToken !== null && (typeof grantToken !== 'string' || !grantToken || grantToken.length > 16_384)) throw failure('PDF_GRANT_INVALID', 400);
    const session = assuranceSchema.safeParse(assurance);
    if (!session.success) throw failure('PDF_SESSION_REQUIRED', 401);
    const binding: Binding = { schema: 'bonni.registered-pdf-authorization/v1', session: session.data,
      instance: await instance(), requiresFreshGrant: Boolean(grantToken) };
    await fresh(binding, actor.accountId); assertLive();
    return { binding, grantToken: grantToken ?? null };
  }
  async function context(task: PdfTask, registration: Registration, controller: AbortController, leased: boolean, override?: Caller) {
    const stored = await saved(task), binding = override?.binding ?? stored.binding;
    const grant = override ? override.grantToken : grants.get(task.id)?.revision === (task.authorizationRevision ?? 0) ? grants.get(task.id)!.token : null;
    if ((stored.binding.requiresFreshGrant || binding.requiresFreshGrant) && !grant) throw failure('PDF_FRESH_AUTHORIZATION_REQUIRED', 401);
    let actor: RequestIdentity;
    const base = async () => {
      assertLive(registration, controller.signal);
      const current = await store.find(task.id);
      if (!current || current.requestedBy !== task.requestedBy || current.processorKey !== task.processorKey
        || current.descriptorHash !== task.descriptorHash || (current.authorizationRevision ?? 0) !== (task.authorizationRevision ?? 0)) throw failure('PDF_AUTHORIZATION_CHANGED', 401);
      if (leased) await store.assertLease(task);
      const currentActor = await fresh(binding, task.requestedBy);
      assertLive(registration, controller.signal);
      if (leased) await store.assertLease(task);
      actor = currentActor;
      return currentActor;
    };
    await base();
    const hookContext: RegisteredPdfContext = Object.freeze({ signal: controller.signal, authorize: async () => { await base(); },
      actor: Object.freeze({ accountId: task.requestedBy, get loginName() { return actor.loginName; } }), grantToken: grant });
    const inContext = <T>(authorize: () => Promise<void>, callback: () => T): T => runWithVerifiedRequestIdentity(actor, () => withDiagnosticRequest({
      requestId: task.originRequestId || task.id, method: 'JOB', path: '[registered-pdf]', moduleId: moduleKey,
    }, () => withProcessingJobAuthorization({ moduleKey, accountId: actor.accountId, assertAuthorized: authorize }, callback)), binding.session);
    const authorize = async () => {
      await base();
      await inContext(hookContext.authorize, () => registration.processor.authorize(stored.descriptor, hookContext));
      await base();
    };
    return { descriptor: stored.descriptor, authorize, inContext,
      value: Object.freeze({ ...hookContext, authorize }) as RegisteredPdfContext };
  }
  async function operation<T>(registration: Registration, callback: (controller: AbortController) => Promise<T>): Promise<T> {
    const controller = new AbortController(); registration.controllers.add(controller);
    try { return await callback(controller); }
    finally { registration.controllers.delete(controller); }
  }
  const tracked = <T>(registration: Registration, callback: (controller: AbortController) => Promise<T>) => track([work, registration.work], operation(registration, callback));
  async function wait(taskId: string, registration: Registration, controller: AbortController, currentCaller: Caller, deferredBinding: boolean) {
    const deadline = Date.now() + waitTimeout;
    while (Date.now() < deadline) {
      assertLive(registration, controller.signal);
      const current = await store.find(taskId);
      if (!current) throw failure('PDF_TASK_MISSING', 404);
      if (current.status === 'COMPLETED') {
        if (!current.resultRef) throw failure('PDF_RESULT_MISSING', 500);
        return current;
      }
      if (current.status === 'WAITING_AUTHORIZATION') {
        if (!deferredBinding) throw failure('PDF_FRESH_AUTHORIZATION_REQUIRED', 401);
        // A caller admitted while the old lease was active must not replace
        // that lease. If its authority later expires, bind the already supplied
        // fresh caller exactly once, using the existing revision CAS.
        await fresh(currentCaller.binding, currentCaller.binding.session.accountId);
        assertLive(registration, controller.signal);
        const rebound = await rebind(current, currentCaller);
        if (!rebound.waitingForLease) deferredBinding = false;
        if (rebound.task.status === 'COMPLETED') return rebound.task;
        await host.enqueue();
        continue;
      }
      if (current.attemptCount >= MAX_ATTEMPTS) throw safeFailure({ code: current.lastErrorCode || 'PDF_ATTEMPTS_EXHAUSTED', statusCode: current.lastErrorStatus || 503 });
      await host.enqueue();
      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }
    throw failure('PDF_AUTHORIZATION_WINDOW_EXPIRED');
  }
  async function result(task: PdfTask, registration: Registration, controller: AbortController, current: Caller) {
    const authorized = await context(task, registration, controller, false, current);
    await authorized.authorize();
    if (!task.resultRef) throw failure('PDF_RESULT_MISSING', 500);
    if (grants.get(task.id)?.revision === (task.authorizationRevision ?? 0)) grants.delete(task.id);
    return task.resultRef;
  }
  async function rebind(task: PdfTask, current: Caller) {
    const old = await saved(task);
    if (old.binding.instance.organizationId !== current.binding.instance.organizationId || old.binding.instance.tenantId !== current.binding.instance.tenantId) throw failure('PDF_TENANT_CHANGED', 403);
    if (old.binding.requiresFreshGrant && !current.grantToken) throw failure('PDF_FRESH_AUTHORIZATION_REQUIRED', 401);
    if (task.status === 'COMPLETED') return { task, waitingForLease: false };
    if (task.attemptCount >= MAX_ATTEMPTS) throw safeFailure({ code: task.lastErrorCode || 'PDF_ATTEMPTS_EXHAUSTED', statusCode: task.lastErrorStatus || 503 });
    for (let attempt = 0; attempt < 5; attempt++) {
      if (task.status === 'PROCESSING' && task.leaseUntil && task.leaseUntil > new Date()) return { task, waitingForLease: true };
      const binding = { ...current.binding, requiresFreshGrant: old.binding.requiresFreshGrant || current.binding.requiresFreshGrant };
      const ciphertext = await encrypt(task, 'authorization', JSON.stringify(binding));
      if (await store.rebind(task, ciphertext)) {
        const updated = await store.find(task.id);
        if (updated?.authorizationCiphertext === ciphertext) {
          if (current.grantToken) grants.set(task.id, { revision: updated.authorizationRevision ?? 0, token: current.grantToken });
          else grants.delete(task.id);
          return { task: updated, waitingForLease: false };
        }
      }
      const updated = await store.find(task.id);
      if (!updated) throw failure('PDF_TASK_MISSING', 404);
      task = updated;
      if (task.status === 'COMPLETED') return { task, waitingForLease: false };
    }
    throw failure('PDF_TASK_BUSY');
  }
  const runtime = Object.freeze({
    registerProcessor(schema: string, processor: RegisteredPdfProcessor) {
      if (stopped) throw failure('PDF_MODULE_INACTIVE');
      if (!/^[A-Za-z0-9][A-Za-z0-9./:_+-]{0,179}$/.test(schema) || !processor || typeof processor.authorize !== 'function' || typeof processor.execute !== 'function') throw failure('PDF_PROCESSOR_INVALID', 400);
      if (registrations.has(schema)) throw failure('PDF_PROCESSOR_ALREADY_REGISTERED', 409);
      const registration: Registration = { processor, active: true, work: new Set(), controllers: new Set() };
      registrations.set(schema, registration);
      return () => {
        if (registration.closing) return registration.closing;
        registration.active = false;
        if (registrations.get(schema) === registration) registrations.delete(schema);
        for (const controller of registration.controllers) controller.abort(failure('PDF_PROCESSOR_INACTIVE'));
        return registration.closing = drain(registration.work);
      };
    },
    async runRegistered(value: unknown, descriptor: unknown, authorization: { grantToken?: string | null } = {}) {
      assertLive();
      const input = pdfJobSchema.safeParse(value), parsed = descriptorJson(descriptor);
      if (!input.success) throw failure('PDF_JOB_INPUT_INVALID', 400);
      const registration = registrations.get(parsed.descriptor.schema);
      if (!registration?.active) throw failure('PDF_PROCESSOR_UNAVAILABLE');
      return tracked(registration, async controller => {
        assertLive(registration, controller.signal);
        if (!host.enabled) throw failure('PDF_QUEUE_NOT_CONFIGURED');
        const current = await caller(authorization.grantToken), owner = current.binding.session.accountId;
        const id = createHash('sha256').update(JSON.stringify([moduleKey, owner, input.data.documentId, input.data.sourceVersion, input.data.operation, 'registered', parsed.descriptor.schema])).digest('hex');
        const hash = createHash('sha256').update(parsed.json).digest('hex');
        let task = await store.find(id), inserted = false;
        if (!task) {
          const candidate: PdfTask = { ...input.data, id, requestedBy: owner, status: 'PENDING', attemptCount: 0, leaseToken: null, resultRef: null,
            originRequestId: getDiagnosticRequest()?.requestId ?? null, processorKey: parsed.descriptor.schema, descriptorHash: hash, authorizationRevision: 0 };
          candidate.descriptorCiphertext = await encrypt(candidate, 'descriptor', parsed.json);
          candidate.authorizationCiphertext = await encrypt(candidate, 'authorization', JSON.stringify(current.binding));
          task = await store.insert(candidate);
          inserted = task.authorizationCiphertext === candidate.authorizationCiphertext;
        }
        if (task.requestedBy !== owner || task.processorKey !== parsed.descriptor.schema || task.descriptorHash !== hash) throw failure('PDF_DESCRIPTOR_CONFLICT', 409);
        let deferredBinding = false;
        if (inserted) {
          const revision = task.authorizationRevision ?? 0;
          if (current.grantToken && (grants.get(id)?.revision ?? -1) <= revision) grants.set(id, { revision, token: current.grantToken });
        }
        else { const rebound = await rebind(task, current); task = rebound.task; deferredBinding = rebound.waitingForLease; }
        if (task.status !== 'COMPLETED') { await host.enqueue(); task = await wait(id, registration, controller, current, deferredBinding); }
        return result(task, registration, controller, current);
      }).catch(error => { throw safeFailure(error); });
    },
    resume(taskId: string, authorization: { grantToken?: string | null } = {}) {
      return track([work], (async () => {
        assertLive();
        if (!host.enabled) throw failure('PDF_QUEUE_NOT_CONFIGURED');
        if (!/^[a-f0-9]{64}$/.test(taskId)) throw failure('PDF_TASK_MISSING', 404);
        const task = await store.find(taskId), current = await caller(authorization.grantToken);
        if (!task || !task.processorKey || task.requestedBy !== current.binding.session.accountId) throw failure('PDF_TASK_MISSING', 404);
        const registration = registrationFor(task);
        return tracked(registration, async controller => {
          const rebound = await rebind(task, current);
          let updated = rebound.task;
          if (updated.status !== 'COMPLETED') { await host.enqueue(); updated = await wait(taskId, registration, controller, current, rebound.waitingForLease); }
          return result(updated, registration, controller, current);
        });
      })()).catch(error => { throw safeFailure(error); });
    },
  });
  return {
    runtime,
    available(task: PdfTask) {
      try { assertLive(); return Boolean(task.processorKey && registrations.get(task.processorKey)?.active); }
      catch { return false; }
    },
    async admit(task: PdfTask) {
      const registration = registrationFor(task);
      return tracked(registration, async controller => {
        try { const call = await context(task, registration, controller, false); await call.authorize(); return true; }
        catch (error) {
          const safe = safeFailure(error);
          if (authorizationFailure(safe)) { await store.waitForAuthorization(task, safe.code); return false; }
          await store.recordFailure(task, safe.code, safe.statusCode, terminalFailure(safe));
          throw safe;
        }
      });
    },
    async execute(task: PdfTask) {
      const registration = registrationFor(task);
      return tracked(registration, async controller => {
        const call = await context(task, registration, controller, true);
        let heartbeat: Promise<unknown> | undefined;
        const timer = setInterval(() => {
          if (heartbeat) return;
          heartbeat = store.heartbeat(task).then(ok => { if (!ok) controller.abort(failure('PDF_LEASE_LOST')); },
            () => { controller.abort(failure('PDF_LEASE_LOST')); }).finally(() => { heartbeat = undefined; });
        }, Math.max(10, Math.floor(leaseMs / 3)));
        timer.unref();
        try {
          await call.authorize();
          const output = await call.inContext(call.authorize, () => registration.processor.execute(call.descriptor, call.value));
          await call.authorize();
          if (typeof output !== 'string' || !output || output.length > 200) throw failure('PDF_RESULT_REFERENCE_INVALID', 500);
          return output;
        } finally { clearInterval(timer); await heartbeat; }
      });
    },
    handleFailure(task: PdfTask, error: unknown) {
      const registration = task.processorKey ? registrations.get(task.processorKey) : undefined;
      return track(registration ? [work, registration.work] : [work], (async () => {
        const safe = safeFailure(error);
        if (authorizationFailure(safe)) { await store.waitForAuthorization(task, safe.code); return true; }
        await store.recordFailure(task, safe.code, safe.statusCode, terminalFailure(safe));
        throw safe;
      })());
    },
    close() {
      if (closing) return closing;
      stopped = true;
      for (const registration of registrations.values()) {
        registration.active = false;
        for (const controller of registration.controllers) controller.abort(failure('PDF_MODULE_INACTIVE'));
      }
      registrations.clear(); grants.clear();
      return closing = drain(work).then(() => { encryptionKey?.fill(0); });
    },
  };
}
