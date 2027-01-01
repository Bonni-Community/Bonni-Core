import type { Pool, PoolClient, Client } from 'pg';

/** Durable, row-image replication. Business callbacks run only on the source.
 * Journal rows commit in the same PostgreSQL transaction as the business rows.
 */
const LOCK_NAMESPACE = 187345931;
export const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
export const journalSchema = (schema: string) => `${schema}_mirror`;
type Queryable = Pick<Client, 'query'>;
type Column = { name: string; type: string; generated: boolean; identity: boolean; sequence: string | null };
type TableSpec = { columns: Column[]; keys: string[] };
type Change = { tableName: string; before: string | null; after: string | null; spec: TableSpec };
export type MirrorResult = { applied: number; pending: number; error: string | null; databaseCode?: string };
export class MirrorError extends Error {
  readonly statusCode = 503;
  constructor(readonly code: string) { super(code); }
}
function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new MirrorError('DATABASE_MIRROR_RESPONSE_INVALID');
  return row;
}

async function tableSpec(client: Queryable, schema: string, table: string): Promise<TableSpec> {
  const columns = await client.query<Column>(`SELECT a.attname AS name,
    tn.nspname||'.'||ty.typname||':'||a.atttypmod::text AS type, a.attgenerated <> '' AS generated, a.attidentity='a' AS identity,
    pg_get_serial_sequence(format('%I.%I',n.nspname,c.relname),a.attname) AS sequence
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_type ty ON ty.oid=a.atttypid JOIN pg_namespace tn ON tn.oid=ty.typnamespace
    WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`, [schema, table]);
  const key = await client.query<{ keys: string[] }>(`SELECT array_agg(a.attname::text ORDER BY k.ordinality) AS keys
    FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(num,ordinality)
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.num
    WHERE n.nspname=$1 AND c.relname=$2 AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
      AND k.ordinality<=i.indnkeyatts
      AND NOT EXISTS (SELECT 1 FROM unnest(i.indkey) WITH ORDINALITY AS nullable(num,ordinality)
        JOIN pg_attribute field ON field.attrelid=c.oid AND field.attnum=nullable.num
        WHERE nullable.ordinality<=i.indnkeyatts AND NOT field.attnotnull)
    GROUP BY i.indexrelid,i.indisprimary ORDER BY i.indisprimary DESC,i.indexrelid LIMIT 1`, [schema, table]);
  if (!columns.rowCount || !Array.isArray(key.rows[0]?.keys) || !key.rows[0].keys.length) throw new MirrorError('DATABASE_MIRROR_TABLE_KEY_REQUIRED');
  return { columns: columns.rows, keys: key.rows[0].keys };
}

