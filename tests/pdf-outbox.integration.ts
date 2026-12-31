import assert from 'node:assert/strict';
import test from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import { Client } from 'pg';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createOutboxDispatcher, outboxBackoffMs } from '@bonni/outbox';
import { createPrismaPdfTaskStore } from '../apps/backend/dist/core/background-jobs/prisma-pdf-store.js';
import { createPdfQueue, PDF_QUEUE, type PdfTask } from '../apps/backend/dist/core/background-jobs/pdf-queue.js';
const destination = { channel: 'BULLMQ_PDF' as const, target: PDF_QUEUE };
const owner = 'outbox-alice', originRequestId = 'outbox-synthetic-request';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function until(check: () => Promise<boolean>, label: string) {
  const end = Date.now() + 15_000;
  while (Date.now() < end) { if (await check()) return; await new Promise(done => setTimeout(done, 20)); }
  assert.fail('Timed out: ' + label);
}
async function freePort() {
  const server = createServer();
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done())); return port;
}
async function startRedis(binary: string, directory: string) {
  const port = await freePort();
  const child = spawn(binary, ['--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no', '--dir', directory], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((done, fail) => {
    let output = ''; const timer = setTimeout(() => fail(Error('OUTBOX_REDIS_START_TIMEOUT')), 10_000);
    child.stdout.on('data', chunk => { output += String(chunk); if (output.includes('Ready to accept connections')) { clearTimeout(timer); done(); } });
    child.stderr.resume();
    child.once('error', error => { clearTimeout(timer); fail(error); });
    child.once('exit', () => { clearTimeout(timer); fail(Error('OUTBOX_REDIS_START_FAILED')); });
  }); return { child, port };
}
async function stopChild(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited;
}
function task(label: string): PdfTask {
  return { id: digest(label), requestedBy: owner, documentId: label, sourceVersion: 'v1', operation: 'pdf', status: 'PENDING', attemptCount: 0,
    leaseToken: null, resultRef: null, originRequestId, processorKey: 'bonni.test.pdf-outbox/v1', descriptorHash: digest('descriptor:' + label),
    descriptorCiphertext: 'opaque-test-descriptor', authorizationCiphertext: 'opaque-test-session', authorizationRevision: 0 };
}
test('Core PDF transport shares the durable outbox engine and real SQL/Redis failure boundaries', { timeout: 180_000 }, async t => {
  const binary = process.env.BONNI_TEST_REDIS_BINARY;
  assert.ok(binary && path.isAbsolute(binary), 'BONNI_TEST_REDIS_BINARY must identify the disposable test Redis binary.');
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-pdf-outbox-'));
  const password = randomBytes(24).toString('hex'), port = await freePort();
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'outbox_test', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  let database: PrismaClient | undefined, redis: Awaited<ReturnType<typeof startRedis>> | undefined, inspection: Queue | undefined;
  const resources = new Set<{ close(): Promise<unknown> }>(), releases = new Set<() => void>();
  t.after(async () => {
    for (const release of releases) release();
    await Promise.allSettled([...resources].map(value => value.close()));
    await inspection?.close(); await database?.$disconnect(); await stopChild(redis?.child);
    await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true });
  });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('pdf_outbox');
  const url = `postgresql://outbox_test:${password}@127.0.0.1:${port}/pdf_outbox?schema=core`;
  const bootstrap = spawn(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], {
    cwd: path.resolve('apps/backend'), env: { ...process.env, DATABASE_URL: url, SERVER_DATABASE_URL: url, LOCAL_DATABASE_URL: url }, stdio: 'ignore',
  });
  assert.equal((await once(bootstrap, 'exit'))[0], 0, 'Disposable PostgreSQL schema bootstrap failed.');
  database = new PrismaClient({ datasources: { db: { url } } }); const db = database;
  await db.authProvider.create({ data: { id: 'outbox-local', key: 'outbox-local', name: 'Synthetic local', type: 'LOCAL' } });
  await db.account.create({ data: { id: owner, loginName: owner, type: 'MEMBER', authProviderId: 'outbox-local' } });
  const store = createPrismaPdfTaskStore(db); redis = await startRedis(binary, directory);
  const connection = { host: '127.0.0.1', port: redis.port }; inspection = new Queue(PDF_QUEUE, { connection }); const queue = inspection;
  async function clear() {
    for (const release of releases) release(); releases.clear();
    await Promise.allSettled([...resources].map(value => value.close())); resources.clear();
    await queue.obliterate({ force: true }); await db.backgroundPdfTask.deleteMany();
  }
  await t.test('task and event commit together, rollback together, and concurrent replay creates one event', async () => {
    await clear();
    await db.$executeRawUnsafe(`CREATE FUNCTION core.reject_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_OUTBOX_INSERT_REJECTED'; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER reject_test_outbox BEFORE INSERT ON core.outbox_events FOR EACH ROW EXECUTE FUNCTION core.reject_test_outbox()`);
    try { await assert.rejects(store.insert(task('rollback'))); }
    finally {
      await db.$executeRawUnsafe('DROP TRIGGER reject_test_outbox ON core.outbox_events');
      await db.$executeRawUnsafe('DROP FUNCTION core.reject_test_outbox()');
    }
    assert.equal(await db.backgroundPdfTask.count(), 0); assert.equal(await db.outboxEvent.count(), 0);
    const input = task('atomic');
    const [left, right] = await Promise.all([store.insert(input), store.insert(input)]);
    assert.equal(left.id, right.id); assert.equal(await db.backgroundPdfTask.count(), 1); assert.equal(await db.outboxEvent.count(), 1);
    const event = await db.outboxEvent.findFirstOrThrow();
    assert.equal(event.sourceModule, 'app.kontorapp'); assert.equal(event.channel, 'BULLMQ_PDF');
    assert.equal(event.target, PDF_QUEUE); assert.equal(event.recordId, input.id); assert.equal(event.originRequestId, originRequestId);
    assert.equal(JSON.stringify(event).includes(input.descriptorCiphertext!), false);
    assert.equal(JSON.stringify(event).includes(input.authorizationCiphertext!), false);
    assert.equal(await db.backgroundPdfTask.count({ where: { status: 'PENDING', attemptCount: 0 } }), 1, 'transport append does not process a document');
  });
  await t.test('real Redis loss rearms the same delivered outbox event without another task or payload', async () => {
    for (const input of [task('redis-loss'), { ...task('legacy-redis-loss'), processorKey: null, descriptorHash: null, descriptorCiphertext: null, authorizationCiphertext: null }]) {
    await clear(); await store.insert(input);
    const producer = createPdfQueue(connection, store); resources.add(producer);
    await producer.drain([input.id]);
    const first = await db.outboxEvent.findFirstOrThrow(); assert.equal(first.status, 'DELIVERED');
    const transported = await queue.getJob(input.id); assert.ok(transported);
    assert.deepEqual(Object.keys(transported.data).sort(), ['id', 'originRequestId']);
    assert.deepEqual(transported.data, { id: input.id, originRequestId });
    const control = await import('ioredis'); const redisClient = new control.Redis({ ...connection, maxRetriesPerRequest: 1 });
    try { await redisClient.flushdb(); } finally { redisClient.disconnect(); }
    assert.equal(await queue.getJob(input.id), undefined); await producer.drain([input.id]);
    assert.ok(await queue.getJob(input.id));
    const recovered = await db.outboxEvent.findFirstOrThrow();
    assert.equal(recovered.eventId, first.eventId); assert.equal(recovered.status, 'DELIVERED');
    assert.ok(recovered.attemptCount > first.attemptCount);
    assert.equal(await db.outboxEvent.count(), 1); assert.equal(await db.backgroundPdfTask.count(), 1);
    assert.equal((await db.backgroundPdfTask.findUniqueOrThrow({ where: { id: input.id } })).attemptCount, 0);
    }
  });
  await t.test('a standalone selection reaches a legacy event behind more than 100 pending events and never sends unselected work', async () => {
    await clear();
    const others = Array.from({ length: 101 }, (_, index) => ({ ...task('unselected-' + index), id: index.toString(16).padStart(64, '0') }));
    for (const input of others) await store.insert(input);
    const selected = { ...task('selected-old-legacy'), id: 'f'.repeat(64), processorKey: null, descriptorHash: null, descriptorCiphertext: null, authorizationCiphertext: null };
    await store.insert(selected);
    const producer = createPdfQueue(connection, store, { intervalMs: 60_000 }); resources.add(producer);
    await producer.drain([selected.id]);
    assert.equal(await db.outboxEvent.count({ where: { status: 'DELIVERED' } }), 1);
    assert.equal((await db.outboxEvent.findFirstOrThrow({ where: { recordId: selected.id } })).status, 'DELIVERED');
    assert.equal(await db.outboxEvent.count({ where: { status: 'PENDING' } }), 101);
    assert.ok(await queue.getJob(selected.id));
    for (const input of others) assert.equal(await queue.getJob(input.id), undefined, 'unselected task reached Redis: ' + input.id);
    const parallel = [task('parallel-selected-a'), task('parallel-selected-b')];
    for (const input of parallel) await store.insert(input);
    await Promise.all(parallel.map(input => producer.drain([input.id])));
    for (const input of parallel) assert.ok(await queue.getJob(input.id), 'parallel selection was lost: ' + input.id);
    assert.equal(await db.outboxEvent.count({ where: { status: 'DELIVERED' } }), 3);
    assert.equal(await db.outboxEvent.count({ where: { status: 'PENDING' } }), 101);
    for (const input of others) assert.equal(await queue.getJob(input.id), undefined, 'parallel selections transported unrelated work');
    await producer.drain();
    assert.ok(await db.outboxEvent.count({ where: { status: 'DELIVERED' } }) > 1, 'drain without ids lifts the previous standalone selection');
    await producer.drain();
    assert.equal(await db.outboxEvent.count({ where: { status: 'DELIVERED' } }), 104);
    assert.ok(await queue.getJob(others.at(-1)!.id));
  });
  await t.test('two dispatchers share one live SQL lease and stale tokens cannot finish a reclaimed event', async () => {
    await clear(); await store.insert(task('dispatch-race'));
    const entered = deferred(), finish = deferred(); releases.add(finish.resolve); let sends = 0;
    const sender = async () => { sends++; entered.resolve(); await finish.promise; };
    const a = createOutboxDispatcher(store.outbox, { intervalMs: 60_000 }), b = createOutboxDispatcher(store.outbox, { intervalMs: 60_000 });
    resources.add({ close: () => a.stop() }); resources.add({ close: () => b.stop() });
    a.register(destination, sender); b.register(destination, sender);
    const sending = Promise.all([a.drain(), b.drain()]); await entered.promise;
    assert.equal((await db.outboxEvent.findFirstOrThrow()).status, 'LEASED');
    finish.resolve(); await sending; assert.equal(sends, 1);
    assert.equal((await db.outboxEvent.findFirstOrThrow()).attemptCount, 1);
    await clear(); await store.insert(task('lease-reclaim'));
    const event = await db.outboxEvent.findFirstOrThrow(), now = new Date(Date.now() + 10);
    const results = await Promise.all([
      store.outbox.claim(event.eventId, 'lease-a', now, new Date(now.getTime() + 120_000)),
      store.outbox.claim(event.eventId, 'lease-b', now, new Date(now.getTime() + 120_000)),
    ]);
    assert.equal(results.filter(Boolean).length, 1); const current = results.find(Boolean)!;
    assert.equal(await store.outbox.claim(event.eventId, 'lease-not-expired', now, new Date(now.getTime() + 120_000)), null);
    const later = new Date(now.getTime() + 120_001);
    assert.ok(await store.outbox.claim(event.eventId, 'lease-after-expiry', later, new Date(later.getTime() + 120_000)));
    assert.equal(await store.outbox.delivered(event.eventId, current.leaseToken!, later), false);
    assert.equal(await store.outbox.retry(event.eventId, current.leaseToken!, later, 'STALE', false), false);
    assert.equal(await store.outbox.delivered(event.eventId, 'lease-after-expiry', later), true);
    assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { eventId: event.eventId } })).attemptCount, 2);
  });
  await t.test('transient transport retry keeps the business task pending, uses bounded backoff, and strips raw errors', async () => {
    await clear(); const input = task('retry'); await store.insert(input);
    let clock = new Date(Date.now() + 20), sends = 0;
    const dispatcher = createOutboxDispatcher(store.outbox, { now: () => clock, intervalMs: 60_000 }); resources.add({ close: () => dispatcher.stop() });
    dispatcher.register(destination, async () => { sends++; if (sends === 1) throw Error('SYNTHETIC_PRIVATE_CONNECTION_SECRET'); });
    await dispatcher.drain(); const retry = await db.outboxEvent.findFirstOrThrow();
    assert.equal(retry.status, 'RETRY'); assert.equal(retry.lastErrorCode, 'OUTBOX_DELIVERY_FAILED');
    assert.equal(retry.nextAttemptAt.getTime(), clock.getTime() + 1000);
    assert.equal(JSON.stringify(retry).includes('SYNTHETIC_PRIVATE_CONNECTION_SECRET'), false);
    await dispatcher.drain(); assert.equal(sends, 1);
    clock = retry.nextAttemptAt; await dispatcher.drain(); const delivered = await db.outboxEvent.findFirstOrThrow();
    assert.equal(sends, 2); assert.equal(delivered.status, 'DELIVERED'); assert.equal(delivered.lastErrorCode, null);
    assert.equal((await db.backgroundPdfTask.findUniqueOrThrow({ where: { id: input.id } })).attemptCount, 0);
    assert.deepEqual([1, 2, 3, 6, 7, 100].map(outboxBackoffMs), [1000, 2000, 4000, 32000, 60000, 60000]);
  });
  await t.test('undelivered age warns after five minutes, recovers after delivery and never exposes event payloads', async () => {
    await clear(); await store.insert(task('monitor')); const clock = new Date(Date.now() + 20);
    await db.outboxEvent.updateMany({ data: { createdAt: new Date(clock.getTime() - 300_001) } });
    const notices: Array<Record<string, unknown>> = [];
    const dispatcher = createOutboxDispatcher(store.outbox, { now: () => clock, intervalMs: 60_000 }); resources.add({ close: () => dispatcher.stop() });
    const release = dispatcher.watch(notice => { notices.push({ ...notice }); });
    try {
      await dispatcher.checkHealth();
      assert.deepEqual(await dispatcher.monitor(), { pending: 1, oldestAgeMs: 300_001, warning: true });
      assert.deepEqual(notices, [{ code: 'OUTBOX_BACKLOG_WARNING', level: 'warn', pending: 1, oldestAgeMs: 300_001 }]);
      dispatcher.register(destination, async () => {}); await dispatcher.drain(); await dispatcher.checkHealth();
      assert.deepEqual(notices[1], { code: 'OUTBOX_BACKLOG_RECOVERED', level: 'info', pending: 0, oldestAgeMs: 0 });
      assert.equal(JSON.stringify(notices).includes(originRequestId), false);
    } finally { await release(); }
  });
  await t.test('legacy backfill rotates bounded pages without changing tasks or including inactive legacy requests', async () => {
    await clear();
    const pending = Array.from({ length: 205 }, (_, i) => task('old-registered-' + i));
    const liveLegacy = { ...task('live-old-legacy'), processorKey: null }, inactiveLegacy = { ...task('inactive-old-legacy'), processorKey: null };
    await db.backgroundPdfTask.createMany({ data: [...pending, liveLegacy, inactiveLegacy, { ...task('old-completed'), status: 'COMPLETED', resultRef: 'existing-receipt' }] });
    const before = await db.backgroundPdfTask.findMany({ orderBy: { id: 'asc' } });
    assert.equal(await db.outboxEvent.count(), 0);
    const first = await store.ready([liveLegacy.id]); assert.equal(first.length, 100);
    const second = await store.ready([liveLegacy.id], first.at(-1)!.id); assert.equal(second.length, 100);
    const third = await store.ready([liveLegacy.id], second.at(-1)!.id); assert.equal(third.length, 6);
    assert.equal(new Set([...first, ...second, ...third].map(row => row.id)).size, 206);
    const producer = createPdfQueue(connection, store, { intervalMs: 60_000, legacyIds: () => [liveLegacy.id] }); resources.add(producer);
    for (let i = 0; i < 3; i++) await producer.drain();
    assert.equal(await db.outboxEvent.count(), 206);
    assert.equal(await db.outboxEvent.count({ where: { status: 'DELIVERED' } }), 206);
    assert.equal(await db.outboxEvent.count({ where: { recordId: inactiveLegacy.id } }), 0);
    assert.deepEqual(await db.backgroundPdfTask.findMany({ orderBy: { id: 'asc' } }), before);
    await producer.drain(); assert.equal(await db.outboxEvent.count(), 206, 'a repeated backfill does not create another event');
  });
  await t.test('an initial SQL scan failure does not disable autonomous recovery or the independent backlog monitor', async () => {
    await clear(); const input = task('startup-outage'); await store.insert(input);
    await db.outboxEvent.updateMany({ data: { createdAt: new Date(Date.now() - 301_000) } });
    let scansAllowed = false, monitoringAllowed = false, scans = 0;
    const notices: string[] = [];
    const unavailable = {
      ...store,
      async ready(ids?: readonly string[], cursor?: string) { scans++; if (!scansAllowed) await db.$queryRawUnsafe('SELECT 1/0'); return store.ready(ids, cursor); },
      outbox: { ...store.outbox, async monitor(now: Date) { if (!monitoringAllowed) await db.$queryRawUnsafe('SELECT 1/0'); return store.outbox.monitor(now); } },
    };
    const producer = createPdfQueue(connection, unavailable, { intervalMs: 20, monitorIntervalMs: 20, report: notice => { notices.push(notice.code); } }); resources.add(producer);
    assert.equal(typeof producer.activate, 'function'); producer.activate!();
    await assert.rejects(producer.drain());
    await until(async () => notices.includes('OUTBOX_MONITOR_UNAVAILABLE') && scans >= 2, 'autonomous retry and unavailable monitor');
    monitoringAllowed = true;
    await until(async () => notices.includes('OUTBOX_BACKLOG_WARNING'), 'backlog monitored while task scans still fail');
    scansAllowed = true;
    await until(async () => Boolean(await queue.getJob(input.id)), 'automatic SQL recovery delivers without another HTTP request');
    await until(async () => notices.includes('OUTBOX_BACKLOG_RECOVERED'), 'monitor recovers after automatic delivery');
    assert.equal((await db.outboxEvent.findFirstOrThrow()).status, 'DELIVERED');
    assert.equal(await db.outboxEvent.count(), 1);
  });
  await t.test('stop waits for an admitted delivery and rejects new destinations without sending another event', async () => {
    await clear(); await store.insert(task('stop-first')); await store.insert(task('stop-second'));
    const entered = deferred(), finish = deferred(); releases.add(finish.resolve); let sends = 0, closed = false;
    const dispatcher = createOutboxDispatcher(store.outbox, { intervalMs: 60_000 }); resources.add({ close: () => dispatcher.stop() });
    dispatcher.register(destination, async () => { sends++; entered.resolve(); await finish.promise; });
    const draining = dispatcher.drain(); await entered.promise;
    const stopped = dispatcher.stop().then(() => { closed = true; });
    await Promise.resolve(); await Promise.resolve(); assert.equal(closed, false);
    assert.throws(() => dispatcher.register(destination, async () => {}), /OUTBOX_DISPATCHER_STOPPED/);
    finish.resolve(); await Promise.all([stopped, draining]); await dispatcher.drain();
    assert.equal(sends, 1); assert.equal(closed, true);
    assert.equal(await db.outboxEvent.count({ where: { status: 'DELIVERED' } }), 1);
    assert.equal(await db.outboxEvent.count({ where: { status: 'PENDING' } }), 1);
  });
});

