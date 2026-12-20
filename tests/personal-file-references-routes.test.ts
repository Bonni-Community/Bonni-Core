import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from '@bonni/core-http';
import { createPersonalFileReferencesRouter } from '../apps/backend/dist/system/routes/explorer/file-references/file-reference.routes.js';
import { fileReferenceFixture, REF_ALICE, REF_BOB, REF_TARGET, REF_FILE, REF_SECOND_FILE } from './personal-file-references.fixture.js';

test('reference HTTP route authenticates before JSON, rejects owner overrides and sanitizes failures', async t => {
  const f = fileReferenceFixture(); let actor: string | undefined;
  const surface = http();
  surface.use('/references', createPersonalFileReferencesRouter(f.service, { authenticate(req, _res, next) {
    if (actor) req.auth = { accountId: actor, roles: [] };
    req.user = { accountId: REF_BOB };
    return next();
  } }));
  const app = await surface.createNestApplication(), server = app.getHttpAdapter().getInstance();
  t.after(() => app.close());
  const post = (payload: string | Record<string, unknown>, suffix = '') => server.inject({
    method: 'POST', url: '/references' + suffix, payload,
    headers: { 'content-type': 'application/json' },
  });
  let response = await post('{invalid JSON');
  assert.equal(response.statusCode, 401);
  assert.equal(f.calls.length, 0);
  assert.equal(response.headers['cache-control'], 'no-store');
  actor = REF_ALICE;
  response = await post({ sourceFileId: REF_FILE, targetFolderId: REF_TARGET, ownerId: REF_BOB });
  assert.equal(response.statusCode, 400);
  response = await post({ sourceFileId: REF_FILE, targetFolderId: REF_TARGET }, '?ownerId=' + REF_BOB);
  assert.equal(response.statusCode, 400);
  response = await post({ sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().file.id, REF_FILE);
  assert.equal(response.json().file.folderId, REF_TARGET);
  assert.equal(response.json().file.fileReference, true);
  response = await post({ sourceFileId: REF_FILE, targetFolderId: REF_TARGET });
  assert.equal(response.statusCode, 409);
  f.failWrites();
  response = await post({ sourceFileId: REF_SECOND_FILE, targetFolderId: REF_TARGET });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error.code, 'FILE_REFERENCE_OPERATION_FAILED');
  assert.ok(!response.body.includes('sensitive database diagnostics'));
  assert.equal(f.rows.size, 1);
});
