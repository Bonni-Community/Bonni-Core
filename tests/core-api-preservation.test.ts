import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {before, after, test} from 'node:test';
import type {ModuleServicesPort} from '../apps/backend/dist/core/module-services/module-services-runtime.js';

// The snapshot was taken from the public context delivered to independent
// consumers on Core x DEV63. It must not be regenerated from a proposed build.
// Add new generations alongside this fixture, preserving old consumers.
type Shape = string | boolean | {[key: string]: Shape};
const baseline = JSON.parse(await readFile(
  new URL('./fixtures/core-api-preservation/dev63.json', import.meta.url), 'utf8',
)) as {
  capabilities: string[];
  runtimeContract: {schemaVersion: string; ports: Record<string, string>};
  services: Record<string, Shape>;
};

function retains(actual: unknown, required: Shape, label: string) {
  if (required === '$function') return assert.equal(typeof actual, 'function', label);
  if (typeof required !== 'object') return assert.equal(actual, required, label);
  assert.ok(actual && (typeof actual === 'object' || typeof actual === 'function'), label);
  for (const [member, value] of Object.entries(required)) {
    retains(Reflect.get(actual, member), value, label + '.' + member);
  }
}

const temp = await mkdtemp(path.join(tmpdir(), 'bonni-contracts-'));
const root = path.join(temp, 'product');
const isolated = {
  MASTER_KEY: randomUUID(), DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
  BONNI_RUNTIME_STATE_ROOT: path.join(temp, 'state'), BONNI_LOG_ROOT: path.join(temp, 'logs'),
  BONNI_STORAGE_ROOT: path.join(temp, 'storage'), BONNI_MODULE_PACKAGE_ROOT: root, BONNI_PRODUCT_ROOT: root,
};
const saved = Object.keys(isolated).map(key => [key, process.env[key]] as const);
before(() => { Object.assign(process.env, isolated); });
after(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(temp, {recursive: true, force: true});
});

test('the compatibility check still accepts all DEV63 Core capabilities and runtime ports', async () => {
  const {evaluateModuleCompatibility} =
    await import('../apps/backend/dist/platform/module-manager/compatibility/module-compatibility.service.js');
  const manifest = {
    key: 'app.contractcheck', name: 'Contract check', kind: 'app', version: '0.1.0',
    dependsOn: baseline.capabilities, metadata: {runtimeContract: baseline.runtimeContract},
  };
  const result = evaluateModuleCompatibility(manifest, {coreVersion: '0.1.22-x-DEV63'});
  assert.equal(result.ok, true, result.reasons.join(', '));
  for (const key of baseline.capabilities) {
    assert.equal(result.dependencies.find(item => item.key === key)?.source, 'core', key);
  }
  const {checkCoreInterfaces} =
    await import('../apps/backend/dist/platform/module-manager/compatibility/core-module-api.js');
  const future = {...baseline.runtimeContract, ports: {...baseline.runtimeContract.ports, files: 'unknown.files/v999'}};
  assert.ok(checkCoreInterfaces({...manifest, metadata: {runtimeContract: future}}).length,
    'an unknown contract must not silently fall back to another generation');
});

