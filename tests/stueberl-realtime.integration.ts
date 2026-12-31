import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Client } from 'pg';
import { WebSocket } from 'ws';
import { createBonniClient, barOpenTabsNoticeSchema } from '../packages/sdk/dist/index.js';
import { stueberlRealtimeFixture, type AppDatabase } from './fixtures/stueberl-realtime-database.ts';
import { stueberlAdmissionFixture } from './fixtures/stueberl-generation-admission.ts';

let fixture: Awaited<ReturnType<typeof stueberlRealtimeFixture>>, raw: AppDatabase, db: any, owner: any, provider: any;
let time = new Date('2026-12-24T11:00:00.000Z');
const memberId = 'synthetic-realtime-member';
before(async () => { fixture = await stueberlRealtimeFixture(); raw = await fixture.open(); });
after(async () => { await fixture?.close(); });
beforeEach(async () => {
  await fixture.reset(); time = new Date('2026-12-24T11:00:00.000Z');
  owner = fixture.runtime.createOpenTabsDatabase(raw, { now: () => time }); await owner.initialize(); db = owner.database;
  provider = makeProvider(db);
});
function makeProvider(database: any, load?: (tx: any, ids: string[], now: Date) => Promise<unknown>) {
  return fixture.provider.createOpenTabsProvider(database, { memberIds: async () => [memberId], generationReady: async () => false, now: () => time,
    load: load || (async (tx: any, ids: string[], now: Date) => ({ openBierdeckelByMember: await fixture.projection.loadOpenBierdeckel(tx, ids, {}, now) })) });
}
async function cursor() { return provider.cursor(); }
async function counts() { const [state, changes, events] = await Promise.all([
  raw.stueberlRealtimeState.findUnique({ where: { scope: fixture.runtime.OPEN_TABS_SCOPE } }), raw.stueberlRealtimeChange.count(), raw.stueberlRealtimeOutboxEvent.count(),
]); return { revision: state.revision as bigint, changes, events }; }
async function session(totalAmount = 100) {
  const businessDate = new Date(time); businessDate.setHours(0, 0, 0, 0);
  return db.tabSession.create({ data: { memberId, businessDate, endsAt: new Date(time.getTime() + 86400000), totalAmount } });
}
async function retry<T>(work: () => Promise<T>, onRetry?: () => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); } catch (error) {
      if (!['P2034', 'P2002'].includes(String((error as { code?: string }).code)) || attempt >= 30) throw error;
      onRetry?.();
      await new Promise(resolve => setTimeout(resolve, Math.min(20, attempt + 1)));
    }
  }
}

test('full installation grants only the App role, and nested/single business writes commit exactly one revision/change/outbox', async () => {
  assert.throws(() => db.$executeRaw, { code: 'STUEBERL_REALTIME_RAW_DATABASE_UNSUPPORTED' });
  const runtime = new Client({ connectionString: fixture.appUrl }); await runtime.connect();
  try {
    const role = (await runtime.query('SELECT current_user,rolsuper,rolcreaterole,rolcreatedb,rolinherit FROM pg_roles WHERE rolname=current_user')).rows[0];
    assert.deepEqual(role, { current_user: 'stueberl_user', rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolinherit: false });
    for (const sql of ['SELECT * FROM core.private_probe', 'SELECT * FROM hub.private_probe', 'CREATE TABLE stueberl.forbidden_ddl(id integer)']) {
      await assert.rejects(runtime.query(sql), (error: unknown) => (error as { code?: string }).code === '42501');
    }
  } finally { await runtime.end(); }
  const foreign = new Client({ connectionString: fixture.foreignCoreUrl });
  try { await assert.rejects(foreign.connect(), (error: unknown) => (error as { code?: string }).code === '42501'); }
  finally { await foreign.end(); }
  const tab = await session(); assert.deepEqual(await counts(), { revision: 1n, changes: 1, events: 1 });
  await db.$transaction(async (tx: any) => {
    await tx.tabGroup.create({ data: { id: 'nested-group', tabs: { create: { productId: 'synthetic-product', serviceArea: 'DRINK', quantity: 1, unitPrice: 100, totalPrice: 100 } } } });
    await db.$transaction((inner: any) => inner.tabSession.update({ where: { id: tab.id }, data: { totalAmount: 200 } }));
  });
  assert.deepEqual(await counts(), { revision: 2n, changes: 2, events: 2 });
  assert.equal(await raw.tab.count(), 1);
  await db.tabGroup.update({ where: { id: 'nested-group' }, data: { label: 'unrelated conservative write' } });
  assert.deepEqual(await counts(), { revision: 3n, changes: 3, events: 3 });
  const changes = await raw.stueberlRealtimeChange.findMany({ orderBy: { revision: 'asc' } });
  const events = await raw.stueberlRealtimeOutboxEvent.findMany({ orderBy: { revision: 'asc' } });
  assert.deepEqual(changes.map((row: any) => row.revision), [1n, 2n, 3n]);
  for (let index = 0; index < events.length; index++) {
    assert.equal(events[index].recordId, changes[index].id); assert.equal(events[index].eventId, changes[index].id);
    assert.equal(events[index].streamId, changes[index].streamId); assert.equal(events[index].revision, changes[index].revision);
  }
});

