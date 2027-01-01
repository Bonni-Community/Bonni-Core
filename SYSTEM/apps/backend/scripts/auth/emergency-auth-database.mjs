import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function emergencyAuthError(code) {
  return Object.assign(new Error(code), { code, statusCode: 503 });
}
function fail(code) { throw emergencyAuthError(code); }
const identifiers = /^[a-z][a-z0-9_]{0,62}$/;
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const columns = value => Object.freeze(value.split(' '));
// No password/provider/enrollment changes, role assignments, terminal
// registration or business DML. Existing PUBLIC TEMP is intentionally untouched.
export const emergencyAuthPrivileges = Object.freeze({
  Account: { update: columns('lastLoginAt') },
  Person: {}, MemberProfile: {}, AccountRole: {}, Role: {}, RolePermission: {}, Permission: {},
  AccountMemberCapability: {}, MemberCapability: {}, AuthProvider: {},
  Session: { insert: columns('id accountId tokenHash ipAddress userAgent terminalId credentialRevision mfaVerifiedAt mfaProviderId mfaMethod startedAt endedAt'), update: columns('endedAt') },
  SecurityTwoFactorEnrollment: {},
  SecurityTwoFactorCredential: { update: columns('lastAcceptedTotpCounter lastUsedAt updatedAt') },
  SecurityTwoFactorRecoveryCode: { update: columns('usedAt') },
  SecurityTwoFactorChallenge: {
    insert: columns('id accountId purpose method credentialId status attempts maxAttempts providerId credentialRevision accessScope moduleKey subjectId expiresAt verifiedAt consumedAt ipAddress userAgent metadataJson createdAt updatedAt'),
    update: columns('status attempts method verifiedAt consumedAt updatedAt'),
  },
  SecurityTwoFactorLockout: {
    insert: columns('id accountId scopeKey failedAttempts lockLevel lockedUntil lastFailureAt lastSuccessAt metadataJson createdAt updatedAt'),
    update: columns('failedAttempts lockLevel lockedUntil lastFailureAt lastSuccessAt updatedAt'),
  },
  SecurityTwoFactorAuditLog: { insert: columns('id accountId event purpose method result ipAddress userAgent metadataJson createdAt') },
  SecurityLog: { insert: columns('id category event severity accountId terminalId ipAddress userAgent reason metadataJson createdAt') },
});

export async function readEmergencyAuthDatabaseUrl(environment = process.env) {
  const direct = environment.BONNI_EMERGENCY_AUTH_DATABASE_URL?.trim();
  const filename = environment.BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE?.trim();
  if (direct && filename) fail('EMERGENCY_AUTH_DATABASE_CONFIGURATION_AMBIGUOUS');
  if (direct) return direct;
  if (!filename) fail('EMERGENCY_AUTH_DATABASE_NOT_CONFIGURED');
  if (!path.isAbsolute(filename)) fail('EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE');
  let handle;
  try {
    handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 8192 || (stat.mode & 0o077)
      || (typeof process.getuid === 'function' && stat.uid !== 0 && stat.uid !== process.getuid())) fail('EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE');
    const value = (await handle.readFile('utf8')).trim();
    if (!value || /[\r\n\0]/.test(value)) fail('EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE');
    return value;
  } catch { fail('EMERGENCY_AUTH_DATABASE_SECRET_UNSAFE'); }
  finally { await handle?.close(); }
}

