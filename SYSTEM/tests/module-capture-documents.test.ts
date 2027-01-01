import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { CAPTURE_DOCUMENTS_CONTRACT, type CaptureOriginCall } from '@bonni/capture-contracts';
import { captureInputDigest } from '@bonni/capture-sdk';
import { createModulePdfJobs } from '../apps/backend/dist/core/background-jobs/module-pdf-jobs.js';
import { createModuleCaptureDocuments, type CaptureDocumentsOperation } from '../apps/backend/dist/core/background-jobs/module-capture-documents.js';
import { createModuleServicesRegistry, type ModuleServiceContext } from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import { createCaptureProcessingAuthority } from '../apps/backend/dist/core/module-services/processing-authority-runtime.js';
import { runWithVerifiedRequestIdentity, type RequestIdentity, type RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

const code = (expected: string) => (error: unknown) => (error as { code?: string })?.code === expected;
const permission = 'module.app-kontorapp.manager';
const operations = ['enqueue', 'detail', 'resume', 'cancel', 'artifact'] as const;
const now = Date.now();
const actor: RequestIdentity = { accountId: 'alice', loginName: 'alice', personId: 'person:alice', memberId: null,
  type: 'MEMBER', roles: [], permissions: [permission], allowedApps: ['app.kontorapp'], credentialRevision: 1 };
const session: RequestSessionAssurance = { sessionId: 'session:synthetic', accountId: actor.accountId, credentialRevision: 1,
  mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, expiresAt: new Date(now + 3_600_000).toISOString() };
const pdf = Buffer.from('%PDF-1.7\nsynthetic-document');
const sha256 = createHash('sha256').update(pdf).digest('hex');
const summary = () => ({ id: 'task:synthetic', status: 'COMPLETED', attemptCount: 1, requestId: 'request:synthetic' });
const artifact = () => ({ id: 'task:synthetic', mimeType: 'application/pdf', sha256, sizeInBytes: pdf.length, dataBase64: pdf.toString('base64') });
function submission() {
  return { schema: 'bonni.capture.document-submit/v1', operation: 'merge-pdf', idempotencyKey: 'merge:synthetic', sourceVersion: 'version:1',
    files: [{ fileName: 'document-1.pdf', mimeType: 'application/pdf', dataBase64: pdf.toString('base64'), sha256 }] };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
type Handler = (operation: string, input: unknown, context: ModuleServiceContext) => Promise<unknown>;
function fixture(handler: Handler = async operation => operation === 'artifact' ? artifact() : summary(), consumed: readonly string[] = operations) {
  const registry = createModuleServicesRegistry();
  const provider = registry.stage('addon.capture', { key: 'addon.capture', dependsOn: ['core.module-services'],
    metadata: { moduleServices: { provides: [{ id: 'documents', version: CAPTURE_DOCUMENTS_CONTRACT, operations: [...operations] }] } } });
  const calls: { operation: string; input: unknown }[] = [];
  provider.runtime.register('documents', { version: CAPTURE_DOCUMENTS_CONTRACT, async invoke(operation, input, context) {
    calls.push({ operation, input }); return handler(operation, input, context);
  } });
  const manifest = { key: 'app.kontorapp', dependsOn: ['core.module-services'], permissions: { requires: [permission] },
    metadata: { moduleServices: { consumes: consumed.length ? [{ provider: 'addon.capture', id: 'documents', version: CAPTURE_DOCUMENTS_CONTRACT,
      operations: [...consumed], permission }] : [] } } };
  const caller = registry.stage('app.kontorapp', manifest);
  const jobs = createModulePdfJobs('app.kontorapp', { backgroundPdfTask: {} } as unknown as PrismaClient, '', undefined,
    { moduleServices: caller.runtime, manifest });
  provider.activate(); caller.activate(); jobs.activate();
  return { provider, caller, jobs, manifest, calls,
    invoke(operation: CaptureDocumentsOperation = 'detail', input: unknown = { id: 'task:synthetic' }, identity: RequestIdentity | null = actor) {
      assert.equal(typeof jobs.runtime.invokeDocuments, 'function');
      return runWithVerifiedRequestIdentity(identity, () => jobs.runtime.invokeDocuments!(operation, input), session);
    },
    async close() { caller.dispose(); provider.dispose(); await jobs.dispose(); },
  };
}

test('Capture support is additive, optional and independent of the legacy Redis enabled flag', async () => {
  const noDeclaration = fixture(undefined, []);
  try {
    assert.equal(noDeclaration.jobs.runtime.enabled, false);
    assert.equal(noDeclaration.jobs.runtime.contractVersion, 'bonni.pdf-jobs/v1');
    assert.equal(typeof noDeclaration.jobs.runtime.run, 'function');
    assert.equal(noDeclaration.jobs.runtime.invokeDocuments, undefined);
    assert.equal(noDeclaration.jobs.runtime.features.registeredProcessors, 'bonni.pdf-registered/v1');
    assert.equal(typeof noDeclaration.jobs.runtime.registerProcessor, 'function');
    assert.equal(typeof noDeclaration.jobs.runtime.runRegistered, 'function');
    assert.equal(typeof noDeclaration.jobs.runtime.resume, 'function');
    const release = noDeclaration.jobs.runtime.registerProcessor('test.disabled/v1', {
      async authorize() { assert.fail('disabled queue must not authorize work'); },
      async execute(): Promise<string> { return assert.fail('disabled queue must not execute work'); },
    });
    try {
      await assert.rejects(noDeclaration.jobs.runtime.runRegistered({ documentId: 'document:disabled', sourceVersion: '1', operation: 'pdf' },
        { schema: 'test.disabled/v1' }), code('PDF_QUEUE_NOT_CONFIGURED'));
    } finally { await release(); }
  } finally { await noDeclaration.close(); }
  const f = fixture();
  try {
    assert.equal(f.jobs.runtime.enabled, false);
    assert.deepEqual(await f.invoke(), summary());
    assert.deepEqual(await f.invoke('enqueue', submission()), summary());
    assert.deepEqual(await f.invoke('artifact'), artifact());
    const enqueueCall = f.calls[1];
    assert.ok(enqueueCall);
    assert.deepEqual(enqueueCall.input, submission());
    assert.equal('authorizationRef' in (enqueueCall.input as object), false);
    assert.equal(createModuleCaptureDocuments('app.kontorapp', {}, () => {}), null);
  } finally { await f.close(); }
});

test('the actual staged registry still enforces declaration, actor permission and provider lifetime', async () => {
  const f = fixture(undefined, ['detail']);
  try {
    await assert.rejects(f.invoke('enqueue', submission()), code('MODULE_SERVICE_OPERATION_DENIED'));
    await assert.rejects(f.invoke('detail', { id: 'task:synthetic' }, null), code('MODULE_SERVICE_AUTHENTICATION_REQUIRED'));
    await assert.rejects(f.invoke('detail', { id: 'task:synthetic' }, { ...actor, permissions: [] }), code('MODULE_SERVICE_PERMISSION_DENIED'));
    await assert.rejects(f.invoke('unexpected' as CaptureDocumentsOperation), code('PDF_DOCUMENTS_OPERATION_INVALID'));
    assert.equal(f.calls.length, 0);
    f.provider.dispose();
    await assert.rejects(f.invoke(), code('MODULE_SERVICE_UNAVAILABLE'));
  } finally { await f.close(); }
});

test('shared Capture input validation refuses supplied authority, extra fields and noncanonical document data', async () => {
  const f = fixture();
  try {
    for (const invalid of [
      { ...submission(), authorizationRef: { schema: 'bonni.processing-reference/v1', id: randomUUID() } },
      { ...submission(), actorAccountId: 'someone-else' },
      { ...submission(), files: [{ ...submission().files[0], dataBase64: 'Zg==' + ' ' }] },
      { ...submission(), sourceVersion: '' },
      { ...submission(), files: [{ ...submission().files[0], mimeType: 'text/plain' }] },
    ]) await assert.rejects(f.invoke('enqueue', invalid), code('PDF_DOCUMENTS_INPUT_INVALID'));
    await assert.rejects(f.invoke('detail', { id: 'task:synthetic', sourceVersion: 'version:forged' }), code('PDF_DOCUMENTS_INPUT_INVALID'));
    assert.equal(f.calls.length, 0);
    // Both files are individually under the shared maximum, but together
    // exceed its aggregate refinement. No independently copied size rule.
    const dataBase64 = 'A'.repeat(4 * Math.ceil(21 * 1024 * 1024 / 3));
    const file = { ...submission().files[0], dataBase64 };
    await assert.rejects(f.invoke('enqueue', { ...submission(), files: [file, file] }), code('PDF_DOCUMENTS_INPUT_INVALID'));
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('shared Capture response validation withholds malformed or unexpected provider results', async () => {
  for (const [operation, result] of [
    ['detail', { ...summary(), status: 'UNKNOWN' }],
    ['detail', { ...summary(), id: 'task:different' }],
    ['detail', { ...summary(), credentials: 'must-not-leave-provider' }],
    ['artifact', { ...artifact(), mimeType: 'image/png' }],
    ['artifact', { ...artifact(), dataBase64: 'not base64' }],
  ] as const) {
    const f = fixture(async () => result);
    try { await assert.rejects(f.invoke(operation), code('PDF_DOCUMENTS_RESULT_INVALID')); }
    finally { await f.close(); }
  }
});

test('caller, provider and PDF-port deactivation invalidate in-flight results', async () => {
  for (const stopped of ['caller', 'provider', 'pdf-port'] as const) {
    const entered = deferred(), release = deferred();
    const f = fixture(async () => { entered.resolve(); await release.promise; return summary(); });
    try {
      const request = f.invoke(); await entered.promise;
      const rejected = assert.rejects(request, stopped === 'pdf-port' ? /PDF_MODULE_INACTIVE/ : code('MODULE_SERVICE_CALL_CANCELLED'));
      if (stopped === 'caller') f.caller.dispose();
      else if (stopped === 'provider') f.provider.dispose();
      else {
        const shutdown = f.jobs.dispose();
        let drained = false; void shutdown.then(() => { drained = true; });
        await Promise.resolve(); assert.equal(drained, false);
        release.resolve(); await shutdown;
      }
      release.resolve(); await rejected;
      await assert.rejects(f.invoke(), stopped === 'pdf-port' ? /PDF_MODULE_INACTIVE/ : code(stopped === 'caller' ? 'MODULE_SERVICE_CALLER_INACTIVE' : 'MODULE_SERVICE_UNAVAILABLE'));
    } finally { release.resolve(); await f.close(); }
  }
});

test('document calls obtain a real bound Core reference and recheck session, rights and tenant before commit', async () => {
  for (const change of ['none', 'session', 'permission', 'tenant'] as const) {
    const rows = new Map<string, unknown>();
    let sessionReads = 0, revoked = false, currentActor = actor;
    let instance = { organizationId: 'org:synthetic', tenantId: 'tenant:synthetic' };
    const authority = createCaptureProcessingAuthority({ socketPath: '/run/bonni/capture.sock', token: 'h'.repeat(48) }, {
      store: { async create(id, value) { rows.set(id, structuredClone(value)); }, async read(id) { return structuredClone(rows.get(id)); }, async remove(id) { rows.delete(id); } },
      async reloadSession() { sessionReads++; if (revoked) throw Object.assign(new Error('revoked'), { code: 'CAPTURE_SESSION_REVOKED' }); return currentActor; },
      async readInstance() { return instance; }, async assertAvailable() {},
      async readPublicWeb() { throw Error('unused'); }, async invokeModuleService() { throw Error('unused'); },
    });
    authority.activate();
    const f = fixture(async (operation, input, context) => {
      const origin: CaptureOriginCall = { callId: randomUUID(), service: 'documents', version: CAPTURE_DOCUMENTS_CONTRACT,
        operation, inputDigest: captureInputDigest(input) };
      const reference = await authority.runtime.capture(origin, context);
      const request = { schema: 'bonni.capture.authorize/v1' as const, ...origin, reference, stage: 'read' as const };
      await authority.authorize(request);
      // Copying the public context never grants access to the private binding.
      await assert.rejects(authority.runtime.capture(origin, { ...context }), code('CAPTURE_ORIGIN_UNVERIFIED'));
      if (change === 'session') revoked = true;
      else if (change === 'permission') currentActor = { ...actor, permissions: [] };
      else if (change === 'tenant') instance = { ...instance, tenantId: 'tenant:changed' };
      await authority.authorize({ ...request, stage: 'commit' });
      return summary();
    });
    try {
      if (change === 'none') assert.deepEqual(await f.invoke('enqueue', submission()), summary());
      else await assert.rejects(f.invoke('enqueue', submission()), code(change === 'session' ? 'CAPTURE_SESSION_REVOKED' : change === 'permission' ? 'CAPTURE_PERMISSION_REVOKED' : 'CAPTURE_TENANT_CHANGED'));
      assert.ok(sessionReads >= 4);
      assert.equal(rows.size, 1);
    } finally { authority.dispose(); await f.close(); }
  }
});
