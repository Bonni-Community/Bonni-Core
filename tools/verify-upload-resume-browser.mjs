import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'docs/verification/archive-dev57/upload-queue');
await mkdir(output, { recursive: true });
const require = createRequire(path.join(root, 'package.json'));
const { build } = require('esbuild');
const { chromium } = require('playwright-core');
const bundledChromium = require('@sparticuz/chromium').default;
const { createDocumentArchiveService } = await import('../apps/backend/dist/system/routes/explorer/document-archive/document-archive.service.js');
const base = '/api/system/explorer/workspace';
const files = new Map(), receipts = new Map(), calls = [];
let loseFirstConfirmation = true;
const permissions = { list: true, read: true, copy: true, write: true, manage: true };
const folder = owner => ({ id: 'folder-' + owner, name: 'Meine Dateien', kind: 'PERSONAL', shared: false, readOnly: false, permissions });
const service = createDocumentArchiveService({
  memberships: { async list(owner) { return [...files.values()].filter(file => file.owner === owner).map(file => file.id); }, registration() { throw new Error('No real storage in browser fixture'); } },
  port: {
    async workspace(accountId) { return { accountId }; },
    async sources(owner, ids) { return [...files.values()].filter(file => file.owner === owner && ids.includes(file.id)).map(file => ({ id: file.id, folderId: file.folderId })); },
    async folder(owner, id) { assert.equal(id, folder(owner).id); return folder(owner); },
    async files(owner, id, ids) { return [...files.values()].filter(file => file.owner === owner && file.folderId === id && ids.includes(file.id)); },
  },
});
const harness = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import Page from './src/system/desktop/pages/MemberFileStoragePage.jsx';
import {createDocumentArchiveUploadQueue} from './src/system/desktop/api/documentArchiveUploadQueue.js';
import {clearClientAuthStorage} from './src/system/auth/clientAuthStorage.js';
const owner=new URLSearchParams(location.search).get('owner')||'a';
const scope='resume-browser-'+owner;
window.queueCount=async()=> (await createDocumentArchiveUploadQueue(scope).list()).length;
window.clearUploadAuth=()=>clearClientAuthStorage();
createRoot(document.getElementById('root')).render(<Page token={'token-'+owner} ownerKey={scope} user={{accountId:owner}} shell={{}} windowed initialLocation={{documentArchive:true}} desktopPreferences={{showFolderTree:true,viewMode:'tiles'}}/>);
`;
await build({ stdin: { contents: harness, sourcefile: 'upload-resume.jsx', loader: 'jsx', resolveDir: path.join(root, 'apps/frontend') },
  outfile: path.join(output, 'app.js'), bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic', define: { 'import.meta.env': '{}' },
  loader: { '.jpg': 'file', '.png': 'file', '.svg': 'file' }, plugins: [{ name: 'isolated-browser-api', setup(builder) {
    builder.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: 'fixture-api', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
      export class ApiError extends Error {}
      export const normalizeBrowserApiUrl=value=>value;
      export async function apiRequest(route, options={}) {
        const response=await fetch(route,{method:options.method||'GET',headers:{...(options.token?{Authorization:'Bearer '+options.token}:{}),...options.headers},body:options.body,signal:options.signal,cache:'no-store'});
        const value=await response.json();
        if(!response.ok)throw Object.assign(new ApiError('Synthetic API failure'),{status:response.status,code:value.error?.code});
        return value;
      }
      export const apiFetch=apiRequest;
    ` }));
  } }], logLevel: 'warning' });
const css = (await readdir(path.join(root, 'apps/frontend/dist/assets'))).find(name => /^index-.*\.css$/u.test(name));
await writeFile(path.join(output, 'base.css'), await readFile(path.join(root, 'apps/frontend/dist/assets', css)));
await writeFile(path.join(output, 'index.html'), '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DEV56 Uploadprüfung</title><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/app.css"><style>body{margin:0;background:#111;color:#eee}#root{min-height:100vh}</style><div id="root"></div><script type="module" src="/app.js"></script></html>');
const staticFiles = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/app.css', 'app.css'], ['/base.css', 'base.css']]);
const send = (res, value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture');
    if (staticFiles.has(url.pathname)) { const name = staticFiles.get(url.pathname); res.setHeader('content-type', name.endsWith('html') ? 'text/html' : name.endsWith('css') ? 'text/css' : 'text/javascript'); res.end(await readFile(path.join(output, name))); return; }
    const owner = req.headers.authorization === 'Bearer token-a' ? 'a' : req.headers.authorization === 'Bearer token-b' ? 'b' : null;
    if (!owner) return send(res, { error: { code: 'UNAUTHENTICATED' } }, 401);
    calls.push({ owner, method: req.method, route: url.pathname, uploadId: req.headers['x-archive-upload-id'] });
    if (url.pathname === base) return send(res, { accountId: owner, roots: [folder(owner)], shared: [] });
    if (url.pathname === base + '/document-archive' && req.method === 'GET') return send(res, await service.list(owner, url.searchParams.get('path') || ''));
    if (url.pathname.startsWith(base + '/document-archive/uploads/') && req.method === 'GET') {
      const uploadId = url.pathname.split('/').at(-1), file = receipts.get(owner + ':' + uploadId);
      return send(res, file ? { ok: true, uploadId, uploaded: true, documentArchive: true, documentArchivePath: file.originalName.endsWith('.jpg') ? 'images' : 'documents', file } : { ok: true, uploadId, uploaded: false });
    }
    if (url.pathname === base + '/document-archive/files' && req.method === 'POST') {
      const uploadId = req.headers['x-archive-upload-id']; assert.match(uploadId || '', /^[0-9a-f-]{36}$/u);
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks), originalName = decodeURIComponent(req.headers['x-archive-original-name']);
      assert.equal(body.toString(), originalName === 'Bericht.pdf' ? 'Synthetic document A' : 'Synthetic image B');
      assert.ok(!receipts.has(owner + ':' + uploadId), 'browser must reconcile stored jobs instead of resending their bytes');
      const file = { id: randomUUID(), owner, type: 'file', sourceFileId: null, folderId: folder(owner).id,
        originalName, displayName: decodeURIComponent(req.headers['x-archive-display-name']), downloadName: originalName,
        mimeType: decodeURIComponent(req.headers['x-archive-content-type']), sizeBytes: body.length,
        createdAt: '2026-12-19T10:00:00.000Z', folder: folder(owner) };
      files.set(file.id, file); receipts.set(owner + ':' + uploadId, file);
      // Commit with no parseable acknowledgement. Ending the HTTP response
      // avoids a browser transport retry obscuring the application's retry.
      if (loseFirstConfirmation) { loseFirstConfirmation = false; res.writeHead(201, { 'content-type': 'application/json' }); res.end(''); return; }
      return send(res, { ok: true, documentArchive: true, documentArchivePath: 'images', file }, 201);
    }
    if (url.pathname.startsWith(base + '/') && url.pathname.endsWith('connections')) return send(res, { connections: [], capabilities: { available: false } });
    return send(res, { error: { code: 'UNAPPROVED_FIXTURE_ROUTE' } }, 404);
  } catch (error) { send(res, { error: { code: 'FIXTURE_FAILED', message: error.message } }, 500); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ executablePath: await bundledChromium.executablePath(), headless: true, args: bundledChromium.args });
