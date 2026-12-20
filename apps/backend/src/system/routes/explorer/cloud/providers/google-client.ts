import { CloudClientError, type CloudConfig, type CloudEntry, type CloudProviderTransport, type CloudTokens, type CloudTrail } from "../cloud-contracts.js";
import { cloudHttpError, cloudJson, cloudRequest, type CloudHttpClient, type CloudHttpOptions, type CloudHttpResponse } from "../cloud-http.js";
import { cloudItemPath, cloudParentPath, decodeCloudPath, normalizeCloudConfig } from "../cloud-paths.js";

const ORIGIN = "https://www.googleapis.com";
const FILES = "/drive/v3/files";
const UPLOAD = "/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,parents,size,modifiedTime,trashed";
const FILE_LIMIT = 25 * 1024 * 1024;
const JSON_LIMIT = 2 * 1024 * 1024;
const ENTRY_LIMIT = 5000;
const CONTROLS = /[\u0000-\u001f\u007f]/u;
const fail = (code: ConstructorParameters<typeof CloudClientError>[0]): never => { throw new CloudClientError(code); };

type Item = { id: string; name: string; mimeType: string; parents: string[]; size: number; modifiedAt: string | null; unsupported: boolean };
type Walk = { item: Item; trail: CloudTrail[] };
export type GoogleClientOptions = {
  /** Constructor-only dependency injection; never taken from connection input. */
  request?: CloudHttpClient;
  /** May reduce the fixed production limit for an embedded client or a fixture. */
  maxFileBytes?: number;
};

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("CLOUD_RESPONSE_INVALID");
  return input as Record<string, unknown>;
}
function string(input: unknown, maximum: number): string {
  if (typeof input !== "string" || !input || CONTROLS.test(input) || Buffer.byteLength(input, "utf8") > maximum) return fail("CLOUD_RESPONSE_INVALID");
  return input;
}
function parseItem(input: unknown): Item {
  const raw = record(input), id = string(raw.id, 1024), name = string(raw.name, 1024), mimeType = string(raw.mimeType, 255);
  if (raw.trashed !== undefined && typeof raw.trashed !== "boolean") return fail("CLOUD_RESPONSE_INVALID");
  if (raw.trashed === true) return fail("CLOUD_NOT_FOUND");
  if (raw.parents !== undefined && (!Array.isArray(raw.parents) || raw.parents.length > 1)) return fail("CLOUD_RESPONSE_INVALID");
  const parents = (raw.parents as unknown[] | undefined ?? []).map(parent => string(parent, 1024));
  const unsupported = mimeType.startsWith("application/vnd.google-apps.") && mimeType !== FOLDER;
  let size = 0;
  if (raw.size !== undefined) {
    if (typeof raw.size !== "string" || !/^\d+$/u.test(raw.size)) return fail("CLOUD_RESPONSE_INVALID");
    size = Number(raw.size); if (!Number.isSafeInteger(size) || size < 0) return fail("CLOUD_RESPONSE_INVALID");
  } else if (mimeType !== FOLDER && !unsupported) return fail("CLOUD_RESPONSE_INVALID");
  let modifiedAt: string | null = null;
  if (raw.modifiedTime !== undefined) {
    if (typeof raw.modifiedTime !== "string" || Number.isNaN(Date.parse(raw.modifiedTime))) return fail("CLOUD_RESPONSE_INVALID");
    modifiedAt = new Date(raw.modifiedTime).toISOString();
  }
  return { id, name, mimeType, parents, size, modifiedAt, unsupported };
}
function childOf(item: Item, parent: Item): void {
  if (item.id === parent.id || item.parents.length !== 1 || item.parents[0] !== parent.id) fail("CLOUD_PATH_INVALID");
}
function folder(item: Item): void { if (item.mimeType !== FOLDER) fail("CLOUD_UNSUPPORTED"); }
function binary(item: Item): void { if (item.mimeType === FOLDER || item.unsupported) fail("CLOUD_UNSUPPORTED"); }
function writable(config: CloudConfig): void { if (config.readOnly) fail("CLOUD_READ_ONLY"); }
const quoted = (value: string): string => `'${value.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'")}'`;
function entry(item: Item, parent: string): CloudEntry {
  return { name: item.name, path: cloudItemPath(parent, item.id), type: item.mimeType === FOLDER ? "directory" : "file", size: item.size,
    modifiedAt: item.modifiedAt, ...(item.unsupported ? { unsupported: true } : {}) };
}
function configFor(input: CloudConfig): CloudConfig {
  const config = normalizeCloudConfig(input);
  if (config.provider !== "google") return fail("CLOUD_CONFIG_INVALID");
  return config;
}
function authorization(tokens: CloudTokens): string {
  if (!tokens || tokens.tokenType !== "Bearer" || typeof tokens.accessToken !== "string" || !tokens.accessToken
    || tokens.accessToken.length > 16384 || CONTROLS.test(tokens.accessToken)) return fail("CLOUD_AUTH_FAILED");
  return `Bearer ${tokens.accessToken}`;
}
function apiUrl(path: string, parameters: Record<string, string> = {}): URL {
  const url = new URL(path, ORIGIN);
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  return url;
}

