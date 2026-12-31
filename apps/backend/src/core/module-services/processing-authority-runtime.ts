import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  captureAuthorizationRequestSchema, captureOriginCallSchema, captureReferenceSchema, captureVerifiedActorSchema,
  captureLifecycleAuthorizationRequestSchema, CAPTURE_DOCUMENTS_CONTRACT, isCaptureLegacyOperation,
  type CaptureOriginCall, type CaptureAuthorizationRequest, type CapturePublicWebRequest, type CaptureModuleServiceRequest,
} from '@bonni/capture-contracts';
import { captureInputDigest, type CaptureSocketOptions } from '@bonni/capture-sdk';
import { getVerifiedModuleServiceCall, canReviewSystemErasure, type ModuleServiceContext, type VerifiedModuleServiceCall } from './module-services-runtime.js';
import type { RequestIdentity, RequestSessionAssurance } from '../../platform/auth/request-identity/request-identity-context.js';

function denied(code = 'CAPTURE_AUTHORITY_DENIED', statusCode = 403): never {
  throw Object.assign(new Error(code), { code, statusCode });
}
const instanceSchema = z.object({ organizationId: z.string().min(8).max(160), tenantId: z.string().min(8).max(160) }).strict();
// Private storage only. Public messages use the shared Capture contracts above.
const grantSchema = z.object({
  schema: z.literal('bonni.core.capture-grant/v1'), id: z.uuid(), generation: z.uuid(), origin: captureOriginCallSchema,
  sourceModule: z.string(), accountId: z.string(), sessionId: z.string(), credentialRevision: z.number().int().nonnegative(),
  instance: instanceSchema, requestId: z.string(), expiresAt: z.iso.datetime(),
}).strict();
type Grant = z.infer<typeof grantSchema>;
export type ProcessingAuthorityStore = {
  create(id: string, value: unknown): Promise<void>;
  read(id: string): Promise<unknown>;
  remove(id: string): Promise<void>;
  prune?(now: string): Promise<void>;
};
export type ProcessingAuthorityDependencies = {
  store: ProcessingAuthorityStore;
  /** Must reread the actual account, current roles and session from Core storage. */
  reloadSession(session: RequestSessionAssurance): Promise<RequestIdentity>;
  /** Must read current persisted values, without a cached identity or bootstrap fallback. */
  readInstance(): Promise<z.infer<typeof instanceSchema>>;
  assertAvailable(): Promise<void>;
  readPublicWeb(url: string): Promise<unknown>;
  invokeModuleService(actor: RequestIdentity, session: RequestSessionAssurance, target: ModuleServiceTarget): Promise<unknown>;
  now?: () => number;
};
type ModuleServiceTarget = { provider: string; id: string; version: string; operation: string; input: unknown };

/** Core-owned, durable, short-lived grants. Neither a module context lookalike
 * nor a request-supplied actor/permission can create authority. A durable row
 * survives a worker restart; a Core/provider restart revokes its generation. */
