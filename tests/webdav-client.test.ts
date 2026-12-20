import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createWebdavClientTransport, normalizeWebdavConfig, normalizeWebdavPath, type WebdavClientOptions } from "../apps/backend/dist/system/routes/explorer/webdav/webdav-client.js";
import { WebdavClientError, type WebdavConfig } from "../apps/backend/dist/system/routes/explorer/webdav/webdav-contracts.js";

type Reply = { status?: number; body?: string | Buffer; headers?: Record<string, string>; hang?: boolean };
type Call = { method: string; url: string; headers: IncomingHttpHeaders; bytes: Buffer };
const XML = "application/xml; charset=utf-8";
const escape = (value: string) => value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
const href = (value: string) => value.split("/").map(part => encodeURIComponent(part)).join("/");
const node = (value: string, type: "file" | "directory", size = 0, etag = '"v1"') =>
  `<d:response><d:href>${escape(value)}</d:href><d:propstat><d:prop><d:resourcetype>${type === "directory" ? "<d:collection/>" : ""}</d:resourcetype><d:getcontentlength>${size}</d:getcontentlength><d:getlastmodified>Fri, 18 Dec 2026 12:00:00 GMT</d:getlastmodified><d:getetag>${escape(etag)}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const multi = (...nodes: string[]) => `<?xml version="1.0" encoding="UTF-8"?><d:multistatus xmlns:d="DAV:">${nodes.join("")}</d:multistatus>`;
const config = (server: string, changes: Partial<WebdavConfig> = {}): WebdavConfig => ({ name: "Meine Dateiablage", server,
  mode: "auto", webdavUrl: "", folder: "", readOnly: false, credentials: { username: "Different User@host", password: "Synthetic-Webdav-App-Password" }, ...changes });

async function fixture(t: TestContext, handler: (call: Call) => Reply | Promise<Reply>, options: WebdavClientOptions = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "bonni-webdav-https-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = path.join(directory, "key.pem"), certFile = path.join(directory, "cert.pem");
  // Ephemeral fixture material only, outside the product tree; no PEM key is embedded.
  await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=webdav.test",
    "-addext", "subjectAltName=DNS:webdav.test", "-keyout", keyFile, "-out", certFile], { timeout: 15_000 });
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]), calls: Call[] = [], failures: unknown[] = [];
  const server = createServer({ key, cert }, async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const call: Call = { method: request.method || "", url: request.url || "", headers: request.headers, bytes: Buffer.concat(chunks) }; calls.push(call);
    try { const reply = await handler(call); if (reply.hang || response.destroyed) return; response.writeHead(reply.status ?? 207, { "Content-Type": XML, ...reply.headers }); response.end(reply.body ?? ""); }
    catch (error) { failures.push(error); response.writeHead(500); response.end(); }
  });
  server.on("tlsClientError", () => undefined);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); key.fill(0); assert.deepEqual(failures, []); });
  const lookups: string[] = [];
  const transport = createWebdavClientTransport({ timeoutMs: 2000, testOnly: { allowLoopback: true, ca: cert },
    lookup: async host => { lookups.push(host); return [{ address: "127.0.0.1", family: 4 }]; }, ...options });
  return { origin: `https://webdav.test:${address.port}`, port: address.port, transport, calls, cert, lookups };
}
function generic(error: unknown, code: string): boolean {
  assert.ok(error instanceof WebdavClientError); assert.equal(error.code, code);
  assert.ok(!/Nextcloud|NEXTCLOUD/iu.test(`${error.message}${JSON.stringify(error)}`)); return true;
}

test("generic WebDAV auto uses the supplied collection and preserves explicit endpoints across mode changes", () => {
  for (const server of ["https://dav.example.test/", "https://dav.example.test/storage/Team", "https://dav.example.test/Dav%20Daten/%C3%9Cbersicht/"]) {
    const normalized = normalizeWebdavConfig(config(server));
    assert.equal(normalized.webdavUrl, normalized.server); assert.ok(!normalized.webdavUrl.includes("remote.php")); assert.ok(!normalized.webdavUrl.includes("Different"));
  }
  const manual = normalizeWebdavConfig(config("https://dav.example.test/storage/", { mode: "manual", webdavUrl: "https://dav.example.test/custom/", folder: "Privat" }));
  assert.equal(normalizeWebdavConfig({ ...manual, mode: "auto" }).webdavUrl, "https://dav.example.test/custom/");
  assert.equal(normalizeWebdavConfig(config("https://dav.example.test/collection/", { mode: "manual" })).webdavUrl, "https://dav.example.test/collection/");
  assert.equal(normalizeWebdavPath('Beleg [1]; "?*#:%.txt'), 'Beleg [1]; "?*#:%.txt');
  for (const server of ["http://dav.example.test/", "https://u:secret@dav.example.test/", "https://dav.example.test/?token=x", "https://dav.example.test/#x", "https://dav.example.test/a/../b"])
    assert.throws(() => normalizeWebdavConfig(config(server)), error => generic(error, "WEBDAV_CONFIG_INVALID"));
  assert.throws(() => normalizeWebdavConfig(config("https://dav.example.test/", { webdavUrl: "https://elsewhere.test/" })), error => generic(error, "WEBDAV_CONFIG_INVALID"));
  for (const value of ["/absolute", "../outside", "a\\b", "a\nb", "x%2fb", "%252e%252e"])
    assert.throws(() => normalizeWebdavPath(value), error => generic(error, "WEBDAV_PATH_INVALID"));
});