test('only a trusted valid Origin resolver is persisted; default, malformed and failed resolutions keep business commits intact', async () => {
  await db.tabGroup.create({ data: { id: 'default-null-origin' } });
  const origin = randomUUID();
  const resolvers = [() => origin, () => null, () => 'synthetic-invalid-origin', () => { throw new Error('SYNTHETIC_ORIGIN_RESOLUTION_FAILURE'); }];
  for (let index = 0; index < resolvers.length; index++) {
    const scoped = fixture.runtime.createOpenTabsDatabase(raw, { now: () => time, originRequestId: resolvers[index] });
    await scoped.database.tabGroup.create({ data: { id: 'origin-case-' + index } });
  }
  assert.deepEqual((await raw.stueberlRealtimeOutboxEvent.findMany({ orderBy: { revision: 'asc' } })).map((row: any) => row.originRequestId), [null, origin, null, null, null]);
  assert.equal(await raw.tabGroup.count(), 5); assert.deepEqual(await counts(), { revision: 5n, changes: 5, events: 5 });
});

test('a real SQL append failure rolls back the business mutation and consumes no revision', async () => {
  await session(); const before = await counts();
  await fixture.admin(client => client.query(`CREATE FUNCTION stueberl.reject_realtime_append() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_REALTIME_APPEND_FAILURE'; END $$;
    CREATE TRIGGER reject_realtime_append BEFORE INSERT ON stueberl."StueberlRealtimeOutboxEvent" FOR EACH ROW EXECUTE FUNCTION stueberl.reject_realtime_append()`));
  try { await assert.rejects(db.tabGroup.create({ data: { id: 'must-rollback', tabs: { create: { productId: 'synthetic-product', serviceArea: 'DRINK', quantity: 1, unitPrice: 100, totalPrice: 100 } } } }), /SYNTHETIC_REALTIME_APPEND_FAILURE/); }
  finally { await fixture.admin(client => client.query('DROP TRIGGER reject_realtime_append ON stueberl."StueberlRealtimeOutboxEvent"; DROP FUNCTION stueberl.reject_realtime_append()')); }
  assert.equal(await raw.tabGroup.findUnique({ where: { id: 'must-rollback' } }), null); assert.equal(await raw.tab.count(), 0);
  assert.deepEqual(await counts(), before);
  await db.tabGroup.create({ data: { id: 'next-commit' } });
  assert.deepEqual(await counts(), { revision: 2n, changes: 2, events: 2 });
});

test('actual completed-order replay, reads and outbox transport transitions create no business revision', async () => {
  const identity = await import(pathToFileURL(path.join(fixture.appRoot, 'backend/src/core/modules/bar/orders/bar-order-identity.ts')).href);
  const key = identity.barOrderIdentity({ clientOrderId: 'realtime-order-replay-1', items: [] }, { accountId: 'synthetic-actor' });
  await db.tabGroup.create({ data: { clientOrderId: key.clientOrderId, orderRequestHash: key.requestHash, orderActorAccountId: key.accountId, orderCompletedAt: time, orderResponse: { accepted: true } } });
  const before = await counts();
  const replay = await db.$transaction(async (tx: any) => identity.replayCompletedOrder(await tx.tabGroup.findUnique({ where: { clientOrderId: key.clientOrderId } }), key));
  assert.deepEqual(replay, { accepted: true, replayed: true });
  // The actual stock coordinator uses these relation-free technical rows for
  // STARTED/CONFIRMED bookkeeping even on a completed-order replay.
  const commandId = randomUUID();
  await db.stueberlSharedStockOutbox.create({ data: { id: commandId, actorId: key.accountId, fingerprint: key.requestHash, state: 'STARTED' } });
  await db.stueberlSharedStockOutbox.update({ where: { id: commandId }, data: { state: 'CONFIRMED', result: replay } });
  await db.stueberlSharedStockState.upsert({ where: { id: 'realtime-test' }, create: { id: 'realtime-test', ready: true }, update: { ready: true } });
  await provider.cursor(); await provider.snapshot(); const current = await cursor();
  await provider.delta({ streamId: current.streamId, afterRevision: '0', limit: 1000 });
  const event = (await provider.outbox.pending([{ channel: 'REALTIME', target: fixture.runtime.OPEN_TABS_SCOPE }], time))[0];
  assert.ok(event); const first = randomUUID(), second = randomUUID();
  assert.ok(await provider.outbox.claim(event.eventId, first, time, new Date(time.getTime() + 120000)));
  assert.equal(await provider.outbox.retry(event.eventId, first, time, 'SYNTHETIC_RETRY', false), true);
  assert.ok(await provider.outbox.claim(event.eventId, second, time, new Date(time.getTime() + 120000)));
  assert.equal(await provider.outbox.delivered(event.eventId, first, time), false);
  assert.equal(await provider.outbox.delivered(event.eventId, second, time), true);
  await provider.pruneHistory(); assert.deepEqual(await counts(), before);
  const empty = await db.tabSession.updateMany({ where: { id: 'absent' }, data: { note: 'no matching row' } });
  assert.equal(empty.count, 0); assert.deepEqual(await counts(), before);
});

