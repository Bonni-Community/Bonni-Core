import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmod, copyFile, link, mkdir, readFile, symlink, truncate, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CORE_INTEGRITY_FILE,
  CORE_INTEGRITY_ROOTS,
  buildCoreIntegrityPayload,
  ownCoreRoot,
  signCoreIntegrity,
  verifyCoreIntegritySync,
} from '../apps/backend/src/system/integrity/core-integrity.ts';
import { assertCoreRuntimeBindings } from '../apps/backend/src/system/integrity/core-integrity-runtime-bindings.ts';
import {
  createIntegrityFixture,
  FIXTURE_CORE_FILE,
  FIXTURE_CORE_VERSION,
  FIXTURE_DEPENDENCY_FILE,
  FIXTURE_FRONTEND_FILE,
  FIXTURE_PRISMA_FILE,
} from './fixtures/core-integrity-fixture.ts';

function rejectsIntegrity(work: () => unknown, expectedCode?: string) {
  assert.throws(work, error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /INTEGRITY_/);
    if (expectedCode !== undefined) assert.equal((error as Error & { code?: unknown }).code, expectedCode);
    return true;
  });
}

/** Preserve canonical field order while allowing deliberately invalid schema values. */
function signUnvalidated(payload: unknown, keyId: string, privateKey: KeyObject) {
  return { payload, keyId, signature: sign(null, Buffer.from('bonni.core-integrity/v1\n' + JSON.stringify(payload)), privateKey).toString('base64') };
}

test('A complete offline reference verifies its fixed profile, version and every runtime dependency', async t => {
  const f = await createIntegrityFixture(t);
  const receipt = verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys, expectedVersion: FIXTURE_CORE_VERSION });
  assert.equal(receipt.version, FIXTURE_CORE_VERSION);
  assert.equal(receipt.keyId, f.keyId);
  assert.ok(receipt.files > CORE_INTEGRITY_ROOTS.length);
  assert.ok(receipt.bytes > 0);
  for (const relative of [FIXTURE_CORE_FILE, FIXTURE_FRONTEND_FILE, FIXTURE_DEPENDENCY_FILE, FIXTURE_PRISMA_FILE]) {
    assert.ok(f.payload.files.some(entry => entry.path === relative));
  }
  assert.ok(!JSON.stringify(f.signed).includes('PRIVATE KEY'));
  assert.deepEqual(signUnvalidated(f.payload, f.keyId, f.privateKey), f.signed,
    'malformed-metadata tests must sign the same canonical bytes as the production signer');
});

test('A same-size byte change is rejected for Core, TypeScript source, dependency, generated Prisma and served frontend code', async t => {
  for (const relative of [FIXTURE_CORE_FILE, 'apps/backend/src/fixture-runtime.js', FIXTURE_DEPENDENCY_FILE, FIXTURE_PRISMA_FILE, FIXTURE_FRONTEND_FILE]) {
    await t.test(relative, async sub => {
      const f = await createIntegrityFixture(sub), filename = join(f.root, relative);
      const original = await readFile(filename, 'utf8');
      const changed = original.replace('AAAA', 'BBBB');
      assert.equal(Buffer.byteLength(original), Buffer.byteLength(changed));
      assert.notEqual(changed, original);
      await writeFile(filename, changed);
      rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_MISMATCH');
    });
  }
});

test('A larger or smaller program file fails before any reference is updated', async t => {
  for (const changed of ['', 'export const changed = "a much longer unauthorized value";\n']) {
    await t.test(changed ? 'larger' : 'smaller', async sub => {
      const f = await createIntegrityFixture(sub), reference = await readFile(join(f.root, CORE_INTEGRITY_FILE));
      await writeFile(join(f.root, FIXTURE_CORE_FILE), changed);
      rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
      assert.deepEqual(await readFile(join(f.root, CORE_INTEGRITY_FILE)), reference);
    });
  }
});

test('Missing and additional files in protected directories are rejected', async t => {
  for (const mode of ['missing', 'additional'] as const) {
    await t.test(mode, async sub => {
      const f = await createIntegrityFixture(sub);
      if (mode === 'missing') await unlink(join(f.root, FIXTURE_CORE_FILE));
      else await f.write('apps/backend/dist/unlisted.js', 'export const unlisted = true;\n');
      rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
    });
  }
});

