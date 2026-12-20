import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { build } from 'esbuild';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createProgramSessionsHost, programSessionBootstrapPath, programSessionViewerPath } from '../src/system/feature-modules/programSessionsHost.js';
import { canOpenLaunchTarget, normalizeLaunchTarget } from '../src/system/auth/accessPolicy.js';
import { activateDesktopWindow, getDesktopWindowActivation, releaseDesktopWindowActivation,
  subscribeDesktopWindowActivation } from '../src/system/desktop/desktopWindowActivation.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const apiPath = id => `/api/addons/docker/viewer/${id}`;
const reply = id => ({ ok: true, json: async () => ({ url: programSessionViewerPath(id) }) });
function fixture(options = {}) {
  const window = new Window({ url: options.origin || 'https://core.example/dashboard', settings: { disableIframePageLoading: true } });
  const calls = [], timers = new Map(); let token = 'host-private-session';
  const host = createProgramSessionsHost({ moduleId: options.moduleId || 'addon.docker', getToken: () => token,
    document: window.document, location: window.location,
    fetch: async (...args) => { calls.push(args); return options.fetch ? options.fetch(...args) : reply(args[0].split('/').at(-1)); },
    setInterval(callback) { const id = timers.size + 1; timers.set(id, callback); return id; }, clearInterval(id) { timers.delete(id); },
  });
  return { window, document: window.document, host, calls, timers, changeToken(value) { token = value; },
    async dispose() { host.dispose(); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); } };
}
function namedButton(document, text) { return [...document.querySelectorAll('button')].find(button => button.textContent === text); }

test('program launch only accepts the fixed module, exact session paths and an HTTPS Core origin', async () => {
  for (const input of ['https://elsewhere.example/x', '//elsewhere.example/x', '/api/addons/docker/viewer/a?token=x', '/api/addons/docker/viewer/../a', '/api/addons/docker/viewer/a#x', '/api/addons/docker/viewer/a/websockify']) assert.equal(programSessionBootstrapPath(input), '');
  assert.equal(programSessionViewerPath('../a'), '');
  for (const options of [{ moduleId: 'app.example' }, { origin: 'http://remote.example/' }, { origin: 'https://u:p@core.example/' }]) {
    const f = fixture(options); try { assert.equal(await f.host.open(apiPath('session-a')), false); assert.equal(f.calls.length, 0); assert.equal(f.document.querySelector('iframe'), null); } finally { await f.dispose(); }
  }
  assert.equal(normalizeLaunchTarget('addon.docker'), 'addon.docker');
  assert.equal(normalizeLaunchTarget('addon.other'), null);
  assert.equal(canOpenLaunchTarget('addon.docker', { type: 'MEMBER', permissions: ['addon.docker.access'] }, {}), true);
  assert.equal(canOpenLaunchTarget('addon.docker', { type: 'MEMBER' }, {}), false);
  assert.equal(canOpenLaunchTarget('addon.docker', { type: 'TERMINAL', permissions: ['addon.docker.access'] }, {}), false);
});

test('the host bootstrap retains the bearer in Core and minimize/restore keeps the same viewer without stopping a program', async () => {
  const f = fixture(); try {
    assert.equal(await f.host.open(apiPath('session-a')), true);
    assert.equal(f.calls.length, 1); const [url, options] = f.calls[0];
    assert.equal(url, 'https://core.example' + apiPath('session-a')); assert.equal(options.headers.Authorization, 'Bearer host-private-session');
    assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store');
    const frame = f.document.querySelector('iframe'); assert.equal(frame.src, 'https://core.example' + programSessionViewerPath('session-a'));
    assert.equal(frame.referrerPolicy, 'no-referrer'); assert.ok(!f.document.body.innerHTML.includes('host-private-session'));
    namedButton(f.document, 'Minimieren').click(); assert.equal(f.document.querySelector('[role="dialog"]').hidden, true);
    namedButton(f.document, 'Programm öffnen').click(); assert.equal(f.document.querySelector('iframe'), frame); assert.equal(f.calls.length, 1);
    assert.equal(await f.host.open(apiPath('session-a')), true); assert.equal(f.calls.length, 1);
    namedButton(f.document, 'Ansicht schließen').click(); assert.equal(f.document.querySelector('iframe'), null); assert.equal(f.timers.size, 0);
    assert.equal(f.calls.every(([, options]) => options.method === 'GET'), true);
  } finally { await f.dispose(); }
});

