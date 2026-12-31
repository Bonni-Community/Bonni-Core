import { request as httpsRequest } from "node:https";
import { checkServerIdentity } from "node:tls";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { TextDecoder } from "node:util";
import { SaxesParser } from "saxes";
import { NextcloudClientError, type NextcloudConfig, type NextcloudEntry, type NextcloudErrorCode, type NextcloudTransport } from "./nextcloud-contracts.js";

export { NextcloudClientError } from "./nextcloud-contracts.js";
export type { NextcloudConfig, NextcloudEntry, NextcloudTransport } from "./nextcloud-contracts.js";

const CONTROL = /[\u0000-\u001f\u007f]/u;
const ENCODED_PATH_ESCAPE = /%(?:25)*(?:2e|2f|5c|00|0a|0d)/iu;
const PROPFIND = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/></d:prop></d:propfind>');
const fail = (code: NextcloudErrorCode): never => { throw new NextcloudClientError(code); };
function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("NEXTCLOUD_CONFIG_INVALID");
  return input as Record<string, unknown>;
}
function text(input: unknown, maximum: number, allowEmpty = false): string {
  if (typeof input !== "string") return fail("NEXTCLOUD_CONFIG_INVALID");
  const value = input.trim();
  if ((!allowEmpty && !value) || value.length > maximum || CONTROL.test(value)) return fail("NEXTCLOUD_CONFIG_INVALID");
  return value;
}

/** Provider paths are always relative '/' paths, independent of address display. */
export function normalizeNextcloudPath(input: unknown, { allowEmpty = true }: { allowEmpty?: boolean } = {}): string {
  if (typeof input !== "string" || Buffer.byteLength(input, "utf8") > 2048 || CONTROL.test(input) || input.includes("\\")) return fail("NEXTCLOUD_PATH_INVALID");
  if (!input && allowEmpty) return "";
  if (!input || input.startsWith("/") || input.endsWith("/")) return fail("NEXTCLOUD_PATH_INVALID");
  for (const component of input.split("/")) {
    if (!component || component === "." || component === ".." || ENCODED_PATH_ESCAPE.test(component) || Buffer.byteLength(component, "utf8") > 255) return fail("NEXTCLOUD_PATH_INVALID");
  }
  return input;
}

function decodeUrlPath(raw: string, code: NextcloudErrorCode): string[] {
  if (!raw.startsWith("/") || raw.includes("\\") || CONTROL.test(raw)) return fail(code);
  const parts = raw.split("/").slice(1);
  if (parts.at(-1) === "") parts.pop();
  return parts.map(part => {
    let value: string;
    try { value = decodeURIComponent(part); } catch { return fail(code); }
    // Reject both encoded separators/dot segments and their double-encoded
    // forms before URL() can normalize a traversal away.
    if (!value || value === "." || value === ".." || /[\/\\]/u.test(value) || CONTROL.test(value)
      || ENCODED_PATH_ESCAPE.test(value) || Buffer.byteLength(value, "utf8") > 255) return fail(code);
    return value;
  });
}
const encodeParts = (parts: string[]) => `/${parts.map(value => encodeURIComponent(value)).join("/")}`;

