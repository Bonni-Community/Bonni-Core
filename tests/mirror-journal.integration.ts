import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { installMirrorJournal, drainMirrorJournal, assertMirrorJournal, identifier as q } from '../apps/backend/src/core/database/mirror-journal.js';

let source: pg.Pool; let target: pg.Pool; let schemaIndex = 0;
const baseUrl = process.env.BONNI_MIRROR_TEST_DATABASE_URL;
if (!baseUrl) throw new Error('ISOLATED_MIRROR_TEST_DATABASE_REQUIRED');
const connection = (database: string) => { const url = new URL(baseUrl); url.pathname = '/' + database; return url.href; };
before(async () => {
  source = new pg.Pool({ connectionString: connection('mirror_source'), max: 8 });
  target = new pg.Pool({ connectionString: connection('mirror_target'), max: 8 });
});
after(async () => { await Promise.all([source.end(), target.end()]); });
async function fixture() {
  const schema = `case_${++schemaIndex}`;
  for (const pool of [source, target]) {
    await pool.query(`CREATE SCHEMA ${q(schema)}`);
    await pool.query(`CREATE TABLE ${q(schema)}.parent (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      label text NOT NULL UNIQUE, amount numeric(30,8) NOT NULL DEFAULT 0, payload jsonb,
      bytes bytea, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
    await pool.query(`CREATE TABLE ${q(schema)}.child (parent_id bigint NOT NULL REFERENCES ${q(schema)}.parent(id) ON DELETE CASCADE,
      code text NOT NULL, PRIMARY KEY(parent_id,code))`);
    // Historical records deliberately predate the journal installation.
    await pool.query(`INSERT INTO ${q(schema)}.parent(label,amount,payload,bytes,created_at)
      VALUES('existing',1234567890123456789012.12345678,'{"preserve":"existing data"}',decode('00ff','hex'),'2026-01-01T12:00:00Z')`);
    const owner = await pool.connect();
    try { await installMirrorJournal(owner, schema, 'mirror_test', 'mirror_test'); }
    finally { owner.release(); }
  }
  return schema;
}
async function snapshot(pool: pg.Pool, schema: string) {
  return (await pool.query<{ data: string }>(`SELECT to_jsonb(p)::text AS data FROM ${q(schema)}.parent p ORDER BY id`)).rows;
}
async function pending(schema: string) { return Number((await source.query(`SELECT count(*) FROM ${q(schema + '_mirror')}.batch`)).rows[0].count); }
async function drain(schema: string) { const result = await drainMirrorJournal(source, target, schema); assert.equal(result.error, null, JSON.stringify(result)); assert.equal(result.pending, 0); return result; }

test('installing and reinstalling technical journals preserves every historical business value', async () => {
  const schema = await fixture(); const original = await snapshot(source, schema);
  const owner = await source.connect();
  try { await installMirrorJournal(owner, schema, 'mirror_test', 'mirror_test'); } finally { owner.release(); }
  assert.deepEqual(await snapshot(source, schema), original);
  assert.deepEqual(await snapshot(target, schema), original);
  assert.equal(await pending(schema), 0);
});

test('a committed transaction mirrors related rows, IDs, exact decimals, binary data and defaults', async () => {
  const schema = await fixture(); const tx = await source.connect();
  try {
    await tx.query('BEGIN');
    const parent = await tx.query(`INSERT INTO ${q(schema)}.parent(label,amount,payload,bytes) VALUES('new',9876543210987654321098.76543210,'{"n":12345678901234567890}',decode('abc123','hex')) RETURNING id`);
    await tx.query(`INSERT INTO ${q(schema)}.child(parent_id,code) VALUES($1,'linked')`, [parent.rows[0].id]);
    await tx.query('COMMIT');
  } finally { tx.release(); }
  assert.equal(await pending(schema), 1); await drain(schema);
  assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
  assert.equal((await target.query(`SELECT count(*) FROM ${q(schema)}.child`)).rows[0].count, '1');
  const next = await target.query(`INSERT INTO ${q(schema)}.parent(label) VALUES('next-local') RETURNING id`);
  assert.equal(next.rows[0].id, '3');
});

test('rolled-back source transactions never expose partial rows or queue entries', async () => {
  const schema = await fixture(); const tx = await source.connect();
  try { await tx.query('BEGIN'); await tx.query(`INSERT INTO ${q(schema)}.parent(label) VALUES('aborted')`);
    assert.equal(await pending(schema), 0); await tx.query('ROLLBACK');
  } finally { tx.release(); }
  await drain(schema); assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
});

test('concurrent increments replay in commit order without lost or duplicated values', async () => {
  const schema = await fixture();
  await Promise.all(Array.from({ length: 24 }, async () => { await source.query(`UPDATE ${q(schema)}.parent SET amount=amount+1 WHERE id=1`); }));
  await drain(schema); assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
});

test('unavailable target retains the committed queue and recovers without losing existing data', async () => {
  const schema = await fixture(); await source.query(`UPDATE ${q(schema)}.parent SET amount=amount+7 WHERE id=1`);
  const unavailable = new pg.Pool({ connectionString: 'postgresql://unused:unused@127.0.0.1:1/unavailable', connectionTimeoutMillis: 100 });
  try { const result = await drainMirrorJournal(source, unavailable, schema); assert.ok(result.error); assert.equal(result.pending, 1); }
  finally { await unavailable.end(); }
  assert.equal(await pending(schema), 1); await drain(schema);
  assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
});

test('lost acknowledgement is retried using a durable receipt and never duplicates a booking', async () => {
  const schema = await fixture(); const journal = q(schema + '_mirror');
  await source.query(`UPDATE ${q(schema)}.parent SET amount=amount+11 WHERE id=1`);
  await source.query(`CREATE FUNCTION ${journal}.reject_ack() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic lost acknowledgement'; END $$`);
  await source.query(`CREATE TRIGGER reject_ack BEFORE DELETE ON ${journal}.batch FOR EACH ROW EXECUTE FUNCTION ${journal}.reject_ack()`);
  const first = await drainMirrorJournal(source, target, schema); assert.ok(first.error); assert.equal(first.pending, 1);
  const committed = await snapshot(target, schema);
  assert.deepEqual(committed, await snapshot(source, schema));
  await source.query(`DROP TRIGGER reject_ack ON ${journal}.batch`);
  await drain(schema); assert.deepEqual(await snapshot(target, schema), committed);
  assert.equal((await target.query(`SELECT count(*) FROM ${journal}.receipt`)).rows[0].count, '1');
});

test('divergent target values are preserved and reported instead of overwritten', async () => {
  const schema = await fixture();
  await source.query(`UPDATE ${q(schema)}.parent SET label='source-change' WHERE id=1`);
  await target.query(`UPDATE ${q(schema)}.parent SET label='independent-target-change' WHERE id=1`);
  const before = await snapshot(target, schema); const result = await drainMirrorJournal(source, target, schema);
  assert.equal(result.error, 'DATABASE_MIRROR_DIVERGENT_WRITERS'); assert.equal(result.pending, 1);
  assert.deepEqual(await snapshot(target, schema), before);
});

test('a target constraint failure rolls back the complete batch and its receipt', async () => {
  const schema = await fixture(); const journal = q(schema + '_mirror'); const tx = await source.connect();
  try { await tx.query('BEGIN'); await tx.query(`INSERT INTO ${q(schema)}.parent(label) VALUES('new-first')`);
    await tx.query(`INSERT INTO ${q(schema)}.child(parent_id,code) VALUES(1,'missing-parent-on-target')`); await tx.query('COMMIT');
  } finally { tx.release(); }
  const maintenance = await target.connect();
  try { await maintenance.query('BEGIN'); await maintenance.query("SET LOCAL bonni.mirror_apply='on'");
    await maintenance.query(`DELETE FROM ${q(schema)}.parent WHERE id=1`); await maintenance.query('COMMIT');
  } finally { maintenance.release(); }
  const before = await snapshot(target, schema); const result = await drainMirrorJournal(source, target, schema);
  assert.ok(result.error); assert.equal(await pending(schema), 1);
  assert.deepEqual(await snapshot(target, schema), before);
  assert.equal((await target.query(`SELECT count(*) FROM ${journal}.receipt`)).rows[0].count, '0');
});

test('a fresh worker process resumes the durable journal', async () => {
  const schema = await fixture(); await source.query(`UPDATE ${q(schema)}.parent SET label='after-restart' WHERE id=1`);
  const output: Buffer[] = [];
  const status = await new Promise<number | null>((accept, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../tools/test-mirror-replay.ts', import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, BONNI_MIRROR_TEST_SOURCE_URL: connection('mirror_source'),
        BONNI_MIRROR_TEST_TARGET_URL: connection('mirror_target'), BONNI_MIRROR_TEST_SCHEMA: schema }, stdio: ['ignore','pipe','pipe'],
    });
    child.stdout.on('data', data => output.push(data)); child.stderr.on('data', data => output.push(data));
    child.once('error', reject); child.once('exit', accept);
  });
  assert.equal(status, 0, Buffer.concat(output).toString());
  assert.equal(JSON.parse(Buffer.concat(output).toString()).pending, 0);
  assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
});

