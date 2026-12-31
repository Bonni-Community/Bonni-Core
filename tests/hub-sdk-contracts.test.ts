import assert from 'node:assert/strict';
import test from 'node:test';
import { createHubPortClient, createHubOpenApiDocument, createOpenApiDocument, HUB_CONTRACTS_PACKAGE_VERSION,
  HUB_PRODUCTS_VERSION, HUB_TREE_VERSION, HUB_INVENTORY_VERSION, hubPortContracts } from '@bonni/sdk';

test('shared SDK exposes the versioned Hub polyrepo contract inventory', () => {
  assert.equal(HUB_CONTRACTS_PACKAGE_VERSION, '0.1.0');
  assert.deepEqual(Object.values(hubPortContracts).map(port => port.contractVersion), [HUB_PRODUCTS_VERSION, HUB_TREE_VERSION, HUB_INVENTORY_VERSION]);
  assert.deepEqual(Object.values(hubPortContracts).map(port => Object.keys(port.operations).length), [16, 2, 7]);
});
test('Core OpenAPI includes canonical Hub port components without advertising new HTTP endpoints', () => {
  const hub = createHubOpenApiDocument(), core = createOpenApiDocument('synthetic-core');
  assert.deepEqual(hub.paths, {});
  assert.deepEqual(core['x-bonni-module-ports'], hub['x-bonni-module-ports']);
  assert.deepEqual(core.components.schemas, hub.components.schemas);
  assert.equal(Object.keys(core.paths).some(path => /\/hub(?:\/|$)/u.test(path)), false);
});
test('shared SDK keeps an injected read-only product capability a read-only subset', async () => {
  let calls = 0;
  const granted = { contractVersion: HUB_PRODUCTS_VERSION, async list(input: unknown) { calls++; assert.deepEqual(input, {}); return { items: [], nextCursor: null }; } };
  const client = createHubPortClient({ products: granted });
  assert.deepEqual(await client.products.list({}), { items: [], nextCursor: null });
  assert.equal(calls, 1);
  for (const method of ['create', 'update', 'restore', 'archive', 'subscribe']) assert.equal(method in client.products, false);
  const noWriteMethod: 'create' extends keyof typeof client.products ? false : true = true;
  assert.equal(noWriteMethod, true);
});