function endpoint(input: unknown): URL {
  const value = text(input, 2048);
  const match = /^https:\/\/([^/?#]+)([^?#]*)$/iu.exec(value);
  if (!match) return fail("NEXTCLOUD_CONFIG_INVALID");
  const parts = decodeUrlPath(match[2] || "/", "NEXTCLOUD_CONFIG_INVALID");
  let url: URL;
  try { url = new URL(value); } catch { return fail("NEXTCLOUD_CONFIG_INVALID"); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) return fail("NEXTCLOUD_CONFIG_INVALID");
  url.pathname = `${encodeParts(parts).replace(/\/$/u, "")}/`;
  return url;
}
function credential(input: unknown, maximum: number, username = false): string {
  if (typeof input !== "string" || !input || input.length > maximum || CONTROL.test(input) || (username && input.includes(":"))) return fail("NEXTCLOUD_CREDENTIAL_INVALID");
  return input;
}

export function normalizeNextcloudConfig(input: unknown): NextcloudConfig {
  const source = record(input), credentials = record(source.credentials);
  const username = credential(credentials.username, 255, true), password = credential(credentials.password, 4096);
  const server = endpoint(source.server), mode = source.mode === undefined ? "auto" : source.mode;
  if (mode !== "auto" && mode !== "manual") return fail("NEXTCLOUD_CONFIG_INVALID");
  const explicit = source.webdavUrl !== undefined && source.webdavUrl !== "";
  if (mode === "manual" && !explicit) return fail("NEXTCLOUD_CONFIG_INVALID");
  const webdav = explicit ? endpoint(source.webdavUrl) : endpoint(`${server.href}remote.php/dav/files/${encodeURIComponent(username)}/`);
  if (webdav.origin !== server.origin) return fail("NEXTCLOUD_CONFIG_INVALID");
  if (source.readOnly !== undefined && typeof source.readOnly !== "boolean") return fail("NEXTCLOUD_CONFIG_INVALID");
  const folder = normalizeNextcloudPath(source.folder === undefined ? "" : source.folder);
  if (Buffer.byteLength(`${webdav.pathname}${folder}`, "utf8") > 4096) return fail("NEXTCLOUD_PATH_INVALID");
  return { name: text(source.name, 100), server: server.href, mode, webdavUrl: webdav.href, folder,
    readOnly: source.readOnly !== false, credentials: { username, password } };
}

type Address = { address: string; family: number };
export type NextcloudClientOptions = {
  lookup?: (hostname: string) => Promise<Address[]>;
  /** Constructor-only fixture policy. Never populated from config, JSON or environment. */
  testOnly?: { allowLoopback: boolean; ca?: string | Buffer };
  timeoutMs?: number;
  maxFileBytes?: number;
  maxXmlBytes?: number;
  maxConcurrent?: number;
};
type Ipv6 = [number, number, number, number, number, number, number, number];
function ipv6Words(input: string): Ipv6 | null {
  let value = input.toLowerCase();
  if (value.includes("%")) return null;
  if (value.includes(".")) {
    const index = value.lastIndexOf(":"), tail = value.slice(index + 1);
    if (isIP(tail) !== 4) return null;
    const [a, b, c, d] = tail.split(".").map(Number) as [number, number, number, number];
    value = `${value.slice(0, index)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const pieces = value.split("::"), left = pieces[0] ? pieces[0].split(":") : [], right = pieces[1] ? pieces[1].split(":") : [];
  const gap = 8 - left.length - right.length;
  if (pieces.length > 2 || (pieces.length === 1 && gap !== 0) || (pieces.length === 2 && gap < 1)) return null;
  const values = [...left, ...Array(pieces.length === 2 ? gap : 0).fill("0"), ...right].map(word => Number.parseInt(word, 16));
  return values.length === 8 && values.every(word => Number.isInteger(word) && word >= 0 && word <= 65535) ? values as Ipv6 : null;
}
function allowedAddress(address: string, allowLoopback: boolean): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number, number, number];
    if (a === 127) return allowLoopback;
    return !(a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
      || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)));
  }
  if (isIP(address) !== 6) return false;
  const words = ipv6Words(address);
  if (!words) return false;
  if (words.slice(0, 7).every(value => value === 0) && words[7] === 1) return allowLoopback;
  if (words.slice(0, 5).every(value => value === 0) && words[5] === 0xffff) return allowedAddress(`${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`, allowLoopback);
  return (words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xe000) === 0x2000;
}

type XmlNode = { uri: string; local: string; text: string; children: XmlNode[] };
const children = (node: XmlNode, local: string) => node.children.filter(child => child.uri === "DAV:" && child.local === local);
function one(node: XmlNode, local: string, required = true): XmlNode | undefined {
  const matching = children(node, local);
  if (matching.length > 1 || (required && matching.length !== 1)) return fail("NEXTCLOUD_XML_INVALID");
  return matching[0];
}
function leaf(node: XmlNode): string {
  if (node.children.length) return fail("NEXTCLOUD_XML_INVALID");
  return node.text.trim();
}
function statusCode(value: string): number {
  const match = /^HTTP\/[12](?:\.[01])? ([1-5][0-9]{2})(?: [^\r\n]*)?$/u.exec(value);
  if (!match) return fail("NEXTCLOUD_XML_INVALID");
  return Number(match[1]);
}
function httpError(status: number, exists = false): NextcloudClientError {
  const code: NextcloudErrorCode = status >= 300 && status < 400 ? "NEXTCLOUD_REDIRECT_REJECTED"
    : status === 401 ? "NEXTCLOUD_AUTH_FAILED" : status === 403 ? "NEXTCLOUD_ACCESS_DENIED"
      : status === 404 ? "NEXTCLOUD_NOT_FOUND" : status === 412 ? (exists ? "NEXTCLOUD_TARGET_EXISTS" : "NEXTCLOUD_PRECONDITION_FAILED")
        : status === 423 ? "NEXTCLOUD_PRECONDITION_FAILED" : status === 413 ? "NEXTCLOUD_FILE_TOO_LARGE" : "NEXTCLOUD_OPERATION_FAILED";
  return new NextcloudClientError(code);
}
function parseXml(bytes: Buffer): XmlNode {
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return fail("NEXTCLOUD_XML_INVALID"); }
  const stack: XmlNode[] = []; let root: XmlNode | undefined, nodes = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", () => fail("NEXTCLOUD_XML_INVALID"));
  parser.on("doctype", () => fail("NEXTCLOUD_XML_INVALID"));
  parser.on("processinginstruction", () => fail("NEXTCLOUD_XML_INVALID"));
  parser.on("xmldecl", declaration => { if (declaration.encoding && !/^utf-8$/iu.test(declaration.encoding)) fail("NEXTCLOUD_XML_INVALID"); });
  parser.on("opentag", tag => {
    if (++nodes > 50_000 || stack.length >= 32 || Object.keys(tag.attributes).length > 32
      || Object.values(tag.attributes).some(attribute => attribute.uri === "http://www.w3.org/XML/1998/namespace" && attribute.local === "base")) fail("NEXTCLOUD_XML_INVALID");
    const node: XmlNode = { uri: tag.uri, local: tag.local, text: "", children: [] };
    const parent = stack.at(-1);
    if (parent) parent.children.push(node); else if (root) fail("NEXTCLOUD_XML_INVALID"); else root = node;
    stack.push(node);
  });
  parser.on("text", value => { const node = stack.at(-1); if (node) node.text += value; else if (value.trim()) fail("NEXTCLOUD_XML_INVALID"); });
  parser.on("cdata", value => { const node = stack.at(-1); if (!node) fail("NEXTCLOUD_XML_INVALID"); else node.text += value; });
  parser.on("closetag", () => { stack.pop(); });
  try { parser.write(source).close(); } catch { return fail("NEXTCLOUD_XML_INVALID"); }
  if (!root || root.uri !== "DAV:" || root.local !== "multistatus" || stack.length) return fail("NEXTCLOUD_XML_INVALID");
  return root;
}

function rootParts(config: NextcloudConfig): string[] {
  return [...decodeUrlPath(new URL(config.webdavUrl).pathname, "NEXTCLOUD_CONFIG_INVALID"), ...(config.folder ? config.folder.split("/") : [])];
}
function urlFor(config: NextcloudConfig, relative: string, collection = false): URL {
  normalizeNextcloudPath(relative);
  const result = new URL(config.webdavUrl);
  const encoded = encodeParts([...rootParts(config), ...(relative ? relative.split("/") : [])]);
  result.pathname = collection && !encoded.endsWith("/") ? `${encoded}/` : encoded;
  return result;
}
function hrefPath(href: string, config: NextcloudConfig, requested: URL): string {
  if (!href || CONTROL.test(href) || href.includes("\\") || href.startsWith("//")) return fail("NEXTCLOUD_HREF_FORBIDDEN");
  let url: URL;
  try {
    const rawPath = /^https:\/\/[^/?#]+([^?#]*)/iu.exec(href)?.[1] ?? href.split(/[?#]/u)[0]!;
    decodeUrlPath(rawPath.startsWith("/") ? rawPath : `/${rawPath}`, "NEXTCLOUD_HREF_FORBIDDEN");
    url = new URL(href, requested);
  } catch { return fail("NEXTCLOUD_HREF_FORBIDDEN"); }
  if (url.origin !== new URL(config.server).origin || url.username || url.password || url.search || url.hash) return fail("NEXTCLOUD_HREF_FORBIDDEN");
  const parts = decodeUrlPath(url.pathname, "NEXTCLOUD_HREF_FORBIDDEN"), prefix = rootParts(config);
  if (parts.length < prefix.length || prefix.some((part, index) => part !== parts[index])) return fail("NEXTCLOUD_HREF_FORBIDDEN");
  const relative = parts.slice(prefix.length).join("/");
  return normalizeNextcloudPath(relative);
}

function parseEntries(bytes: Buffer, config: NextcloudConfig, requested: URL, relative: string, depth: 0 | 1): NextcloudEntry[] {
  const root = parseXml(bytes), responses = children(root, "response"), result: NextcloudEntry[] = [], seen = new Set<string>();
  if (!responses.length || responses.length > 5001 || root.children.some(child => child.uri !== "DAV:" || !["response", "responsedescription"].includes(child.local))) return fail("NEXTCLOUD_XML_INVALID");
  for (const response of responses) {
    const href = leaf(one(response, "href")!), path = hrefPath(href, config, requested);
    if (seen.has(path)) return fail("NEXTCLOUD_XML_INVALID"); seen.add(path);
    const directStatus = one(response, "status", false);
    if (directStatus) { const status = statusCode(leaf(directStatus)); if (status < 200 || status >= 300) throw httpError(status); }
    const properties = new Map<string, XmlNode>();
    for (const propstat of children(response, "propstat")) {
      const status = statusCode(leaf(one(propstat, "status")!)), prop = one(propstat, "prop")!;
      if (status < 200 || status >= 300) continue;
      for (const node of prop.children) {
        if (node.uri !== "DAV:") continue;
        if (properties.has(node.local)) return fail("NEXTCLOUD_XML_INVALID");
        properties.set(node.local, node);
      }
    }
    const typeNode = properties.get("resourcetype");
    if (!typeNode || typeNode.text.trim() || typeNode.children.some(node => node.uri !== "DAV:" || node.local !== "collection")) return fail("NEXTCLOUD_XML_INVALID");
    const directory = children(typeNode, "collection").length > 0;
    let size = 0;
    if (!directory) {
      const sizeNode = properties.get("getcontentlength");
      if (!sizeNode || !/^\d+$/u.test(leaf(sizeNode))) return fail("NEXTCLOUD_XML_INVALID");
      size = Number(leaf(sizeNode)); if (!Number.isSafeInteger(size) || size < 0) return fail("NEXTCLOUD_XML_INVALID");
    }
    const modified = properties.get("getlastmodified"), rawDate = modified ? leaf(modified) : "";
    const etagNode = properties.get("getetag"), etag = etagNode ? leaf(etagNode) : "";
    if (etag.length > 256 || CONTROL.test(etag)) return fail("NEXTCLOUD_XML_INVALID");
    if (path !== relative && (depth === 0 || !path.startsWith(relative ? `${relative}/` : "")
      || path.slice(relative ? relative.length + 1 : 0).includes("/"))) return fail("NEXTCLOUD_HREF_FORBIDDEN");
    result.push({ name: path.split("/").at(-1) || "", path, type: directory ? "directory" : "file", size,
      modifiedAt: rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : null, ...(etag ? { etag } : {}) });
  }
  if (!seen.has(relative)) return fail("NEXTCLOUD_RESPONSE_INVALID");
  return result;
}
function strongEtag(entry: NextcloudEntry): string {
  if (!entry.etag || !/^"[\x21\x23-\x7e]{1,200}"$/u.test(entry.etag)) return fail("NEXTCLOUD_PRECONDITION_REQUIRED");
  return entry.etag;
}
function bounded(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) return fail("NEXTCLOUD_CONFIG_INVALID");
  return value;
}

type HttpResult = { status: number; bytes: Buffer; contentType: string };
type Context = { config: NextcloudConfig; address: Address; deadline: number };
/** Authenticated, pinned HTTPS WebDAV requests. Redirects and proxy environment variables are never followed. */
export function createNextcloudClientTransport(options: NextcloudClientOptions = {}): NextcloudTransport {
  const timeoutMs = bounded(options.timeoutMs, 15_000, 10, 120_000), maxConcurrent = bounded(options.maxConcurrent, 4, 1, 16);
  const maxFileBytes = bounded(options.maxFileBytes, 25 * 1024 * 1024, 1, 100 * 1024 * 1024), maxXmlBytes = bounded(options.maxXmlBytes, 2 * 1024 * 1024, 256, 8 * 1024 * 1024);
  const lookup = options.lookup || (async hostname => dnsLookup(hostname, { all: true, verbatim: true }));
  let active = 0;
  async function resolve(config: NextcloudConfig, deadline: number): Promise<Address> {
    const hostname = new URL(config.server).hostname.replace(/^\[|\]$/gu, ""); let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }]
        : await Promise.race([lookup(hostname), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new NextcloudClientError("NEXTCLOUD_DNS_FAILED")), Math.max(1, deadline - Date.now())); })]);
      if (!addresses.length || addresses.length > 32 || addresses.some(entry => !allowedAddress(entry.address, options.testOnly?.allowLoopback === true))) return fail("NEXTCLOUD_HOST_FORBIDDEN");
      return { address: addresses[0]!.address, family: isIP(addresses[0]!.address) };
    } catch (error) { if (error instanceof NextcloudClientError) throw error; return fail("NEXTCLOUD_DNS_FAILED"); }
    finally { clearTimeout(timer); }
  }
  async function request(context: Context, method: string, url: URL, headers: Record<string, string>, body?: Uint8Array, binary = false): Promise<HttpResult> {
    if (url.origin !== new URL(context.config.server).origin) return fail("NEXTCLOUD_HREF_FORBIDDEN");
    const remaining = context.deadline - Date.now(); if (remaining <= 0) return fail("NEXTCLOUD_TIMEOUT");
    const hostname = url.hostname.replace(/^\[|\]$/gu, ""), limit = binary ? maxFileBytes : maxXmlBytes;
    return new Promise<HttpResult>((resolveResult, reject) => {
      let completed = false; let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (error?: NextcloudClientError, value?: HttpResult) => { if (completed) return; completed = true; clearTimeout(timer); if (error) reject(error); else resolveResult(value!); };
      const authorization = Buffer.from(`${context.config.credentials.username}:${context.config.credentials.password}`, "utf8").toString("base64");
      const req = httpsRequest(url, { method, agent: false, rejectUnauthorized: true, minVersion: "TLSv1.2", maxHeaderSize: 16 * 1024,
        ...(isIP(hostname) ? {} : { servername: hostname }),
        ...(options.testOnly?.ca ? { ca: options.testOnly.ca } : {}),
        checkServerIdentity: (_server, certificate) => checkServerIdentity(hostname, certificate),
        // A nonzero family disables Node's dual-family address selection;
        // lookup returns only the single already-validated address.
        family: context.address.family,
        lookup: (_host, _settings, callback) => callback(null, context.address.address, context.address.family),
        headers: { Authorization: `Basic ${authorization}`, Accept: binary ? "application/octet-stream" : "application/xml", "Accept-Encoding": "identity",
          "Content-Length": String(body?.byteLength || 0), ...headers } }, response => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400) { done(new NextcloudClientError("NEXTCLOUD_REDIRECT_REJECTED")); response.destroy(); return; }
        if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") { done(new NextcloudClientError("NEXTCLOUD_RESPONSE_INVALID")); response.destroy(); return; }
        const length = response.headers["content-length"];
        if (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > limit)) { done(new NextcloudClientError(binary ? "NEXTCLOUD_FILE_TOO_LARGE" : "NEXTCLOUD_OUTPUT_LIMIT")); response.destroy(); return; }
        const chunks: Buffer[] = []; let size = 0;
        response.on("data", (value: Buffer | string) => {
          const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value); size += chunk.length;
          if (size > limit) { done(new NextcloudClientError(binary ? "NEXTCLOUD_FILE_TOO_LARGE" : "NEXTCLOUD_OUTPUT_LIMIT")); response.destroy(); return; }
          chunks.push(chunk);
        });
        response.on("aborted", () => done(new NextcloudClientError("NEXTCLOUD_NETWORK_FAILED")));
        response.on("error", () => done(new NextcloudClientError("NEXTCLOUD_NETWORK_FAILED")));
        response.on("end", () => done(undefined, { status, bytes: Buffer.concat(chunks, size), contentType: String(response.headers["content-type"] || "") }));
      });
      timer = setTimeout(() => { done(new NextcloudClientError("NEXTCLOUD_TIMEOUT")); req.destroy(); }, remaining);
      req.on("error", (error: NodeJS.ErrnoException) => {
        const tls = /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/u.test(error.code || "");
        done(new NextcloudClientError(tls ? "NEXTCLOUD_TLS_FAILED" : "NEXTCLOUD_NETWORK_FAILED"));
      });
      req.end(body);
    });
  }
  async function operation<T>(rawConfig: NextcloudConfig, write: boolean, work: (context: Context) => Promise<T>): Promise<T> {
    const config = normalizeNextcloudConfig(rawConfig);
    if (write && config.readOnly) return fail("NEXTCLOUD_READ_ONLY");
    if (active >= maxConcurrent) return fail("NEXTCLOUD_BUSY");
    active++; const deadline = Date.now() + timeoutMs;
    try { return await work({ config, address: await resolve(config, deadline), deadline }); }
    catch (error) {
      if (error instanceof NextcloudClientError) throw new NextcloudClientError(error.code, config.mode === "auto" && ["NEXTCLOUD_NOT_FOUND", "NEXTCLOUD_AUTH_FAILED", "NEXTCLOUD_RESPONSE_INVALID", "NEXTCLOUD_REDIRECT_REJECTED"].includes(error.code));
      return fail("NEXTCLOUD_OPERATION_FAILED");
    } finally { active--; }
  }
  async function properties(context: Context, relative: string, depth: 0 | 1, collection = false): Promise<NextcloudEntry[]> {
    const url = urlFor(context.config, relative, collection), result = await request(context, "PROPFIND", url, { Depth: String(depth), "Content-Type": "application/xml; charset=utf-8" }, PROPFIND);
    if (result.status !== 207) throw httpError(result.status);
    if (!/^(?:application|text)\/xml(?:\s*;|$)/iu.test(result.contentType)) return fail("NEXTCLOUD_RESPONSE_INVALID");
    return parseEntries(result.bytes, context.config, url, relative, depth);
  }
  async function item(context: Context, relative: string): Promise<NextcloudEntry> {
    const entries = await properties(context, relative, 0), entry = entries[0];
    if (!entry || entries.length !== 1 || entry.path !== relative) return fail("NEXTCLOUD_RESPONSE_INVALID");
    return entry;
  }
  return {
    async health() { return { available: true, client: "nextcloud-webdav", version: null }; },
    async probe(config) {
      await operation(config, false, async context => { const entries = await properties(context, "", 0, true); if (entries.length !== 1 || entries[0]?.type !== "directory") fail("NEXTCLOUD_RESPONSE_INVALID"); });
      return { ok: true, checkedAt: new Date().toISOString() };
    },
    async list(config, input) {
      const relative = normalizeNextcloudPath(input);
      return operation(config, false, async context => {
        const entries = await properties(context, relative, 1, true), self = entries.find(entry => entry.path === relative);
        if (self?.type !== "directory") return fail("NEXTCLOUD_RESPONSE_INVALID");
        return entries.filter(entry => entry.path !== relative);
      });
    },
    async download(config, input) {
      const relative = normalizeNextcloudPath(input, { allowEmpty: false });
      return operation(config, false, async context => {
        const entry = await item(context, relative); if (entry.type !== "file") return fail("NEXTCLOUD_RESPONSE_INVALID");
        if (entry.size > maxFileBytes) return fail("NEXTCLOUD_FILE_TOO_LARGE");
        const result = await request(context, "GET", urlFor(context.config, relative), { "If-Match": strongEtag(entry) }, undefined, true);
        if (result.status !== 200) throw httpError(result.status);
        if (result.bytes.length !== entry.size) return fail("NEXTCLOUD_RESPONSE_INVALID");
        return result.bytes;
      });
    },
    async upload(config, input, bytes) {
      const relative = normalizeNextcloudPath(input, { allowEmpty: false });
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFileBytes) return fail("NEXTCLOUD_FILE_TOO_LARGE");
      await operation(config, true, async context => {
        const result = await request(context, "PUT", urlFor(context.config, relative), { "If-None-Match": "*", "Content-Type": "application/octet-stream" }, bytes);
        if (result.status !== 201) throw result.status === 204 ? new NextcloudClientError("NEXTCLOUD_PRECONDITION_FAILED") : httpError(result.status, true);
      });
    },
    async mkdir(config, input) {
      const relative = normalizeNextcloudPath(input, { allowEmpty: false });
      await operation(config, true, async context => {
        const result = await request(context, "MKCOL", urlFor(context.config, relative, true), { "If-None-Match": "*" });
        if (result.status !== 201) throw result.status === 405 ? new NextcloudClientError("NEXTCLOUD_TARGET_EXISTS") : httpError(result.status, true);
      });
    },
    async rename(config, from, to) {
      const source = normalizeNextcloudPath(from, { allowEmpty: false }), target = normalizeNextcloudPath(to, { allowEmpty: false });
      if (source === target || target.startsWith(`${source}/`)) return fail("NEXTCLOUD_PATH_INVALID");
      await operation(config, true, async context => {
        const entry = await item(context, source), result = await request(context, "MOVE", urlFor(context.config, source, entry.type === "directory"),
          { Destination: urlFor(context.config, target, entry.type === "directory").href, Overwrite: "F", "If-Match": strongEtag(entry) });
        if (result.status !== 201) throw result.status === 204 ? new NextcloudClientError("NEXTCLOUD_PRECONDITION_FAILED") : httpError(result.status, true);
      });
    },
    async remove(config, input, kind) {
      const current = normalizeNextcloudConfig(config), relative = normalizeNextcloudPath(input, { allowEmpty: false });
      if (current.readOnly) return fail("NEXTCLOUD_READ_ONLY");
      if (kind === "directory") return fail("NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED");
      if (kind !== "file") return fail("NEXTCLOUD_CONFIG_INVALID");
      await operation(current, true, async context => {
        const entry = await item(context, relative);
        if (entry.type !== "file") return fail("NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED");
        const result = await request(context, "DELETE", urlFor(context.config, relative), { "If-Match": strongEtag(entry) });
        if (result.status !== 204) throw httpError(result.status);
      });
    },
  };
}

export const nextcloudClientTransport = createNextcloudClientTransport();
export default nextcloudClientTransport;
