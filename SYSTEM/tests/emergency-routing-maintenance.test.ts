import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { isEmergencyAdministration, runWithEmergencyAdministration } from '../apps/backend/src/platform/auth/emergency-admin/emergency-auth-context.ts';

test('a Notlauf status read retains an expired maintenance fence; normal recovery can expire it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bonni-emergency-maintenance-'));
  try {
    const filename = new URL('../apps/backend/src/core/database/database-routing.ts', import.meta.url);
    const text = await readFile(filename, 'utf8');
    const ast = ts.createSourceFile(filename.pathname, text, ts.ScriptTarget.Latest, true);
    const declarations = ast.statements.filter(node => ts.isFunctionDeclaration(node) && ['parseFullSyncMaintenance', 'readFullSyncMaintenance'].includes(node.name?.text ?? ''));
    assert.equal(declarations.length, 2);
    const code = ts.transpileModule(declarations.map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText;
    const lockPath = join(directory, 'database-full-sync.lock');
    const maintenance = { source: 'normal', target: 'redundant', owner: 'synthetic-owner', startedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() };
    const bytes = JSON.stringify(maintenance); await writeFile(lockPath, bytes, { mode: 0o600 });
    const state: { maintenance: unknown } = { maintenance: null };
    const factory = new Function('fullSyncLockPath', 'readFileSync', 'unlinkSync', 'FULL_SYNC_LOCK_STALE_MS', 'runtime', 'isEmergencyAdministration', code + '\nreturn readFullSyncMaintenance;');
    const read = factory(() => lockPath, readFileSync, unlinkSync, 2 * 60 * 60 * 1000, state, isEmergencyAdministration) as () => unknown;
    assert.deepEqual(runWithEmergencyAdministration(read), maintenance);
    assert.deepEqual(state.maintenance, maintenance); assert.equal(await readFile(lockPath, 'utf8'), bytes);
    assert.equal(read(), null); assert.equal(state.maintenance, null);
    await assert.rejects(() => readFile(lockPath), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
