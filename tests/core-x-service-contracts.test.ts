import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http, {Router, json} from '@bonni/core-http';
import type {ModuleFilesPort} from '../apps/backend/dist/core/files/module-files-runtime.js';
import type {RequestIdentity} from '../apps/backend/dist/platform/auth/request-identity/request-identity-context.js';

// Baseline of an existing x consumer. Keep independent of current Core constants.
// Additional services, properties and methods are compatible.
const requiredPorts = {
  files: ['files', 'transaction'],
  media: ['media', 'createMedia', 'readMedia', 'removeMedia'],
  moduleServices: ['module-services', 'register', 'invoke', 'connectionState'],
  requestIdentity: ['request-identity', 'current', 'requireProfiles', 'identifyNfc', 'recordBookingSeen'],
  members: ['members', 'get', 'list', 'getByAccountId', 'setAccessProfiles'],
  moduleSettings: ['module-settings', 'getLegacyJson', 'putJson', 'deleteLegacyJson'],
  archive: ['archive', 'authorizeFile', 'filterReadable', 'getWorkspace', 'getFolder', 'createFolder'],
  privateData: ['private-data', 'encrypt', 'decrypt'],
  twoFactor: ['two-factor', 'status', 'createPrivateDataChallenge', 'verifyPrivateDataChallenge', 'consumePrivateDataChallenge'],
  nfc: ['nfc', 'identify'],
} as const;

function checkPorts(services: Record<string, unknown>) {
  for (const [name, [id, ...methods]] of Object.entries(requiredPorts)) {
    const port = services[name] as Record<string, unknown> | undefined;
    assert.ok(port, 'services.' + name);
    assert.equal(port.contractVersion, 'bonni.' + id + '/v1', name + '.contractVersion');
    for (const method of methods) assert.equal(typeof port[method], 'function', name + '.' + method);
  }
}

type Registration = {
  prisma: unknown;
  services: Record<string, unknown> & {
    database: {mode: string; client: Record<string, unknown>};
    files: ModuleFilesPort;
    requestIdentity: {current(): RequestIdentity | null; requireProfiles(keys: string[]): RequestIdentity};
  };
};

test('Core x loads a v1 app with its original service IDs, permissions, files and event bus', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'bonni-consumer-'));
  const root = path.join(temp, 'product');
  const env = {
    MASTER_KEY: randomUUID(), DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
    BONNI_RUNTIME_STATE_ROOT: path.join(temp, 'state'), BONNI_LOG_ROOT: path.join(temp, 'logs'),
    BONNI_STORAGE_ROOT: path.join(temp, 'storage'), BONNI_MODULE_PACKAGE_ROOT: root, BONNI_PRODUCT_ROOT: root,
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(temp, {recursive: true, force: true});
  });
  const {refreshRuntimeModule, deactivateRuntimeModule} =
    await import('../apps/backend/dist/platform/module-manager/loader/module-runtime.service.js');
  const {coreEventBus} = await import('../apps/backend/dist/core/event-bus/event-bus.js');
  const {runWithVerifiedRequestIdentity} =
    await import('../apps/backend/dist/platform/auth/request-identity/request-identity-context.js');
  const app = {
    key: 'app.portcheck', kind: 'app', name: 'portcheck', label: 'Port check', version: '0.1.1-x-DEV1+a',
    backendEntry: 'consumer.mjs', sourcePath: 'app/portcheck', status: 'enabled', installed: true, enabled: true,
  } as const;
  const dir = path.join(root, app.sourcePath);
  await mkdir(dir, {recursive: true});
  await writeFile(path.join(dir, 'module.manifest.json'), JSON.stringify({
    key: app.key, kind: app.kind, name: app.name, version: app.version, backend: {entry: app.backendEntry},
    dependsOn: Object.values(requiredPorts).map(([id]) => 'core.' + id),
    metadata: {
      coreLine: 'x', database: {mode: 'none'}, moduleServices: {connections: ['app.stueberlapp']},
      accessProfiles: [{key: 'member', label: 'Member', permission: 'app.portcheck.member',
        workspace: 'member', usage: 'local', accountType: 'MEMBER'}],
    },
  }));
  await writeFile(path.join(dir, app.backendEntry), `
    export async function registerModule(context) {
      const {eventBus} = context.services;
      await eventBus.emit('portcheck:registered', context);
      return eventBus.on('portcheck:ping', replies => replies.push('pong'));
    }
  `);
  const registrations: Registration[] = [];
  const off = coreEventBus.on<Registration>('portcheck:registered', context => { registrations.push(context); });
  try {
    const loaded = await refreshRuntimeModule(app);
    assert.equal(loaded.status, 'loaded', loaded.error);
    const [context] = registrations;
    assert.ok(context);
    const {services} = context;
    checkPorts(services);
    assert.equal(services.database.mode, 'none');
    assert.equal(services.prisma, services.database.client);
    assert.equal(context.prisma, services.database.client);
    assert.throws(() => services.database.client.account, /MODULE_DATABASE_UNAVAILABLE/);

    const files = services.files;
    checkPorts({...services, extraPort: {}, files: {...files, extraMethod() {}}});
    assert.throws(() => checkPorts({...services, files: undefined}), /services.files/);
    assert.throws(() => checkPorts({...services, files: {...files, transaction: null}}), /files.transaction/);
    assert.throws(() => checkPorts({...services, files: {...files, contractVersion: 'bonni.files\/v2'}}), /files.contractVersion/);

    const identity = services.requestIdentity;
    const requireMember = () => identity.requireProfiles(['member']);
    assert.equal(identity.current(), null);
    assert.throws(requireMember, {statusCode: 401});
    const member: RequestIdentity = {
      accountId: 'a', personId: 'p', memberId: 'm', loginName: 'member', credentialRevision: 1,
      roles: ['access:app:app-portcheck:member'], permissions: [], allowedApps: [app.key], type: 'MEMBER',
    };
    runWithVerifiedRequestIdentity(member, () => {
      assert.equal(identity.current()?.memberId, 'm');
      assert.equal(requireMember().accountId, 'a');
    });
    runWithVerifiedRequestIdentity({...member, roles: ['access:app:app-other:member']},
      () => assert.throws(requireMember, {statusCode: 403}));

    const file = 'archive/data.bin', bytes = Uint8Array.of(1, 2, 3);
    await files.transaction(session => session.write(file, bytes));
    await assert.rejects(files.transaction(async session => {
      await session.remove(file);
      throw new Error('rollback');
    }), /rollback/);
    await files.transaction(async session => {
      assert.deepEqual(await session.list('archive/'), [file]);
      assert.deepEqual(await session.read(file), bytes);
      await session.remove(file);
    });
    assert.equal(await files.transaction(session => session.read(file)), null);
    const replies: string[] = [];
    await coreEventBus.emit('portcheck:ping', replies);
    assert.deepEqual(replies, ['pong']);
  } finally {
    off();
    await deactivateRuntimeModule(app.key);
  }
  const after: string[] = [];
  await coreEventBus.emit('portcheck:ping', after);
  assert.deepEqual(after, []);
});