export function createCaptureProcessingAuthority(host: CaptureSocketOptions, dependencies: ProcessingAuthorityDependencies) {
  const generation = randomUUID(), now = dependencies.now ?? Date.now;
  const live = new Map<string, { grant: Grant; binding: VerifiedModuleServiceCall }>();
  let active = false, disposed = false;
  function assertActive() { if (!active || disposed) denied('CAPTURE_PROVIDER_INACTIVE', 503); }
  async function fresh(binding: VerifiedModuleServiceCall, instance?: Grant['instance']) {
    assertActive(); binding.assertActive(); await dependencies.assertAvailable();
    const session = binding.session;
    if (!session || !binding.identity || session.accountId !== binding.identity.accountId
      || !session.expiresAt || !(Date.parse(session.expiresAt) > now())) denied('CAPTURE_SESSION_REQUIRED');
    const actor = await dependencies.reloadSession(session);
    if (actor.accountId !== binding.identity.accountId || actor.credentialRevision !== session.credentialRevision) denied('CAPTURE_SESSION_REVOKED');
    if (binding.kind === 'control') {
      if (binding.sourceModule !== 'core.control-center' || !canReviewSystemErasure(actor)) denied();
    } else if (binding.kind !== 'user' || !binding.permission || !actor.permissions.includes(binding.permission)
      || binding.sourceModule.startsWith('app.') && !actor.allowedApps.includes(binding.sourceModule)) denied('CAPTURE_PERMISSION_REVOKED');
    const currentInstance = instanceSchema.parse(await dependencies.readInstance());
    if (instance && (instance.organizationId !== currentInstance.organizationId || instance.tenantId !== currentInstance.tenantId)) denied('CAPTURE_TENANT_CHANGED');
    await binding.authorizeContinuation?.();
    assertActive(); binding.assertActive();
    return { actor, session, instance: currentInstance };
  }
  function assertCurrent(grant: Grant, binding: VerifiedModuleServiceCall) {
    assertActive(); binding.assertActive();
    if (live.get(grant.id)?.binding !== binding || grant.generation !== generation) denied('CAPTURE_REFERENCE_REVOKED');
    if (!(Date.parse(grant.expiresAt) > now())) denied('CAPTURE_REFERENCE_EXPIRED_OR_CHANGED');
  }
  async function checked(input: unknown) {
    const request = captureAuthorizationRequestSchema.parse(input);
    assertActive();
    const saved = live.get(request.reference.id);
    if (!saved) denied('CAPTURE_REFERENCE_REVOKED');
    const parsed = grantSchema.safeParse(await dependencies.store.read(request.reference.id));
    if (!parsed.success || JSON.stringify(parsed.data) !== JSON.stringify(saved.grant)) denied('CAPTURE_REFERENCE_INVALID');
    const grant = parsed.data;
    const { schema: _schema, reference: _reference, stage: _stage, ...origin } = request;
    if (grant.generation !== generation || grant.id !== request.reference.id || captureInputDigest(origin) !== captureInputDigest(grant.origin)
      || !(Date.parse(grant.expiresAt) > now())) denied('CAPTURE_REFERENCE_EXPIRED_OR_CHANGED');
    const current = await fresh(saved.binding, grant.instance);
    // Awaited storage/identity/tenant checks may race release, expiry, provider
    // disposal or a changed durable row. Revalidate at the actual boundary.
    const latest = grantSchema.safeParse(await dependencies.store.read(request.reference.id));
    if (!latest.success || JSON.stringify(latest.data) !== JSON.stringify(grant)) denied('CAPTURE_REFERENCE_INVALID');
    assertCurrent(grant, saved.binding);
    return { grant, binding: saved.binding, ...current };
  }
  async function authorize(input: unknown) {
    const value = await checked(input);
    assertCurrent(value.grant, value.binding);
    return captureVerifiedActorSchema.parse({ sourceModule: value.grant.sourceModule, actorAccountId: value.actor.accountId,
      requestId: value.grant.requestId, expiresAt: value.grant.expiresAt });
  }
  const runtime = Object.freeze({
    contractVersion: 'bonni.processing-authority/v1' as const,
    host: Object.freeze({ ...host }),
    async capture(input: CaptureOriginCall, context: ModuleServiceContext) {
      const origin = captureOriginCallSchema.parse(input), binding = getVerifiedModuleServiceCall(context);
      if (!binding || binding.providerModule !== 'addon.capture' || context.sourceModule !== binding.sourceModule
        || context.actorAccountId !== binding.identity?.accountId || origin.service !== binding.id || origin.version !== binding.version
        || origin.operation !== binding.operation || origin.inputDigest !== binding.inputDigest) denied('CAPTURE_ORIGIN_UNVERIFIED');
      if (!(isCaptureLegacyOperation(origin.service, origin.version, origin.operation)
        || origin.service === 'documents' && origin.version === CAPTURE_DOCUMENTS_CONTRACT && ['enqueue', 'detail', 'resume', 'cancel', 'artifact'].includes(origin.operation))) denied();
      const current = await fresh(binding);
      for (const [id, value] of live) if (!(Date.parse(value.grant.expiresAt) > now())) live.delete(id);
      if (live.size >= 2048) denied('CAPTURE_AUTHORITY_CAPACITY', 429);
      const id = randomUUID(), grant = grantSchema.parse({ schema: 'bonni.core.capture-grant/v1', id, generation, origin,
        sourceModule: binding.sourceModule, accountId: current.actor.accountId, sessionId: current.session.sessionId,
        credentialRevision: current.session.credentialRevision, instance: current.instance, requestId: binding.requestId,
        expiresAt: new Date(Math.min(now() + 300_000, Date.parse(current.session.expiresAt!))).toISOString() });
      // Creation is a real routed PostgreSQL transaction, never memory/JSON emergency acceptance.
      await dependencies.store.prune?.(new Date(now()).toISOString());
      await dependencies.store.create(id, grant);
      try { await fresh(binding, grant.instance); } catch (error) { await dependencies.store.remove(id).catch(() => undefined); throw error; }
      if (!(Date.parse(grant.expiresAt) > now())) { await dependencies.store.remove(id); denied('CAPTURE_REFERENCE_EXPIRED_OR_CHANGED'); }
      live.set(id, { grant, binding });
      return captureReferenceSchema.parse({ schema: 'bonni.processing-reference/v1', id });
    },
    async release(input: unknown) {
      const reference = captureReferenceSchema.parse(input);
      if (!live.delete(reference.id)) return;
      await dependencies.store.remove(reference.id);
    },
    // Explicit gate: ordinary admins and module callers cannot manufacture the
    // independent workflow approval/retention authority required for erasure.
    lifecycle: Object.freeze({ async capture() { denied('CAPTURE_LIFECYCLE_CORE_WORKFLOW_REQUIRED', 503); }, async release() {} }),
  });
  return Object.freeze({ runtime, authorize,
    async authorizeLifecycle(input: unknown) {
      captureLifecycleAuthorizationRequestSchema.parse(input);
      denied('CAPTURE_LIFECYCLE_CORE_WORKFLOW_REQUIRED', 503);
    },
    async readPublicWeb(input: CapturePublicWebRequest) {
      const current = await checked(input.authorization);
      const {grant} = current;
      if (input.authorization.stage !== 'read' || grant.origin.service !== 'capture' || grant.origin.operation !== 'web'
        || captureInputDigest(input.originalInput) !== grant.origin.inputDigest || !input.originalInput || typeof input.originalInput !== 'object'
        || (input.originalInput as { url?: unknown }).url !== input.url) denied('CAPTURE_CALLBACK_NOT_BOUND');
      assertCurrent(grant, current.binding);
      const result = await dependencies.readPublicWeb(input.url);
      await authorize({ ...input.authorization, stage: 'commit' });
      return result;
    },
    async invokeModuleService(input: CaptureModuleServiceRequest) {
      const current = await checked(input.authorization);
      const original = input.originalInput as Record<string, unknown> | null;
      if (input.authorization.stage !== 'read' || current.grant.sourceModule !== 'app.kontorapp' || current.grant.origin.service !== 'invoiceCapture'
        || current.grant.origin.operation !== 'evaluate' || captureInputDigest(original) !== current.grant.origin.inputDigest
        || !original || original.schema !== 'bonni.capture.invoice-evaluation.request/v1' || original.securityStatus !== 'SCANNER_SAFE'
        || typeof original.text !== 'string' || original.text.length > 6000) denied('CAPTURE_CALLBACK_NOT_BOUND');
      const expected = { provider: 'addon.bonni-helfer', id: 'documentEvaluation', version: 'bonni.document-evaluation/v1', operation: 'evaluate',
        input: { schema: 'bonni.document-evaluation.request/v1', text: original.text } };
      if (captureInputDigest(input.target) !== captureInputDigest(expected)) denied('CAPTURE_CALLBACK_NOT_BOUND');
      assertCurrent(current.grant, current.binding);
      const result = await dependencies.invokeModuleService(current.actor, current.session, expected);
      await authorize({ ...input.authorization, stage: 'commit' });
      return result;
    },
    activate() { if (disposed) denied('CAPTURE_PROVIDER_INACTIVE', 503); active = true; },
    dispose() { active = false; disposed = true; live.clear(); },
  });
}
