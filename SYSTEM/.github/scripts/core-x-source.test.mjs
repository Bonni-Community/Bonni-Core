import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {fileURLToPath} from 'node:url';
import {readCorePublicationVersion} from './core-publication-plan.mjs';
const VERSION=await readCorePublicationVersion(fileURLToPath(new URL('../../',import.meta.url)));
import test from 'node:test';
import { findOwnedDraftRelease } from './core-x-source.mjs';

const marker = '<!-- bonni-core-x-verified-source-draft/v1 -->';
const owned = { id: 88, draft: true, tag_name: 'v'+VERSION, body: marker };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('authenticated listing rejects ambiguous, foreign and published release targets', async () => {
  for (const releases of [[owned, { ...owned, id: 89 }], [{ ...owned, draft: false }],
    [{ ...owned, body: 'another release workflow' }]]) {
    await assert.rejects(findOwnedDraftRelease(async () => releases));
  }
  assert.equal(await findOwnedDraftRelease(async () => []), null);
});

test('retry finds an existing draft on page two and never creates another release or reuploads matching assets', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bonni-source-draft-retry-'));
  const cwd = process.cwd();
  const environment = { ...process.env };
  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    process.chdir(cwd);
    process.env = environment;
    await rm(directory, { recursive: true, force: true });
  });
  process.chdir(directory);
  const { draftRelease } = await import('./core-x-source.mjs?retry-fixture');
  Object.assign(process.env, { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'Bonni-Community/Bonni-Core',
    GITHUB_REF: 'refs/heads/x', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '2', GH_TOKEN: 'synthetic-ci-token' });
  delete process.env.GITHUB_STEP_SUMMARY;
  const archiveName = `Bonni-Core-v${VERSION}-Quellcode.zip`;
  const receiptName = `Bonni-Core-v${VERSION}-CI-Pruefung.json`;
  const archive = Buffer.from('synthetic source archive bytes');
  const receipt = Buffer.from(JSON.stringify({ schema: 'bonni.core-ci-source-verification/v1',
    version: VERSION, repository: 'Bonni-Community/Bonni-Core', commit: process.env.GITHUB_SHA,
    runId: '123', runAttempt: '2', runtimeSigned: false, productionDeployed: false,
    archiveSha256: sha256(archive), checks: ['source-metadata-and-reference', 'locked-dependencies',
      'full-workspace-build', 'workspace-and-test-types', 'unit-frontend-and-mirror',
      'http-and-disposable-postgresql', 'source-inventory', 'active-source-type-coverage']
      .map(name => ({ name, result: 'passed' })) }));
  const sums = Buffer.from(`${sha256(archive)}  ${archiveName}\n${sha256(receipt)}  ${receiptName}\n`);
  const files = new Map([[archiveName, archive], [receiptName, receipt], ['SHA256SUMS.txt', sums]]);
  await mkdir('ci-output/release', { recursive: true });
  let release = { ...owned, target_commitish: process.env.GITHUB_SHA,
    html_url: 'https://github.com/Bonni-Community/Bonni-Core/releases/tag/untagged-synthetic',
    assets: [...files].map(([name, bytes], index) => ({ id: index + 1, name,
      state: 'uploaded', size: bytes.length, digest: 'sha256:' + sha256(bytes) })) };
  for (const [name, bytes] of files) await writeFile(join('ci-output/release', name), bytes);
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url), method = options.method ?? 'GET';
    calls.push({ path: parsed.pathname + parsed.search, method });
    assert.equal(parsed.origin, 'https://api.github.com');
    assert.equal(options.headers.authorization, 'Bearer synthetic-ci-token');
    const response = (status, value) => new Response(JSON.stringify(value), { status });
    if (parsed.pathname.endsWith('/git/ref/heads/x')) return response(200, { object: { sha: process.env.GITHUB_SHA } });
    if (parsed.pathname.endsWith('/git/ref/tags/v'+VERSION)) return response(404, {});
    if (parsed.pathname.endsWith('/releases') && parsed.searchParams.get('page') === '1') {
      return response(200, Array.from({ length: 100 }, (_, index) => ({ id: index + 200,
        tag_name: 'historical-' + index, draft: false })));
    }
    if (parsed.pathname.endsWith('/releases') && parsed.searchParams.get('page') === '2') return response(200, [release]);
    if (parsed.pathname.endsWith('/releases/88') && method === 'PATCH') {
      release = { ...release, ...JSON.parse(options.body) };
      return response(200, release);
    }
    if (parsed.pathname.endsWith('/releases/88') && method === 'GET') return response(200, release);
    throw new Error('Unexpected mocked request: ' + method + ' ' + parsed.pathname);
  };
  await draftRelease();
  await draftRelease();
  assert.equal(calls.filter(call => call.method === 'POST' || call.method === 'DELETE').length, 0);
  assert.equal(calls.filter(call => call.method === 'PATCH').length, 2);
  assert.equal(calls.filter(call => call.path.endsWith('per_page=100&page=2')).length, 2);
  assert.equal(calls.filter(call => call.path.includes('/releases/tags/')).length, 0);
});
