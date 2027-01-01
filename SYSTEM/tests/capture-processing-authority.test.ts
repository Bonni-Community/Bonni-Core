import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, chmod, symlink, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { captureInputDigest, createCaptureCoreAuthorizationClient, createCaptureJsonTransport } from '@bonni/capture-sdk';
import type { CaptureAuthorizationRequest, CaptureOriginCall } from '@bonni/capture-contracts';
import { createCaptureProcessingAuthority, type ProcessingAuthorityStore } from '../apps/backend/dist/core/module-services/processing-authority-runtime.js';
import { createModuleServicesRegistry, type ModuleServiceContext } from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import { runWithVerifiedRequestIdentity, type RequestIdentity, type RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';
import { readCapturePrivateToken, startCaptureCoreCallback, createCaptureCallbackAdmission, createCaptureCallbackHandler, prepareCaptureCallbackSocket } from '../apps/backend/dist/core/module-services/capture-callback-server.js';
import { isCaptureNativeBridge, createCaptureBridgeRegistration, assertCaptureNativeRouteSupported } from '../apps/backend/dist/core/module-services/capture-native-bridge-policy.js';

const code = (expected: string) => (error: unknown) => (error as { code?: string })?.code === expected;
const services = [
  { id: 'capture', version: 'bonni.capture/v1', operations: ['features', 'web'] },
  { id: 'invoiceCapture', version: 'bonni.capture.invoice/v1', operations: ['evaluate'] },
];
function fixture() {
  let time = Date.now(), available = true, stored = true, sessionValid = true, instance = { organizationId: 'org:synthetic', tenantId: 'tenant:synthetic' };
  let actor: RequestIdentity = { accountId: 'alice', loginName: 'alice', personId: 'person:alice', memberId: null, type: 'MEMBER', roles: [],
    permissions: ['module.app-kontorapp.manager'], allowedApps: ['app.kontorapp'], credentialRevision: 1 };
  const session: RequestSessionAssurance = { sessionId: 'session:synthetic', accountId: 'alice', credentialRevision: 1,
    mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, expiresAt: new Date(time + 3_600_000).toISOString() };
  const rows = new Map<string, unknown>(); let sessionReads = 0, webReads = 0, serviceReads = 0;
  const store: ProcessingAuthorityStore = {
    async create(id, value) { if (!stored) throw Error('DATABASE_DOWN'); rows.set(id, structuredClone(value)); },
    async read(id) { if (!stored) throw Error('DATABASE_DOWN'); return structuredClone(rows.get(id)); },
    async remove(id) { rows.delete(id); },
  };
  const dependencies = { store, now: () => time,
    async reloadSession() { sessionReads++; if (!sessionValid) throw Object.assign(Error('revoked'), { code: 'CAPTURE_SESSION_REVOKED' }); return actor; },
    async readInstance() { return instance; }, async assertAvailable() { if (!available) throw Object.assign(Error('maintenance'), { code: 'CAPTURE_DATABASE_MAINTENANCE' }); },
    async readPublicWeb(url: string) { webReads++; return { url, contentType: 'text/plain', text: 'synthetic public page' }; },
    async invokeModuleService() { serviceReads++; return { accepted: true }; },
  };
  const authority = createCaptureProcessingAuthority({ socketPath: '/run/bonni/capture.sock', token: 'h'.repeat(48) }, dependencies);
  const registry = createModuleServicesRegistry();
  const provider = registry.stage('addon.capture', { key: 'addon.capture', dependsOn: ['core.module-services'], metadata: { moduleServices: { provides: services } } });
  let saved: { origin: CaptureOriginCall; reference: { schema: 'bonni.processing-reference/v1'; id: string }; context: ModuleServiceContext } | undefined;
  for (const service of services) provider.runtime.register(service.id, { version: service.version, async invoke(operation, input, context) {
    const origin = { callId: randomUUID(), service: service.id, version: service.version, operation, inputDigest: captureInputDigest(input) };
    const reference = await authority.runtime.capture(origin, context); saved = { origin, reference, context }; return reference;
  } });
  const caller = registry.stage('app.kontorapp', { key: 'app.kontorapp', dependsOn: ['core.module-services'], permissions: { requires: ['module.app-kontorapp.manager'] },
    metadata: { moduleServices: { consumes: services.map(service => ({ ...service, provider: 'addon.capture', permission: 'module.app-kontorapp.manager' })) } } });
  provider.activate(); caller.activate(); authority.activate();
  return { authority, dependencies, rows, store, provider, caller, session,
    async capture(service = 'capture', operation = 'features', input: unknown = {}) {
      const offered = services.find(item => item.id === service)!;
      await runWithVerifiedRequestIdentity(actor, () => caller.runtime.invoke('addon.capture', service, offered.version, operation, input), session);
      return saved!;
    },
    request(value: NonNullable<typeof saved>, stage: 'accept' | 'read' | 'commit' = 'accept'): CaptureAuthorizationRequest {
      return { schema: 'bonni.capture.authorize/v1', ...value.origin, reference: value.reference, stage };
    },
    counts: () => ({ sessionReads, webReads, serviceReads }), advance: (delta: number) => { time += delta; },
    revoke: () => { sessionValid = false; }, changeActor: (change: Partial<RequestIdentity>) => { actor = { ...actor, ...change }; },
    changeInstance: () => { instance = { ...instance, tenantId: 'tenant:other' }; },
    outage: () => { stored = false; }, maintenance: () => { available = false; },
  };
}

test('opaque grants require real Core-minted context and bind origin, durable row, actor, tenant and expiry', async () => {
  const f = fixture(), call = await f.capture();
  const actor = await f.authority.authorize(f.request(call));
  assert.equal(actor.actorAccountId, 'alice'); assert.equal(actor.sourceModule, 'app.kontorapp'); assert.equal(f.rows.size, 1);
  assert.deepEqual(Object.keys(call.reference).sort(), ['id', 'schema']);
  await assert.rejects(f.authority.runtime.capture(call.origin, { ...call.context }), code('CAPTURE_ORIGIN_UNVERIFIED'));
  await assert.rejects(f.authority.authorize({ ...f.request(call), operation: 'web' }), code('CAPTURE_REFERENCE_EXPIRED_OR_CHANGED'));
  await assert.rejects(f.authority.authorize({ ...f.request(call), permissions: ['*'] }), /Unrecognized key/);
  f.changeInstance(); await assert.rejects(f.authority.authorize(f.request(call, 'commit')), code('CAPTURE_TENANT_CHANGED'));
});

test('every accept, read and commit rereads current authority and revocation has no stale identity fallback', async () => {
  for (const change of ['session', 'permission', 'app', 'revision', 'expiry', 'provider', 'caller', 'storage', 'maintenance'] as const) {
    const f = fixture(), call = await f.capture();
    await f.authority.authorize(f.request(call, 'accept')); await f.authority.authorize(f.request(call, 'read'));
    assert.ok(f.counts().sessionReads >= 4);
    if (change === 'session') f.revoke();
    else if (change === 'permission') f.changeActor({ permissions: [] });
    else if (change === 'app') f.changeActor({ allowedApps: [] });
    else if (change === 'revision') f.changeActor({ credentialRevision: 2 });
    else if (change === 'expiry') f.advance(300_001);
    else if (change === 'provider') f.provider.dispose();
    else if (change === 'caller') f.caller.dispose();
    else if (change === 'storage') f.outage();
    else f.maintenance();
    await assert.rejects(f.authority.authorize(f.request(call, 'commit')));
  }
});

test('durable storage failure refuses issuance, released references and a restarted generation cannot authorize', async () => {
  const f = fixture(), call = await f.capture();
  const restarted = createCaptureProcessingAuthority(f.authority.runtime.host, f.dependencies); restarted.activate();
  await assert.rejects(restarted.authorize(f.request(call)), code('CAPTURE_REFERENCE_REVOKED'));
  await f.authority.runtime.release(call.reference); await assert.rejects(f.authority.authorize(f.request(call)), code('CAPTURE_REFERENCE_REVOKED'));
  f.outage(); await assert.rejects(f.capture(), /DATABASE_DOWN/);
});

test('public-web callback uses only the URL from the exact original authorized web input', async () => {
  const f = fixture(), originalInput = { url: 'https://example.com/recipe' }, call = await f.capture('capture', 'web', originalInput);
  const input = { authorization: f.request(call, 'read'), originalInput, url: originalInput.url };
  assert.deepEqual(await f.authority.readPublicWeb(input), { url: originalInput.url, contentType: 'text/plain', text: 'synthetic public page' });
  await assert.rejects(f.authority.readPublicWeb({ ...input, url: 'https://different.example/recipe' }), code('CAPTURE_CALLBACK_NOT_BOUND'));
  await assert.rejects(f.authority.readPublicWeb({ ...input, originalInput: { url: input.url, actorAccountId: 'admin' } }), code('CAPTURE_CALLBACK_NOT_BOUND'));
  f.revoke(); await assert.rejects(f.authority.readPublicWeb(input)); assert.equal(f.counts().webReads, 1);
});

test('service callback derives the sole reviewed target and unchanged OCR text from the original Kontor call', async () => {
  const f = fixture(), originalInput = { schema: 'bonni.capture.invoice-evaluation.request/v1', securityStatus: 'SCANNER_SAFE', text: 'synthetic text' };
  const call = await f.capture('invoiceCapture', 'evaluate', originalInput);
  const target = { provider: 'addon.bonni-helfer', id: 'documentEvaluation', version: 'bonni.document-evaluation/v1', operation: 'evaluate',
    input: { schema: 'bonni.document-evaluation.request/v1', text: originalInput.text } };
  const input = { authorization: f.request(call, 'read'), originalInput, target };
  assert.deepEqual(await f.authority.invokeModuleService(input), { accepted: true });
  await assert.rejects(f.authority.invokeModuleService({ ...input, target: { ...target, provider: 'app.other' } }), code('CAPTURE_CALLBACK_NOT_BOUND'));
  await assert.rejects(f.authority.invokeModuleService({ ...input, target: { ...target, input: { ...target.input, text: 'altered' } } }), code('CAPTURE_CALLBACK_NOT_BOUND'));
  assert.equal(f.counts().serviceReads, 1);
});

test('a configured native Capture bridge requires database-less opt-in and never grants another module the port', () => {
  const manifest = { dependsOn: ['core.module-services', 'core.processing-authority'], metadata: { captureNativeBridge: 'bonni.capture.bridge/v1', database: { mode: 'none' } } };
  assert.equal(isCaptureNativeBridge('addon.capture', manifest), true);
  const f = fixture(), registration = createCaptureBridgeRegistration(f.caller.runtime, f.authority.runtime);
  assert.deepEqual(Object.keys(registration), ['services']);
  assert.deepEqual(Object.keys(registration.services).sort(), ['moduleServices', 'processingAuthority']);
  assert.deepEqual(Object.keys(registration.services.moduleServices).sort(), ['contractVersion', 'register']);
  assert.equal(isCaptureNativeBridge('app.other', { dependsOn: [], metadata: {} }), false);
  assert.throws(() => isCaptureNativeBridge('app.other', manifest), code('CAPTURE_NATIVE_BRIDGE_MANIFEST_REQUIRED'));
  assert.throws(() => isCaptureNativeBridge('addon.capture', { ...manifest, metadata: { ...manifest.metadata, database: { mode: 'scoped-v1' } } }), code('CAPTURE_NATIVE_BRIDGE_MANIFEST_REQUIRED'));
});

test('private callback socket validates both sides, rejects privilege fields and token confusion, and closes on revocation', async t => {
  // The host home is private; /tmp and the shared workspace root are intentionally not trusted socket ancestors.
  const root = await mkdtemp(path.join(homedir(), '.cache/cba-')); await chmod(root, 0o700);
  t.after(() => rm(root, { recursive: true, force: true }));
  const tokenPath = path.join(root, 'token'), token = 'c'.repeat(48); await writeFile(tokenPath, token, { mode: 0o600 });
  assert.equal(await readCapturePrivateToken(tokenPath), token);
  await chmod(tokenPath, 0o644); await assert.rejects(readCapturePrivateToken(tokenPath), code('CAPTURE_PRIVATE_TOKEN_REQUIRED')); await chmod(tokenPath, 0o600);
  const link = path.join(root, 'token-link'); await symlink(tokenPath, link); await assert.rejects(readCapturePrivateToken(link));
  const f = fixture(), call = await f.capture(), socketPath = path.join(root, 'cb.sock');
  let socket;
  try { socket = await startCaptureCoreCallback(socketPath, token, f.authority); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Execution environment forbids AF_UNIX bind; Linux callback socket acceptance remains open.'); return; }
    throw error;
  }
  t.after(() => socket.close());
  assert.equal((await stat(socketPath)).mode & 0o777, 0o600);
  const client = createCaptureCoreAuthorizationClient({ socketPath, token });
  assert.equal((await client.authorize(f.request(call))).actorAccountId, 'alice');
  const wrong = createCaptureCoreAuthorizationClient({ socketPath, token: 'h'.repeat(48) }); await assert.rejects(wrong.authorize(f.request(call)), code('CAPTURE_CALLBACK_TOKEN_REQUIRED'));
  const raw = createCaptureJsonTransport({ socketPath, token });
  await assert.rejects(raw('/internal/v1/authorize', { ...f.request(call), actorAccountId: 'admin' }), code('CAPTURE_CALLBACK_INVALID'));
  await assert.rejects(raw('/internal/v1/lifecycle-authorize', { schema: 'bonni.capture.lifecycle-authorize/v1', callId: randomUUID(), operation: 'erase', inputDigest: 'a'.repeat(64),
    reference: { schema: 'bonni.erasure-reference/v1', id: randomUUID() }, stage: 'commit' }), code('CAPTURE_LIFECYCLE_CORE_WORKFLOW_REQUIRED'));
  f.authority.dispose(); await assert.rejects(client.authorize(f.request(call)), code('CAPTURE_PROVIDER_INACTIVE'));
});

function paired(input: unknown, token = 'c'.repeat(48), url = '/internal/v1/authorize') {
  const body = Buffer.from(JSON.stringify(input));
  const request = Object.assign(Readable.from([body]), { method: 'POST', url, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'content-length': String(body.length) } });
  let status = 0, output: unknown;
  const response = Object.assign(new EventEmitter(), { destroyed: false, writeHead(value: number) { status = value; }, end(value: string) { output = JSON.parse(value); } });
  return { request, response, result: () => ({ status, output }) };
}
test('paired callback streams exercise strict request/result validation, authentication and revocation without a listener', async () => {
  const f = fixture(), call = await f.capture(), budget = createCaptureCallbackAdmission(), handler = createCaptureCallbackHandler('c'.repeat(48), f.authority, budget);
  for (const [body, token, expected] of [[f.request(call), 'c'.repeat(48), 200], [{ ...f.request(call), actorAccountId: 'admin' }, 'c'.repeat(48), 400],
    [f.request(call), 'h'.repeat(48), 401], [null, 'h'.repeat(48), 401]] as const) {
    const pair = paired(body, token); await handler(pair.request as never, pair.response as never); assert.equal(pair.result().status, expected);
    assert.deepEqual(budget.snapshot(), { bytes: 0, large: 0, small: 0 });
  }
  f.revoke(); const pair = paired(f.request(call)); await handler(pair.request as never, pair.response as never); assert.equal(pair.result().status, 503);
  assert.deepEqual(budget.snapshot(), { bytes: 0, large: 0, small: 0 });
});
test('callback intake reserves before body parsing, bounds aggregate work and holds active reservations through disconnect', async () => {
  const budget = createCaptureCallbackAdmission();
  const big = budget.reserve(64 * 1024 * 1024); assert.throws(() => budget.reserve(1), code('CAPTURE_CALLBACK_CAPACITY')); big(); big();
  const large = budget.reserve(1024 * 1024); assert.throws(() => budget.reserve(1024 * 1024), code('CAPTURE_CALLBACK_CAPACITY')); large();
  const small = Array.from({ length: 8 }, () => budget.reserve(16_384)); assert.throws(() => budget.reserve(1), code('CAPTURE_CALLBACK_CAPACITY')); small.forEach(release => release());
  const f = fixture(), call = await f.capture();
  let begin!: () => void, finish!: () => void;
  const entered = new Promise<void>(resolve => { begin = resolve; }), gate = new Promise<void>(resolve => { finish = resolve; });
  const reload = f.dependencies.reloadSession;
  f.dependencies.reloadSession = async () => { begin(); await gate; return reload(); };
  const handler = createCaptureCallbackHandler('c'.repeat(48), f.authority, budget), pair = paired(f.request(call));
  const processing = handler(pair.request as never, pair.response as never); await entered;
  assert.equal(budget.snapshot().small, 1); pair.response.emit('close'); pair.request.emit('aborted'); assert.equal(budget.snapshot().small, 1);
  finish(); await processing; assert.equal(pair.result().status, 200); assert.deepEqual(budget.snapshot(), { bytes: 0, large: 0, small: 0 });
  const malformed = paired(f.request(call)); malformed.request.headers['content-length'] = String(16_385);
  await handler(malformed.request as never, malformed.response as never); assert.equal(malformed.result().status, 413);
  assert.deepEqual(budget.snapshot(), { bytes: 0, large: 0, small: 0 });
});