test('a rejected or altered bootstrap never embeds arbitrary content', async () => {
  for (const response of [{ ok: false }, { ok: true, json: async () => ({ url: 'https://elsewhere.example/vnc.html' }) }, { ok: true, json: async () => ({ url: programSessionViewerPath('other-session') }) }]) {
    const f = fixture({ fetch: async () => response }); try { assert.equal(await f.host.open(apiPath('session-a')), false); assert.equal(f.document.querySelector('iframe'), null); assert.match(f.document.body.textContent, /nicht mehr freigegeben|ungültige Adresse/); } finally { await f.dispose(); }
  }
});

test('late responses after close or a changed account token cannot reinsert a viewer', async () => {
  for (const action of ['close', 'token']) {
    let resolve; const f = fixture({ fetch: () => new Promise(done => { resolve = done; }) });
    try {
      const opening = f.host.open(apiPath('session-a')); await tick();
      if (action === 'close') namedButton(f.document, 'Ansicht schließen').click(); else f.changeToken('different-account-session');
      if (action === 'close') assert.equal(f.calls[0][1].signal.aborted, true);
      resolve(reply('session-a')); assert.equal(await opening, false); assert.equal(f.document.querySelector('iframe'), null);
      if (action === 'close') assert.equal(f.document.querySelector('[role="dialog"]'), null);
    } finally { await f.dispose(); }
  }
});

test('grant renewal failure removes the live viewer, while disposal aborts pending requests and disallows reopening', async () => {
  let authorized = true; const f = fixture({ fetch: async () => authorized ? reply('session-a') : { ok: false } });
  try {
    await f.host.open(apiPath('session-a')); authorized = false;
    [...f.timers.values()][0](); await tick(); await tick();
    assert.equal(f.document.querySelector('iframe'), null); assert.match(f.document.body.textContent, /nicht mehr freigegeben/); assert.equal(f.timers.size, 0);
    f.host.dispose(); assert.equal(await f.host.open(apiPath('session-b')), false); assert.equal(f.document.body.children.length, 0);
  } finally { await f.dispose(); }
});

test('only an explicit same-owner reopen retries an unavailable program through the fixed bootstrap', async () => {
  let authorized = true; const f = fixture({ fetch: async () => authorized ? reply('session-a') : { ok: false } });
  try {
    await f.host.open(apiPath('session-a')); const firstFrame = f.document.querySelector('iframe'); authorized = false;
    [...f.timers.values()][0](); await tick(); await tick();
    assert.equal(f.document.querySelector('iframe'), null); assert.equal(f.timers.size, 0); assert.equal(f.calls.length, 2);
    namedButton(f.document, 'Programm öffnen').click(); assert.equal(f.calls.length, 2);
    authorized = true; assert.equal(await f.host.open(apiPath('session-a')), true);
    assert.notEqual(f.document.querySelector('iframe'), firstFrame); assert.equal(f.calls.length, 3); assert.equal(f.timers.size, 1);
    assert.equal(f.calls.every(([url, options]) => url === `https://core.example${apiPath('session-a')}` && options.method === 'GET'), true);
    authorized = false; [...f.timers.values()][0](); await tick(); await tick(); f.changeToken('other-owner');
    assert.equal(await f.host.open(apiPath('session-a')), false); assert.equal(f.calls.length, 4); assert.equal(f.document.querySelector('iframe'), null);
  } finally { await f.dispose(); }
});

function desktopMount(f, width = 1000, height = 700) {
  const workspace = f.document.createElement('main'), tasks = f.document.createElement('div');
  workspace.getBoundingClientRect = () => ({ x: 30, y: 20, left: 30, top: 20, right: width + 30,
    bottom: height + 20, width, height });
  f.document.body.append(workspace, tasks);
  return { workspace, tasks };
}
function rectangle(element) { return Object.fromEntries(['left', 'top', 'width', 'height'].map(key => [key, parseFloat(element.style[key])])); }
function pointer(f, target, type, x, y, pointerId = 7) {
  target.dispatchEvent(new f.window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0,
    isPrimary: true, pointerId, clientX: x, clientY: y }));
}

