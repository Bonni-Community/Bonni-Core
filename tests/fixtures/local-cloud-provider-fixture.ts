import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createServer } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createCloudHttpClient, type CloudHttpClient } from "../../apps/backend/src/system/routes/explorer/cloud/cloud-http.js";

export type CloudFixtureRequest = { method: string; url: string; headers: IncomingHttpHeaders; bytes: Buffer };
export type CloudFixtureReply = { status?: number; json?: unknown; body?: string | Buffer; headers?: Record<string, string>; hang?: boolean };

/** Fixed provider hostnames, served on an ephemeral loopback TLS listener only. */
export async function localCloudProviderFixture(t: TestContext, handler: (request: CloudFixtureRequest) => CloudFixtureReply | Promise<CloudFixtureReply>) {
  const directory = await mkdtemp(path.join(tmpdir(), "bonni-cloud-provider-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = path.join(directory, "key.pem"), certFile = path.join(directory, "cert.pem");
  const hosts = ["graph.microsoft.com", "dl.files.1drv.com", "tenant.sharepoint.com", "www.googleapis.com", "oauth2.googleapis.com"];
  await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=graph.microsoft.com",
    "-addext", `subjectAltName=${hosts.map(host => `DNS:${host}`).join(",")}`, "-keyout", keyFile, "-out", certFile], { timeout: 15_000 });
  const [key, ca] = await Promise.all([readFile(keyFile), readFile(certFile)]), requests: CloudFixtureRequest[] = [], failures: unknown[] = [];
  const server = createServer({ key, cert: ca }, async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const value = { method: request.method || "", url: request.url || "", headers: request.headers, bytes: Buffer.concat(chunks) }; requests.push(value);
    try {
      const reply = await handler(value);
      if (reply.hang || response.destroyed) return;
      const body = reply.json === undefined ? reply.body ?? "" : JSON.stringify(reply.json);
      response.writeHead(reply.status ?? 200, { "Content-Type": reply.json === undefined ? "application/octet-stream" : "application/json", ...reply.headers });
      response.end(body);
    } catch (error) { failures.push(error); response.writeHead(500); response.end(); }
  });
  server.on("tlsClientError", () => undefined);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); key.fill(0); assert.deepEqual(failures, []); });
  const attempts: Array<{ url: string; policy: string; headers: Record<string, string> }> = [];
  const actualHttp = createCloudHttpClient({ lookup: async () => [{ address: "127.0.0.1", family: 4 }], testOnly: { allowLoopback: true, ca, hosts } });
  const request: CloudHttpClient = async (input, options = {}) => {
    const url = new URL(input); attempts.push({ url: url.href, policy: options.policy || "api", headers: options.headers || {} });
    assert.ok(hosts.includes(url.hostname), "Only fixed fixture hosts may be requested"); assert.equal(url.protocol, "https:");
    url.port = String(address.port); return actualHttp(url, options);
  };
  return { port: address.port, ca, hosts, requests, attempts, request, lookup: async () => [{ address: "127.0.0.1", family: 4 }] };
}