test('Creating a nested dependency tree after sealing is an unexpected program-code change', async t => {
  const f = await createIntegrityFixture(t);
  await f.write('apps/backend/node_modules/unlisted/index.js', 'export const unlisted = true;\n');
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('Database, settings, logs, branding and separately installed extension data remain mutable', async t => {
  const f = await createIntegrityFixture(t);
  for (const relative of ['.env', 'data/settings.json', 'storage/database.sqlite', 'logs/current.log',
    'apps/backend/system/branding/current.json', 'apps/app/local-development/frontend/index.html',
    'runtime/extensions/addons/local-development/module.manifest.json']) await f.write(relative, 'Mutable test data\n');
  await f.write('.env', 'MASTER_KEY=synthetic-test-secret-after-sealing\nDATABASE_URL=postgresql://fixture@localhost/changed_database\n');
  await f.write('data/settings.json', JSON.stringify({ 'system.branding': { name: 'Changed offline branding', primaryColor: '#123456' } }));
  assert.equal(verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }).version, FIXTURE_CORE_VERSION);
});

test('Missing, unsigned and syntactically invalid references are never accepted', async t => {
  const f = await createIntegrityFixture(t), file = join(f.root, CORE_INTEGRITY_FILE);
  await unlink(file);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  await f.writeJson(f.payload);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  await writeFile(file, '{"payload":');
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  await writeFile(file, 'null');
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('A recomputed unsigned or self-signed reference cannot authorize altered code', async t => {
  const f = await createIntegrityFixture(t);
  await writeFile(join(f.root, FIXTURE_CORE_FILE), 'export const original = "BBBB";\n');
  const changed = buildCoreIntegrityPayload(f.root);
  await f.writeJson(changed);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  const other = generateKeyPairSync('ed25519');
  await f.writeJson(signCoreIntegrity(changed, f.keyId, other.privateKey));
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('The reference cannot enroll its own public key, and private keys are refused as trust input', async t => {
  const f = await createIntegrityFixture(t);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root));
  const selfEnrolling = { ...f.signed, publicKey: f.trustedKeys[f.keyId] };
  await f.writeJson(selfEnrolling);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  await f.writeJson(f.signed);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: { [f.keyId]: f.privateKey } }));
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: { [f.keyId]: f.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() } }));
});

test('Signature bytes, signer identity and canonical base64 are checked', async t => {
  const f = await createIntegrityFixture(t);
  const otherDomain = sign(null, Buffer.from('other-product/v1\n' + JSON.stringify(f.payload)), f.privateKey).toString('base64');
  for (const changed of [
    { ...f.signed, keyId: 'unknown-release' },
    { ...f.signed, signature: Buffer.alloc(64).toString('base64') },
    { ...f.signed, signature: f.signed.signature + '\n' },
    { ...f.signed, signature: f.signed.signature.slice(0, -1) },
    { ...f.signed, signature: otherDomain },
  ]) {
    await f.writeJson(changed);
    rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  }
});

test('Duplicate JSON object keys cannot change or obscure a signed reference', async t => {
  const f = await createIntegrityFixture(t);
  const serialized = JSON.stringify(f.signed);
  const duplicatedEnvelopeKey = serialized.replace('"keyId":', '"keyId":"untrusted-first-value","keyId":');
  assert.notEqual(duplicatedEnvelopeKey, serialized);
  await writeFile(join(f.root, CORE_INTEGRITY_FILE), duplicatedEnvelopeKey);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_MANIFEST_INVALID');

  const duplicatedPayloadKey = serialized.replace('"version":', '"version":"invalid-first-value","version":');
  assert.notEqual(duplicatedPayloadKey, serialized);
  await writeFile(join(f.root, CORE_INTEGRITY_FILE), duplicatedPayloadKey);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_MANIFEST_INVALID');

  const escapedDuplicate = serialized.replace('"keyId":', '"\\u006beyId":"untrusted-first-value","keyId":');
  await writeFile(join(f.root, CORE_INTEGRITY_FILE), escapedDuplicate);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_MANIFEST_INVALID');
});

test('A freshly signed reference is still bound to the actual version, platform, architecture and Node major', async t => {
  const f = await createIntegrityFixture(t);
  const variants = [
    { ...f.payload, version: '0.1.22-x-DEV999' },
    { ...f.payload, platform: process.platform === 'win32' ? 'linux' : 'win32' },
    { ...f.payload, arch: process.arch === 'arm64' ? 'x64' : 'arm64' },
    { ...f.payload, nodeMajor: Number(process.versions.node.split('.')[0]) + 1 },
  ];
  for (const payload of variants) {
    await f.writeJson(signCoreIntegrity(payload, f.keyId, f.privateKey));
    rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
  }
  await f.writeJson(f.signed);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys, expectedVersion: '0.1.22-x-DEV46' }));
});