test('timestamps compare by normalized UTC row images across different database session time zones', async () => {
  const schema = await fixture();
  const otherZone = new pg.Pool({ connectionString: connection('mirror_source'), options: '-c timezone=Pacific/Honolulu' });
  try { await otherZone.query(`UPDATE ${q(schema)}.parent SET label='other-time-zone' WHERE id=1`); } finally { await otherZone.end(); }
  await drain(schema); assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
});

test('new unprepared business tables are detected before routed writes can silently escape replication', async () => {
  const schema = await fixture(); await assertMirrorJournal(source, schema);
  await source.query(`CREATE TABLE ${q(schema)}.new_table(id text PRIMARY KEY)`);
  await assert.rejects(assertMirrorJournal(source, schema), { code: 'DATABASE_MIRROR_SETUP_REQUIRED' });
});

test('ambiguous nullable unique keys are rejected without changing historical rows', async () => {
  const schema = await fixture(); const original = await snapshot(source, schema);
  await source.query(`CREATE TABLE ${q(schema)}.ambiguous (label text UNIQUE)`);
  await source.query(`INSERT INTO ${q(schema)}.ambiguous VALUES(NULL),(NULL)`);
  const setup = await source.connect();
  try { await assert.rejects(installMirrorJournal(setup, schema, 'mirror_test','mirror_test'), { code: 'DATABASE_MIRROR_TABLE_KEY_REQUIRED' }); }
  finally { setup.release(); }
  assert.deepEqual(await snapshot(source, schema), original);
  assert.equal((await source.query(`SELECT count(*) FROM ${q(schema)}.ambiguous`)).rows[0].count, '2');
});

