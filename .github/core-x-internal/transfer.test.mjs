import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Transfer } from './transfer.mjs';

const repo = '/repos/Bonni-Community/Bonni-Core';
const uuid = randomUUID();
const payload = Buffer.alloc(1024 ** 2 + 5, 42);
const digest = 'sha256:' + createHash('sha256').update(payload).digest('hex');
const item = { name: 'image.tar.gz', size: payload.length, digest, state: 'uploaded', id: 8 };
const json = value => Response.json(value);
const noContent = () => new Response(null, { status: 204 });

function fixture() {
  const state = {
    count: 0, content: payload, uploaded: item,
    redirect: 'https://release-assets.githubusercontent.com/p?synthetic=signed',
    draft: { id: 10, published_at: null, immutable: false, assets: [] },
  };
  const http = async (target, options) => {
    state.count++;
    const url = new URL(target);
    const headers = new Headers(options.headers);
    assert.equal(options.redirect, 'manual');
    if (url.hostname === 'release-assets.githubusercontent.com') {
      state.storageHeaders = headers;
      return new Response(state.content);
    }
    assert.equal(headers.get('Authorization'), 'Bearer mock-token');
    if (url.hostname === 'uploads.github.com') {
      assert.equal(url.pathname, repo + '/releases/10/assets');
      assert.equal(url.searchParams.get('name'), item.name);
      assert.equal(headers.get('Content-Length'), String(payload.length));
      const read = [];
      for await (const chunk of options.body) read.push(chunk);
      assert.deepEqual(Buffer.concat(read), payload);
      state.draft.assets.push(state.uploaded);
      return json(state.uploaded);
    }
    assert.equal(url.hostname, 'api.github.com');
    assert.ok(url.pathname.startsWith(repo + '/'));
    if (url.pathname === repo + '/releases' && options.method === 'POST') {
      Object.assign(state.draft, JSON.parse(options.body));
      return json(state.draft);
    }
    if (url.pathname === repo + '/releases/10') {
      if (options.method === 'DELETE') {
        state.deleted = true;
        return noContent();
      }
      return json(state.draft);
    }
    if (url.pathname === repo + '/releases/assets/8') {
      return state.redirect ? Response.redirect(state.redirect, 302) : new Response(state.content);
    }
    throw new Error('unexpected mock call');
  };
  return { client: new Transfer(Buffer.from('mock-token'), http), state, http };
}

test('one unpublished draft per build, no credentials on storage redirect, no overwrite or second delete', async () => {
  const { client, state } = fixture();
  const id = await client.create(uuid);
  assert.equal(state.draft.draft, true);
  assert.equal(state.draft.tag_name, 'bonni-x-intern-' + uuid);
  assert.equal(await client.find(id, uuid, item.name), null);
  assert.deepEqual(await client.upload(id, uuid, item.name, payload), item);
  await assert.rejects(client.upload(id, uuid, item.name, payload), /DUPLICATE/);
  assert.deepEqual(await client.download(String(id), uuid, item.name, item.size), payload);
  assert.equal(state.storageHeaders.has('Authorization'), false);
  assert.equal(state.storageHeaders.has('X-GitHub-Api-Version'), false);
  await client.clean(id, uuid);
  assert.equal(state.deleted, true);
  await assert.rejects(client.clean(id, uuid), /NOT_OWNED/);
});

test('do not touch a different, published, renamed, immutable or repurposed release', async () => {
  for (const change of [{ id: 21 }, { draft: false }, { published_at: '2026-01-01' }, { immutable: true },
    { tag_name: 'v0.1.23' }, { body: 'replaced' }, { name: 'v0.1.22' }, { assets: [{ name: 'archive.tar' }] }]) {
    const { client, state, http } = fixture();
    const id = await client.create(uuid);
    const another = new Transfer('mock-token', http);
    await assert.rejects(another.clean(id, uuid), /NOT_OWNED/);
    await assert.rejects(client.clean(id, randomUUID()), /NOT_OWNED/);
    Object.assign(state.draft, change);
    await assert.rejects(client.upload(id, uuid, item.name, payload), /UNSAFE/);
    await assert.rejects(client.clean(id, uuid), /UNSAFE/);
    assert.equal(state.deleted, undefined);
  }
});

test('reject incomplete, oversized, substituted or unverified assets', async () => {
  const { client, state } = fixture();
  const id = await client.create(uuid);
  state.uploaded = { ...item, digest: 'sha256:' + '0'.repeat(64) };
  await assert.rejects(client.upload(id, uuid, item.name, payload), /UPLOAD_MISMATCH/);
  state.draft.assets = [{ ...item, state: 'starter', digest: null }];
  assert.equal(await client.find(id, uuid, item.name), null);
  state.draft.assets = [{ ...item, digest: null }];
  await assert.rejects(client.find(id, uuid, item.name), /BAD_ASSET/);
  state.draft.assets = [item];
  await assert.rejects(client.download(id, uuid, item.name, 50), /TOO_LARGE/);
  state.redirect = null;
  assert.deepEqual(await client.download(id, uuid, item.name), payload);
  for (const content of [Buffer.alloc(payload.length), payload.subarray(1), Buffer.alloc(payload.length + 1)]) {
    state.content = content;
    await assert.rejects(client.download(id, uuid, item.name), /DOWNLOAD_MISMATCH|BINARY_INVALID/);
  }
  for (const redirect of ['http://release-assets.githubusercontent.com/p', 'https://example.org/p']) {
    state.redirect = redirect;
    await assert.rejects(client.download(id, uuid, item.name), /BAD_REDIRECT/);
  }
  assert.equal(state.storageHeaders, undefined);
});

test('JSON API stays inside Bonni-Core and redacts failed requests', async () => {
  const mock = new Transfer('mock-token', async (url, options) => {
    if (url.endsWith('dispatches')) return noContent();
    if (url.includes('/contents/')) return json({ content: 'eA==' });
    if (url.endsWith('fail')) throw Error('mock-token');
    return new Response('mock-token', { status: 403 });
  });
  assert.deepEqual(await mock.api('/contents/.github/workflows/test.yml?ref=main'), { content: 'eA==' });
  assert.equal(await mock.api('/actions/workflows/test.yml/dispatches', { method: 'POST', json: { ref: 'main' } }), null);
  await assert.rejects(mock.api('/../elsewhere'), /API_PATH/);
  await assert.rejects(mock.api('//example.org'), /API_PATH/);
  await assert.rejects(mock.api('/fail'), e => e.message === 'TRANSFER_NETWORK' && !e.cause);
  await assert.rejects(mock.api('/forbidden'), e => e.status === 403 && !e.message.includes('mock-token'));
});
