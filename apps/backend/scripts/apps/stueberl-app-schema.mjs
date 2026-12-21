import {fail} from './app-package.mjs';

const identifier = /^[A-Za-z][A-Za-z0-9_]{0,62}$/u;
const quoted = value => '"' + value.replaceAll('"', '""') + '"';

function names(value, allowEmpty = false) {
  return Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= 1024
    && value.every(name => typeof name === 'string' && identifier.test(name))
    && new Set(value).size === value.length;
}

/** Only Prisma's schema-only statements for this signed Stüberl client. */
export function isStueberlInstallSql(sql, tables, enums = []) {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 4 * 1024 * 1024
      || !names(tables) || !names(enums, true)) return false;
  const allowedTables = new Set(tables), allowedEnums = new Set(enums);
  const commands = sql.trim().split(/^-- (?:CreateTable|CreateEnum|CreateIndex|AddForeignKey)[ \t]*\r?$/m);
  if (commands.length < 2 || commands.length > 5000 || commands.shift().trim()) return false;
  return commands.every(chunk => {
    const statement = chunk.trim();
    const table = /^(?:CREATE TABLE "([A-Za-z][A-Za-z0-9_]{0,62})" \(|CREATE (?:UNIQUE )?INDEX "[A-Za-z0-9_]+" ON "([A-Za-z][A-Za-z0-9_]{0,62})"[ (]|ALTER TABLE "([A-Za-z][A-Za-z0-9_]{0,62})" ADD CONSTRAINT "[A-Za-z0-9_]+" FOREIGN KEY \()/u.exec(statement);
    const enumeration = /^CREATE TYPE "([A-Za-z][A-Za-z0-9_]{0,62})" AS ENUM \(/u.exec(statement);
    if (table ? !allowedTables.has(table[1] || table[2] || table[3])
      : !enumeration || !allowedEnums.has(enumeration[1])) return false;
    // Locate every actual keyword without mistaking a quoted column name or
    // enum value for SQL. Keep offsets so targets are read from the original.
    const keywords = statement.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/gu, value => ' '.repeat(value.length));
    for (const reference of keywords.matchAll(/\bREFERENCES\b/giu)) {
      const target = /^REFERENCES\s+"([A-Za-z][A-Za-z0-9_]{0,62})"\s*\(/iu.exec(statement.slice(reference.index));
      if (!target || !allowedTables.has(target[1])) return false;
    }
    const masked = statement.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/gu, '_');
    return /^[^;]+;$/u.test(masked)
      && !/["'$\\]|\/\*|--|\.\s*[_A-Za-z]|[_A-Za-z]\s*\.|\b(?:EXECUTE|COPY|CALL|TRUNCATE|DROP|GRANT|REVOKE|SELECT|REFERENCES\s+pg_)\b/iu.test(masked);
  });
}

/** Fresh schemas only; an existing different model set requires a migration. */
export async function prepareStueberlSchema({client, data, tables, enums = []}) {
  if (data?.appId !== 'STUEBERLAPP' || data.domain !== 'stueberl'
      || !/^[a-f0-9]{64}$/u.test(data.modelsSha256 || '') || !names(tables) || !names(enums, true)) {
    fail('APP_DATABASE_DECLARATION_INVALID');
  }
  if (!isStueberlInstallSql(data.sql, tables, enums)) fail('APP_DATABASE_SQL_NOT_ISOLATED');
  const marker = '"stueberl"._bonni_app_schema';
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await client.query('SELECT pg_advisory_xact_lock($1)', [1729616702]);
    const recorded = await client.query('SELECT to_regclass($1) AS name', [marker]);
    if (recorded.rows[0]?.name) {
      const saved = await client.query('SELECT hash FROM ' + marker + ' WHERE id = 1');
      if (saved.rows.length !== 1 || saved.rows[0].hash !== data.modelsSha256) fail('APP_DATABASE_MIGRATION_REQUIRED');
      await client.query('COMMIT');
      return {initialized: false};
    }
    const occupied = await client.query('SELECT (EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 OR (n.nspname=\'public\' AND c.relname=ANY($2::text[]))) OR EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1) OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1)) AS occupied', ['stueberl', tables]);
    if (occupied.rows.length !== 1 || occupied.rows[0].occupied !== false) fail('APP_DATABASE_MIGRATION_REQUIRED');
    const namespace = await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=$1', ['stueberl']);
    const roles = await client.query('SELECT rolname FROM pg_roles WHERE rolname=ANY($1::text[])', [['stueberl_owner', 'stueberl_user']]);
    if (roles.rows.length !== 2 || namespace.rows.length !== 1 || namespace.rows[0].owner !== 'stueberl_owner') {
      fail('APP_DATABASE_STUEBERL_ROLE_MISMATCH');
    }
    await client.query('SET LOCAL ROLE "stueberl_owner"');
    await client.query('REVOKE ALL ON SCHEMA "stueberl" FROM PUBLIC');
    await client.query('SET LOCAL search_path TO "stueberl", pg_temp');
    await client.query(data.sql);
    await client.query('GRANT USAGE ON SCHEMA "stueberl" TO "stueberl_user"');
    await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "stueberl" TO "stueberl_user"');
    await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "stueberl" TO "stueberl_user"');
    for (const name of enums) await client.query('GRANT USAGE ON TYPE "stueberl".' + quoted(name) + ' TO "stueberl_user"');
    await client.query('CREATE TABLE ' + marker + ' (id integer PRIMARY KEY CHECK (id=1), hash text NOT NULL)');
    await client.query('REVOKE ALL ON TABLE ' + marker + ' FROM PUBLIC');
    await client.query('REVOKE ALL ON TABLE ' + marker + ' FROM "stueberl_user"');
    await client.query('INSERT INTO ' + marker + ' (id,hash) VALUES (1,$1)', [data.modelsSha256]);
    await client.query('COMMIT');
    return {initialized: true};
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}