test('concurrent real App clients retry serialization conflicts without lost business writes or revision gaps', async () => {
  const clients = await Promise.all(Array.from({ length: 5 }, () => fixture.open()));
  let arrived = 0, retries = 0, release!: () => void;
  const sameSnapshot = new Promise<void>(resolve => { release = resolve; });
  try {
    await Promise.all(clients.map(async (client, worker) => {
      const wrapped = fixture.runtime.createOpenTabsDatabase(client, { now: () => time }).database;
      let firstAttempt = true;
      await retry(() => wrapped.$transaction(async (tx: any) => {
        if (firstAttempt) {
          firstAttempt = false;
          await tx.stueberlRealtimeState.findUnique({ where: { scope: fixture.runtime.OPEN_TABS_SCOPE } });
          if (++arrived === clients.length) release();
          await sameSnapshot;
        }
        return tx.tabGroup.create({ data: { id: `concurrent-${worker}-0` } });
      }), () => { retries++; });
      for (let index = 1; index < 4; index++) await retry(() => wrapped.tabGroup.create({ data: { id: `concurrent-${worker}-${index}` } }), () => { retries++; });
    }));
  } finally { await Promise.all(clients.map(client => client.$disconnect())); }
  assert.ok(retries > 0, 'same Serializable snapshot must exercise a real PostgreSQL retry');
  assert.equal(await raw.tabGroup.count(), 20); assert.deepEqual(await counts(), { revision: 20n, changes: 20, events: 20 });
  assert.deepEqual((await raw.stueberlRealtimeChange.findMany({ orderBy: { revision: 'asc' } })).map((row: any) => row.revision), Array.from({ length: 20 }, (_, index) => BigInt(index + 1)));
});

test('RepeatableRead snapshot pairs the old cursor with the actual old V1 projection during a concurrent commit', async () => {
  const tab = await session(100); let reached!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { reached = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const snapshotProvider = makeProvider(db, async (tx, ids, now) => { reached(); await gate; return { openBierdeckelByMember: await fixture.projection.loadOpenBierdeckel(tx, ids, {}, now) }; });
  const pending = snapshotProvider.snapshot(); await entered;
  const writer = await fixture.open();
  try { await fixture.runtime.createOpenTabsDatabase(writer, { now: () => time }).database.tabSession.update({ where: { id: tab.id }, data: { totalAmount: 900 } }); }
  finally { await writer.$disconnect(); release(); }
  const snapshot = await pending;
  assert.equal(snapshot.revision, '1'); assert.equal(snapshot.data.openBierdeckelByMember[memberId].totalAmountCents, 100);
  const next = await provider.snapshot(); assert.equal(next.revision, '2'); assert.equal(next.data.openBierdeckelByMember[memberId].totalAmountCents, 900);
});

test('a separate fresh process/client preserves the durable stream cursor instead of rotating on startup', async () => {
  await session(); const before = await cursor();
  const observed = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/stueberl-realtime-restart.ts', import.meta.url))], {
      cwd: process.cwd(), env: { ...process.env, BONNI_STUEBERL_REALTIME_DATABASE_URL: fixture.appUrl }, stdio: ['ignore', 'pipe', 'pipe'],
    }); let output = '', detail = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { detail += chunk; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); if (code !== 0) reject(Error('STUEBERL_REALTIME_RESTART_FAILED ' + detail.slice(0, 1000))); else resolve(output); });
  });
  assert.deepEqual(JSON.parse(observed), before); assert.deepEqual(await counts(), { revision: 1n, changes: 1, events: 1 });
});

test('24-hour delta retention and a 1000-event page are backed by actual monotone business commits', { timeout: 120000 }, async () => {
  const recent = new Date(time), cutoff = new Date(time.getTime() - 24 * 60 * 60 * 1000);
  time = new Date(cutoff.getTime() - 1);
  await db.tabGroup.create({ data: { id: 'old-1' } }); await db.tabGroup.create({ data: { id: 'old-2' } });
  const oldEvent = await raw.stueberlRealtimeOutboxEvent.findFirst({ orderBy: { revision: 'asc' } });
  const token = randomUUID(); await provider.outbox.claim(oldEvent.eventId, token, time, new Date(time.getTime() + 120000)); await provider.outbox.delivered(oldEvent.eventId, token, time);
  time = cutoff; await db.tabGroup.create({ data: { id: 'exactly-24-hours-old' } });
  time = recent;
  for (let index = 0; index < 1000; index++) await db.tabGroup.create({ data: { id: 'recent-' + index } });
  const current = await cursor(); assert.equal(current.revision, '1003');
  const page = await provider.delta({ streamId: current.streamId, afterRevision: '2', limit: 1000 });
  assert.equal(page.reset, false); assert.equal(page.events.length, 1000); assert.equal(page.hasMore, true); assert.equal(page.events[999].revision, '1002');
  assert.equal(page.events[0].revision, '3', 'exactly 24 hours remains inside the replay window');
  const last = await provider.delta({ streamId: current.streamId, afterRevision: '1002', limit: 1000 });
  assert.equal(last.events.length, 1); assert.equal(last.events[0].revision, '1003'); assert.equal(last.hasMore, false);
  assert.equal((await provider.delta({ streamId: current.streamId, afterRevision: '0', limit: 1000 })).reset, true);
  assert.equal((await provider.delta({ streamId: current.streamId, afterRevision: '1', limit: 1000 })).reset, true, '24 hours plus one millisecond requires a snapshot reset');
  await provider.pruneHistory(); assert.equal(await raw.stueberlRealtimeChange.count(), 1001);
  assert.equal(await raw.stueberlRealtimeOutboxEvent.count(), 1002, 'old undelivered transport must survive history pruning');
  assert.equal(await raw.stueberlRealtimeOutboxEvent.count({ where: { status: 'PENDING' } }), 1002);
  assert.equal((await cursor()).revision, '1003');
});

