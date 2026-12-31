import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Body, Controller, Get, Inject, Injectable, Module, Post, Req, UseInterceptors, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import http, { type RequestHandler } from '@bonni/core-http';
import { NATIVE_MODULES_CONTRACT_VERSION } from '../packages/sdk/dist/index.js';
import { createStagedNativeModuleRuntime } from '../apps/backend/src/platform/module-manager/loader/native-module-runtime.ts';
import { getVerifiedRequestIdentity, runWithVerifiedRequestIdentity } from '../apps/backend/src/platform/auth/request-identity/request-identity-context.ts';

/* Actual Nest/Fastify routing, DI, pipes, serializer, lifecycle and host HTTP
 * ingress. Authentication/database adapters below are explicitly synthetic;
 * no actual account, database, mail, inventory or production listener is used. */
const databaseContext = new AsyncLocalStorage<string>();
const BASE = '/api/apps/stueberlapp/purchases';
const inputSchema = z.strictObject({ quantity: z.number().int().positive() });
const outputSchema = z.strictObject({ quantity: z.number().int().positive(), actor: z.string() });
class OutputDto extends createZodDto(outputSchema) {}

function nativeDefinition(prefix = BASE) {
  class BusinessService {
    calls = 0;
    badResponse = false;
    start!: () => void;
    release!: () => void;
    started = new Promise<void>(resolve => { this.start = resolve; });
    waiting = new Promise<void>(resolve => { this.release = resolve; });
    read(request: any) {
      this.calls++;
      return { kind: 'injected-native-service', actor: request.user?.accountId, rawActor: request.raw?.user?.accountId,
        account: request.account?.accountId, verified: request.bonniIdentityVerified,
        contextActor: getVerifiedRequestIdentity()?.accountId, databaseContext: databaseContext.getStore() };
    }
    write(body: z.infer<typeof inputSchema>, request: any) {
      this.calls++;return { quantity: this.badResponse ? 'invalid' : body.quantity, actor: request.user?.accountId };
    }
    async slow(request: any) { this.start();await this.waiting;return this.read(request); }
  }
  Injectable()(BusinessService);
  class BusinessController {
    constructor(readonly service: BusinessService) {}
    read(request: any) { return this.service.read(request); }
    write(body: z.infer<typeof inputSchema>, request: any) { return this.service.write(body, request); }
    slow(request: any) { return this.service.slow(request); }
  }
  Inject(BusinessService)(BusinessController, undefined, 0);
  Controller(prefix)(BusinessController);
  const descriptor = (name: string) => Object.getOwnPropertyDescriptor(BusinessController.prototype, name)!;
  Get()(BusinessController.prototype, 'read', descriptor('read'));Req()(BusinessController.prototype, 'read', 0);
  Post()(BusinessController.prototype, 'write', descriptor('write'));
  Body(new ZodValidationPipe(inputSchema))(BusinessController.prototype, 'write', 0);Req()(BusinessController.prototype, 'write', 1);
  UseInterceptors(ZodSerializerInterceptor)(BusinessController.prototype, 'write', descriptor('write'));
  ZodSerializerDto(OutputDto)(BusinessController.prototype, 'write', descriptor('write'));
  Get('slow')(BusinessController.prototype, 'slow', descriptor('slow'));Req()(BusinessController.prototype, 'slow', 0);
  class BusinessModule {}
  Module({ controllers: [BusinessController], providers: [BusinessService, ZodSerializerInterceptor] })(BusinessModule);
  return { definition: { module: BusinessModule } satisfies DynamicModule, BusinessService, BusinessController };
}

