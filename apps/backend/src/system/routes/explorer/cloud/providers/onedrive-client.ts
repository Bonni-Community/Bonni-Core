import { CloudClientError, type CloudConfig, type CloudEntry, type CloudListing, type CloudProviderTransport, type CloudTokens, type CloudTrail } from "../cloud-contracts.js";
import { cloudHttpError, cloudJson, cloudRequest, type CloudHttpClient, type CloudHttpOptions, type CloudHttpResponse } from "../cloud-http.js";
import { cloudFilename, cloudItemPath, cloudParentPath, decodeCloudPath, normalizeCloudConfig } from "../cloud-paths.js";

const BASE = "https://graph.microsoft.com/v1.0/me/drive";
const SELECT = "id,name,folder,file,parentReference,eTag,size,lastModifiedDateTime,remoteItem,package,deleted";
const MAX_FILE = 25 * 1024 * 1024;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const fail = (code: ConstructorParameters<typeof CloudClientError>[0]): never => { throw new CloudClientError(code); };
type Item = { id: string; name: string; parentId: string; driveId: string; type: "file" | "directory"; size: number; modifiedAt: string | null; etag?: string; unsupported: boolean };
type Context = { config: CloudConfig; authorization: string; deadline: number; driveId: string; root: Item; request: (url: string | URL, options?: CloudHttpOptions) => Promise<CloudHttpResponse> };
export type OneDriveClientOptions = { request?: CloudHttpClient; timeoutMs?: number; maxFileBytes?: number; maxConcurrent?: number };
function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("CLOUD_RESPONSE_INVALID"); return input as Record<string, unknown>;
}
function id(input: unknown): string {
  if (typeof input !== "string" || !input || input === "." || input === ".." || CONTROL.test(input) || Buffer.byteLength(input, "utf8") > 1024) return fail("CLOUD_RESPONSE_INVALID"); return input;
}
function parseItem(input: unknown): Item {
  const raw = object(input), identifier = id(raw.id);
  let name: string; try { name = cloudFilename(raw.name); } catch { return fail("CLOUD_RESPONSE_INVALID"); }
  if (raw.deleted !== undefined && raw.deleted !== null) return fail("CLOUD_NOT_FOUND");
  const parent = raw.parentReference === undefined || raw.parentReference === null ? {} : object(raw.parentReference);
  const folder = raw.folder !== undefined && raw.folder !== null, file = raw.file !== undefined && raw.file !== null;
  const unsupported = (raw.remoteItem !== undefined && raw.remoteItem !== null) || (raw.package !== undefined && raw.package !== null) || (!folder && !file);
  if (folder) object(raw.folder); if (file) object(raw.file);
  const size = raw.size === undefined && (folder || unsupported) ? 0 : raw.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return fail("CLOUD_RESPONSE_INVALID");
  if (raw.eTag !== undefined && (typeof raw.eTag !== "string" || raw.eTag.length > 256 || CONTROL.test(raw.eTag))) return fail("CLOUD_RESPONSE_INVALID");
  const modified = typeof raw.lastModifiedDateTime === "string" && !Number.isNaN(Date.parse(raw.lastModifiedDateTime)) ? new Date(raw.lastModifiedDateTime).toISOString() : null;
  return { id: identifier, name, parentId: parent.id === undefined ? "" : id(parent.id), driveId: parent.driveId === undefined ? "" : id(parent.driveId),
    type: folder ? "directory" : "file", size: folder ? 0 : size, modifiedAt: modified, ...(raw.eTag ? { etag: raw.eTag as string } : {}), unsupported };
}
function writableName(input: string): string {
  const name = cloudFilename(input);
  // Graph's path-addressed create endpoint has additional OneDrive restrictions.
  if (/["*:<>?\/%|]/u.test(name) || name.startsWith("~") || /[. ]$/u.test(name)) return fail("CLOUD_PATH_INVALID");
  return name;
}
function strongEtag(item: Item): string {
  if (!item.etag || !/^"[\x21\x23-\x7e]{1,200}"$/u.test(item.etag)) return fail("CLOUD_PRECONDITION_FAILED"); return item.etag;
}
function metadataUrl(identifier: string): string {
  if (identifier === "." || identifier === "..") return fail("CLOUD_PATH_INVALID");
  return `${BASE}/items/${encodeURIComponent(identifier)}?$select=${encodeURIComponent(SELECT)}`;
}
function attached(item: Item, parent: Item, drive: string): void {
  if (item.parentId !== parent.id || item.driveId !== drive || item.id === parent.id) return fail("CLOUD_PATH_INVALID");
}
function supported(item: Item, directory = false): void {
  if (item.unsupported) return fail("CLOUD_UNSUPPORTED");
  if (directory && item.type !== "directory") return fail("CLOUD_PATH_INVALID");
}
function entry(item: Item, parentPath: string): CloudEntry {
  return { name: item.name, path: cloudItemPath(parentPath, item.id), type: item.type, size: item.size, modifiedAt: item.modifiedAt,
    ...(item.etag ? { etag: item.etag } : {}), ...(item.unsupported ? { unsupported: true } : {}) };
}

export function createOneDriveClientTransport(options: OneDriveClientOptions = {}): CloudProviderTransport {
  const request = options.request || cloudRequest, timeoutMs = options.timeoutMs ?? 15_000, maxFileBytes = options.maxFileBytes ?? MAX_FILE, maxConcurrent = options.maxConcurrent ?? 4;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 120_000 || !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > MAX_FILE
    || !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 16) return fail("CLOUD_CONFIG_INVALID");
  let active = 0;
  async function operation<T>(input: CloudConfig, tokens: CloudTokens, write: boolean, work: (context: Context) => Promise<T>): Promise<T> {
    const config = normalizeCloudConfig(input);
    if (config.provider !== "onedrive") return fail("CLOUD_CONFIG_INVALID");
    if (config.folder === "." || config.folder === "..") return fail("CLOUD_PATH_INVALID");
    if (write && config.readOnly) return fail("CLOUD_READ_ONLY");
    if (!tokens || tokens.tokenType !== "Bearer" || typeof tokens.accessToken !== "string" || !tokens.accessToken || tokens.accessToken.length > 65536 || CONTROL.test(tokens.accessToken)) return fail("CLOUD_AUTH_FAILED");
    if (active >= maxConcurrent) return fail("CLOUD_BUSY");
    active++; const deadline = Date.now() + timeoutMs, authorization = `Bearer ${tokens.accessToken}`;
    try {
      const call = async (url: string | URL, opts: CloudHttpOptions = {}): Promise<CloudHttpResponse> => {
        const remaining = deadline - Date.now(); if (remaining <= 0) return fail("CLOUD_TIMEOUT");
        const response = await request(url, { ...opts, timeoutMs: remaining }); if (Date.now() >= deadline) return fail("CLOUD_TIMEOUT"); return response;
      };
      const driveResponse = await call(`${BASE}?$select=id`, { headers: { Authorization: authorization }, policy: "api" });
      if (driveResponse.status !== 200) throw cloudHttpError(driveResponse.status);
      const driveId = id(object(cloudJson(driveResponse)).id);
      const rootResponse = await call(config.folder ? metadataUrl(config.folder) : `${BASE}/root?$select=${encodeURIComponent(SELECT)}`, { headers: { Authorization: authorization }, policy: "api" });
      if (rootResponse.status !== 200) throw cloudHttpError(rootResponse.status);
      const root = parseItem(cloudJson(rootResponse)); supported(root, true);
      if ((config.folder && root.id !== config.folder) || root.driveId && root.driveId !== driveId) return fail("CLOUD_PATH_INVALID");
      return await work({ config, authorization, deadline, driveId, root, request: call });
    } catch (error) { if (error instanceof CloudClientError) throw error; return fail("CLOUD_OPERATION_FAILED"); }
    finally { active--; }
  }
  async function get(context: Context, identifier: string): Promise<Item> {
    const result = await context.request(metadataUrl(identifier), { headers: { Authorization: context.authorization }, policy: "api" });
    if (result.status !== 200) throw cloudHttpError(result.status);
    const item = parseItem(cloudJson(result)); if (item.id !== identifier) return fail("CLOUD_RESPONSE_INVALID"); return item;
  }
  async function walk(context: Context, identifiers: string[], directory = false): Promise<{ item: Item; trail: CloudTrail[] }> {
    let current = context.root, path = ""; const trail: CloudTrail[] = [], seen = new Set([current.id]);
    for (const identifier of identifiers) {
      supported(current, true); if (seen.has(identifier)) return fail("CLOUD_PATH_INVALID");
      const next = await get(context, identifier); attached(next, current, context.driveId); seen.add(next.id);
      path = cloudItemPath(path, next.id); trail.push({ name: next.name, path }); current = next;
    }
    supported(current, directory); return { item: current, trail };
  }
  async function children(context: Context, parent: Item): Promise<Item[]> {
    const first = new URL(`${BASE}/items/${encodeURIComponent(parent.id)}/children`); first.searchParams.set("$select", SELECT); first.searchParams.set("$top", "200");
    let next: URL | null = first; const seenPages = new Set<string>(), seenIds = new Set<string>(), items: Item[] = [];
    while (next) {
      if (seenPages.size >= 100 || seenPages.has(next.href)) return fail("CLOUD_OUTPUT_LIMIT"); seenPages.add(next.href);
      const response = await context.request(next, { headers: { Authorization: context.authorization }, policy: "api" }); if (response.status !== 200) throw cloudHttpError(response.status);
      const data = object(cloudJson(response)); if (!Array.isArray(data.value)) return fail("CLOUD_RESPONSE_INVALID");
      for (const raw of data.value) {
        const item = parseItem(raw); attached(item, parent, context.driveId); if (seenIds.has(item.id)) return fail("CLOUD_RESPONSE_INVALID"); seenIds.add(item.id); items.push(item);
        if (items.length > 5000) return fail("CLOUD_OUTPUT_LIMIT");
      }
      if (data["@odata.nextLink"] === undefined) { next = null; continue; }
      if (typeof data["@odata.nextLink"] !== "string" || (data["@odata.nextLink"] as string).length > 8192) return fail("CLOUD_RESPONSE_INVALID");
      let candidate: URL; try { candidate = new URL(data["@odata.nextLink"] as string); } catch { return fail("CLOUD_RESPONSE_INVALID"); }
      if (candidate.origin !== first.origin || candidate.pathname !== first.pathname || candidate.username || candidate.password || candidate.hash
        || [...candidate.searchParams.keys()].some(key => !["$select", "$top", "$skiptoken", "$orderby"].includes(key.toLowerCase()))) return fail("CLOUD_HOST_FORBIDDEN");
      next = candidate;
    }
    return items;
  }
  async function absent(context: Context, parent: Item, name: string, except = ""): Promise<void> {
    const folded = name.normalize("NFC").toLocaleLowerCase("en-US");
    if ((await children(context, parent)).some(item => item.id !== except && item.name.normalize("NFC").toLocaleLowerCase("en-US") === folded)) return fail("CLOUD_TARGET_EXISTS");
  }
  async function fileRequest(context: Context, url: string | URL, options: CloudHttpOptions): Promise<CloudHttpResponse> {
    try { return await context.request(url, { ...options, responseLimit: maxFileBytes }); }
    catch (error) { if (error instanceof CloudClientError && error.code === "CLOUD_OUTPUT_LIMIT") return fail("CLOUD_FILE_TOO_LARGE"); throw error; }
  }
  return {
    async probe(config, tokens) { await operation(config, tokens, false, async () => undefined); return { ok: true, checkedAt: new Date().toISOString() }; },
    async list(config, tokens, path): Promise<CloudListing> {
      const decoded = decodeCloudPath(path);
      return operation(config, tokens, false, async context => { const location = await walk(context, decoded.ids, true); return { entries: (await children(context, location.item)).map(item => entry(item, path)), trail: location.trail }; });
    },
    async download(config, tokens, path) {
      const decoded = decodeCloudPath(path, { allowEmpty: false });
      return operation(config, tokens, false, async context => {
        const location = await walk(context, decoded.ids); if (location.item.type !== "file") return fail("CLOUD_UNSUPPORTED"); if (location.item.size > maxFileBytes) return fail("CLOUD_FILE_TOO_LARGE");
        const response = await fileRequest(context, `${BASE}/items/${encodeURIComponent(location.item.id)}/content`, { headers: { Authorization: context.authorization, "If-Match": strongEtag(location.item) }, policy: "api" });
        let content = response;
        if (response.status === 302) {
          let target: URL; try { target = new URL(response.headers.location || ""); } catch { return fail("CLOUD_REDIRECT_REJECTED"); }
          if (target.protocol !== "https:" || target.username || target.password || target.hash || target.port && target.port !== "443"
            || !(target.hostname.endsWith(".files.1drv.com") || target.hostname.endsWith(".sharepoint.com"))) return fail("CLOUD_REDIRECT_REJECTED");
          // A Graph download location is preauthenticated. Never forward the
          // access token, cookies or metadata headers to the download host.
          content = await fileRequest(context, target, { policy: "download" });
        }
        if (content.status !== 200) throw cloudHttpError(content.status); if (content.bytes.length > maxFileBytes) return fail("CLOUD_FILE_TOO_LARGE");
        if (content.bytes.length !== location.item.size) return fail("CLOUD_PRECONDITION_FAILED");
        const current = await get(context, location.item.id); if (current.etag !== location.item.etag || current.parentId !== location.item.parentId || current.driveId !== context.driveId || current.unsupported || current.type !== "file") return fail("CLOUD_PRECONDITION_FAILED");
        return content.bytes;
      });
    },
    async upload(config, tokens, path, bytes) {
      const decoded = decodeCloudPath(path, { target: true, allowEmpty: false }), name = writableName(decoded.name!);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFileBytes) return fail("CLOUD_FILE_TOO_LARGE");
      await operation(config, tokens, true, async context => {
        const parent = (await walk(context, decoded.ids, true)).item; await absent(context, parent, name);
        const url = new URL(`${BASE}/items/${encodeURIComponent(parent.id)}:/${encodeURIComponent(name)}:/content`); url.searchParams.set("@microsoft.graph.conflictBehavior", "fail");
        const response = await context.request(url, { method: "PUT", body: bytes, headers: { Authorization: context.authorization, "Content-Type": "application/octet-stream", "If-None-Match": "*" }, policy: "api" });
        if (response.status !== 201) throw cloudHttpError(response.status); const created = await get(context, id(object(cloudJson(response)).id)); attached(created, parent, context.driveId);
        if (created.name !== name || created.type !== "file" || created.unsupported || created.size !== bytes.byteLength) return fail("CLOUD_RESPONSE_INVALID");
      });
    },
    async mkdir(config, tokens, path) {
      const decoded = decodeCloudPath(path, { target: true, allowEmpty: false }), name = writableName(decoded.name!);
      await operation(config, tokens, true, async context => {
        const parent = (await walk(context, decoded.ids, true)).item; await absent(context, parent, name);
        const response = await context.request(`${BASE}/items/${encodeURIComponent(parent.id)}/children`, { method: "POST", body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }), headers: { Authorization: context.authorization, "Content-Type": "application/json" }, policy: "api" });
        if (response.status !== 201) throw cloudHttpError(response.status); const created = await get(context, id(object(cloudJson(response)).id)); attached(created, parent, context.driveId);
        if (created.name !== name || created.type !== "directory" || created.unsupported) return fail("CLOUD_RESPONSE_INVALID");
      });
    },
    async rename(config, tokens, from, to) {
      const source = decodeCloudPath(from, { allowEmpty: false }), target = decodeCloudPath(to, { target: true, allowEmpty: false }), name = writableName(target.name!);
      if (cloudParentPath(from) !== cloudParentPath(to, true)) return fail("CLOUD_UNSUPPORTED");
      await operation(config, tokens, true, async context => {
        const item = (await walk(context, source.ids)).item, parent = (await walk(context, target.ids, true)).item; await absent(context, parent, name, item.id);
        const url = new URL(`${BASE}/items/${encodeURIComponent(item.id)}`); url.searchParams.set("@microsoft.graph.conflictBehavior", "fail");
        const response = await context.request(url, { method: "PATCH", body: JSON.stringify({ name }), headers: { Authorization: context.authorization, "Content-Type": "application/json", "If-Match": strongEtag(item) }, policy: "api" });
        if (response.status !== 200) throw cloudHttpError(response.status);
        if (id(object(cloudJson(response)).id) !== item.id) return fail("CLOUD_RESPONSE_INVALID");
        const changed = await get(context, item.id); attached(changed, parent, context.driveId);
        if (changed.id !== item.id || changed.name !== name || changed.unsupported || changed.type !== item.type) return fail("CLOUD_RESPONSE_INVALID");
      });
    },
    async remove(config, tokens, path, kind) {
      const decoded = decodeCloudPath(path, { allowEmpty: false }); if (kind === "directory") return fail("CLOUD_DIRECTORY_DELETE_UNSUPPORTED"); if (kind !== "file") return fail("CLOUD_CONFIG_INVALID");
      await operation(config, tokens, true, async context => {
        const item = (await walk(context, decoded.ids)).item; if (item.type !== "file") return fail("CLOUD_DIRECTORY_DELETE_UNSUPPORTED");
        const response = await context.request(`${BASE}/items/${encodeURIComponent(item.id)}`, { method: "DELETE", headers: { Authorization: context.authorization, "If-Match": strongEtag(item) }, policy: "api" });
        if (response.status !== 204) throw cloudHttpError(response.status);
      });
    },
  };
}
export const oneDriveClientTransport = createOneDriveClientTransport();
export default oneDriveClientTransport;