test('scoped-v1 preserves delegate access and enforces the same scope inside transactions', async () => {
  const {createModuleDatabaseRuntime} =
    await import('../apps/backend/dist/platform/module-manager/loader/module-database-runtime.js');
  const delegates = {
    gourmetRecipe: {findUnique: async ({where}: {where: {id: string}}) => ({id: where.id})},
    account: {},
  };
  const db = createModuleDatabaseRuntime('addon.gourmet', {
    ...delegates, $transaction: async (run: (tx: typeof delegates) => Promise<unknown>) => run(delegates),
  }, {
    key: 'addon.gourmet', kind: 'addon', name: 'gourmet', version: '0.1.1-x-DEV1+a',
    metadata: {database: {mode: 'scoped-v1', domain: 'gourmet', delegates: ['gourmetRecipe']}},
  });
  assert.equal(db.mode, 'scoped-v1');
  const query = async (client: Record<string, unknown>) => {
    assert.throws(() => client.account, /MODULE_DATABASE_DELEGATE_DENIED/);
    assert.throws(() => client.$queryRaw, /MODULE_DATABASE_DELEGATE_DENIED/);
    return (client.gourmetRecipe as typeof delegates.gourmetRecipe).findUnique({where: {id: 'recipe'}});
  };
  assert.deepEqual(await query(db.client), {id: 'recipe'});
  assert.ok(db.client.$transaction);
  assert.deepEqual(await db.client.$transaction(query, {timeout: 5000}), {id: 'recipe'});
});

test('core-http supports existing default and named imports, nested routes and JSON', async () => {
  const app = http();
  const router = Router();
  for (const name of ['use', 'get', 'post', 'put', 'patch', 'delete', 'route'] as const) {
    assert.equal(typeof router[name], 'function', 'router.' + name);
  }
  router.put('/:id', json({limit: '2kb'}), (request, response) => {
    response.status(201).json({id: request.params.id, value: request.body.value});
  });
  app.use('/api/apps/portcheck', router);
  const api = await app.createNestApplication();
  try {
    const reply = await api.inject({method: 'PUT', url: '/api/apps/portcheck/42', payload: {value: 'ok'}});
    assert.equal(reply.statusCode, 201);
    assert.deepEqual(reply.json(), {id: '42', value: 'ok'});
  } finally {
    await api.close();
  }
});