test('bulk changes and cascading deletes preserve complete related state', async () => {
  const schema = await fixture(); await source.query(`INSERT INTO ${q(schema)}.parent(label) SELECT 'bulk-'||n FROM generate_series(1,10) n`);
  await source.query(`INSERT INTO ${q(schema)}.child(parent_id,code) SELECT id,'child' FROM ${q(schema)}.parent`);
  await drain(schema); await source.query(`DELETE FROM ${q(schema)}.parent WHERE id>1`); await drain(schema);
  assert.deepEqual(await snapshot(target, schema), await snapshot(source, schema));
  assert.equal((await target.query(`SELECT count(*) FROM ${q(schema)}.child`)).rows[0].count, '1');
});


test('local app migration ledgers do not block or overwrite mirrored business data', async () => {
  const schema = await fixture();
  for (const [pool,label] of [[source,'source-local'],[target,'target-local']] as const) {
    for (const table of ['_BonniRuntimeMigration','_bonni_app_schema']) {
      await pool.query(`CREATE TABLE ${q(schema)}.${q(table)} (id text PRIMARY KEY, hash text NOT NULL)`);
      await pool.query(`INSERT INTO ${q(schema)}.${q(table)} VALUES ('own-ledger',$1)`,[label]);
    }
    await assertMirrorJournal(pool,schema);
    const setup=await pool.connect();try{await installMirrorJournal(setup,schema,'mirror_test','mirror_test');}finally{setup.release();}
    await assertMirrorJournal(pool,schema);
  }
  await source.query(`UPDATE ${q(schema)}.parent SET amount=amount+1 WHERE label='existing'`);await drain(schema);
  assert.deepEqual(await snapshot(source,schema),await snapshot(target,schema));
  assert.equal((await target.query(`SELECT hash FROM ${q(schema)}."_BonniRuntimeMigration" WHERE id='own-ledger'`)).rows[0].hash,'target-local');
  await source.query(`CREATE TABLE ${q(schema)}.new_business (id text PRIMARY KEY)`);
  await assert.rejects(assertMirrorJournal(source,schema),{code:'DATABASE_MIRROR_SETUP_REQUIRED'});
});
