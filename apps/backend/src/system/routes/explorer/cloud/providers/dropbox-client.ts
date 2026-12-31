import { CloudClientError, type CloudConfig, type CloudTokens, type CloudEntry, type CloudProviderTransport, type CloudTrail } from '../cloud-contracts.js';
import { cloudHttpError, cloudJson, cloudRequest, type CloudHttpClient, type CloudHttpResponse } from '../cloud-http.js';
import { cloudFilename, cloudItemPath, cloudParentPath, decodeCloudPath, normalizeCloudConfig } from '../cloud-paths.js';

const API = 'https://api.dropboxapi.com/2/files/', CONTENT = 'https://content.dropboxapi.com/2/files/';
type Options = { request?: CloudHttpClient; timeoutMs?: number; maxFileBytes?: number; maxListEntries?: number; maxConcurrent?: number };
type Item = { id: string; name: string; type: 'file' | 'directory'; lower: string; display: string; size: number; modifiedAt: string | null; rev?: string; unsupported?: true };
type Context = { config: CloudConfig; authorization: string; deadline: number; cancelled: boolean };
const fail = (code: ConstructorParameters<typeof CloudClientError>[0]): never => { throw new CloudClientError(code); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function string(value: unknown, maximum: number, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value) || /[\u0000-\u001f\u007f]/u.test(value) || Buffer.byteLength(value, 'utf8') > maximum) return fail('CLOUD_RESPONSE_INVALID'); return value;
}
function id(value: unknown): string { const result = string(value, 1024); if (!/^id:[A-Za-z0-9_-]+$/u.test(result)) return fail('CLOUD_RESPONSE_INVALID'); return result; }
function providerPath(value: unknown): string {
  const result = string(value, 4096, true);
  if (result && (!result.startsWith('/') || result.endsWith('/') || result.includes('\\') || result.slice(1).split('/').some(part => !part || part === '.' || part === '..'))) return fail('CLOUD_RESPONSE_INVALID'); return result;
}
function item(input: unknown, expected?: 'file' | 'directory'): Item {
  if (!object(input)) return fail('CLOUD_RESPONSE_INVALID');
  const tag = input['.tag'] ?? (expected === 'file' ? 'file' : undefined), type = tag === 'folder' ? 'directory' : tag === 'file' ? 'file' : null;
  if (!type || expected && type !== expected) return fail('CLOUD_RESPONSE_INVALID');
  let name: string; try { name = cloudFilename(input.name); } catch { return fail('CLOUD_RESPONSE_INVALID'); }
  const lower = providerPath(input.path_lower), display = providerPath(input.path_display);
  if (!lower || !display || lower.split('/').length !== display.split('/').length || display.slice(display.lastIndexOf('/') + 1) !== name) return fail('CLOUD_RESPONSE_INVALID');
  const size = type === 'directory' ? 0 : input.size;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return fail('CLOUD_RESPONSE_INVALID');
  let modifiedAt: string | null = null;
  if (input.server_modified !== undefined) { const date = string(input.server_modified, 128); if (!Number.isFinite(Date.parse(date))) return fail('CLOUD_RESPONSE_INVALID'); modifiedAt = new Date(date).toISOString(); }
  const rev = type === 'file' ? string(input.rev, 128) : undefined;
  if (rev && !/^[0-9a-f]{9,}$/u.test(rev)) return fail('CLOUD_RESPONSE_INVALID');
  if (input.is_downloadable !== undefined && typeof input.is_downloadable !== 'boolean') return fail('CLOUD_RESPONSE_INVALID');
  if (input.symlink_info !== undefined && !object(input.symlink_info)) return fail('CLOUD_RESPONSE_INVALID');
  return { id: id(input.id), name, type, lower, display, size, modifiedAt, ...(rev ? { rev } : {}),
    ...(input.is_downloadable === false || input.symlink_info !== undefined ? { unsupported: true as const } : {}) };
}
const parentPath = (path: string) => path.slice(0, path.lastIndexOf('/'));
function child(parent: Item, candidate: Item): void { if (parent.type !== 'directory' || parentPath(candidate.lower) !== parent.lower || parentPath(candidate.display) !== parent.display) fail('CLOUD_PATH_INVALID'); }
function limit(value: number | undefined, fallback: number, maximum: number): number { if (value === undefined) return fallback; if (!Number.isInteger(value) || value < 1 || value > maximum) return fail('CLOUD_CONFIG_INVALID'); return value; }
function responseError(response: CloudHttpResponse): CloudClientError {
  if (response.status === 409) {
    try { const error = cloudJson<Record<string, unknown>>(response); const summary = typeof error.error_summary === 'string' ? error.error_summary : '';
      if (/(?:^|\/)not_found(?:\/|$)/u.test(summary)) return new CloudClientError('CLOUD_NOT_FOUND');
      if (/(?:^|\/)incorrect_rev(?:\/|$)/u.test(summary)) return new CloudClientError('CLOUD_PRECONDITION_FAILED');
      if (/(?:^|\/)(?:no_write_permission|restricted_content)(?:\/|$)/u.test(summary)) return new CloudClientError('CLOUD_ACCESS_DENIED');
    } catch { /* Raw service error text is never exposed. */ }
  }
  return cloudHttpError(response.status);
}
// Dropbox-API-Arg is an HTTP header. Non-ASCII names must be JSON escaped,
// rather than inserted into Node's byte-oriented header representation.
const headerJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Official Dropbox API v2; tokens are sent only to its two fixed API origins. */
export function createDropboxClientTransport(options: Options = {}): CloudProviderTransport {
  const request = options.request ?? cloudRequest;
  const timeoutMs = limit(options.timeoutMs, 15_000, 120_000), maxFile = limit(options.maxFileBytes, 25 * 1024 * 1024, 25 * 1024 * 1024);
  const maxEntries = limit(options.maxListEntries, 5000, 5000), maxConcurrent = limit(options.maxConcurrent, 4, 16);
  let active = 0;
  const remaining = (context: Context) => { const time = context.deadline - Date.now(); if (context.cancelled || time <= 0) return fail('CLOUD_TIMEOUT'); return time; };
  async function send(context: Context, url: string, method: string, body?: string | Uint8Array, headers: Record<string, string> = {}, binary = false) {
    const response = await request(url, { method, headers: { Authorization: context.authorization, ...headers }, ...(body !== undefined ? { body } : {}),
      timeoutMs: remaining(context), responseLimit: binary ? maxFile : 2 * 1024 * 1024, policy: 'api' }); remaining(context); return response;
  }
  async function rpc(context: Context, endpoint: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await send(context, `${API}${endpoint}`, 'POST', JSON.stringify(body), { 'Content-Type': 'application/json' });
    if (response.status !== 200) throw responseError(response); const value = cloudJson(response); if (!object(value)) return fail('CLOUD_RESPONSE_INVALID'); return value;
  }
  async function operation<T>(raw: CloudConfig, tokens: CloudTokens, write: boolean, work: (context: Context) => Promise<T>): Promise<T> {
    const config = normalizeCloudConfig(raw);
    if (config.provider !== 'dropbox' || !tokens || tokens.tokenType !== 'Bearer' || typeof tokens.accessToken !== 'string' || !/^[\x21-\x7e]{1,16384}$/u.test(tokens.accessToken)) return fail('CLOUD_CONFIG_INVALID');
    if (config.folder && !/^id:[A-Za-z0-9_-]+$/u.test(config.folder)) return fail('CLOUD_CONFIG_INVALID');
    if (write && config.readOnly) return fail('CLOUD_READ_ONLY'); if (active >= maxConcurrent) return fail('CLOUD_BUSY');
    active++; const context: Context = { config, authorization: `Bearer ${tokens.accessToken}`, deadline: Date.now() + timeoutMs, cancelled: false }; let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work(context), new Promise<never>((_, reject) => { timer = setTimeout(() => { context.cancelled = true; reject(new CloudClientError('CLOUD_TIMEOUT')); }, timeoutMs); })]); }
    catch (error) { if (error instanceof CloudClientError) throw error; return fail('CLOUD_OPERATION_FAILED'); }
    finally { context.cancelled = true; clearTimeout(timer); active--; }
  }
  async function root(context: Context): Promise<Item> {
    if (!context.config.folder) return { id: '', name: context.config.name, type: 'directory', lower: '', display: '', size: 0, modifiedAt: null };
    const root = item(await rpc(context, 'get_metadata', { path: context.config.folder, include_deleted: false }), 'directory');
    if (root.id !== context.config.folder) return fail('CLOUD_RESPONSE_INVALID'); return root;
  }
  async function resolve(context: Context, path: string, target = false) {
    const parsed = decodeCloudPath(path, { target }), trail: CloudTrail[] = [{ name: context.config.name, path: '' }];
    let current = await root(context), currentPath = '';
    for (const identifier of parsed.ids) {
      if (current.type !== 'directory') return fail('CLOUD_PATH_INVALID');
      const next = item(await rpc(context, 'get_metadata', { path: id(identifier), include_deleted: false }));
      if (next.id !== identifier) return fail('CLOUD_RESPONSE_INVALID'); child(current, next); current = next;
      currentPath = cloudItemPath(currentPath, identifier); trail.push({ name: current.name, path: currentPath });
    }
    return { current, currentPath, trail, name: parsed.name };
  }
  async function listed(context: Context, parent: Item): Promise<Item[]> {
    if (parent.type !== 'directory') return fail('CLOUD_PATH_INVALID');
    const result: Item[] = [], seenIds = new Set<string>(), cursors = new Set<string>(); let cursor = '';
    for (let page = 0; page < 51; page++) {
      const data = await rpc(context, cursor ? 'list_folder/continue' : 'list_folder', cursor ? { cursor } : {
        path: parent.id, recursive: false, include_deleted: false, include_non_downloadable_files: true, limit: 1000 });
      if (!Array.isArray(data.entries) || typeof data.has_more !== 'boolean') return fail('CLOUD_RESPONSE_INVALID');
      for (const raw of data.entries) {
        const entry = item(raw); child(parent, entry); if (seenIds.has(entry.id)) return fail('CLOUD_RESPONSE_INVALID'); seenIds.add(entry.id);
        if (result.length >= maxEntries) return fail('CLOUD_OUTPUT_LIMIT'); result.push(entry);
      }
      if (!data.has_more) return result;
      cursor = string(data.cursor, 16384); if (cursors.has(cursor)) return fail('CLOUD_RESPONSE_INVALID'); cursors.add(cursor);
    }
    return fail('CLOUD_OUTPUT_LIMIT');
  }
  return {
    async probe(config, tokens) { await operation(config, tokens, false, async context => { await listed(context, await root(context)); }); return { ok: true, checkedAt: new Date().toISOString() }; },
    list(config, tokens, path) {
      decodeCloudPath(path);
      return operation(config, tokens, false, async context => { const location = await resolve(context, path), entries = await listed(context, location.current);
        return { entries: entries.map(entry => ({ name: entry.name, path: cloudItemPath(path, entry.id), type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt,
          ...(entry.rev ? { etag: entry.rev } : {}), ...(entry.unsupported ? { unsupported: true } : {}) } satisfies CloudEntry)), trail: location.trail }; });
    },
    download(config, tokens, path) {
      decodeCloudPath(path, { allowEmpty: false });
      return operation(config, tokens, false, async context => { const { current } = await resolve(context, path);
        if (current.type !== 'file' || current.unsupported || !current.rev) return fail('CLOUD_UNSUPPORTED'); if (current.size > maxFile) return fail('CLOUD_FILE_TOO_LARGE');
        const response = await send(context, `${CONTENT}download`, 'POST', undefined, { 'Dropbox-API-Arg': headerJson({ path: `rev:${current.rev}` }) }, true);
        if (response.status !== 200) throw responseError(response);
        let metadata: unknown; try { metadata = JSON.parse(response.headers['dropbox-api-result'] || ''); } catch { return fail('CLOUD_RESPONSE_INVALID'); }
        const downloaded = item(metadata, 'file');
        if (downloaded.id !== current.id || downloaded.rev !== current.rev || downloaded.size !== current.size || response.bytes.length !== current.size) return fail('CLOUD_PRECONDITION_FAILED'); return response.bytes;
      });
    },
    upload(config, tokens, path, bytes) {
      decodeCloudPath(path, { target: true, allowEmpty: false }); if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFile) return Promise.reject(new CloudClientError('CLOUD_FILE_TOO_LARGE'));
      return operation(config, tokens, true, async context => { const location = await resolve(context, path, true); if (location.current.type !== 'directory' || !location.name) return fail('CLOUD_PATH_INVALID');
        const destination = `${location.current.display}/${location.name}`;
        const response = await send(context, `${CONTENT}upload`, 'POST', bytes, { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': headerJson({ path: destination, mode: 'add', autorename: false, strict_conflict: true, mute: true }) });
        if (response.status !== 200) throw responseError(response); const created = item(cloudJson(response), 'file'); child(location.current, created);
        if (created.name !== location.name || created.display !== destination || created.size !== bytes.byteLength) return fail('CLOUD_RESPONSE_INVALID');
      });
    },
    mkdir(config, tokens, path) {
      decodeCloudPath(path, { target: true, allowEmpty: false });
      return operation(config, tokens, true, async context => { const location = await resolve(context, path, true); if (location.current.type !== 'directory' || !location.name) return fail('CLOUD_PATH_INVALID');
        const destination = `${location.current.display}/${location.name}`, response = await rpc(context, 'create_folder_v2', { path: destination, autorename: false });
        const created = item(response.metadata, 'directory'); child(location.current, created); if (created.name !== location.name || created.display !== destination) fail('CLOUD_RESPONSE_INVALID');
      });
    },
    rename(config, tokens, from, to) {
      decodeCloudPath(from, { allowEmpty: false }); decodeCloudPath(to, { target: true, allowEmpty: false });
      if (cloudParentPath(from) !== cloudParentPath(to, true)) return Promise.reject(new CloudClientError('CLOUD_PATH_INVALID'));
      return operation(config, tokens, true, async context => { const source = await resolve(context, from), target = await resolve(context, to, true);
        if (source.current.unsupported || !target.name || target.current.type !== 'directory') return fail('CLOUD_UNSUPPORTED');
        const destination = `${target.current.display}/${target.name}`, response = await rpc(context, 'move_v2', { from_path: source.current.id, to_path: destination, autorename: false, allow_ownership_transfer: false });
        const moved = item(response.metadata); child(target.current, moved); if (moved.id !== source.current.id || moved.name !== target.name || moved.display !== destination) fail('CLOUD_RESPONSE_INVALID');
      });
    },
    remove(config, tokens, path, kind) {
      decodeCloudPath(path, { allowEmpty: false }); if (kind === 'directory') return Promise.reject(new CloudClientError('CLOUD_DIRECTORY_DELETE_UNSUPPORTED')); if (kind !== 'file') return Promise.reject(new CloudClientError('CLOUD_PATH_INVALID'));
      return operation(config, tokens, true, async context => { const { current } = await resolve(context, path); if (current.type !== 'file' || current.unsupported || !current.rev) return fail('CLOUD_UNSUPPORTED');
        const response = await rpc(context, 'delete_v2', { path: current.id, parent_rev: current.rev }), removed = item(response.metadata, 'file'); if (removed.id !== current.id || removed.rev !== current.rev) fail('CLOUD_RESPONSE_INVALID');
      });
    },
  };
}
export const dropboxClientTransport = createDropboxClientTransport();
