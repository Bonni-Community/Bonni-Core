import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from '@bonni/core-http';
import { emergencyReadOnlyMethodGuard, isEmergencyRepairRequest } from '../apps/backend/scripts/runtime/emergency-read-only-guard.mjs';

function check(method: string, url: string, headers = {}) {
  const request = { method, url, headers } as unknown as Request;
  let called = false, status = 200, body: unknown;
  const response = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; } } as unknown as Response;
  emergencyReadOnlyMethodGuard(request, response, () => { called = true; });
  return { called, status, body, repair: isEmergencyRepairRequest(request) };
}

test('emergency auth allows exactly the two existing login bases and approved methods', () => {
  for (const base of ['/api/auth', '/api/identity/auth']) {
    for (const operation of ['login', 'login/2fa', 'logout', 'heartbeat']) {
      assert.equal(check('POST', `${base}/${operation}`).called, true);
      assert.equal(check('POST', `${base}/${operation}`.toUpperCase() + '/?probe=1').called, true);
      assert.equal(check('PUT', `${base}/${operation}`).status, 405);
    }
    for (const operation of ['status', 'me', 'shell']) for (const method of ['GET', 'HEAD']) {
      assert.equal(check(method, `${base}/${operation}`).called, true);
    }
    for (const operation of ['login2fa', 'refresh', 'shell', 'password/change', 'identities', 'anything']) {
      assert.equal(check('POST', `${base}/${operation}`).status, 405);
    }
    for (const operation of ['login', 'refresh', 'anything', '']) {
      assert.equal(check('GET', `${base}/${operation}`).status, 405);
    }
  }
  assert.equal(check('POST', '/api/%61uth/login').status, 405);
  assert.equal(check('GET', '/api/%61uth/refresh').status, 405);
  assert.equal(check('GET', '/api/identity%2fauth/refresh').status, 405);
});

test('emergency repairs have exact methods and paths; markers cannot permit business writes', () => {
  const allowed = ['/api/system/diagnostics/test', '/api/system/system/database/ping',
    '/api/system/backup/backup-20261224T120000Z-01234567/validate',
    '/api/system/backup/backup-20261224T120000Z-01234567/restore',
    '/api/system/system/backup/backup-20261224T120000Z-01234567/restore',
    '/api/system/update-center/deployment-lifecycle/rollback'];
  for (const path of allowed) {
    assert.equal(check('POST', path).called, true);
    assert.equal(check('POST', path).repair, true);
    assert.equal(check('DELETE', path).status, 405);
  }
  for (const path of ['/api/app/stueberl/orders', '/api/system/system/database',
    '/api/system/system/database/routing', '/api/system/system/database/full-sync',
    '/api/system/system/database/json-emergency/replay', '/api/system/system/notlauf/end',
    '/api/system/update-center/install', '/api/system/update-center/deployment-lifecycle/finalize',
    '/api/system/backup/file', '/api/system/backup/x/restore/extra', '/api/system/backup/x/validate/extra',
    '/api/system/backup/%78/restore', '/api/system/backup/../restore',
    '/api/system/backup/%78/validate', '/api/system/backup/../validate',
    '/api/system//diagnostics/test', '/api/system/user/identities']) {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      const result = check(method, path, { 'x-emergency-admin': 'true', 'x-bonni-recovery': 'admin' });
      assert.equal(result.called, false, `${method} ${path}`);
      assert.equal(result.status, 405);
      assert.deepEqual(result.body && (result.body as { error: string }).error, 'EMERGENCY_BACKEND_READ_ONLY');
    }
  }
});

test('existing read interfaces, assets and CORS remain available without authorizing writes', () => {
  for (const path of ['/api/system/monitoring', '/api/system/update-center', '/api/system/system/database',
    '/api/system/diagnostics/logs', '/api/health', '/api/runtime/ready', '/api/system/user/identities',
    '/system', '/assets/frontend.js', '/branding/logo.png']) for (const method of ['GET', 'HEAD']) {
    assert.equal(check(method, path).called, true, `${method} ${path}`);
  }
  assert.equal(check('OPTIONS', '/api/auth/login').called, true);
  assert.equal(check('OPTIONS', '/api/unknown').called, true);
});
