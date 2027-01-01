import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { installMirrorJournal, drainMirrorJournal } from '../apps/backend/src/core/database/mirror-journal.ts';

const migration = await readFile(new URL('../apps/backend/ops/migrations/20261224-core-finance-outbox.sql', import.meta.url), 'utf8');
const purchasingMigration = await readFile(new URL('../apps/backend/ops/migrations/20261231-core-finance-purchasing-policy.sql', import.meta.url), 'utf8');
const purchasingProtocols = new Set(['bonni.finance.kontor.purchasing.requested/v1', 'bonni.finance.stueberl.purchasing.updated/v1']);
type OpsMigration = { name: string; sha256: string; sql: string; sourceSql: string };
const { loadOpsMigrations, applyOpsMigrationsToTarget } = await import(new URL('../apps/backend/scripts/database/run-ops-migrations.mjs', import.meta.url).href) as {
  loadOpsMigrations(directory: string): Promise<OpsMigration[]>;
  applyOpsMigrationsToTarget(input: { target: { database: string; connectionString: string; role: string }; migrations: OpsMigration[]; logger: object }): Promise<{ applied: number; skipped: number }>;
};
const password = randomBytes(24).toString('hex');
const connections = new Set<pg.Client>(), pools = new Set<pg.Pool>();
let directory: string, port: number, postgres: EmbeddedPostgres, sequence = 0;
before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'bonni-finance-migration-'));
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'finance_migration_test', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('finance_control');
  const control = await connect('finance_control');
  await control.query('CREATE ROLE core_owner NOLOGIN; CREATE ROLE core_user NOLOGIN; CREATE ROLE other_app_user NOLOGIN');
});
after(async () => {
  await Promise.allSettled([...connections].map(client => client.end()));
  await Promise.allSettled([...pools].map(pool => pool.end()));
  await postgres?.stop().catch(() => undefined); if (directory) await rm(directory, { recursive: true, force: true });
});
function config(database: string) { return { host: '127.0.0.1', port, user: 'finance_migration_test', password, database }; }
async function connect(database: string) { const client = new pg.Client(config(database)); connections.add(client); await client.connect(); return client; }
async function fixture() {
  const name = 'finance_case_' + ++sequence; await postgres.createDatabase(name); const db = await connect(name);
  await db.query(`CREATE SCHEMA core AUTHORIZATION core_owner; GRANT USAGE ON SCHEMA core TO core_user,other_app_user;
    CREATE TYPE core."DomainMessageStatus" AS ENUM ('PENDING','DELIVERING','DELIVERED','REJECTED','FAILED','EXPIRED');
    CREATE TABLE core."DomainMessage" (id TEXT PRIMARY KEY,"correlationId" TEXT NOT NULL,"idempotencyKey" TEXT UNIQUE NOT NULL,
      protocol TEXT NOT NULL,"sourceDomain" TEXT NOT NULL,"targetDomain" TEXT NOT NULL,"sourceRecordId" TEXT,"targetRecordId" TEXT,
      "payloadCiphertext" TEXT,"payloadHash" TEXT NOT NULL,status core."DomainMessageStatus" NOT NULL DEFAULT 'PENDING',
      "initiatedByAccountId" TEXT,"expiresAt" TIMESTAMP(3) NOT NULL,"deliveredAt" TIMESTAMP(3),"rejectedAt" TIMESTAMP(3),
      "failedAt" TIMESTAMP(3),"lastErrorCode" TEXT,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE core."DomainMessageAttempt" (id TEXT PRIMARY KEY,"messageId" TEXT NOT NULL REFERENCES core."DomainMessage"(id) ON DELETE CASCADE,
      "attemptNumber" INTEGER NOT NULL,decision TEXT NOT NULL,"resultCode" TEXT,"resultHash" TEXT,"remoteIdentity" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE("messageId","attemptNumber"));
    CREATE TABLE core."BackgroundPdfTask" (id TEXT PRIMARY KEY);
    CREATE TABLE core.outbox_events ("eventId" TEXT PRIMARY KEY,"recordId" TEXT NOT NULL,
      CONSTRAINT core_outbox_task_fk FOREIGN KEY("recordId") REFERENCES core."BackgroundPdfTask"(id) ON DELETE CASCADE ON UPDATE CASCADE);
    ALTER TABLE core."DomainMessage" OWNER TO core_owner; ALTER TABLE core."DomainMessageAttempt" OWNER TO core_owner;
    ALTER TABLE core."BackgroundPdfTask" OWNER TO core_owner; ALTER TABLE core.outbox_events OWNER TO core_owner;
    GRANT SELECT,INSERT,UPDATE,DELETE ON core."DomainMessage",core."DomainMessageAttempt" TO core_user;
    INSERT INTO core."BackgroundPdfTask" VALUES('old-pdf'); INSERT INTO core.outbox_events VALUES('old-pdf-event','old-pdf');`);
  return { db, name };
}
async function emptyFixture() {
  const name = 'finance_push_' + ++sequence; await postgres.createDatabase(name); const db = await connect(name);
  await db.query('CREATE SCHEMA core AUTHORIZATION core_owner; GRANT USAGE ON SCHEMA core TO core_user');
  return { db, name };
}
async function prismaPush(schema: string, database: string) {
  const cli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url));
  const status = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'db', 'push', '--schema', schema, '--skip-generate'], {
      cwd: path.dirname(schema), env: { ...process.env, DATABASE_URL: database, PRISMA_HIDE_UPDATE_MESSAGE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const collect = (chunk: Buffer) => { if (output.length < 128 * 1024) output += chunk.toString('utf8'); };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const timeout = setTimeout(() => child.kill('SIGTERM'), 30_000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', code => { clearTimeout(timeout); resolve({ code, output }); });
  });
  assert.equal(status.code, 0, status.output.replaceAll(database, '[disposable database]').replaceAll(password, '[test password]'));
}
type Message = { id: string; protocol?: string; source?: string; target?: string; status?: string; ciphertext?: string | null;
  expiresAt?: Date; updatedAt?: Date; createdAt?: Date; error?: string | null; origin?: string };
