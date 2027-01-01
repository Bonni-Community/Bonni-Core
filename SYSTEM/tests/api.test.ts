import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http, { getTransportRequestId } from '@bonni/core-http';
import { createBrowserOriginGuard, browserCors } from '../apps/backend/dist/core/http/browser-origin.js';
import { AuthAttemptBuckets, createAuthIpGuard, createAuthSubjectGuard, boundedAuthJson } from '../apps/backend/dist/core/http/auth-ingress.js';

async function running(group: ReturnType<typeof http>, work: (origin: string, app: any) => Promise<void>) {
  const app = await group.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  try { await work(origin, app); } finally { await app.close(); }
}

test('native Nest method routes use Fastify and preserve HTTP 200 on existing POST handlers', async () => {
  const group = http(); group.use(http.json()); group.post('/items/:id', (req, res) => {
    res.setHeader('X-Test-Transport-Request-Id', getTransportRequestId(req)!);
    res.json({ id: req.params.id, body: req.body });
  });
  await running(group, async (origin, app) => {
    assert.equal(app.getHttpAdapter().getType(), 'fastify');
    assert.equal(group.locals.nativeRouteCount, 1);
    const response = await fetch(origin + '/items/42', { method: 'POST', headers: { 'content-type': 'application/json', 'request-id': 'caller-controlled', 'x-request-id': 'legacy-caller-controlled' }, body: '{"name":"test"}' });
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), { id: '42', body: { name: 'test' } });
    assert.match(response.headers.get('request-id') || '', /^[a-f0-9-]{36}$/);
    assert.equal(response.headers.get('x-request-id'), response.headers.get('request-id'));
    assert.equal(response.headers.get('x-test-transport-request-id'), response.headers.get('request-id'));
    assert.notEqual(response.headers.get('request-id'), 'caller-controlled');
    assert.notEqual(response.headers.get('x-request-id'), 'legacy-caller-controlled');
  });
});

test('nested groups preserve verified asynchronous request context and explicit parameter inheritance', async () => {
  const context = new AsyncLocalStorage<string>(); const group = http(); const child = http.Router({ mergeParams: true });
  group.use((_req, _res, next) => context.run('verified', next));
  child.get('/:id', async (req, res) => { await Promise.resolve(); res.json({ context: context.getStore(), params: req.params }); });
  group.use('/members/:memberId', child);
  await running(group, async origin => {
    const response = await fetch(origin + '/members/member-one/code-one');
    assert.deepEqual(await response.json(), { context: 'verified', params: { memberId: 'member-one', id: 'code-one' } });
  });
});

test('guards on root mounts execute before the bounded parser and stop the handler', async () => {
  let parsed = false; const group = http(); group.use((_req, res) => res.status(401).json({ code: 'UNAUTHENTICATED' }));
  group.use((_req, _res, next) => { parsed = true; next(); }); group.use(http.json()); group.post('/private', (_req, res) => res.json({ secret: true }));
  await running(group, async origin => { assert.equal((await fetch(origin + '/private', { method: 'POST', body: 'invalid' })).status, 401); assert.equal(parsed, false); });
});

test('dynamically registered middleware arrays preserve order and authorization', async () => {
  const group = http(); const calls: string[] = [];
  Reflect.apply(group.use, group, ['/private', [
    (_req: unknown, _res: unknown, next: () => void) => { calls.push('guard'); next(); },
    (_req: unknown, res: { status(code: number): { json(value: unknown): void } }) => { calls.push('deny'); res.status(403).json({ denied:true }); },
  ]]);
  group.get('/private', (_req,res) => { calls.push('handler'); res.json({ secret:true }); });
  await running(group, async origin => { assert.equal((await fetch(origin+'/private')).status,403); });
  assert.deepEqual(calls,['guard','deny']);
});