const provider = {
  key: 'addon.hub', kind: 'addon', provides: ['addon.hub', 'hub.products', 'hub.tree', 'hub.inventory'],
  permissions: {provides: ['hub.products.read', 'hub.products.write', 'hub.stock.read', 'hub.stock.write']},
  dependsOn: ['core.hub-provider', 'core.hub-tree-provider', 'core.hub-inventory-provider'],
  metadata: {database: {mode: 'scoped-v1', domain: 'hub', delegates: ['product']}},
};
const consumer = {
  key: 'addon.reader', kind: 'addon', dependsOn: ['core.hub-products'],
  permissions: {requires: ['hub.products.read']},
  metadata: {hubProducts: {contractVersion: 'hub.products/v2', operations: ['list', 'get', 'subscribe']}},
};
const works = {
  key: 'app.worksapp', kind: 'app',
  dependsOn: [
    'core.domain-messages', 'core.contacts', 'core.files', 'core.public-web', 'core.protected-people',
    'core.terminal-accounts', 'core.media', 'core.video-conferencing', 'core.instance-identity',
    'core.request-identity', 'core.members', 'core.archive', 'core.module-settings', 'core.two-factor',
    'core.nfc', 'core.two-factor-provider', 'core.private-data', 'core.module-services',
    'core.identities', 'core.customer-access', 'core.hub-tree', 'core.hub-inventory',
  ],
  permissions: {requires: ['hub.products.read', 'hub.stock.read']},
  metadata: {
    technicalAccounts: [{loginName: 'terminal', profileKey: 'station', label: 'Station', legacyRoleKeys: ['station']}],
    identitiesAccessProfiles: ['member'],
    accessProfiles: [{key: 'member', label: 'Member', permission: 'app.worksapp.member',
      workspace: 'member', usage: 'local', accountType: 'MEMBER'}],
    bonniHelfer: 'bonni.helfer/v1', moduleServices: {connections: ['app.stueberlapp']},
    customerAccess: {contractVersion: 'bonni.customer-access/v1'},
    hubTree: {contractVersion: 'hub.tree/v1', operations: ['snapshot', 'subscribe']},
    hubInventory: {contractVersion: 'hub.inventory/v1', operations: ['snapshot', 'mode', 'subscribe']},
    memberDevices: {contractVersion: 'bonni.member-devices/v1'},
  },
};
const actor = {
  accountId: 'account', loginName: 'user', memberId: 'member', personId: 'person', type: 'MEMBER',
  credentialRevision: 1, permissions: ['hub.products.read'], roles: [], allowedApps: [consumer.key, works.key],
} as const;
const standard = ['eventBus', 'dataAdapters', 'networkRequests', 'serviceAccounts'];
// Fixture boundaries are intentional. Moving a capability to a different
// consumer or granting a privileged port globally must not satisfy this test.
const registrations = [
  [provider, ['hubProvider', 'hubTreeProvider', 'hubInventoryProvider']],
  [consumer, ['hubProducts']],
  [{key: 'app.kontorapp', kind: 'app', dependsOn: ['core.protected-organization'], metadata: {}},
    ['protectedOrganization']],
  [{key: 'addon.bonni-network', kind: 'addon', dependsOn: ['core.request-identity'], metadata: {}},
    ['requestIdentity', 'countryProtection']],
  [works, ['customerAccess', 'contacts', 'moduleServices', 'files', 'publicWeb', 'hubTree', 'hubInventory',
    'domainMessages', 'protectedPeople', 'terminalAccounts', 'media', 'videoConferencing', 'instanceIdentity',
    'requestIdentity', 'members', 'archive', 'moduleSettings', 'twoFactor', 'identities', 'nfc',
    'twoFactorProvider', 'privateData']],
] as const;