const utcTimestamp = (value: Date) => value.toISOString().replace(/Z$/, '');
async function message(db: pg.Client, input: Message) {
  const values: unknown[] = [input.id, 'correlation:' + input.id, 'key:' + input.id,
    input.protocol || 'bonni.finance.kontor.receivable.requested/v2', input.source || 'stueberl', input.target || 'kontor',
    'record:' + input.id, input.ciphertext === undefined ? 'opaque-synthetic-ciphertext' : input.ciphertext, 'a'.repeat(64),
    input.status || 'PENDING', utcTimestamp(input.expiresAt || new Date(Date.now() + 86_400_000)), utcTimestamp(input.updatedAt || new Date()), input.error || null];
  if (input.origin !== undefined) values.push(input.origin);
  if (input.createdAt !== undefined) values.push(utcTimestamp(input.createdAt));
  await db.query(`INSERT INTO core."DomainMessage"(id,"correlationId","idempotencyKey",protocol,"sourceDomain","targetDomain",
    "sourceRecordId","payloadCiphertext","payloadHash",status,"expiresAt","updatedAt","lastErrorCode"${input.origin === undefined ? '' : ',"originRequestId"'}${input.createdAt === undefined ? '' : ',"createdAt"'})
    VALUES(${values.map((_, i) => '$' + (i + 1)).join(',')})`, values);
}
async function count(db: pg.Client, table: string) { return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.${table}`)).rows[0]!.n; }
async function backfill(db: pg.Client, size = 1000) {
  await db.query('BEGIN');
  try {
    await db.query("SET LOCAL statement_timeout='1s'; SET LOCAL lock_timeout='1s'");
    const result = await db.query<{ n: number }>('SELECT core.backfill_finance_outbox_events($1)::int AS n', [size]);
    await db.query('COMMIT'); return result.rows[0]!.n;
  } catch (error) { await db.query('ROLLBACK'); throw error; }
}

test('finance expand is repeatable, preserves historical public evidence and the PDF FK, and grants only Core', async () => {
  const { db, name } = await fixture();
  await message(db, { id: 'historical' });
  await db.query(`INSERT INTO core."DomainMessageAttempt"(id,"messageId","attemptNumber",decision) VALUES('old-attempt','historical',1,'FAILED')`);
  const before = (await db.query('SELECT * FROM core."DomainMessage"')).rows;
  const attempts = (await db.query('SELECT * FROM core."DomainMessageAttempt"')).rows;
  const pdfFk = async () => (await db.query(`SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='core_outbox_task_fk'`)).rows;
  const originalPdfFk = await pdfFk();
  await db.query('ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO other_app_user; ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO other_app_user');
  await db.query(migration); await db.query(migration);
  assert.deepEqual((await db.query('SELECT * FROM core."DomainMessage"')).rows.map(({ originRequestId: _, ...row }) => row), before);
  assert.deepEqual((await db.query('SELECT * FROM core."DomainMessageAttempt"')).rows, attempts);
  assert.deepEqual(await pdfFk(), originalPdfFk); assert.equal(await count(db, 'outbox_events'), 1);
  assert.equal(await count(db, 'finance_outbox_events'), 0, 'DDL must not run a historical data scan');
  const core = await connect(name); await core.query('SET ROLE core_user');
  await message(core, { id: 'old-writer' }); assert.equal(await count(core, 'finance_outbox_events'), 1);
  const foreign = await connect(name); await foreign.query('SET ROLE other_app_user');
  for (const sql of ['SELECT * FROM core.finance_outbox_events', 'SELECT * FROM core.finance_outbox_attempts',
    'SELECT core.backfill_finance_outbox_events(1000)', "SELECT core.ensure_finance_outbox_message('old-writer')",
    "SELECT * FROM core.finance_outbox_policy('bonni.finance.kontor.receivable.requested/v2')"]) {
    await assert.rejects(foreign.query(sql), (error: unknown) => (error as { code?: string }).code === '42501');
  }
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE n.nspname='core'
    AND c.relname IN ('finance_outbox_events','finance_outbox_attempts') AND a.grantee=0`)).rows[0].n, 0);
});

