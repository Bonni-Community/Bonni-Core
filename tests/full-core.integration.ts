import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { CORE_X_VERSION, runtimeReadySchema, runtimeLocalUpdateReadySchema, runtimeUpdateProbeSchema } from '@bonni/core-contracts';
import { collectRoutes } from '@bonni/core-http';
import { writeFile } from 'node:fs/promises';
import bundledChromium from '@sparticuz/chromium';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { assertNativeRuntimeStatusAcceptance } from './fixtures/runtime-status-acceptance.ts';
import { assertNativeContactsAcceptance } from './fixtures/contacts-native-acceptance.ts';
import { assertNativeIdentitiesAcceptance, assertNativeIdentityListenerAcceptance } from './fixtures/identities-native-acceptance.ts';
import { assertNativeNfcPresenceAcceptance, assertNativeNfcPresenceListenerAcceptance } from './fixtures/nfc-presence-native-acceptance.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(join(root, 'apps/backend'));
const database = await import('../apps/backend/dist/core/database/database.js');
await database.initializeDatabaseRouting();
const { seedSystemDatabase } = await import('../apps/backend/dist/system/database/seed-system.js');
await seedSystemDatabase();
const { createPlatformApp, createLocalSystemApp, createRedundantSystemApp } = await import('../apps/backend/dist/system/routes/create-system-app.js');
const { RuntimeHealthSource } = await import('../apps/backend/dist/system/native/runtime-health.module.js');
const group = await createPlatformApp();
await writeFile(join(root, 'docs/verification/runtime-routes.json'), JSON.stringify(collectRoutes(group), null, 2) + '\n');
const app = await group.createNestApplication();
await app.listen(0, '127.0.0.1');
const address = app.getHttpServer().address() as { port: number };
const origin = `http://127.0.0.1:${address.port}`;
const completed: string[] = [];
const startupObservations: Array<{ entry: string; phase: string; elapsedMs: number }> = [];
async function observeStartup(entry: string, phase: string, startedAt: number) {
  startupObservations.push({ entry, phase, elapsedMs: Date.now() - startedAt });
  await writeFile(join(root, 'docs/verification/full-core-startup-observations.json'), JSON.stringify(startupObservations, null, 2) + '\n');
}
// Diagnostic observation preserves the original acceptance result. If the short
// poll budget fails, distinguish a late listener from one that never starts.
async function observeFailedStartup(entry: string, startedAt: number, child: ReturnType<typeof spawn>, probe: () => Promise<boolean>) {
  await observeStartup(entry, 'acceptance-poll-limit', startedAt);
  const observationDeadline = startedAt + 90_000;
  while (Date.now() < observationDeadline && child.exitCode === null) {
    if (await probe()) { await observeStartup(entry, 'ready-after-acceptance-limit', startedAt); return; }
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  await observeStartup(entry, child.exitCode === null ? 'diagnostic-deadline' : 'exited-before-ready', startedAt);
}
let token = '';
async function request(path: string, method = 'GET', body?: unknown, authenticated = false, extra: Record<string, string> = {}) {
  return fetch(origin + path, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(authenticated ? { authorization: 'Bearer ' + token } : {}), ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function expected(path: string, status = 200, authenticated = false) {
  const response = await request(path, 'GET', undefined, authenticated);
  const body = await response.text();
  assert.equal(response.status, status, `${path}: ${body.slice(0, 1000)}`);
  completed.push(path);
  return body;
}
async function assertNativeHealthGates(instance: typeof app, surface: 'platform' | 'local', label: string) {
  const source = instance.get(RuntimeHealthSource);
  const original = source.ready;
  let observedContext: ReturnType<typeof database.getDatabaseContext> | undefined;
  source.ready = async () => {
    observedContext = database.getDatabaseContext();
    return original.call(source);
  };
  try {
    for (const [path, schema] of [
      ['ready', runtimeReadySchema], ['local-update-ready', runtimeLocalUpdateReadySchema], ['update-probe', runtimeUpdateProbeSchema],
    ] as const) {
      const response = await instance.inject({ method: 'GET', url: `/api/health/${path}`, headers: { 'Request-Id': 'caller-controlled' } });
      const body = schema.parse(response.json());
      assert.equal(response.statusCode, body.ok ? 200 : 503, `${label}/${path}: ${response.body}`);
      assert.equal(observedContext?.surface, surface, `${label}/${path} database context`);
      assert.match(String(response.headers['request-id']), /^[a-f0-9-]{36}$/);
      assert.notEqual(response.headers['request-id'], 'caller-controlled');
      if (path === 'ready') {
        assert.equal(response.statusCode, 200); assert.equal(body.state, 'ready'); assert.equal(body.database.ready, true);
      }
      if (path === 'update-probe') {
        // These three ordinary listeners are active; none is a promotion candidate.
        assert.equal(response.statusCode, 503);
        assert.equal(runtimeUpdateProbeSchema.parse(body).probe.roleMatches, false);
      }
      const foreign = await instance.inject({ method: 'GET', url: `/api/health/${path}`, headers: { origin: 'https://foreign.invalid' } });
      assert.equal(foreign.statusCode, 403); assert.equal(foreign.json().code, 'BROWSER_ORIGIN_FORBIDDEN');
      // The health endpoints were public before migration; invalid bearer input
      // remains anonymous and must not accidentally add a session requirement.
      const anonymous = await instance.inject({ method: 'GET', url: `/api/health/${path}`, headers: { authorization: 'Bearer invalid-synthetic-token' } });
      assert.equal(anonymous.statusCode, response.statusCode);
    }
  } finally { source.ready = original; }
  completed.push(`${label}-native-health-gates-origin-and-database-context`);
}
try {
  assert.equal(app.getHttpAdapter().getType(), 'fastify');
  assert.ok(group.locals.nativeRouteCount > 100, 'Original API endpoints must be registered as native Nest routes');
  await expected('/api/health');
  await expected('/api/health/live'); await expected('/api/health/ready');
  assert.equal(collectRoutes(group).some(route => /^\/api\/health(?:\/|$)/i.test(route.path)), false, 'Health handlers must not remain in generated router controllers');
  await assertNativeHealthGates(app, 'platform', 'platform');
  await assertNativeRuntimeStatusAcceptance(app, 'platform', 'platform');
  completed.push('platform-native-runtime-status');
  const info = JSON.parse(await expected('/api/core'));
  assert.equal(info.version, CORE_X_VERSION); assert.equal(info.stage, 'ported');
  const capabilities = JSON.parse(await expected('/api/core/capabilities?state=native'));
  assert.ok(capabilities.items.some((item: any) => item.id === 'database'));
  await expected('/api/core/capabilities?state=unknown', 400);
  await expected('/api/system/settings', 401);
  await expected('/api/contracts/openapi.json', 401);
  const login = await request('/api/auth/login', 'POST', { login: 'admin', password: process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD });
  const session = await login.json();
  assert.equal(login.status, 200, JSON.stringify(session));
  token = session.accessToken;
  assert.equal(typeof token, 'string'); assert.ok(token.length > 30); completed.push('real-database-login');
  const contracts = JSON.parse(await expected('/api/contracts/openapi.json', 200, true));
  assert.equal(contracts.openapi, '3.0.3');
  assert.equal(contracts.paths['/api/core'].get.operationId, 'coreInfo');
  const identified = await request('/api/core', 'GET', undefined, false, { 'Request-Id': 'caller-controlled' });
  assert.match(identified.headers.get('Request-Id') || '', /^[a-f0-9-]{36}$/);
  assert.notEqual(identified.headers.get('Request-Id'), 'caller-controlled');
  assert.equal(identified.headers.get('X-Request-Id'), identified.headers.get('Request-Id'));
  completed.push('native-contracts-live-session-and-server-request-id');
  completed.push(...await assertNativeContactsAcceptance(app, origin, token));
  completed.push(...await assertNativeIdentitiesAcceptance(app, origin, token));
  const nfcPresence = await assertNativeNfcPresenceAcceptance(app, origin, token);
  completed.push(...nfcPresence.completed);

  const me = JSON.parse(await expected('/api/auth/me', 200, true));
  assert.equal(me.user?.loginName ?? me.account?.loginName ?? me.loginName, 'admin');
  for (const path of ['/api/contacts', '/api/system/user/identities', '/api/system/settings', '/api/system/modules', '/api/system/overview', '/api/system/security/overview', '/api/system/backup', '/api/system/integrations/jitsi', '/api/system/integrations/web/drupal', '/api/system/integrations/matrix']) {
    await expected(path, 200, true);
  }
  const overview = JSON.parse(await expected('/api/system/overview', 200, true));
  assert.equal(overview.backend.slotRole, 'active');
  assert.equal(overview.system.displayName, process.env.BONNI_SYSTEM_NAME || overview.system.hostname);
  assert.equal(overview.database.routing.primary, 'normal');
  assert.equal(overview.database.online, true);
  assert.ok(overview.accounts.active >= 1);
  assert.ok(!JSON.stringify(overview.database.routing).includes('postgresql://'));
  await expected('/api/system/diagnostics/live', 401);
  await expected('/api/system/diagnostics/live', 200, true);
  const identity = await request('/api/system/user/identities', 'POST', { displayName: 'Synthetic Nest Core Person' }, true, { 'idempotency-key': randomUUID() });
  const person = await identity.json();
  assert.equal(identity.status, 200, JSON.stringify(person));
  assert.ok(person.identityId); completed.push('persisted-identity-creation');
  const poisoned = await request('/api/system/user/identities', 'POST', { displayName: 'Invalid', roles: ['ADMIN'], accountId: 'other' }, true, { 'idempotency-key': randomUUID() });
  assert.equal(poisoned.status, 400); completed.push('identity-privilege-input-rejected');
  const foreign = await request('/api/auth/login', 'POST', { login: 'admin', password: 'synthetic' }, false, { origin: 'https://unrelated.invalid' });
  assert.equal(foreign.status, 403); completed.push('cross-origin-write-rejected');
  const malformed = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"do-not-reflect-this-secret"' });
  assert.equal(malformed.status, 400); assert.ok(!(await malformed.text()).includes('do-not-reflect-this-secret')); completed.push('malformed-json-redacted');
  const html = await expected('/'); assert.ok(html.includes('<div id="root"></div>')); completed.push('frontend-served');
  const browser = await chromium.launch({ executablePath: process.env.BONNI_TEST_CHROMIUM || await bundledChromium.executablePath(), headless: true,
    args: process.env.BONNI_TEST_CHROMIUM ? ['--no-sandbox', '--disable-dev-shm-usage'] : bundledChromium.args });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = []; page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('Benutzername eingeben').fill('admin');
    await page.locator('input[autocomplete="current-password"]').fill(process.env.BONNI_BOOTSTRAP_ADMIN_PASSWORD!);
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('input[autocomplete="current-password"]'), undefined, { timeout: 10000 });
    assert.equal(await page.locator('input[autocomplete="current-password"]').count(), 0);
    const openCenter = page.getByRole('button', { name: /^Control Center öffnen/ });
    await openCenter.click({ timeout: 10000 });
    const dashboard = page.locator('.cc-overview');
    await dashboard.locator('.cc-log-count').first().waitFor({ timeout: 12000 });
    await dashboard.locator('.cc-overview-foot').getByText('Normal aktiv', { exact: true }).first().waitFor({ timeout: 12000 });
    assert.equal(await dashboard.locator('.cc-gauge').count(), 3);
    assert.equal(await dashboard.locator('nav').count(), 0);
    assert.equal(await page.locator('.cc-nav-tools .cc-tool-button').count(), 8);
    assert.equal(await page.getByRole('button', { name: 'Abmelden', exact: true }).count(), 1);
    const searchToggle = dashboard.getByRole('button', { name: 'Suche', exact: true });
    await searchToggle.click();
    const search = page.getByRole('searchbox', { name: 'Meldungen durchsuchen' });
    await search.fill('Suchbegriff-ohne-Treffer-792');
    await page.getByText('Keine passenden Meldungen.', { exact: true }).waitFor({ timeout: 4000 });
    await page.getByRole('button', { name: 'Terminal vergrößern' }).click();
    assert.equal(await page.locator('dialog[open] input[type=search]').inputValue(), 'Suchbegriff-ohne-Treffer-792');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
    assert.equal(await search.count(), 0);
    await searchToggle.click();
    assert.equal(await search.inputValue(), '');
    const initialMode = database.getDatabaseRoutingStatus().mode;
    if (initialMode === 'both' && process.env.BONNI_TEST_ADMIN_DATABASE_URL) {
      // Only in the disposable integration cluster. Do not persist routing changes.
      const refresh = async (mode: 'normal' | 'redundant' | 'both', label: string, detail = '') => {
        // BOTH with delayed mirroring also renders "Normal aktiv". Observe a
        // response for the requested mode before trusting the rendered label.
        // A visibility event can be coalesced by an already running request,
        // so bounded condition polling retries the ordinary refresh trigger.
        const refreshKey = '__bonniOverviewTestRefresh_' + randomUUID();
        const deadline = Date.now() + 15000;
        let timer: number | undefined;
        const responses: Array<{ path: string; status: number; ok: boolean | undefined; mode: string | undefined; routing: boolean; code: string | undefined }> = [];
        const captureResponse = async (response: import('playwright-core').Response) => {
          const url = new URL(response.url());
          if (url.origin !== origin || !['/api/system/overview', '/api/auth/me', '/api/identity/auth/me'].includes(url.pathname)) return;
          let payload: any;
          try { payload = await response.json(); } catch { /* HTML or empty errors carry no safe fields. */ }
          responses.push({ path: url.pathname, status: response.status(), ok: typeof payload?.ok === 'boolean' ? payload.ok : undefined,
            mode: typeof payload?.database?.routing?.mode === 'string' ? payload.database.routing.mode : undefined,
            routing: Boolean(payload?.database?.routing), code: typeof payload?.code === 'string' ? payload.code : undefined });
          if (responses.length > 12) responses.shift();
        };
        page.on('response', captureResponse);
        const observed = page.waitForResponse(async response => {
          const url = new URL(response.url());
          if (url.origin !== origin || url.pathname !== '/api/system/overview' || response.status() !== 200 || response.request().method() !== 'GET') return false;
          try {
            const payload = await response.json();
            return payload?.ok === true && Boolean(payload.backend) && payload.database?.routing?.mode === mode;
          } catch { return false; }
        }, { timeout: 15000 });
        void observed.catch(() => undefined);
        try {
          timer = await page.evaluate(key => {
            const id = window.setInterval(() => document.dispatchEvent(new Event('visibilitychange')), 200);
            Object.defineProperty(window, key, { value: id, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            return id;
          }, refreshKey);
          await observed;
          const rendered = await page.waitForFunction(({ label: expectedLabel, detail: expectedDetail }) => {
            const badge = document.querySelector('.cc-overview-foot button:nth-child(3)');
            const label = badge?.querySelector('b')?.textContent?.trim();
            const detail = [...(badge?.querySelectorAll('span:not(.cc-db-version)') || [])].map(node => node.textContent?.trim()).join('');
            return label === expectedLabel && detail === (expectedDetail ? '· ' + expectedDetail : '') && Boolean(badge?.querySelector('i.is-ok'));
          }, { label, detail }, { polling: 200, timeout: Math.max(1, deadline - Date.now()) });
          await rendered.dispose();
        } catch (error) {
          const pageState = await page.evaluate(() => ({
            path: location.pathname,
            loginInputs: document.querySelectorAll('input[autocomplete="current-password"]').length,
            databaseBadge: document.querySelector('.cc-overview-foot button:nth-child(3)')?.textContent?.trim() || null,
            backendBadge: document.querySelector('.cc-overview-foot button:nth-child(2)')?.textContent?.trim() || null,
          })).catch(() => ({ path: '<unavailable>' }));
          const mirror = database.getDatabaseMirrorStatus();
          process.stderr.write('Control Center routing refresh failed ' + JSON.stringify({ expectedMode: mode, responses, page: pageState,
            routingMode: database.getDatabaseRoutingStatus().mode,
            mirrors: Object.fromEntries(Object.entries(mirror.domains).map(([domain, state]) => [domain,
              { pending: state.pending, failed: Boolean(state.error),
                code: /^[A-Z0-9_]{1,80}$/.test(state.error || '') ? state.error : undefined,
                databaseCode: /^[A-Z0-9]{5}$/.test(state.databaseCode || '') ? state.databaseCode : undefined }])) }) + '\n');
          throw error;
        } finally {
          page.off('response', captureResponse);
          if (timer !== undefined) await page.evaluate(({ key, id }) => {
            // A navigation already destroys the old timer. Never clear a new
            // page's unrelated timer merely because its numeric id is reused.
            if (Object.getOwnPropertyDescriptor(window, key)?.value === id) {
              window.clearInterval(id); Reflect.deleteProperty(window, key);
            }
          }, { key: refreshKey, id: timer }).catch(() => undefined);
          await observed.catch(() => undefined);
        }
      };
      try {
        // A mode switch must not outrun the login session's durable mirror.
        // BOTH writes can resolve with a failed mirror status for later retry.
        await database.waitForDatabaseMirrors();
        const mirrored = await database.flushDatabaseMirror('core');
        if (mirrored.error || mirrored.pending !== 0) process.stderr.write('Control Center Core mirror prerequisite failed ' + JSON.stringify({
          pending: mirrored.pending,
          code: /^[A-Z0-9_]{1,80}$/.test(mirrored.error || '') ? mirrored.error : undefined,
          databaseCode: /^[A-Z0-9]{5}$/.test(mirrored.databaseCode || '') ? mirrored.databaseCode : undefined,
        }) + '\n');
        if (mirrored.error || mirrored.pending !== 0) for (const target of ['normal', 'redundant'] as const) {
          try {
            const changes = await database.getDatabaseTargetPrismaClient(target, 'core').$queryRawUnsafe<Array<{ tableName: string; count: number }>>(
              'SELECT "tableName",count(*)::int AS count FROM core_mirror.change GROUP BY "tableName" ORDER BY "tableName"');
            process.stderr.write('Control Center Core mirror journal ' + JSON.stringify({ target,
              tables: changes.filter(row => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(row.tableName) && Number.isSafeInteger(row.count)) }) + '\n');
          } catch (error) {
            const code = String((error as { code?: unknown }).code || '');
            process.stderr.write('Control Center Core mirror journal probe failed ' + JSON.stringify({ target,
              code: /^[A-Z0-9_]{1,80}$/.test(code) ? code : undefined }) + '\n');
          }
        }
        assert.equal(mirrored.error, null, 'Core mirror must be available before changing database mode');
        assert.equal(mirrored.pending, 0, 'Core login/session changes must be mirrored before changing database mode');
        await database.configureDatabaseRouting({ mode: 'normal', persist: false });
        await refresh('normal', 'Normal aktiv', 'Reserve online');
        assert.match(await dashboard.locator('.cc-overview-foot button:nth-child(3)').innerText(), /Reserve online/);
        await database.configureDatabaseRouting({ mode: 'redundant', persist: false });
        await refresh('redundant', 'Redundant aktiv', 'Reserve online');
        assert.match(await dashboard.locator('.cc-overview-foot button:nth-child(2)').innerText(), /Normal aktiv/);
      } finally {
        await database.configureDatabaseRouting({ mode: initialMode, persist: false });
      }
      await refresh('both', 'Normal + Redundant');
      completed.push('control-center-normal-reserve-redundant-both');
    }
    await page.locator('.cc-log-count').first().click();
    assert.equal(await page.locator('summary[data-terminal-tone]:not([data-terminal-tone="error"])').count(), 0);
    await page.locator('.cc-log-count').first().click();
    await dashboard.getByRole('button', { name: 'Anwendungsfilter', exact: true }).click();
    const appFilter = dashboard.getByRole('combobox', { name: 'Anwendung auswählen' });
    await appFilter.selectOption('none');
    assert.equal(await dashboard.locator('summary[data-terminal-tone="application"]').count(), 0);
    await appFilter.selectOption('all');
    const report = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Bericht exportieren' }).click();
    assert.match((await report).suggestedFilename(), /^Bonni-Systemstatus-.*\.txt$/);
    for (const width of [1348, 1024, 820, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const covered = await page.locator('.cc-nav-tools button').evaluateAll(buttons => buttons.some(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return !button.contains(document.elementFromPoint(x + width/2, y + height/2));
      }));
      assert.equal(covered, false, `Toolbar overlap at ${width}px`);
      const extent = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(extent <= width, `Overflow at ${width}px, content ${extent}px`);
    }
    await page.route('**/api/system/overview', route => route.fulfill({ status: 503, json: { ok: false } }));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await dashboard.locator('.cc-overview-foot button:nth-child(2)').getByText('Unbekannt').waitFor({ timeout: 8000 });
    assert.equal(await dashboard.locator('.cc-overview-foot .is-ok').count(), 0);
    assert.equal(await dashboard.locator('.cc-report').isDisabled(), true);
    await page.unroute('**/api/system/overview');
    await page.setViewportSize({width:1366,height:768});
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const foot = page.locator('.cc-overview-foot');
    await foot.locator('button:nth-child(2) .is-ok').waitFor({timeout:8000});
    const systemState = await foot.innerText();
    await foot.locator('button:last-child').click();
    const directory = page.locator('.ud-directory');
    const users = directory.getByRole('searchbox', {name:'Benutzer suchen'});
    const adminRow = directory.locator('.ud-profile').filter({hasText:/admin/i}).first();
    await adminRow.waitFor({timeout:10000});
    assert.equal(await directory.locator('.ud-panel').count(),0);
    assert.equal(await foot.innerText(),systemState);
    await page.keyboard.press('Control+k');
    assert.ok(await users.evaluate(input => input===document.activeElement));
    await users.fill('xyz-kein-treffer-8734');
    await directory.getByText('Kein passendes Konto gefunden').waitFor({timeout:3000});
    assert.equal(await foot.innerText(),systemState);
    await users.fill('ADMIN');
    await adminRow.click();
    await directory.locator('.ud-panel').waitFor({timeout:3000});
    await directory.getByRole('button',{name:'Konto',exact:true}).click();
    assert.equal(await directory.getByLabel('Benutzername',{exact:true}).isDisabled(),true);
    await page.keyboard.press('Escape');
    await directory.getByRole('button',{name:'Suche löschen'}).click();
    await directory.getByRole('button',{name:'Filter',exact:true}).click();
    await directory.getByLabel('Status',{exact:true}).selectOption('Aktiviert');
    await adminRow.waitFor({timeout:4000});
    await directory.getByRole('button',{name:'Filter zurücksetzen'}).click();
    for(const width of [1440,1366,1280,1024,820,390,320]) {
      await page.setViewportSize({width,height:800});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), 'User directory overflow at '+width);
      assert.ok(await page.evaluate(()=>
        document.querySelector('.cc-overview-foot')!.getBoundingClientRect().top >=
        document.querySelector('.ud-directory')!.getBoundingClientRect().bottom-1), 'User directory obscured at '+width);
    }
    completed.push('control-center-user-directory-search-filter-and-footer');
    await page.getByRole('button', { name: 'Control Center – zum Dashboard', exact: true }).click();
    await dashboard.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/control-center');
    assert.equal(await directory.count(), 0);
    await page.getByRole('button', { name: 'Bonni-Hauptmenü', exact: true }).click();
    await openCenter.waitFor();
    assert.equal(new URL(page.url()).pathname, '/');
    completed.push('dashboard-and-launcher-navigation');
    completed.push('control-center-real-overview-and-live-log', 'overview-no-stale-status');
    assert.equal(pageErrors.length, 0, pageErrors.join('; '));
    completed.push('real-chromium-login');
  } finally { await browser.close(); }
  await expected('/assets/does-not-exist.js', 404); await expected('/api/unknown-route', 404);
  const localGroup = await createLocalSystemApp(); const local = await localGroup.createNestApplication();
  assert.equal(collectRoutes(localGroup).some(route => /^\/api\/health(?:\/|$)/i.test(route.path)), false);
  await assertNativeHealthGates(local, 'local', 'local');
  await assertNativeRuntimeStatusAcceptance(local, 'local', 'local');
  completed.push('local-native-runtime-status');
  for (const url of ['/api/health', '/api/health/', '/api/health/live', '/API/HEALTH/LIVE/']) {
    const response = await local.inject({ method: 'GET', url });
    assert.equal(response.statusCode, 200); assert.equal(response.json().state, 'live');
  }
  await local.listen(0, '127.0.0.1');
  try {
    const port = (local.getHttpServer().address() as { port: number }).port;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/local/status`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/system/settings`)).status, 401);
    completed.push(...await assertNativeIdentityListenerAcceptance(local, `http://127.0.0.1:${port}`, token, 'local'));
    completed.push(...await assertNativeNfcPresenceListenerAcceptance(local, `http://127.0.0.1:${port}`, token, nfcPresence, 'local'));
    completed.push('isolated-local-surface');
  } finally { await local.close(); }
  const emergencyGroup = await createRedundantSystemApp(); const emergency = await emergencyGroup.createNestApplication();
  assert.equal(collectRoutes(emergencyGroup).some(route => /^\/api\/health(?:\/|$)/i.test(route.path)), false);
  await assertNativeHealthGates(emergency, 'local', 'emergency');
  await assertNativeRuntimeStatusAcceptance(emergency, 'local', 'emergency');
  completed.push('emergency-native-runtime-status');
  for (const url of ['/api/health', '/api/health/', '/api/health/live', '/API/HEALTH/LIVE/']) {
    const response = await emergency.inject({ method: 'GET', url });
    assert.equal(response.statusCode, 200); assert.equal(response.json().state, 'live');
  }
  await emergency.listen(0, '127.0.0.1');
  try {
    const port = (emergency.getHttpServer().address() as { port: number }).port;
    const rejected = await fetch(`http://127.0.0.1:${port}/api/system/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(rejected.status, 405); completed.push('emergency-write-rejected');
    completed.push(...await assertNativeIdentityListenerAcceptance(emergency, `http://127.0.0.1:${port}`, token, 'emergency'));
    completed.push(...await assertNativeNfcPresenceListenerAcceptance(emergency, `http://127.0.0.1:${port}`, token, nfcPresence, 'emergency'));
  } finally { await emergency.close(); }
  const freePort = () => new Promise<number>(resolvePort => {
    const server = createServer(); server.listen(0, '127.0.0.1', () => { const port = (server.address() as { port: number }).port; server.close(() => resolvePort(port)); });
  });
  if (process.env.BONNI_TEST_ADMIN_DATABASE_URL && process.env.BONNI_RUNTIME_STATE_ROOT) {
    // The test runner supplies isolated state, two seeded targets and an ephemeral HTTP port.
    const { readEmergencyControlConfig, updateEmergencyControlConfig } = await import(
      '../apps/backend/dist/platform/security/control/emergency-backend/emergency-backend-control.service.js');
    const before = await readEmergencyControlConfig();
    const port = await freePort();
    const standby = spawn(process.execPath, [join(root, 'apps/backend/dist/system/server/redundant-server.js')], {
      env: { ...process.env, PORT: String(port), LOCAL_AUTH_BIND: '127.0.0.1', SYSTEM_SLOT_NAME: 'backend-emergency',
        SYSTEM_SLOT_ROLE: 'emergency', SYSTEM_RUNTIME_SOURCE: 'json' }, stdio: 'ignore',
    });
    const endpoint = `http://127.0.0.1:${port}`;
    try {
      let up = false;
      for (let attempt = 0; attempt < 120 && standby.exitCode === null; attempt++) {
        const response = await fetch(endpoint + '/api/health/ready', { signal: AbortSignal.timeout(2500) }).catch(() => null);
        if (response?.ok && (await response.json()).runtime?.slotRole === 'emergency') { up = true; break; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(up, true, 'The isolated reserve must be ready');
      await updateEmergencyControlConfig({ bind: '127.0.0.1', port, enabled: true, autoStart: false });
      const live = JSON.parse(await expected('/api/system/overview', 200, true));
      assert.equal(live.backend.reserve, 'online');
      assert.equal(live.backend.slotRole, 'active');
      const viaReserve = await fetch(endpoint + '/api/system/overview', { headers: { authorization: 'Bearer ' + token } });
      assert.equal(viaReserve.status, 200);
      const alternate = await viaReserve.json();
      assert.equal(alternate.backend.slotRole, 'emergency');
      assert.equal(alternate.backend.slotName, 'backend-emergency');
      assert.equal(alternate.backend.reserve, 'unused');
      assert.notEqual(alternate.backend.pid, live.backend.pid);
      completed.push('control-center-active-and-separate-reserve-process');
    } finally {
      if (standby.exitCode === null) {
        const stopped = new Promise(resolve => standby.once('exit', resolve));
        standby.kill('SIGTERM');
        const timer = setTimeout(() => standby.kill('SIGKILL'), 7000);
        await stopped;
        clearTimeout(timer);
      }
      await updateEmergencyControlConfig(before);
    }
  }
  const loggedOut = await request('/api/auth/logout', 'POST', {}, true); assert.equal(loggedOut.status, 200);
  await expected('/api/auth/me', 401, true); completed.push('session-revocation');
  const { evaluateModuleCompatibility } = await import('../apps/backend/dist/platform/module-manager/compatibility/module-compatibility.service.js');
  assert.equal(evaluateModuleCompatibility({ key: 'app.stueberlapp', metadata: {} }, { coreVersion: CORE_X_VERSION }).ok, false);
  assert.equal(evaluateModuleCompatibility({ key: 'app.stueberlapp', metadata: { coreLine: 'x' } }, { coreVersion: CORE_X_VERSION }).ok, true);
  completed.push('stueberlapp-lines-separated');
  const cliPort = await freePort(); const localPort = await freePort();
  const entryStartedAt = Date.now();
  const entry = spawn(process.execPath, [join(root, 'apps/api/dist/main.js')], { cwd: root,
    env: { ...process.env, BONNI_X_PORT: String(cliPort), LOCAL_AUTH_PORT: String(localPort), SYSTEM_SLOT_ROLE: 'candidate',
      BONNI_UPDATE_INITIAL_CHECK_DELAY_MS: '3600000' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const entryLogs: string[] = []; entry.stdout.on('data', value => entryLogs.push(String(value))); entry.stderr.on('data', value => entryLogs.push(String(value)));
  try {
    await observeStartup('production', 'spawned', entryStartedAt);
    let up = false;
    const probe = async () => {
      const response = await fetch(`http://127.0.0.1:${cliPort}/api/core`, { signal: AbortSignal.timeout(2500) }).catch(() => null);
      if (!response?.ok) return false;
      assert.equal((await response.json()).version, CORE_X_VERSION); return true;
    };
    for (let attempt = 0; attempt < 120; attempt++) {
      if (entry.exitCode !== null) throw new Error('Production entry exited: ' + entryLogs.join('').slice(-2000));
      if (await probe()) { up = true; await observeStartup('production', 'accepted-ready', entryStartedAt); break; }
      await new Promise(resolveWait => setTimeout(resolveWait, 100));
    }
    if (!up) await observeFailedStartup('production', entryStartedAt, entry, probe);
    assert.ok(up, entryLogs.join('').slice(-2000)); completed.push('full-production-entry-start');
  } finally {
    const closed = new Promise<number | null>(accept => entry.once('exit', accept));
    entry.kill('SIGTERM');
    const result = await Promise.race([closed, new Promise<'timeout'>(accept => { const timer = setTimeout(() => accept('timeout'), 10000); timer.unref(); })]);
    if (result === 'timeout') entry.kill('SIGKILL');
    assert.equal(result, 0, entryLogs.join('').slice(-2000));
    completed.push('full-production-entry-shutdown');
  }
  // The actual Candidate listener must expose the same native gates while its
  // ordinary application APIs remain blocked by the existing ingress guard.
  const candidatePort = await freePort(), candidateLocalPort = await freePort();
  const candidateStartedAt = Date.now();
  const candidate = spawn(process.execPath, [join(root, 'apps/api/dist/main.js')], { cwd: root,
    env: { ...process.env, BONNI_X_PORT: String(candidatePort), LOCAL_AUTH_PORT: String(candidateLocalPort),
      SYSTEM_SLOT_ROLE: 'candidate', SYSTEM_UPDATE_PROBE_MODE: 'true', BONNI_UPDATE_INITIAL_CHECK_DELAY_MS: '3600000' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  const candidateLogs: string[] = [];
  candidate.stdout.on('data', value => candidateLogs.push(String(value)));
  candidate.stderr.on('data', value => candidateLogs.push(String(value)));
  try {
    await observeStartup('candidate', 'spawned', candidateStartedAt);
    let up = false;
    const candidateOrigin = `http://127.0.0.1:${candidatePort}`;
    const probe = async () => {
      const response = await fetch(candidateOrigin + '/api/health/update-probe', { signal: AbortSignal.timeout(2500) }).catch(() => null);
      if (response?.ok) {
        const body = runtimeUpdateProbeSchema.parse(await response.json());
        assert.equal(body.probe.enabled, true); assert.equal(body.probe.roleMatches, true);
        assert.equal(body.probe.imageVersionMatches, true); assert.equal(body.probe.modules.counts.error, 0);
        assert.equal(response.headers.get('X-Bonni-Update-Probe'), 'active');
        return true;
      }
      return false;
    };
    for (let attempt = 0; attempt < 120; attempt++) {
      if (candidate.exitCode !== null) throw new Error('Candidate entry exited: ' + candidateLogs.join('').slice(-2000));
      if (await probe()) { up = true; await observeStartup('candidate', 'accepted-ready', candidateStartedAt); break; }
      await new Promise(resolveWait => setTimeout(resolveWait, 100));
    }
    if (!up) await observeFailedStartup('candidate', candidateStartedAt, candidate, probe);
    assert.ok(up, candidateLogs.join('').slice(-2000));
    const blocked = await fetch(candidateOrigin + '/api/core');
    assert.equal(blocked.status, 503); assert.equal((await blocked.json()).error, 'UPDATE_PROBE_MODE');
    const foreign = await fetch(candidateOrigin + '/api/health/update-probe', { headers: { origin: 'https://foreign.invalid' } });
    assert.equal(foreign.status, 403); assert.equal((await foreign.json()).code, 'BROWSER_ORIGIN_FORBIDDEN');
    completed.push('native-candidate-promotion-gate-and-ingress');
  } finally {
    const closed = new Promise<number | null>(accept => candidate.once('exit', accept));
    candidate.kill('SIGTERM');
    const result = await Promise.race([closed, new Promise<'timeout'>(accept => { const timer = setTimeout(() => accept('timeout'), 10000); timer.unref(); })]);
    if (result === 'timeout') candidate.kill('SIGKILL');
    assert.equal(result, 0, candidateLogs.join('').slice(-2000));
  }
  const result = { nativeRoutes: group.locals.nativeRouteCount, nativeControllers: group.locals.nativeControllerCount, nativeModules: group.locals.nativeModuleCount, completed };
  await writeFile(join(root, 'docs/verification/full-core-http-result.json'), JSON.stringify(result, null, 2) + '\n');
} finally {
  await app.close(); await database.disconnectPrismaClients();
}