test('Malformed signed paths, duplicate entries and ambiguous aliases are rejected', async t => {
  const f = await createIntegrityFixture(t);
  const first = f.payload.files.find(entry => entry.type === 'file');
  assert.ok(first);
  const variants = [
    [...f.payload.files, first],
    [{ ...first, path: '../outside.js' }, ...f.payload.files.slice(1)],
    [{ ...first, path: '/absolute.js' }, ...f.payload.files.slice(1)],
    [{ ...first, path: 'apps\\backend\\dist\\outside.js' }, ...f.payload.files.slice(1)],
    [{ ...first, path: 'apps/backend/dist/control\u0000.js' }, ...f.payload.files.slice(1)],
    [...f.payload.files, { ...first, path: 'apps/backend/dist/Alias.js' },
      { ...first, path: 'apps/backend/dist/alias.js' }].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  ];
  for (const files of variants) {
    await f.writeJson(signUnvalidated({ ...f.payload, files }, f.keyId, f.privateKey));
    rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_PATH');
  }
});

test('Impossible sizes, noncanonical digests and unknown file kinds are rejected without allocating payloads', async t => {
  const f = await createIntegrityFixture(t);
  const index = f.payload.files.findIndex(entry => entry.type === 'file');
  const first = f.payload.files[index]; assert.ok(first && first.type === 'file');
  const patches = [{ size: -1 }, { size: 2 ** 53 }, { size: 256 * 1024 * 1024 + 1 },
    { sha256: 'A'.repeat(64) }, { sha256: '0'.repeat(63) }, { type: 'device' }, { ignored: true }];
  for (const patch of patches) {
    const payload = JSON.parse(JSON.stringify(f.payload)) as Record<string, unknown>;
    const files = payload.files as Record<string, unknown>[];
    files[index] = { ...first, ...patch };
    // Sign the exact serialized payload manually so schema validation cannot be replaced by signature failure.
    await f.writeJson(signUnvalidated(payload, f.keyId, f.privateKey));
    rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_MANIFEST_INVALID');
  }
});

test('Oversized metadata and program files are rejected from sparse stat data before allocation or hashing', async t => {
  const f = await createIntegrityFixture(t);
  await truncate(join(f.root, CORE_INTEGRITY_FILE), 32 * 1024 * 1024 + 1);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_LIMIT');
  await f.writeJson(f.signed);
  await truncate(join(f.root, FIXTURE_CORE_FILE), 256 * 1024 * 1024 + 1);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }), 'INTEGRITY_LIMIT');
});