/** Run with setup/owner credentials, never by granting DDL to the application. */
export async function installMirrorJournal(client: Queryable, schema: string, owner: string, runtimeRole: string,
  options: { transaction?: 'owned' | 'existing' } = {}) {
  const q = identifier; const j = q(journalSchema(schema));
  const tables = await client.query<{ name: string; kind: string; partition: boolean }>(`SELECT c.relname AS name,
    c.relkind AS kind,c.relispartition AS partition FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relkind IN ('r','p') AND c.relname NOT IN ('_prisma_migrations','_BonniRuntimeMigration','_bonni_app_schema') ORDER BY c.relname`, [schema]);
  const specs = new Map<string, TableSpec>();
  for (const table of tables.rows) {
    if (table.kind !== 'r' || table.partition) throw new MirrorError('DATABASE_MIRROR_PARTITION_REQUIRES_MIGRATION');
    specs.set(table.name, await tableSpec(client, schema, table.name));
  }
  const ownsTransaction = options.transaction !== 'existing';
  if (ownsTransaction) await client.query('BEGIN');
  else { await client.query('SAVEPOINT bonni_mirror_existing_transaction'); await client.query('RELEASE SAVEPOINT bonni_mirror_existing_transaction'); }
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${j} AUTHORIZATION ${q(owner)}`);
    await client.query(`REVOKE ALL ON SCHEMA ${j} FROM PUBLIC`);
    await client.query(`SET LOCAL ROLE ${q(owner)}`);
    // These exact reserved tables describe migrations applied locally to each
    // database. They are never business rows and must not replicate each
    // other's local ledger state. Existing journal packages are retained.
    for (const table of ['_BonniRuntimeMigration','_bonni_app_schema']) {
      const relation = `${q(schema)}.${q(table)}`;
      const exists = await client.query<{relation:string|null}>('SELECT to_regclass($1)::text AS relation',[relation]);
      if (exists.rows[0]?.relation) for (const trigger of ['bonni_mirror_lock','zz_bonni_mirror_capture']) {
        await client.query(`DROP TRIGGER IF EXISTS ${q(trigger)} ON ${relation}`);
      }
    }
    await client.query(`CREATE TABLE IF NOT EXISTS ${j}.batch (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
      tx bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
    await client.query(`CREATE TABLE IF NOT EXISTS ${j}.change (
      position bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      batch_id uuid NOT NULL REFERENCES ${j}.batch(id) ON DELETE CASCADE,
      "tableName" text NOT NULL, "beforeRow" jsonb, "afterRow" jsonb, spec jsonb NOT NULL)`);
    await client.query(`CREATE INDEX IF NOT EXISTS change_batch_id ON ${j}.change(batch_id,position)`);
    await client.query(`CREATE TABLE IF NOT EXISTS ${j}.receipt (id uuid PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
    await client.query(`CREATE OR REPLACE FUNCTION ${j}.lock_writes() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
      BEGIN PERFORM pg_advisory_xact_lock(${LOCK_NAMESPACE},hashtext(TG_TABLE_SCHEMA)); RETURN NULL; END $fn$`);
    await client.query(`CREATE OR REPLACE FUNCTION ${j}.capture() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET TimeZone='UTC' AS $fn$
      DECLARE batch uuid;
      BEGIN
        IF current_setting('bonni.mirror_apply',true)='on' THEN RETURN NULL; END IF;
        batch:=NULLIF(current_setting('bonni.mirror_batch_id',true),'')::uuid;
        IF batch IS NULL THEN
          batch:=gen_random_uuid(); PERFORM set_config('bonni.mirror_batch_id',batch::text,true);
        END IF;
        INSERT INTO ${j}.batch(id,tx) VALUES(batch,txid_current()) ON CONFLICT(id) DO NOTHING;
        INSERT INTO ${j}.change(batch_id,"tableName","beforeRow","afterRow",spec)
          VALUES(batch,TG_TABLE_NAME,CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END,
            CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END,TG_ARGV[0]::jsonb);
        RETURN NULL;
      END $fn$`);
    for (const table of tables.rows) {
      const qualified = `${q(schema)}.${q(table.name)}`;
      // Reinstallation updates the signature for additive business migrations.
      await client.query(`DROP TRIGGER IF EXISTS bonni_mirror_lock ON ${qualified}`);
      await client.query(`DROP TRIGGER IF EXISTS zz_bonni_mirror_capture ON ${qualified}`);
      await client.query(`CREATE TRIGGER bonni_mirror_lock BEFORE INSERT OR UPDATE OR DELETE ON ${qualified}
        FOR EACH STATEMENT EXECUTE FUNCTION ${j}.lock_writes()`);
      const spec = JSON.stringify(specs.get(table.name)).replaceAll("'", "''");
      await client.query(`CREATE TRIGGER zz_bonni_mirror_capture AFTER INSERT OR UPDATE OR DELETE ON ${qualified}
        FOR EACH ROW EXECUTE FUNCTION ${j}.capture('${spec}')`);
    }
    await client.query(`GRANT USAGE ON SCHEMA ${j} TO ${q(runtimeRole)}`);
    await client.query(`GRANT SELECT,DELETE ON ${j}.batch TO ${q(runtimeRole)}`);
    await client.query(`GRANT SELECT ON ${j}.change TO ${q(runtimeRole)}`);
    await client.query(`GRANT SELECT,INSERT ON ${j}.receipt TO ${q(runtimeRole)}`);
    await client.query(`REVOKE ALL ON FUNCTION ${j}.lock_writes() FROM PUBLIC`);
    await client.query(`REVOKE ALL ON FUNCTION ${j}.capture() FROM PUBLIC`);
    if (ownsTransaction) await client.query('COMMIT');
  } catch (error) { if (ownsTransaction) await client.query('ROLLBACK'); throw error; }
}

/** A trigger count alone does not detect stale captured column signatures.
 * Setup uses this read-only check before reopening financial module writers. */
export async function assertMirrorJournalSignatures(client: Queryable, schema: string) {
  const tables = await client.query<{ name: string; args: Buffer | null; functionSchema: string | null; functionName: string | null }>(`SELECT c.relname AS name,t.tgargs AS args,f.nspname AS "functionSchema",p.proname AS "functionName"
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_trigger t ON t.tgrelid=c.oid AND t.tgname='zz_bonni_mirror_capture' AND t.tgenabled IN ('O','A')
    LEFT JOIN pg_proc p ON p.oid=t.tgfoid LEFT JOIN pg_namespace f ON f.oid=p.pronamespace
    WHERE n.nspname=$1 AND c.relkind IN ('r','p')
      AND c.relname NOT IN ('_prisma_migrations','_BonniRuntimeMigration','_bonni_app_schema')
      ORDER BY c.relname`, [schema]);
  const signature = (spec: TableSpec) => JSON.stringify([spec.keys, spec.columns.map(column => [column.name,column.type,column.generated,column.identity,column.sequence])]);
  const signatures: Array<[string, string]> = [];
  for (const table of tables.rows) {
    if (table.functionSchema !== journalSchema(schema) || table.functionName !== 'capture') throw new MirrorError('DATABASE_MIRROR_SCHEMA_MISMATCH');
    let captured: TableSpec;
    try { captured = JSON.parse(table.args!.toString('utf8').replace(/\0$/u, '')); }
    catch { throw new MirrorError('DATABASE_MIRROR_SCHEMA_MISMATCH'); }
    try { if (signature(captured) !== signature(await tableSpec(client, schema, table.name))) throw new Error(); signatures.push([table.name, signature(captured)]); }
    catch { throw new MirrorError('DATABASE_MIRROR_SCHEMA_MISMATCH'); }
  }
  await assertMirrorJournal(client, schema);
  return JSON.stringify(signatures);
}

export async function assertMirrorJournal(pool: Queryable, schema: string) {
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass($1) IS NOT NULL AND to_regclass($2) IS NOT NULL AS ready`,
    [`${identifier(journalSchema(schema))}.batch`, `${identifier(journalSchema(schema))}.receipt`]);
  if (!result.rows[0]?.ready) throw new MirrorError('DATABASE_MIRROR_SETUP_REQUIRED');
  const missing = await pool.query<{ count: string }>(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relkind IN ('r','p') AND c.relname NOT IN ('_prisma_migrations','_BonniRuntimeMigration','_bonni_app_schema') AND
      (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace f ON f.oid=p.pronamespace
       WHERE t.tgrelid=c.oid AND t.tgname IN ('bonni_mirror_lock','zz_bonni_mirror_capture') AND t.tgenabled IN ('O','A') AND f.nspname=$2)<>2`, [schema,journalSchema(schema)]);
  if (Number(first(missing.rows).count)) throw new MirrorError('DATABASE_MIRROR_SETUP_REQUIRED');
}

const keyPredicate = (keys: string[], parameter: number) => keys.map(key =>
  `(to_jsonb(t)->'${key.replaceAll("'", "''")}') IS NOT DISTINCT FROM ($${parameter}::jsonb->'${key.replaceAll("'", "''")}')`).join(' AND ');

async function applyChange(client: PoolClient, schema: string, change: Change, specs: Map<string, TableSpec>) {
  let actual = specs.get(change.tableName);
  if (!actual) { actual = await tableSpec(client, schema, change.tableName); specs.set(change.tableName, actual); }
  const signature = (spec: TableSpec) => JSON.stringify([spec.keys, spec.columns.map(column => [column.name,column.type,column.generated,column.identity,column.sequence])]);
  if (signature(actual) !== signature(change.spec)) throw new MirrorError('DATABASE_MIRROR_SCHEMA_MISMATCH');
  const table = `${identifier(schema)}.${identifier(change.tableName)}`;
  const row = change.before ?? change.after;
  const found = await client.query<{ before: boolean; after: boolean }>(`SELECT
    to_jsonb(t) IS NOT DISTINCT FROM $1::jsonb AS before,
    to_jsonb(t) IS NOT DISTINCT FROM $2::jsonb AS after FROM ${table} t WHERE ${keyPredicate(actual.keys, 3)} FOR UPDATE`,
    [change.before, change.after, row]);
  const existing = found.rows[0];
  if (existing?.after) return;
  const columns = actual.columns.filter(column => !column.generated).map(column => identifier(column.name)).join(',');
  if (!change.before) {
    if (existing) throw new MirrorError('DATABASE_MIRROR_ROW_CONFLICT');
    await client.query(`INSERT INTO ${table} (${columns}) OVERRIDING SYSTEM VALUE
      SELECT ${columns} FROM jsonb_populate_record(NULL::${table},$1::jsonb)`, [change.after]);
  } else if (!change.after) {
    if (!existing) return;
    if (!existing.before) throw new MirrorError('DATABASE_MIRROR_ROW_CONFLICT');
    await client.query(`DELETE FROM ${table} t WHERE ${keyPredicate(actual.keys, 1)}`, [change.before]);
  } else {
    if (!existing?.before) throw new MirrorError('DATABASE_MIRROR_ROW_CONFLICT');
    const updatedColumns = actual.columns.filter(column => !column.generated && !column.identity).map(column => identifier(column.name)).join(',');
    await client.query(`UPDATE ${table} t SET (${updatedColumns}) =
      (SELECT ${updatedColumns} FROM jsonb_populate_record(NULL::${table},$1::jsonb)) WHERE ${keyPredicate(actual.keys, 2)}`,
    [change.after, change.before]);
  }
}

/** Receipts and row changes commit together. Lost acknowledgements cannot replay increments. */
export async function drainMirrorJournal(source: Pool, target: Pool, schema: string, limit = 100): Promise<MirrorResult> {
  const j = identifier(journalSchema(schema)); let applied = 0;
  const connection = await source.connect();
  let locked = false;
  try {
    locked = Boolean(first((await connection.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1,hashtext($2)) AS locked',
      [LOCK_NAMESPACE + 1, schema])).rows).locked);
    if (locked) for (let index = 0; index < limit; index++) {
      const batch = await connection.query<{ id: string }>(`SELECT id FROM ${j}.batch ORDER BY position LIMIT 1`);
      if (!batch.rowCount) break;
      const id = first(batch.rows).id;
      const changes = await connection.query<Change>(`SELECT "tableName","beforeRow"::text AS before,"afterRow"::text AS after,spec
        FROM ${j}.change WHERE batch_id=$1 ORDER BY position`, [id]);
      const destination = await target.connect();
      try {
        await destination.query('BEGIN');
        await destination.query('SET LOCAL lock_timeout=\'5s\'');
        await destination.query('SET LOCAL statement_timeout=\'15s\'');
        await destination.query("SET LOCAL TimeZone='UTC'");
        await destination.query('SELECT pg_advisory_xact_lock($1,hashtext($2))', [LOCK_NAMESPACE, schema]);
        await destination.query("SET LOCAL bonni.mirror_apply='on'");
        const independent = await destination.query(`SELECT id FROM ${j}.batch LIMIT 1`);
        if (independent.rowCount) throw new MirrorError('DATABASE_MIRROR_DIVERGENT_WRITERS');
        const receipt = await destination.query(`SELECT id FROM ${j}.receipt WHERE id=$1`, [id]);
        if (!receipt.rowCount) {
          const specs = new Map<string, TableSpec>();
          for (const change of changes.rows) await applyChange(destination, schema, change, specs);
          for (const [table, spec] of specs) for (const column of spec.columns) if (column.sequence) {
            // Explicit row images preserve IDs; keep future local sequence allocations above them.
            await destination.query(`SELECT setval($1::regclass,GREATEST(pg_sequence_last_value($1::regclass),
              COALESCE((SELECT max(${identifier(column.name)}) FROM ${identifier(schema)}.${identifier(table)}),1)),true)`, [column.sequence]);
          }
          await destination.query(`INSERT INTO ${j}.receipt(id) VALUES($1)`, [id]);
        }
        await destination.query('COMMIT');
      } catch (error) { await destination.query('ROLLBACK'); throw error; }
      finally { destination.release(); }
      await connection.query(`DELETE FROM ${j}.batch WHERE id=$1`, [id]);
      applied++;
    }
    const pending = Number(first((await connection.query<{ count: string }>(`SELECT count(*) FROM ${j}.batch`)).rows).count);
    return { applied, pending, error: null };
  } catch (error) {
    const pending = await connection.query<{ count: string }>(`SELECT count(*) FROM ${j}.batch`).then(result => Number(first(result.rows).count)).catch(() => -1);
    return { applied, pending, error: error instanceof MirrorError ? error.code : 'DATABASE_MIRROR_DELIVERY_FAILED',
      databaseCode: String((error as { code?: string }).code || 'CLIENT_ERROR') };
  } finally {
    if (locked) await connection.query('SELECT pg_advisory_unlock($1,hashtext($2))', [LOCK_NAMESPACE + 1, schema]).catch(() => undefined);
    connection.release();
  }
}