function fixture() {
  const surface = http(), ingress = http.Router(), legacy = http.Router();
  const flags = { appAllowed: true }, observed = { hostAdmission: 0, appAdmission: 0, legacyBusiness: 0 };
  ingress.use((req, res, next) => {
    if (req.get('origin') === 'https://foreign.invalid') return res.status(403).json({ code: 'ORIGIN_DENIED' });
    databaseContext.run('scoped-stueberl-database', next);
  });
  ingress.use(http.json({ limit: '1kb', inflate: false }));
  surface.locals.nativeIngress = ingress;surface.locals.nativeModules = [];
  surface.locals.nativeErrorHandler = (error: any, _req: any, res: any) => res.status(error?.statusCode || error?.status || 500).json({ code: error?.code || 'ADMISSION_REJECTED' });
  const hostAdmission: RequestHandler = (req, res, next) => {
    observed.hostAdmission++;
    if (req.get('authorization') !== 'Bearer synthetic-host-session') return res.status(401).json({ code: 'AUTH_REQUIRED' });
    const identity = { accountId: 'host-verified-account', loginName: 'synthetic', type: 'MEMBER' as const, roles: [], permissions: [],
      allowedApps: ['app.stueberlapp'], personId: null, memberId: null, credentialRevision: 7 };
    runWithVerifiedRequestIdentity(identity, () => {
      req.user = { accountId: identity.accountId };(req as any).account = req.user;(req as any).bonniIdentityVerified = true;
      setImmediate(next);
    }, { sessionId: 'synthetic-session', accountId: identity.accountId, credentialRevision: 7, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null });
  };
  const appAdmission: RequestHandler = (_req, res, next) => {
    observed.appAdmission++;
    if (!flags.appAllowed) return res.status(403).json({ code: 'APP_PERMISSION_DENIED' });next();
  };
  legacy.get('/api/apps/stueberlapp/unchanged', (_req, res) => { observed.legacyBusiness++;res.json({ oldApp: true }); });
  surface.use(legacy);
  const stage = createStagedNativeModuleRuntime(surface, 'app.stueberlapp', legacy, hostAdmission);
  return { surface, legacy, flags, observed, appAdmission, hostAdmission, stage };
}
const auth = { authorization: 'Bearer synthetic-host-session' };

test('First-Party port uses actual Nest DI and preserves admitted actor, Request-Id and async contexts without business dispatch', async () => {
  const f = fixture(), n = nativeDefinition();assert.equal(f.stage.runtime.contractVersion, NATIVE_MODULES_CONTRACT_VERSION);
  f.stage.runtime.register({ module: n.definition, admission: f.appAdmission });f.stage.activate();
  const app = await f.surface.createNestApplication();
  try {
    const response = await app.inject({ method: 'GET', url: BASE, headers: { ...auth, 'x-actor-id': 'attacker', 'request-id': 'attacker' } });
    assert.equal(response.statusCode, 200);assert.deepEqual(response.json(), { kind: 'injected-native-service', actor: 'host-verified-account', rawActor: 'host-verified-account', account: 'host-verified-account', verified: true, contextActor: 'host-verified-account', databaseContext: 'scoped-stueberl-database' });
    assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);assert.notEqual(response.headers['request-id'], 'attacker');
    assert.equal(app.get(n.BusinessService).calls, 1);assert.equal(f.observed.legacyBusiness, 0);
    assert.equal(f.observed.hostAdmission, 1);assert.equal(f.observed.appAdmission, 1);
    const old = await app.inject({ method: 'GET', url: '/api/apps/stueberlapp/unchanged' });assert.equal(old.statusCode, 200);assert.deepEqual(old.json(), { oldApp: true });
  } finally { await f.stage.dispose();await app.close(); }
});

test('native admission rejects origin, malformed or oversized JSON, missing session and revoked App permission before service work', async () => {
  const f = fixture(), n = nativeDefinition();f.stage.runtime.register({ module: n.definition, admission: f.appAdmission });f.stage.activate();
  const app = await f.surface.createNestApplication();
  try {
    const cases = [
      { payload: '{"secret":', headers: { ...auth, origin: 'https://foreign.invalid', 'content-type': 'application/json' }, status: 403 },
      { payload: '{"secret":', headers: { ...auth, 'content-type': 'application/json' }, status: 400 },
      { payload: JSON.stringify({ secret: 'x'.repeat(2048) }), headers: { ...auth, 'content-type': 'application/json' }, status: 413 },
      { payload: { quantity: 3, user: { accountId: 'attacker' } }, headers: {}, status: 401 },
    ];
    for (const c of cases) { const result = await app.inject({ method: 'POST', url: BASE, payload: c.payload, headers: c.headers });assert.equal(result.statusCode, c.status);assert.equal(result.body.includes('secret'), false); }
    f.flags.appAllowed = false;assert.equal((await app.inject({ method: 'POST', url: BASE, payload: { quantity: 3 }, headers: auth })).statusCode, 403);
    assert.equal(app.get(n.BusinessService).calls, 0);
  } finally { await f.stage.dispose();await app.close(); }
});

