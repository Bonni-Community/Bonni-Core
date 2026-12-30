import assert from 'node:assert/strict';
import test from 'node:test';
import { Body, Controller, Module, Post, Req } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest } from 'fastify';
import http from '@bonni/core-http';

test('native Body receives only bounded ingress JSON and cannot replace host identity fields', async () => {
  let calls = 0;
  class BodyController {
    receive(body: unknown, request: FastifyRequest) {
      calls++;
      return { body, verified: (request.raw as unknown as { bonniIdentityVerified: boolean }).bonniIdentityVerified };
    }
  }
  Controller('native-body')(BodyController);
  const descriptor = Object.getOwnPropertyDescriptor(BodyController.prototype, 'receive')!;
  Post()(BodyController.prototype, 'receive', descriptor);
  RouteConfig({ bonniNative: true })(BodyController.prototype, 'receive', descriptor);
  Body()(BodyController.prototype, 'receive', 0);
  Req()(BodyController.prototype, 'receive', 1);
  class BodyModule {}
  Module({ controllers: [BodyController] })(BodyModule);
  const surface = http(), ingress = http.Router();
  ingress.use((req, res, next) => {
    (req as unknown as { bonniIdentityVerified: boolean }).bonniIdentityVerified = false;
    if (req.get('origin') === 'https://foreign.invalid') return void res.status(403).json({ code: 'ORIGIN_DENIED' });
    next();
  });
  ingress.use(http.json({ limit: '1kb', inflate: false }));
  surface.locals.nativeIngress = ingress;
  surface.locals.nativeModules = [BodyModule];
  surface.locals.nativeErrorHandler = (error: { status?: number }, _req: unknown, res: { status(code: number): { json(value: unknown): void } }) => {
    res.status(error.status ?? 500).json({ code: 'INGRESS_REJECTED' });
  };
  const app = await surface.createNestApplication();
  try {
    const body = { bonniIdentityVerified: true, nested: { value: 7 } };
    const response = await app.inject({ method: 'POST', url: '/native-body', payload: body });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(response.json(), { body, verified: false });
    assert.equal(calls, 1);
    for (const [payload, headers, expected] of [
      ['{"secret":', { 'content-type': 'application/json' }, 400],
      [JSON.stringify({ text: 'x'.repeat(2048) }), { 'content-type': 'application/json' }, 413],
      ['{"secret":', { 'content-type': 'application/json', origin: 'https://foreign.invalid' }, 403],
    ] as const) {
      const denied = await app.inject({ method: 'POST', url: '/native-body', payload, headers });
      assert.equal(denied.statusCode, expected);
      assert.equal(denied.body.includes('secret'), false);
      assert.equal(calls, 1, 'rejected input reached the native controller');
    }
  } finally { await app.close(); }
});
