import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {reviewedCoreProfile} from '../apps/backend/dist/platform/module-manager/compatibility/core-module-api.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@127.0.0.1:1/test';
process.env.MASTER_KEY ??= randomBytes(32).toString('hex');
const {planCoreUpgrade} = await import('../apps/backend/dist/platform/module-manager/compatibility/index.js');
const previous = JSON.parse(await readFile(new URL('./fixtures/core-api-preservation/modules-dev64.json', import.meta.url), 'utf8'));
const stueberl42 = JSON.parse(await readFile(new URL('./fixtures/core-api-preservation/stueberl-dev42.json', import.meta.url), 'utf8'));

test('stable Core preserves the unchanged Stüberl DEV42 consumer with its original requirements', () => {
  const modules = previous.map((entry: {key: string}) => entry.key === 'app.stueberlapp' ? stueberl42 : entry);
  const rows = modules.map((m: {key: string, kind: string, name: string, version: string}) => ({key: m.key, kind: m.kind, name: m.name, label: m.name, version: m.version,
    status: 'enabled', installed: true, enabled: true, manifestJson: structuredClone(m)}));
  const original = JSON.stringify({modules, rows});
  const check = planCoreUpgrade('0.1.24', rows, modules);
  assert.equal(check.ok, true, JSON.stringify(check.incompatible));
  assert.ok(check.modules.every((m: {state: string}) => m.state === 'unchanged'));
  assert.equal(JSON.stringify({modules, rows}), original);
});

test('reviewed stable profiles do not authorize unknown releases or changed consumers', () => {
  for (const original of [previous.find((m: {key: string}) => m.key === 'app.stueberlapp'), stueberl42,
    previous.find((m: {key: string}) => m.key === 'app.worksapp'), previous.find((m: {key: string}) => m.key === 'app.ressortapp')]) {
    const min = original.compatibility.minimumCoreVersion, max = original.compatibility.maximumCoreVersion;
    assert.ok(reviewedCoreProfile(original, '0.1.24', min, max));
    assert.equal(reviewedCoreProfile(original, '0.1.25', min, max), null);
    for (const changed of [{...original, version: '9.0.0'}, {...original, dependsOn: []},
      {...original, permissions: {provides: ['unreviewed']}}, {...original, metadata: {...original.metadata, coreLine: 'main'}}]) {
      assert.equal(reviewedCoreProfile(changed, '0.1.24', min, max), null);
    }
    assert.equal(reviewedCoreProfile(original, '0.1.24', min, '99.0.0'), null);
  }
});