test('actual native Zod input and response validation remain effective and JSON cannot spoof the authorized actor', async () => {
  const f = fixture(), n = nativeDefinition();f.stage.runtime.register({ module: n.definition, admission: f.appAdmission });f.stage.activate();
  const app = await f.surface.createNestApplication();
  try {
    for (const payload of [{ quantity: -1 }, { quantity: 2, user: { accountId: 'attacker' } }, { quantity: '2' }]) {
      assert.equal((await app.inject({ method: 'POST', url: BASE, headers: auth, payload })).statusCode, 400);
    }
    assert.equal(app.get(n.BusinessService).calls, 0);
    const accepted = await app.inject({ method: 'POST', url: BASE, headers: auth, payload: { quantity: 2 } });assert.equal(accepted.statusCode, 201);assert.deepEqual(accepted.json(), { quantity: 2, actor: 'host-verified-account' });
    app.get(n.BusinessService).badResponse = true;
    const rejected = await app.inject({ method: 'POST', url: BASE, headers: auth, payload: { quantity: 2 } });assert.equal(rejected.statusCode, 500);assert.equal(rejected.body.includes('invalid'), false);
  } finally { await f.stage.dispose();await app.close(); }
});

test('staged routes are unavailable until activation and revoke immediately while cleanup drains admitted native work', async () => {
  const f = fixture(), n = nativeDefinition();f.stage.runtime.register({ module: n.definition, admission: f.appAdmission });
  const app = await f.surface.createNestApplication();
  try {
    assert.equal((await app.inject({ method: 'GET', url: BASE, headers: auth })).statusCode, 503);
    f.stage.activate();const service = app.get(n.BusinessService);
    const active = app.inject({ method: 'GET', url: BASE + '/slow', headers: auth });await service.started;
    let drained = false;const cleanup = f.stage.dispose().then(() => { drained = true; });
    assert.equal((await app.inject({ method: 'GET', url: BASE, headers: auth })).statusCode, 503);assert.equal(drained, false);
    service.release();assert.equal((await active).statusCode, 200);await cleanup;assert.equal(drained, true);
    assert.equal((await app.inject({ method: 'GET', url: BASE, headers: auth })).statusCode, 503);
    assert.throws(() => f.stage.activate(), /MODULE_NATIVE_INACTIVE/);
  } finally { await f.stage.dispose();await app.close(); }
});

test('failed or cancelled registration removes unpublished Nest contributions before startup', async () => {
  const f = fixture(), n = nativeDefinition();f.stage.runtime.register({ module: n.definition, admission: f.appAdmission });
  assert.equal(f.surface.locals.nativeModules.length, 1);await f.stage.dispose();assert.equal(f.surface.locals.nativeModules.length, 0);
  const app = await f.surface.createNestApplication();
  try { assert.equal((await app.inject({ method: 'GET', url: BASE, headers: auth })).statusCode, 404);assert.equal((await app.inject({ method: 'GET', url: '/api/apps/stueberlapp/unchanged' })).statusCode, 200); }
  finally { await app.close(); }
});

