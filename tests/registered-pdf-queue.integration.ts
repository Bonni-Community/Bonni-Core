import assert from 'node:assert/strict';
import test from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import type { RequestIdentity, RequestSessionAssurance } from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

const schema = 'bonni.test.inbox-continuation/v1';
const requestId = 'synthetic-registered-pdf-request';
const privateGrant = 'SYNTHETIC-PRIVATE-GRANT-MUST-NOT-BE-PERSISTED';
type Context = {
  signal: AbortSignal;
  authorize(): Promise<void>;
  actor: { accountId: string; loginName: string };
  grantToken: string | null;
};
type Descriptor = { schema: string; idempotencyKey: string; documentVersion: string; privateLabel: string };
type Hooks = {
  authorize?: (descriptor: Descriptor, context: Context) => Promise<void>;
  beforeArtifact?: (context: Context) => Promise<void>;
  afterArtifact?: (context: Context) => Promise<void>;
  afterCommit?: (context: Context) => Promise<void>;
  waitTimeoutMs?: number;
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function until(check: () => Promise<boolean>, label: string, maximum = 20_000) {
  const deadline = Date.now() + maximum;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('Timed out: ' + label);
}
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function startRedis(binary: string, directory: string) {
  const port = await freePort();
  const child = spawn(binary, ['--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no', '--dir', directory],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Disposable Redis did not become ready.')), 10_000);
    child.stdout.on('data', chunk => {
      output += String(chunk);
      if (output.includes('Ready to accept connections')) { clearTimeout(timer); resolve(); }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('Disposable Redis exited before readiness.')); });
  });
  return { child, port, url: 'redis://127.0.0.1:' + port };
}
async function stopChild(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit'); child.kill('SIGTERM'); await exit;
}
function descriptor(id: string): Descriptor {
  return { schema, idempotencyKey: id, documentVersion: 'v1', privateLabel: 'synthetic-document-title-never-in-redis' };
}
const job = (id: string) => ({ documentId: id, sourceVersion: 'v1', operation: 'pdf' as const });

async function crashAfterArtifact() {
  const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } });
  const { createModulePdfJobs } = await import('../apps/backend/dist/core/background-jobs/module-pdf-jobs.js');
  const { runWithVerifiedRequestIdentity } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
  const actor = JSON.parse(process.env.BONNI_PDF_ACCEPTANCE_ACTOR!) as RequestIdentity;
  const assurance = JSON.parse(process.env.BONNI_PDF_ACCEPTANCE_ASSURANCE!) as RequestSessionAssurance;
  const runtime = createModulePdfJobs('app.kontorapp', db, process.env.BONNI_REDIS_URL, undefined, {}, {
    encryptionKey: Buffer.from(process.env.BONNI_PDF_ACCEPTANCE_KEY!, 'hex'), leaseMs: 300, pollIntervalMs: 20, waitTimeoutMs: 30_000,
    async reloadSession() { return actor; },
    async readInstance() { return { organizationId: 'org:synthetic', tenantId: 'tenant:synthetic' }; },
  });
  runtime.runtime.registerProcessor(schema, {
    async authorize() {},
    async execute(input: Descriptor, context: Context) {
      await context.authorize();
      await db.$executeRawUnsafe('INSERT INTO queue_acceptance.artifact (id,version) VALUES ($1,$2) ON CONFLICT DO NOTHING', input.idempotencyKey, input.documentVersion);
      process.send?.({ type: 'artifact-durable' });
      await new Promise<void>(() => {});
      return input.idempotencyKey;
    },
  });
  runtime.activate();
  await runWithVerifiedRequestIdentity(actor, () => runtime.runtime.runRegistered(job('hard-crash'), descriptor('hard-crash')), assurance);
}