test('old and new writers share one atomic intent; intent failure rolls the message back', async () => {
  const { db } = await fixture(); await db.query(migration);
  await db.query('BEGIN'); await message(db, { id: 'rolled-back' });
  assert.equal(await count(db, 'finance_outbox_events'), 1); await db.query('ROLLBACK');
  assert.equal(await count(db, 'finance_outbox_events'), 0); assert.equal(await count(db, '"DomainMessage"'), 0);
  await db.query(`CREATE FUNCTION core.reject_finance_intent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_INTENT_FAILURE'; END $$;
    CREATE TRIGGER reject_finance_intent BEFORE INSERT ON core.finance_outbox_events FOR EACH ROW EXECUTE FUNCTION core.reject_finance_intent()`);
  await assert.rejects(message(db, { id: 'intent-failure' })); assert.equal(await count(db, '"DomainMessage"'), 0);
  await db.query('DROP TRIGGER reject_finance_intent ON core.finance_outbox_events; DROP FUNCTION core.reject_finance_intent()');
  const origin = randomUUID(); await message(db, { id: 'new-writer', origin });
  await db.query("SELECT core.ensure_finance_outbox_message('new-writer')");
  const event = (await db.query('SELECT * FROM core.finance_outbox_events')).rows[0];
  assert.equal(event.eventId, 'new-writer'); assert.equal(event.recordId, 'new-writer'); assert.equal(event.sourceModule, 'app.stueberlapp');
  assert.equal(event.channel, 'FINANCE_SYNC'); assert.equal(event.contractVersion, 'bonni.domain-messages/v1');
  assert.equal(event.aggregateId, 'record:new-writer'); assert.equal(event.originRequestId, origin);
  assert.equal(await count(db, 'finance_outbox_events'), 1); assert.equal(await count(db, '"DomainMessageAttempt"'), 0);
  await db.query('BEGIN'); await db.query(`UPDATE core."DomainMessage" SET "payloadHash"=$1 WHERE id='new-writer'`, ['b'.repeat(64)]);
  await assert.rejects(db.query("SELECT core.ensure_finance_outbox_message('new-writer')"), (error: unknown) => (error as { code?: string }).code === '23505');
  await db.query('ROLLBACK'); assert.equal((await db.query('SELECT "contentHash" FROM core.finance_outbox_events')).rows[0].contentHash, 'a'.repeat(64));
});