type Context = {
  app: unknown;
  module: {key: string; version: string};
  logger: unknown;
  prisma: unknown;
  services: Record<string, unknown> & {
    database: {moduleKey: string; mode: string; allowedDelegates: string[]; client: unknown};
    moduleServices?: ModuleServicesPort;
  };
};
test('real registration retains public functions, contract IDs, nested fields and ownership', async () => {
  const {refreshRuntimeModule, deactivateRuntimeModule} =
    await import('../apps/backend/dist/platform/module-manager/loader/module-runtime.service.js');
  const {coreEventBus} = await import('../apps/backend/dist/core/event-bus/event-bus.js');
  const covered = new Set<string>();
  for (const [fixture, ports] of registrations) {
    const {key} = fixture;
    const name = key.split('.')[1]!;
    const kind = key.startsWith('app.') ? 'app' : 'addon';
    const app = {key, kind, name, label: name, version: '0.1.1-x-DEV1+a', backendEntry: 'consumer.mjs',
      sourcePath: kind + '/' + name, status: 'enabled', installed: true, enabled: true} as const;
    const dir = path.join(root, app.sourcePath);
    await mkdir(dir, {recursive: true});
    await writeFile(path.join(dir, 'module.manifest.json'), JSON.stringify({
      ...fixture, name, version: app.version, backend: {entry: app.backendEntry},
      metadata: {coreLine: 'x', database: {mode: 'none'}, ...fixture.metadata},
    }));
    await writeFile(path.join(dir, app.backendEntry), `
      export async function registerModule(context) {
        const {services} = context;
        await services.eventBus.emit('legacy:registered', context);
        if (context.module.key === 'addon.hub') {
          for (const [name, contractVersion] of [
            ['hubProvider', 'hub.products/v2'], ['hubTreeProvider', 'hub.tree/v1'],
            ['hubInventoryProvider', 'hub.inventory/v1']
          ]) {
            services[name].register({contractVersion, async invoke() { throw Error('unexpected call') }});
          }
        }
      }
    `);
    const captured: Context[] = [];
    const off = coreEventBus.on<Context>('legacy:registered', context => { captured.push(context); });
    try {
      const loaded = await refreshRuntimeModule(app);
      assert.equal(loaded.status, 'loaded', key + ' ' + loaded.error);
      assert.equal(captured.length, 1, key);
      const [context] = captured;
      assert.ok(context);
      const {services, module, logger} = context;
      assert.equal(module.key, key);
      assert.equal(module.version, app.version);
      retains(context.app, {use: '$function', get: '$function', post: '$function', route: '$function'}, key + '.app');
      retains(logger, {info: '$function', warn: '$function', error: '$function'}, key + '.logger');
      assert.equal(services.database.mode, fixture === provider ? 'scoped-v1' : 'none');
      assert.equal(services.database.moduleKey, key);
      assert.deepEqual(services.database.allowedDelegates, fixture === provider ? ['product'] : []);
      assert.equal(context.prisma, services.database.client);
      assert.equal(services.prisma, services.database.client);
      for (const port of [...standard, ...ports]) {
        const required = baseline.services[port];
        assert.ok(required, 'Fixture contract missing for ' + port);
        retains(services[port], required, key + '.services.' + port);
        covered.add(port);
      }
      if (fixture !== provider) {
        for (const port of ['hubProvider', 'hubTreeProvider', 'hubInventoryProvider']) assert.equal(services[port], undefined, port);
      }
      if (key !== 'app.kontorapp') assert.equal(services.protectedOrganization, undefined);
      if (key !== 'addon.bonni-network') assert.equal(services.countryProtection, undefined);
      if (key !== 'app.worksapp') assert.equal(services.customerAccess, undefined);
      if (fixture === works) {
        for (const port of ['archive', 'media', 'members', 'moduleSettings']) retains(services[port], {moduleKey: key}, port);
        const helper = services.moduleServices?.helfer;
        assert.ok(helper);
        const {runWithVerifiedRequestIdentity} =
          await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
        const input = {kind: 'receipt', goal: 'auto', codes: 0, weakText: false, rows: []};
        assert.throws(() => helper.advise(input), {statusCode: 401});
        runWithVerifiedRequestIdentity(actor, () => {
          const advice = helper.advise(input);
          retains(advice, {schema: 'bonni.helfer/v1', target: 'receipt', action: 'review', reviewRequired: true}, 'advice');
          assert.equal(typeof advice.message, 'string');
          assert.deepEqual(advice.checkRows, []);
          assert.throws(() => helper.advise({...input, text: 'forbidden'}), {message: 'HELFER_SIGNALS_INVALID'});
        });
      }
    } finally {
      off();
      await deactivateRuntimeModule(key);
    }
  }
  assert.deepEqual([...covered].sort(), Object.keys(baseline.services).sort());
});

test('additive ports pass, missing methods or changed contracts fail', () => {
  const old = baseline.services.moduleServices!;
  const port = {
    contractVersion: 'bonni.module-services/v1', register() {}, invoke() {}, connectionState() {},
    features: {accountErasureCycle: 'bonni.account-erasure/v2', retentionArchive: 'bonni.retention/v1'},
    helfer: {contractVersion: 'bonni.helfer/v1', advise() {}},
  };
  retains({...port, newService() {}, features: {...port.features, billing: 'v1'}}, old, 'moduleServices');
  assert.throws(() => retains({...port, invoke: undefined}, old, 'moduleServices'), /moduleServices.invoke/);
  assert.throws(() => retains({...port, contractVersion: 'bonni.module-services/v2'}, old, 'moduleServices'),
    /moduleServices.contractVersion/);
  assert.throws(() => retains({...port, helfer: {}}, old, 'moduleServices'), /moduleServices.helfer/);
  assert.throws(() => retains({...port, features: {}}, old, 'moduleServices'), /moduleServices.features/);
});