/** Official Drive v3 only. Item identities are opaque IDs; display names never identify existing files. */
export function createGoogleClientTransport(options: GoogleClientOptions = {}): CloudProviderTransport {
  const request = options.request ?? cloudRequest, limit = options.maxFileBytes ?? FILE_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > FILE_LIMIT) fail("CLOUD_CONFIG_INVALID");

  async function send(tokens: CloudTokens, url: URL, init: CloudHttpOptions = {}, accepted: readonly number[] = [200]): Promise<CloudHttpResponse> {
    if (url.origin !== ORIGIN || url.username || url.password || url.hash) return fail("CLOUD_HOST_FORBIDDEN");
    const response = await request(url, { ...init, responseLimit: init.responseLimit ?? JSON_LIMIT, policy: "api",
      headers: { Authorization: authorization(tokens), Accept: "application/json", ...init.headers } });
    if (response.status < 200 || response.status >= 300) throw cloudHttpError(response.status);
    if (!accepted.includes(response.status)) return fail("CLOUD_RESPONSE_INVALID");
    return response;
  }
  async function get(tokens: CloudTokens, id: string, alias = false): Promise<Item> {
    if (id === "." || id === "..") return fail("CLOUD_PATH_INVALID");
    const item = parseItem(cloudJson(await send(tokens, apiUrl(`${FILES}/${encodeURIComponent(id)}`, { fields: FIELDS, supportsAllDrives: "true" }))));
    if (!alias && item.id !== id) return fail("CLOUD_RESPONSE_INVALID");
    return item;
  }
  async function walk(config: CloudConfig, tokens: CloudTokens, ids: string[]): Promise<Walk> {
    let current = await get(tokens, config.folder || "root", !config.folder || config.folder === "root"); folder(current);
    const trail: CloudTrail[] = []; let path = "";
    const seen = new Set([current.id]);
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index]!;
      if (seen.has(id)) return fail("CLOUD_PATH_INVALID");
      const next = await get(tokens, id); childOf(next, current); seen.add(id);
      if (index < ids.length - 1) folder(next);
      path = cloudItemPath(path, id); trail.push({ name: next.name, path }); current = next;
    }
    return { item: current, trail };
  }
  async function children(tokens: CloudTokens, parent: Item, name?: string): Promise<Item[]> {
    const result: Item[] = [], ids = new Set<string>(), pages = new Set<string>(); let pageToken = "";
    for (let page = 0; page < 128; page++) {
      const q = `${quoted(parent.id)} in parents and trashed = false${name === undefined ? "" : ` and name = ${quoted(name)}`}`;
      const url = apiUrl(FILES, { q, pageSize: "1000", fields: `nextPageToken,incompleteSearch,files(${FIELDS})`, spaces: "drive",
        supportsAllDrives: "true", includeItemsFromAllDrives: "true", ...(pageToken ? { pageToken } : {}) });
      const raw = record(cloudJson(await send(tokens, url)));
      if (!Array.isArray(raw.files) || raw.incompleteSearch !== undefined && typeof raw.incompleteSearch !== "boolean") return fail("CLOUD_RESPONSE_INVALID");
      if (raw.incompleteSearch === true) return fail("CLOUD_RESPONSE_INVALID");
      for (const value of raw.files) {
        const item = parseItem(value); childOf(item, parent);
        if (ids.has(item.id) || name !== undefined && item.name !== name) return fail("CLOUD_RESPONSE_INVALID");
        ids.add(item.id); result.push(item);
        if (result.length > ENTRY_LIMIT) return fail("CLOUD_OUTPUT_LIMIT");
      }
      if (raw.nextPageToken === undefined || raw.nextPageToken === "") return result;
      pageToken = string(raw.nextPageToken, 4096);
      if (pages.has(pageToken)) return fail("CLOUD_RESPONSE_INVALID");
      pages.add(pageToken);
    }
    return fail("CLOUD_OUTPUT_LIMIT");
  }
  async function target(config: CloudConfig, tokens: CloudTokens, path: string): Promise<{ parent: Item; name: string }> {
    const parsed = decodeCloudPath(path, { target: true, allowEmpty: false });
    const { item: parent } = await walk(config, tokens, parsed.ids); folder(parent);
    return { parent, name: parsed.name! };
  }
  async function vacant(tokens: CloudTokens, parent: Item, name: string): Promise<void> {
    // Drive permits duplicate names. This preflight prevents overwriting an existing
    // item; its API cannot promise atomic name uniqueness against another writer.
    if ((await children(tokens, parent, name)).length) fail("CLOUD_TARGET_EXISTS");
  }

  return {
    async probe(input, tokens) {
      const config = configFor(input); await walk(config, tokens, []);
      return { ok: true, checkedAt: new Date().toISOString() };
    },
    async list(input, tokens, path) {
      const config = configFor(input), parsed = decodeCloudPath(path), { item, trail } = await walk(config, tokens, parsed.ids); folder(item);
      return { entries: (await children(tokens, item)).map(value => entry(value, path)), trail };
    },
    async download(input, tokens, path) {
      const config = configFor(input), { ids } = decodeCloudPath(path, { allowEmpty: false }), { item } = await walk(config, tokens, ids); binary(item);
      if (item.size > limit) return fail("CLOUD_FILE_TOO_LARGE");
      let response: CloudHttpResponse;
      try {
        response = await send(tokens, apiUrl(`${FILES}/${encodeURIComponent(item.id)}`, { alt: "media", supportsAllDrives: "true" }),
          { responseLimit: limit, headers: { Accept: "application/octet-stream" } });
      } catch (error) {
        if (error instanceof CloudClientError && error.code === "CLOUD_OUTPUT_LIMIT") return fail("CLOUD_FILE_TOO_LARGE");
        throw error;
      }
      if (response.bytes.length > limit) return fail("CLOUD_FILE_TOO_LARGE");
      if (response.bytes.length !== item.size) return fail("CLOUD_PRECONDITION_FAILED");
      return response.bytes;
    },
    async upload(input, tokens, path, bytes) {
      const config = configFor(input); writable(config);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > limit) return fail("CLOUD_FILE_TOO_LARGE");
      const { parent, name } = await target(config, tokens, path); await vacant(tokens, parent, name);
      const response = await send(tokens, apiUrl(UPLOAD, { uploadType: "resumable", supportsAllDrives: "true", fields: FIELDS }),
        { method: "POST", body: JSON.stringify({ name, parents: [parent.id], mimeType: "application/octet-stream" }),
          headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "application/octet-stream", "X-Upload-Content-Length": String(bytes.byteLength) } });
      let session: URL;
      try { session = new URL(response.headers.location || ""); } catch { return fail("CLOUD_RESPONSE_INVALID"); }
      if (session.origin !== ORIGIN || session.username || session.password || session.hash || session.pathname !== UPLOAD
        || session.searchParams.get("uploadType") !== "resumable" || !session.searchParams.get("upload_id")) return fail("CLOUD_HOST_FORBIDDEN");
      const uploaded = parseItem(cloudJson(await send(tokens, session, { method: "PUT", body: bytes, headers: { "Content-Type": "application/octet-stream" } }, [200, 201])));
      childOf(uploaded, parent);
      if (uploaded.name !== name || uploaded.mimeType === FOLDER || uploaded.unsupported || uploaded.size !== bytes.byteLength) return fail("CLOUD_RESPONSE_INVALID");
    },
    async mkdir(input, tokens, path) {
      const config = configFor(input); writable(config);
      const { parent, name } = await target(config, tokens, path); await vacant(tokens, parent, name);
      const created = parseItem(cloudJson(await send(tokens, apiUrl(FILES, { supportsAllDrives: "true", fields: FIELDS }),
        { method: "POST", body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent.id] }), headers: { "Content-Type": "application/json; charset=UTF-8" } }, [200, 201])));
      childOf(created, parent); folder(created); if (created.name !== name) return fail("CLOUD_RESPONSE_INVALID");
    },
    async rename(input, tokens, from, to) {
      const config = configFor(input); writable(config);
      const parsed = decodeCloudPath(from, { allowEmpty: false }); decodeCloudPath(to, { target: true, allowEmpty: false });
      if (cloudParentPath(from) !== cloudParentPath(to, true)) return fail("CLOUD_UNSUPPORTED");
      const { item } = await walk(config, tokens, parsed.ids);
      if (item.unsupported) return fail("CLOUD_UNSUPPORTED");
      const { parent, name } = await target(config, tokens, to);
      if (item.name === name) return;
      await vacant(tokens, parent, name);
      const renamed = parseItem(cloudJson(await send(tokens, apiUrl(`${FILES}/${encodeURIComponent(item.id)}`, { supportsAllDrives: "true", fields: FIELDS }),
        { method: "PATCH", body: JSON.stringify({ name }), headers: { "Content-Type": "application/json; charset=UTF-8" } })));
      childOf(renamed, parent);
      if (renamed.id !== item.id || renamed.name !== name || renamed.mimeType !== item.mimeType) return fail("CLOUD_RESPONSE_INVALID");
    },
    async remove(input, tokens, path, kind) {
      const config = configFor(input); writable(config);
      if (kind === "directory") return fail("CLOUD_DIRECTORY_DELETE_UNSUPPORTED");
      if (kind !== "file") return fail("CLOUD_PATH_INVALID");
      const { ids } = decodeCloudPath(path, { allowEmpty: false }), { item } = await walk(config, tokens, ids); binary(item);
      await send(tokens, apiUrl(`${FILES}/${encodeURIComponent(item.id)}`, { supportsAllDrives: "true" }), { method: "DELETE" }, [204]);
    },
  };
}

export const createGoogleDriveTransport = createGoogleClientTransport;
