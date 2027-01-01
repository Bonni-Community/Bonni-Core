import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';

const [origin, passwordFile, recordFile, mode = 'create'] = process.argv.slice(2);
assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/u);
assert.ok(['create', 'resume'].includes(mode));
const password = (await fs.readFile(passwordFile, 'utf8')).replace(/\r?\n$/u, '');
async function request(path, status, token, body, extraHeaders = {}) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, status, path);
  return response;
}
const metadata = await (await request('/api/core', 200)).json();
const expectedVersion = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;
assert.equal(metadata.version, expectedVersion);
assert.equal(metadata.branch, 'x'); assert.equal(metadata.framework, 'NestJS'); assert.equal(metadata.httpAdapter, 'Fastify');
const health = await (await request('/api/health/ready', 200)).json();
assert.equal(health.state, 'ready'); assert.equal(health.database.ready, true);
await request('/api/system/settings', 401);
const session = await (await request('/api/auth/login', 200, undefined, { login: 'admin', password })).json();
assert.equal(typeof session.accessToken, 'string');
const me = await (await request('/api/auth/me', 200, session.accessToken)).json();
assert.equal(me.user?.loginName ?? me.account?.loginName ?? me.loginName, 'admin');
const html = await (await request('/', 200)).text(); assert.ok(html.includes('<div id="root"></div>'));
if (mode === 'create') {
  const displayName = `Synthetic install smoke ${crypto.randomUUID()}`;
  const created = await (await request('/api/system/user/identities', 200, session.accessToken, { displayName }, { 'idempotency-key': crypto.randomUUID() })).json();
  assert.ok(created.identityId);
  await fs.writeFile(recordFile, JSON.stringify({ identityId: created.identityId, displayName }) + '\n', { mode: 0o600 });
} else {
  const saved = JSON.parse(await fs.readFile(recordFile, 'utf8'));
  const identities = await (await request('/api/system/user/identities', 200, session.accessToken)).json();
  assert.ok(JSON.stringify(identities).includes(saved.identityId), 'Stored identity must survive the container restart');
}
console.log(`Core signed-container ${mode}: metadata, database, authorization, real login and frontend passed.`);