test('program views and tasks join the current desktop, detach without reloading and ignore stale attachment cleanup', async () => {
  const f = fixture(); try {
    await f.host.open(apiPath('session-a'), { title: 'Thunderbird' });
    const root = f.document.querySelector('[data-program-window]'), frame = root.querySelector('iframe');
    const first = desktopMount(f), detachFirst = f.host.attachDesktop(first.workspace, first.tasks);
    assert.equal(root.parentElement, first.workspace); assert.equal(root.style.position, 'absolute');
    assert.equal(first.tasks.querySelector('[data-program-task]').textContent, 'Thunderbird');
    assert.equal(f.document.querySelector('[aria-label="Bonni Programmfenster"]'), null);
    namedButton(root, 'Minimieren').click(); assert.equal(root.hidden, true);
    const second = desktopMount(f, 800, 600), detachSecond = f.host.attachDesktop(second.workspace, second.tasks);
    detachFirst(); assert.equal(root.parentElement, second.workspace); assert.equal(root.hidden, true);
    assert.equal(root.querySelector('iframe'), frame); assert.equal(f.calls.length, 1);
    second.tasks.querySelector('button').click(); assert.equal(root.hidden, false);
    detachSecond(); assert.equal(root.parentElement, f.document.body); assert.equal(root.style.position, 'fixed');
    assert.equal(root.querySelector('iframe'), frame); assert.equal(f.calls.length, 1);
    assert.equal(f.document.querySelector('[aria-label="Bonni Programmfenster"] button').textContent, 'Thunderbird');
    const foreign = new Window({ url: 'https://other.example/' });
    try { const other = foreign.document.createElement('main'); foreign.document.body.append(other);
      f.host.attachDesktop(other, first.tasks); assert.equal(root.parentElement, f.document.body);
    } finally { await foreign.happyDOM.close(); }
  } finally { await f.dispose(); }
});

test('all eight program resize handles, pointer drag and keyboard resizing keep windows within the desktop', async () => {
  const f = fixture(); try {
    const mount = desktopMount(f); f.host.attachDesktop(mount.workspace, mount.tasks);
    await f.host.open(apiPath('session-a'));
    const root = mount.workspace.querySelector('[role="dialog"]'), header = root.querySelector('header');
    const first = rectangle(root);
    pointer(f, header, 'pointerdown', 80, 60); pointer(f, f.document, 'pointermove', 120, 100);
    pointer(f, f.document, 'pointerup', 120, 100);
    const moved = rectangle(root); assert.equal(moved.left, first.left + 40); assert.equal(moved.top, first.top + 40);
    assert.equal(moved.width, first.width); assert.equal(moved.height, first.height);
    assert.equal(root.querySelectorAll('[data-resize-direction]').length, 8);
    for (const direction of ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']) {
      const handle = root.querySelector(`[data-resize-direction="${direction}"]`), before = rectangle(root);
      assert.equal(handle.getAttribute('role'), 'button'); assert.equal(handle.tabIndex, 0);
      pointer(f, handle, 'pointerdown', 400, 300);
      pointer(f, f.document, 'pointermove', 410, 310); pointer(f, f.document, 'pointerup', 410, 310);
      const after = rectangle(root); assert.notDeepEqual(after, before, direction);
      assert.ok(after.left >= 0 && after.top >= 0 && after.left + after.width <= 1000 && after.top + after.height <= 700);
    }
    const beforeKeyboard = rectangle(root);
    root.querySelector('[data-resize-direction="e"]').dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal(rectangle(root).width, beforeKeyboard.width + 10);
    pointer(f, header, 'pointerdown', 60, 50); pointer(f, f.document, 'pointermove', -10000, -10000);
    pointer(f, f.document, 'pointercancel', -10000, -10000);
    assert.equal(rectangle(root).left, 0); assert.equal(rectangle(root).top, 0);
    assert.equal(root.querySelector('iframe').style.pointerEvents, '');
  } finally { await f.dispose(); }
});

test('maximize, titlebar double click and task restoration preserve the previous program rectangle and viewer', async () => {
  const f = fixture(); try {
    const mount = desktopMount(f, 900, 600); f.host.attachDesktop(mount.workspace, mount.tasks);
    await f.host.open(apiPath('session-a'));
    const root = mount.workspace.querySelector('[role="dialog"]'), frame = root.querySelector('iframe'), before = rectangle(root);
    namedButton(root, 'Maximieren').click(); assert.deepEqual(rectangle(root), { left: 0, top: 0, width: 900, height: 600 });
    assert.equal(root.querySelector('[data-resize-direction]').hidden, true);
    root.querySelector('header').dispatchEvent(new f.window.MouseEvent('dblclick', { bubbles: true }));
    assert.deepEqual(rectangle(root), before); assert.equal(root.querySelector('[data-resize-direction]').hidden, false);
    namedButton(root, 'Minimieren').click(); assert.equal(root.hidden, true);
    mount.tasks.querySelector('button').click(); assert.equal(root.hidden, false); assert.deepEqual(rectangle(root), before);
    assert.equal(root.querySelector('iframe'), frame); assert.equal(f.calls.length, 1);
  } finally { await f.dispose(); }
});