test('Core outbox migration expands repeatably without changing old jobs or broadening other app rights', { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-outbox-expand-'));
  const password = randomBytes(24).toString('hex'), port = await freePort();
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'outbox_expand_test', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  const clients: Client[] = [];
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase('outbox_expand');
    const connection = { host: '127.0.0.1', port, user: 'outbox_expand_test', password, database: 'outbox_expand' };
    const db = new Client(connection); clients.push(db); await db.connect();
    await db.query(`CREATE ROLE core_owner NOLOGIN; CREATE ROLE core_user LOGIN PASSWORD '${password}'; CREATE ROLE other_app_user LOGIN PASSWORD '${password}';
      CREATE SCHEMA core AUTHORIZATION core_owner; GRANT USAGE ON SCHEMA core TO core_user,other_app_user;
      CREATE TABLE core."BackgroundPdfTask" (id text PRIMARY KEY, "requestedBy" text NOT NULL, "documentId" text NOT NULL,
        "sourceVersion" text NOT NULL, operation text NOT NULL, status text NOT NULL DEFAULT 'PENDING',
        "attemptCount" integer NOT NULL DEFAULT 0, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL);
      ALTER TABLE core."BackgroundPdfTask" OWNER TO core_owner;
      GRANT SELECT,INSERT,UPDATE,DELETE ON core."BackgroundPdfTask" TO core_user;
      INSERT INTO core."BackgroundPdfTask" (id,"requestedBy","documentId","sourceVersion",operation,"updatedAt")
        VALUES ('old-task','old-owner','old-document','old-version','pdf',CURRENT_TIMESTAMP);`);
    const before = (await db.query('SELECT * FROM core."BackgroundPdfTask"')).rows;
    const security = async () => (await db.query(`SELECT relowner,relacl FROM pg_class WHERE oid='core."BackgroundPdfTask"'::regclass`)).rows;
    const originalAcl = await security();
    const migration = await readFile(new URL('../apps/backend/ops/migrations/20261224-core-pdf-outbox.sql', import.meta.url), 'utf8');
    await db.query(migration); await db.query(migration);
    assert.deepEqual((await db.query('SELECT * FROM core."BackgroundPdfTask"')).rows, before); assert.deepEqual(await security(), originalAcl);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM core.outbox_events')).rows[0].n, 0, 'expand does not invent an authority or process historical work');
    const coreUser = new Client({ ...connection, user: 'core_user' }); clients.push(coreUser); await coreUser.connect(); await coreUser.query('SELECT * FROM core.outbox_events');
    await coreUser.query(`INSERT INTO core."BackgroundPdfTask" (id,"requestedBy","documentId","sourceVersion",operation,"updatedAt") VALUES ('old-client','owner','document','v1','pdf',CURRENT_TIMESTAMP)`);
    await coreUser.query(`INSERT INTO core.outbox_events ("eventId","sourceModule",channel,target,"contractVersion","idempotencyKey","contentHash","recordId",domain)
      VALUES ('allowed-event','app.kontorapp','BULLMQ_PDF','queue','contract','allowed-key','hash','old-client','core')`);
    const foreign = new Client({ ...connection, user: 'other_app_user' }); clients.push(foreign); await foreign.connect();
    for (const sql of ['SELECT * FROM core.outbox_events', 'DELETE FROM core.outbox_events', 'SELECT * FROM core."BackgroundPdfTask"']) {
      await assert.rejects(foreign.query(sql), (error: unknown) => (error as { code?: string }).code === '42501');
    }
    const acl = (await db.query(`SELECT pg_get_userbyid(relowner) AS owner,has_table_privilege('other_app_user','core.outbox_events','SELECT') AS foreign_read,
      EXISTS (SELECT 1 FROM aclexplode(COALESCE(relacl,acldefault('r',relowner))) WHERE grantee=0 AND privilege_type='SELECT') AS public_read
      FROM pg_class WHERE oid='core.outbox_events'::regclass`)).rows[0];
    assert.deepEqual(acl, { owner: 'core_owner', foreign_read: false, public_read: false });
    const blocker = new Client(connection); clients.push(blocker); await blocker.connect();
    await blocker.query('BEGIN; LOCK TABLE core.outbox_events IN ACCESS EXCLUSIVE MODE'); const started = Date.now();
    await assert.rejects(db.query(migration), (error: unknown) => (error as { code?: string }).code === '55P03');
    assert.ok(Date.now() - started < 5_000, 'migration exceeded the DDL lock budget');
    await db.query('ROLLBACK'); await blocker.query('ROLLBACK');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM core.outbox_events')).rows[0].n, 1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM core."BackgroundPdfTask"')).rows[0].n, 2);
  } finally {
    await Promise.allSettled(clients.map(client => client.end())); await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true });
  }
});