test('release or expiry during an awaited tenant check revokes authorization before callback side effects', async () => {
  for (const change of ['release', 'expiry'] as const) {
    const f = fixture(), originalInput = { url: 'https://example.com/recipe' }, call = await f.capture('capture', 'web', originalInput);
    let begin!: () => void, finish!: () => void;
    const entered = new Promise<void>(resolve => { begin = resolve; }), gate = new Promise<void>(resolve => { finish = resolve; });
    const readInstance = f.dependencies.readInstance;
    f.dependencies.readInstance = async () => { begin(); await gate; return readInstance(); };
    const pending = f.authority.readPublicWeb({ authorization: f.request(call, 'read'), originalInput, url: originalInput.url });
    await entered;
    if (change === 'release') await f.authority.runtime.release(call.reference); else f.advance(300_001);
    finish(); await assert.rejects(pending); assert.equal(f.counts().webReads, 0);
  }
});

test('private token files reject group-writable ancestors and socket preparation never replaces an ordinary file', async t => {
  const root = await mkdtemp(path.join(homedir(), '.cache/cba-private-')); await chmod(root, 0o700);
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'private-token'); await writeFile(file, 't'.repeat(48), {mode:0o600});
  assert.equal(await readCapturePrivateToken(file), 't'.repeat(48));
  await chmod(root, 0o770); await assert.rejects(readCapturePrivateToken(file), code('CAPTURE_PRIVATE_DIRECTORY_REQUIRED')); await chmod(root, 0o700);
  await assert.rejects(prepareCaptureCallbackSocket(file), code('CAPTURE_SOCKET_PATH_OCCUPIED'));
  assert.equal((await stat(file)).size,48);
});