test("real localhost TLS wire requests retain root and UTF-8 collection URLs without adding username or provider paths", async t => {
  const value = await fixture(t, call => {
    assert.equal(call.method, "PROPFIND"); assert.equal(call.headers.depth, "0");
    assert.equal(call.headers.authorization, `Basic ${Buffer.from("Different User@host:Synthetic-Webdav-App-Password").toString("base64")}`);
    return { body: multi(node(call.url, "directory")) };
  });
  assert.deepEqual(await value.transport.health(), { available: true, client: "webdav", version: null }); assert.equal(value.calls.length, 0);
  for (const endpoint of ["/", "/storage/Team/", "/Dav%20Daten/%C3%9Cbersicht/"]) {
    assert.equal((await value.transport.probe(config(`${value.origin}${endpoint}`))).ok, true);
    assert.equal(value.calls.at(-1)?.url, endpoint);
  }
  await value.transport.probe(config(`${value.origin}/storage/`, { mode: "manual", webdavUrl: `${value.origin}/manual/collection/` }));
  assert.equal(value.calls.at(-1)?.url, "/manual/collection/");
  assert.ok(value.calls.every(call => !call.url.includes("remote.php") && !call.url.includes("Different") && call.headers.host === `webdav.test:${value.port}`));
  assert.deepEqual(value.lookups, ["webdav.test", "webdav.test", "webdav.test", "webdav.test"]);
});

test("real generic WebDAV operations preserve conditional writes, exact bytes and root confinement", async t => {
  const root = "/storage/Team", files = new Map<string, { type: "file" | "directory"; bytes: Buffer; etag: string }>([
    [root, { type: "directory", bytes: Buffer.alloc(0), etag: '"root"' }], [`${root}/Beleg.txt`, { type: "file", bytes: Buffer.from("Beispiel"), etag: '"file1"' }],
  ]);
  const value = await fixture(t, call => {
    const name = decodeURIComponent(new URL(call.url, value.origin).pathname).replace(/\/$/u, ""), stored = files.get(name);
    if (call.method === "PROPFIND") {
      if (!stored) return { status: 404 };
      const entries = [...files].filter(([entry]) => entry === name || (call.headers.depth === "1" && entry.startsWith(`${name}/`) && !entry.slice(name.length + 1).includes("/")));
      return { body: multi(...entries.map(([entry, item]) => node(href(entry), item.type, item.bytes.length, item.etag))) };
    }
    if (call.method === "GET") { assert.equal(call.headers["if-match"], stored?.etag); return { status: 200, body: stored!.bytes, headers: { "Content-Type": "application/octet-stream" } }; }
    if (call.method === "PUT") { assert.equal(call.headers["if-none-match"], "*"); if (stored) return { status: 412 }; files.set(name, { type: "file", bytes: call.bytes, etag: '"new"' }); return { status: 201 }; }
    if (call.method === "MKCOL") { assert.equal(call.headers["if-none-match"], "*"); files.set(name, { type: "directory", bytes: Buffer.alloc(0), etag: '"dir"' }); return { status: 201 }; }
    if (call.method === "MOVE") { assert.equal(call.headers.overwrite, "F"); assert.equal(call.headers["if-match"], stored?.etag); const to = new URL(String(call.headers.destination)); assert.equal(to.origin, value.origin); const target = decodeURIComponent(to.pathname); if (files.has(target)) return { status: 412 }; files.set(target, stored!); files.delete(name); return { status: 201 }; }
    if (call.method === "DELETE") { assert.equal(stored?.type, "file"); assert.equal(call.headers["if-match"], stored?.etag); files.delete(name); return { status: 204 }; }
    return { status: 405 };
  }), connection = config(`${value.origin}/storage/`, { folder: "Team" });
  assert.equal((await value.transport.list(connection, ""))[0]?.name, "Beleg.txt");
  const before = value.lookups.length; assert.deepEqual(await value.transport.download(connection, "Beleg.txt"), Buffer.from("Beispiel")); assert.equal(value.lookups.length, before + 1);
  await value.transport.mkdir(connection, "Ordner");
  const name = 'Ordner/Beleg [1]; "?*#:%.txt'; await value.transport.upload(connection, name, Buffer.from([0, 1, 255]));
  await assert.rejects(value.transport.upload(connection, name, Buffer.from("do not overwrite")), error => generic(error, "WEBDAV_TARGET_EXISTS"));
  assert.deepEqual(await value.transport.download(connection, name), Buffer.from([0, 1, 255]));
  await value.transport.rename(connection, name, "Ordner/Neu.txt");
  await assert.rejects(value.transport.rename(connection, "Ordner/Neu.txt", "Beleg.txt"), error => generic(error, "WEBDAV_TARGET_EXISTS"));
  await value.transport.remove(connection, "Ordner/Neu.txt", "file");
  const count = value.calls.length;
  await assert.rejects(value.transport.remove(connection, "Ordner", "directory"), error => generic(error, "WEBDAV_DIRECTORY_DELETE_UNSUPPORTED"));
  assert.equal(value.calls.length, count); assert.equal(files.has(`${root}/Ordner`), true);
});