test('BigInt revisions stay exact, and explicit generation rotation never opens the production restore gate', async () => {
  const initial = await cursor(), large = 9007199254740993n;
  await raw.stueberlRealtimeState.update({ where: { scope: fixture.runtime.OPEN_TABS_SCOPE }, data: { revision: large } });
  await db.tabGroup.create({ data: { id: 'beyond-safe-integer' } });
  assert.equal((await cursor()).revision, '9007199254740994');
  const delta = await provider.delta({ streamId: initial.streamId, afterRevision: String(large), limit: 1000 });
  assert.equal(delta.reset, false); assert.equal(delta.events[0].revision, '9007199254740994');
  assert.equal(await provider.generationReady(), false);
  const registration = await readFile(path.join(fixture.appRoot, 'backend/src/registerFeatureModule.ts'), 'utf8');
  assert.match(registration, /runtime\.services\.realtime\?\.generationReady\?\.\(\)\s*\?\?\s*false/);
  const next = await owner.rotateGeneration(initial.streamId); assert.notEqual(next.streamId, initial.streamId); assert.equal(next.revision, 0n);
  await assert.rejects(owner.rotateGeneration(initial.streamId), { code: 'STUEBERL_REALTIME_GENERATION_CONFLICT' });
  assert.equal((await provider.delta({ streamId: initial.streamId, afterRevision: '9007199254740994', limit: 1000 })).reset, true);
  await owner.initialize(); assert.equal((await cursor()).streamId, next.streamId); assert.equal(await provider.generationReady(), false);
});