if (process.env.BONNI_PDF_ACCEPTANCE_CHILD === 'artifact-crash') {
  await crashAfterArtifact();
} else test('registered Kontor continuation uses real Redis and PostgreSQL across replay, recovery and revocation', { timeout: 180_000 }, async t => {
  const binary = process.env.BONNI_TEST_REDIS_BINARY;
  assert.ok(binary && path.isAbsolute(binary), 'BONNI_TEST_REDIS_BINARY must identify the disposable test Redis binary.');
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-registered-pdf-'));
  const password = randomBytes(24).toString('hex'), port = await freePort();
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'pdf_queue_test', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='],
    onLog: () => {}, onError: () => {} });
  let database: PrismaClient | undefined, redis: Awaited<ReturnType<typeof startRedis>> | undefined, inspectionQueue: Queue | undefined;
  const runtimes = new Set<{ dispose(): Promise<void> }>();
  t.after(async () => {
    await Promise.allSettled([...runtimes].map(runtime => runtime.dispose()));
    await inspectionQueue?.close();
    await database?.$disconnect();
    await stopChild(redis?.child);
    await postgres.stop().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('registered_pdf');
  const url = `postgresql://pdf_queue_test:${password}@127.0.0.1:${port}/registered_pdf?schema=core`;
  process.env.MASTER_KEY = 'synthetic-registered-pdf-test-key';
  process.env.DATABASE_URL = url; process.env.SERVER_DATABASE_URL = url; process.env.LOCAL_DATABASE_URL = url;
  process.env.BONNI_STORAGE_ROOT = path.join(directory, 'storage');
  process.env.BONNI_RUNTIME_STATE_ROOT = path.join(directory, 'state');
  process.env.SYSTEM_SLOT_ROLE = 'active';
  const bootstrap = spawn(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'],
    { cwd: path.resolve('apps/backend'), env: process.env, stdio: 'ignore' });
  const [bootstrapCode] = await once(bootstrap, 'exit');
  assert.equal(bootstrapCode, 0, 'Disposable PostgreSQL schema bootstrap failed.');
  database = new PrismaClient({ datasources: { db: { url } } });
  const db = database;
  await db.authProvider.create({ data: { id: 'pdf-local', key: 'pdf-local', name: 'Synthetic local', type: 'LOCAL' } });
  await db.account.create({ data: { id: 'pdf-alice', loginName: 'pdf-alice', type: 'MEMBER', authProviderId: 'pdf-local', credentialRevision: 1 } });
  await db.$executeRawUnsafe('CREATE SCHEMA queue_acceptance');
  await db.$executeRawUnsafe('CREATE TABLE queue_acceptance.artifact (id text PRIMARY KEY, version text NOT NULL)');
  await db.$executeRawUnsafe('CREATE TABLE queue_acceptance.receipt (id text PRIMARY KEY, artifact text NOT NULL, actor text NOT NULL)');
  await db.$executeRawUnsafe('CREATE TABLE queue_acceptance.audit (id text PRIMARY KEY)');
  redis = await startRedis(binary, directory);
  const connection = { host: '127.0.0.1', port: redis.port };
  const { createModulePdfJobs } = await import('../apps/backend/dist/core/background-jobs/module-pdf-jobs.js');
  const { PDF_QUEUE } = await import('../apps/backend/dist/core/background-jobs/pdf-queue.js');
  const { runWithVerifiedRequestIdentity, getVerifiedRequestSessionAssurance } = await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
  const { withDiagnosticRequest } = await import('../apps/backend/dist/core/logger/diagnostic-context.js');
  inspectionQueue = new Queue(PDF_QUEUE, { connection });
  const queue = inspectionQueue;
  const encryptionKey = randomBytes(32);
  const actor: RequestIdentity = { accountId: 'pdf-alice', loginName: 'pdf-alice', type: 'MEMBER', roles: ['access:app:app-kontorapp:manager'],
    permissions: ['module.app-kontorapp.manager'], allowedApps: ['app.kontorapp'], personId: null, memberId: null, credentialRevision: 1 };
  const assurance: RequestSessionAssurance = { sessionId: 'pdf-session', accountId: actor.accountId, credentialRevision: 1,
    mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  let sessionAllowed = true, permissionsAllowed = true, version = 'v1', tenant = 'tenant:synthetic', executes = 0, renders = 0;
  let extraSessionId: string | null = null;
  function authenticated<T>(work: () => T, session = assurance): T {
    return runWithVerifiedRequestIdentity(actor, () => withDiagnosticRequest({ requestId, method: 'POST', path: '/synthetic/registered-pdf' }, work), session);
  }
  function runtime(hooks: Hooks = {}, storage: PrismaClient = db) {
    const value = createModulePdfJobs('app.kontorapp', storage, redis!.url, undefined, {}, {
      encryptionKey, waitTimeoutMs: hooks.waitTimeoutMs ?? 8_000, pollIntervalMs: 20, leaseMs: 300,
      async reloadSession(saved: RequestSessionAssurance) {
        if (!sessionAllowed || saved.accountId !== actor.accountId || saved.sessionId !== assurance.sessionId && saved.sessionId !== extraSessionId) {
          throw Object.assign(Error('PDF_SESSION_REVOKED'), { code: 'PDF_SESSION_REVOKED', statusCode: 403 });
        }
        return permissionsAllowed ? actor : { ...actor, permissions: [], roles: [], allowedApps: [] };
      },
      async readInstance() { return { organizationId: 'org:synthetic', tenantId: tenant }; },
    });
    runtimes.add(value);
    const processor = {
      async authorize(input: Descriptor, context: Context) {
        assert.equal(context.actor.accountId, actor.accountId);
        if (input.documentVersion !== version) throw Object.assign(Error('PDF_SOURCE_VERSION_CHANGED'), { code: 'PDF_SOURCE_VERSION_CHANGED', statusCode: 409 });
        await hooks.authorize?.(input, context);
      },
      async execute(input: Descriptor, context: Context) {
        executes++;
        await context.authorize();
        const existing = await db.$queryRawUnsafe<Array<{ id: string }>>('SELECT id FROM queue_acceptance.receipt WHERE id=$1', input.idempotencyKey);
        if (existing.length) return existing[0]!.id;
        await hooks.beforeArtifact?.(context);
        await context.authorize(); context.signal.throwIfAborted();
        const created = await db.$executeRawUnsafe('INSERT INTO queue_acceptance.artifact (id,version) VALUES ($1,$2) ON CONFLICT DO NOTHING', input.idempotencyKey, input.documentVersion);
        if (created) renders++;
        await hooks.afterArtifact?.(context);
        await context.authorize(); context.signal.throwIfAborted();
        const result = await db.$transaction(async tx => {
          await context.authorize(); context.signal.throwIfAborted();
          await tx.$executeRawUnsafe('INSERT INTO queue_acceptance.receipt (id,artifact,actor) VALUES ($1,$1,$2) ON CONFLICT DO NOTHING', input.idempotencyKey, context.actor.accountId);
          await tx.$executeRawUnsafe('INSERT INTO queue_acceptance.audit (id) VALUES ($1) ON CONFLICT DO NOTHING', input.idempotencyKey);
          await context.authorize(); context.signal.throwIfAborted();
          return input.idempotencyKey;
        });
        await hooks.afterCommit?.(context);
        return result;
      },
    };
    value.runtime.registerProcessor(schema, processor);
    value.activate();
    return value;
  }
  async function stop(value: ReturnType<typeof runtime>) { await value.dispose(); runtimes.delete(value); }
  async function count(table: 'artifact' | 'receipt' | 'audit', id: string) {
    return (await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM queue_acceptance.${table} WHERE id=$1`, id))[0]!.n;
  }
  async function clean() {
    await Promise.allSettled([...runtimes].map(value => value.dispose())); runtimes.clear();
    await queue.obliterate({ force: true }); await db.backgroundPdfTask.deleteMany();
    await db.$executeRawUnsafe('TRUNCATE queue_acceptance.artifact,queue_acceptance.receipt,queue_acceptance.audit');
    sessionAllowed = true; permissionsAllowed = true; version = 'v1'; tenant = 'tenant:synthetic'; executes = 0; renders = 0; extraSessionId = null;
  }

  await t.test('real Redis delivers one registered continuation; SQL and Redis contain no grant or plaintext descriptor', async () => {
    await clean(); const current = runtime();
    const first = authenticated(() => current.runtime.runRegistered(job('deliver'), descriptor('deliver'), { grantToken: privateGrant }));
    assert.equal(await first, 'deliver');
    const row = await db.backgroundPdfTask.findFirstOrThrow();
    assert.equal(row.status, 'COMPLETED'); assert.equal(row.originRequestId, requestId);
    assert.equal(executes, 1); assert.equal(renders, 1);
    assert.equal(await count('receipt', 'deliver'), 1); assert.equal(await count('audit', 'deliver'), 1);
    const serialized = JSON.stringify(row);
    assert.equal(serialized.includes(privateGrant), false); assert.equal(serialized.includes(descriptor('deliver').privateLabel), false);
    assert.ok((row as Record<string, unknown>).descriptorCiphertext); assert.ok((row as Record<string, unknown>).authorizationCiphertext);
    const transported = await queue.getJob(row.id); assert.ok(transported);
    assert.deepEqual(Object.keys(transported.data).sort(), ['id', 'originRequestId']);
    assert.equal(JSON.stringify(transported.data).includes(privateGrant), false);
    assert.equal(await authenticated(() => current.runtime.runRegistered(job('deliver'), descriptor('deliver'), { grantToken: privateGrant })), 'deliver');
    assert.equal(executes, 1); await stop(current);
  });

  await t.test('concurrent duplicates share one task and conflicting descriptor is rejected', async () => {
    await clean(); const current = runtime();
    const [left, right] = await Promise.all([
      authenticated(() => current.runtime.runRegistered(job('duplicate'), descriptor('duplicate'))),
      authenticated(() => current.runtime.runRegistered(job('duplicate'), descriptor('duplicate'))),
    ]);
    assert.equal(left, right); assert.equal(await db.backgroundPdfTask.count(), 1);
    assert.equal(executes, 1); assert.equal(await count('receipt', 'duplicate'), 1);
    await assert.rejects(authenticated(() => current.runtime.runRegistered(job('duplicate'), { ...descriptor('duplicate'), privateLabel: 'changed descriptor' })), error => {
      assert.match(String((error as Error).message), /CONFLICT/); return true;
    });
    await stop(current);
  });

  await t.test('restart and lost Redis reference reconstruct work from SQL without original closures', async () => {
    await clean(); const started = deferred();
    const old = runtime({ beforeArtifact: async context => {
      started.resolve(); await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
    } });
    const original = authenticated(() => old.runtime.runRegistered(job('restart'), descriptor('restart')));
    const originalRejection = assert.rejects(original);
    await started.promise; await stop(old); await originalRejection;
    await queue.obliterate({ force: true });
    const next = runtime();
    await until(async () => (await db.backgroundPdfTask.findFirst())?.status === 'COMPLETED', 'rehydrated task completion');
    assert.equal(await count('receipt', 'restart'), 1); assert.equal(renders, 1);
    const task = await db.backgroundPdfTask.findFirstOrThrow();
    assert.equal(await authenticated(() => next.runtime.resume(task.id)), 'restart');
    await stop(next);
  });

  await t.test('a private grant never survives restart; fresh same-descriptor authorization resumes the task', async () => {
    await clean(); const started = deferred();
    const old = runtime({ beforeArtifact: async context => {
      assert.equal(context.grantToken, privateGrant); started.resolve();
      await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
    } });
    const waiting = authenticated(() => old.runtime.runRegistered(job('private-restart'), descriptor('private-restart'), { grantToken: privateGrant }));
    const rejection = assert.rejects(waiting); await started.promise; await stop(old); await rejection;
    await queue.obliterate({ force: true }); const next = runtime();
    await until(async () => (await db.backgroundPdfTask.findFirst())?.status === 'WAITING_AUTHORIZATION', 'fresh private grant required');
    assert.equal(await count('receipt', 'private-restart'), 0);
    assert.equal(await authenticated(() => next.runtime.runRegistered(job('private-restart'), descriptor('private-restart'), { grantToken: privateGrant })), 'private-restart');
    assert.equal(await count('receipt', 'private-restart'), 1); await stop(next);
  });

  await t.test('a killed worker process is replaced after SQL lease expiry without recreating its durable artifact', async t => {
    await clean();
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], {
      cwd: process.cwd(), env: { ...process.env, BONNI_PDF_ACCEPTANCE_CHILD: 'artifact-crash',
        BONNI_REDIS_URL: redis!.url, BONNI_PDF_ACCEPTANCE_KEY: encryptionKey.toString('hex'),
        BONNI_PDF_ACCEPTANCE_ACTOR: JSON.stringify(actor), BONNI_PDF_ACCEPTANCE_ASSURANCE: JSON.stringify(assurance) },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let childOutput = '';
    child.stdout!.on('data', chunk => { childOutput += String(chunk); });
    child.stderr!.on('data', chunk => { childOutput += String(chunk); });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) { const exit = once(child, 'exit'); child.kill('SIGKILL'); await exit; }
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Crash fixture did not persist its artifact: ' + childOutput.slice(-1000))), 15_000);
      child.on('message', value => {
        if (value && typeof value === 'object' && 'type' in value && value.type === 'artifact-durable') { clearTimeout(timer); resolve(); }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(Error('Crash fixture exited before its checkpoint: ' + childOutput.slice(-1000))); });
    });
    const exit = once(child, 'exit'); child.kill('SIGKILL'); await exit;
    assert.equal(await count('artifact', 'hard-crash'), 1); assert.equal(await count('receipt', 'hard-crash'), 0);
    await queue.obliterate({ force: true });
    await until(async () => {
      const task = await db.backgroundPdfTask.findFirst();
      return Boolean(task?.leaseUntil && task.leaseUntil < new Date());
    }, 'crashed worker SQL lease expiry');
    const replacement = runtime();
    await until(async () => (await db.backgroundPdfTask.findFirst())?.status === 'COMPLETED', 'replacement process continuation');
    assert.equal(await count('artifact', 'hard-crash'), 1); assert.equal(await count('receipt', 'hard-crash'), 1);
    assert.equal(await count('audit', 'hard-crash'), 1); assert.equal(renders, 0);
    await stop(replacement);
  });

  await t.test('revocation and document version change between artifact and commit leave no receipt or audit', async () => {
    for (const change of ['session', 'permissions', 'version', 'tenant'] as const) {
      await clean(); const started = deferred(), release = deferred();
      const current = runtime({ afterArtifact: async () => { started.resolve(); await release.promise; } });
      const id = 'revoked-' + change;
      const rejected = assert.rejects(authenticated(() => current.runtime.runRegistered(job(id), descriptor(id))));
      await started.promise;
      if (change === 'session') sessionAllowed = false;
      if (change === 'permissions') permissionsAllowed = false;
      if (change === 'version') version = 'v2';
      if (change === 'tenant') tenant = 'tenant:changed';
      release.resolve(); await rejected;
      assert.equal(await count('receipt', id), 0); assert.equal(await count('audit', id), 0);
      await stop(current);
    }
  });

  await t.test('already revoked sessions, roles and source versions never enter the registered execute callback', async () => {
    for (const change of ['session', 'permissions', 'version'] as const) {
      await clean(); const current = runtime();
      if (change === 'session') sessionAllowed = false;
      if (change === 'permissions') permissionsAllowed = false;
      if (change === 'version') version = 'v2';
      const id = 'before-start-' + change;
      await assert.rejects(authenticated(() => current.runtime.runRegistered(job(id), descriptor(id))));
      assert.equal(executes, 0); assert.equal(await count('artifact', id), 0); assert.equal(await count('receipt', id), 0);
      await stop(current);
    }
  });

  await t.test('stop before artifact aborts admitted work, waits for it and immediately rejects new runs', async t => {
    await clean(); const started = deferred(), release = deferred(); let aborted = false;
    t.after(() => release.resolve());
    const current = runtime({ beforeArtifact: async context => {
      context.signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      started.resolve(); await release.promise;
    } });
    const original = authenticated(() => current.runtime.runRegistered(job('stopped'), descriptor('stopped')));
    const rejected = assert.rejects(original); await started.promise;
    const closing = current.dispose(); assert.equal(current.dispose(), closing);
    await assert.rejects(authenticated(() => current.runtime.runRegistered(job('late'), descriptor('late'))), /INACTIVE|DISPOSED/);
    let finished = false; void closing.then(() => { finished = true; });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(aborted, true); assert.equal(finished, false);
    release.resolve(); await closing; await rejected; runtimes.delete(current);
    assert.equal(await count('artifact', 'stopped'), 0); assert.equal(await count('receipt', 'stopped'), 0);
  });

  await t.test('artifact-before-commit and commit-before-ACK retries preserve one receipt and artifact', async () => {
    for (const boundary of ['artifact', 'commit'] as const) {
      await clean(); let failed = false;
      const crash = async () => { if (!failed) { failed = true; throw Error('SYNTHETIC_ACK_BOUNDARY_FAILURE'); } };
      const current = runtime(boundary === 'artifact' ? { afterArtifact: crash } : { afterCommit: crash });
      const id = 'replay-' + boundary;
      assert.equal(await authenticated(() => current.runtime.runRegistered(job(id), descriptor(id))), id);
      assert.ok(executes >= 2); assert.equal(renders, 1);
      assert.equal(await count('receipt', id), 1); assert.equal(await count('audit', id), 1);
      await stop(current);
    }
  });

  await t.test('Kontor transaction conflicts retry both admission and execution, with a five-attempt bound', async () => {
    const conflict = () => Object.assign(Error('Synthetic transaction was serialized concurrently.'), { code: 'KONTOR_CONCURRENT_MUTATION', statusCode: 409 });
    for (const phase of ['admit', 'execute'] as const) {
      await clean(); let failed = false;
      const failOnce = async () => { if (!failed) { failed = true; throw conflict(); } };
      const current = runtime(phase === 'admit' ? { authorize: failOnce } : { beforeArtifact: failOnce });
      const id = 'concurrent-' + phase;
      assert.equal(await authenticated(() => current.runtime.runRegistered(job(id), descriptor(id))), id);
      const task = await db.backgroundPdfTask.findFirstOrThrow();
      assert.equal(task.status, 'COMPLETED'); assert.equal(task.attemptCount, 2);
      assert.equal(task.lastErrorCode, null); assert.equal(task.lastErrorStatus, null);
      assert.equal(executes, phase === 'admit' ? 1 : 2);
      assert.equal(await count('artifact', id), 1); assert.equal(await count('receipt', id), 1); assert.equal(await count('audit', id), 1);
      await stop(current);
    }
    await clean();
    const exhausted = runtime({ authorize: async () => { throw conflict(); }, waitTimeoutMs: 25_000 });
    await assert.rejects(authenticated(() => exhausted.runtime.runRegistered(job('bounded-conflict'), descriptor('bounded-conflict'))), { code: 'KONTOR_CONCURRENT_MUTATION' });
    const task = await db.backgroundPdfTask.findFirstOrThrow();
    assert.equal(task.status, 'FAILED'); assert.equal(task.attemptCount, 5); assert.equal(executes, 0);
    await stop(exhausted);
  });

  await t.test('fresh grants supplied during an older active lease are rebound once after authorization expires', async t => {
    for (const mode of ['run', 'resume'] as const) {
      await clean();
      const started = deferred(), release = deferred(); t.after(() => release.resolve());
      const id = 'fresh-during-lease-' + mode;
      const oldGrant = 'SYNTHETIC-OLD-GRANT'; let allowedGrant = oldGrant, blocked = false, freshReads = 0;
      extraSessionId = 'synthetic-new-session-' + mode;
      const freshSession: RequestSessionAssurance = { ...assurance, sessionId: extraSessionId };
      // Observe real SQL queries, preserving their results. Two reads under the
      // new session prove its call has reached the active-lease wait path.
      const observed = db.$extends({ query: { backgroundPdfTask: {
        async findUnique({ args, query }) {
          const row = await query(args);
          if (getVerifiedRequestSessionAssurance()?.sessionId === freshSession.sessionId && row?.status === 'PROCESSING') freshReads++;
          return row;
        },
      } } });
      const current = runtime({
        authorize: async (_input, context) => {
          if (context.grantToken !== allowedGrant) throw Object.assign(Error('Synthetic private authorization expired.'), {
            code: 'PROTECTED_ORGANIZATION_GRANT_REQUIRED', statusCode: 401,
          });
        },
        beforeArtifact: async () => { if (!blocked) { blocked = true; started.resolve(); await release.promise; } },
      }, observed as unknown as PrismaClient);
      const original = authenticated(() => current.runtime.runRegistered(job(id), descriptor(id), { grantToken: oldGrant }));
      const originalRejected = assert.rejects(original, /AUTHORIZATION|GRANT/);
      await started.promise;
      const before = await db.backgroundPdfTask.findFirstOrThrow();
      const refreshed = authenticated(() => mode === 'run'
        ? current.runtime.runRegistered(job(id), descriptor(id), { grantToken: privateGrant })
        : current.runtime.resume(before.id, { grantToken: privateGrant }), freshSession);
      await until(async () => freshReads >= 2, 'new caller waits for the existing active lease');
      const stillActive = await db.backgroundPdfTask.findUniqueOrThrow({ where: { id: before.id } });
      assert.equal(stillActive.status, 'PROCESSING'); assert.equal(stillActive.leaseToken, before.leaseToken);
      assert.equal(stillActive.authorizationRevision, before.authorizationRevision);
      allowedGrant = privateGrant; release.resolve();
      assert.equal(await refreshed, id); await originalRejected;
      const completed = await db.backgroundPdfTask.findUniqueOrThrow({ where: { id: before.id } });
      assert.equal(completed.status, 'COMPLETED');
      assert.equal(completed.authorizationRevision, before.authorizationRevision + 2);
      assert.equal(JSON.stringify(completed).includes(privateGrant), false); assert.equal(JSON.stringify(completed).includes(oldGrant), false);
      assert.equal(await count('receipt', id), 1); assert.equal(await count('audit', id), 1);
      await stop(current);
    }
  });
});
