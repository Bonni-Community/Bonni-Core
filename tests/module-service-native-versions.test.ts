import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createModuleServicesRegistry, getVerifiedModuleServiceCall,
  type VerifiedModuleServiceCall,
} from '../apps/backend/dist/core/module-services/module-services-runtime.js';
import { runWithVerifiedRequestIdentity } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

test('parallel contracts retain the actual native identity, selected any-of grant and input binding', async () => {
  const registry = createModuleServicesRegistry();
  const providerKey = 'addon.test', callerKey = 'app.consumer';
  const versions = ['example.receipt/v1', 'example.receipt/v2'];
  const provides = versions.map(version => ({ id: 'receipt', version, operations: ['read'] }));
  const provider = registry.stage(providerKey, {
    key: providerKey, dependsOn: ['core.module-services'], metadata: { moduleServices: { provides } },
  });
  const received: VerifiedModuleServiceCall[] = [];
  for (const version of versions) provider.runtime.register('receipt', {
    version,
    async invoke(operation, input, context) {
      const binding = getVerifiedModuleServiceCall(context);
      assert.ok(binding);
      assert.equal(binding.providerModule, providerKey);
      assert.equal(binding.sourceModule, callerKey);
      assert.equal(binding.id, 'receipt');
      assert.equal(binding.version, version);
      assert.equal(binding.operation, operation);
      assert.equal(binding.kind, 'user');
      assert.equal(binding.identity?.accountId, 'alice');
      assert.equal(binding.permission, 'secondary.read');
      assert.equal(binding.inputDigest, createHash('sha256').update(JSON.stringify(input)).digest('hex'));
      assert.equal(binding.assertActive, context.assertActive);
      assert.ok(Object.isFrozen(binding));
      context.assertActive();
      received.push(binding);
      return { version, input };
    },
  });
  provider.activate();
  const caller = registry.stage(callerKey, {
    key: callerKey, dependsOn: ['core.module-services'],
    permissions: { requires: ['primary.read', 'secondary.read'] },
    metadata: { moduleServices: { consumes: provides.map(offer => ({
      ...offer, provider: providerKey, permission: 'primary.read', permissionAnyOf: ['primary.read', 'secondary.read'],
    })) } },
  });
  caller.activate();
  try {
    await runWithVerifiedRequestIdentity({
      accountId: 'alice', personId: 'person-a', loginName: 'alice', type: 'MEMBER', memberId: null,
      roles: [], permissions: ['secondary.read'], allowedApps: [], credentialRevision: 1,
    }, async () => {
      for (const version of versions) assert.deepEqual(
        await caller.runtime.invoke(providerKey, 'receipt', version, 'read', { amount: 125 }),
        { version, input: { amount: 125 } },
      );
    });
    assert.equal(received.length, 2);
    provider.dispose();
    for (const binding of received) assert.throws(binding.assertActive, { code: 'MODULE_SERVICE_CALL_CANCELLED', statusCode: 503 });
  } finally {
    provider.dispose();
    caller.dispose();
  }
});
