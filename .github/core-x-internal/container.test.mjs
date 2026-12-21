import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// The public, already pinned verifier from the x branch. No signing material.
const trust = "/**\n * Publisher trust is compiled into the verifier. These public RELEASE keys are\n * copied deliberately from apps/APP-INSTALL-TRUST.json; that mutable file is\n * covered by the signed inventory, never used to enroll a key at startup.\n * A publisher-key rotation therefore requires a release of this verifier.\n */\nexport const CORE_INTEGRITY_TRUSTED_KEYS: Readonly<Record<string, string>> = Object.freeze({\n  'bonni-release-set-01': '-----BEGIN PUBLIC KEY-----\\nMCowBQYDK2VwAyEAyulAGehQth9XnZxIwsRvwxKpJ388y9Yq16sz6kN4m6Q=\\n-----END PUBLIC KEY-----\\n',\n});\n";
const adapter = 'apps/backend/scripts/deployment/core-x-container';
const pin = 'apps/backend/src/system/integrity/core-integrity-trust.ts';
const prepare = root => execFileSync(process.execPath, [
  fileURLToPath(new URL('./prepare-context.mjs', import.meta.url)), root,
], { stdio: 'pipe' });

async function fixture(t, version) {
  const root = await mkdtemp(join(tmpdir(), 'bonni-x-container-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await mkdir(join(root, 'apps/backend/src/system/integrity'), { recursive: true });
  await mkdir(join(root, 'apps/backend/scripts/deployment'), { recursive: true });
  await writeFile(join(root, pin), trust);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@bonni/core-x', version }));
  return root;
}

test('adapter pins trust and refuses to overwrite an existing DEV container', async t => {
  const root = await fixture(t, '0.1.22-x-DEV64');
  await writeFile(join(root, pin), trust + ' ');
  assert.throws(() => prepare(root), /CORE_TRUST_CHANGED/);
  await writeFile(join(root, pin), trust);
  prepare(root);
  for (const script of ['entrypoint.mjs', 'health.mjs']) {
    assert.deepEqual(await readFile(join(root, adapter, script)), await readFile(new URL(script, import.meta.url)));
  }
  assert.throws(() => prepare(root), /UNEXPECTED_CONTAINER_ADAPTER/);
});

test('stock release keeps its installer but cannot silently omit detached app schemas', async t => {
  const root = await fixture(t, '0.1.23');
  await mkdir(join(root, adapter));
  for (const script of ['entrypoint.mjs', 'health.mjs']) {
    await writeFile(join(root, adapter, script), 'original');
  }
  prepare(root);
  assert.equal(await readFile(join(root, adapter, 'entrypoint.mjs'), 'utf8'), 'original');
  await mkdir(join(root, 'modules/app'));
  assert.throws(() => prepare(root), /CORE_0_1_23_REQUIRES_STANDALONE_BUILD/);
});
