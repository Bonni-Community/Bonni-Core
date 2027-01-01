import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer } from "node:https";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createNextcloudClientTransport, normalizeNextcloudConfig, normalizeNextcloudPath, type NextcloudClientOptions } from "../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-client.js";
import { NextcloudClientError, type NextcloudConfig } from "../apps/backend/dist/system/routes/explorer/nextcloud/nextcloud-contracts.js";

type Reply = { status?: number; body?: string | Buffer; headers?: Record<string, string>; hang?: boolean };
type Call = { method: string; url: string; headers: IncomingHttpHeaders; bytes: Buffer };
const XML = "application/xml; charset=utf-8";
const xmlEscape = (value: string) => value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
const node = (href: string, type: "file" | "directory", size = 0, etag = '"v1"', extra = "") =>
  `<d:response><d:href>${xmlEscape(href)}</d:href><d:propstat><d:prop><d:resourcetype>${type === "directory" ? "<d:collection/>" : ""}</d:resourcetype><d:getcontentlength>${size}</d:getcontentlength><d:getlastmodified>Fri, 18 Dec 2026 12:00:00 GMT</d:getlastmodified><d:getetag>${xmlEscape(etag)}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>${extra}</d:response>`;
const multistatus = (...values: string[]) => `<?xml version="1.0" encoding="UTF-8"?><d:multistatus xmlns:d="DAV:">${values.join("")}</d:multistatus>`;
const basePath = "/nc/remote.php/dav/files/alice/Team";
const config = (server: string, changes: Partial<NextcloudConfig> = {}): NextcloudConfig => ({ name: "Meine Nextcloud", server,
  mode: "auto", webdavUrl: "", folder: "Team", readOnly: false, credentials: { username: "alice", password: "Synthetic-App-Password-Only" }, ...changes });

async function fixture(t: TestContext, handler: (call: Call, req: IncomingMessage, res: ServerResponse) => Reply | Promise<Reply>, options: NextcloudClientOptions = {}) {
  // Test-only TLS material is generated outside the product tree and removed.
  // No PEM private key or production credential is checked into this fixture.
  const directory = await mkdtemp(path.join(tmpdir(), "bonni-nextcloud-https-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = path.join(directory, "key.pem"), certFile = path.join(directory, "cert.pem");
  await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=nextcloud.test",
    "-addext", "subjectAltName=DNS:nextcloud.test", "-keyout", keyFile, "-out", certFile], { timeout: 15_000 });
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]);
  const calls: Call[] = [], failures: unknown[] = [];
  const server = createServer({ key, cert }, async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const call: Call = { method: req.method || "", url: req.url || "", headers: req.headers, bytes: Buffer.concat(chunks) }; calls.push(call);
    try {
      const reply = await handler(call, req, res);
      if (reply.hang || res.writableEnded || res.destroyed) return;
      res.writeHead(reply.status ?? 207, { "Content-Type": XML, ...reply.headers });
      res.end(reply.body ?? "");
    } catch (error) { failures.push(error); res.writeHead(500); res.end(); }
  });
  server.on("tlsClientError", () => { /* Expected strict-TLS rejection cases. */ });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); key.fill(0); assert.deepEqual(failures, []); });
  let lookups = 0;
  const transport = createNextcloudClientTransport({ timeoutMs: 2000, testOnly: { allowLoopback: true, ca: cert },
    lookup: async hostname => { assert.equal(hostname, "nextcloud.test"); lookups++; return [{ address: "127.0.0.1", family: 4 }]; }, ...options });
  return { serverUrl: `https://nextcloud.test:${address.port}/nc/`, port: address.port, transport, calls, cert, lookupCount: () => lookups };
}

