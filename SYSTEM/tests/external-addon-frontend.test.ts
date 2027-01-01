import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import ts from 'typescript';
import http from '@bonni/core-http';
import { chromium } from 'playwright-core';
import bundledChromium from '@sparticuz/chromium';
import { getModuleFrontendState, moduleFrontendStateMatches, publishModuleFrontendState, subscribeModuleFrontendRevocation } from '../apps/backend/dist/platform/module-manager/external-runtime/frontend-state.js';
import { assertExternalFrontendPolicy, getAuthorizedModuleFrontend, setExternalFrontendResourceHeaders } from '../apps/backend/dist/platform/module-manager/frontend/external-frontend-policy.js';
import { registerPublicModuleAssetMount, createBrowserOriginGuard, browserCors } from '../apps/backend/src/core/http/browser-origin.ts';
import type { ModuleManifestSummary } from '../apps/backend/dist/platform/module-manager/types.js';

const external: ModuleManifestSummary = { key: 'addon.synthetic', kind: 'addon', name: 'External', version: '1', sourcePath: 'ADDONS/synthetic',
  backend: { entry: 'index.mjs' }, metadata: { database: { mode: 'none' }, externalRuntime: { contractVersion: 'bonni.external-addon/v1', routes: [{ method: 'GET', path: '/status' }] } },
  frontend: { integration: 'iframe', transport: 'opaque-rpc-v1', rpcContract: { schemaVersion: 'bonni.module-rpc/v1', moduleId: 'addon.synthetic', basePath: '/api/addons/synthetic',
    routes: [{ method: 'GET', path: '/status', body: 'none', responseType: 'json' }] } } };
const first: ModuleManifestSummary = { key: 'app.first', kind: 'app', name: 'First', version: '1', sourcePath: 'APPS/first',
  frontend: { integration: 'iframe', runtimeEntry: '/feature-modules/first/index.html', publicEntry: '/public-first', memberEntry: '/member-first', route: 'first' } };