test('shared activation raises a program over local windows and minimizes back to the prior local window', async () => {
  const f = fixture(), changes = [], stop = subscribeDesktopWindowActivation(value => changes.push(value));
  try {
    const mount = desktopMount(f); f.host.attachDesktop(mount.workspace, mount.tasks);
    await f.host.open(apiPath('session-a'));
    const root = mount.workspace.querySelector('[role="dialog"]'), task = mount.tasks.querySelector('button');
    const localZ = activateDesktopWindow('test:local-workplace');
    assert.equal(task.getAttribute('aria-pressed'), 'false'); assert.ok(Number(root.style.zIndex) < localZ);
    pointer(f, root, 'pointerdown', 20, 20);
    assert.equal(task.getAttribute('aria-pressed'), 'true'); assert.ok(Number(root.style.zIndex) > localZ);
    assert.equal(getDesktopWindowActivation().id, 'program:session-a');
    namedButton(root, 'Minimieren').click(); assert.equal(getDesktopWindowActivation().id, 'test:local-workplace');
    assert.equal(task.getAttribute('aria-pressed'), 'false');
    assert.ok(changes.every(value => Object.keys(value).join(',') === 'id,zIndex'));
  } finally { stop(); releaseDesktopWindowActivation('test:local-workplace'); await f.dispose(); }
});

test('program metadata stays plain text and stale account tasks cannot restore an old viewer', async () => {
  const f = fixture(); try {
    await f.host.open(apiPath('session-a'), { title: '<img src=x onerror=example>' });
    const root = f.document.querySelector('[role="dialog"]'); assert.equal(root.getAttribute('aria-label'), '<img src=x onerror=example>');
    assert.equal(root.querySelector('img'), null); assert.equal(f.document.body.querySelector('img'), null);
    namedButton(root, 'Minimieren').click(); f.changeToken('different-account-session');
    f.document.querySelector('[data-program-task]').click();
    assert.equal(f.document.querySelector('iframe'), null); assert.equal(f.document.querySelector('[role="dialog"]'), null);
    assert.equal(f.timers.size, 0);
  } finally { await f.dispose(); }
});

