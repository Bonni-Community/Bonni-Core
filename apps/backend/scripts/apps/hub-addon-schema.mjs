import {fail} from './app-package.mjs';
import {isStueberlInstallSql} from './stueberl-app-schema.mjs';
import {HUB_DATABASE_TABLES} from './hub-addon-database.mjs';

export function isHubInstallSql(sql) {
  if (!isStueberlInstallSql(sql, HUB_DATABASE_TABLES, [])) return false;
  const created = [...sql.matchAll(/^CREATE TABLE "([A-Za-z][A-Za-z0-9_]{0,62})" \(/gmu)]
    .map(match => match[1]).sort();
  return created.length === HUB_DATABASE_TABLES.length
    && created.every((name, index) => name === HUB_DATABASE_TABLES[index]);
}

/** Fresh schemas only; an existing different model set requires a migration. */
export async function prepareHubSchema({client, data}) {
  const tables = HUB_DATABASE_TABLES;
  if (data?.appId !== 'HUB' || data.domain !== 'hub'
      || !/^[a-f0-9]{64}$/u.test(data.modelsSha256 || '')) {
    fail('APP_DATABASE_DECLARATION_INVALID');
  }
  if (!isHubInstallSql(data.sql)) fail('APP_DATABASE_SQL_NOT_ISOLATED');
  const marker = '"hub"._bonni_app_schema';
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await client.query('SELECT pg_advisory_xact_lock($1)', [1729616703]);
    const recorded = await client.query('SELECT to_regclass($1) AS name', [marker]);
    if (recorded.rows[0]?.name) {
      const saved = await client.query('SELECT hash FROM ' + marker + ' WHERE id = 1');
      if (saved.rows.length !== 1 || saved.rows[0].hash !== data.modelsSha256) fail('APP_DATABASE_MIGRATION_REQUIRED');
      await client.query('COMMIT');
      return {initialized: false};
    }
    const occupied = await client.query('SELECT (EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 OR (n.nspname=\'public\' AND c.relname=ANY($2::text[]))) OR EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1) OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1)) AS occupied', ['hub', tables]);
    if (occupied.rows.length !== 1 || occupied.rows[0].occupied !== false) fail('APP_DATABASE_MIGRATION_REQUIRED');
    const namespace = await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=$1', ['hub']);
    const roles = await client.query('SELECT rolname FROM pg_roles WHERE rolname=ANY($1::text[])', [['hub_owner', 'hub_user']]);
    if (roles.rows.length !== 2 || namespace.rows.length !== 1 || namespace.rows[0].owner !== 'hub_owner') {
      fail('APP_DATABASE_HUB_ROLE_MISMATCH');
    }
    await client.query('SET LOCAL ROLE "hub_owner"');
    await client.query('REVOKE ALL ON SCHEMA "hub" FROM PUBLIC');
    await client.query('SET LOCAL search_path TO "hub", pg_temp');
    await client.query(data.sql);
    await client.query('GRANT USAGE ON SCHEMA "hub" TO "hub_user"');
    await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "hub" TO "hub_user"');
    await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "hub" TO "hub_user"');
    await client.query('CREATE TABLE ' + marker + ' (id integer PRIMARY KEY CHECK (id=1), hash text NOT NULL)');
    await client.query('REVOKE ALL ON TABLE ' + marker + ' FROM PUBLIC');
    await client.query('REVOKE ALL ON TABLE ' + marker + ' FROM "hub_user"');
    await client.query('INSERT INTO ' + marker + ' (id,hash) VALUES (1,$1)', [data.modelsSha256]);
    await client.query('COMMIT');
    return {initialized: true};
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}