const source = await readFile(new URL('../apps/backend/src/platform/module-manager/frontend/module-frontend-runtime.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('frontend.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = ['isModuleEnabled', 'isHashedBuildAssetRequest', 'setFrontendResourceHeaders', 'safeMountPath', 'safePublicEntry', 'safeModuleRoute', 'resolvePublicRoot', 'registerModuleFrontends'];
const compiled = ts.transpileModule(names.map(name => {
  const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node); return node.getText(tree).replace(/^export\s+/, '');
}).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText;
async function fixture(options: { noState?: boolean; manifest?: ModuleManifestSummary; enabledGate?: () => Promise<boolean>; staticGate?: () => Promise<void> } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bonni-external-frontend-'));
  const snapshot = path.join(root, 'snapshot'), firstImage = path.join(root, 'first-image'), selected = options.manifest ?? external;
  const revokes: Array<() => void> = [];
  let enabled = true;
  const directories = [path.join(root, external.sourcePath!, 'frontend/dist/assets'), path.join(root, first.sourcePath!, 'frontend/dist/assets'), path.join(snapshot, 'frontend/dist/assets'), path.join(firstImage, 'frontend/dist/assets')];
  for (const directory of directories) await mkdir(directory, { recursive: true });
  const html = '<!doctype html><meta charset="utf-8"><title>snapshot verified</title><script type="module" src="./assets/check.js"></script>';
  const script = `const out={origin:self.origin};try{out.token=localStorage.getItem('core-token')}catch{out.storageDenied=true}try{out.cookie=document.cookie}catch{out.cookieDenied=true}try{out.parentToken=parent.localStorage.getItem('core-token')}catch{out.parentDenied=true}try{await fetch('/api/core-secret');out.fetchAllowed=true}catch{out.fetchDenied=true}document.body.textContent=JSON.stringify(out);`;
  await writeFile(path.join(snapshot, 'frontend/dist/index.html'), html);
  await writeFile(path.join(snapshot, 'frontend/dist/assets/check.js'), script);
  await writeFile(path.join(root, external.sourcePath!, 'frontend/dist/index.html'), 'MUTABLE ORIGINAL MUST NOT BE SERVED');
  await writeFile(path.join(root, external.sourcePath!, 'frontend/dist/assets/check.js'), 'MUTABLE ORIGINAL');
  await writeFile(path.join(root, first.sourcePath!, 'frontend/dist/index.html'), 'FIRST PARTY ORIGINAL');
  await writeFile(path.join(root, first.sourcePath!, 'frontend/dist/assets/app-hash.js'), 'FIRST PARTY HASHED');
  await writeFile(path.join(firstImage, 'frontend/dist/index.html'), 'FIRST PARTY ORIGINAL');
  await writeFile(path.join(firstImage, 'frontend/dist/assets/app-hash.js'), 'FIRST PARTY HASHED');
  await chmod(snapshot, 0o500); await chmod(firstImage, 0o500);
  if (!options.noState) revokes.push(publishModuleFrontendState({ key: selected.key, version: selected.version, sourcePath: selected.sourcePath!, execution: 'external-isolated', snapshotRoot: snapshot }));
  revokes.push(publishModuleFrontendState({ key: first.key, version: first.version, sourcePath: first.sourcePath!, execution: 'first-party' }));
  const surface = http();
  surface.use(createBrowserOriginGuard('')); surface.use(browserCors);
  const frontendHttp = options.staticGate ? { ...http, static: (...args: Parameters<typeof http.static>) => {
    const serve = http.static(...args);
    return (req: http.Request, res: http.Response, next: http.NextFunction) => { void options.staticGate!().then(() => serve(req, res, next)).catch(next); };
  } } : http;
  const bindings = { http: frontendHttp, existsSync, path, listModuleManifests: async () => [selected, first], resolveBonniProjectRoot: () => root,
    findInstalledModule: async () => ({ enabled: options.enabledGate ? await options.enabledGate() : enabled }),
    registerPublicModuleAssetMount, getModuleFrontendState, moduleFrontendStateMatches, subscribeModuleFrontendRevocation,
    assertExternalFrontendPolicy, setExternalFrontendResourceHeaders,
    prepareFirstPartyExecutionImage: async () => ({ packageRoot: firstImage }),
    authorizeModuleInstallation: async (manifest: ModuleManifestSummary) => ({ execution: manifest.key === first.key ? 'first-party' : 'external-isolated' }),
  };
  const register = new Function(...Object.keys(bindings), `${compiled}\nreturn registerModuleFrontends;`)(...Object.values(bindings)) as (surface: ReturnType<typeof http>) => Promise<void>;
  await register(surface);
  surface.get('/core', (_req, res) => res.type('text/html').send('<!doctype html><title>Core</title>'));
  const app = await surface.createNestApplication();
  return { root, snapshot, app, selected, revoke() { revokes[0]?.(); }, disable() { enabled = false; }, revokeFirst() { revokes[1]?.(); }, async close() {
    for (const revoke of revokes) revoke(); await app.close(); await chmod(snapshot, 0o700); await chmod(firstImage, 0o700); await rm(root, { recursive: true, force: true });
  } };
}
test('external frontend policy refuses token transports, remote entries, aliases, capabilities and foreign RPC namespaces', () => {
  assert.equal(assertExternalFrontendPolicy(external)?.mountPath, '/feature-modules/addon-synthetic');
  for (const patch of [{ integration: 'module' }, { transport: undefined }, { runtimeEntry: 'https://attacker.test/' }, { mountPath: '/feature-modules/messenger' },
    { publicEntry: '/login' }, { memberEntry: '/members' }, { localProcessing: true }, { sandboxCapabilities: ['popups'] }]) {
    assert.throws(() => assertExternalFrontendPolicy({ ...external, frontend: { ...external.frontend, ...patch } } as ModuleManifestSummary));
  }
  assert.throws(() => assertExternalFrontendPolicy({ ...external, metadata: { ...external.metadata, extensionTarget: { moduleKey: 'app.stueberlapp' } } }));
  const rpc = external.frontend!.rpcContract as { schemaVersion: 'bonni.module-rpc/v1'; moduleId: string; basePath: string; routes: Array<{ method: 'GET'; path: string }> };
  for (const change of [{ basePath: '/api/system' }, { routes: [{ method: 'GET', path: '/api/system/user' }] }, { routes: [{ method: 'GET', path: '/other' }] }]) {
    assert.throws(() => assertExternalFrontendPolicy({ ...external, frontend: { ...external.frontend, rpcContract: { ...rpc, ...change } } } as ModuleManifestSummary));
  }
  assert.equal(getAuthorizedModuleFrontend(external), null);
});
test('frontend publication binds version/source and old revocations cannot remove a new generation', () => {
  const revoke1 = publishModuleFrontendState({ key: first.key, version: '1', sourcePath: first.sourcePath!, execution: 'first-party' });
  const state1 = getModuleFrontendState(first.key)!; let cancelled = 0;
  subscribeModuleFrontendRevocation(state1, () => { cancelled++; });
  const revoke2 = publishModuleFrontendState({ key: first.key, version: '2', sourcePath: first.sourcePath!, execution: 'first-party' });
  assert.equal(cancelled, 1); revoke1(); assert.equal(getModuleFrontendState(first.key)?.version, '2');
  assert.equal(moduleFrontendStateMatches(getModuleFrontendState(first.key), first), false);
  revoke2(); assert.equal(getModuleFrontendState(first.key), null);
});
test('static serving uses only the frozen external snapshot, opaque direct-navigation CSP and live state', async () => {
  const f = await fixture();
  try {
    const url = '/feature-modules/addon-synthetic/index.html';
    const response = await f.app.inject({ method: 'GET', url });
    assert.equal(response.statusCode, 200, response.body); assert.match(response.body, /snapshot verified/); assert.doesNotMatch(response.body, /MUTABLE ORIGINAL/);
    assert.match(String(response.headers['content-security-policy']), /sandbox allow-scripts(?:;|$)/); assert.doesNotMatch(String(response.headers['content-security-policy']), /allow-same-origin/);
    assert.match(String(response.headers['content-security-policy']), /connect-src 'none'/); assert.match(String(response.headers['content-security-policy']), /worker-src 'none'/);
    assert.equal(getAuthorizedModuleFrontend(external)?.runtimeEntry, url);
    assert.equal((await f.app.inject({ method: 'GET', url: '/public-first' })).body, 'FIRST PARTY ORIGINAL');
    f.disable();
    f.revokeFirst();
    await writeFile(path.join(f.root, first.sourcePath!, 'frontend/dist/index.html'), 'MUTABLE FIRST PARTY CHANGED');
    await writeFile(path.join(f.root, first.sourcePath!, 'frontend/dist/assets/app-hash.js'), 'MUTABLE FIRST PARTY CHANGED');
    assert.equal((await f.app.inject({ method: 'GET', url: '/feature-modules/addon-synthetic/assets/check.js' })).statusCode, 404);
    assert.equal((await f.app.inject({ method: 'GET', url: '/feature-modules/first/assets/app-hash.js' })).body, 'FIRST PARTY HASHED');
    assert.equal((await f.app.inject({ method: 'GET', url: '/feature-modules/first/index.html' })).statusCode, 404);
    f.revoke(); assert.equal(getAuthorizedModuleFrontend(external), null);
    assert.equal((await f.app.inject({ method: 'GET', url })).statusCode, 404);
  } finally { await f.close(); }
});
test('unpublished or changed frontend versions remain inaccessible', async () => {
  const f = await fixture({ noState: true });
  try { assert.equal((await f.app.inject({ method: 'GET', url: '/feature-modules/addon-synthetic/index.html' })).statusCode, 404); }
  finally { await f.close(); }
});
test('revocation while enablement lookup awaits prevents HTML publication', async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), admission = new Promise<void>(resolve => { entered = resolve; });
  const f = await fixture({ enabledGate: async () => { entered(); await gate; return true; } });
  try {
    const request = f.app.inject({ method: 'GET', url: '/feature-modules/addon-synthetic/index.html' });
    const pending = Promise.resolve(request); await admission; f.revoke(); release();
    assert.equal((await pending).statusCode, 404);
  } finally { release(); await f.close(); }
});
test('revocation cancels a response already admitted to asynchronous static serving', async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), admission = new Promise<void>(resolve => { entered = resolve; });
  const f = await fixture({ staticGate: async () => { entered(); await gate; } });
  try {
    await f.app.listen(0, '127.0.0.1'); const address = f.app.getHttpServer().address() as { port: number };
    const pending = fetch(`http://127.0.0.1:${address.port}/feature-modules/addon-synthetic/index.html`, { signal: AbortSignal.timeout(5000) })
      .then(response => response.text()).catch(() => 'CONNECTION_REVOKED');
    await admission; f.revoke(); release();
    assert.equal(await pending, 'CONNECTION_REVOKED');
  } finally { release(); await f.close(); }
});
test('real browser cannot read Core storage or fetch Core APIs from direct external HTML', async () => {
  const f = await fixture();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await f.app.listen(0, '127.0.0.1'); const address = f.app.getHttpServer().address() as { port: number }; const base = `http://127.0.0.1:${address.port}`;
    const args = bundledChromium.args.filter(value => !value.startsWith('--disable-web-security')
      && !value.startsWith('--disable-site-isolation-trials') && !value.startsWith('--disable-features=') && !value.startsWith('--enable-features=SharedArrayBuffer'));
    assert.ok(!args.some(value => /disable-web-security|disable-site-isolation|IsolateOrigins|site-per-process/.test(value)));
    browser = await chromium.launch({ executablePath: await bundledChromium.executablePath(), headless: true, args });
    const context = await browser.newContext(), page = await context.newPage();
    const diagnostics: string[] = []; page.on('console', message => { if (message.type() === 'error') diagnostics.push(message.text()); });
    await page.goto(base + '/core'); await page.evaluate(() => localStorage.setItem('core-token', 'SYNTHETIC_CORE_SECRET'));
    await page.goto(base + '/feature-modules/addon-synthetic/index.html');
    await page.waitForFunction(() => document.body?.textContent?.includes('storageDenied'));
    const result = JSON.parse(await page.locator('body').innerText()) as Record<string, unknown>;
    assert.equal(result.origin, 'null'); assert.equal(result.storageDenied, true); assert.equal(result.cookieDenied, true); assert.equal(result.fetchDenied, true);
    assert.notEqual(result.token, 'SYNTHETIC_CORE_SECRET'); assert.notEqual(result.parentToken, 'SYNTHETIC_CORE_SECRET');
    await page.goto(base + '/core');
    const navigation = page.waitForEvent('framenavigated', { predicate: frame => frame.url().includes('/feature-modules/addon-synthetic/') });
    await page.evaluate(() => { const frame = document.createElement('iframe'); frame.src = '/feature-modules/addon-synthetic/index.html'; document.body.append(frame); });
    const frame = await navigation;
    await frame.waitForFunction(() => document.body?.textContent?.includes('parentDenied'), undefined, { timeout: 5000 }).catch(async () => {
      throw new Error(JSON.stringify({ diagnostics, url: frame.url(), body: await frame.locator('body').innerText() }));
    });
    const iframeResult = JSON.parse(await frame.locator('body').innerText()) as Record<string, unknown>;
    assert.equal(iframeResult.origin, 'null'); assert.equal(iframeResult.parentDenied, true); assert.equal(iframeResult.storageDenied, true);
    assert.notEqual(iframeResult.parentToken, 'SYNTHETIC_CORE_SECRET');
    await context.close();
  } finally { await browser?.close(); await f.close(); }
});
