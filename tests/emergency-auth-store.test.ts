import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { emergencyAuthError, emergencyAuthPrivileges, readEmergencyAuthDatabaseUrl, validateEmergencyAuthTarget } from '../apps/backend/scripts/auth/emergency-auth-database.mjs';
import { runWithEmergencyAdministration, isEmergencyAdministration } from '../apps/backend/src/platform/auth/emergency-admin/emergency-auth-context.ts';

const base = 'postgresql://core_readonly:base-secret@127.0.0.1:5432/bonni?schema=core';
const auth = 'postgresql://emergency_auth_user:auth-secret@127.0.0.1:5432/bonni?schema=core';
test('emergency auth URL binds exact owning Core target and distinct credentials without pg option aliases', () => {
  assert.equal(validateEmergencyAuthTarget(base, auth).role, 'emergency_auth_user');
  for (const invalid of [auth.replace('127.0.0.1', 'localhost'), auth.replace('5432', '5433'), auth.replace('/bonni?', '/other?'),
    auth.replace('schema=core', 'schema=public'), auth.replace('emergency_auth_user', 'core_readonly'), auth.replace(':auth-secret', ''),
    auth + '&options=-c%20role=postgres', auth + '&user=postgres', auth + '&host=other', auth + '&schema=core', auth + '#ignored']) {
    assert.throws(() => validateEmergencyAuthTarget(base, invalid), (error: unknown) => Number((error as { statusCode?: number }).statusCode) === 503);
  }
  assert.throws(() => validateEmergencyAuthTarget(base + '&sslmode=require', auth + '&sslmode=disable'));
});

test('reference and auth URLs both reject pg target/TLS aliases and duplicate binding fields, preserving actual read-only options', () => {
  const aliases = ['host=other', 'port=6543', 'user=postgres', 'password=other', 'database=other', 'dbname=other',
    'ssl=false', 'sslrootcert=/tmp/other', 'sslcert=/tmp/other', 'sslkey=/tmp/other', 'uselibpqcompat=true', 'sslnegotiation=direct',
    'schema=core', 'schema=public', 'sslmode=require&sslmode=disable', 'sslmode=', 'sslmode=unknown'];
  for (const alias of aliases) {
    assert.throws(() => validateEmergencyAuthTarget(base + '&' + alias, auth), { statusCode: 503 }, 'reference:' + alias);
    assert.throws(() => validateEmergencyAuthTarget(base, auth + '&' + alias), { statusCode: 503 }, 'auth:' + alias);
  }
  const readonly = base + '&options=-c%20default_transaction_read_only%3Don';
  assert.equal(validateEmergencyAuthTarget(readonly, auth).role, 'emergency_auth_user');
  assert.equal(validateEmergencyAuthTarget(readonly + '&sslmode=require', auth + '&sslmode=require').role, 'emergency_auth_user');
  for (const suffix of ['&options=-c%20role=postgres', '&options=-c%20search_path=other', '&options=-c%20default_transaction_read_only=off',
    '&options=-c%20default_transaction_read_only=on&options=-c%20role=postgres']) {
    assert.throws(() => validateEmergencyAuthTarget(base + suffix, auth), { statusCode: 503 });
  }
});