const root = fileURLToPath(new URL('../', import.meta.url));
async function browser(work) {
  const window = new Window({ url: 'https://core.example/dashboard', settings: { disableIframePageLoading: true } });
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT', 'fetch', '__programSession', '__programDesktop', '__programFeature', '__programRegistry', '__desktopStore', '__desktopLaunch'];
  const saved = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals.slice(0, 6)) Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let unmockedFetches = 0;
  globalThis.fetch = window.fetch = async () => { unmockedFetches++; throw new Error('Unmocked network request in offline fixture'); };
  const React = await import('react'), { act } = React, { createRoot } = await import('react-dom/client');
  await mkdir(path.join(root, 'node_modules'), { recursive: true }); const temp = await mkdtemp(path.join(root, 'node_modules/.program-bridge-'));
  const host = window.document.createElement('main'); window.document.body.append(host); const mount = createRoot(host);
  async function component(entry, mocks = {}, exportName = 'default') {
    const componentMocks = {
      "cloudConnectionsApi.js": "export const CLOUD_PROVIDER_LABELS={onedrive:'OneDrive',google:'Google Drive',dropbox:'Dropbox',box:'Box'};export const cloudConnectionError=()=> 'Cloud is outside this fixture';export function createCloudConnectionsApi(){return {async list(){return {items:[],connections:[],providers:[],capabilities:{folderDelete:false}};},async providerConfig(){return {configured:false};}};}", "usbConnectionsApi.js": "export const usbConnectionError=()=> 'USB is outside this fixture';export function createUsbConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};},async volumes(){return {volumes:[]};}};}", "webdavConnectionsApi.js": "export const webdavConnectionError=()=> 'WebDAV is outside this fixture';export function webdavAutomaticUrl(server){return server;}export function createWebdavConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};}};}", 
      "transferConnectionsApi.js": "export const transferConnectionError=()=> 'Transfer is outside this fixture';export function defaultTransferPort(config){return config?.protocol==='sftp'?22:config?.protocol==='ftps'&&config?.ftpsMode==='implicit'?990:21;}export function transferObservedFingerprint(){return '';}export function createTransferConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};}};}", 
      'nextcloudConnectionsApi.js': "export function nextcloudAutomaticDavUrl(){return '';}export function createNextcloudConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true,folderDelete:false}};}};}export function nextcloudConnectionError(){return 'Offline fixture';}",
      'smbConnectionsApi.js': "export function createSmbConnectionsApi(){return {async list(){return {connections:[],capabilities:{available:false,client:'smbclient',version:null,code:'SMB_REFERRAL_POLICY_REQUIRED'}};}};}export function smbConnectionError(){return 'Offline fixture';}",
      ...mocks,
    };
    const output = path.join(temp, `view-${Math.random().toString(36).slice(2)}.mjs`);
    await build({ entryPoints: [path.join(root, 'src', entry)], outfile: output, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', external: ['react', 'react-dom', path.join(root, 'src/system/desktop/desktopWindowActivation.js')], loader: { '.css': 'empty' },
      plugins: [{ name: 'program-fixtures', setup(plugin) {
        plugin.onResolve({ filter: /.*/ }, args => { const match = Object.keys(componentMocks).find(key => (args.path === key || args.path.endsWith("/" + key))); return match ? { path: match, namespace: 'fixture' } : undefined; });
        plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: componentMocks[args.path], loader: 'js' }));
      } }],
    }); return (await import(pathToFileURL(output).href))[exportName];
  }
  try { await work({ window, document: window.document, host, React, act, component, render: node => act(async () => { mount.render(node); await tick(); }) }); assert.equal(unmockedFetches, 0, 'All requests in the browser fixture have an explicit offline mock'); }
  finally { await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); await rm(temp, { recursive: true, force: true });
    for (const key of globals) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } }
}
const userA = { accountId: 'member-a', type: 'MEMBER', permissions: ['addon.docker.access'] };
const shellA = { identity: { type: 'MEMBER', accountId: 'member-a', organizationId: 'club-a' }, permissions: {} };
const mockBrand = "export function useBranding(){return {branding:{displayName:'Bonni'}};}";
const shellMocks = {
  'useSession.js': 'export default function useSession(){return globalThis.__programSession;}',
  'LoginView.jsx': "import{createElement as h}from'react';export default function View(){return h('main',null,'Anmelden');}",
  'BrandContext.jsx': mockBrand,
  'ControlCenter.jsx': 'export default function View(){return null;}',
  'BonniCoreIndex.jsx': "import{createElement as h}from'react';export default function View(){return h('main',{'data-index':true});}",
  'BonniDesktopPage.jsx': "import{createElement as h}from'react';export default function View(p){globalThis.__programDesktop=p;return h('main',{'data-desktop':true});}",
  'FeatureModuleHost.jsx': "import{createElement as h}from'react';export default function View(p){globalThis.__programFeature=p;return h('main',{'data-addon':p.moduleId});}",
  'featureModuleApi.js': "export function featureModuleDisplayName(m){return m.key;}export function featureModuleId(m){return m.key;}export function fetchFeatureModule(token,id){return new Promise(resolve=>globalThis.__programRegistry.set(token,resolve));}export function isFeatureModuleActive(m){return Boolean(m.enabled);}",
  'ShellAddonDock.jsx': 'export default function View(){return null;}',
  'MySettingsPage.jsx': 'export default function View(){return null;}',
  'moduleMediaQueue.ts': 'export function setMediaUploadSession(){}',
  'runtimeEndpointRouter.js': "export function getRuntimeEndpointState(){return {mode:'normal'};}export function subscribeRuntimeEndpoint(){return()=>{};}export function resetRuntimeEndpoint(){}",
};
function signedIn(user = userA, shell = shellA, token = 'token-a') { return { user, shell, token, shellLoading: false, allowedWorkspaces: ['MEMBER'], activeArea: 'MEMBER', setActiveArea() {}, logout() {}, endRevokedSession() {}, suspendRevokedSession() {}, applyOwnProfile() {} }; }