test("Nextcloud config derives the encoded per-user DAV endpoint and preserves explicit manual constraints", () => {
  const input = config("https://cloud.example.test/nextcloud", { folder: "", credentials: { username: "alice@example.test", password: "x" } });
  assert.equal(normalizeNextcloudConfig(input).webdavUrl, "https://cloud.example.test/nextcloud/remote.php/dav/files/alice%40example.test/");
  const manual = normalizeNextcloudConfig({ ...input, mode: "manual", webdavUrl: "https://cloud.example.test/custom/dav/", folder: "Eigene Dateien" });
  assert.equal(normalizeNextcloudConfig({ ...manual, mode: "auto" }).webdavUrl, manual.webdavUrl);
  assert.equal(normalizeNextcloudConfig({ ...input, readOnly: undefined }).readOnly, true);
  assert.equal(normalizeNextcloudPath('Beleg [1]; "?*#:%.txt'), 'Beleg [1]; "?*#:%.txt');
  for (const value of ["/absolute", "..", "a/../b", "a//b", "a/", "a\\b", "a\nb", "a\0b", "x%2fb", "%252e%252e", "a%255cb", "a%250ab"])
    assert.throws(() => normalizeNextcloudPath(value), { code: "NEXTCLOUD_PATH_INVALID" });
  for (const server of ["http://cloud.example.test/", "https://user:password@cloud.example.test/", "https://cloud.example.test/?token=x", "https://cloud.example.test/#x", "https://cloud.example.test/a/../b", "https://cloud.example.test/%2e%2e/"])
    assert.throws(() => normalizeNextcloudConfig({ ...input, server }), NextcloudClientError);
  assert.throws(() => normalizeNextcloudConfig({ ...input, mode: "manual", webdavUrl: "" }), NextcloudClientError);
  assert.throws(() => normalizeNextcloudConfig({ ...input, webdavUrl: "https://other.example.test/dav/" }), NextcloudClientError);
  assert.throws(() => normalizeNextcloudConfig({ ...input, credentials: { username: "a:b", password: "x" } }), NextcloudClientError);
});

