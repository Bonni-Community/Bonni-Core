import assert from 'node:assert/strict';
import test from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { readInitialAppRealtimeScope } from '../apps/backend/scripts/backup/app-realtime-admission.mjs';
import type { RestoreAuthority } from '../apps/backend/scripts/backup/restore-host-runtime.mjs';

test('real PostgreSQL initial admission reader rejects active writers, foreign DB identities and restored history', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-initial-admission-pg-'));
  const port = await new Promise<number>(resolve => { const socket = createServer(); socket.listen(0, '127.0.0.1', () => { const value = (socket.address() as { port: number }).port; socket.close(() => resolve(value)); }); });
  const password = randomBytes(24).toString('hex'), streamId = randomUUID(), revision = '9007199254740993';
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), user: 'admission_admin', password, port, persistent: false,
    autoRehydrateSymlinks: true, postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='], onLog() {}, onError() {} });
  const url = (database: string) => `postgresql://admission_admin:${password}@127.0.0.1:${port}/${database}`;
  const clients = new Set<pg.Client>();
  async function connect() { const client = new pg.Client({ connectionString: url('admission_app') }); clients.add(client); await client.connect(); return client; }
  async function use<T>(work: (client: pg.Client) => Promise<T>) { const client = await connect(); try { return await work(client); } finally { clients.delete(client); await client.end(); } }
  t.after(async () => { await Promise.allSettled([...clients].map(client => client.end())); await postgres.stop(); await rm(directory, { recursive: true, force: true }); });
  await postgres.initialise(); await postgres.start(); await postgres.createDatabase('admission_app');
  const physical = await use(async client => {
    await client.query(`CREATE ROLE stueberl_owner NOLOGIN NOINHERIT; CREATE SCHEMA stueberl AUTHORIZATION stueberl_owner;
      SET ROLE stueberl_owner;
      CREATE TABLE stueberl."StueberlRealtimeState"(scope text PRIMARY KEY,"streamId" uuid NOT NULL,revision bigint NOT NULL,"updatedAt" timestamp(3) NOT NULL);
      CREATE TABLE stueberl."StueberlRealtimeRestoreReceipt"("operationId" uuid PRIMARY KEY);
      RESET ROLE`);
    await client.query('INSERT INTO stueberl."StueberlRealtimeState" VALUES($1,$2,$3,now())', ['stueberl.bar.open-tabs', streamId, revision]);
    return (await client.query('SELECT (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid,(SELECT system_identifier::text FROM pg_control_system()) AS cluster')).rows[0];
  });
  const authority = { profile: { targets: [{ key: 'main', database: 'admission_app', clusterKey: 'main', bindings: [{ domain: 'stueberl', schema: 'stueberl', role: 'stueberl_user', target: 'normal' }] }] },
    maintenanceProfiles: { main: { maintenanceUrl: url('postgres') } } } as unknown as RestoreAuthority;
  const target = { database: 'admission_app', clusterId: physical.cluster, originalOid: physical.oid };
  await t.test('reads the exact existing generation and full BIGINT without changing either', async () => {
    const scopes = await readInitialAppRealtimeScope(authority, 'main', target);
    assert.equal(scopes[0]?.streamId, streamId); assert.equal(scopes[0]?.revision, revision);
    assert.equal(scopes[0]?.databaseOid, String(physical.oid));
    assert.deepEqual(await use(async client => (await client.query('SELECT "streamId"::text,revision::text FROM stueberl."StueberlRealtimeState"')).rows[0]), { streamId, revision });
  });
  await t.test('an actual additional DB connection prevents initial admission', async () => {
    const writer = await connect();
    try { await assert.rejects(readInitialAppRealtimeScope(authority, 'main', target), /DATABASE_NOT_QUIESCENT/); }
    finally { clients.delete(writer); await writer.end(); }
  });
  await t.test('a different physical database OID or cluster cannot reuse the same stream', async () => {
    await assert.rejects(readInitialAppRealtimeScope(authority, 'main', { ...target, originalOid: target.originalOid + 1 }), /DATABASE_NOT_QUIESCENT/);
    await assert.rejects(readInitialAppRealtimeScope(authority, 'main', { ...target, clusterId: '1' }), /DATABASE_NOT_QUIESCENT/);
  });
  await t.test('a restored App history requires the actual restore-completion path', async () => {
    await use(client => client.query('INSERT INTO stueberl."StueberlRealtimeRestoreReceipt" VALUES($1)', [randomUUID()]));
    await assert.rejects(readInitialAppRealtimeScope(authority, 'main', target), /INITIAL_RESTORE_HISTORY_PRESENT/);
    await use(client => client.query('DELETE FROM stueberl."StueberlRealtimeRestoreReceipt"'));
  });
  await t.test('uninitialized App state is rejected rather than fabricated', async () => {
    await use(client => client.query('DELETE FROM stueberl."StueberlRealtimeState"'));
    await assert.rejects(readInitialAppRealtimeScope(authority, 'main', target), /INITIAL_STATE_REQUIRED/);
    assert.equal(await use(async client => (await client.query('SELECT count(*)::int AS count FROM stueberl."StueberlRealtimeState"')).rows[0].count), 0);
  });
});