test('the real Core shell gates its catalog by current owner and active addon, and keeps minimized windows across Dashboard navigation', async () => browser(async ({ window, document, host, React, act, component, render }) => {
  globalThis.__programRegistry = new Map(); globalThis.__programSession = signedIn();
  const fetchCalls = [], rejectUnmocked = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    if (args[0] !== `https://core.example${apiPath('session-a')}` || args[1]?.method !== 'GET') return rejectUnmocked(...args);
    fetchCalls.push(args); return reply('session-a');
  };
  const Shell = await component('system/auth/AppShell.jsx', shellMocks);
  await render(React.createElement(Shell)); assert.equal(globalThis.__programDesktop.onOpenProgramCatalog, undefined);
  await act(async () => { globalThis.__programRegistry.get('token-a')({ key: 'addon.docker', enabled: true }); await tick(); });
  const ownerAOpen = globalThis.__programDesktop.onOpenProgramCatalog; assert.equal(typeof ownerAOpen, 'function');
  await act(() => ownerAOpen('catalog')); assert.equal(globalThis.__programFeature.moduleId, 'addon.docker'); assert.equal(globalThis.__programFeature.memberSection, 'catalog');
  await act(async () => { await globalThis.__programFeature.onOpenProgramSession(apiPath('session-a')); });
  const frame = document.querySelector('iframe'); assert.ok(frame); namedButton(document, 'Minimieren').click();
  await act(() => globalThis.__programFeature.onOpenDashboard()); assert.ok(host.querySelector('[data-desktop]')); assert.equal(document.querySelector('iframe'), frame);
  namedButton(document, 'Programm öffnen').click(); assert.equal(document.querySelector('iframe'), frame); assert.equal(fetchCalls.length, 1);
  const userB = { ...userA, accountId: 'member-b' }, shellB = { ...shellA, identity: { ...shellA.identity, accountId: 'member-b' } };
  globalThis.__programSession = signedIn(userB, shellB, 'token-b'); await render(React.createElement(Shell));
  assert.equal(document.querySelector('iframe'), null); assert.equal(globalThis.__programDesktop.onOpenProgramCatalog, undefined);
  await act(() => ownerAOpen('catalog')); assert.ok(!host.querySelector('[data-addon]'));
  await act(async () => { globalThis.__programRegistry.get('token-b')({ key: 'addon.docker', enabled: false }); await tick(); });
  assert.equal(globalThis.__programDesktop.onOpenProgramCatalog, undefined);
}));

test('the common Desktop opens its Store window and installed programs through the trusted Core callback', async () => browser(async ({ host, React, act, component, render }) => {
  const View = await component('system/desktop/BonniDesktopPage.jsx', {
    'BrandLogo.jsx': 'export default function View(){return null;}', 'UserPanel.jsx': 'export default function View(){return null;}',
    'featureModuleApi.js': 'export async function fetchFeatureModules(){return [];}export function featureModuleDisplayName(m){return m.key;}export function featureModuleId(m){return m.key;}export function isFeatureModuleActive(m){return Boolean(m.enabled);}',
    'dashboardDocumentsApi.js': 'export function createDashboardDocumentIntegration(){return {async loadTargets(){return {targets:[]};},dispose(){}};}',
    'MemberFileStoragePage.jsx': 'export default function View(){return null;}', 'MemberStoragePreviewPage.jsx': 'export default function View(){return null;}', 'MemberDesktopGrid.jsx': 'export default function View(){return null;}',
    'DesktopStorePanel.jsx': "import{createElement as h}from'react';export default function View(p){globalThis.__desktopStore=p;return h('button',{onClick:()=>p.onOpenProgram?.('/api/addons/docker/viewer/store-session',{title:'Store Programm'})},'Store Programm öffnen');}",
    'desktopProgramsApi.js': "export async function fetchDesktopPrograms(){return [{id:'thunderbird',title:'Thunderbird',verified:true}];}export async function startDesktopProgram(token,id){globalThis.__desktopLaunch={token,id};return '/api/addons/docker/viewer/menu-session';}export async function openDesktopArchiveTools(){throw new Error('No fake archive tool installed');}",
  });
  const calls = [], legacyCalls = [], props = { token: 'token-a', user: userA, shell: shellA,
    onOpenProgram: (...args) => calls.push(args), onOpenProgramCatalog: view => legacyCalls.push(view) };
  await render(React.createElement(View, props));
  await act(() => host.querySelector('.member-desktop-start').click()); let menu = host.querySelector('[aria-label="Startmenü"]');
  await act(() => namedButton(menu, 'Store').click()); assert.equal(host.querySelector('[aria-label="Startmenü"]'), null);
  assert.ok(host.querySelector('[data-window-id="store"]')); assert.equal(globalThis.__desktopStore.token, 'token-a');
  await act(() => namedButton(host, 'Store Programm öffnen').click());
  assert.deepEqual(calls, [[apiPath('store-session'), { title: 'Store Programm' }]]);
  await act(() => host.querySelector('.member-desktop-start').click()); menu = host.querySelector('[aria-label="Startmenü"]');
  await act(async () => { menu.querySelector('[aria-controls="member-desktop-program-menu"]').click(); await tick(); });
  assert.ok(host.querySelector('[aria-label="Programme"]')); await act(async () => { namedButton(menu, 'Thunderbird').click(); await tick(); });
  assert.equal(host.querySelector('[aria-label="Startmenü"]'), null);
  assert.deepEqual(globalThis.__desktopLaunch, { token: 'token-a', id: 'thunderbird' });
  assert.deepEqual(calls[1], [apiPath('menu-session'), { id: 'thunderbird', title: 'Thunderbird' }]);
  assert.deepEqual(legacyCalls, []);
  await render(React.createElement(View, { ...props, onOpenProgram: undefined }));
  assert.equal(globalThis.__desktopStore.onOpenProgram, undefined);
  await act(() => host.querySelector('.member-desktop-start').click());
  await act(async () => { host.querySelector('[aria-controls="member-desktop-program-menu"]').click(); await tick(); });
  assert.equal(namedButton(host.querySelector('[aria-label="Programme"]'), 'Thunderbird').disabled, true);
}));

