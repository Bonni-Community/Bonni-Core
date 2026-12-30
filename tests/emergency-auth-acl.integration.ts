import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { assertEmergencyAuthPrivileges, provisionEmergencyAuthRole } from '../apps/backend/scripts/auth/emergency-auth-database.mjs';
import { guardEmergencyDatabaseClient } from '../apps/backend/src/core/database/emergency-database-access.ts';
import { runWithEmergencyAdministration } from '../apps/backend/src/platform/auth/emergency-admin/emergency-auth-context.ts';

let directory: string, port: number, postgres: EmbeddedPostgres, admin: pg.Client, auth: pg.Client, owner: PrismaClient, writer: PrismaClient;
const password = randomBytes(24).toString('hex'), writerPassword = randomBytes(24).toString('hex');
const pools: pg.Pool[] = [];
function teardownDiagnostic(stage: string) {
  if (process.env.BONNI_EMERGENCY_AUTH_TRACE_TEARDOWN === '1') process.stderr.write(JSON.stringify({
    stage, exitCode: process.exitCode ?? null, resources: process.getActiveResourcesInfo(),
  }) + '\n');
}
process.once('beforeExit', () => teardownDiagnostic('before-exit'));
process.once('exit', () => teardownDiagnostic('exit'));
const url = (role: string, secret: string) => `postgresql://${role}:${secret}@127.0.0.1:${port}/emergency_core?schema=core`;
const authUrl = () => url('emergency_auth_user', writerPassword);
before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'bonni-emergency-auth-pg-'));
  const listener = createServer(); await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  port = (listener.address() as { port: number }).port; await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'emergency_test_admin', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('emergency_core');
  const adminUrl = url('emergency_test_admin', password);
  admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 3000 }); await admin.connect();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], {
      cwd: path.resolve('apps/backend'), env: { ...process.env, DATABASE_URL: adminUrl, SERVER_DATABASE_URL: adminUrl, LOCAL_DATABASE_URL: adminUrl }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = ''; const collect = (chunk: Buffer) => { if (output.length < 65536) output += chunk.toString('utf8'); };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const deadline = setTimeout(() => child.kill('SIGTERM'), 60000);
    child.once('error', error => { clearTimeout(deadline); reject(error); });
    child.once('close', code => { clearTimeout(deadline); code === 0 ? resolve() : reject(Error('EMERGENCY_AUTH_FIXTURE_SCHEMA_FAILED:' + output.replaceAll(adminUrl, '[test database]').replaceAll(password, '[test password]'))); });
  });
  await admin.query(`REVOKE ALL ON SCHEMA public,core FROM PUBLIC;
    CREATE SCHEMA kontor; CREATE SCHEMA hub;
    CREATE TABLE kontor.business_guard(id TEXT); CREATE TABLE hub.business_guard(id TEXT);
    CREATE ROLE other_app_user NOLOGIN NOINHERIT;`);
  await provisionEmergencyAuthRole({ client: admin, authenticationUrl: authUrl(), authoritativeUrl: adminUrl });
  await provisionEmergencyAuthRole({ client: admin, authenticationUrl: authUrl(), authoritativeUrl: adminUrl });
  auth = new pg.Client({ connectionString: authUrl(), connectionTimeoutMillis: 3000 }); await auth.connect();
  const client = (connectionString: string) => {
    const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3000, max: 2 }); pools.push(pool);
    return new PrismaClient({ adapter: new PrismaPg(pool, { schema: 'core' }) });
  };
  owner = client(adminUrl); writer = client(authUrl());
  await owner.authProvider.create({ data: { id: 'auth-provider', key: 'local', type: 'LOCAL', name: 'Local' } });
  await owner.account.create({ data: { id: 'test-admin', type: 'ADMIN', loginName: 'synthetic-admin', passwordHash: 'opaque-test-hash',
    authProviderId: 'auth-provider', credentialRevision: 1, twoFactorProviderId: 'local', twoFactorEnrolledAt: new Date(), privateDataTwoFactorEnrolledAt: new Date() } });
  await owner.securityTwoFactorCredential.create({ data: { id: 'test-credential', accountId: 'test-admin', method: 'TOTP', status: 'ACTIVE',
    credentialRevision: 1, enrollmentSlot: 'test-admin', confirmedAt: new Date(), secretEncrypted: 'opaque-test-secret' } });
  await owner.securityTwoFactorRecoveryCode.create({ data: { id: 'test-recovery', accountId: 'test-admin', codeHash: 'opaque-test-code', lastFour: 'TEST', credentialRevision: 1 } });
});
after(async () => {
  const clients = await Promise.allSettled([writer?.$disconnect(), owner?.$disconnect(), auth?.end(), admin?.end()]);
  const closedPools = await Promise.allSettled(pools.map(pool => pool.end()));
  await postgres?.stop(); if (directory) await rm(directory, { recursive: true, force: true });
  const failed = [...clients, ...closedPools].filter(result => result.status === 'rejected');
  assert.equal(failed.length, 0, 'every Prisma, pg client and pool must close successfully');
  teardownDiagnostic('cleanup-complete');
});