test("actual local HTTPS fixture exercises probe/list/get/put/mkcol/move/file-delete with pinned DNS and preconditions", async t => {
  type Stored = { type: "file" | "directory"; bytes: Buffer; etag: string };
  const files = new Map<string, Stored>([[basePath, { type: "directory", bytes: Buffer.alloc(0), etag: '"root1"' }],
    [`${basePath}/Beleg.txt`, { type: "file", bytes: Buffer.from("Beispiel"), etag: '"file1"' }]]);
  let version = 1;
  const value = await fixture(t, call => {
    assert.equal(call.headers.authorization, `Basic ${Buffer.from("alice:Synthetic-App-Password-Only").toString("base64")}`);
    const url = new URL(call.url, "https://nextcloud.test"), requested = decodeURIComponent(url.pathname).replace(/\/$/u, ""), stored = files.get(requested);
    assert.equal(call.headers["accept-encoding"], "identity");
    if (call.method === "PROPFIND") {
      if (!stored) return { status: 404 };
      const selected = [...files].filter(([name]) => name === requested || (call.headers.depth === "1" && name.startsWith(`${requested}/`) && !name.slice(requested.length + 1).includes("/")));
      return { body: multistatus(...selected.map(([name, entry]) => node(name.split("/").map(part => encodeURIComponent(part)).join("/"), entry.type, entry.bytes.length, entry.etag))) };
    }
    if (call.method === "GET") { assert.equal(call.headers["if-match"], stored?.etag); return stored ? { status: 200, body: stored.bytes, headers: { "Content-Type": "application/octet-stream" } } : { status: 404 }; }
    if (call.method === "PUT") {
      assert.equal(call.headers["if-none-match"], "*"); if (stored) return { status: 412 };
      files.set(requested, { type: "file", bytes: call.bytes, etag: `"put${++version}"` }); return { status: 201 };
    }
    if (call.method === "MKCOL") { assert.equal(call.headers["if-none-match"], "*"); if (stored) return { status: 405 }; files.set(requested, { type: "directory", bytes: Buffer.alloc(0), etag: '"dir1"' }); return { status: 201 }; }
    if (call.method === "MOVE") {
      assert.equal(call.headers.overwrite, "F"); assert.equal(call.headers["if-match"], stored?.etag);
      const destination = new URL(String(call.headers.destination)); assert.equal(destination.origin, new URL(value.serverUrl).origin);
      const target = decodeURIComponent(destination.pathname).replace(/\/$/u, ""); if (files.has(target)) return { status: 412 };
      assert.ok(stored); files.set(target, stored); files.delete(requested); return { status: 201 };
    }
    if (call.method === "DELETE") { assert.equal(stored?.type, "file"); assert.equal(call.headers["if-match"], stored?.etag); files.delete(requested); return { status: 204 }; }
    return { status: 405 };
  });
  const connection = config(value.serverUrl);
  assert.equal((await value.transport.probe(connection)).ok, true);
  const listing = await value.transport.list(connection, ""); assert.equal(listing.length, 1); assert.equal(listing[0]?.name, "Beleg.txt"); assert.equal(listing[0]?.size, 8);
  const before = value.lookupCount(); assert.deepEqual(await value.transport.download(connection, "Beleg.txt"), Buffer.from("Beispiel")); assert.equal(value.lookupCount(), before + 1, "One pinned lookup serves both requests in an operation");
  await value.transport.mkdir(connection, "Ordner");
  const punctuated = 'Ordner/Beleg [1]; "?*#:%.txt';
  await value.transport.upload(connection, punctuated, Buffer.from([0, 1, 255]));
  assert.deepEqual(await value.transport.download(connection, punctuated), Buffer.from([0, 1, 255]));
  await assert.rejects(value.transport.upload(connection, punctuated, Buffer.from("must not overwrite")), { code: "NEXTCLOUD_TARGET_EXISTS" });
  assert.deepEqual(files.get(`${basePath}/${punctuated}`)?.bytes, Buffer.from([0, 1, 255]));
  await value.transport.rename(connection, punctuated, "Ordner/Neu.txt");
  await assert.rejects(value.transport.rename(connection, "Ordner/Neu.txt", "Beleg.txt"), { code: "NEXTCLOUD_TARGET_EXISTS" });
  await value.transport.remove(connection, "Ordner/Neu.txt", "file"); assert.equal(files.has(`${basePath}/Ordner/Neu.txt`), false);
  for (const call of value.calls) assert.equal(call.headers.host, `nextcloud.test:${value.port}`);
});

test("strict HTTPS rejects untrusted certificates, hostname mismatch and every redirect without forwarding credentials", async t => {
  const value = await fixture(t, () => ({ status: 302, headers: { Location: "https://other.example.invalid/stolen" } }));
  const connection = config(value.serverUrl);
  await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_REDIRECT_REJECTED", retryWithManual: true }); assert.equal(value.calls.length, 1);
  const lookup = async () => [{ address: "127.0.0.1", family: 4 }];
  const noCa = createNextcloudClientTransport({ lookup, testOnly: { allowLoopback: true } });
  await assert.rejects(noCa.probe(connection), { code: "NEXTCLOUD_TLS_FAILED" }); assert.equal(value.calls.length, 1);
  const mismatch = createNextcloudClientTransport({ lookup, testOnly: { allowLoopback: true, ca: value.cert } });
  await assert.rejects(mismatch.probe(config(`https://wrong.test:${value.port}/nc/`)), { code: "NEXTCLOUD_TLS_FAILED" }); assert.equal(value.calls.length, 1);
});

