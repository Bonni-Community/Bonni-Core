/** Original public consumer fixture data. Keep consumer code, declarations and assertions unchanged. */
export const provider = {
  key: 'addon.hub', kind: 'addon', provides: ['addon.hub', 'hub.products', 'hub.tree', 'hub.inventory'],
  permissions: {provides: ['hub.products.read', 'hub.products.write', 'hub.stock.read', 'hub.stock.write']},
  dependsOn: ['core.hub-provider', 'core.hub-tree-provider', 'core.hub-inventory-provider'],
  metadata: {database: {mode: 'scoped-v1', domain: 'hub', delegates: ['product']}},
};
export const consumer = {
  key: 'addon.reader', kind: 'addon', dependsOn: ['core.hub-products'],
  permissions: {requires: ['hub.products.read']},
  metadata: {hubProducts: {contractVersion: 'hub.products/v2', operations: ['list', 'get', 'subscribe']}},
};
export const works = {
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
export const registrations = [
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


export const requiredPorts = {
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


export const apiPreservationEntry = `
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
    `;
export const serviceContractsEntry = `
    export async function registerModule(context) {
      const {eventBus} = context.services;
      await eventBus.emit('portcheck:registered', context);
      return eventBus.on('portcheck:ping', replies => replies.push('pong'));
    }
  `;

/** Historical lifecycle package body; only the enclosing fixture is approved. */
export function gourmetLifecycleEntry(key: string, n: number, options: {local?: boolean; fail?: boolean} = {}) {
  const [kind, name] = key.split('.');
  return `
      import {Router} from '@bonni/core-http';
      import {randomUUID} from 'node:crypto';
      ${options.local ? "import './dep.js';" : ''}
      export function registerModule({app,services}) {
        const id=randomUUID();
        app.use('/api/${kind}s/${name}',Router());
        const off=services.eventBus.on('test:version', log => log.push({key:'${key}',n:${n},id}));
        return async function dispose(){
          await new Promise(resolve=>setTimeout(resolve,5));
          off();
          ${options.fail ? "throw new Error('test cleanup failure');":''}
        };
      }`;
}
export function ressortClientEntry(models: readonly unknown[]) { return `
      exports.PrismaClient = class { constructor() {throw Error('unexpected database connection')} };
      exports.Prisma = {prismaVersion:{client:'6.19.3'}, DbNull:{}, JsonNull:{},
        dmmf:{datamodel:{models:${JSON.stringify(models)}}}};
    `; }
export const ressortDatabaseManifest = {
  key:'app.ressortapp', kind:'app', name:'ressortapp', version:'0.1.1-x-DEV1+a', sourcePath:'app/ressortapp',
  metadata:{database:{mode:'scoped-v1',domain:'ressort',delegates:['ressortRecord']}},
};
