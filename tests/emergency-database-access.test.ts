import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { assertEmergencyDatabaseWriteAllowed, emergencyDatabaseDenied, isEmergencyDatabaseReadOperation, isEmergencyReadQuery } from '../apps/backend/src/core/database/emergency-database-access.ts';
import { isEmergencyAdministration, runWithEmergencyAdministration } from '../apps/backend/src/platform/auth/emergency-admin/emergency-auth-context.ts';

test('Emergency raw-query boundary allows single read statements and rejects transaction/GUC escapes', () => {
  for (const sql of ["SELECT ';COMMIT' AS literal; -- tail", '/* SELECT */ WITH row AS (SELECT 1) SELECT * FROM row', 'SELECT $$;COMMIT$$',
    'SELECT $body$;ROLLBACK$body$', 'SELECT "semi;colon" FROM core."Account"', 'SHOW transaction_read_only', "SELECT E'escaped\\';still literal'"]) {
    assert.equal(isEmergencyReadQuery([sql]), true, sql);
  }
  for (const sql of ['DELETE FROM core."Account"', 'SET TRANSACTION READ WRITE', 'COMMIT', 'SELECT 1; COMMIT', 'SELECT 1;;',
    "SELECT set_config('transaction_read_only','off',true)", "SELECT pg_catalog.\"set_config\"('transaction_read_only','off',true)",
    'SELECT 1; /* nested /* comment */ tail */ DELETE FROM core."Account"', 'SELECT 1 -- comment\r; COMMIT', "SELECT 'unfinished", '/* unfinished', "SELECT '\\' ; COMMIT"]) {
    assert.equal(isEmergencyReadQuery([sql]), false, sql);
  }
  assert.equal(isEmergencyReadQuery([{ strings: ['SELECT * FROM core."Account" WHERE id=', ''], values: ['safe-parameter'] }]), true);
});

test('actual central Prisma source prevents mirror/recovery/replay side effects before any Emergency I/O', async () => {
  const filename = new URL('../apps/backend/src/core/database/prisma.ts', import.meta.url), source = await readFile(filename, 'utf8');
  const parsed = ts.createSourceFile(filename.pathname, source, ts.ScriptTarget.Latest, true);
  const names = ['flushDatabaseMirror', 'scheduleMirror', 'reportDatabaseRecovered', 'executeRead', 'executeWrite', 'executeClientRead', 'executeClientWrite', 'queueEmergencyWrite', 'replayJsonEmergencyWrites', 'routedTransaction'];
  const code = names.map(name => {
    const declaration = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration, name); return declaration.getText(parsed).replace(/^export\s+/, '');
  }).join('\n');
  const compiled = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const calls: string[] = [], readClient = { $queryRawUnsafe: async () => { calls.push('guarded-raw-read'); return [{ ok: true }]; }, $transaction: async (work: () => unknown) => { calls.push('guarded-readonly-tx'); return work(); } };
  const create = new Function('isEmergencyAdministration', 'assertEmergencyDatabaseWriteAllowed', 'emergencyDatabaseDenied', 'isEmergencyDatabaseReadOperation',
    'getDatabaseReadOrder', 'runDelegateOperation', 'getDatabaseTargetPrismaClient', 'recordDatabaseTargetSuccess', 'recordDatabaseTargetFailure',
    compiled + '\nreturn {' + names.join(',') + '};');
  const functions = create(isEmergencyAdministration, assertEmergencyDatabaseWriteAllowed, emergencyDatabaseDenied, isEmergencyDatabaseReadOperation,
    () => ['normal', 'redundant'], async () => { calls.push('model-read'); return [{ ok: true }]; }, () => readClient, () => {}, () => {}) as Record<string, (...args: unknown[]) => unknown>;
  await runWithEmergencyAdministration(async () => {
    functions.scheduleMirror?.('core'); functions.reportDatabaseRecovered?.();
    assert.deepEqual(await functions.executeRead?.('core', 'account', 'findMany', []), [{ ok: true }]);
    assert.deepEqual(await functions.executeClientRead?.('core', '$queryRawUnsafe', ['SELECT 1']), [{ ok: true }]);
    assert.equal(await functions.routedTransaction?.('core', () => 'read-only'), 'read-only');
    for (const name of ['executeWrite', 'executeClientWrite', 'queueEmergencyWrite', 'replayJsonEmergencyWrites']) {
      await assert.rejects(async () => await functions[name]?.('core'), { statusCode: 405 }, name);
    }
    assert.throws(() => functions.flushDatabaseMirror?.('core'), { statusCode: 405 });
    await assert.rejects(async () => await functions.executeRead?.('core', 'account', 'unknown', []), { statusCode: 405 });
  });
  assert.deepEqual(calls, ['model-read', 'guarded-raw-read', 'guarded-readonly-tx']);
});
