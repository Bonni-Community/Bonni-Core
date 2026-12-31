import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  erasePersonalNextcloudConnections,
  verifyPersonalNextcloudConnectionsErased,
} from '../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-repository.js';

const ANNA = 'clz4w22l6000008l4abcde111';
const BERT = '193147db-644a-4bb7-81bf-cba1a65559a9';
const OTHER = 'clz4w22l6000008l4abcde222';
const connectionKey = (owner: string, id = 'connection-1') => `personal-nextcloud:${owner}:${id}`;
type Scope = { OR: { key: { startsWith: string } }[] };
type Query = { where: Scope };
type Call = { operation: 'deleteMany' | 'count'; where: Scope; transaction: boolean };

/** Local transaction model only. These helpers receive a narrow settings port;
 * no runtime database, private-data keys, Nextcloud client or NAS is created. */
function fixture(initialKeys: string[]) {
  let rows = new Map(initialKeys.map(key => [key, { encryptedCredentials: 'synthetic-encrypted-reference' }]));
  const calls: Call[] = [];
  const matches = (key: string, where: Scope) => where.OR.some(scope => key.startsWith(scope.key.startsWith));
  const settings = (current: () => typeof rows, transaction: boolean) => ({
    async deleteMany({ where }: Query) {
      calls.push({ operation: 'deleteMany', where: structuredClone(where), transaction });
      // Model actual asynchronous database work so a detached delete cannot
      // appear complete when the enclosing erasure transaction is verified.
      await new Promise<void>(resolve => setImmediate(resolve));
      const selected = [...current().keys()].filter(key => matches(key, where));
      for (const key of selected) current().delete(key);
      return { count: selected.length };
    },
    async count({ where }: Query) {
      calls.push({ operation: 'count', where: structuredClone(where), transaction });
      return [...current().keys()].filter(key => matches(key, where)).length;
    },
  });
  const database = {
    systemSetting: settings(() => rows, false),
    async $transaction<T>(work: (tx: { systemSetting: ReturnType<typeof settings> }) => Promise<T>) {
      const staged = new Map(rows);
      const result = await work({ systemSetting: settings(() => staged, true) });
      rows = staged;
      return result;
    },
  };
  return { database, calls, keys: () => [...rows.keys()].sort() };
}

test('personal Nextcloud erasure removes only exact selected owner scopes and preserves similar prefixes', async () => {
  const annaOne = connectionKey(ANNA), annaTwo = connectionKey(ANNA, 'connection-2'), bert = connectionKey(BERT);
  const retained = [connectionKey(OTHER), connectionKey(`${ANNA}-child`), `personal-nextcloud:${ANNA}`, `personal-nextcloud-other:${ANNA}:connection-1`, 'unrelated-core-setting'];
  const f = fixture([annaOne, annaTwo, bert, ...retained]);
  await erasePersonalNextcloudConnections(f.database, [ANNA, BERT]);
  assert.deepEqual(f.keys(), [...retained].sort());
  assert.deepEqual(f.calls, [{ operation: 'deleteMany', where: { OR: [
    { key: { startsWith: `personal-nextcloud:${ANNA}:` } }, { key: { startsWith: `personal-nextcloud:${BERT}:` } },
  ] }, transaction: false }]);
});

test('personal Nextcloud erasure is idempotent and never changes other account settings', async () => {
  const retained = connectionKey(OTHER);
  const f = fixture([connectionKey(ANNA), retained]);
  await erasePersonalNextcloudConnections(f.database, [ANNA]);
  await erasePersonalNextcloudConnections(f.database, [ANNA]);
  assert.equal(await verifyPersonalNextcloudConnectionsErased(f.database, [ANNA]), true);
  assert.deepEqual(f.keys(), [retained]);
  assert.deepEqual(f.calls.map(call => call.operation), ['deleteMany', 'deleteMany', 'count']);
});

test('empty erasure scope issues no delete or verification query', async () => {
  const original = [connectionKey(ANNA), 'unrelated-core-setting'];
  const f = fixture(original);
  await erasePersonalNextcloudConnections(f.database, []);
  assert.equal(await verifyPersonalNextcloudConnectionsErased(f.database, []), true);
  assert.deepEqual(f.keys(), [...original].sort());
  assert.deepEqual(f.calls, []);
});

test('every personal Nextcloud scope is validated before deleting or checking any rows', async () => {
  for (const invalid of ['', '../other', 'owner:foreign', 'owner\nforeign', 'x'.repeat(65)]) {
    const original = [connectionKey(ANNA), connectionKey(OTHER)];
    const f = fixture(original);
    await assert.rejects(() => erasePersonalNextcloudConnections(f.database, [ANNA, invalid]));
    await assert.rejects(() => verifyPersonalNextcloudConnectionsErased(f.database, [ANNA, invalid]));
    assert.deepEqual(f.keys(), [...original].sort());
    assert.deepEqual(f.calls, [], 'An invalid later subject must not permit an earlier partial delete or count');
  }
});

test('personal Nextcloud erasure verification detects remaining selected records without mutating them', async () => {
  const original = [connectionKey(ANNA), connectionKey(OTHER)];
  const f = fixture(original);
  assert.equal(await verifyPersonalNextcloudConnectionsErased(f.database, [ANNA, BERT]), false);
  assert.deepEqual(f.keys(), [...original].sort());
  assert.deepEqual(f.calls, [{ operation: 'count', where: { OR: [
    { key: { startsWith: `personal-nextcloud:${ANNA}:` } }, { key: { startsWith: `personal-nextcloud:${BERT}:` } },
  ] }, transaction: false }]);
  await erasePersonalNextcloudConnections(f.database, [ANNA]);
  assert.equal(await verifyPersonalNextcloudConnectionsErased(f.database, [ANNA, BERT]), true);
  assert.deepEqual(f.keys(), [connectionKey(OTHER)]);
});

test('personal Nextcloud deletion uses the enclosing transaction and rolls back after a later participant failure', async () => {
  const original = [connectionKey(ANNA), connectionKey(OTHER)];
  const f = fixture(original);
  await assert.rejects(() => f.database.$transaction(async tx => {
    await erasePersonalNextcloudConnections(tx, [ANNA]);
    assert.equal(await verifyPersonalNextcloudConnectionsErased(tx, [ANNA]), true);
    throw new Error('synthetic-later-core-erasure-failure');
  }), /synthetic-later-core-erasure-failure/);
  assert.deepEqual(f.keys(), [...original].sort(), 'An enclosing failure must not commit the staged credential and metadata removal');
  assert.ok(f.calls.every(call => call.transaction), 'All helper work must use the supplied transaction port');
  await f.database.$transaction(tx => erasePersonalNextcloudConnections(tx, [ANNA]));
  assert.deepEqual(f.keys(), [connectionKey(OTHER)]);
});
