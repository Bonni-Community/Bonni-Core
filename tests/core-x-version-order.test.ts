import test from 'node:test';
import assert from 'node:assert/strict';
import {compareBonniReleaseVersion, compareStrictSemVer} from '../apps/backend/dist/system/update-release/semver.js';
import {compareModuleVersions, validateCoreVersionCompatibility} from '../apps/backend/dist/platform/module-manager/compatibility/module-version.js';

const runner = await import(new URL('../apps/backend/dist/system/update-runner/contract.mjs', import.meta.url).href);

test('Core updates, the standalone runner and module bounds agree on x development order', () => {
  const cases = [
    ['0.1.22-x-DEV9', '0.1.22-x-DEV62', -1],
    ['0.1.22-x-DEV100+a', '0.1.22-x-DEV99+b', 1],
    ['0.1.22-x-dev.100', '0.1.22-X-DEV99', 1],
    ['0.1.22-x-DEV63', '0.1.22-x-DEV.63', 0],
    ['0.1.22-x-DEV63+a', '0.1.22-x-dev.63+b', -1],
    ['0.1.22-x-DEV9007199254740993', '0.1.22-x-DEV.9007199254740992', 1],
    ['0.1.23-x-DEV1', '0.1.22-x-DEV999', 1],
    ['0.1.22-x-DEV100', '0.1.22', -1],
    ['0.1.22-x-DEV100.rc', '0.1.22-x-DEV99.rc', -1],
    ['0.1.22+a-DEV.9', '0.1.22+a-DEV.10', -1],
  ] as const;
  for (const compare of [compareBonniReleaseVersion, runner.compareBonniReleaseVersion, compareModuleVersions]) {
    for (const [a, b, order] of cases) {
      assert.equal(compare(a, b), order, a + ' vs ' + b);
      assert.equal(compare(b, a), order === 0 ? 0 : -order);
    }
    assert.throws(() => compare('0.1.22-x-DEV.01', '0.1.22-x-DEV9'));
  }
  const lower = '0.1.22-x-DEV99', upper = '0.1.22-x-DEV.100';
  assert.ok(validateCoreVersionCompatibility({minimumCoreVersion: lower, maximumCoreVersion: upper}).ok);
  assert.equal(validateCoreVersionCompatibility({minimumCoreVersion: upper, maximumCoreVersion: lower}).ok, false);
});

test('strict SemVer precedence and Bonni build validation remain distinct', () => {
  for (const strict of [compareStrictSemVer, runner.compareStrictSemVer]) {
    assert.equal(strict('0.1.22-x-DEV100', '0.1.22-x-DEV99'), -1);
    assert.equal(strict('0.1.22+a', '0.1.22+b'), 0);
  }
  for (const compare of [compareBonniReleaseVersion, runner.compareBonniReleaseVersion]) {
    assert.throws(() => compare('0.1.22-x-DEV10+bad.1', '0.1.22-x-DEV.10'), /INVALID_BONNI_RELEASE_REVISION/);
  }
});