test('real provisioned auth role has exact bounded privileges and leaves PUBLIC TEMP unchanged', async () => {
  assert.deepEqual(await assertEmergencyAuthPrivileges(auth, 'emergency_auth_user'), { role: 'emergency_auth_user' });
  assert.equal((await auth.query("SELECT has_database_privilege(current_user,current_database(),'TEMP') AS allowed")).rows[0].allowed, true);
  await auth.query('CREATE TEMP TABLE "Account" (id TEXT)');
  assert.equal((await auth.query('SELECT count(*)::int AS count FROM core."Account"')).rows[0].count, 1);
  await assertEmergencyAuthPrivileges(auth, 'emergency_auth_user');
  await auth.query('DROP TABLE pg_temp."Account"');
});

test('actual PrismaPg auth writes support session, challenge, TOTP/recovery consumption, lockout and append-only audits', async () => {
  await writer.$transaction(async tx => {
    assert.equal(await tx.$executeRaw`UPDATE core."Account" SET "lastLoginAt"=CURRENT_TIMESTAMP WHERE id='test-admin' AND "isActive"=true AND "credentialRevision"=1 AND "passwordRecoveryLockedAt" IS NULL`, 1);
    await tx.session.create({ data: { id: 'test-session', accountId: 'test-admin', tokenHash: 'opaque-session-hash', credentialRevision: 1,
      mfaVerifiedAt: new Date(), mfaProviderId: 'local', mfaMethod: 'TOTP' } });
    await tx.securityTwoFactorChallenge.create({ data: { id: 'test-challenge', accountId: 'test-admin', purpose: 'LOGIN', credentialId: 'test-credential',
      providerId: 'local', credentialRevision: 1, accessScope: 'CORE.EMERGENCY_ADMIN_LOGIN', expiresAt: new Date(Date.now() + 60000) } });
    await tx.securityTwoFactorChallenge.updateMany({ where: { id: 'test-challenge', status: 'PENDING' }, data: { status: 'VERIFIED', method: 'RECOVERY_CODE', attempts: { increment: 1 }, verifiedAt: new Date() } });
    await tx.securityTwoFactorChallenge.updateMany({ where: { id: 'test-challenge', consumedAt: null }, data: { status: 'CONSUMED', consumedAt: new Date() } });
    await tx.securityTwoFactorCredential.updateMany({ where: { id: 'test-credential', lastAcceptedTotpCounter: null }, data: { lastAcceptedTotpCounter: 42, lastUsedAt: new Date() } });
    await tx.securityTwoFactorRecoveryCode.updateMany({ where: { id: 'test-recovery', usedAt: null }, data: { usedAt: new Date() } });
    await tx.securityTwoFactorLockout.upsert({ where: { accountId_scopeKey: { accountId: 'test-admin', scopeKey: '2FA:LOGIN' } },
      create: { accountId: 'test-admin', scopeKey: '2FA:LOGIN', failedAttempts: 1, lastFailureAt: new Date() }, update: { failedAttempts: { increment: 1 }, lastFailureAt: new Date() } });
    await tx.securityTwoFactorLockout.updateMany({ where: { accountId: 'test-admin' }, data: { lockLevel: { increment: 1 }, lockedUntil: new Date(), lastSuccessAt: new Date() } });
    await tx.securityTwoFactorAuditLog.create({ data: { accountId: 'test-admin', event: 'TEST_LOGIN', purpose: 'LOGIN', method: 'TOTP', result: 'SUCCESS' } });
    await tx.securityLog.create({ data: { accountId: 'test-admin', category: 'CORE_LOGIN', event: 'LOGIN_SUCCESS', severity: 'INFO' } });
  });
  assert.equal((await writer.session.updateMany({ where: { id: 'test-session', endedAt: null }, data: { endedAt: new Date() } })).count, 1);
  assert.equal((await writer.securityTwoFactorRecoveryCode.updateMany({ where: { id: 'test-recovery', usedAt: null }, data: { usedAt: new Date() } })).count, 0);
  await assertEmergencyAuthPrivileges(auth, 'emergency_auth_user');
});

