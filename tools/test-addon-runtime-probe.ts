import assert from 'node:assert/strict';
import test from 'node:test';
import { ADDON_RUNTIME_PROBE_CHECKS, runAddonRuntimeProbe } from '../apps/backend/src/platform/module-manager/external-runtime/runtime-probe.ts';

test('real runtime acceptance passes every synthetic production probe, including native Prisma image retention', { timeout: 30_000 }, async () => {
  const result = await runAddonRuntimeProbe();
  assert.equal(result.schema, 'bonni.addon-runtime-probe/v1');
  assert.deepEqual(Object.keys(result.checks), [...ADDON_RUNTIME_PROBE_CHECKS]);
  assert.equal(ADDON_RUNTIME_PROBE_CHECKS.length, 17);
  assert.deepEqual(result.failedChecks, [], JSON.stringify(result));
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.ok(Object.values(result.checks).every(value => value === true));
});
test('invalid opt-in refuses startup and output never reflects an arbitrary environment value', async () => {
  const previous = process.env.BONNI_ADDON_DOCKER_PROFILE;
  const synthetic = 'SYNTHETIC_PROFILE_MUST_NEVER_BE_REFLECTED';
  try {
    process.env.BONNI_ADDON_DOCKER_PROFILE = synthetic;
    const result = await runAddonRuntimeProbe();
    assert.equal(result.ready, false); assert.equal(result.profile, 'invalid');
    assert.equal(result.checks.parentPolicy, false); assert.equal(result.checks.hostBootstrap, false);
    assert.equal(result.checks.cleanup, true); assert.ok(result.failedChecks.includes('parentPolicy'));
    assert.equal(JSON.stringify(result).includes(synthetic), false);
  } finally { if (previous === undefined) delete process.env.BONNI_ADDON_DOCKER_PROFILE; else process.env.BONNI_ADDON_DOCKER_PROFILE = previous; }
});