test('real Desktop attachment shares window activation and preserves a minimized program when navigating away and back', async () => browser(async ({ window, document, host, React, act, component, render }) => {
  const View = await component('system/desktop/BonniDesktopPage.jsx', {
    'BrandLogo.jsx': 'export default function View(){return null;}', 'UserPanel.jsx': 'export default function View(){return null;}',
    'featureModuleApi.js': 'export async function fetchFeatureModules(){return [];}export function featureModuleDisplayName(m){return m.key;}export function featureModuleId(m){return m.key;}export function isFeatureModuleActive(m){return Boolean(m.enabled);}',
    'dashboardDocumentsApi.js': 'export function createDashboardDocumentIntegration(){return {async loadTargets(){return {targets:[]};},dispose(){}};}',
    'MemberFileStoragePage.jsx': 'export default function View(){return null;}', 'MemberStoragePreviewPage.jsx': 'export default function View(){return null;}', 'MemberDesktopGrid.jsx': 'export default function View(){return null;}',
    'DesktopStorePanel.jsx': 'export default function View(){return null;}',
    'desktopProgramsApi.js': 'export async function fetchDesktopPrograms(){return [];}export async function startDesktopProgram(){throw new Error("Unavailable");}export async function openDesktopArchiveTools(){throw new Error("No fake archive tool installed");}',
  });
  const calls = [], timers = new Map(), programHost = createProgramSessionsHost({ moduleId: 'addon.docker', getToken: () => 'token-a', document, location: window.location,
    fetch: async (...args) => { calls.push(args); return reply('desktop-session'); },
    setInterval(callback) { const id = timers.size + 1; timers.set(id, callback); return id; }, clearInterval(id) { timers.delete(id); } });
  try {
    const props = { token: 'token-a', user: userA, shell: shellA, programWindowsHost: programHost };
    await render(React.createElement(View, props));
    await act(() => programHost.open(apiPath('desktop-session'), { title: 'Thunderbird' }));
    const frame = document.querySelector('iframe'), programWindow = document.querySelector('[data-program-window]'), programTask = document.querySelector('[data-program-task]');
    assert.equal(programWindow.parentElement, host.querySelector('.member-desktop-workspace'));
    assert.equal(programTask.parentElement, host.querySelector('.member-desktop-program-tasks')); assert.equal(programWindow.style.position, 'absolute');
    await act(() => host.querySelector('.member-desktop-start').click());
    await act(() => namedButton(host.querySelector('[aria-label="Startmenü"]'), 'Einstellungen').click());
    const settings = host.querySelector('[data-window-id="settings"]');
    assert.ok(settings.classList.contains('is-active')); assert.equal(programTask.getAttribute('aria-pressed'), 'false');
    await act(() => programTask.click()); assert.ok(programWindow.classList.contains('is-active'));
    assert.ok(!settings.classList.contains('is-active')); assert.ok(Number(programWindow.style.zIndex) > Number(settings.style.zIndex));
    await act(() => namedButton(programWindow, 'Minimieren').click()); assert.equal(programWindow.hidden, true);
    await render(null); assert.equal(programWindow.parentElement, document.body); assert.equal(programWindow.style.position, 'fixed'); assert.equal(programWindow.hidden, true);
    assert.equal(document.querySelector('iframe'), frame); assert.equal(programTask.isConnected, true);
    await render(React.createElement(View, props)); assert.equal(programWindow.parentElement, host.querySelector('.member-desktop-workspace')); assert.equal(programWindow.hidden, true);
    await act(() => programTask.click()); assert.equal(programWindow.hidden, false); assert.equal(document.querySelector('iframe'), frame); assert.equal(calls.length, 1);
  } finally { await act(() => programHost.dispose()); assert.equal(document.querySelector('iframe'), null); assert.equal(timers.size, 0); }
}));

