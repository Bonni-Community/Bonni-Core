import { randomUUID } from 'node:crypto';
import { CloudClientError, type CloudConfig, type CloudTokens, type CloudEntry, type CloudProviderTransport, type CloudTrail } from '../cloud-contracts.js';
import { cloudHttpError, cloudJson, cloudRequest, type CloudHttpClient } from '../cloud-http.js';
import { cloudFilename, cloudItemPath, cloudParentPath, decodeCloudPath, normalizeCloudConfig } from '../cloud-paths.js';

const API = 'https://api.box.com/2.0/', UPLOAD = 'https://upload.box.com/api/2.0/files/content';
const FIELDS = 'id,type,name,parent,size,modified_at,etag,file_version';
type Options = { request?: CloudHttpClient; timeoutMs?: number; maxFileBytes?: number; maxListEntries?: number; maxConcurrent?: number };
type Item = { id: string; name: string; type: 'file' | 'directory'; parent: string | null; size: number; modifiedAt: string | null; etag?: string; version?: string; unsupported?: true };
type Context = { config: CloudConfig; authorization: string; deadline: number; cancelled: boolean };
const fail = (code: ConstructorParameters<typeof CloudClientError>[0]): never => { throw new CloudClientError(code); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function string(value: unknown, maximum: number): string { if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f]/u.test(value) || Buffer.byteLength(value, 'utf8') > maximum) return fail('CLOUD_RESPONSE_INVALID'); return value; }
function id(value: unknown): string { const result = string(value, 50); if (!/^(?:0|[1-9][0-9]{0,49})$/u.test(result)) return fail('CLOUD_RESPONSE_INVALID'); return result; }
function item(input: unknown, expected?: 'file' | 'directory'): Item {
  if (!object(input)) return fail('CLOUD_RESPONSE_INVALID');
  const type = input.type === 'folder' ? 'directory' : input.type === 'file' || input.type === 'web_link' ? 'file' : null;
  if (!type || expected && type !== expected) return fail('CLOUD_RESPONSE_INVALID');
  let name: string; try { name = cloudFilename(input.name); } catch { return fail('CLOUD_RESPONSE_INVALID'); }
  const identifier = id(input.id), parent = input.parent === null && identifier === '0' ? null : object(input.parent) ? id(input.parent.id) : fail('CLOUD_RESPONSE_INVALID');
  const size = type === 'directory' || input.type === 'web_link' ? 0 : input.size;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return fail('CLOUD_RESPONSE_INVALID');
  let modifiedAt: string | null = null;
  if (input.modified_at !== undefined && input.modified_at !== null) { const date = string(input.modified_at, 128); if (!Number.isFinite(Date.parse(date))) return fail('CLOUD_RESPONSE_INVALID'); modifiedAt = new Date(date).toISOString(); }
  const etag = input.etag === undefined || input.etag === null ? undefined : string(input.etag, 256);
  const version = input.file_version === undefined || input.file_version === null ? undefined : object(input.file_version) ? id(input.file_version.id) : fail('CLOUD_RESPONSE_INVALID');
  return { id: identifier, name, type, parent, size, modifiedAt, ...(etag ? { etag } : {}), ...(version ? { version } : {}), ...(input.type === 'web_link' ? { unsupported: true as const } : {}) };
}
function match(entry: Item): string { if (!entry.etag || !/^[A-Za-z0-9._-]{1,128}$/u.test(entry.etag)) return fail('CLOUD_PRECONDITION_FAILED'); return entry.etag; }
function limit(value: number | undefined, fallback: number, maximum: number): number { if (value === undefined) return fallback; if (!Number.isInteger(value) || value < 1 || value > maximum) return fail('CLOUD_CONFIG_INVALID'); return value; }
function signedDownload(input: string): URL {
  if (/[\\\u0000-\u0020\u007f]/u.test(input)) return fail('CLOUD_REDIRECT_REJECTED');
  let url: URL; try { url = new URL(input); } catch { return fail('CLOUD_REDIRECT_REJECTED'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || url.hash
    || !url.hostname.endsWith('.boxcloud.com')) return fail('CLOUD_REDIRECT_REJECTED'); return url;
}

/** Official Box API v2. Signed content URLs receive no OAuth or cookie headers. */
export function createBoxClientTransport(options: Options = {}): CloudProviderTransport {
  const request = options.request ?? cloudRequest;
  const timeoutMs = limit(options.timeoutMs, 15_000, 120_000), maxFile = limit(options.maxFileBytes, 25 * 1024 * 1024, 25 * 1024 * 1024);
  const maxEntries = limit(options.maxListEntries, 5000, 5000), maxConcurrent = limit(options.maxConcurrent, 4, 16); let active = 0;
  const remaining = (context: Context) => { const time = context.deadline - Date.now(); if (context.cancelled || time <= 0) return fail('CLOUD_TIMEOUT'); return time; };
  async function send(context: Context, url: string | URL, method = 'GET', body?: string | Uint8Array, headers: Record<string, string> = {}, binary = false, unsigned = false) {
    const response = await request(url, { method, headers: { ...(unsigned ? {} : { Authorization: context.authorization }), ...headers }, ...(body !== undefined ? { body } : {}),
      timeoutMs: remaining(context), responseLimit: binary ? maxFile : 2 * 1024 * 1024, policy: unsigned ? 'download' : 'api' }); remaining(context); return response;
  }
  async function json(context: Context, resource: string, method = 'GET', body?: Record<string, unknown>, headers: Record<string, string> = {}, expected = 200): Promise<Record<string, unknown>> {
    const response = await send(context, `${API}${resource}`, method, body === undefined ? undefined : JSON.stringify(body), { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers });
    if (response.status !== expected) throw cloudHttpError(response.status); const value = cloudJson(response); if (!object(value)) return fail('CLOUD_RESPONSE_INVALID'); return value;
  }
  async function operation<T>(raw: CloudConfig, tokens: CloudTokens, write: boolean, work: (context: Context) => Promise<T>): Promise<T> {
    const config = normalizeCloudConfig(raw);
    if (config.provider !== 'box' || !tokens || tokens.tokenType !== 'Bearer' || typeof tokens.accessToken !== 'string' || !/^[\x21-\x7e]{1,16384}$/u.test(tokens.accessToken)
      || config.folder && !/^(?:0|[1-9][0-9]{0,49})$/u.test(config.folder)) return fail('CLOUD_CONFIG_INVALID');
    if (write && config.readOnly) return fail('CLOUD_READ_ONLY'); if (active >= maxConcurrent) return fail('CLOUD_BUSY');
    active++; const context: Context = { config, authorization: `Bearer ${tokens.accessToken}`, deadline: Date.now() + timeoutMs, cancelled: false }; let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work(context), new Promise<never>((_, reject) => { timer = setTimeout(() => { context.cancelled = true; reject(new CloudClientError('CLOUD_TIMEOUT')); }, timeoutMs); })]); }
    catch (error) { if (error instanceof CloudClientError) throw error; return fail('CLOUD_OPERATION_FAILED'); }
    finally { context.cancelled = true; clearTimeout(timer); active--; }
  }
  async function metadata(context: Context, identifier: string, kind: 'file' | 'directory' | 'any'): Promise<Item> {
    const expected = id(identifier);
    let value: Record<string, unknown>;
    if (kind === 'any') {
      try { value = await json(context, `folders/${expected}?fields=${FIELDS}`); }
      catch (error) { if (!(error instanceof CloudClientError) || error.code !== 'CLOUD_NOT_FOUND') throw error; value = await json(context, `files/${expected}?fields=${FIELDS}`); }
    } else value = await json(context, `${kind === 'directory' ? 'folders' : 'files'}/${expected}?fields=${FIELDS}`);
    const result = item(value, kind === 'any' ? undefined : kind); if (result.id !== expected) return fail('CLOUD_RESPONSE_INVALID'); return result;
  }
  async function resolve(context: Context, path: string, target = false, kind: 'file' | 'directory' | 'any' = 'any') {
    const parsed = decodeCloudPath(path, { target }), trail: CloudTrail[] = [{ name: context.config.name, path: '' }];
    let current = await metadata(context, context.config.folder || '0', 'directory'), currentPath = '';
    for (let index = 0; index < parsed.ids.length; index++) {
      if (current.type !== 'directory') return fail('CLOUD_PATH_INVALID');
      const next = await metadata(context, parsed.ids[index]!, index === parsed.ids.length - 1 && !target ? kind : 'directory');
      if (next.parent !== current.id) return fail('CLOUD_PATH_INVALID'); current = next;
      currentPath = cloudItemPath(currentPath, current.id); trail.push({ name: current.name, path: currentPath });
    }
    return { current, currentPath, trail, name: parsed.name };
  }
  async function listed(context: Context, parent: Item): Promise<Item[]> {
    if (parent.type !== 'directory') return fail('CLOUD_PATH_INVALID');
    const result: Item[] = [], markers = new Set<string>(), seen = new Set<string>(); let marker = '';
    for (let page = 0; page < 51; page++) {
      const query = new URLSearchParams({ fields: FIELDS, usemarker: 'true', limit: '1000', ...(marker ? { marker } : {}) });
      const data = await json(context, `folders/${parent.id}/items?${query}`); if (!Array.isArray(data.entries)) return fail('CLOUD_RESPONSE_INVALID');
      for (const raw of data.entries) {
        const entry = item(raw); if (entry.parent !== parent.id) return fail('CLOUD_PATH_INVALID'); if (seen.has(entry.id)) return fail('CLOUD_RESPONSE_INVALID'); seen.add(entry.id);
        if (result.length >= maxEntries) return fail('CLOUD_OUTPUT_LIMIT'); result.push(entry);
      }
      if (data.next_marker === undefined || data.next_marker === null || data.next_marker === '') return result;
      marker = string(data.next_marker, 16384); if (markers.has(marker)) return fail('CLOUD_RESPONSE_INVALID'); markers.add(marker);
    }
    return fail('CLOUD_OUTPUT_LIMIT');
  }
  return {
    async probe(config, tokens) { await operation(config, tokens, false, async context => { await metadata(context, context.config.folder || '0', 'directory'); }); return { ok: true, checkedAt: new Date().toISOString() }; },
    list(config, tokens, path) {
      decodeCloudPath(path);
      return operation(config, tokens, false, async context => { const location = await resolve(context, path, false, 'directory'), values = await listed(context, location.current);
        return { entries: values.map(entry => ({ name: entry.name, path: cloudItemPath(path, entry.id), type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt,
          ...(entry.etag ? { etag: entry.etag } : {}), ...(entry.unsupported ? { unsupported: true } : {}) } satisfies CloudEntry)), trail: location.trail }; });
    },
    download(config, tokens, path) {
      decodeCloudPath(path, { allowEmpty: false });
      return operation(config, tokens, false, async context => { const { current } = await resolve(context, path, false, 'file');
        if (current.type !== 'file' || current.unsupported || !current.version) return fail('CLOUD_UNSUPPORTED'); if (current.size > maxFile) return fail('CLOUD_FILE_TOO_LARGE');
        let response = await send(context, `${API}files/${current.id}/content?version=${current.version}`, 'GET', undefined, {}, true);
        for (let redirects = 0; response.status >= 300 && response.status < 400; redirects++) {
          if (redirects >= 3 || ![301, 302, 303, 307, 308].includes(response.status)) return fail('CLOUD_REDIRECT_REJECTED');
          const location = signedDownload(response.headers.location || '');
          response = await send(context, location, 'GET', undefined, { Accept: 'application/octet-stream' }, true, true);
        }
        if (response.status !== 200) throw cloudHttpError(response.status); if (response.bytes.length !== current.size) return fail('CLOUD_PRECONDITION_FAILED'); return response.bytes;
      });
    },
    upload(config, tokens, path, bytes) {
      decodeCloudPath(path, { target: true, allowEmpty: false }); if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFile) return Promise.reject(new CloudClientError('CLOUD_FILE_TOO_LARGE'));
      return operation(config, tokens, true, async context => { const target = await resolve(context, path, true); if (!target.name || target.current.type !== 'directory') return fail('CLOUD_PATH_INVALID');
        const boundary = `bonni-${randomUUID()}`, attributes = JSON.stringify({ name: target.name, parent: { id: target.current.id } });
        const start = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attributes"\r\nContent-Type: application/json\r\n\r\n${attributes}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload"\r\nContent-Type: application/octet-stream\r\n\r\n`);
        const body = Buffer.concat([start, Buffer.from(bytes), Buffer.from(`\r\n--${boundary}--\r\n`)]);
        const response = await send(context, `${UPLOAD}?fields=${FIELDS}`, 'POST', body, { 'Content-Type': `multipart/form-data; boundary=${boundary}` });
        if (response.status !== 201) throw cloudHttpError(response.status); const result = cloudJson<Record<string, unknown>>(response);
        if (!Array.isArray(result.entries) || result.entries.length !== 1) return fail('CLOUD_RESPONSE_INVALID'); const created = item(result.entries[0], 'file');
        if (created.parent !== target.current.id || created.name !== target.name || created.size !== bytes.byteLength || created.unsupported) fail('CLOUD_RESPONSE_INVALID');
      });
    },
    mkdir(config, tokens, path) {
      decodeCloudPath(path, { target: true, allowEmpty: false });
      return operation(config, tokens, true, async context => { const target = await resolve(context, path, true); if (!target.name || target.current.type !== 'directory') return fail('CLOUD_PATH_INVALID');
        const created = item(await json(context, `folders?fields=${FIELDS}`, 'POST', { name: target.name, parent: { id: target.current.id } }, {}, 201), 'directory');
        if (created.parent !== target.current.id || created.name !== target.name) fail('CLOUD_RESPONSE_INVALID');
      });
    },
    rename(config, tokens, from, to) {
      decodeCloudPath(from, { allowEmpty: false }); decodeCloudPath(to, { target: true, allowEmpty: false });
      if (cloudParentPath(from) !== cloudParentPath(to, true)) return Promise.reject(new CloudClientError('CLOUD_PATH_INVALID'));
      return operation(config, tokens, true, async context => { const source = await resolve(context, from), target = await resolve(context, to, true);
        if (source.current.unsupported || !target.name || target.current.type !== 'directory' || source.current.parent !== target.current.id) return fail('CLOUD_UNSUPPORTED');
        const renamed = item(await json(context, `${source.current.type === 'directory' ? 'folders' : 'files'}/${source.current.id}?fields=${FIELDS}`, 'PUT', { name: target.name }, { 'If-Match': match(source.current) }));
        if (renamed.id !== source.current.id || renamed.parent !== target.current.id || renamed.name !== target.name) fail('CLOUD_RESPONSE_INVALID');
      });
    },
    remove(config, tokens, path, kind) {
      decodeCloudPath(path, { allowEmpty: false }); if (kind === 'directory') return Promise.reject(new CloudClientError('CLOUD_DIRECTORY_DELETE_UNSUPPORTED')); if (kind !== 'file') return Promise.reject(new CloudClientError('CLOUD_PATH_INVALID'));
      return operation(config, tokens, true, async context => { const { current } = await resolve(context, path, false, 'file'); if (current.type !== 'file' || current.unsupported) return fail('CLOUD_UNSUPPORTED');
        const response = await send(context, `${API}files/${current.id}`, 'DELETE', undefined, { 'If-Match': match(current) }); if (response.status !== 204) throw cloudHttpError(response.status);
      });
    },
  };
}
export const boxClientTransport = createBoxClientTransport();