test('real App transactions interoperate with native Nest/Fastify, Core authorization, SDK and WebSocket lifecycle', { timeout: 30000 }, async () => {
  // Admission uses the actual Core checker with synthetic external host records
  // bound to this disposable database; startup and a provider boolean confer no authority.
  time = new Date();
  let registration: any;
  const actualProvider = fixture.provider.createOpenTabsProvider(db, {
    memberIds: async () => [memberId], generationReady: async () => await registration?.runtime.generationReady() ?? false, now: () => time,
    load: async (tx: any, ids: string[], at: Date) => ({ openBierdeckelByMember: await fixture.projection.loadOpenBierdeckel(tx, ids, {}, at) }),
  });
  process.env.MASTER_KEY ??= 'synthetic-stueberl-interop-only';
  process.env.DATABASE_URL ??= 'postgresql://unused@127.0.0.1:1/stueberl_interop_unused';
  const [{ default: http }, { Module }, { createBarRealtimeProviderBroker }, native, auth, origin, errors] = await Promise.all([
    import('@bonni/core-http'), import('@nestjs/common'),
    import('../apps/backend/dist/core/realtime/bar-realtime-provider.js'),
    import('../apps/backend/dist/system/native/realtime.module.js'),
    import('../apps/backend/dist/platform/auth/middleware/current-user.middleware.js'),
    import('../apps/backend/dist/core/http/browser-origin.js'),
    import('../apps/backend/dist/core/http/middleware/errorHandler.js'),
  ]);
  const { VerifiedCoreSessionGuard } = await import('../apps/backend/dist/system/native/core-native.module.js');
  const { ZodSerializerInterceptor } = await import('nestjs-zod');
  const admissionIdentity = await fixture.admin(async client => (await client.query('SELECT current_database() AS name,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,system_identifier::text AS "clusterId" FROM pg_control_system()')).rows[0]);
  const admission = await stueberlAdmissionFixture({ appUrl: fixture.appUrl, databaseIdentity: admissionIdentity });
  const broker = createBarRealtimeProviderBroker({ admitGeneration: admission.check }); registration = broker.stage('app.stueberlapp');
  registration.runtime.register(actualProvider); registration.activate();
  class DisposableRealtimeModule {}
  Module({ controllers: [native.BarRealtimeV2Controller], providers: [
    { provide: native.BAR_REALTIME_PROVIDER, useValue: broker }, VerifiedCoreSessionGuard, ZodSerializerInterceptor,
  ] })(DisposableRealtimeModule);
  const surface = http(), ingress = http.Router();
  ingress.use(origin.createBrowserOriginGuard(''));
  ingress.use(auth.createCurrentUserMiddleware({
    // Production ingress checks execute against synthetic identity lookups.
    verifyToken(token) {
      if (!['synthetic-barkeeper', 'synthetic-member'].includes(token)) throw Error('SYNTHETIC_TOKEN_INVALID');
      return { accountId: token, sessionId: token + '-session', credentialRevision: 7, exp: Math.floor(Date.now() / 1000) + 60 };
    },
    async findAccount(id) { return { id, loginName: id, type: 'MEMBER', isActive: true, credentialRevision: 7,
      passwordRecoveryLockedAt: null, personId: null, person: null,
      roles: [{ role: { key: 'access:app:app-stueberlapp:' + (id === 'synthetic-barkeeper' ? 'barkeeper' : 'member'), permissions: [] } }] }; },
    async findSession(id, accountId) { return { id, accountId, tokenHash: createHash('sha256').update(accountId).digest('hex'),
      credentialRevision: 7, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, endedAt: null }; },
    warn() {},
  }));
  surface.use(ingress); surface.locals.nativeIngress = ingress; surface.locals.nativeErrorHandler = errors.errorHandler;
  surface.locals.nativeModules = [DisposableRealtimeModule];
  const app = await surface.createNestApplication();
  const detach = broker.attach(app.getHttpServer());
  const clients = new Set<WebSocket>();
  try {
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    const fetcher: typeof fetch = (input, init) => { const headers = new Headers(init?.headers); headers.set('Origin', url); return fetch(input, { ...init, headers }); };
    const sdk = createBonniClient(url, fetcher, () => 'synthetic-barkeeper');
    const member = createBonniClient(url, fetcher, () => 'synthetic-member');
    const unauthenticated = await fetch(url + '/api/realtime/stueberl/v2/snapshot', { headers: { 'x-roles': 'module.app-stueberlapp.barkeeper' } });
    assert.equal(unauthenticated.status, 401);
    const foreignOrigin = await fetch(url + '/api/realtime/stueberl/v2/ticket', { method: 'POST',
      headers: { Authorization: 'Bearer synthetic-barkeeper', Origin: 'https://foreign.invalid' } });
    assert.equal(foreignOrigin.status, 403);
    await assert.rejects(member.barOpenTabsSnapshot(), { message: 'SDK_HTTP_ERROR', status: 403 });
    await assert.rejects(member.issueBarTicketV2(), { message: 'SDK_HTTP_ERROR', status: 403 });
    const closed = await fetcher(url + '/api/realtime/stueberl/v2/ticket', { method: 'POST', headers: { Authorization: 'Bearer synthetic-barkeeper' } });
    assert.equal(closed.status, 503); assert.equal((await closed.json()).error, 'REALTIME_RESTORE_GENERATION_UNCONFIRMED');
    assert.equal(closed.headers.get('cache-control'), 'no-store');
    const tab = await session(100); admission.allow(await actualProvider.cursor());
    const snapshot = await sdk.barOpenTabsSnapshot();
    assert.equal(snapshot.revision, '1'); assert.equal(snapshot.data.openBierdeckelByMember[memberId]!.totalAmountCents, 100);
    const read = await fetcher(url + '/api/realtime/stueberl/v2/snapshot', { headers: { Authorization: 'Bearer synthetic-barkeeper' } });
    assert.equal(read.status, 200); assert.equal(read.headers.get('cache-control'), 'no-store');
    const invalid = await fetcher(url + '/api/realtime/stueberl/v2/delta?streamId=bad&afterRevision=-1', { headers: { Authorization: 'Bearer synthetic-barkeeper' } });
    assert.equal(invalid.status, 400);
    const ticket = await sdk.issueBarTicketV2();
    const socket = new WebSocket(url.replace(/^http/, 'ws') + ticket.path, [ticket.protocol, 'ticket.' + ticket.ticket], { origin: url });
    clients.add(socket); const initialMessage = once(socket, 'message'); await once(socket, 'open');
    assert.deepEqual(JSON.parse(String((await initialMessage)[0])), { type: 'cursor', scope: snapshot.scope, streamId: snapshot.streamId, revision: '1' });
    const nextNotice = new Promise<ReturnType<typeof barOpenTabsNoticeSchema.parse>>((resolve, reject) => {
      const deadline = setTimeout(() => { socket.off('message', observe); reject(Error('SYNTHETIC_NOTICE_TIMEOUT')); }, 5000);
      function observe(data: unknown) {
        const parsed = barOpenTabsNoticeSchema.safeParse(JSON.parse(String(data)));
        if (parsed.success && parsed.data.revision === '2') { clearTimeout(deadline); socket.off('message', observe); resolve(parsed.data); }
      }
      socket.on('message', observe);
    });
    await db.tabSession.update({ where: { id: tab.id }, data: { totalAmount: 250 } });
    const notice = await nextNotice;
    assert.equal(notice.streamId, snapshot.streamId);
    const delta = await sdk.barOpenTabsDelta({ streamId: snapshot.streamId, afterRevision: snapshot.revision });
    assert.equal(delta.reset, false); assert.deepEqual(delta.events.map(event => event.revision), ['2']);
    assert.equal(delta.events[0]!.eventId, notice.eventId);
    assert.equal((await sdk.barOpenTabsSnapshot()).data.openBierdeckelByMember[memberId]!.totalAmountCents, 250);
    const disconnected = once(socket, 'close'); socket.close(); await disconnected;
    await db.tabSession.update({ where: { id: tab.id }, data: { totalAmount: 400 } });
    const replay = await sdk.barOpenTabsDelta({ streamId: snapshot.streamId, afterRevision: '2' });
    assert.deepEqual(replay.events.map(event => event.revision), ['3']);
    const nextTicket = await sdk.issueBarTicketV2();
    const reconnected = new WebSocket(url.replace(/^http/, 'ws') + nextTicket.path, [nextTicket.protocol, 'ticket.' + nextTicket.ticket], { origin: url });
    clients.add(reconnected); const reconnectedMessage = once(reconnected, 'message'); await once(reconnected, 'open');
    assert.equal(JSON.parse(String((await reconnectedMessage)[0])).revision, '3');
    assert.equal(await admission.restart()(() => actualProvider.cursor()), true, 'a checker restart preserves durable stream admission and high-water');
    const revoked = once(reconnected, 'close'); await admission.deny();
    await assert.rejects(sdk.barOpenTabsSnapshot(), { message: 'SDK_HTTP_ERROR', status: 503 }); await revoked;
    assert.equal(await actualProvider.generationReady(), false);
    await registration.dispose();
    await assert.rejects(sdk.barOpenTabsSnapshot(), { message: 'SDK_HTTP_ERROR', status: 503 });
    assert.deepEqual(await counts(), { revision: 3n, changes: 3, events: 3 });
  } finally {
    for (const client of clients) client.terminate();
    detach(); await registration.dispose(); await broker.dispose(); await app.close(); await admission.close();
  }
});

