import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {canonical, inventory, parseAppTrust, verifyAddon} from '../scripts/apps/app-package.mjs';

const addonDomain = 'BONNI-STANDALONE-ADDON/v1\n';

async function hubFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bonni-hub-signature-fixture-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  // These identities exist only in this test process. No production trust or
  // private key file is read, written, enrolled, or changed.
  const signing = {
    RELEASE: {keyId: 'fixture-hub-release', pair: generateKeyPairSync('ed25519')},
    'ADDON:HUB': {keyId: 'fixture-hub-addon', pair: generateKeyPairSync('ed25519')},
    'APP:HUB': {keyId: 'fixture-hub-app', pair: generateKeyPairSync('ed25519')},
  };
  const trustedKeys = parseAppTrust({
    schema: 'bonni.app-install-trust/v1',
    keys: Object.entries(signing).map(([scope, item]) => ({
      keyId: item.keyId,
      scopes: [scope],
      publicKey: item.pair.publicKey.export({type: 'spki', format: 'pem'}),
    })),
  });
  async function pack({scope = 'ADDON:HUB', domain = addonDomain, sequence = 4} = {}) {
    const directory = path.join(root, randomUUID());
    const payload = path.join(directory, 'PAYLOAD', 'ADDON', 'hub');
    await fs.mkdir(payload, {recursive: true});
    await fs.writeFile(path.join(payload, 'package.json'), JSON.stringify({name: '@bonni/fixture-hub', version: '0.0.1'}));
    await fs.writeFile(path.join(payload, 'module.manifest.json'), JSON.stringify({
      key: 'addon.hub', kind: 'addon', name: 'Hub fixture', version: '0.0.1',
      metadata: {database: {mode: 'scoped-v1', domain: 'hub',
        delegates: ['product', 'productComponent', 'stockItem', 'mutation', 'treeRecord', 'inventoryRecord']}},
    }));
    await fs.writeFile(path.join(payload, 'entry.mjs'), 'export const fixture = "not-production";\n');
    const tree = await inventory(payload);
    const signed = {
      schema: 'bonni.standalone-addon/v1', addonId: 'HUB', directory: 'hub',
      version: '0.0.1', channel: 'stable', minimumCoreVersion: '0.1.24',
      releaseSequence: sequence, createdAt: '2026-12-21T00:00:00.000Z',
      releaseNotes: 'Ephemeral Hub verifier fixture; not a production release.',
      files: tree.files, treeSha256: tree.treeSha256,
    };
    const envelope = {signed, signatures: ['RELEASE', scope].map(role => ({
      keyId: signing[role].keyId,
      scope: role,
      signature: sign(null, Buffer.from(domain + canonical(signed)), signing[role].pair.privateKey).toString('base64'),
    }))};
    const envelopeFile = path.join(directory, 'ADDON-RELEASE.json');
    await fs.writeFile(envelopeFile, JSON.stringify(envelope));
    return {directory, payload, envelope, envelopeFile,
      verify: (options = {}) => verifyAddon({root: directory, trustedKeys, coreVersion: '0.1.24', ...options})};
  }
  return {pack, trustedKeys};
}

test('Hub uses the existing separate addon envelope and both enrolled scopes', async t => {
  const fixture = await hubFixture(t);
  const pkg = await fixture.pack();
  const checked = await pkg.verify({lastSequence: 3});
  assert.equal(checked.moduleKind, 'addon');
  assert.equal(checked.moduleKey, 'addon.hub');
  assert.equal(checked.manifest.addonId, 'HUB');
  assert.equal(checked.manifest.appId, undefined);
  assert.equal(checked.appRoot, pkg.payload);
  assert.equal(checked.manifest.files.length, 3);
});

test('a valid APP:HUB signature cannot authorize an addon.hub package', async t => {
  const fixture = await hubFixture(t);
  const pkg = await fixture.pack({scope: 'APP:HUB'});
  await assert.rejects(pkg.verify(), {code: 'APP_SIGNATURE_INVALID'});
});

test('Hub signatures use the addon signing domain', async t => {
  const fixture = await hubFixture(t);
  const pkg = await fixture.pack({domain: 'BONNI-STANDALONE-APP/v1\n'});
  await assert.rejects(pkg.verify(), {code: 'APP_SIGNATURE_INVALID'});
});

test('Hub cannot install through an untrusted addon signing identity', async t => {
  const fixture = await hubFixture(t);
  const pkg = await fixture.pack();
  const withoutHubTrust = new Map([...fixture.trustedKeys].filter(([keyId]) => keyId !== 'fixture-hub-addon'));
  await assert.rejects(pkg.verify({trustedKeys: withoutHubTrust}), {code: 'APP_SIGNATURE_INVALID'});
});

test('Hub cannot replay an already accepted release sequence', async t => {
  const fixture = await hubFixture(t);
  const pkg = await fixture.pack({sequence: 4});
  await assert.rejects(pkg.verify({lastSequence: 4}), {code: 'APP_RELEASE_REPLAY'});
  await assert.rejects(pkg.verify({lastSequence: 5}), {code: 'APP_RELEASE_REPLAY'});
});

test('Hub payload changes after signing are refused', async t => {
  const fixture = await hubFixture(t);
  const pkg = await fixture.pack();
  await fs.appendFile(path.join(pkg.payload, 'entry.mjs'), '// changed after signing\n');
  await assert.rejects(pkg.verify(), {code: 'APP_PAYLOAD_CHANGED'});
});