test('real auth role cannot alter authority, secrets, business state, existing tokens or persistent DDL', async () => {
  const denied = [
    `UPDATE core."Account" SET "passwordHash"='forged' WHERE id='test-admin'`, `UPDATE core."Account" SET "credentialRevision"=2 WHERE id='test-admin'`,
    `UPDATE core."Account" SET "isActive"=false`, `UPDATE core."Account" SET "twoFactorProviderId"='forged'`,
    `UPDATE core."Account" SET "twoFactorEnrolledAt"=CURRENT_TIMESTAMP`, `UPDATE core."Account" SET "updatedAt"=CURRENT_TIMESTAMP`,
    `DELETE FROM core."Account"`, `INSERT INTO core."AccountRole" VALUES ('test-admin','forged')`, `UPDATE core."Role" SET key='SYSTEM_ADMIN'`,
    `INSERT INTO core."Person"(id,"displayName","updatedAt") VALUES ('forged','forged',CURRENT_TIMESTAMP)`,
    `UPDATE core."MemberProfile" SET notes='forged'`, `INSERT INTO kontor.business_guard VALUES ('forged')`, `INSERT INTO hub.business_guard VALUES ('forged')`,
    `DELETE FROM core."Session"`, `UPDATE core."Session" SET "tokenHash"='forged'`,
    `UPDATE core."SecurityTwoFactorCredential" SET "secretEncrypted"='forged'`, `UPDATE core."SecurityTwoFactorCredential" SET status='DISABLED'`,
    `UPDATE core."SecurityTwoFactorRecoveryCode" SET "codeHash"='forged'`, `DELETE FROM core."SecurityTwoFactorRecoveryCode"`,
    `UPDATE core."SecurityTwoFactorAuditLog" SET event='forged'`, `DELETE FROM core."SecurityLog"`,
    `CREATE SCHEMA forbidden`, `CREATE TABLE core.forbidden(id TEXT)`, `ALTER TABLE core."Account" ADD COLUMN forbidden TEXT`, `CREATE ROLE forbidden`,
  ];
  for (const sql of denied) await assert.rejects(auth.query(sql), (error: unknown) => (error as { code?: string }).code === '42501', sql.split(' ').slice(0, 3).join(' '));
  assert.equal((await owner.account.findUniqueOrThrow({ where: { id: 'test-admin' } })).passwordHash, 'opaque-test-hash');
});