test('cancelled startup can register the same Nest module again without stale lifecycle guards', async () => {
  const f = fixture(), n = nativeDefinition();
  f.stage.runtime.register({ module: n.definition, admission: f.appAdmission });await f.stage.dispose();
  const retry = createStagedNativeModuleRuntime(f.surface, 'app.stueberlapp', f.legacy, f.hostAdmission);
  retry.runtime.register({ module: n.definition, admission: f.appAdmission });retry.activate();
  const app = await f.surface.createNestApplication();
  try {
    const response = await app.inject({ method: 'GET', url: BASE, headers: auth });
    assert.equal(response.statusCode, 200);assert.equal(response.json().actor, 'host-verified-account');
    assert.equal(app.get(n.BusinessService).calls, 1);
    const write = await app.inject({ method: 'POST', url: BASE, headers: auth, payload: { quantity: 2 } });
    assert.equal(write.statusCode, 201);assert.deepEqual(write.json(), { quantity: 2, actor: 'host-verified-account' });
    app.get(n.BusinessService).badResponse = true;
    assert.equal((await app.inject({ method: 'POST', url: BASE, headers: auth, payload: { quantity: 2 } })).statusCode, 500);
  } finally { await retry.dispose();await app.close(); }
});

test('scope, duplicate paths and global Nest overrides are rejected before publishing controllers', async () => {
  const f = fixture();
  assert.throws(() => f.stage.runtime.register({ module: nativeDefinition('/api/system/identities').definition, admission: f.appAdmission }), /MODULE_NATIVE_ROUTE_SCOPE_INVALID/);
  assert.throws(() => f.stage.runtime.register({ module: { ...nativeDefinition().definition, global: true }, admission: f.appAdmission }), /MODULE_NATIVE_GLOBAL_SCOPE_FORBIDDEN/);
  assert.throws(() => f.stage.runtime.register({ module: { ...nativeDefinition().definition, providers: [{ provide: APP_GUARD, useValue: { canActivate: () => true } }] }, admission: f.appAdmission }), /MODULE_NATIVE_GLOBAL_SCOPE_FORBIDDEN/);
  f.stage.runtime.register({ module: nativeDefinition().definition, admission: f.appAdmission });
  assert.throws(() => f.stage.runtime.register({ module: nativeDefinition().definition, admission: f.appAdmission }), /MODULE_NATIVE_ROUTE_CONFLICT/);
  assert.equal(f.surface.locals.nativeModules.length, 1);await f.stage.dispose();
  const duplicate = fixture();duplicate.legacy.get(BASE, (_req, res) => res.json({ legacy: true }));
  assert.throws(() => duplicate.stage.runtime.register({ module: nativeDefinition().definition, admission: duplicate.appAdmission }), /MODULE_NATIVE_ROUTE_CONFLICT/);await duplicate.stage.dispose();
});

test('new controller registration after Host initialization requires restart and never creates another listener', async () => {
  const f = fixture(), app = await f.surface.createNestApplication();
  try {
    const late = createStagedNativeModuleRuntime(f.surface, 'app.stueberlapp', f.legacy, f.hostAdmission);
    assert.throws(() => late.runtime.register({ module: nativeDefinition().definition, admission: f.appAdmission }), /MODULE_NATIVE_RESTART_REQUIRED/);
    assert.equal(f.surface.locals.nativeModules.length, 0);assert.equal(app.getHttpServer().listening, false);
    assert.equal((await app.inject({ method: 'GET', url: '/api/apps/stueberlapp/unchanged' })).statusCode, 200);await late.dispose();
  } finally { await f.stage.dispose();await app.close(); }
  assert.throws(() => createStagedNativeModuleRuntime(http(), 'app.stueberlapp', http.Router(), f.hostAdmission), /MODULE_NATIVE_HOST_UNAVAILABLE/);
});

test('async App admission failure follows the shared error path and never reaches the native business service', async () => {
  const f = fixture(), n = nativeDefinition();
  f.stage.runtime.register({ module: n.definition, admission: async () => { throw Object.assign(Error('denied'), { code: 'APP_ADMISSION_FAILED', statusCode: 403 }); } });f.stage.activate();
  const app = await f.surface.createNestApplication();
  try { const result = await app.inject({ method: 'GET', url: BASE, headers: auth });assert.equal(result.statusCode, 403);assert.equal(result.json().code, 'APP_ADMISSION_FAILED');assert.equal(app.get(n.BusinessService).calls, 0); }
  finally { await f.stage.dispose();await app.close(); }
});