function parsedTarget(value, allowReadOnlyOptions = false) {
  let url;
  try { url = new URL(value); } catch { fail('EMERGENCY_AUTH_DATABASE_URL_INVALID'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.hash) fail('EMERGENCY_AUTH_DATABASE_URL_INVALID');
  // pg query aliases override authority fields. Check both URLs, including
  // duplicate and TLS parameters, before comparing their visible targets.
  for (const [key] of url.searchParams) {
    if (!['schema', 'sslmode', ...(allowReadOnlyOptions ? ['options'] : [])].includes(key)
      || url.searchParams.getAll(key).length !== 1) fail('EMERGENCY_AUTH_DATABASE_URL_INVALID');
  }
  if (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'core') fail('EMERGENCY_AUTH_DATABASE_TARGET_MISMATCH');
  if (url.searchParams.has('sslmode') && !['disable', 'prefer', 'require', 'verify-ca', 'verify-full', 'no-verify'].includes(url.searchParams.get('sslmode'))) fail('EMERGENCY_AUTH_DATABASE_URL_INVALID');
  // Preserve the actual Compose/read-only-reference startup setting without
  // permitting a role/search_path override on either connection.
  if (url.searchParams.has('options') && !/^\s*-c\s+default_transaction_read_only=on\s*$/i.test(url.searchParams.get('options'))) fail('EMERGENCY_AUTH_DATABASE_URL_INVALID');
  let database, username;
  try { database = decodeURIComponent(url.pathname.slice(1)); username = decodeURIComponent(url.username); }
  catch { fail('EMERGENCY_AUTH_DATABASE_URL_INVALID'); }
  if (!database || /[\/\\\0\r\n]/.test(database) || !username) fail('EMERGENCY_AUTH_DATABASE_URL_INVALID');
  return { url, host: url.hostname.toLowerCase(), port: url.port || '5432', database, username,
    schema: url.searchParams.get('schema') || 'core' };
}
export function validateEmergencyAuthTarget(authoritativeUrl, authenticationUrl) {
  const normal = parsedTarget(authoritativeUrl, true), auth = parsedTarget(authenticationUrl);
  if (auth.host !== normal.host || auth.port !== normal.port || auth.database !== normal.database
    || normal.schema !== 'core' || auth.schema !== 'core') fail('EMERGENCY_AUTH_DATABASE_TARGET_MISMATCH');
  if (auth.username === normal.username || !identifiers.test(auth.username) || !auth.url.password) fail('EMERGENCY_AUTH_DATABASE_ROLE_NOT_DEDICATED');
  const ssl = auth.url.searchParams.get('sslmode');
  const requiredSsl = normal.url.searchParams.get('sslmode');
  if (requiredSsl && requiredSsl !== 'disable' && requiredSsl !== 'prefer' && ssl !== requiredSsl) fail('EMERGENCY_AUTH_DATABASE_TARGET_MISMATCH');
  return Object.freeze({ role: auth.username, host: auth.host, port: auth.port, database: auth.database, schema: 'core' });
}

const userNamespaces = "n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'";
export async function assertEmergencyAuthPrivileges(client, expectedRole) {
  const identity = (await client.query(`SELECT current_user AS role, session_user AS session_role,
    r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolinherit,r.rolreplication,r.rolbypassrls,r.rolcanlogin,
    has_database_privilege(current_user,current_database(),'CREATE') AS db_create,
    has_database_privilege(current_user,current_database(),'CONNECT WITH GRANT OPTION') AS db_grant,
    EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS memberships
    FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
  if (!identity || identity.role !== expectedRole || identity.session_role !== expectedRole
    || !identity.rolcanlogin || identity.rolsuper || identity.rolcreatedb || identity.rolcreaterole || identity.rolinherit
    || identity.rolreplication || identity.rolbypassrls || identity.memberships || identity.db_create || identity.db_grant) fail('EMERGENCY_AUTH_DATABASE_ROLE_UNSAFE');
  const unsafe = (await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_namespace n WHERE ${userNamespaces} AND
      (n.nspowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR has_schema_privilege(current_user,n.oid,'CREATE')
        OR has_schema_privilege(current_user,n.oid,'USAGE WITH GRANT OPTION'))) AS schema_ddl,
    EXISTS(SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS database_owner,
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userNamespaces}
      AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS relation_owner,
    EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${userNamespaces}
      AND (p.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR (p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE'))
        OR EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
          WHERE a.grantee IN (0,(SELECT oid FROM pg_roles WHERE rolname=current_user)) AND a.is_grantable))) AS function_authority,
    EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${userNamespaces}
      AND t.typowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS type_owner,
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userNamespaces} AND c.relkind='S'
      AND (has_sequence_privilege(current_user,c.oid,'USAGE') OR has_sequence_privilege(current_user,c.oid,'SELECT') OR has_sequence_privilege(current_user,c.oid,'UPDATE'))) AS sequence_authority`)).rows[0];
  if (!unsafe || Object.values(unsafe).some(Boolean)) fail('EMERGENCY_AUTH_DATABASE_ROLE_UNSAFE');
  const tables = (await client.query(`SELECT n.nspname AS schema,c.relname AS name,c.oid,c.relkind,
    (has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(current_user,c.oid,'REFERENCES')
      OR EXISTS(SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
        WHERE a.grantee IN (0,(SELECT oid FROM pg_roles WHERE rolname=current_user))
          AND (a.is_grantable OR a.privilege_type NOT IN ('SELECT','INSERT','UPDATE')))) AS unsafe,
    has_any_column_privilege(current_user,c.oid,'SELECT') AS read,
    has_any_column_privilege(current_user,c.oid,'INSERT') AS ins,
    has_any_column_privilege(current_user,c.oid,'UPDATE') AS upd
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE ${userNamespaces} AND c.relkind IN ('r','p','v','m','f')`)).rows;
  const found = new Set();
  for (const table of tables) {
    const policy = table.schema === 'core' ? emergencyAuthPrivileges[table.name] : undefined;
    if (table.unsafe || (!policy && (table.read || table.ins || table.upd))) fail('EMERGENCY_AUTH_DATABASE_PRIVILEGES_UNSAFE');
    if (!policy) continue;
    if (!['r','p'].includes(table.relkind)) fail('EMERGENCY_AUTH_DATABASE_SCHEMA_UNSUPPORTED');
    found.add(table.name);
    const actualColumns = (await client.query(`SELECT a.attname AS name,
      has_column_privilege(current_user,a.attrelid,a.attnum,'SELECT') AS read,
      has_column_privilege(current_user,a.attrelid,a.attnum,'INSERT') AS ins,
      has_column_privilege(current_user,a.attrelid,a.attnum,'UPDATE') AS upd,
      has_column_privilege(current_user,a.attrelid,a.attnum,'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION,REFERENCES WITH GRANT OPTION') AS grantable
      FROM pg_attribute a WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped`, [table.oid])).rows;
    const names = new Set(actualColumns.map(column => column.name));
    if ([...(policy.insert || []), ...(policy.update || [])].some(name => !names.has(name))) fail('EMERGENCY_AUTH_DATABASE_SCHEMA_UNSUPPORTED');
    for (const column of actualColumns) {
      if (!column.read || column.grantable || column.ins !== Boolean(policy.insert?.includes(column.name))
        || column.upd !== Boolean(policy.update?.includes(column.name))) fail('EMERGENCY_AUTH_DATABASE_PRIVILEGES_UNSAFE');
    }
  }
  if (Object.keys(emergencyAuthPrivileges).some(name => !found.has(name))) fail('EMERGENCY_AUTH_DATABASE_SCHEMA_UNSUPPORTED');
  return { role: expectedRole };
}

// Explicit installer capability, never called by an HTTP request or the store.
// PUBLIC privileges (including TEMP) and other roles remain unchanged.
export async function provisionEmergencyAuthRole({ client, authenticationUrl, authoritativeUrl }) {
  const target = validateEmergencyAuthTarget(authoritativeUrl, authenticationUrl);
  let password;
  try { password = decodeURIComponent(new URL(authenticationUrl).password); }
  catch { fail('EMERGENCY_AUTH_DATABASE_URL_INVALID'); }
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='1s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('bonni.emergency-auth-role/v1',0))");
    if ((await client.query('SELECT current_database() AS database')).rows[0]?.database !== target.database) fail('EMERGENCY_AUTH_DATABASE_TARGET_MISMATCH');
    const existing = (await client.query("SELECT r.*,shobj_description(r.oid,'pg_authid') AS marker FROM pg_roles r WHERE rolname=$1", [target.role])).rows[0];
    if (existing && (existing.marker !== 'bonni.emergency-auth-role/v1' || existing.rolsuper || existing.rolcreatedb
      || existing.rolcreaterole || existing.rolinherit || existing.rolreplication || existing.rolbypassrls || !existing.rolcanlogin)) fail('EMERGENCY_AUTH_DATABASE_ROLE_UNSAFE');
    if (!existing) {
      const statement = (await client.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) AS sql", [target.role, password])).rows[0].sql;
      await client.query(statement);
      await client.query(`COMMENT ON ROLE ${quote(target.role)} IS 'bonni.emergency-auth-role/v1'`);
    }
    await client.query(`GRANT CONNECT ON DATABASE ${quote(target.database)} TO ${quote(target.role)}`);
    await client.query(`GRANT USAGE ON SCHEMA core TO ${quote(target.role)}`);
    for (const [table, policy] of Object.entries(emergencyAuthPrivileges)) {
      await client.query(`GRANT SELECT ON TABLE core.${quote(table)} TO ${quote(target.role)}`);
      for (const operation of ['insert', 'update']) if (policy[operation]?.length) {
        await client.query(`GRANT ${operation.toUpperCase()} (${policy[operation].map(quote).join(',')}) ON TABLE core.${quote(table)} TO ${quote(target.role)}`);
      }
    }
    // Validate effective privileges before COMMIT, including PUBLIC and a
    // previously provisioned role's unexpected memberships/grants.
    await client.query(`SET LOCAL SESSION AUTHORIZATION ${quote(target.role)}`);
    await assertEmergencyAuthPrivileges(client, target.role);
    await client.query('SET LOCAL SESSION AUTHORIZATION DEFAULT');
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
  return { role: target.role };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { default: pg } = await import('pg');
    const authenticationUrl = await readEmergencyAuthDatabaseUrl();
    const authoritativeUrl = process.env.SERVER_DATABASE_URL || process.env.DATABASE_URL;
    if (!authoritativeUrl || !process.env.BONNI_DATABASE_ADMIN_URL || process.argv.length !== 2) fail('EMERGENCY_AUTH_PROVISIONING_CONFIGURATION_REQUIRED');
    const client = new pg.Client({ connectionString: process.env.BONNI_DATABASE_ADMIN_URL, connectionTimeoutMillis: 5000 });
    await client.connect();
    try { await provisionEmergencyAuthRole({ client, authenticationUrl, authoritativeUrl }); }
    finally { await client.end(); }
    process.stdout.write('Emergency authentication role provisioned.\n');
  } catch { process.stderr.write('EMERGENCY_AUTH_PROVISIONING_FAILED\n'); process.exitCode = 1; }
}
