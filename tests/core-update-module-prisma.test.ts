import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rebuildModulePrisma } from '../apps/backend/dist/platform/module-manager/install/prisma-assembly.service.js';

test('Core update builds models in the new slot and preserves installed packages on failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bonni-update-assembly-'));
  const previous = process.env.BONNI_MODULE_PACKAGE_ROOT;
  const packages = join(root, 'SYSTEM');
  const backend = join(root, 'candidate', 'apps', 'backend');
  const models = join(backend, 'prisma', 'domains', 'assembled');
  const source = join(packages, 'app', 'kontorapp', 'prisma');
  const manifest = {
    key: 'app.kontorapp', name: 'Kontor', kind: 'app' as const, version: '0.19.3+b-DEV.137',
    sourcePath: 'app/kontorapp', prisma: { source: 'prisma' },
  };
  const schema = 'model KontorCounter {\n  key String @id\n  value Int\n}\n';
  const script = new URL('../apps/backend/scripts/database/domain-prisma-schema.mjs', import.meta.url);
  const { listActiveDataDomains } = await import(script.href);
  try {
    process.env.BONNI_MODULE_PACKAGE_ROOT = packages;
    await mkdir(source, { recursive: true });
    await mkdir(models, { recursive: true });
    await writeFile(join(source, 'counter.prisma'), schema);
    await writeFile(join(models, 'stale.prisma'), 'obsolete');
    await assert.rejects(listActiveDataDomains(backend), /DATA_DOMAIN_ASSEMBLY_MISSING:kontor/);
    const results = await rebuildModulePrisma(backend, [manifest]);
    assert.deepEqual(results.map(item => [item.key, item.files]), [['app.kontorapp', 1]]);
    const generated = join(models, 'app', 'kontorapp', 'counter.prisma');
    assert.equal(await readFile(generated, 'utf8'), schema);
    assert.deepEqual(await readdir(models), ['app']);
    assert.ok((await listActiveDataDomains(backend)).includes('kontor'));
    await assert.rejects(rebuildModulePrisma(backend, [
      manifest, { ...manifest, key: 'app.other', prisma: { source: 'missing' } },
    ]), /MODULE_PRISMA_SOURCE_NOT_FOUND/);
    await assert.rejects(rebuildModulePrisma(backend, [
      { ...manifest, prisma: { source: 'prisma', assembled: '../outside' } },
    ]), /MODULE_PRISMA_TARGET_OUTSIDE_ASSEMBLY/);
    assert.equal(await readFile(generated, 'utf8'), schema);
    assert.deepEqual(await readdir(backend), ['prisma']);
    assert.deepEqual(await readdir(packages), ['app']);
    assert.equal(await readFile(join(source, 'counter.prisma'), 'utf8'), schema);
    await rm(join(packages, 'app'), { recursive: true });
    await assert.rejects(listActiveDataDomains(backend), /DATA_DOMAIN_ORPHANED_ASSEMBLY:kontor/);
    await rebuildModulePrisma(backend, []);
    assert.deepEqual(await readdir(models), []);
    assert.ok(!(await listActiveDataDomains(backend)).includes('kontor'));
  } finally {
    if (previous === undefined) delete process.env.BONNI_MODULE_PACKAGE_ROOT;
    else process.env.BONNI_MODULE_PACKAGE_ROOT = previous;
    await rm(root, { force: true, recursive: true });
  }
});

test('Core updates preserve the two existing migration ledgers separately per database target', async () => {
  const script = new URL('../apps/backend/scripts/database/domain-prisma-schema.mjs', import.meta.url);
  const { preserveMigrationLedgers } = await import(script.href);
  const schema = 'model Counter {\n  id Int @id\n}\n';
  const client = (rows: object[]) => ({
    async query(_query: string, values: readonly string[]) {
      assert.deepEqual(values, ['kontor']);
      return { rows };
    },
  });
  const migration = {
    name: '_BonniRuntimeMigration', kind: 'r',
    columns: [['appliedAt', 'timestamp with time zone', true, true], ['id', 'text', true, false], ['sha256', 'text', true, false]],
  };
  const marker = {
    name: '_bonni_app_schema', kind: 'r',
    columns: [['hash', 'text', true, false], ['id', 'integer', true, false]],
  };
  const current = await preserveMigrationLedgers(schema, 'kontor', client([migration, marker]));
  assert.ok(current.startsWith(schema));
  assert.match(current, /@@map\("_BonniRuntimeMigration"\)/);
  assert.match(current, /@@map\("_bonni_app_schema"\)/);
  const replica = await preserveMigrationLedgers(schema, 'kontor', client([migration]));
  assert.doesNotMatch(replica, /_bonni_app_schema/);
  assert.equal(await preserveMigrationLedgers(schema, 'kontor', client([])), schema);
  await assert.rejects(preserveMigrationLedgers(schema, 'kontor', client([
    { ...migration, columns: [...migration.columns, ['extra', 'text', false, false]] },
  ])), /DATA_DOMAIN_MIGRATION_LEDGER_INVALID:kontor/);
});