test('existing Hub v2 operations preserve payload, identity, permission checks and reply shape', async () => {
  const {createHubProductsRegistry} = await import('../apps/backend/dist/core/hub/hub-products-registry.js');
  const {runWithVerifiedRequestIdentity} =
    await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
  const hub = createHubProductsRegistry({
    sourceInstanceId: async () => 'legacy-instance',
    connectionState: async () => ({installed: true, enabled: true}),
  });
  const supplier = hub.stage(provider.key, provider);
  const reader = hub.stage(consumer.key, consumer);
  const client = reader.client;
  assert.ok(client && supplier.providerRuntime);
  const request = {limit: 5, active: true, q: 'sample'};
  const page = {items: [{id: 'p1', name: 'sample'}], nextCursor: null};
  let calls = 0;
  try {
    supplier.providerRuntime.register({
      contractVersion: 'hub.products/v2',
      async invoke(operation, input, context) {
        calls++;
        assert.equal(operation, 'list');
        assert.deepEqual(input, request);
        assert.notEqual(input, request);
        assert.equal(context.sourceModule, consumer.key);
        assert.equal(context.sourceInstanceId, 'legacy-instance');
        assert.equal(context.actorAccountId, actor.accountId);
        context.assertActive();
        return page;
      },
    });
    supplier.activate();
    reader.activate();
    const list = () => client.list(request);
    await assert.rejects(list(), {statusCode: 401});
    await assert.rejects(runWithVerifiedRequestIdentity({...actor, permissions: []}, list), {statusCode: 403});
    assert.equal(calls, 0);
    const result = await runWithVerifiedRequestIdentity(actor, list);
    const first: {id: string; name: string} | undefined = result.items[0];
    const cursor: string | null = result.nextCursor;
    assert.equal(first?.id, 'p1');
    assert.equal(first?.name, 'sample');
    assert.equal(cursor, null);
    assert.notEqual(result.items, page.items);
    assert.equal(calls, 1);
    supplier.dispose();
    await assert.rejects(runWithVerifiedRequestIdentity(actor, list), {statusCode: 503});
    assert.equal(calls, 1);
  } finally {
    reader.dispose();
    supplier.dispose();
  }
});

test('v1 settings still read old keys and guard stale updates and cross-module access', async () => {
  const {createModuleSettingsRuntime} = await import('../apps/backend/dist/core/module-settings/module-settings-runtime.js');
  const prior = new Date('2026-01-01T00:00:00Z');
  const changed = new Date('2026-01-02T00:00:00Z');
  const store = new Map([['app.worksapp.layout', {value: {compact: false}, updatedAt: prior}]]);
  const mock = {systemSetting: {
    findUnique: async ({where}: {where: {key: string}}) => store.get(where.key) ?? null,
    upsert: async ({where, update}: {where: {key: string}; update: {value: {compact: boolean}}}) => {
      const row = {value: update.value, updatedAt: changed};
      store.set(where.key, row);
      return row;
    },
    deleteMany: async ({where}: {where: {key: string; updatedAt?: Date}}) => {
      const row = store.get(where.key);
      if (!row || (where.updatedAt && row.updatedAt.getTime() !== where.updatedAt.getTime())) return {count: 0};
      store.delete(where.key);
      return {count: 1};
    },
  }};
  const original = createModuleSettingsRuntime('app.worksapp', mock);
  const unrelated = createModuleSettingsRuntime('app.kontorapp', mock);
  const previous = await original.getLegacyJson('layout');
  assert.equal(previous?.value.compact, false);
  assert.equal(previous?.updatedAt.getTime(), prior.getTime());
  assert.equal(await unrelated.getLegacyJson('layout'), null);
  const saved = await original.putJson('layout', {compact: true}, prior.toISOString());
  assert.equal(saved.value.compact, true);
  assert.equal(saved.updatedAt.getTime(), changed.getTime());
  await assert.rejects(original.putJson('layout', null, prior), {code: 'CORE_MODULE_SETTINGS_CONFLICT', statusCode: 409});
  await assert.rejects(original.deleteLegacyJson('layout', prior), {code: 'CORE_MODULE_SETTINGS_CONFLICT', statusCode: 409});
  assert.equal(await original.deleteLegacyJson('layout', saved.updatedAt), true);
  assert.equal(await original.getLegacyJson('layout'), null);
});