test('opaque frame capabilities and program actions stay bound to the exact Docker frame and RPC channel', async () => browser(async ({ window, host, React, act, component, render }) => {
  const Frame = await component('system/feature-modules/FeatureModuleHost.jsx', {
    'moduleMediaQueue.ts': "export const MODULE_MEDIA_REQUEST='media';export const MODULE_MEDIA_CAPABILITY={version:1};export function registerMediaContext(){}export async function mediaEntries(){return [];}export function changeMedia(){}",
    'moduleMediaCapture.tsx': 'export function openMediaCapture(){}', 'worksLicense.ts': 'export function openWorksLicense(){}',
    'moduleDiagnostics.js': "export const MODULE_DIAGNOSTIC_MESSAGE='diagnostic';export const MODULE_DIAGNOSTIC_CAPABILITY={version:1};export function createModuleDiagnosticReporter(){return {destroy(){},report(){},start(){return {};},finish(){}};}",
  }, 'FeatureModuleFrame');
  const calls = []; const props = { entry: '/feature-modules/docker/index.html', moduleId: 'addon.docker', token: 'host-private-session', user: userA, shell: shellA, transport: 'opaque-rpc-v1', rpcContract: { routes: [] }, onOpenProgramCatalog: view => calls.push(view), onOpenProgramSession: url => calls.push(url) };
  await render(React.createElement(Frame, props)); const frame = host.querySelector('iframe'), sent = [], frameWindow = { postMessage: value => sent.push(value) };
  Object.defineProperty(frame, 'contentWindow', { configurable: true, value: frameWindow }); const rpc = new URLSearchParams(new URL(frame.src).hash.slice(1)).get('bonni-rpc-session');
  const send = (data, origin = 'null', source = frameWindow) => window.dispatchEvent(new window.MessageEvent('message', { source, origin, data: { moduleId: 'addon.docker', rpcSessionId: rpc, ...data } }));
  await act(() => send({ type: 'bonni:module-ready' })); const context = sent.find(m => m.type === 'bonni:module-context').payload;
  assert.deepEqual(context.programSessions, { version: 1 }); assert.deepEqual(context.programCatalog, { version: 1 }); assert.ok(!JSON.stringify(context).includes('host-private-session')); assert.ok(!frame.getAttribute('sandbox').includes('allow-same-origin'));
  await act(() => { send({ type: 'bonni:module-action', action: 'open-program-session', payload: { url: apiPath('session-a') } }, 'https://core.example'); send({ type: 'bonni:module-action', action: 'open-program-session', payload: { url: apiPath('session-a') }, rpcSessionId: 'stale' }); send({ type: 'bonni:module-action', action: 'open-program-catalog', payload: { view: 'arbitrary' } }); }); assert.deepEqual(calls, []);
  await act(() => { send({ type: 'bonni:module-action', action: 'open-program-catalog', payload: { view: 'installed' } }); send({ type: 'bonni:module-action', action: 'open-program-session', payload: { url: apiPath('session-a') } }); }); assert.deepEqual(calls, ['installed', apiPath('session-a')]);
}));

test('a failing Docker mutation is never replayed to emergency by the real RPC client, while ordinary routes retain failover', async () => browser(async ({ component }) => {
  const execute = await component('system/feature-modules/opaqueModuleRpc.js', {
    'apiConfig.js': "export function buildApiUrls(path){return ['/active'+path,'/emergency'+path];}",
    'runtimeEndpointRouter.js': 'export function markRuntimeEndpointFailure(){}export function markRuntimeEndpointFailover(){}export function markRuntimeEndpointSuccess(){}export function orderRuntimeApiUrls(urls){return urls;}',
  }, 'executeOpaqueModuleRpc');
  const called = [], rejectUnmocked = globalThis.fetch;
  const allowed = new Set(['POST /active/api/addons/docker/programs/thunderbird/start', 'GET /active/api/ordinary/status', 'GET /emergency/api/ordinary/status']);
  globalThis.fetch = async (url, options) => {
    if (!allowed.has(`${options?.method} ${url}`)) return rejectUnmocked(url, options);
    called.push({ url, method: options.method }); return new Response(JSON.stringify({ code: 'BACKEND_UNAVAILABLE' }), { status: 503, headers: { 'content-type': 'application/json' } });
  };
  const result = await execute({ method: 'POST', path: '/api/addons/docker/programs/thunderbird/start', body: {}, responseType: 'json' }, { token: 'host-private-session' });
  assert.equal(result.ok, false); assert.equal(result.status, 503);
  assert.deepEqual(called, [{ url: '/active/api/addons/docker/programs/thunderbird/start', method: 'POST' }]);
  called.length = 0;
  await execute({ method: 'GET', path: '/api/ordinary/status', responseType: 'json' }, { token: 'host-private-session' });
  assert.deepEqual(called.map(call => call.url), ['/active/api/ordinary/status', '/emergency/api/ordinary/status']);
}));