test("default host policy denies loopback, metadata, mapped addresses and mixed DNS before HTTPS", async t => {
  const value = await fixture(t, () => ({ status: 500 }));
  const lookup = async () => [{ address: "127.0.0.1", family: 4 }];
  const strict = createNextcloudClientTransport({ lookup });
  await assert.rejects(strict.probe(config(value.serverUrl)), { code: "NEXTCLOUD_HOST_FORBIDDEN" });
  for (const host of ["0.0.0.0", "169.254.169.254", "224.0.0.1", "100.100.100.200", "[::]", "[::1]", "[::ffff:127.0.0.1]", "[fe80::1]", "[ff02::1]"])
    await assert.rejects(strict.probe(config(`https://${host}/nc/`)), { code: "NEXTCLOUD_HOST_FORBIDDEN" });
  const mixed = createNextcloudClientTransport({ lookup: async () => [{ address: "10.20.30.40", family: 4 }, { address: "169.254.169.254", family: 4 }] });
  await assert.rejects(mixed.probe(config(value.serverUrl)), { code: "NEXTCLOUD_HOST_FORBIDDEN" });
  assert.equal(value.calls.length, 0);
  const injection = { ...config(value.serverUrl), testOnly: { allowLoopback: true, ca: value.cert.toString() } };
  await assert.rejects(strict.probe(injection), { code: "NEXTCLOUD_HOST_FORBIDDEN" }); assert.equal(value.calls.length, 0);
});

test("DAV XML accepts alternate prefixes and failed optional props, rejects DTD, namespaces, duplicates and XML base", async t => {
  let payload = multistatus(node(basePath, "directory"));
  const value = await fixture(t, () => ({ body: payload })), connection = config(value.serverUrl);
  payload = payload.replace(/d:/gu, "q:").replace(/xmlns:d=/gu, "xmlns:q="); assert.equal((await value.transport.probe(connection)).ok, true);
  const failedOptional = '<d:propstat><d:prop><d:displayname/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>';
  payload = multistatus(node(basePath, "directory", 0, '"v1"', failedOptional)); assert.equal((await value.transport.probe(connection)).ok, true);
  const invalid = [
    '<!DOCTYPE d:multistatus [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + multistatus(node(basePath, "directory")).replace('<?xml version="1.0" encoding="UTF-8"?>', ""),
    multistatus(node(basePath, "directory")).replace('xmlns:d="DAV:"', 'xmlns:d="evil:"'),
    multistatus(node(basePath, "directory")).replace("<d:collection/>", '<x:collection xmlns:x="evil:"/>'),
    multistatus(node(basePath, "directory")).replace("<d:collection/>", '<d:collection xml:base="https://evil.example/"/>'),
    multistatus(node(basePath, "directory")).replace("</d:prop>", '<d:getetag>"duplicate"</d:getetag></d:prop>'),
    multistatus(node(basePath, "directory")).replace("HTTP/1.1 200 OK", "HTTP/1.1 404 Not Found"),
    multistatus(node(basePath, "directory")).replace("<d:resourcetype>", "<d:resourcetype><d:unknown/>"),
    "<?bad instruction?>" + multistatus(node(basePath, "directory")),
  ];
  for (payload of invalid) await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_XML_INVALID" });
});

test("DAV hrefs stay within the configured origin/root and response depth, with no automatic follow-up requests", async t => {
  let href = basePath;
  const value = await fixture(t, () => ({ body: multistatus(node(href, "directory")) })), connection = config(value.serverUrl);
  for (href of ["https://evil.example/dav/Team", `https://user:secret@nextcloud.test:${value.port}${basePath}`, `${basePath}?secret=x`, `${basePath}#fragment`,
    "//evil.example/dav/Team", `${basePath}/../Secret`, `${basePath}/%2e%2e/Secret`, `${basePath}/%252e%252e/Secret`, `${basePath}/%25252e%25252e/Secret`, `${basePath}/a%2fb`, `${basePath}/a%5cb`, `${basePath}/%zz`, "/nc/remote.php/dav/files/other/Team"])
    await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_HREF_FORBIDDEN" });
  href = `${basePath}/nested/child`; await assert.rejects(value.transport.list(connection, ""), { code: "NEXTCLOUD_HREF_FORBIDDEN" });
  assert.ok(value.calls.every(call => call.method === "PROPFIND" && call.url === `${basePath}/`));
});