test('backfill uses bounded anti-join pages, skips locked rows, and leaves expired or terminal evidence untouched', async () => {
  const { db, name } = await fixture();
  await db.query(`INSERT INTO core."DomainMessage"(id,"correlationId","idempotencyKey",protocol,"sourceDomain","targetDomain","payloadCiphertext","payloadHash","expiresAt")
    SELECT 'pending-'||lpad(i::text,5,'0'),'correlation-'||i,'key-'||i,'bonni.finance.kontor.receivable.requested/v2','stueberl','kontor','opaque','hash',CURRENT_TIMESTAMP+INTERVAL '1 day'
    FROM generate_series(1,2407) AS i`);
  await message(db, { id: 'terminal-delivered', status: 'DELIVERED', ciphertext: null });
  await message(db, { id: 'durable-expired', status: 'EXPIRED', ciphertext: null, expiresAt: new Date(0) });
  await message(db, { id: 'temporary-expired', protocol: 'bonni.finance.kontor.history.page/v1', expiresAt: new Date(0) });
  await message(db, { id: 'temporary-exhausted', protocol: 'bonni.finance.kontor.history.page/v1', status: 'FAILED', error: 'DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED' });
  await message(db, { id: 'unknown', protocol: 'synthetic.unknown/v1' }); await message(db, { id: 'wrong-owner', source: 'hocket' });
  await db.query(migration); const before = await count(db, '"DomainMessage"');
  const locked = await connect(name); await locked.query('BEGIN'); await locked.query(`SELECT id FROM core."DomainMessage" WHERE id='pending-00001' FOR UPDATE`);
  assert.equal(await backfill(db, 100000), 1000); assert.equal(await count(db, 'finance_outbox_events'), 1000);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM core.finance_outbox_events WHERE "recordId"='pending-00001'`)).rows[0].n, 0);
  await locked.query('ROLLBACK');
  assert.equal(await backfill(db), 1000); assert.equal(await backfill(db), 407); assert.equal(await backfill(db), 0);
  assert.equal(await count(db, '"DomainMessage"'), before); assert.equal(await count(db, 'finance_outbox_events'), 2407);
  assert.equal(await count(db, '"DomainMessageAttempt"'), 0);
});

test('legacy reactivation preserves event identity and active leases without reviving temporary terminal work', async () => {
  const { db } = await fixture(); await db.query(migration);
  await message(db, { id: 'legacy-failed', status: 'FAILED' });
  await db.query(`UPDATE core.finance_outbox_events SET status='REJECTED' WHERE "recordId"='legacy-failed';
    UPDATE core."DomainMessage" SET status='PENDING' WHERE id='legacy-failed'`);
  assert.equal((await db.query(`SELECT status FROM core.finance_outbox_events WHERE "recordId"='legacy-failed'`)).rows[0].status, 'PENDING');
  const lease = randomUUID(); await db.query(`UPDATE core.finance_outbox_events SET status='LEASED',"leaseToken"=$1,"leaseUntil"=CURRENT_TIMESTAMP+INTERVAL '1 hour',"attemptCount"=3 WHERE "recordId"='legacy-failed'`, [lease]);
  await db.query(`UPDATE core."DomainMessage" SET status='FAILED' WHERE id='legacy-failed'; UPDATE core."DomainMessage" SET status='PENDING' WHERE id='legacy-failed'`);
  const leased = (await db.query(`SELECT status,"leaseToken","attemptCount" FROM core.finance_outbox_events WHERE "recordId"='legacy-failed'`)).rows[0];
  assert.deepEqual(leased, { status: 'LEASED', leaseToken: lease, attemptCount: 3 });
  await message(db, { id: 'durable-expired', status: 'EXPIRED', ciphertext: null, expiresAt: new Date(0) });
  assert.equal(await backfill(db), 0);
  await db.query(`UPDATE core."DomainMessage" SET status='PENDING',"payloadCiphertext"='exact-owning-replay',"expiresAt"=CURRENT_TIMESTAMP+INTERVAL '1 day' WHERE id='durable-expired'`);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM core.finance_outbox_events WHERE "recordId"='durable-expired'`)).rows[0].n, 1);
  await message(db, { id: 'temporary-expired', protocol: 'bonni.finance.kontor.history.page/v1', status: 'EXPIRED' });
  await db.query(`UPDATE core."DomainMessage" SET status='PENDING' WHERE id='temporary-expired'`);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM core.finance_outbox_events WHERE "recordId"='temporary-expired'`)).rows[0].n, 0);
  const updatedAt = new Date(Date.now() - 60_000); await message(db, { id: 'old-delivering', status: 'DELIVERING', updatedAt });
  const deferred = (await db.query(`SELECT status,(EXTRACT(EPOCH FROM ("nextAttemptAt" AT TIME ZONE 'UTC'))*1000)::float8 AS next_ms
    FROM core.finance_outbox_events WHERE "recordId"='old-delivering'`)).rows[0];
  assert.equal(deferred.status, 'RETRY'); assert.ok(Math.abs(deferred.next_ms - updatedAt.getTime() - 300_000) <= 1);
});

test('technical attempts use separate identities and preserve public attempt decisions and FK cleanup', async () => {
  const { db } = await fixture(); await db.query(migration); await message(db, { id: 'attempt-message' });
  const id = randomUUID(), lease = randomUUID();
  await db.query('INSERT INTO core.finance_outbox_attempts(id,"eventId","leaseToken","attemptNumber") VALUES($1,$2,$3,1)', [id, 'attempt-message', lease]);
  assert.equal(await count(db, '"DomainMessageAttempt"'), 0);
  await db.query('ALTER TABLE core.finance_outbox_attempts DROP CONSTRAINT core_finance_outbox_attempt_identity_check; ALTER TABLE core.finance_outbox_attempts DROP CONSTRAINT core_finance_outbox_attempt_number_check');
  await db.query(migration);
  const collision = randomUUID();
  await assert.rejects(db.query('INSERT INTO core.finance_outbox_attempts(id,"eventId","leaseToken","attemptNumber") VALUES($1::uuid,$2,$1::text,2)', [collision, 'attempt-message']), (error: unknown) => (error as { code?: string }).code === '23514');
  await db.query(`INSERT INTO core."DomainMessageAttempt"(id,"messageId","attemptNumber",decision) VALUES('public-attempt','attempt-message',1,'DELIVERED');
    UPDATE core.finance_outbox_attempts SET status='DELIVERED',"messageAttemptId"='public-attempt',"finishedAt"=CURRENT_TIMESTAMP`);
  assert.equal((await db.query('SELECT decision FROM core."DomainMessageAttempt"')).rows[0].decision, 'DELIVERED');
  await db.query(`DELETE FROM core."DomainMessageAttempt" WHERE id='public-attempt'`);
  assert.equal((await db.query('SELECT "messageAttemptId" FROM core.finance_outbox_attempts')).rows[0].messageAttemptId, null);
  await db.query(`DELETE FROM core."DomainMessage" WHERE id='attempt-message'`);
  assert.equal(await count(db, 'finance_outbox_events'), 0); assert.equal(await count(db, 'finance_outbox_attempts'), 0);
});

test('DDL lock and separate backfill statement deadlines are enforced without partial work', async () => {
  const { db, name } = await fixture(); await message(db, { id: 'bounded' }); await db.query(migration);
  const locked = await connect(name); await locked.query('BEGIN; LOCK TABLE core."DomainMessage" IN ACCESS EXCLUSIVE MODE');
  const started = Date.now(); await assert.rejects(db.query(migration), (error: unknown) => (error as { code?: string }).code === '55P03');
  assert.ok(Date.now() - started < 2500); await db.query('ROLLBACK'); await locked.query('ROLLBACK');
  await db.query(`CREATE FUNCTION core.delay_finance_intent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(2); RETURN NEW; END $$;
    CREATE TRIGGER delay_finance_intent BEFORE INSERT ON core.finance_outbox_events FOR EACH ROW EXECUTE FUNCTION core.delay_finance_intent()`);
  const backfillStarted = Date.now(); await assert.rejects(backfill(db), (error: unknown) => (error as { code?: string }).code === '57014');
  assert.ok(Date.now() - backfillStarted < 2000); assert.equal(await count(db, 'finance_outbox_events'), 0);
  await db.query('DROP TRIGGER delay_finance_intent ON core.finance_outbox_events; DROP FUNCTION core.delay_finance_intent()');
  assert.equal(await backfill(db), 1);
});

test('mirror replay keeps parent-child ordering and never derives an independent secondary writer', async () => {
  const source = await fixture(), target = await fixture();
  for (const item of [source, target]) {
    await item.db.query(migration); await installMirrorJournal(item.db, 'core', 'core_owner', 'core_user');
  }
  const sourcePool = new pg.Pool(config(source.name)), targetPool = new pg.Pool(config(target.name)); pools.add(sourcePool); pools.add(targetPool);
  const drain = async () => { const result = await drainMirrorJournal(sourcePool, targetPool, 'core'); assert.equal(result.error, null, JSON.stringify(result)); assert.equal(result.pending, 0); };
  await message(source.db, { id: 'mirrored-message', origin: randomUUID() }); await drain();
  for (const table of ['"DomainMessage"', 'finance_outbox_events']) assert.deepEqual((await target.db.query('SELECT * FROM core.' + table)).rows, (await source.db.query('SELECT * FROM core.' + table)).rows);
  assert.equal((await target.db.query('SELECT count(*)::int AS n FROM core_mirror.batch')).rows[0].n, 0);
  const attempt = randomUUID(), lease = randomUUID();
  await source.db.query('BEGIN');
  await source.db.query(`UPDATE core.finance_outbox_events SET status='LEASED',"leaseToken"=$1,"leaseUntil"=CURRENT_TIMESTAMP+INTERVAL '1 minute',"attemptCount"=1`, [lease]);
  await source.db.query('INSERT INTO core.finance_outbox_attempts(id,"eventId","leaseToken","attemptNumber") VALUES($1,$2,$3,1)', [attempt, 'mirrored-message', lease]);
  await source.db.query('COMMIT'); await drain();
  assert.deepEqual((await target.db.query('SELECT * FROM core.finance_outbox_attempts')).rows, (await source.db.query('SELECT * FROM core.finance_outbox_attempts')).rows);
  assert.equal((await target.db.query('SELECT count(*)::int AS n FROM core_mirror.batch')).rows[0].n, 0);
});

test('SQL policy matches all twenty existing protocol owners and keeps only history temporary', async () => {
  const { db } = await fixture(); await db.query(migration);
  const source = await readFile(new URL('../apps/backend/src/core/domain-messages/domain-message-runtime.ts', import.meta.url), 'utf8');
  const policyBlock = source.slice(source.indexOf('const protocolPolicies:'), source.indexOf('type DomainMessageHandlerInput'));
  const allPolicies = [...policyBlock.matchAll(/protocol:\s*"([^"]+)"[\s\S]*?sourceModule:\s*"([^"]+)"[\s\S]*?sourceDomain:\s*"([^"]+)"[\s\S]*?targetModule:\s*"[^"]+"[\s\S]*?targetDomain:\s*"([^"]+)"/g)];
  // The already-applied migration remains byte-exact and retains its twenty
  // original owners. The append-only purchasing expansion is tested below.
  const policies = allPolicies.filter(match => !purchasingProtocols.has(match[1]!));
  assert.equal(policies.length, 20);
  for (const match of policies) {
    const protocol = match[1]!;
    const rows = await db.query('SELECT * FROM core.finance_outbox_policy($1)', [protocol]);
    assert.deepEqual(rows.rows, [{ sourceModule: match[2], sourceDomain: match[3], targetDomain: match[4],
      durable: !['bonni.finance.stueberl.history.requested/v1', 'bonni.finance.kontor.history.page/v1'].includes(protocol) }]);
  }
});

test('purchasing expansion preserves old policies, rows and privileges and adds exactly two durable owners', async () => {
  const { db } = await fixture(); await db.query(migration); await message(db, { id: 'preserved' });
  const snapshot = async () => ({ messages: (await db.query('SELECT * FROM core."DomainMessage" ORDER BY id')).rows,
    events: (await db.query('SELECT * FROM core.finance_outbox_events ORDER BY "eventId"')).rows,
    identity: (await db.query(`SELECT oid,proowner,proacl::text,prosecdef,provolatile,proconfig FROM pg_proc WHERE oid='core.finance_outbox_policy(text)'::regprocedure`)).rows });
  const source = await readFile(new URL('../apps/backend/src/core/domain-messages/domain-message-runtime.ts', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('const protocolPolicies:'), source.indexOf('type DomainMessageHandlerInput'));
  const policies = [...block.matchAll(/protocol:\s*"([^"]+)"[\s\S]*?sourceModule:\s*"([^"]+)"[\s\S]*?sourceDomain:\s*"([^"]+)"[\s\S]*?targetModule:\s*"[^"]+"[\s\S]*?targetDomain:\s*"([^"]+)"/g)];
  assert.equal(policies.length, 22); assert.equal(policies.filter(p => purchasingProtocols.has(p[1]!)).length, 2);
  const policy = async (name: string) => (await db.query('SELECT * FROM core.finance_outbox_policy($1)', [name])).rows;
  const before = await snapshot(), old = new Map<string, unknown>();
  for (const p of policies) if (!purchasingProtocols.has(p[1]!)) old.set(p[1]!, await policy(p[1]!));
  await db.query(purchasingMigration); await db.query(purchasingMigration); assert.deepEqual(await snapshot(), before);
  for (const p of policies) { const actual = await policy(p[1]!); assert.deepEqual(actual, [{ sourceModule: p[2], sourceDomain: p[3], targetDomain: p[4], durable: !['bonni.finance.stueberl.history.requested/v1', 'bonni.finance.kontor.history.page/v1'].includes(p[1]!) }]); if (old.has(p[1]!)) assert.deepEqual(actual, old.get(p[1]!)); }
  for (const name of ['synthetic.unknown/v1', 'bonni.finance.kontor.purchasing.requested/v2', 'bonni.finance.stueberl.purchasing.updated/v2']) assert.deepEqual(await policy(name), []);
  for (const [i, p] of policies.filter(p => purchasingProtocols.has(p[1]!)).entries()) await message(db, { id: 'purchase-' + i, protocol: p[1]!, source: p[3]!, target: p[4]!, expiresAt: new Date(0) });
  await message(db, { id: 'purchase-wrong-owner', protocol: 'bonni.finance.kontor.purchasing.requested/v1', source: 'hocket' });
  const captured = (await db.query(`SELECT "recordId","sourceModule",target,status FROM core.finance_outbox_events WHERE "recordId" LIKE 'purchase-%' ORDER BY "recordId"`)).rows;
  assert.deepEqual(captured, policies.filter(p => purchasingProtocols.has(p[1]!)).map((p, i) => ({ recordId: 'purchase-' + i, sourceModule: p[2], target: p[1], status: 'PENDING' })));
});

for (const timezone of ['UTC', 'Europe/Berlin', 'America/New_York']) {
  test(`UTC timestamps keep native publish, trigger, backfill, age and legacy delays correct in ${timezone}`, async () => {
    const { db } = await fixture();
    await db.query("SELECT set_config('TimeZone',$1,false)", [timezone]);
    const agedAt = new Date(Date.now() - 6 * 60_000), deliveringAt = new Date(Date.now() - 60_000), failedAt = new Date();
    await message(db, { id: 'legacy-aged', createdAt: agedAt });
    await message(db, { id: 'legacy-delivering', status: 'DELIVERING', updatedAt: deliveringAt });
    await message(db, { id: 'legacy-failed', status: 'FAILED', updatedAt: failedAt });
    await message(db, { id: 'history-live', protocol: 'bonni.finance.kontor.history.page/v1', expiresAt: new Date(Date.now() + 300_000) });
    await message(db, { id: 'history-expired', protocol: 'bonni.finance.kontor.history.page/v1', expiresAt: new Date(Date.now() - 300_000) });
    await message(db, { id: 'native-default' });
    await db.query(migration);
    // Simulate existing PrismaPush-created defaults, then rerun the expand.
    // CREATE TABLE IF NOT EXISTS alone must not leave the local-time defaults.
    await db.query(`ALTER TABLE core."DomainMessage" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP,
        ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
      ALTER TABLE core."DomainMessageAttempt" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
      ALTER TABLE core.finance_outbox_events ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP,
        ALTER COLUMN "nextAttemptAt" SET DEFAULT CURRENT_TIMESTAMP;
      ALTER TABLE core.finance_outbox_attempts ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP`);
    await db.query(migration);
    const beforeInsert = Date.now();
    // No createdAt/updatedAt values: exercise the actual database defaults.
    await db.query(`INSERT INTO core."DomainMessage"(id,"correlationId","idempotencyKey",protocol,"sourceDomain","targetDomain",
      "payloadCiphertext","payloadHash","expiresAt") VALUES('trigger-default','correlation-default','key-default',
      'bonni.finance.kontor.receivable.requested/v2','stueberl','kontor','opaque','hash',$1::timestamp)`,
      [utcTimestamp(new Date(Date.now() + 86_400_000))]);
    // The existing parent predates the bridge; this is the native upsert's
    // table-default path, independent of ensure_finance_outbox_message().
    await db.query(`INSERT INTO core.finance_outbox_events("eventId","sourceModule",channel,target,"contractVersion","idempotencyKey",
      "contentHash","recordId",domain,"aggregateId") VALUES('native-default','app.stueberlapp','FINANCE_SYNC',
      'bonni.finance.kontor.receivable.requested/v2','bonni.domain-messages/v1','key:native-default',$1,'native-default','core','record:native-default')`, ['a'.repeat(64)]);
    assert.equal(await backfill(db), 4);
    type Timing = { recordId: string; created_ms: number; next_ms: number; due: boolean; age_ms: number };
    const events = (await db.query<Timing>(`SELECT "recordId",
      (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 AS created_ms,
      (EXTRACT(EPOCH FROM ("nextAttemptAt" AT TIME ZONE 'UTC'))*1000)::float8 AS next_ms,
      "nextAttemptAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS due,
      (EXTRACT(EPOCH FROM ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-"createdAt"))*1000)::float8 AS age_ms
      FROM core.finance_outbox_events`)).rows;
    const byId = new Map(events.map(row => [row.recordId, row]));
    for (const id of ['trigger-default', 'native-default', 'legacy-aged', 'history-live']) assert.equal(byId.get(id)?.due, true, `${timezone}: ${id} is immediately due`);
    assert.equal(byId.has('history-expired'), false, `${timezone}: expired history is not revived`);
    for (const id of ['trigger-default', 'native-default']) assert.ok(byId.get(id)!.created_ms >= beforeInsert - 5 && byId.get(id)!.created_ms <= Date.now() + 5, `${timezone}: ${id} default is UTC`);
    assert.equal(byId.get('legacy-aged')!.created_ms, agedAt.getTime());
    assert.ok(byId.get('legacy-aged')!.age_ms > 300_000 && byId.get('legacy-aged')!.age_ms < 390_000, `${timezone}: original age exceeds five minutes`);
    assert.ok(Math.abs(byId.get('legacy-delivering')!.next_ms - deliveringAt.getTime() - 300_000) <= 1, `${timezone}: legacy lease is five minutes`);
    assert.ok(Math.abs(byId.get('legacy-failed')!.next_ms - failedAt.getTime() - 30_000) <= 1, `${timezone}: legacy cooldown is thirty seconds`);
    const selected = (await db.query<{ recordId: string }>(`SELECT "recordId" FROM core.finance_outbox_events
      WHERE status IN ('PENDING','RETRY') AND "nextAttemptAt" <= $1::timestamp`, [utcTimestamp(new Date())])).rows.map(row => row.recordId);
    for (const id of ['trigger-default', 'native-default', 'legacy-aged', 'history-live']) assert.ok(selected.includes(id), `${timezone}: Prisma-style now selects ${id}`);
    assert.equal(selected.includes('legacy-delivering'), false); assert.equal(selected.includes('legacy-failed'), false);
    const defaults = (await db.query<{ created_ms: number; updated_ms: number }>(`SELECT
      (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 AS created_ms,
      (EXTRACT(EPOCH FROM ("updatedAt" AT TIME ZONE 'UTC'))*1000)::float8 AS updated_ms FROM core."DomainMessage" WHERE id='trigger-default'`)).rows[0]!;
    assert.equal(defaults.created_ms, byId.get('trigger-default')!.created_ms);
    assert.ok(defaults.updated_ms >= beforeInsert - 5 && defaults.updated_ms <= Date.now() + 5);
    const technicalId = randomUUID(), lease = randomUUID(), beforeProof = Date.now();
    await db.query(`INSERT INTO core."DomainMessageAttempt"(id,"messageId","attemptNumber",decision) VALUES('timezone-proof','trigger-default',1,'DELIVERED')`);
    await db.query(`INSERT INTO core.finance_outbox_attempts(id,"eventId","leaseToken","attemptNumber") VALUES($1,'native-default',$2,1)`, [technicalId, lease]);
    const proofTimes = (await db.query<{ created_ms: number }>(`SELECT (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 AS created_ms
      FROM core."DomainMessageAttempt" WHERE id='timezone-proof' UNION ALL
      SELECT (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 AS created_ms FROM core.finance_outbox_attempts WHERE id=$1::uuid`, [technicalId])).rows;
    assert.equal(proofTimes.length, 2);
    assert.ok(proofTimes.every(row => row.created_ms >= beforeProof - 5 && row.created_ms <= Date.now() + 5), `${timezone}: both proof defaults use UTC`);
  });
}

test('real PrismaPush after the applied Ops migration preserves all six UTC defaults and the bridge', { timeout: 90_000 }, async () => {
  const { db, name } = await emptyFixture();
  const runtime = await readFile(new URL('../apps/backend/prisma/domains/system/core/runtime.prisma', import.meta.url), 'utf8');
  const extract = (kind: 'model' | 'enum', model: string) => {
    const block = runtime.match(new RegExp(`^${kind} ${model}\\s*\\{[\\s\\S]*?^\\}`, 'm'))?.[0];
    assert.ok(block, `actual ${model} definition is present`); return block;
  };
  const schemaDirectory = path.join(directory, 'push-schema-' + sequence), opsDirectory = path.join(schemaDirectory, 'ops');
  await mkdir(opsDirectory, { recursive: true, mode: 0o700 });
  const schemaFile = path.join(schemaDirectory, 'schema.prisma');
  const schema = 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n\n'
    + extract('enum', 'DomainMessageStatus') + '\n\n'
    + ['DomainMessage', 'DomainMessageAttempt', 'FinanceOutboxEvent', 'FinanceOutboxAttempt'].map(model => extract('model', model)).join('\n\n');
  await writeFile(schemaFile, schema, { mode: 0o600 });
  const connectionString = `postgresql://finance_migration_test:${password}@127.0.0.1:${port}/${name}`, prismaDatabase = connectionString + '?schema=core';
  await prismaPush(schemaFile, prismaDatabase);
  await db.query('ALTER TABLE core."DomainMessage" OWNER TO core_owner; ALTER TABLE core."DomainMessageAttempt" OWNER TO core_owner');
  await message(db, { id: 'push-native-parent' });
  await writeFile(path.join(opsDirectory, '20261224-core-finance-outbox.sql'), migration, { mode: 0o600 });
  const migrations = await loadOpsMigrations(opsDirectory), target = { database: name, connectionString, role: 'primary' };
  assert.deepEqual(await applyOpsMigrationsToTarget({ target, migrations, logger: {} }), { applied: 1, skipped: 0 });
  await message(db, { id: 'push-preserved', origin: randomUUID() });
  const preserved = (await db.query('SELECT * FROM core."DomainMessage" ORDER BY id')).rows;
  await prismaPush(schemaFile, prismaDatabase);
  // Inspect immediately, BEFORE any later Ops call can repair a reset default.
  const defaults = (await db.query<{ table_name: string; column_name: string; expression: string; type: string }>(`SELECT c.relname AS table_name,a.attname AS column_name,
    pg_get_expr(d.adbin,d.adrelid) AS expression,format_type(a.atttypid,a.atttypmod) AS type
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname='core' AND
    ((c.relname='DomainMessage' AND a.attname IN ('createdAt','updatedAt')) OR
     (c.relname='DomainMessageAttempt' AND a.attname='createdAt') OR
     (c.relname='finance_outbox_events' AND a.attname IN ('createdAt','nextAttemptAt')) OR
     (c.relname='finance_outbox_attempts' AND a.attname='createdAt'))`)).rows;
  assert.equal(defaults.length, 6);
  assert.ok(defaults.every(value => value.expression.includes('UTC') && value.type.includes('without time zone')), JSON.stringify(defaults));
  assert.deepEqual((await db.query('SELECT * FROM core."DomainMessage" ORDER BY id')).rows, preserved);
  assert.equal(await count(db, 'finance_outbox_events'), 1);
  await db.query("SELECT set_config('TimeZone','Europe/Berlin',false)");
  const born = Date.now();
  await db.query(`INSERT INTO core."DomainMessage"(id,"correlationId","idempotencyKey",protocol,"sourceDomain","targetDomain",
    "payloadCiphertext","payloadHash","expiresAt") VALUES('push-fresh','push-correlation','push-key',
    'bonni.finance.kontor.receivable.requested/v2','stueberl','kontor','opaque','hash',$1::timestamp)`, [utcTimestamp(new Date(Date.now() + 86_400_000))]);
  await db.query(`INSERT INTO core.finance_outbox_events("eventId","sourceModule",channel,target,"contractVersion","idempotencyKey",
    "contentHash","recordId",domain) VALUES('push-native-parent','app.stueberlapp','FINANCE_SYNC','bonni.finance.kontor.receivable.requested/v2',
    'bonni.domain-messages/v1','key:push-native-parent',$1,'push-native-parent','core')`, ['a'.repeat(64)]);
  // PostgreSQL TIMESTAMP(3) rounds sub-milliseconds, whereas Date truncates
  // them. Let that single millisecond elapse before the unchanged due check;
  // the existing five-millisecond UTC/default bounds still apply below.
  await new Promise<void>(resolve => setTimeout(resolve, 1));
  const pending = (await db.query<{ recordId: string }>(`SELECT "recordId" FROM core.finance_outbox_events WHERE status='PENDING'
    AND "nextAttemptAt" <= $1::timestamp AND "recordId" IN ('push-fresh','push-native-parent')`, [utcTimestamp(new Date())])).rows;
  assert.equal(pending.length, 2, 'both trigger and native default paths are immediately due after the second push');
  const attempt = randomUUID(), lease = randomUUID();
  await db.query(`INSERT INTO core."DomainMessageAttempt"(id,"messageId","attemptNumber",decision) VALUES('push-proof','push-fresh',1,'FAILED')`);
  await db.query(`INSERT INTO core.finance_outbox_attempts(id,"eventId","leaseToken","attemptNumber") VALUES($1,'push-native-parent',$2,1)`, [attempt, lease]);
  const times = (await db.query<{ milliseconds: number }>(`SELECT (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 AS milliseconds FROM core."DomainMessage" WHERE id='push-fresh'
    UNION ALL SELECT (EXTRACT(EPOCH FROM ("updatedAt" AT TIME ZONE 'UTC'))*1000)::float8 FROM core."DomainMessage" WHERE id='push-fresh'
    UNION ALL SELECT (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 FROM core."DomainMessageAttempt" WHERE id='push-proof'
    UNION ALL SELECT (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 FROM core.finance_outbox_events WHERE "recordId"='push-native-parent'
    UNION ALL SELECT (EXTRACT(EPOCH FROM ("nextAttemptAt" AT TIME ZONE 'UTC'))*1000)::float8 FROM core.finance_outbox_events WHERE "recordId"='push-native-parent'
    UNION ALL SELECT (EXTRACT(EPOCH FROM ("createdAt" AT TIME ZONE 'UTC'))*1000)::float8 FROM core.finance_outbox_attempts WHERE id=$1::uuid`, [attempt])).rows;
  assert.equal(times.length, 6); assert.ok(times.every(row => row.milliseconds >= born - 5 && row.milliseconds <= Date.now() + 5), JSON.stringify(times));
  assert.deepEqual(await applyOpsMigrationsToTarget({ target, migrations, logger: {} }), { applied: 0, skipped: 1 }, 'the already applied Ops migration is not rerun after PrismaPush');
});
