import assert from 'node:assert/strict';
import test from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

test('registered-workflow expansion preserves legacy rows, clients and ACLs with a bounded DDL lock', { timeout: 30_000 }, async () => {
  const listener = createServer();
  await new Promise<void>(done => listener.listen(0, '127.0.0.1', done));
  const port = (listener.address() as { port: number }).port;
  await new Promise<void>(done => listener.close(() => done()));
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-pdf-expand-'));
  const password = randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'pdf_expand_test', password, port,
    persistent: false, autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog: () => {}, onError: () => {} });
  const clients: Client[] = [];
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase('pdf_expand');
    const connection = { host: '127.0.0.1', port, user: 'pdf_expand_test', password, database: 'pdf_expand' };
    const db = new Client(connection); clients.push(db); await db.connect();
    await db.query(`CREATE SCHEMA core; CREATE TABLE core."BackgroundPdfTask" (
      id text PRIMARY KEY, "requestedBy" text NOT NULL, "documentId" text NOT NULL, "sourceVersion" text NOT NULL,
      operation text NOT NULL, status text NOT NULL DEFAULT 'PENDING', "attemptCount" integer NOT NULL DEFAULT 0,
      "leaseToken" text, "leaseUntil" timestamp(3), "resultRef" text, "lastErrorCode" text, "originRequestId" text,
      "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL);
      INSERT INTO core."BackgroundPdfTask" (id,"requestedBy","documentId","sourceVersion",operation,"updatedAt")
      VALUES ('legacy','owner','document','v1','pdf',CURRENT_TIMESTAMP);`);
    const legacy = (await db.query('SELECT * FROM core."BackgroundPdfTask" WHERE id=$1', ['legacy'])).rows[0];
    const security = async () => (await db.query(`SELECT relowner,relacl FROM pg_class WHERE oid='core."BackgroundPdfTask"'::regclass`)).rows[0];
    const before = await security();
    const migration = await readFile(new URL('../apps/backend/ops/migrations/20261224-registered-pdf-workflows.sql', import.meta.url), 'utf8');
    await db.query(migration); await db.query(migration);
    const expanded = (await db.query('SELECT * FROM core."BackgroundPdfTask" WHERE id=$1', ['legacy'])).rows[0];
    for (const [field, value] of Object.entries(legacy)) assert.deepEqual(expanded[field], value, field);
    assert.equal(expanded.authorizationRevision, 0);
    for (const field of ['processorKey', 'descriptorCiphertext', 'descriptorHash', 'authorizationCiphertext', 'lastErrorStatus']) assert.equal(expanded[field], null);
    assert.deepEqual(await security(), before);
    // An unchanged older client can still write its original columns.
    await db.query(`INSERT INTO core."BackgroundPdfTask" (id,"requestedBy","documentId","sourceVersion",operation,"updatedAt")
      VALUES ('legacy-after-expand','owner','another','v1','pdf',CURRENT_TIMESTAMP)`);
    assert.equal((await db.query('SELECT "authorizationRevision" FROM core."BackgroundPdfTask" WHERE id=$1', ['legacy-after-expand'])).rows[0].authorizationRevision, 0);
    const blocker = new Client(connection); clients.push(blocker); await blocker.connect();
    await blocker.query('BEGIN; LOCK TABLE core."BackgroundPdfTask" IN ACCESS EXCLUSIVE MODE');
    const started = Date.now();
    await assert.rejects(db.query(migration), (error: unknown) => (error as { code?: string }).code === '55P03');
    assert.ok(Date.now() - started < 5_000, 'DDL did not honor its lock budget');
    await db.query('ROLLBACK'); await blocker.query('ROLLBACK');
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM core."BackgroundPdfTask"')).rows[0].count, 2);
  } finally {
    await Promise.allSettled(clients.map(client => client.end()));
    await postgres.stop().catch(() => undefined); await rm(directory, { recursive: true, force: true });
  }
});