test('native Capture refuses unsupported current routes before issuance and before callback dispatch', async () => {
  const healthy = {mode:'normal',primary:'normal',configured:{normal:true},writeTargets:{normal:true,redundant:false},degraded:false,lastFailure:null,maintenance:null,jsonEmergency:{enabled:true}};
  assert.doesNotThrow(() => assertCaptureNativeRouteSupported(healthy));
  for (const change of [{mode:'both'}, {mode:'redundant',primary:'redundant'}, {configured:{normal:false}}, {degraded:true}, {lastFailure:{code:'down'}}, {maintenance:{target:'redundant'}}]) {
    const f = fixture(); f.dependencies.assertAvailable = async () => assertCaptureNativeRouteSupported({...healthy,...change});
    await assert.rejects(f.capture(),code('CAPTURE_NATIVE_DATABASE_ROUTE_UNSUPPORTED')); assert.equal(f.rows.size,0);
  }
  const f = fixture(), originalInput = {url:'https://example.com/recipe'}, call = await f.capture('capture','web',originalInput);
  f.dependencies.assertAvailable = async () => assertCaptureNativeRouteSupported({...healthy,mode:'both'});
  await assert.rejects(f.authority.readPublicWeb({authorization:f.request(call,'read'),originalInput,url:originalInput.url}),code('CAPTURE_NATIVE_DATABASE_ROUTE_UNSUPPORTED'));
  assert.equal(f.counts().webReads,0);
});