test('actual App registration and Barkeeper booking run through Core scoped ports and Fastify with replay safety', { timeout: 30000 }, async () => {
  const [{ default: http }, { createModuleDatabaseRuntime }, auth, identityContext, errors] = await Promise.all([
    import('@bonni/core-http'),
    import('../apps/backend/dist/platform/module-manager/loader/module-database-runtime.js'),
    import('../apps/backend/dist/platform/auth/middleware/current-user.middleware.js'),
    import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js'),
    import('../apps/backend/dist/core/http/middleware/errorHandler.js'),
  ]);
  const { default: manifest } = await import(pathToFileURL(path.join(fixture.appRoot, 'manifest.ts')).href);
  const actual = await import(pathToFileURL(path.join(fixture.appRoot, 'backend/src/registerFeatureModule.ts')).href);
  const { createModuleServicesRegistry } = await import('../apps/backend/dist/core/module-services/module-services-runtime.js');
  const registry = createModuleServicesRegistry({ connectionState: async () => ({ installed: false, enabled: false }) });
  const moduleServices = registry.stage('app.stueberlapp', manifest);
  const scoped = createModuleDatabaseRuntime('app.stueberlapp', raw, manifest, () => ({ database: fixture.namespace.Prisma.DbNull, json: fixture.namespace.Prisma.JsonNull }));
  const { createBarRealtimeProviderBroker } = await import('../apps/backend/dist/core/realtime/bar-realtime-provider.js');
  const databaseIdentity = await fixture.admin(async client => (await client.query('SELECT current_database() AS name,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,system_identifier::text AS "clusterId" FROM pg_control_system()')).rows[0]);
  const admission = await stueberlAdmissionFixture({ appUrl: fixture.appUrl, databaseIdentity });
  const broker = createBarRealtimeProviderBroker({ admitGeneration: admission.check }), realtime = broker.stage('app.stueberlapp');
  let registeredProvider: any;
  assert.throws(() => (scoped.client as any).account, /MODULE_DATABASE_DELEGATE_DENIED/);
  const member = { id: memberId, memberId, personId: 'synthetic-person', status: 'MEMBER',
    person: { id: 'synthetic-person', displayName: 'Synthetic member' },
    accessAccounts: [{ accountId: 'synthetic-member', loginName: 'synthetic-member', type: 'MEMBER', isActive: true, isSandbox: false,
      accessProfiles: ['member'], memberCapabilities: [] }] };
  const never = async () => { throw Error('SYNTHETIC_UNEXPECTED_HOST_WRITE'); };
  const handlers = new Map<string, unknown>(), subscriptions = new Set<string>();
  const services: any = {
    database: scoped,
    realtime: { ...realtime.runtime, register(value: any) { registeredProvider = value; return realtime.runtime.register(value); } },
    privateData: { contractVersion: 'bonni.private-data/v1', encrypt: () => { throw Error('SYNTHETIC_PRIVATE_DATA_UNUSED'); }, decrypt: () => { throw Error('SYNTHETIC_PRIVATE_DATA_UNUSED'); } },
    terminalAccounts: { contractVersion: 'bonni.terminal-accounts/v2', reconcileDeclared: async () => manifest.metadata.technicalAccounts.map((entry: any) => ({
      accountId: 'synthetic-terminal-' + entry.loginName, loginName: entry.loginName, profileKey: entry.profileKey,
      roleKey: 'access:app:app-stueberlapp:' + entry.profileKey, permissionKey: 'module.app-stueberlapp.' + entry.profileKey,
      status: 'reconciled', created: false, typeChanged: false, roleAdded: false,
    })) },
    media: { contractVersion: 'bonni.media/v1', createMedia: never },
    files: { contractVersion: 'bonni.files/v1', transaction: never },
    requestIdentity: { contractVersion: 'bonni.request-identity/v1', current: identityContext.getVerifiedRequestIdentity },
    nfc: { contractVersion: 'bonni.nfc/v1', identify: never },
    members: { contractVersion: 'bonni.members/v1', list: async () => [member], get: async (id: string) => id === member.id ? member : null,
      getByAccountId: async (id: string) => id === 'synthetic-member' ? member : null,
      create: never, update: never, setStatus: never, setAccessProfiles: never, history: async () => [],
      reconcileDeclaredAccess: async () => ({ examined: 1, reconciled: 0, results: [] }), exportLegacyFinancialProfiles: async () => [] },
    archive: { contractVersion: 'bonni.archive/v1', authorizeFile: never, filterReadable: async () => [] },
    twoFactor: { contractVersion: 'bonni.two-factor/v1', status: async () => ({ enabled: false }), createPrivateDataChallenge: never,
      verifyPrivateDataChallenge: never, consumePrivateDataChallenge: never },
    moduleSettings: { contractVersion: 'bonni.module-settings/v1', getLegacyJson: async () => null, deleteLegacyJson: never },
    moduleServices: { ...moduleServices.runtime, register(id: string, handler: any) { handlers.set(id, handler); return moduleServices.runtime.register(id, handler); } },
    domainMessages: { contractVersion: 'bonni.domain-messages/v1', publish: never,
      subscribe(id: string) { subscriptions.add(id); return () => { subscriptions.delete(id); }; }, get: async () => null, listByCorrelation: async () => [] },
    eventBus: { on: () => () => {}, emit() {} },
    hubInventory: { contractVersion: 'hub.inventory/v1', mode: async () => ({ installed: true, enabled: true, required: true,
      mode: 'HUB', preference: 'HUB', everShared: false, appKeys: ['app.stueberlapp'], pendingApps: ['app.stueberlapp'] }) },
  };
  const surface = http(), ingress = http.Router();
  const native = await import('../apps/backend/dist/system/native/realtime.module.js');
  const { VerifiedCoreSessionGuard } = await import('../apps/backend/dist/system/native/core-native.module.js');
  const { ZodSerializerInterceptor } = await import('nestjs-zod');
  const { Module } = await import('@nestjs/common');
  class ActualAppRealtimeModule {}
  Module({ controllers: [native.BarRealtimeV2Controller], providers: [
    { provide: native.BAR_REALTIME_PROVIDER, useValue: broker }, VerifiedCoreSessionGuard, ZodSerializerInterceptor,
  ] })(ActualAppRealtimeModule);
  ingress.use(auth.createCurrentUserMiddleware({
    verifyToken(token) { if (!['synthetic-barkeeper', 'synthetic-member'].includes(token)) throw Error('SYNTHETIC_INVALID_TOKEN');
      return { accountId: token, sessionId: 'synthetic-session', credentialRevision: 7, exp: Math.floor(Date.now() / 1000) + 60 }; },
    async findAccount(id) { return { id, loginName: id, type: 'MEMBER', isActive: true, credentialRevision: 7,
      passwordRecoveryLockedAt: null, personId: null, person: null,
      roles: [{ role: { key: 'access:app:app-stueberlapp:' + (id === 'synthetic-barkeeper' ? 'barkeeper' : 'member'), permissions: [] } }] }; },
    async findSession(id, accountId) { return { id, accountId, tokenHash: createHash('sha256').update(accountId).digest('hex'),
      credentialRevision: 7, mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, endedAt: null }; }, warn() {},
  }));
  ingress.use(http.json()); surface.use(ingress); surface.locals.nativeIngress = ingress;
  surface.locals.nativeErrorHandler = errors.errorHandler; surface.locals.nativeModules = [ActualAppRealtimeModule];
  const appRouter = http.Router();
  let release: (() => Promise<void>) | undefined, app: any, detach: (() => void) | undefined, socket: WebSocket | undefined;
  try {
    release = await actual.registerFeatureModule({ app: appRouter, services, logger: { info() {}, warn() {}, error() {} } });
    assert.ok(handlers.has('appBook')); assert.ok(handlers.has('accountErasure'));
    assert.ok(subscriptions.size > 0);
    moduleServices.activate();
    assert.ok(registeredProvider); assert.equal(await registeredProvider.generationReady(), false);
    realtime.activate(); assert.equal(await registeredProvider.generationReady(), false, 'startup alone never grants admission');
    await raw.stueberlSalesConfiguration.create({ data: { scopeKey: 'default', baseProfile: 'BIERDECKEL',
      activeModules: ['tally', 'productGrouping', 'memberPortal', 'personalBierdeckel', 'creditBalance', 'settlement'], mode: 'UNLIMITED_PRODUCTS', moduleSchemaVersion: 5 } });
    const productId = 'synthetic-booking-product', versionId = 'synthetic-booking-version';
    await raw.stueberlProduct.create({ data: { id: productId, sku: 'SYNTHETIC-BOOKING', type: 'DRINK', isStockTracked: false,
      currentVersionId: versionId, versions: { create: { id: versionId, versionNumber: 1, name: 'Synthetic drink', price: '2.50', status: 'ACTIVE', hash: 'synthetic' } } } });
    await raw.stueberlMemberDetails.create({ data: { memberProfileId: memberId, allowNegativeBalance: true } });
    surface.use(appRouter); surface.use(errors.errorHandler);
    app = await surface.createNestApplication(); detach = broker.attach(app.getHttpServer());
    await app.listen(0, '127.0.0.1'); const url = await app.getUrl();
    const fetcher: typeof fetch = (input, init) => { const headers = new Headers(init?.headers); headers.set('Origin', url); return fetch(input, { ...init, headers }); };
    const sdk = createBonniClient(url, fetcher, () => 'synthetic-barkeeper');
    await assert.rejects(sdk.barOpenTabsSnapshot(), { message: 'SDK_HTTP_ERROR', status: 503 });
    const endpoint = url + '/api/apps/stueberlapp/application-docks/bar/orders';
    const body = { memberId, clientOrderId: 'synthetic-registration-order-1', items: [{ productId, productVersionId: versionId, quantity: 2 }] };
    const request = () => fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer synthetic-barkeeper', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 401);
    assert.equal((await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer synthetic-member', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 403);
    const response = await request(), payload = await response.json();
    assert.equal(response.status, 200, JSON.stringify(payload)); assert.equal(payload.result.sent, true, JSON.stringify(payload));
    assert.equal(await raw.tabGroup.count(), 1); assert.equal(await raw.tab.count(), 1);
    const booked = await raw.tabSession.findFirst({ where: { memberId } }); assert.ok(booked);
    assert.equal(Number(booked.totalAmount), 500);
    const before = await counts(), replay = await request(), replayed = await replay.json();
    assert.equal(replay.status, 200, JSON.stringify(replayed)); assert.equal(replayed.result.replayed, true, JSON.stringify(replayed));
    assert.equal(await raw.tabGroup.count(), 1); assert.equal(await raw.tab.count(), 1);
    assert.deepEqual(await counts(), before, 'identical replay creates no second booking or realtime revision');
    const analysis = await fetch(url + '/api/apps/stueberlapp/application-docks/bar/analysis', { headers: { Authorization: 'Bearer synthetic-barkeeper' } });
    const loaded = await analysis.json(); assert.equal(analysis.status, 200, JSON.stringify(loaded));
    assert.equal(loaded.data.openBierdeckelByMember[memberId].totalAmountCents, 500);
    const cursor = await registeredProvider.cursor();
    admission.allow(cursor);
    assert.equal(await registeredProvider.generationReady(), true, 'actual App callback uses the Core filesystem/database admission validator');
    const snapshot = await sdk.barOpenTabsSnapshot(); assert.equal(snapshot.data.openBierdeckelByMember[memberId]!.totalAmountCents, 500);
    const ticket = await sdk.issueBarTicketV2();
    socket = new WebSocket(url.replace(/^http/, 'ws') + ticket.path, [ticket.protocol, 'ticket.' + ticket.ticket], { origin: url });
    const connected = once(socket, 'message'); await once(socket, 'open'); await connected;
    const liveSocket = socket;
    const invalidated = new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => { liveSocket.off('message', observe); reject(Error('ACTUAL_APP_ORDER_NOTICE_TIMEOUT')); }, 5000);
      function observe(data: unknown) {
        const parsed = barOpenTabsNoticeSchema.safeParse(JSON.parse(String(data)));
        if (parsed.success && BigInt(parsed.data.revision) > BigInt(snapshot.revision)) { clearTimeout(deadline); liveSocket.off('message', observe); resolve(); }
      }
      liveSocket.on('message', observe);
    });
    const second = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer synthetic-barkeeper', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, clientOrderId: 'synthetic-registration-order-2', items: [{ productId, productVersionId: versionId, quantity: 1 }] }) });
    const secondResult = await second.json(); assert.equal(second.status, 200, JSON.stringify(secondResult)); assert.equal(secondResult.result.sent, true, JSON.stringify(secondResult));
    await invalidated;
    const delta = await sdk.barOpenTabsDelta({ streamId: snapshot.streamId, afterRevision: snapshot.revision });
    assert.equal(delta.reset, false); assert.ok(delta.events.length > 0);
    assert.equal((await sdk.barOpenTabsSnapshot()).data.openBierdeckelByMember[memberId]!.totalAmountCents, 750);
    const revoked = once(liveSocket, 'close'); await admission.deny();
    await assert.rejects(sdk.barOpenTabsSnapshot(), { message: 'SDK_HTTP_ERROR', status: 503 }); await revoked;
    assert.equal(await registeredProvider.generationReady(), false);
  } finally {
    socket?.terminate(); detach?.();
    try { await release?.(); } finally { await realtime.dispose(); await broker.dispose(); await moduleServices.dispose(); await app?.close(); await admission.close(); }
  }
  assert.equal(subscriptions.size, 0, 'App disposal revokes message handlers');
});
