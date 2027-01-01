import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const { LocalSourceUpdateSupervisor } = await import(new URL('../../apps/backend/scripts/setup/local-source-update-supervisor.mjs', import.meta.url).href);
export const candidateOpsRunner = await import(new URL('../../apps/backend/scripts/database/run-ops-migrations.mjs', import.meta.url).href);
export type CandidateMigration = { name: string; sha256: string; sql: string; sourceSql: string };

/** Use actual packaged SQL bytes and the real supervisor selector. Only the
 * already-verified slot resolver is replaced by a narrow authorization port;
 * cryptographic slot verification remains covered by the slot test suite. */
export async function financeMigrationCandidate(root: string) {
  const allMigrations: CandidateMigration[] = await candidateOpsRunner.loadOpsMigrations();
  const programRoot = path.join(root, 'candidate-program-' + randomUUID());
  const migrationsRoot = path.join(programRoot, 'SYSTEM', 'backend', 'ops', 'migrations');
  await mkdir(migrationsRoot, { recursive: true });
  for (const migration of allMigrations) await writeFile(path.join(migrationsRoot, migration.name), migration.sourceSql);
  const candidate = { slotId: 'candidate-finance', programRoot,
    receipt: { receiptSha256: 'a'.repeat(64), treeSha256: 'b'.repeat(64), files: allMigrations.map(migration => ({
      path: 'SYSTEM/backend/ops/migrations/' + migration.name, sha256: migration.sha256,
    })) } };
  const finance = allMigrations.find(migration => migration.name === '20261224-core-finance-outbox.sql');
  assert.ok(finance);
  const financePath = 'system/backend/ops/migrations/' + finance.name;
  const compatibility = { migrationCompatibility: 'expand-contract', opsMigrations: [financePath], opsMigrationSha256: { [financePath]: finance.sha256 } };
  const supervisor = Object.create(LocalSourceUpdateSupervisor.prototype);
  Object.assign(supervisor, { localRunRoot: path.join(root, 'program-slots'), appendRequestDiagnostic: async () => {},
    localRunOps: { loadOpsMigrations: candidateOpsRunner.loadOpsMigrations, runOpsMigrations: candidateOpsRunner.runOpsMigrations,
      resolveProgramSlot: async (role: string, options: { verify: boolean; runRoot: string }) => {
        assert.equal(role, 'candidate'); assert.equal(options.verify, true); assert.equal(options.runRoot, supervisor.localRunRoot);
        return candidate;
      } } });
  return { supervisor, candidate, compatibility, allMigrations, finance };
}
