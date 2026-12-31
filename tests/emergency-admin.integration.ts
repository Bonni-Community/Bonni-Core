import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient, type AccountType } from '@prisma/client';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { chromium } from 'playwright-core';
import bundledChromium from '@sparticuz/chromium';

// Last phase of the existing signed, disposable full-Core integration.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(path.join(root, 'apps/backend'));
assert.ok(process.env.BONNI_TEST_ADMIN_DATABASE_URL, 'Disposable integration administrator required');
const routing = await import('../apps/backend/dist/core/database/database.js');
await routing.initializeDatabaseRouting();
const { getDataDomainConnectionString } = await import('../apps/backend/dist/core/database/data-domain-routing.js');
const { hashExactLocalPassword } = await import('../apps/backend/dist/core/modules/identity/local-password-policy.js');
const totp = await import('../apps/backend/dist/platform/security/two-factor/services/totp.js');
const { coreTokenService } = await import('../apps/backend/dist/platform/auth/token/core-token.service.js');
const { createLocalSystemApp } = await import('../apps/backend/dist/system/routes/create-system-app.js');
const policy = await import(new URL('../apps/backend/scripts/auth/emergency-auth-database.mjs', import.meta.url).href);
const adminUrl = new URL(process.env.BONNI_TEST_ADMIN_DATABASE_URL!);
adminUrl.pathname = new URL(getDataDomainConnectionString('core', 'normal', adminUrl.href)).pathname;
const admin = new pg.Client({ connectionString: adminUrl.href });
const db = new PrismaClient({ datasources: { db: { url: adminUrl.href } } });
const directory = await mkdtemp(path.join(tmpdir(), 'bonni-emergency-auth-'));
const checks: string[] = [], suffix = randomUUID().replaceAll('-', '').slice(0, 12);
const password = 'Synthetic!Emergency2026', passwordHash = await hashExactLocalPassword(password, 4);
const readonlyPassword = randomBytes(32).toString('hex'), authPassword = randomBytes(32).toString('hex');
const readonlyUrl = new URL(adminUrl), authenticationUrl = new URL(adminUrl);
readonlyUrl.username = 'emergency_readonly_user'; readonlyUrl.password = readonlyPassword;
readonlyUrl.search = '?schema=core'; readonlyUrl.searchParams.set('options', '-c default_transaction_read_only=on');
authenticationUrl.username = 'emergency_auth_user'; authenticationUrl.password = authPassword; authenticationUrl.search = '?schema=core';
let child: ChildProcess | undefined, normal: NestFastifyApplication | undefined, restoreMonitor: Server | undefined;
let normalOrigin = '', origin = '';
async function request(base: string, route: string, expected: number, body?: unknown, token = '', method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(new URL(route, base), { method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) })
    .catch((cause: unknown) => { throw new Error(`EMERGENCY_HTTP_REQUEST_FAILED:${method}:${route}`, { cause }); });
  const text = await response.text();
  assert.equal(response.status, expected, `emergency ${method} ${route}: expected ${expected}, received ${response.status}; code=${safeCode(text)}`);
  return text ? JSON.parse(text) : null;
}
function safeCode(value: string) { try { const code: unknown = JSON.parse(value).code; return typeof code === 'string' && /^[A-Z0-9_]{1,100}$/.test(code) ? code : 'UNSPECIFIED'; } catch { return 'NON_JSON'; } }
async function stopChild() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise<void>(resolve => child!.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child?.kill('SIGKILL'), 5000);
  try { await exited; } finally { clearTimeout(timer); }
}
function code(secret: string) {
  const counter = Math.floor(Date.now() / 1000 / totp.getTotpPeriodSeconds()), bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', totp.base32Decode(secret)).update(bytes).digest(), offset = digest[digest.length - 1]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** totp.getTotpDigits()).padStart(totp.getTotpDigits(), '0');
}
async function startEmergency(environment: NodeJS.ProcessEnv, port: number) {
  child = spawn(process.execPath, [path.join(root, 'apps/backend/dist/system/server/redundant-server.js')], { cwd: path.join(root, 'apps/backend'), env: environment, stdio: ['ignore', 'ignore', 'ignore'] });
  child.once('error', () => {}); origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (true) {
    if (child.exitCode !== null || child.signalCode) assert.fail('Signed emergency backend failed before readiness');
    try { if ((await fetch(origin + '/api/auth/status', { signal: AbortSignal.timeout(500) })).ok) return; } catch {}
    if (Date.now() > deadline) assert.fail('Signed emergency backend readiness timeout');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

try {
  await admin.connect();
  if (!await db.authProvider.findUnique({ where: { key: 'local' } })) {
    const { seedSystemDatabase } = await import('../apps/backend/dist/system/database/seed-system.js');
    await seedSystemDatabase();
  }
  await admin.query(`CREATE ROLE emergency_readonly_user LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${readonlyPassword}'`);
  await admin.query('ALTER ROLE emergency_readonly_user SET default_transaction_read_only=on');
  await admin.query(`GRANT CONNECT ON DATABASE "${decodeURIComponent(adminUrl.pathname.slice(1)).replaceAll('"', '""')}" TO emergency_readonly_user`);
  await admin.query('GRANT USAGE ON SCHEMA core TO emergency_readonly_user');
  await admin.query('GRANT SELECT ON ALL TABLES IN SCHEMA core TO emergency_readonly_user');
  await policy.provisionEmergencyAuthRole({ client: admin, authenticationUrl: authenticationUrl.href, authoritativeUrl: readonlyUrl.href });
  const restricted = new pg.Client({ connectionString: authenticationUrl.href }); await restricted.connect();
  try {
    await policy.assertEmergencyAuthPrivileges(restricted, 'emergency_auth_user');
    for (const sql of [
      'UPDATE core."Account" SET "passwordHash"=\'forbidden\' WHERE false',
      'DELETE FROM core."Session" WHERE false', 'UPDATE core."Role" SET key=key WHERE false',
      'UPDATE core."DomainMessage" SET status=status WHERE false', 'CREATE TABLE core.emergency_forbidden_test(id int)',
    ]) await assert.rejects(restricted.query(sql), (error: unknown) => (error as { code?: string }).code === '42501');
  } finally { await restricted.end(); }
  checks.push('effective-auth-role-rejects-password-role-finance-delete-and-ddl');
  const provider = await db.authProvider.findUniqueOrThrow({ where: { key: 'local' } });
  const authority = await db.permission.upsert({ where: { key: 'SYSTEM_ADMIN' }, create: { key: 'SYSTEM_ADMIN', label: 'System administration' }, update: {} });
  async function actor(label: string, permitted = true, type: AccountType = 'ADMIN') {
    const account = await db.account.create({ data: { loginName: `emergency-${label}-${suffix}`, type, passwordHash, authProviderId: provider.id } });
    const role = await db.role.create({ data: { key: `emergency-${label}-${suffix}`, label: 'Disposable emergency authority' } });
    await db.accountRole.create({ data: { accountId: account.id, roleId: role.id } });
    if (permitted) await db.rolePermission.create({ data: { roleId: role.id, permissionId: authority.id } });
    return { ...account, roleId: role.id };
  }
  const allowed = await actor('admin'), ordinary = await actor('ordinary', false, 'MEMBER');
  const terminal = await actor('terminal', true, 'TERMINAL'), service = await actor('service', true, 'SERVICE');
  const disabled = await actor('disabled'); await db.account.update({ where: { id: disabled.id }, data: { isActive: false } });
  const locked = await actor('locked'); await db.account.update({ where: { id: locked.id }, data: { passwordRecoveryLockedAt: new Date() } });
  const mfa = await actor('mfa'), recovery = await actor('recovery'), unavailable = await actor('external'), legacy = await actor('legacy-enrollment');
  const rollback = await actor('rollback');
  assert.equal(await db.account.count({ where: { loginName: 'administrator' } }), 0);
  const bootstrap = await db.account.create({ data: { loginName: 'administrator', type: 'ADMIN', passwordHash, authProviderId: provider.id } });
  const secret = totp.generateTotpSecret(), recoverySecret = totp.generateTotpSecret();
  for (const [account, key] of [[mfa, secret], [recovery, recoverySecret]] as const) {
    await db.account.update({ where: { id: account.id }, data: { twoFactorProviderId: 'local', twoFactorEnrolledAt: new Date(), privateDataTwoFactorEnrolledAt: new Date() } });
    await db.securityTwoFactorCredential.create({ data: { accountId: account.id, method: 'TOTP', status: 'ACTIVE', enrollmentSlot: account.id,
      credentialRevision: account.credentialRevision, secretEncrypted: totp.encryptSecret(key), confirmedAt: new Date() } });
  }
  await db.account.update({ where: { id: unavailable.id }, data: { twoFactorProviderId: 'addon.missing-emergency-provider', twoFactorEnrolledAt: new Date(), privateDataTwoFactorEnrolledAt: new Date() } });
  await db.securityTwoFactorCredential.create({ data: { accountId: legacy.id, method: 'TOTP', status: 'ACTIVE', enrollmentSlot: null,
    credentialRevision: -1, secretEncrypted: totp.encryptSecret(totp.generateTotpSecret()), confirmedAt: new Date() } });
  const recoveryCode = totp.generateRecoveryCode();
  await db.securityTwoFactorRecoveryCode.create({ data: { accountId: recovery.id, credentialRevision: recovery.credentialRevision,
    codeHash: totp.recoveryCodeHash(recovery.id, recoveryCode), lastFour: recoveryCode.slice(-4) } });
  const legacyRecoveryCode = totp.generateRecoveryCode();
  await db.securityTwoFactorRecoveryCode.create({ data: { accountId: recovery.id, credentialRevision: recovery.credentialRevision,
    codeHash: totp.recoveryCodeHash(recovery.id, legacyRecoveryCode), lastFour: legacyRecoveryCode.slice(-4) } });
  const baseline = { roles: await db.accountRole.count(), credentials: await db.securityTwoFactorCredential.findMany({ where: { accountId: legacy.id } }), terminals: await db.terminal.count() };
  const file = path.join(directory, 'authentication.url'); await writeFile(file, authenticationUrl.href, { mode: 0o600 });
  const state = path.join(directory, 'state'); await mkdir(state);
  const port = await new Promise<number>(resolve => { const socket = createServer(); socket.listen(0, '127.0.0.1', () => {
    const chosen = (socket.address() as { port: number }).port; socket.close(() => resolve(chosen));
  }); });
  const localUnavailable = new URL(readonlyUrl); localUnavailable.pathname = '/emergency_local_must_not_authenticate';
  const restoreStorage = path.join(directory, 'restore-storage'), restoreBackups = path.join(restoreStorage, 'system', 'backups'), restoreProduct = path.join(directory, 'restore-product');
  await mkdir(restoreBackups, { recursive: true, mode: 0o700 });
  const childEnv: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: readonlyUrl.href, SERVER_DATABASE_URL: readonlyUrl.href, LOCAL_DATABASE_URL: localUnavailable.href,
    PORT: String(port), SYSTEM_SLOT_ROLE: 'emergency', SYSTEM_SLOT_NAME: 'emergency-auth-fixture', SYSTEM_RUNTIME_SOURCE: 'json',
    BONNI_RUNTIME_STATE_ROOT: state, RUN_SYSTEM_ROOT: state, BONNI_LOG_ROOT: path.join(directory, 'logs'), BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE: file,
    BONNI_PRODUCT_ROOT: restoreProduct, BONNI_STORAGE_ROOT: restoreStorage, BONNI_BACKUP_ROOT: restoreBackups };
  delete childEnv.BONNI_EMERGENCY_AUTH_DATABASE_URL;
  await startEmergency(childEnv, port);
  const normalSurface = await createLocalSystemApp(); normal = await normalSurface.createNestApplication(); await normal.listen(0, '127.0.0.1');
  normalOrigin = `http://127.0.0.1:${(normal.getHttpServer().address() as { port: number }).port}`;
  checks.push('signed-emergency-process-readonly-base-and-unavailable-local-database');
  for (const [account, status] of [[ordinary, 403], [terminal, 403], [service, 403], [disabled, 403], [locked, 423]] as const) {
    await request(origin, '/api/auth/login', status, { login: account.loginName, password, roles: ['SYSTEM_ADMIN'], emergency: true });
    assert.equal(await db.session.count({ where: { accountId: account.id } }), 0);
  }
  await request(origin, '/api/auth/login', 401, { login: allowed.loginName, password: 'Incorrect!Password2026' });
  await request(origin, '/api/auth/login', 400, { login: allowed.loginName, password, nfcCode: 'not-an-authority' });
  await request(origin, '/api/auth/login', 403, { login: bootstrap.loginName, password });
  assert.equal(await db.accountRole.count({ where: { accountId: bootstrap.id } }), 0);
  checks.push('only-live-interactive-administrators-may-obtain-emergency-sessions');
  await admin.query(`CREATE FUNCTION core.emergency_test_session_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."accountId" = '${rollback.id}' THEN RAISE EXCEPTION 'SYNTHETIC_EMERGENCY_SESSION_REJECTED'; END IF; RETURN NEW; END $$`);
  await admin.query('CREATE TRIGGER emergency_test_session_failure BEFORE INSERT ON core."Session" FOR EACH ROW EXECUTE FUNCTION core.emergency_test_session_failure()');
  try {
    await request(origin, '/api/auth/login', 500, { login: rollback.loginName, password });
    assert.equal(await db.session.count({ where: { accountId: rollback.id } }), 0);
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: rollback.id } })).lastLoginAt, null);
  } finally {
    await admin.query('DROP TRIGGER emergency_test_session_failure ON core."Session"');
    await admin.query('DROP FUNCTION core.emergency_test_session_failure()');
  }
  checks.push('real-session-trigger-failure-rolls-back-session-and-last-login-together');
  const loggedIn = await request(origin, '/api/identity/auth/login', 200, { login: allowed.loginName, password });
  const token: string = loggedIn.accessToken;
  assert.equal(JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')).aud, 'bonni.emergency-admin/v1');
  assert.equal(loggedIn.shell.permissions.allowedApps.length, 0); assert.equal(loggedIn.shell.permissions.memberNavigation.length, 0);
  const session = await db.session.findFirstOrThrow({ where: { accountId: allowed.id, tokenHash: createHash('sha256').update(token).digest('hex') } });
  assert.equal(session.terminalId, null); assert.equal(session.endedAt, null);
  await request(origin, '/api/auth/shell', 200, undefined, token);
  await request(origin, '/api/auth/me', 200, undefined, token);
  await request(origin, '/api/auth/heartbeat', 200, {}, token);
  await request(origin, '/api/system/diagnostics/test', 201, {}, token);
  const terminalSessionId = randomUUID();
  const terminalToken = coreTokenService.issueToken({ accountId: terminal.id, loginName: terminal.loginName,
    sessionId: terminalSessionId, credentialRevision: terminal.credentialRevision });
  await db.session.create({ data: { id: terminalSessionId, accountId: terminal.id,
    credentialRevision: terminal.credentialRevision, tokenHash: createHash('sha256').update(terminalToken).digest('hex') } });
  await request(origin, '/api/system/diagnostics/test', 401, {}, terminalToken);
  await request(normalOrigin, '/api/system/user/identities', 401, undefined, token);
  for (const [route, method] of [['/api/system/user/identities', 'POST'], ['/api/auth/me/password', 'POST'], ['/api/auth/me/profile', 'PATCH'], ['/api/system/database/notlauf/end', 'POST']] as const) {
    await request(origin, route, 405, {}, token, method);
  }
  checks.push('emergency-audience-shell-and-token-cannot-authorize-normal-or-business-writes');
  const normalToken = coreTokenService.issueToken({ accountId: allowed.id, loginName: allowed.loginName, sessionId: randomUUID(), credentialRevision: allowed.credentialRevision });
  const normalPayload = JSON.parse(Buffer.from(normalToken.split('.')[1]!, 'base64url').toString('utf8'));
  await db.session.create({ data: { id: normalPayload.sessionId, accountId: allowed.id, credentialRevision: allowed.credentialRevision, tokenHash: createHash('sha256').update(normalToken).digest('hex') } });
  await request(origin, '/api/system/user/identities', 200, undefined, normalToken);
  checks.push('legacy-administrator-session-remains-readable-on-emergency');
  const memberSessionId = randomUUID();
  const memberToken = coreTokenService.issueToken({ accountId: ordinary.id, loginName: ordinary.loginName,
    sessionId: memberSessionId, credentialRevision: ordinary.credentialRevision });
  await db.session.create({ data: { id: memberSessionId, accountId: ordinary.id, credentialRevision: ordinary.credentialRevision,
    tokenHash: createHash('sha256').update(memberToken).digest('hex') } });
  const legacyMember = await request(origin, '/api/identity/auth/me', 200, undefined, memberToken);
  assert.equal(legacyMember.accountId, ordinary.id); assert.equal(legacyMember.allowedWorkspaces.includes('ADMIN'), false);
  const legacyMemberShell = await request(origin, '/api/auth/shell', 200, undefined, memberToken);
  assert.equal(legacyMemberShell.identity.accountId, ordinary.id); assert.deepEqual(legacyMemberShell.permissions.allowedApps, []);
  checks.push('verified-audience-free-legacy-member-retains-own-read-contract-without-admin-expansion');
  // This phase tests authenticated HTTP preparation and the actual live
  // receiver observation. PG dump execution/restore is independently covered
  // by restore-host.integration.ts; this checksum fixture is never restored.
  const restoreId = 'backup-emergency-http-' + suffix, restoreFolder = path.join(restoreBackups, restoreId), restoreRequest = path.join(restoreStorage, 'system', 'restore-request.json');
  const dump = Buffer.from('HTTP handoff validation fixture; not a PostgreSQL archive');
  await mkdir(path.join(restoreFolder, 'database'), { recursive: true }); await writeFile(path.join(restoreFolder, 'database', 'database.dump'), dump);
  await writeFile(path.join(restoreFolder, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: restoreId, status: 'completed', reason: 'emergency-http-preparation', coreVersion: '0.1.23', createdAt: new Date().toISOString(), components: [], files: [{ path: 'database/database.dump', sizeBytes: dump.length, sha256: createHash('sha256').update(dump).digest('hex') }] }));
  const restoreRoute = '/api/system/backup/' + restoreId + '/restore';
  await request(origin, restoreRoute, 401, { confirmation: restoreId });
  await request(origin, restoreRoute, 403, { confirmation: restoreId }, memberToken);
  await request(origin, restoreRoute, 400, { confirmation: 'different-id' }, token);
  await request(origin, restoreRoute, 503, { confirmation: restoreId }, token);
  await assert.rejects(stat(restoreRequest), { code: 'ENOENT' });
  const monitorInstance = randomUUID(), rootInfo = await stat(restoreBackups, { bigint: true });
  const capability = { protocol: 'bonni.restore-host/v1', ready: true, profileSha256: 'a'.repeat(64), physicalKeys: ['core-primary'], backupRootSha256: createHash('sha256').update(rootInfo.dev.toString() + ':' + rootInfo.ino.toString()).digest('hex') };
  let receiverAvailable = true, receiverOrigin = '';
  restoreMonitor = createHttpServer((_req, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ schemaVersion: 'bonni.local-source-update-monitor/v1', supervisorInstanceId: monitorInstance, restore: { ...capability, ready: receiverAvailable } })); });
  await new Promise<void>(resolve => restoreMonitor!.listen(0, '127.0.0.1', resolve)); receiverOrigin = 'http://127.0.0.1:' + (restoreMonitor.address() as { port: number }).port;
  const heartbeatFile = path.join(restoreProduct, 'SYSTEM', '.bonni-source-update', 'control-center', 'heartbeat.json'); await mkdir(path.dirname(heartbeatFile), { recursive: true });
  const publishReceiver = async () => writeFile(heartbeatFile, JSON.stringify({ instanceId: monitorInstance, available: true, state: 'idle', updatedAt: new Date().toISOString(), monitor: { available: true, origin: receiverOrigin }, restore: capability }));
  await publishReceiver(); receiverAvailable = false; await request(origin, restoreRoute, 503, { confirmation: restoreId }, token); await assert.rejects(stat(restoreRequest), { code: 'ENOENT' });
  receiverAvailable = true; const prepared = await request(origin, restoreRoute, 202, { confirmation: restoreId }, token);
  assert.equal(prepared.restore.backupId, restoreId); assert.equal(prepared.restore.status, 'pending-restart'); assert.equal('safetyBackupId' in prepared.restore, false);
  const firstRequest = await readFile(restoreRequest); await request(origin, restoreRoute, 400, { confirmation: restoreId }, token); assert.deepEqual(await readFile(restoreRequest), firstRequest);
  await rm(restoreRequest); await rm(heartbeatFile);
  await request(origin, '/api/system/backup/file', 405, { path: 'forbidden' }, token); await request(origin, '/api/system/backup', 405, {}, token);
  checks.push('emergency-restore-requires-live-system-admin-confirmation-and-fresh-receiver-with-exclusive-handoff-and-no-business-write');
  const browser = await chromium.launch({ executablePath: process.env.BONNI_TEST_CHROMIUM || await bundledChromium.executablePath(), headless: true,
    args: process.env.BONNI_TEST_CHROMIUM ? ['--no-sandbox', '--disable-dev-shm-usage'] : bundledChromium.args });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = []; page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('Benutzername eingeben').fill(allowed.loginName);
    await page.locator('input[autocomplete="current-password"]').fill(password);
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('input[autocomplete="current-password"]'), undefined, { timeout: 12_000 });
    await page.getByRole('button', { name: /^Control Center öffnen/ }).click({ timeout: 12_000 });
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ timeout: 12_000 });
    assert.equal(await page.locator('.cc-nav-tools .cc-tool-button').count(), 8);
    assert.equal(await page.getByRole('button', { name: 'Abmelden', exact: true }).count(), 1);
    assert.deepEqual(pageErrors, []);
  } finally { await browser.close(); }
  checks.push('unchanged-browser-login-and-control-center-access-on-signed-emergency-backend');
  const challenge = await request(origin, '/api/auth/login', 202, { login: mfa.loginName, password });
  assert.equal(challenge.challenge.accessScope, 'CORE.EMERGENCY_ADMIN_LOGIN');
  const firstCode = code(secret);
  await request(normalOrigin, '/api/auth/login/2fa', 403, { challengeId: challenge.challenge.id, code: firstCode });
  assert.equal((await db.securityTwoFactorChallenge.findUniqueOrThrow({ where: { id: challenge.challenge.id } })).status, 'PENDING');
  const verified = await request(origin, '/api/identity/auth/login/2fa', 200, { challengeId: challenge.challenge.id, code: firstCode });
  const mfaSession = await db.session.findFirstOrThrow({ where: { accountId: mfa.id } });
  assert.ok(mfaSession.mfaVerifiedAt); assert.equal(mfaSession.mfaProviderId, 'local');
  await request(origin, '/api/auth/login/2fa', 409, { challengeId: challenge.challenge.id, code: firstCode });
  const replay = await request(origin, '/api/auth/login', 202, { login: mfa.loginName, password });
  await request(origin, '/api/auth/login/2fa', 409, { challengeId: replay.challenge.id, code: firstCode });
  const normalChallenge = await request(normalOrigin, '/api/auth/login', 202, { login: recovery.loginName, password });
  await db.securityTwoFactorChallenge.update({ where: { id: normalChallenge.challenge.id }, data: { accessScope: null } });
  await request(origin, '/api/auth/login/2fa', 403, { challengeId: normalChallenge.challenge.id, recoveryCode: legacyRecoveryCode });
  assert.equal(await db.securityTwoFactorRecoveryCode.count({ where: { accountId: recovery.id, usedAt: null } }), 2);
  await request(normalOrigin, '/api/auth/login/2fa', 200, { challengeId: normalChallenge.challenge.id, recoveryCode: legacyRecoveryCode });
  assert.equal((await db.securityTwoFactorChallenge.findUniqueOrThrow({ where: { id: normalChallenge.challenge.id } })).status, 'CONSUMED');
  checks.push('mfa-login-scope-and-proof-replay-fenced-with-normal-null-scope-compatibility');
  const recover = await request(origin, '/api/auth/login', 202, { login: recovery.loginName, password });
  await request(origin, '/api/auth/login/2fa', 200, { challengeId: recover.challenge.id, recoveryCode });
  const recoverAgain = await request(origin, '/api/auth/login', 202, { login: recovery.loginName, password });
  await request(origin, '/api/auth/login/2fa', 401, { challengeId: recoverAgain.challenge.id, recoveryCode });
  assert.equal(await db.session.count({ where: { accountId: recovery.id } }), 2);
  await request(origin, '/api/auth/login', 503, { login: unavailable.loginName, password });
  await request(origin, '/api/auth/login', 409, { login: legacy.loginName, password });
  checks.push('existing-recovery-code-is-one-use-and-missing-provider-or-legacy-binding-fails-closed');
  assert.equal(await db.accountRole.count(), baseline.roles);
  assert.deepEqual(await db.securityTwoFactorCredential.findMany({ where: { accountId: legacy.id } }), baseline.credentials);
  for (const account of [allowed, mfa, legacy, unavailable]) assert.equal(await db.systemSetting.count({ where: { key: { startsWith: `auth-browser-device:${account.id}:` } } }), 0);
  assert.equal(await db.terminal.count(), baseline.terminals);
  checks.push('emergency-auth-does-not-repair-enrollment-roles-or-register-devices');
  await db.rolePermission.deleteMany({ where: { roleId: allowed.roleId } });
  await request(origin, '/api/auth/shell', 403, undefined, token);
  await request(origin, '/api/auth/login', 403, { login: allowed.loginName, password });
  await db.rolePermission.create({ data: { roleId: allowed.roleId, permissionId: authority.id } });
  await request(origin, '/api/auth/logout', 200, {}, token);
  assert.ok((await db.session.findUniqueOrThrow({ where: { id: session.id } })).endedAt);
  await request(origin, '/api/auth/me', 401, undefined, token);
  await db.account.update({ where: { id: mfa.id }, data: { isActive: false } });
  await request(origin, '/api/auth/me', 401, undefined, verified.accessToken);
  checks.push('administrator-authority-revocation-disabled-account-and-logout-are-live');
  await stopChild();
  const withoutWriter = { ...childEnv }; delete withoutWriter.BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE;
  await startEmergency(withoutWriter, port);
  await request(origin, '/api/auth/status', 200);
  await request(origin, '/api/auth/me', 200, undefined, normalToken);
  await request(origin, '/api/auth/shell', 200, undefined, normalToken);
  await request(origin, '/api/auth/me', 200, undefined, memberToken);
  await request(origin, '/api/auth/shell', 200, undefined, memberToken);
  await request(origin, '/api/system/user/identities', 200, undefined, normalToken);
  const beforeUnavailableLogin = await db.session.count({ where: { accountId: allowed.id } });
  await request(origin, '/api/auth/login', 503, { login: allowed.loginName, password });
  assert.equal(await db.session.count({ where: { accountId: allowed.id } }), beforeUnavailableLogin);
  checks.push('missing-auth-writer-keeps-status-and-legacy-admin-reads-but-denies-new-login');
  await writeFile(path.join(root, 'docs/verification/emergency-admin-result.json'), JSON.stringify({ checks, readonlyBase: true, restrictedAuthRole: true,
    authoritativeCore: true, unavailableLocal: true, signedEmergencyProcess: true, productionDataAccessed: false }, null, 2) + '\n');
  console.info(`${checks.length} emergency administrator HTTP/PostgreSQL checks passed.`);
} finally {
  await stopChild(); await normal?.close();
  if (restoreMonitor) { restoreMonitor.closeAllConnections(); await new Promise<void>(resolve => restoreMonitor!.close(() => resolve())); }
  await Promise.allSettled([db.$disconnect(), routing.disconnectPrismaClients(), admin.end()]);
  await rm(directory, { recursive: true, force: true });
}