test('auth URL file is private, bounded, unredirected and never ambiguously combined with env credentials', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-emergency-auth-secret-'));
  try {
    const secret = path.join(directory, 'database-url'); await writeFile(secret, auth + '\n', { mode: 0o600 });
    const env = { BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE: secret };
    assert.equal(await readEmergencyAuthDatabaseUrl(env), auth);
    assert.equal(await readEmergencyAuthDatabaseUrl({ BONNI_EMERGENCY_AUTH_DATABASE_URL: auth }), auth);
    await assert.rejects(readEmergencyAuthDatabaseUrl({}), { code: 'EMERGENCY_AUTH_DATABASE_NOT_CONFIGURED' });
    await assert.rejects(readEmergencyAuthDatabaseUrl({ ...env, BONNI_EMERGENCY_AUTH_DATABASE_URL: auth }), { code: 'EMERGENCY_AUTH_DATABASE_CONFIGURATION_AMBIGUOUS' });
    await chmod(secret, 0o640); await assert.rejects(readEmergencyAuthDatabaseUrl(env), { code: 'EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE' }); await chmod(secret, 0o600);
    const alias = path.join(directory, 'alias'); await symlink(secret, alias);
    await assert.rejects(readEmergencyAuthDatabaseUrl({ BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE: alias }), { code: 'EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE' });
    const hard = path.join(directory, 'hard'); await link(secret, hard);
    await assert.rejects(readEmergencyAuthDatabaseUrl(env), { code: 'EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE' }); await rm(hard);
    await writeFile(secret, 'x'.repeat(8193)); await assert.rejects(readEmergencyAuthDatabaseUrl(env), { code: 'EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE' });
    await writeFile(secret, auth + '\n' + auth); await assert.rejects(readEmergencyAuthDatabaseUrl(env), { code: 'EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('emergency administration ALS is private, async scoped and does not spill into ordinary requests', async () => {
  assert.equal(isEmergencyAdministration(), false);
  const pending = runWithEmergencyAdministration(async () => { await new Promise(resolve => setImmediate(resolve)); assert.equal(isEmergencyAdministration(), true); });
  assert.equal(isEmergencyAdministration(), false); await pending; assert.equal(isEmergencyAdministration(), false);
  assert.throws(() => runWithEmergencyAdministration(() => { throw Error('bounded'); }));
  assert.equal(isEmergencyAdministration(), false);
});

test('actual production proxy preserves bound transactions and allows only authoritative unbound auth reads', async () => {
  // Extract the production function so this isolated unit does not start the
  // complete Core database/logger graph or require generated runtime signatures.
  const filename = new URL('../apps/backend/src/platform/auth/emergency-admin/emergency-auth-store.ts', import.meta.url);
  const source = await readFile(filename, 'utf8'), parsed = ts.createSourceFile(filename.pathname, source, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'authenticationPrisma');
  assert.ok(declaration);
  const compiled = ts.transpileModule(declaration.getText(parsed).replace(/^export\s+/, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const calls: string[] = [];
  const client = (name: string) => ({ account: { findUnique: () => { calls.push(name + ':read'); return name; }, create: () => { calls.push(name + ':write'); return name; } },
    securityLog: { findMany: () => { calls.push(name + ':logs'); return name; } },
    $transaction: () => { calls.push(name + ':transaction'); return name; }, $queryRaw: () => { calls.push(name + ':raw'); return name; } });
  const fallback = client('local-fallback'), authoritative = client('authoritative'), writer = client('auth-writer');
  let emergency = false, bound: ReturnType<typeof client> | null = null;
  const create = new Function('getAuthenticationDatabase', 'isEmergencyAdministration', 'getServerPrismaClient', 'emergencyAuthError', 'emergencyAuthPrivileges', compiled + '\nreturn authenticationPrisma;')(
    () => bound, () => emergency, (domain: string) => { assert.equal(domain, 'core'); return authoritative; }, emergencyAuthError, emergencyAuthPrivileges) as (fallback: ReturnType<typeof client>) => ReturnType<typeof client>;
  const proxy = create(fallback), captured = proxy.account, read = captured.findUnique, write = captured.create, transaction = proxy.$transaction;
  assert.equal(read(), 'local-fallback');
  emergency = true;
  assert.equal(read(), 'authoritative'); assert.equal(proxy.securityLog.findMany(), 'authoritative');
  assert.throws(() => write(), { code: 'EMERGENCY_AUTH_DATABASE_NOT_BOUND' });
  assert.throws(() => transaction(), { code: 'EMERGENCY_AUTH_DATABASE_NOT_BOUND' });
  assert.throws(() => proxy.$queryRaw(), { code: 'EMERGENCY_AUTH_DATABASE_NOT_BOUND' });
  assert.equal(calls.some(value => value === 'local-fallback:write'), false);
  bound = writer;
  assert.equal(write(), 'auth-writer'); assert.equal(transaction(), 'auth-writer'); assert.equal(proxy.$queryRaw(), 'auth-writer');
  bound = null; emergency = false; assert.equal(read(), 'local-fallback');
});
