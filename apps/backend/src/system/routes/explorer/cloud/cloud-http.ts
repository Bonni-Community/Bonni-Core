import type { CloudErrorCode } from "./cloud-contracts.js";
import { CloudClientError } from "./cloud-contracts.js";
import { request as httpsRequest } from "node:https";
import { checkServerIdentity } from "node:tls";
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveTransferAddress } from "../transfer/transfer-common.js";
export type CloudHttpOptions = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; responseLimit?: number; timeoutMs?: number; policy?: "api" | "oauth" | "download" };
export type CloudHttpResponse = { status: number; headers: Record<string, string>; bytes: Buffer };
export type CloudHttpClient = (url: string | URL, options?: CloudHttpOptions) => Promise<CloudHttpResponse>;
export function cloudHttpError(status: number): CloudClientError {
 const code: CloudErrorCode = status === 401 ? "CLOUD_AUTH_FAILED" : status === 403 ? "CLOUD_ACCESS_DENIED" : status === 404 ? "CLOUD_NOT_FOUND"
  : status === 409 ? "CLOUD_TARGET_EXISTS" : status === 412 ? "CLOUD_PRECONDITION_FAILED" : status === 413 ? "CLOUD_FILE_TOO_LARGE"
   : status === 429 ? "CLOUD_RATE_LIMITED" : status >= 300 && status < 400 ? "CLOUD_REDIRECT_REJECTED" : "CLOUD_OPERATION_FAILED";
 return new CloudClientError(code);
}
export function cloudJson<T = Record<string, unknown>>(response: CloudHttpResponse): T {
 try { const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.bytes)); if (!value || typeof value !== "object") throw new Error(); return value as T; }
 catch { throw new CloudClientError("CLOUD_RESPONSE_INVALID"); }
}
type Budget = { deadline: number; controller: AbortController };
const budgets = new AsyncLocalStorage<Budget>();
let active = 0;
/** One bounded context also cancels sockets and prevents any late follow-up request. */
export async function runCloudOperation<T>(work: () => Promise<T>, timeoutMs = 30_000): Promise<T> {
 if (!Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 120_000) throw new CloudClientError("CLOUD_CONFIG_INVALID");
 if (active >= 4) throw new CloudClientError("CLOUD_BUSY");
 active++; const context = { deadline: Date.now() + timeoutMs, controller: new AbortController() };
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  return await budgets.run(context, () => Promise.race([work(), new Promise<never>((_, reject) => {
   timer = setTimeout(() => { context.controller.abort(); reject(new CloudClientError("CLOUD_TIMEOUT")); }, timeoutMs);
  })]));
 } finally { clearTimeout(timer); context.controller.abort(); active--; }
}
const API_HOSTS = new Set(["graph.microsoft.com", "www.googleapis.com", "api.dropboxapi.com", "content.dropboxapi.com", "api.box.com", "upload.box.com"]);
const OAUTH_HOSTS = new Set(["login.microsoftonline.com", "oauth2.googleapis.com", "api.dropboxapi.com", "api.box.com"]);
export type CloudHttpClientOptions = {
 lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
 testOnly?: { allowLoopback: boolean; ca?: string | Buffer; hosts?: string[] };
};
export function isCloudDownloadUrl(input: unknown): boolean {
 try {
  const url = new URL(String(input)), host = url.hostname.toLowerCase();
  return url.protocol === "https:" && !url.username && !url.password && !url.hash && (!url.port || url.port === "443")
   && ["files.1drv.com", "sharepoint.com", "boxcloud.com"].some(suffix => host.endsWith(`.${suffix}`));
 } catch { return false; }
}
function publicAddress(address: string): boolean {
 if (address.includes(":")) return /^[23][0-9a-f]{0,3}:/iu.test(address);
 const [a, b] = address.split(".").map(Number);
 return a !== 10 && a !== 127 && !(a === 172 && b! >= 16 && b! <= 31) && !(a === 192 && b === 168);
}
export function createCloudHttpClient(options: CloudHttpClientOptions = {}): CloudHttpClient {
 return async (input, init = {}) => {
  const context = budgets.getStore();
  const check = () => { if (context?.controller.signal.aborted || context && Date.now() >= context.deadline) throw new CloudClientError("CLOUD_TIMEOUT"); };
  check(); let url: URL;
  try { url = new URL(input); } catch { throw new CloudClientError("CLOUD_HOST_FORBIDDEN"); }
  const policy = init.policy ?? "api", host = url.hostname.toLowerCase();
  const fixture = options.testOnly?.allowLoopback === true && (options.testOnly.hosts ?? []).includes(host);
  const allowed = policy === "download" ? isCloudDownloadUrl(url.href) : (policy === "oauth" ? OAUTH_HOSTS : API_HOSTS).has(host);
  if ((!allowed && !fixture) || url.protocol !== "https:" || url.username || url.password || url.hash || url.port && url.port !== "443" && !fixture)
   throw new CloudClientError("CLOUD_HOST_FORBIDDEN");
  const headers = { ...init.headers };
  if (Object.entries(headers).some(([key, value]) => /[\r\n\u0000]/u.test(key + value) || /^(host|proxy-authorization|connection)$/iu.test(key)
   || policy === "download" && /^(authorization|cookie|cookie2)$/iu.test(key))) throw new CloudClientError("CLOUD_HOST_FORBIDDEN");
  const timeoutMs = Math.min(init.timeoutMs ?? 15_000, context ? context.deadline - Date.now() : 60_000);
  const maximum = init.responseLimit ?? 2 * 1024 * 1024;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 || !Number.isInteger(maximum) || maximum < 0 || maximum > 25 * 1024 * 1024)
   throw new CloudClientError("CLOUD_CONFIG_INVALID");
  const deadline = Date.now() + timeoutMs;
  let address;
  try { address = await resolveTransferAddress(host, deadline, options); }
  catch (error) {
   const code = (error as { code?: string })?.code;
   throw new CloudClientError(code === "TRANSFER_HOST_FORBIDDEN" ? "CLOUD_HOST_FORBIDDEN" : "CLOUD_DNS_FAILED");
  }
  check(); if (Date.now() >= deadline) throw new CloudClientError("CLOUD_TIMEOUT");
  if (!fixture && !publicAddress(address.address)) throw new CloudClientError("CLOUD_HOST_FORBIDDEN");
  const body = init.body === undefined ? undefined : typeof init.body === "string" ? Buffer.from(init.body, "utf8") : Buffer.from(init.body);
  if (body && body.length > 27 * 1024 * 1024) throw new CloudClientError("CLOUD_FILE_TOO_LARGE");
  return new Promise<CloudHttpResponse>((resolve, reject) => {
   let finished = false, timer: ReturnType<typeof setTimeout> | undefined;
   const finish = (error?: CloudClientError, result?: CloudHttpResponse) => {
    if (finished) return; finished = true; clearTimeout(timer); context?.controller.signal.removeEventListener("abort", abort);
    if (error) reject(error); else resolve(result!);
   };
   const req = httpsRequest(url, { method: init.method ?? "GET", agent: false, rejectUnauthorized: true, minVersion: "TLSv1.2", maxHeaderSize: 16 * 1024,
    servername: host, family: address.family, lookup: (_name, _settings, callback) => callback(null, address.address, address.family),
    ...(options.testOnly?.ca ? { ca: options.testOnly.ca } : {}), checkServerIdentity: (_server, certificate) => checkServerIdentity(host, certificate),
    headers: { Accept: "application/json", "Accept-Encoding": "identity", ...headers, ...(body ? { "Content-Length": String(body.length) } : {}) },
   }, response => {
    const status = response.statusCode || 0, responseHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(response.headers)) if (typeof value === "string") responseHeaders[key.toLowerCase()] = value;
    // Redirects are returned as headers only; adapters validate the signed URL
    // and make an explicit new request without an Authorization header.
    if (status >= 300 && status < 400) { finish(undefined, { status, headers: responseHeaders, bytes: Buffer.alloc(0) }); response.destroy(); return; }
    if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") { finish(new CloudClientError("CLOUD_RESPONSE_INVALID")); response.destroy(); return; }
    const length = response.headers["content-length"];
    if (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > maximum)) { finish(new CloudClientError("CLOUD_OUTPUT_LIMIT")); response.destroy(); return; }
    let bytes = 0; const chunks: Buffer[] = [];
    response.on("data", (value: Buffer | string) => { const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value); bytes += chunk.length;
     if (bytes > maximum) { finish(new CloudClientError("CLOUD_OUTPUT_LIMIT")); response.destroy(); return; } chunks.push(chunk);
    });
    response.on("aborted", () => finish(new CloudClientError("CLOUD_NETWORK_FAILED")));
    response.on("error", () => finish(new CloudClientError("CLOUD_NETWORK_FAILED")));
    response.on("end", () => finish(undefined, { status, headers: responseHeaders, bytes: Buffer.concat(chunks, bytes) }));
   });
   const abort = () => { finish(new CloudClientError("CLOUD_TIMEOUT")); req.destroy(); };
   context?.controller.signal.addEventListener("abort", abort, { once: true });
   timer = setTimeout(abort, Math.max(1, deadline - Date.now()));
   req.on("error", (error: NodeJS.ErrnoException) => finish(new CloudClientError(/TLS|CERT|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/u.test(error.code ?? "") ? "CLOUD_TLS_FAILED" : "CLOUD_NETWORK_FAILED")));
   if (context?.controller.signal.aborted) abort(); else req.end(body);
  });
 };
}
export const cloudRequest: CloudHttpClient = createCloudHttpClient();