test("generic wrapper inherits strict TLS, default host policy and no redirect credential forwarding", async t => {
  const value = await fixture(t, () => ({ status: 302, headers: { Location: "https://elsewhere.invalid/credential-trap" } }));
  const connection = config(`${value.origin}/generic/`);
  await assert.rejects(value.transport.probe(connection), error => generic(error, "WEBDAV_REDIRECT_REJECTED")); assert.equal(value.calls.length, 1);
  const lookup = async () => [{ address: "127.0.0.1", family: 4 }];
  await assert.rejects(createWebdavClientTransport({ lookup }).probe(connection), error => generic(error, "WEBDAV_HOST_FORBIDDEN"));
  await assert.rejects(createWebdavClientTransport({ lookup, testOnly: { allowLoopback: true } }).probe(connection), error => generic(error, "WEBDAV_TLS_FAILED"));
  await assert.rejects(createWebdavClientTransport({ lookup, testOnly: { allowLoopback: true, ca: value.cert } }).probe(config(`https://wrong.test:${value.port}/generic/`)), error => generic(error, "WEBDAV_TLS_FAILED"));
  assert.equal(value.calls.length, 1);
});

test("DAV XML/root guards and missing source ETags become generic WebDAV failures", async t => {
  let payload = multi(node("/dav/", "directory"));
  const value = await fixture(t, () => ({ body: payload })), connection = config(`${value.origin}/dav/`);
  for (const [body, code] of [
    [payload.replace('xmlns:d="DAV:"', 'xmlns:d="wrong:"'), "WEBDAV_XML_INVALID"],
    ['<!DOCTYPE d:multistatus [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + payload.replace('<?xml version="1.0" encoding="UTF-8"?>', ""), "WEBDAV_XML_INVALID"],
    [payload.replace("<d:collection/>", '<d:collection xml:base="https://elsewhere.invalid/"/>'), "WEBDAV_XML_INVALID"],
    [multi(node("https://elsewhere.invalid/dav/", "directory")), "WEBDAV_HREF_FORBIDDEN"],
    [multi(node("/dav/%252e%252e/private", "directory")), "WEBDAV_HREF_FORBIDDEN"],
  ] as const) { payload = body; await assert.rejects(value.transport.probe(connection), error => generic(error, code)); }
  payload = multi(node("/dav/file.txt", "file", 1, 'W/"weak"'));
  await assert.rejects(value.transport.remove(connection, "file.txt", "file"), error => generic(error, "WEBDAV_PRECONDITION_REQUIRED"));
  assert.ok(value.calls.every(call => call.method === "PROPFIND"));
});

test("generic mapped errors retain size/deadline/read-only protections without secrets or provider branding", async t => {
  let reply: Reply = { status: 401, body: "remote-user:secret-password-file-path" };
  const value = await fixture(t, call => call.method === "PROPFIND" && call.url === "/dav/file.txt" ? { body: multi(node("/dav/file.txt", "file", 5)) } : reply,
    { timeoutMs: 200, maxFileBytes: 8, maxXmlBytes: 1024 }), connection = config(`${value.origin}/dav/`);
  await assert.rejects(value.transport.probe(connection), error => { generic(error, "WEBDAV_AUTH_FAILED"); assert.ok(!JSON.stringify(error).includes("secret-password")); return true; });
  reply = { status: 200, body: "shorter", headers: { "Content-Type": "application/octet-stream" } };
  await assert.rejects(value.transport.download(connection, "file.txt"), error => generic(error, "WEBDAV_RESPONSE_INVALID"));
  reply = { status: 200, body: Buffer.alloc(9), headers: { "Content-Type": "application/octet-stream" } };
  await assert.rejects(value.transport.download(connection, "file.txt"), error => generic(error, "WEBDAV_FILE_TOO_LARGE"));
  reply = { body: "x".repeat(1025) }; await assert.rejects(value.transport.probe(connection), error => generic(error, "WEBDAV_OUTPUT_LIMIT"));
  const count = value.calls.length;
  await assert.rejects(value.transport.upload({ ...connection, readOnly: true }, "new", Buffer.from("x")), error => generic(error, "WEBDAV_READ_ONLY"));
  await assert.rejects(value.transport.upload(connection, "x%2fother", Buffer.from("x")), error => generic(error, "WEBDAV_PATH_INVALID")); assert.equal(value.calls.length, count);
  reply = { hang: true }; await assert.rejects(value.transport.probe(connection), error => generic(error, "WEBDAV_TIMEOUT"));
});
