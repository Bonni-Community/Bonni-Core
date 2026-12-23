import assert from 'node:assert/strict';
import test from 'node:test';
import { coreInfoSchema, createOpenApiDocument, pdfJobSchema } from '@bonni/core-contracts';
import { createBonniClient } from '../packages/sdk/dist/index.js';

test('SDK rejects invalid query before any network request', async () => {
  let calls = 0;
  const client = createBonniClient('https://example.test', async () => { calls++; throw Error('unexpected'); });
  await assert.rejects(client.capabilities({ state: 'invalid' as never }));
  assert.equal(calls, 0);
});
test('SDK rejects invalid server responses', async () => {
  const client = createBonniClient('https://example.test', async () => new Response(JSON.stringify({ framework: 'Express' })));
  await assert.rejects(client.coreInfo());
});
test('OpenAPI is derived from the runtime contract, not maintained separately', () => {
  const spec = createOpenApiDocument('test');
  const operation = (spec.paths['/api/core'] as any).get;
  assert.equal(operation.operationId, 'coreInfo');
  assert.equal(operation.responses['200'].content['application/json'].schema.properties.framework.enum[0], 'NestJS');
  assert.equal(coreInfoSchema.safeParse({}).success, false);
});
test('background contracts accept references, reject injected paths and unknown fields', () => {
  assert.equal(pdfJobSchema.safeParse({ documentId: 'd1', sourceVersion: '1', operation: 'pdf' }).success, true);
  assert.equal(pdfJobSchema.safeParse({ documentId: 'd1', sourceVersion: '1', operation: 'pdf', path: '/etc/passwd' }).success, false);
});