test('original origin guard rejects foreign websites and exposes only approved origins to CORS', async () => {
  const group = http(); group.use(createBrowserOriginGuard('')); group.use(browserCors); group.get('/safe', (_req, res) => res.json({ ok: true }));
  await running(group, async origin => {
    assert.equal((await fetch(origin + '/safe', { headers: { origin: 'https://unrelated.invalid' } })).status, 403);
    const same = await fetch(origin + '/safe', { headers: { origin } }); assert.equal(same.status, 200);
    assert.equal(same.headers.get('access-control-allow-origin'), origin); assert.equal(same.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('bounded JSON rejects chunked excess, malformed JSON, compressed JSON and prototype pollution', async () => {
  const group = http(); group.use(http.json({ limit: '1kb', inflate: false })); group.post('/bounded', (req, res) => res.json(req.body));
  await running(group, async origin => {
    const cases = [
      { body: '{"x":', status: 400, headers: {} },
      { body: '{"__proto__":{"admin":true}}', status: 400, headers: {} },
      { body: '{}', status: 415, headers: { 'content-encoding': 'gzip' } },
    ];
    for (const entry of cases) assert.equal((await fetch(origin + '/bounded', { method: 'POST', headers: { 'content-type': 'application/json', ...entry.headers }, body: entry.body })).status, entry.status);
    const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"data":"' + 'x'.repeat(2048) + '"}')); controller.close(); } });
    const response = await fetch(origin + '/bounded', { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as any);
    assert.equal(response.status, 413);
  });
});

test('raw binary uploads are preserved and do not pass through the JSON parser', async () => {
  const group = http(); group.use(http.json()); group.post('/binary', http.raw({ type: 'image/png', limit: '1kb' }), (req, res) => res.type('image/png').send(req.body));
  await running(group, async origin => {
    const bytes = new Uint8Array([0, 255, 13, 10, 128]); const response = await fetch(origin + '/binary', { method: 'POST', headers: { 'content-type': 'image/png' }, body: bytes });
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  });
});

test('original authentication rate limits run on native requests before credential work', async () => {
  let reached = 0; const buckets = new AuthAttemptBuckets(); const group = http();
  group.use(createAuthIpGuard(buckets)); group.use(boundedAuthJson); group.use(createAuthSubjectGuard(buckets));
  group.post('/api/auth/login', (_req, res) => { reached++; res.status(401).json({ code: 'BAD_LOGIN' }); });
  await running(group, async origin => {
    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"login":"same","password":"synthetic"}' })).status, 401);
    const blocked = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.99' }, body: '{"login":"same","password":"synthetic"}' });
    assert.equal(blocked.status, 429); assert.ok(blocked.headers.get('retry-after')); assert.equal(reached, 5);
  });
});

test('native static files reject traversal and escaping symbolic links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'core-x-static-')); const outside = await mkdtemp(join(tmpdir(), 'core-x-outside-'));
  try {
    await writeFile(join(root, 'index.html'), 'safe-file'); await writeFile(join(outside, 'secret.txt'), 'private');
    await symlink(join(outside, 'secret.txt'), join(root, 'escape.txt')); const group = http(); group.use(http.static(root));
    await running(group, async origin => {
      assert.equal(await (await fetch(origin + '/')).text(), 'safe-file');
      assert.equal((await fetch(origin + '/escape.txt')).status, 404);
      assert.equal((await fetch(origin + '/%2e%2e%2fsecret.txt')).status, 404);
    });
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('protected cookies keep HttpOnly, SameSite Strict and independent paths', async () => {
  const group = http(); group.get('/cookies', (_req, res) => { res.cookie('device', 'synthetic', { httpOnly: true, sameSite: 'strict', secure: true, path: '/api/auth' }); res.cookie('other', 'value', { path: '/api/identity/auth' }); res.json({ ok: true }); });
  await running(group, async origin => {
    const response = await fetch(origin + '/cookies'); const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 2); assert.match(cookies[0]!, /HttpOnly/); assert.match(cookies[0]!, /SameSite=Strict/); assert.match(cookies[0]!, /Secure/);
  });
});
