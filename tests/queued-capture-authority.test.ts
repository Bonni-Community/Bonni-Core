import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { CAPTURE_DOCUMENTS_CONTRACT, type CaptureOriginCall } from '@bonni/capture-contracts';
import { captureInputDigest } from '@bonni/capture-sdk';
import { createModuleServicesRegistry, validateModuleServicesManifest } from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import { createCaptureProcessingAuthority } from '../apps/backend/dist/core/module-services/processing-authority-runtime.js';
import { withProcessingJobAuthorization } from '../apps/backend/dist/core/background-jobs/job-authority-context.js';
import { runWithVerifiedRequestIdentity, type RequestIdentity, type RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

const manager = 'module.app-kontorapp.manager', assistant = 'module.app-kontorapp.assistant';
const declaration = () => ({ key: 'app.kontorapp', dependsOn: ['core.module-services'], permissions: { requires: [manager, assistant] },
  metadata: { moduleServices: { consumes: [{ provider: 'addon.capture', id: 'documents', version: CAPTURE_DOCUMENTS_CONTRACT,
    operations: ['detail'], permission: manager, permissionAnyOf: [assistant, manager] }] } } });
const actor: RequestIdentity = { accountId: 'queue-user', loginName: 'queue-user', type: 'MEMBER', roles: [], permissions: [assistant],
  allowedApps: ['app.kontorapp'], personId: null, memberId: null, credentialRevision: 1 };
const session: RequestSessionAssurance = { sessionId: 'queue-session', accountId: actor.accountId, credentialRevision: 1,
  mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, tokenHash: 'a'.repeat(64), expiresAt: new Date(Date.now() + 3_600_000).toISOString() };

test('permission alternatives preserve singular declarations and require every alternative to be declared', () => {
  assert.deepEqual(validateModuleServicesManifest(declaration()), []);
  const singular = declaration(); delete (singular.metadata.moduleServices.consumes[0]! as { permissionAnyOf?: string[] }).permissionAnyOf;
  assert.deepEqual(validateModuleServicesManifest(singular), []);
  for (const alternatives of [[], [manager, 'SYSTEM_ADMIN'], [assistant], [manager, manager]]) {
    const invalid = declaration(); invalid.metadata.moduleServices.consumes[0]!.permissionAnyOf = alternatives;
    assert.ok(validateModuleServicesManifest(invalid).length);
  }
});

test('queued Capture reads and commits recheck the host-bound app selection and private grant', async () => {
  const registry = createModuleServicesRegistry(), rows = new Map<string, unknown>();
  let allowed = true, checks = 0, currentActor = actor;
  const authority = createCaptureProcessingAuthority({ socketPath: '/run/bonni/synthetic-queue.sock', token: 't'.repeat(48) }, {
    store: { async create(id, value) { rows.set(id, structuredClone(value)); }, async read(id) { return structuredClone(rows.get(id)); }, async remove(id) { rows.delete(id); } },
    async reloadSession() { return currentActor; }, async readInstance() { return { organizationId: 'org:synthetic', tenantId: 'tenant:synthetic' }; },
    async assertAvailable() {}, async readPublicWeb() { throw Error('unused'); }, async invokeModuleService() { throw Error('unused'); },
  });
  const provider = registry.stage('addon.capture', { key: 'addon.capture', dependsOn: ['core.module-services'],
    metadata: { moduleServices: { provides: [{ id: 'documents', version: CAPTURE_DOCUMENTS_CONTRACT, operations: ['detail'] }] } } });
  provider.runtime.register('documents', { version: CAPTURE_DOCUMENTS_CONTRACT, async invoke(operation, input, context) {
    const origin: CaptureOriginCall = { callId: randomUUID(), service: 'documents', version: CAPTURE_DOCUMENTS_CONTRACT,
      operation, inputDigest: captureInputDigest(input) };
    return { origin, reference: await authority.runtime.capture(origin, context) };
  } });
  const caller = registry.stage('app.kontorapp', declaration());
  provider.activate(); caller.activate(); authority.activate();
  const invoke = () => runWithVerifiedRequestIdentity(actor, () => caller.runtime.invoke('addon.capture', 'documents', CAPTURE_DOCUMENTS_CONTRACT, 'detail', { id: 'task:synthetic' }), session);
  try {
    const queued = await withProcessingJobAuthorization({ moduleKey: 'app.kontorapp', accountId: actor.accountId,
      async assertAuthorized() { checks++; if (!allowed) throw Object.assign(new Error('KONTOR_INBOX_SELECTION_CHANGED'), { code: 'KONTOR_INBOX_SELECTION_CHANGED', statusCode: 409 }); },
    }, invoke);
    const request = { schema: 'bonni.capture.authorize/v1' as const, ...queued.origin, reference: queued.reference, stage: 'read' as const };
    await authority.authorize(request);
    const before = checks; allowed = false;
    await assert.rejects(authority.authorize(request), { code: 'KONTOR_INBOX_SELECTION_CHANGED' });
    await assert.rejects(authority.authorize({ ...request, stage: 'commit' }), { code: 'KONTOR_INBOX_SELECTION_CHANGED' });
    assert.ok(checks >= before + 2);
    allowed = true; currentActor = { ...actor, permissions: [] };
    await assert.rejects(authority.authorize(request), { code: 'CAPTURE_PERMISSION_REVOKED' });
    currentActor = actor;
    // Interactive, non-queue consumers retain their original contract.
    const interactive = await invoke();
    allowed = false;
    await authority.authorize({ schema: 'bonni.capture.authorize/v1', ...interactive.origin, reference: interactive.reference, stage: 'read' });
    await assert.rejects(withProcessingJobAuthorization({ moduleKey: 'app.kontorapp', accountId: 'another-user', async assertAuthorized() {} }, invoke),
      { code: 'MODULE_SERVICE_CONTINUATION_INVALID' });
  } finally { caller.dispose(); provider.dispose(); authority.dispose(); }
});