test("file deletion and MOVE require a current strong ETag; directory deletion never sends DELETE", async t => {
  let kind: "file" | "directory" = "file", etag = 'W/"weak"';
  const value = await fixture(t, call => {
    if (call.method === "PROPFIND") return { body: multistatus(node(`${basePath}/Item`, kind, 3, etag)) };
    assert.equal(call.headers["if-match"], '"v1"'); return { status: 412 };
  }), connection = config(value.serverUrl);
  await assert.rejects(value.transport.remove(connection, "Item", "directory"), { code: "NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED" }); assert.equal(value.calls.length, 0);
  await assert.rejects(value.transport.remove(connection, "Item", "file"), { code: "NEXTCLOUD_PRECONDITION_REQUIRED" });
  await assert.rejects(value.transport.rename(connection, "Item", "New"), { code: "NEXTCLOUD_PRECONDITION_REQUIRED" });
  kind = "directory"; etag = '"v1"'; await assert.rejects(value.transport.remove(connection, "Item", "file"), { code: "NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED" });
  assert.equal(value.calls.filter(call => call.method === "DELETE" || call.method === "MOVE").length, 0);
  kind = "file"; await assert.rejects(value.transport.remove(connection, "Item", "file"), { code: "NEXTCLOUD_PRECONDITION_FAILED" });
  assert.equal(value.calls.filter(call => call.method === "DELETE").length, 1);
});

test("read-only and ambiguous encoded creation paths fail before DNS/network, preserving punctuation safely", async t => {
  const value = await fixture(t, () => ({ status: 500 })), connection = config(value.serverUrl, { readOnly: true });
  for (const work of [() => value.transport.upload(connection, "a", Buffer.from("a")), () => value.transport.mkdir(connection, "a"),
    () => value.transport.rename(connection, "a", "b"), () => value.transport.remove(connection, "a", "file")]) await assert.rejects(work(), { code: "NEXTCLOUD_READ_ONLY" });
  const writable = config(value.serverUrl);
  for (const name of ["x%2fb", "%252e%252e", "x%255cb", "x%250ab"]) {
    await assert.rejects(value.transport.upload(writable, name, Buffer.from("a")), { code: "NEXTCLOUD_PATH_INVALID" });
    await assert.rejects(value.transport.mkdir(writable, name), { code: "NEXTCLOUD_PATH_INVALID" });
  }
  assert.equal(value.calls.length, 0); assert.equal(value.lookupCount(), 0);
});

test("stream/XML/deadline limits and short chunked files never return success or raw remote error bodies", async t => {
  let reply: Reply = { body: "x".repeat(1025) };
  const value = await fixture(t, call => call.method === "PROPFIND" && call.url.endsWith("/Item")
    ? { body: multistatus(node(`${basePath}/Item`, "file", 5)) } : reply, { maxXmlBytes: 1024, maxFileBytes: 8, timeoutMs: 200 });
  const connection = config(value.serverUrl);
  await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_OUTPUT_LIMIT" });
  reply = { body: multistatus(node(basePath, "directory")), headers: { "Content-Encoding": "gzip" } };
  await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_RESPONSE_INVALID" });
  reply = { body: multistatus(node(basePath, "directory")).replace("<d:collection/>", "<x>".repeat(40) + "</x>".repeat(40)) };
  await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_XML_INVALID" });
  reply = { status: 200, body: "abc", headers: { "Content-Type": "application/octet-stream", "Transfer-Encoding": "chunked" } };
  await assert.rejects(value.transport.download(connection, "Item"), { code: "NEXTCLOUD_RESPONSE_INVALID" });
  reply = { status: 200, body: "123456789", headers: { "Content-Type": "application/octet-stream" } };
  await assert.rejects(value.transport.download(connection, "Item"), { code: "NEXTCLOUD_FILE_TOO_LARGE" });
  reply = { status: 401, body: "remote-user:secret-password-file-path" };
  await assert.rejects(value.transport.probe(connection), error => {
    assert.ok(error instanceof NextcloudClientError); assert.equal(error.code, "NEXTCLOUD_AUTH_FAILED"); assert.ok(!error.message.includes("secret-password")); return true;
  });
  reply = { hang: true }; await assert.rejects(value.transport.probe(connection), { code: "NEXTCLOUD_TIMEOUT" });
});
