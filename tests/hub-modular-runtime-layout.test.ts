import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const {assertHubRuntimeLayout} = await import(new URL('../apps/backend/scripts/signature-release/hub-addon-release-contract.mjs', import.meta.url).href);
const {inventory} = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href);
const entryPath = 'backend/dist/registerModule.js';
const original = {
  [entryPath]: `import {HubModule} from './hub.module.js';
import {HubService} from './application/hub.service.js';
import {requireHubRegistrationContext} from './infrastructure/core-ports.js';
export async function registerModule(input) { const context = requireHubRegistrationContext(input); return {HubModule, HubService, context}; }\n`,
  'backend/dist/hub.module.js': `import {HubService} from './application/hub.service.js';
import {CORE_PORTS} from './infrastructure/core-ports.js';
export class HubModule { static register(ports) { return {providers: [{provide: CORE_PORTS, useValue: ports}, HubService], exports: [HubService]}; } }\n`,
  'backend/dist/application/hub.service.js': `import {CORE_PORTS} from '../infrastructure/core-ports.js';
export class HubService { constructor() { this.ports = CORE_PORTS; } }\n`,
  'backend/dist/infrastructure/core-ports.js': `export const CORE_PORTS = Symbol('hub.core-ports');
export function requireHubRegistrationContext(input) {
 return ['hub.products/v2', 'hub.tree/v1', 'hub.inventory/v1', input];
}\n`,
};

async function fixture(t: {after: (callback: () => Promise<void>) => void}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-layout-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  async function write(relative: string, value: string) {
    await fs.mkdir(path.dirname(path.join(root, relative)), {recursive: true});
    await fs.writeFile(path.join(root, relative), value);
  }
  for (const [file, value] of Object.entries(original)) await write(file, value);
  return {root, write, check: async () => assertHubRuntimeLayout(root, await inventory(root), entryPath)};
}

test('the modular Nest Hub layout reads only the entry-linked fixed runtime files', async t => {
  const f = await fixture(t); await f.check();
});

test('the previously supported flat entry remains valid without executing it', async t => {
  const f = await fixture(t);
  await f.write(entryPath, `throw new Error('THIS_ENTRY_MUST_NOT_EXECUTE');\n// registerModule hub.products/v2 hub.tree/v1 hub.inventory/v1\n`);
  await f.check();
});

test('an unrelated file or comment cannot supply a missing modular provider', async t => {
  const f = await fixture(t);
  const file = 'backend/dist/infrastructure/core-ports.js';
  await f.write(file, original[file].replace("'hub.tree/v1'", "'unsupported/v1'") + '\n// hub.tree/v1\n');
  await f.write('unrelated.js', 'export const unrelated = "hub.tree/v1";\n');
  await assert.rejects(f.check(), {code: 'ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'});
});

test('a broken HubModule to HubService edge is rejected even when all files exist', async t => {
  const f = await fixture(t), file = 'backend/dist/hub.module.js';
  await f.write(file, original[file].replace("import {HubService} from './application/hub.service.js';", "// import {HubService} from './application/hub.service.js';"));
  await assert.rejects(f.check(), {code: 'ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'});
});

test('the service must import the fixed CorePorts file rather than an arbitrary replacement', async t => {
  const f = await fixture(t), file = 'backend/dist/application/hub.service.js';
  await f.write('backend/dist/infrastructure/replacement.js', original['backend/dist/infrastructure/core-ports.js']);
  await f.write(file, original[file].replace('../infrastructure/core-ports.js', '../infrastructure/replacement.js'));
  await assert.rejects(f.check(), {code: 'ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'});
});

test('a local import that leaves the signed payload is rejected before reading it', async t => {
  const f = await fixture(t);
  await f.write(entryPath, original[entryPath] + "\nimport outside from '../../../outside.js';\n");
  await assert.rejects(f.check(), {code: 'ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'});
});

test('missing imported runtime files are rejected instead of treating metadata as proof', async t => {
  const f = await fixture(t);
  await fs.unlink(path.join(f.root, 'backend/dist/infrastructure/core-ports.js'));
  await assert.rejects(f.check(), {code: 'ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'});
});