test('effective ACL scanner catches broad columns, memberships, schema CREATE, owner and definer-function authority', async () => {
  const probes = [
    ['GRANT UPDATE ON core."Account" TO emergency_auth_user', 'REVOKE UPDATE ON core."Account" FROM emergency_auth_user'],
    ['GRANT other_app_user TO emergency_auth_user', 'REVOKE other_app_user FROM emergency_auth_user'],
    ['GRANT CREATE ON SCHEMA core TO emergency_auth_user', 'REVOKE CREATE ON SCHEMA core FROM emergency_auth_user'],
    ['ALTER ROLE emergency_auth_user CREATEDB', 'ALTER ROLE emergency_auth_user NOCREATEDB'],
    ['GRANT SELECT ON kontor.business_guard TO emergency_auth_user', 'REVOKE SELECT ON kontor.business_guard FROM emergency_auth_user'],
    ['CREATE TABLE core.unexpected_owned(id TEXT); ALTER TABLE core.unexpected_owned OWNER TO emergency_auth_user', 'DROP TABLE core.unexpected_owned'],
    ["CREATE FUNCTION core.unexpected_definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'", 'DROP FUNCTION core.unexpected_definer()'],
    ['GRANT SELECT ON core."Account" TO emergency_auth_user WITH GRANT OPTION', 'REVOKE GRANT OPTION FOR SELECT ON core."Account" FROM emergency_auth_user'],
  ];
  if (Number((await admin.query("SHOW server_version_num")).rows[0].server_version_num) >= 170000) {
    probes.push(['GRANT MAINTAIN ON core."Account" TO emergency_auth_user', 'REVOKE MAINTAIN ON core."Account" FROM emergency_auth_user']);
  }
  for (const [introduce, undo] of probes) {
    await assertEmergencyAuthPrivileges(auth, 'emergency_auth_user');
    assert.ok(introduce && undo); await admin.query(introduce);
    try { await assert.rejects(assertEmergencyAuthPrivileges(auth, 'emergency_auth_user')); }
    finally {
      await admin.query(undo);
      await provisionEmergencyAuthRole({ client: admin, authenticationUrl: authUrl(), authoritativeUrl: url('emergency_test_admin', password) });
    }
    await assertEmergencyAuthPrivileges(auth, 'emergency_auth_user');
  }
});

