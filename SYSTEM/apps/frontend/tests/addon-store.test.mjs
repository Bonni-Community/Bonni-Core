import test from 'node:test';
import assert from 'node:assert/strict';
import { distributionPackageIdentity, distributionInstallRequest } from '../src/platform/control-center/store/distributionPackage.js';

const selection = { version: '0.0.1', filename: 'Bonni-Docker-Addon-0.0.1.zip', sha256: 'a'.repeat(64),
  moduleKind: 'addon', addonId: 'DOCKER', moduleKey: 'addon.docker' };

test('signed addon selection keeps its addon identity in both Store filtering and install request', () => {
  assert.deepEqual(distributionPackageIdentity(selection), { kind: 'addon', id: 'DOCKER', key: 'addon.docker' });
  assert.deepEqual(distributionInstallRequest(selection, 'offline', false), {
    source: 'offline', acceptDevRisk: false, moduleKind: 'addon', addonId: 'DOCKER',
    version: selection.version, filename: selection.filename, sha256: selection.sha256,
  });
  assert.equal(Object.hasOwn(distributionInstallRequest(selection, 'online', false), 'appId'), false);
});

test('legacy App installation body remains unchanged and cannot become an addon through its filename', () => {
  const app = { appId: 'STUEBERLAPP', version: '0.2.2', filename: selection.filename, sha256: 'b'.repeat(64) };
  assert.deepEqual(distributionPackageIdentity(app), { kind: 'app', id: 'STUEBERLAPP', key: 'app.stueberlapp' });
  assert.deepEqual(distributionInstallRequest(app, 'online', true), {
    source: 'online', acceptDevRisk: true, appId: app.appId, version: app.version, filename: app.filename, sha256: app.sha256,
  });
});

test('missing, conflicting and unsupported package identities are rejected before an install request', () => {
  for (const item of [null, {}, { ...selection, appId: 'DOCKER' }, { ...selection, addonId: '../DOCKER' },
    { ...selection, moduleKey: 'app.docker' }, { ...selection, moduleKey: 'addon.other' },
    { ...selection, moduleKind: 'plugin' }, { appId: 'DOCKER', addonId: 'DOCKER' }]) {
    assert.equal(distributionPackageIdentity(item), null);
    assert.throws(() => distributionInstallRequest(item, 'offline', false));
  }
  assert.throws(() => distributionInstallRequest(selection, 'untrusted-source', false));
});
