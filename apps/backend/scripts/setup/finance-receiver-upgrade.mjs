import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Union of sourceModule/targetModule in the fixed financial protocol policy.
export const FINANCE_UPGRADE_MODULES = Object.freeze([
  'app.hocketapp', 'app.jeldapp', 'app.kontorapp', 'app.posapp', 'app.stueberlapp',
]);
export const FINANCE_UPGRADE_MIGRATION = '20261224-core-finance-outbox.sql';
const schema = 'bonni.finance-receiver-upgrade/v1';
const states = new Set(['quiescing', 'drained', 'releasing', 'released']);
const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const digest = /^[a-f0-9]{64}$/u;
function fail(code) { throw Object.assign(new Error(code), { code, ...(code === 'FINANCE_UPGRADE_IN_PROGRESS' ? { statusCode: 503 } : {}) }); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function financeUpgradeBinding(value) {
  if (!object(value) || Object.keys(value).some(key => !['requestId', 'updateId', 'manifestSha256', 'nonce'].includes(key))
    || !safeId.test(value.requestId || '') || !safeId.test(value.updateId || '')
    || !digest.test(value.manifestSha256 || '') || !digest.test(value.nonce || '')) fail('FINANCE_UPGRADE_BINDING_INVALID');
  return Object.freeze({ requestId: value.requestId, updateId: value.updateId, manifestSha256: value.manifestSha256, nonce: value.nonce });
}
function same(left, right) { return Object.keys(left).every(key => left[key] === right[key]); }
export function requiresFinanceReceiverUpgrade(compatibility) {
  return compatibility?.migrationCompatibility === 'expand-contract'
    && Array.isArray(compatibility.opsMigrations)
    && compatibility.opsMigrations.some(value => typeof value === 'string'
      && value.toLocaleLowerCase('en-US') === 'system/backend/ops/migrations/' + FINANCE_UPGRADE_MIGRATION);
}
function validate(value) {
  if (!object(value) || Object.keys(value).some(key => !['schema', 'binding', 'state', 'modules'].includes(key))
    || value.schema !== schema || !states.has(value.state) || !Array.isArray(value.modules)
    || value.modules.length > FINANCE_UPGRADE_MODULES.length) fail('FINANCE_UPGRADE_JOURNAL_INVALID');
  financeUpgradeBinding(value.binding);
  const keys = new Set();
  for (const row of value.modules) {
    if (!object(row) || Object.keys(row).some(key => !['key', 'id', 'version', 'enabled'].includes(key))
      || !FINANCE_UPGRADE_MODULES.includes(row.key) || keys.has(row.key)
      || typeof row.id !== 'string' || !safeId.test(row.id) || typeof row.version !== 'string'
      || !row.version || row.version.length > 128 || typeof row.enabled !== 'boolean') fail('FINANCE_UPGRADE_JOURNAL_INVALID');
    keys.add(row.key);
  }
  return value;
}
async function safeParent(file) {
  const parent = path.dirname(path.resolve(file));
  let current = path.parse(parent).root;
  for (const part of parent.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { await fs.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const state = await fs.lstat(current);
    if (!state.isDirectory() || state.isSymbolicLink()) fail('FINANCE_UPGRADE_JOURNAL_PATH_UNSAFE');
  }
}
export async function readFinanceReceiverUpgrade(file) {
  await safeParent(file);
  let state;
  try { state = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1 || state.size > 16_384) fail('FINANCE_UPGRADE_JOURNAL_UNSAFE');
  let value;
  try { value = JSON.parse(await fs.readFile(file, 'utf8')); } catch { fail('FINANCE_UPGRADE_JOURNAL_INVALID'); }
  return validate(value);
}
async function write(file, value) {
  validate(value);
  await readFinanceReceiverUpgrade(file);
  const temporary = path.join(path.dirname(file), '.finance-upgrade-' + randomUUID() + '.tmp');
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(value) + '\n');
    await handle.sync(); await handle.close(); handle = null;
    await fs.rename(temporary, file);
    const directory = await fs.open(path.dirname(file), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await handle?.close(); await fs.rm(temporary, { force: true }); }
}

/** Parent-side crash recovery may close an already recorded gate before the
 * next child is launched. It cannot invent module state or a drain receipt. */
export async function fenceFinanceReceiverUpgradeForRecovery(file, input) {
  const binding = financeUpgradeBinding(input);
  const journal = await readFinanceReceiverUpgrade(file);
  if (!journal || !same(journal.binding, binding)) fail('FINANCE_UPGRADE_BINDING_CONFLICT');
  await write(file, { ...journal, state: 'quiescing' });
}

/** Invoked inside the existing module lifecycle queue. Failed operations retain
 * their durable intent, and startup recovery never silently re-enables it. */
export function createFinanceReceiverUpgradeGate({ file, listModules, setStatus, deactivate, activate }) {
  async function currentModules(journal) {
    const rows = await listModules();
    for (const expected of journal.modules) {
      const current = rows.find(row => row.key === expected.key);
      if (!current || current.id !== expected.id || current.version !== expected.version || !current.installed) fail('FINANCE_UPGRADE_MODULE_CHANGED');
    }
    if (rows.some(row => FINANCE_UPGRADE_MODULES.includes(row.key) && row.installed && !journal.modules.some(before => before.key === row.key))) fail('FINANCE_UPGRADE_MODULE_CHANGED');
    return rows;
  }
  async function quiesce(journal) {
    journal = { ...journal, state: 'quiescing' };
    await write(file, journal);
    const rows = await currentModules(journal);
    // Disable all rows before awaiting any receiver; lazy loading is fenced
    // while the complete delivery promise (including ACK) finishes.
    for (const row of journal.modules) if (rows.find(current => current.key === row.key)?.enabled) await setStatus(row.key, 'disabled');
    for (const row of journal.modules) await deactivate(row.key);
    if ((await currentModules(journal)).some(row => FINANCE_UPGRADE_MODULES.includes(row.key) && row.enabled)) fail('FINANCE_UPGRADE_RECEIVER_STILL_ENABLED');
    journal = { ...journal, state: 'drained' };
    await write(file, journal);
    return journal;
  }
  return Object.freeze({
    async assertMutable(key) {
      if (!FINANCE_UPGRADE_MODULES.includes(key)) return;
      const journal = await readFinanceReceiverUpgrade(file);
      if (journal && journal.state !== 'released') fail('FINANCE_UPGRADE_IN_PROGRESS');
    },
    async recover() {
      const journal = await readFinanceReceiverUpgrade(file);
      return journal && journal.state !== 'released' ? quiesce(journal) : journal;
    },
    async prepare(input) {
      const binding = financeUpgradeBinding(input);
      let journal = await readFinanceReceiverUpgrade(file);
      if (journal && journal.state !== 'released' && !same(journal.binding, binding)) fail('FINANCE_UPGRADE_BINDING_CONFLICT');
      if (!journal || journal.state === 'released') {
        const rows = await listModules();
        journal = { schema, binding, state: 'quiescing', modules: rows.filter(row => FINANCE_UPGRADE_MODULES.includes(row.key) && row.installed)
          .map(({ key, id, version, enabled }) => ({ key, id, version, enabled })) };
      }
      return quiesce(journal);
    },
    async release(input) {
      const binding = financeUpgradeBinding(input);
      let journal = await readFinanceReceiverUpgrade(file);
      if (!journal || !same(journal.binding, binding)) fail('FINANCE_UPGRADE_BINDING_CONFLICT');
      if (journal.state === 'released') return journal;
      if (!['drained', 'releasing'].includes(journal.state)) fail('FINANCE_UPGRADE_NOT_DRAINED');
      await currentModules(journal);
      journal = { ...journal, state: 'releasing' };
      await write(file, journal);
      for (const row of journal.modules) if (row.enabled) {
        const result = await activate(row.key);
        if (result?.ok !== true) fail('FINANCE_UPGRADE_REACTIVATION_FAILED');
      }
      const rows = await currentModules(journal);
      if (journal.modules.some(before => Boolean(rows.find(row => row.key === before.key)?.enabled) !== before.enabled)) fail('FINANCE_UPGRADE_REACTIVATION_FAILED');
      journal = { ...journal, state: 'released' };
      await write(file, journal);
      return journal;
    },
  });
}