test('provisioning never adopts unknown roles and rolls back an incomplete schema without weakening PUBLIC', async () => {
  await admin.query('CREATE ROLE unowned_auth_user LOGIN NOINHERIT');
  await assert.rejects(provisionEmergencyAuthRole({ client: admin, authenticationUrl: url('unowned_auth_user', writerPassword), authoritativeUrl: url('emergency_test_admin', password) }), { code: 'EMERGENCY_AUTH_DATABASE_ROLE_UNSAFE' });
  await admin.query('ALTER TABLE core."SecurityLog" RENAME TO "HeldSecurityLog"');
  try {
    await assert.rejects(provisionEmergencyAuthRole({ client: admin, authenticationUrl: url('failed_auth_user', writerPassword), authoritativeUrl: url('emergency_test_admin', password) }));
    assert.equal((await admin.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname='failed_auth_user'")).rows[0].count, 0);
  } finally { await admin.query('ALTER TABLE core."HeldSecurityLog" RENAME TO "SecurityLog"'); }
  assert.equal((await auth.query("SELECT has_database_privilege(current_user,current_database(),'TEMP') AS allowed")).rows[0].allowed, true);
});

test('real provisioner rejects reference host/port/user aliases before creating a role and keeps the read-only reference supported', async () => {
  const authoritativeUrl = url('emergency_test_admin', password), authenticationUrl = url('ambiguous_auth_user', writerPassword);
  for (const alias of ['host=other.invalid', `port=${port + 1}`, 'user=other_user']) {
    await assert.rejects(provisionEmergencyAuthRole({ client: admin, authenticationUrl, authoritativeUrl: authoritativeUrl + '&' + alias }),
      { code: 'EMERGENCY_AUTH_DATABASE_URL_INVALID', statusCode: 503 });
    assert.equal((await admin.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname='ambiguous_auth_user'")).rows[0].count, 0);
  }
  await provisionEmergencyAuthRole({ client: admin, authenticationUrl: authUrl(),
    authoritativeUrl: authoritativeUrl + '&options=-c%20default_transaction_read_only%3Don' });
  await assertEmergencyAuthPrivileges(auth, 'emergency_auth_user');
});

const models = new Set(Prisma.dmmf.datamodel.models.map(model => model.name.charAt(0).toLowerCase() + model.name.slice(1)));
test('real generic client guard preserves normal Prisma transactions and blocks captured Emergency write operations', async () => {
  const guarded = guardEmergencyDatabaseClient(owner, models), delegate = guarded.person;
  const write = delegate.create, execute = guarded.$executeRawUnsafe;
  await guarded.$transaction(async tx => { await tx.person.create({ data: { id: 'normal-gate-person', displayName: 'Normal remains writable' } }); });
  const normalBatch = await guarded.$transaction([guarded.person.findMany({ where: { id: 'normal-gate-person' } }), guarded.person.count()]);
  assert.equal(normalBatch[0].length, 1);
  const delayedWrite = write({ data: { id: 'must-not-write', displayName: 'Must not write' } });
  await runWithEmergencyAdministration(async () => {
    assert.equal((await delegate.findUnique({ where: { id: 'normal-gate-person' } }))?.id, 'normal-gate-person');
    assert.throws(() => write({ data: { displayName: 'Blocked' } }), { code: 'EMERGENCY_BACKEND_READ_ONLY', statusCode: 405 });
    assert.throws(() => execute('DELETE FROM core."Person"'), { statusCode: 405 });
    await assert.rejects(async () => await delayedWrite, { statusCode: 405 });
    assert.throws(() => Reflect.apply(Reflect.get(delegate, 'unexpectedOperation'), delegate, []), { statusCode: 405 });
  });
  assert.equal(await owner.person.count({ where: { id: 'must-not-write' } }), 0);
  await owner.person.delete({ where: { id: 'normal-gate-person' } });
});

test('real Emergency callback/known-read array transactions and raw reads are database READ ONLY', async () => {
  const guarded = guardEmergencyDatabaseClient(owner, models), other = guardEmergencyDatabaseClient(writer, models);
  const before = await owner.account.count();
  const savedRead = guarded.account.findMany(), savedRaw = guarded.$queryRawUnsafe<{ mode: string }[]>("SELECT current_setting('transaction_read_only') AS mode");
  await runWithEmergencyAdministration(async () => {
    const batch = await guarded.$transaction([savedRead, guarded.account.count()]);
    assert.equal(batch[0].length, before); assert.equal(batch[1], before);
    await assert.rejects(guarded.$transaction([Promise.resolve([])] as never), { statusCode: 405 });
    await assert.rejects(guarded.$transaction([other.account.findMany()]), { statusCode: 405 });
    const fabricated = { [Symbol.toStringTag]: 'PrismaPromise', then: () => { throw Error('Must never execute'); } };
    await assert.rejects(guarded.$transaction([fabricated] as never), { statusCode: 405 });
    assert.equal((await savedRaw)[0]?.mode, 'on', 'a pre-captured raw query is rebound to a real R/O transaction');
    assert.equal((await guarded.$queryRawUnsafe<{ mode: string }[]>("SELECT current_setting('transaction_read_only') AS mode"))[0]?.mode, 'on');
    await guarded.$transaction(async tx => {
      assert.equal((await tx.$queryRaw<{ mode: string }[]>`SELECT current_setting('transaction_read_only') AS mode`)[0]?.mode, 'on');
      assert.equal(await tx.account.count(), before);
      assert.throws(() => tx.account.updateMany({ data: { isActive: false } }), { statusCode: 405 });
      assert.throws(() => tx.$executeRawUnsafe('SET TRANSACTION READ WRITE'), { statusCode: 405 });
      assert.throws(() => tx.$queryRawUnsafe('COMMIT; DELETE FROM core."Account"'), { statusCode: 405 });
      assert.throws(() => tx.$queryRawUnsafe("SELECT set_config('transaction_read_only','off',true)"), { statusCode: 405 });
    });
  });
  assert.equal(await owner.account.count(), before);
});

test('R/O PostgreSQL blocks business writes hidden in a query CTE or invoked function', async () => {
  const guarded = guardEmergencyDatabaseClient(owner, models);
  await admin.query(`CREATE FUNCTION core.try_business_write() RETURNS int LANGUAGE plpgsql AS $fn$
    BEGIN INSERT INTO kontor.business_guard VALUES ('must-not-write'); RETURN 1; END $fn$`);
  try {
    await runWithEmergencyAdministration(async () => {
      await assert.rejects(guarded.$queryRawUnsafe('SELECT core.try_business_write()'), { statusCode: 405 });
      await assert.rejects(guarded.$queryRawUnsafe("WITH changed AS (INSERT INTO kontor.business_guard VALUES ('must-not-write') RETURNING id) SELECT * FROM changed"), { statusCode: 405 });
    });
    assert.equal((await admin.query('SELECT count(*)::int AS count FROM kontor.business_guard')).rows[0].count, 0);
  } finally { await admin.query('DROP FUNCTION core.try_business_write()'); }
});
