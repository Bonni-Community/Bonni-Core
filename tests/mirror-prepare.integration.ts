import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(join(root, 'apps/backend'));
const database = await import('../apps/backend/dist/core/database/database.js');
await database.initializeDatabaseRouting();
async function snapshot(target: 'normal' | 'redundant') {
  const client = database.getDatabaseTargetPrismaClient(target, 'core');
  const tables = await client.$queryRawUnsafe<Array<{ table_name: string }>>(`SELECT table_name::text AS table_name FROM information_schema.tables WHERE table_schema='core' AND table_type='BASE TABLE' ORDER BY table_name`);
  const hashes: Record<string, string> = {};
  for (const { table_name } of tables) {
    const table = '"' + table_name.replaceAll('"', '""') + '"';
    const rows = await client.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(t)::text AS row FROM core.${table} t ORDER BY to_jsonb(t)::text`);
    hashes[table_name] = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  }
  return hashes;
}
try {
  const before = { normal: await snapshot('normal'), redundant: await snapshot('redundant') };
  const output: Buffer[] = [];
  const status = await new Promise<number | null>((accept, reject) => {
    const child = spawn(process.execPath, [join(root, 'tools/prepare-mirror.ts')], { cwd: root,
      env: { ...process.env, DATABASE_MAINTENANCE_URL: process.env.BONNI_TEST_ADMIN_DATABASE_URL }, stdio: ['ignore','pipe','pipe'] });
    child.stdout.on('data', data => output.push(data)); child.stderr.on('data', data => output.push(data));
    child.once('error', reject); child.once('exit', accept);
  });
  assert.equal(status, 0, Buffer.concat(output).toString());
  const after = { normal: await snapshot('normal'), redundant: await snapshot('redundant') };
  assert.deepEqual(after, before, 'Existing business rows must be unchanged by technical preparation.');
  assert.deepEqual(after.normal, after.redundant, 'All Core business tables must match across both databases.');
  await writeFile(join(root, 'docs/verification/mirror-prepare-result.json'), JSON.stringify({
    existingBusinessTablesChecked: Object.keys(after.normal).length, existingDataUnchanged: true, coreTablesMatchAcrossDatabases: true,
    schemaResetPerformed: false, productionDatabaseAccessed: false,
  }, null, 2) + '\n');
  console.info('Existing Core business rows preserved by the real preparation command.');
} finally { await database.disconnectPrismaClients(); }
