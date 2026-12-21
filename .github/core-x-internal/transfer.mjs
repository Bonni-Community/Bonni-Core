import { createHash } from 'node:crypto';

const REPO = '/repos/Bonni-Community/Bonni-Core';
const API = 'https://api.github.com' + REPO;
const UPLOAD = 'https://uploads.github.com' + REPO;
const ASSETS = new Set(['source.zip', 'modules.zip', 'request.json', 'signature.json', 'image.tar.gz', 'result.json']);
const BINARY_LIMIT = 2 ** 31 - 1;
const JSON_LIMIT = 8 * 1024 ** 2;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function fail(code, status) {
  throw Object.assign(new Error(code), { code, status });
}
function releaseId(value) {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value <= 0) fail('TRANSFER_ID_INVALID');
  return value;
}
function draftFields(uuid) {
  if (typeof uuid !== 'string' || !UUID.test(uuid)) fail('TRANSFER_UUID_INVALID');
  return {
    tag_name: 'bonni-x-intern-' + uuid,
    name: 'Bonni Core x · interne Bauübergabe ' + uuid,
    body: '<!-- bonni-core-x-transfer/v1 ' + uuid + ' -->\nTemporäre Bauübergabe. Nicht veröffentlichen.',
    draft: true,
  };
}
function assertDraft(draft, id, uuid) {
  if (draft?.id !== releaseId(id) || draft.published_at !== null || draft.immutable === true ||
      Object.entries(draftFields(uuid)).some(([key, value]) => draft[key] !== value)) {
    fail('TRANSFER_UNSAFE_DRAFT');
  }
  return draft;
}
function assertAsset(asset, name) {
  if (!ASSETS.has(name) || asset?.name !== name || asset.state !== 'uploaded' ||
      !Number.isSafeInteger(asset.id) || asset.id < 1 || !Number.isSafeInteger(asset.size) ||
      asset.size < 1 || asset.size > BINARY_LIMIT || typeof asset.digest !== 'string' ||
      !DIGEST.test(asset.digest)) fail('TRANSFER_BAD_ASSET');
  return asset;
}
async function* uploadChunks(bytes) {
  const step = 1024 * 1024;
  for (let at = 0; at < bytes.length; at += step) yield bytes.subarray(at, at + step);
}
async function jsonResponse(response) {
  if (response.status === 204) return null;
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > JSON_LIMIT) fail('TRANSFER_RESPONSE_LIMIT');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  } catch { fail('TRANSFER_JSON_INVALID'); }
}
function assetLocation(location) {
  let url;
  try { url = new URL(location); } catch { fail('TRANSFER_BAD_REDIRECT'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['release-assets.githubusercontent.com', 'objects.githubusercontent.com',
        'github-releases.githubusercontent.com'].includes(url.hostname)) fail('TRANSFER_BAD_REDIRECT');
  return url.href;
}

export class Transfer {
  #token;
  #fetch;
  #created = new Map();

  constructor(token, fetchImpl = fetch) {
    if (Buffer.isBuffer(token)) token = token.toString('utf8');
    if (typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token)) fail('TRANSFER_BAD_CREDENTIAL');
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  async #request(url, { method = 'GET', body, binary = false, upload = false, anonymous = false } = {}) {
    const headers = { 'User-Agent': 'Bonni-Core-x/1', Accept: binary ? 'application/octet-stream' : 'application/vnd.github+json' };
    if (!anonymous) {
      headers.Authorization = 'Bearer ' + this.#token;
      headers['X-GitHub-Api-Version'] = '2022-11-28';
    }
    if (body !== undefined) headers['Content-Type'] = upload ? 'application/octet-stream' : 'application/json';
    if (upload) headers['Content-Length'] = String(body.length);
    let response;
    try {
      response = await this.#fetch(url, {
        method, headers, redirect: 'manual',
        signal: AbortSignal.timeout(upload || binary ? 20 * 60_000 : 60_000),
        ...(upload ? { body: uploadChunks(body), duplex: 'half' } : { body }),
      });
    } catch { fail('TRANSFER_NETWORK'); }
    // All authenticated calls use fixed GitHub origins. Only the binary GET
    // may redirect, and its signed storage URL receives no Authorization.
    if (binary && !anonymous && response.status === 302) {
      await response.body?.cancel().catch(() => {});
      return this.#request(assetLocation(response.headers.get('location')), { binary: true, anonymous: true });
    }
    if (binary ? response.status !== 200 : !response.ok) {
      await response.body?.cancel().catch(() => {});
      fail('TRANSFER_HTTP_' + response.status, response.status);
    }
    return response;
  }

  async api(path, { method = 'GET', json } = {}) {
    if (typeof path !== 'string' || !/^\/(?!\/)/.test(path) || /[\\#\s]/.test(path) ||
        !new URL(API + path).pathname.startsWith(REPO + '/') || !['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
      fail('TRANSFER_API_PATH');
    }
    const response = await this.#request(API + path, { method, body: JSON.stringify(json) });
    return jsonResponse(response);
  }

  async create(uuid) {
    const draft = await this.api('/releases', { method: 'POST', json: { ...draftFields(uuid), target_commitish: 'main' } });
    assertDraft(draft, draft?.id, uuid);
    this.#created.set(draft.id, uuid);
    return draft.id;
  }

  async check(id, uuid) {
    const draft = await this.api('/releases/' + releaseId(id));
    return assertDraft(draft, id, uuid);
  }

  async #assets(id, uuid) {
    const draft = await this.check(id, uuid);
    // This draft is unique to one job. A foreign file also blocks cleanup.
    const assets = draft.assets;
    if (!Array.isArray(assets) || assets.length > ASSETS.size ||
        assets.some(asset => !ASSETS.has(asset?.name)) ||
        new Set(assets.map(asset => asset.name)).size !== assets.length) fail('TRANSFER_UNSAFE_CONTENTS');
    return assets;
  }

  async upload(id, uuid, name, bytes) {
    if (!ASSETS.has(name) || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > BINARY_LIMIT) fail('TRANSFER_BAD_UPLOAD');
    if ((await this.#assets(id, uuid)).some(asset => asset.name === name)) fail('TRANSFER_DUPLICATE');
    const digest = sha256(bytes);
    const response = await this.#request(UPLOAD + '/releases/' + releaseId(id) + '/assets?name=' + name,
      { method: 'POST', body: bytes, upload: true });
    const asset = assertAsset(await jsonResponse(response), name);
    if (asset.digest !== digest || asset.size !== bytes.length) fail('TRANSFER_UPLOAD_MISMATCH');
    return asset;
  }

  async find(id, uuid, name) {
    if (!ASSETS.has(name)) fail('TRANSFER_BAD_ASSET');
    const asset = (await this.#assets(id, uuid)).find(entry => entry.name === name);
    if (!asset || asset.state === 'starter') return null;
    return assertAsset(asset, name);
  }

  async download(id, uuid, name, maxBytes = BINARY_LIMIT) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail('TRANSFER_BAD_LIMIT');
    const asset = await this.find(id, uuid, name);
    if (!asset) fail('TRANSFER_MISSING');
    if (asset.size > maxBytes) fail('TRANSFER_TOO_LARGE');
    const response = await this.#request(API + '/releases/assets/' + asset.id, { binary: true });
    // Allocate once, even for the full container export. Never trust a
    // Content-Length supplied by a redirect target to determine allocation.
    const bytes = Buffer.allocUnsafe(asset.size);
    let at = 0;
    const hash = createHash('sha256');
    try {
      for await (const chunk of response.body) {
        if (at + chunk.byteLength > bytes.length) fail('TRANSFER_SIZE');
        hash.update(chunk);
        bytes.set(chunk, at);
        at += chunk.byteLength;
      }
    } catch { fail('TRANSFER_BINARY_INVALID'); }
    if (at !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest) fail('TRANSFER_DOWNLOAD_MISMATCH');
    return bytes;
  }

  async clean(id, uuid) {
    if (!this.#created.has(releaseId(id)) || this.#created.get(releaseId(id)) !== uuid) fail('TRANSFER_NOT_OWNED');
    await this.#assets(id, uuid);
    await this.api('/releases/' + releaseId(id), { method: 'DELETE' });
    this.#created.delete(releaseId(id));
  }
}
