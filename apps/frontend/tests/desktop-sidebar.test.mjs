import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { build } from 'esbuild';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { desktopOwnerKey } from '../src/system/desktop/desktopHostModel.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const user = { accountId: 'member-a', type: 'MEMBER' };
const shell = { identity: { accountId: 'member-a', organizationId: 'club-a', type: 'MEMBER' }, system: { id: 'core-a' } };
const keyFor = (member = user, context = shell) => `bonni.desktop.sidebar.v1:${desktopOwnerKey(member, context, 'https://core.example')}`;

async function browser(work) {
  const window = new Window({ url: 'https://core.example/dashboard' });
  const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 6)) Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import('react'), { act } = React, { createRoot } = await import('react-dom/client');
  await mkdir(path.join(root, 'node_modules'), { recursive: true }); const temp = await mkdtemp(path.join(root, 'node_modules/.desktop-sidebar-'));
  const mocks = {
    'BrandLogo.jsx': "import{createElement as h}from'react';export default function View(){return h('img',{src:'/logo.svg',alt:'Bonni'});}",
    'UserPanel.jsx': "import{createElement as h}from'react';export default function View(){return h('div',{className:'bonni-user-panel'},h('button',{className:'bonni-user-panel__trigger'},h('span',{className:'bonni-user-panel__trigger-copy'},'Mario')));}",
    'MemberDesktopPage.jsx': "import{createElement as h}from'react';export default function View(){return h('section',{'data-desktop-workspace':true});}",
    'featureModuleApi.js': 'export async function fetchFeatureModules(){return [];}export function featureModuleDisplayName(m){return m.key;}export function featureModuleId(m){return m.key;}export function isFeatureModuleActive(m){return Boolean(m.enabled);}',
    'dashboardDocumentsApi.js': 'export function createDashboardDocumentIntegration(){return {async loadTargets(){return {targets:[]};},dispose(){}};}',
  };
  const output = path.join(temp, 'view.mjs');
  await build({ entryPoints: [path.join(root, 'src/system/desktop/BonniDesktopPage.jsx')], outfile: output, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', external: ['react', 'react-dom'], loader: { '.css': 'empty' },
    plugins: [{ name: 'sidebar-fixtures', setup(plugin) {
      plugin.onResolve({ filter: /.*/ }, args => { const match = Object.keys(mocks).find(key => args.path.endsWith(key)); return match ? { path: match, namespace: 'fixture' } : undefined; });
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: mocks[args.path], loader: 'js' }));
    } }] });
  const View = (await import(pathToFileURL(output).href)).default;
  const style = window.document.createElement('style'); style.textContent = await readFile(path.join(root, 'src/system/desktop/BonniDesktopPage.css'), 'utf8'); window.document.head.append(style);
  const host = window.document.createElement('div'); window.document.body.append(host); const mount = createRoot(host);
  const render = props => act(async () => { mount.render(props === null ? null : React.createElement(View, { token: 'owner-private-session', user, shell, ...props })); await Promise.resolve(); });
  const click = label => act(() => { const button = host.querySelector(`button[aria-label="${label}"]`); assert.ok(button, `${label} exists`); button.click(); });
  try { await work({ window, host, render, click }); }
  finally { await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); await rm(temp, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } }
}

test('all three sidebar controls change rendered layout, preserve preferences and restore a hidden sidebar', async () => browser(async ({ window, host, render, click }) => {
  await render({});
  const controls = host.querySelector('[aria-label="Sidebar anpassen"]');
  assert.equal(controls.querySelectorAll('button').length, 3); assert.equal(controls.querySelectorAll('button > svg').length, 3);
  assert.equal(window.getComputedStyle(host.firstElementChild).gridTemplateColumns, '220px minmax(0, 1fr)');
  await click('Sidebar verkleinern'); assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--compact'));
  assert.equal(window.getComputedStyle(host.firstElementChild).gridTemplateColumns, '64px minmax(0, 1fr)');
  assert.equal(window.getComputedStyle(host.querySelector('.bonni-user-panel__trigger-copy')).display, 'none');
  assert.equal(host.querySelector('[aria-label="Sidebar verkleinern"]').getAttribute('aria-pressed'), 'true');
  assert.equal(window.localStorage.getItem(keyFor()), 'compact');
  await render(null); await render({ appLabel: 'StüberlApp', onBack() {} });
  assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--compact'));
  await click('Sidebar ausblenden'); assert.equal(window.getComputedStyle(host.querySelector('aside')).display, 'none');
  assert.ok(host.querySelector('[data-desktop-workspace]')); assert.equal(window.localStorage.getItem(keyFor()), 'hidden');
  await render(null); await render({}); assert.equal(window.getComputedStyle(host.querySelector('aside')).display, 'none');
  await click('Sidebar einblenden'); assert.equal(window.getComputedStyle(host.querySelector('aside')).display, 'flex');
  assert.equal(host.querySelector('[aria-label="Sidebar einblenden"]'), null); assert.equal(window.localStorage.getItem(keyFor()), 'full');
}));

test('sidebar state is isolated across accounts, organizations and Core IDs without leaking the previous layout', async () => browser(async ({ window, host, render, click }) => {
  await render({}); await click('Sidebar ausblenden');
  const secondUser = { ...user, accountId: 'member-b' }, secondShell = { ...shell, identity: { ...shell.identity, accountId: 'member-b' } };
  await render({ user: secondUser, shell: secondShell }); assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--full'));
  await click('Sidebar verkleinern'); assert.equal(window.localStorage.getItem(keyFor(secondUser, secondShell)), 'compact');
  const otherOrganization = { ...shell, identity: { ...shell.identity, organizationId: 'club-b' } };
  await render({ shell: otherOrganization }); assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--full'));
  await click('Sidebar verkleinern');
  await render({ shell: { ...shell, system: { id: 'core-b' } } }); assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--full'));
  await render({}); assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--hidden'));
  assert.equal(window.localStorage.getItem(keyFor()), 'hidden'); assert.equal(window.localStorage.length, 3);
  for (let index = 0; index < window.localStorage.length; index++) assert.ok(!window.localStorage.key(index).includes('owner-private-session'));
}));

test('blocked browser storage leaves the three sidebar controls and restore button usable', async () => browser(async ({ window, host, render, click }) => {
  Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('Storage disabled'); } });
  await render({}); await click('Sidebar verkleinern'); assert.ok(host.firstElementChild.classList.contains('bonni-personal-desktop--compact'));
  await click('Sidebar ausblenden'); assert.equal(window.getComputedStyle(host.querySelector('aside')).display, 'none');
  await click('Sidebar einblenden'); assert.equal(window.getComputedStyle(host.querySelector('aside')).display, 'flex');
}));