test('Changing executable permissions is rejected on systems with POSIX file modes', async t => {
  if (process.platform === 'win32') { t.skip('POSIX mode comparison does not apply on Windows'); return; }
  const f = await createIntegrityFixture(t);
  await chmod(join(f.root, FIXTURE_CORE_FILE), 0o755);
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('A program file symlink or hard link cannot redirect verification outside the protected package', async t => {
  for (const mode of ['symlink', 'hardlink'] as const) {
    await t.test(mode, async sub => {
      const f = await createIntegrityFixture(sub);
      const outside = join(f.root, 'outside-unprotected.js'), target = join(f.root, FIXTURE_CORE_FILE);
      await copyFile(target, outside); await unlink(target);
      if (mode === 'symlink') await symlink(outside, target);
      else await link(outside, target);
      rejectsIntegrity(() => buildCoreIntegrityPayload(f.root));
      rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
    });
  }
});

test('Internal dependency links and the six exact workspace links are sealed, not followed', async t => {
  const f = await createIntegrityFixture(t);
  await mkdir(join(f.root, 'node_modules/.bin'), { recursive: true });
  await symlink('../runtime-library/index.js', join(f.root, 'node_modules/.bin/runtime-library'));
  await mkdir(join(f.root, 'node_modules/@bonni'), { recursive: true });
  for (const [name, target] of [
    ['core-api-x', 'apps/api'], ['core-backend-x', 'apps/backend'], ['core-frontend-x', 'apps/frontend'],
    ['core-contracts', 'packages/contracts'], ['core-http', 'packages/http'], ['sdk', 'packages/sdk'],
  ]) await symlink('../../' + target, join(f.root, 'node_modules/@bonni/' + name));
  const { payload } = await f.seal();
  assert.ok(payload.files.some(entry => entry.type === 'symlink' && entry.path === 'node_modules/.bin/runtime-library'));
  assert.equal(verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }).version, FIXTURE_CORE_VERSION);
  await unlink(join(f.root, 'node_modules/.bin/runtime-library'));
  await symlink('../../outside.js', join(f.root, 'node_modules/.bin/runtime-library'));
  await writeFile(join(f.root, 'outside.js'), 'Unprotected program');
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('Environment development flags and external-root hints cannot authorize a changed protected file', async t => {
  const f = await createIntegrityFixture(t), names = ['NODE_ENV', 'BONNI_PROJECT_ROOT', 'BONNI_PROGRAM_ROOT',
    'BONNI_DISABLE_INTEGRITY', 'BONNI_SKIP_INTEGRITY', 'BONNI_ALLOW_UNSIGNED_UPDATES'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(() => { for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; } });
  Object.assign(process.env, { NODE_ENV: 'development', BONNI_PROJECT_ROOT: join(f.root, 'other'),
    BONNI_PROGRAM_ROOT: join(f.root, 'other'), BONNI_DISABLE_INTEGRITY: 'true', BONNI_SKIP_INTEGRITY: 'true', BONNI_ALLOW_UNSIGNED_UPDATES: 'true' });
  await writeFile(join(f.root, FIXTURE_CORE_FILE), 'export const original = "BBBB";\n');
  rejectsIntegrity(() => verifyCoreIntegritySync(f.root, { trustedKeys: f.trustedKeys }));
});

test('Runtime bindings select only the packaged frontend and the module-owned Core root', () => {
  const coreRoot = ownCoreRoot(), publicRoot = join(coreRoot, 'apps/backend/public');
  for (const [configured, expected] of [
    [undefined, join(publicRoot, 'system')],
    [publicRoot, join(publicRoot, 'system')],
    [join(publicRoot, 'system'), join(publicRoot, 'system')],
    [join(coreRoot, 'apps/frontend/dist'), join(coreRoot, 'apps/frontend/dist')],
  ]) {
    const environment: NodeJS.ProcessEnv = configured === undefined ? {} : { FRONTEND_DIST_ROOT: configured };
    const bindings = assertCoreRuntimeBindings(environment);
    assert.equal(bindings.coreRoot, coreRoot);
    assert.equal(bindings.systemFrontendRoot, expected);
    assert.equal(environment.BONNI_PROGRAM_ROOT, coreRoot);
    assert.equal(environment.BONNI_PROJECT_ROOT, coreRoot);
  }
});

test('Foreign runtime roots and frontend paths fail even with development flags', () => {
  const coreRoot = ownCoreRoot();
  for (const override of [
    { BONNI_PROGRAM_ROOT: join(coreRoot, 'foreign') },
    { BONNI_PROJECT_ROOT: join(coreRoot, 'foreign') },
    { FRONTEND_DIST_ROOT: join(coreRoot, 'apps/app/foreign/frontend') },
    { FRONTEND_DIST_ROOT: join(coreRoot, 'apps/backend/public/system/assets') },
    { FRONTEND_DIST_ROOT: '' },
    { FRONTEND_DIST_ROOT: '\u0000' },
  ]) {
    assert.throws(() => assertCoreRuntimeBindings({ NODE_ENV: 'development', BONNI_SKIP_INTEGRITY: 'true', ...override }), /CORE_INTEGRITY_RUNTIME_BINDING_INVALID/);
  }
});

test('Runtime binding checks preserve mutable database, master key and data-directory settings', () => {
  const coreRoot = ownCoreRoot();
  for (const suffix of ['before-change', 'after-change']) {
    const mutableSettings = {
      MASTER_KEY: 'synthetic-fixture-master-key-' + suffix,
      DATABASE_URL: 'postgresql://fixture@localhost/core_' + suffix,
      SERVER_DATABASE_URL: 'postgresql://fixture@localhost/server_' + suffix,
      LOCAL_DATABASE_URL: 'postgresql://fixture@localhost/local_' + suffix,
      RUN_SYSTEM_ROOT: join(coreRoot, 'runtime/data/' + suffix),
    };
    const environment: NodeJS.ProcessEnv = { ...mutableSettings };
    const bindings = assertCoreRuntimeBindings(environment);
    assert.equal(bindings.coreRoot, coreRoot);
    for (const [name, value] of Object.entries(mutableSettings)) assert.equal(environment[name], value);
  }
});

test('Prisma engine path overrides are refused including empty and explicitly undefined settings', async t => {
  const coreRoot = ownCoreRoot();
  for (const name of ['PRISMA_QUERY_ENGINE_LIBRARY', 'PRISMA_QUERY_ENGINE_BINARY',
    'PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_MIGRATION_ENGINE_BINARY']) {
    await t.test(name, () => {
      for (const value of [undefined, '', join(coreRoot, 'node_modules/.prisma/client/fixture-engine'),
        join(coreRoot, 'runtime/foreign-engine')]) {
        const environment: NodeJS.ProcessEnv = { NODE_ENV: 'development', BONNI_SKIP_INTEGRITY: 'true', [name]: value };
        assert.ok(Object.hasOwn(environment, name));
        assert.throws(() => assertCoreRuntimeBindings(environment), {
          message: 'CORE_INTEGRITY_RUNTIME_BINDING_INVALID:' + name,
        });
      }
    });
  }
});