const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true });
page.setDefaultTimeout(15000);
const report = { source: 'Actual React components and real IndexedDB in touch Chromium; synthetic HTTP storage with one deliberately lost confirmation', checks: [], pageErrors: [], physicalSafariTest: false };
page.on('pageerror', error => report.pageErrors.push(error.message));
async function queueCount(count) { await page.waitForFunction(async expected => (await window.queueCount()) === expected, count); }
async function resume() {
  await page.getByRole('button', { name: 'Fortsetzen', exact: true }).click();
  const submit = page.getByRole('button', { name: /Dateien? hochladen$/u });
  if (await submit.count() && await submit.first().isVisible()) await submit.first().click();
}
try {
  await page.goto(origin);
  await page.getByText('Deine Dokumentenablage ist noch leer.', { exact: true }).waitFor();
  await page.locator('input[type=file]').setInputFiles([
    { name: 'Bericht.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Synthetic document A') },
    { name: 'Urlaubsfoto.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('Synthetic image B') },
  ]);
  await queueCount(2);
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  await page.reload();
  await page.getByRole('button', { name: 'Fortsetzen', exact: true }).waitFor();
  await queueCount(2);
  assert.equal(calls.filter(call => call.method === 'POST').length, 0, 'restoring files never starts uploads without user action');
  report.checks.push('Both actual file bodies survive page reload; explicit resume is required');
  await resume();
  await page.waitForFunction(() => document.querySelector('[role=alert]') || document.body.textContent.includes('konnte nicht'));
  assert.equal(files.size, 1, 'first file committed although response was lost');
  await queueCount(2);
  await page.goto(origin + '/?owner=b');
  await page.getByText('Deine Dokumentenablage ist noch leer.', { exact: true }).waitFor();
  await queueCount(0);
  assert.equal(await page.getByRole('button', { name: 'Fortsetzen', exact: true }).count(), 0);
  report.checks.push('Another account cannot see or resume the first account queue');
  await page.goto(origin);
  await page.getByRole('button', { name: 'Fortsetzen', exact: true }).waitFor();
  await resume();
  await queueCount(0);
  await page.getByRole('button', { name: 'Bilder öffnen', exact: true }).waitFor();
  assert.equal(files.size, 2);
  assert.equal(calls.filter(call => call.method === 'POST').length, 2, 'the committed file is not sent again after losing its confirmation');
  assert.equal(calls.filter(call => call.owner === 'b' && call.method === 'POST').length, 0);
  report.checks.push('After response loss and reload, status skips the committed file and sends only the missing file');
  await page.locator('input[type=file]').setInputFiles({ name: 'Abbrechen.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not sent') });
  await queueCount(1);
  await page.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await queueCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Dokumente öffnen', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Fortsetzen', exact: true }).count(), 0);
  await page.locator('input[type=file]').setInputFiles({ name: 'Abmelden.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not sent') });
  await queueCount(1);
  await page.evaluate(() => window.clearUploadAuth());
  await page.reload();
  await queueCount(0);
  report.checks.push('Cancel and shared logout cleanup remove retained file bodies; reload does not restore discarded jobs');
  assert.deepEqual(report.pageErrors, []);
  report.calls = calls; report.ok = true;
} catch (error) { report.error = error.stack; report.buttons = await page.getByRole('button').allTextContents(); process.exitCode = 1; }
finally { await writeFile(path.join(output, 'resume-result.json'), JSON.stringify(report, null, 2)); await browser.close(); await new Promise(resolve => server.close(resolve)); }
console.log(JSON.stringify(report, null, 2));
