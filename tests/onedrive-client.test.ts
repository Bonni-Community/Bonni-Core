import assert from "node:assert/strict";
import { test } from "node:test";
import { createOneDriveClientTransport } from "../apps/backend/src/system/routes/explorer/cloud/providers/onedrive-client.ts";
import { CloudClientError, type CloudConfig, type CloudTokens } from "../apps/backend/src/system/routes/explorer/cloud/cloud-contracts.ts";
import { cloudItemPath, cloudNamePath } from "../apps/backend/src/system/routes/explorer/cloud/cloud-paths.ts";
import type { CloudHttpResponse } from "../apps/backend/src/system/routes/explorer/cloud/cloud-http.ts";
import { localCloudProviderFixture } from "./fixtures/local-cloud-provider-fixture.ts";

const DRIVE = "drive-fixture", ROOT = "configured-root", BASE = "/v1.0/me/drive";
const tokens: CloudTokens = { accessToken: "Synthetic-OneDrive-Access-Only", tokenType: "Bearer" };
const config = (changes: Partial<CloudConfig> = {}): CloudConfig => ({ name: "OneDrive Fixture", provider: "onedrive", folder: ROOT, readOnly: false, ...changes });
const item = (id: string, name: string, parent = ROOT, type: "file" | "directory" = "file", size = 3) => ({ id, name, size,
  parentReference: { id: parent, driveId: DRIVE }, [type === "directory" ? "folder" : "file"]: {}, eTag: `"${id}-v1"`, lastModifiedDateTime: "2026-12-18T12:00:00.000Z" });
const root = { ...item(ROOT, "Selected root", "", "directory", 0), parentReference: { driveId: DRIVE } };
const json = (value: unknown, status = 200): CloudHttpResponse => ({ status, headers: {}, bytes: Buffer.from(JSON.stringify(value)) });

test("OneDrive real fixed-host TLS fixture browses ID chains and downloads via a token-free Microsoft content hop", async t => {
  const folder = item("folder-a", "Unterlagen", ROOT, "directory", 0), file = item("file-a", "Beleg.txt", folder.id), shortcut = { ...item("shortcut", "Extern"), remoteItem: {} };
  const fixture = await localCloudProviderFixture(t, call => {
    const host = String(call.headers.host).split(":")[0], url = new URL(call.url, "https://graph.microsoft.com");
    if (host === "dl.files.1drv.com") { assert.equal(call.headers.authorization, undefined); assert.equal(call.headers.cookie, undefined); assert.equal(call.headers["if-match"], undefined); return { body: "abc" }; }
    assert.equal(host, "graph.microsoft.com"); assert.equal(call.headers.authorization, `Bearer ${tokens.accessToken}`);
    if (url.pathname === BASE) return { json: { id: DRIVE } };
    if (url.pathname === `${BASE}/items/${ROOT}` || url.pathname === `${BASE}/root`) return { json: root };
    if (url.pathname === `${BASE}/items/${folder.id}`) return { json: folder };
    if (url.pathname === `${BASE}/items/${file.id}`) return { json: file };
    if (url.pathname === `${BASE}/items/${ROOT}/children`) return { json: { value: [folder, shortcut] } };
    if (url.pathname === `${BASE}/items/${folder.id}/children`) return { json: { value: [file] } };
    if (url.pathname === `${BASE}/items/${file.id}/content`) { assert.equal(call.headers["if-match"], file.eTag); return { status: 302, headers: { Location: "https://dl.files.1drv.com/signed?fixture=secret" } }; }
    assert.fail(`Unexpected fixture request ${call.method} ${call.url}`);
  });
  const client = createOneDriveClientTransport({ request: fixture.request }); assert.equal((await client.probe(config(), tokens)).ok, true);
  const top = await client.list(config(), tokens, ""); assert.equal(top.entries.length, 2); assert.equal(top.entries[1]?.unsupported, true);
  const folderPath = cloudItemPath("", folder.id), listing = await client.list(config(), tokens, folderPath);
  assert.deepEqual(listing.trail, [{ name: folder.name, path: folderPath }]); assert.equal(listing.entries[0]?.path, cloudItemPath(folderPath, file.id));
  assert.deepEqual(await client.download(config(), tokens, cloudItemPath(folderPath, file.id)), Buffer.from("abc"));
  const download = fixture.attempts.find(call => call.policy === "download"); assert.ok(download); assert.deepEqual(download.headers, {});
  assert.ok(fixture.attempts.filter(call => call.policy === "api").every(call => new URL(call.url).origin === "https://graph.microsoft.com"));
});

test("OneDrive creates with native conflict fail and verifies sparse mutation responses by stable ID", async t => {
  type Stored = ReturnType<typeof item> & { bytes?: Buffer };
  const stored = new Map<string, Stored>([["existing", item("existing", "Vorhanden.txt")]]); let sequence = 0;
  const fixture = await localCloudProviderFixture(t, call => {
    const url = new URL(call.url, "https://graph.microsoft.com"), tail = url.pathname.slice(`${BASE}/items/`.length);
    assert.equal(call.headers.authorization, `Bearer ${tokens.accessToken}`);
    if (url.pathname === BASE) return { json: { id: DRIVE } };
    if (tail === ROOT) return { json: root };
    if (tail === `${ROOT}/children` && call.method === "GET") return { json: { value: [...stored.values()] } };
    if (tail === `${ROOT}/children` && call.method === "POST") {
      const body = JSON.parse(call.bytes.toString()) as { name: string; folder: object; "@microsoft.graph.conflictBehavior": string };
      assert.equal(body["@microsoft.graph.conflictBehavior"], "fail"); assert.deepEqual(body.folder, {});
      const created = item(`folder-${++sequence}`, body.name, ROOT, "directory", 0); stored.set(created.id, created); return { status: 201, json: { id: created.id } };
    }
    const create = new RegExp(`^${ROOT}:/([^/]+):/content$`, "u").exec(tail);
    if (create && call.method === "PUT") {
      assert.equal(url.searchParams.get("@microsoft.graph.conflictBehavior"), "fail"); assert.equal(call.headers["if-none-match"], "*");
      const created = { ...item(`created-${++sequence}`, decodeURIComponent(create[1]!), ROOT, "file", call.bytes.length), bytes: call.bytes }; stored.set(created.id, created); return { status: 201, json: { id: created.id } };
    }
    const current = stored.get(decodeURIComponent(tail)); assert.ok(current);
    if (call.method === "GET") return { json: current };
    if (call.method === "PATCH") {
      assert.equal(call.headers["if-match"], current.eTag); assert.equal(url.searchParams.get("@microsoft.graph.conflictBehavior"), "fail");
      const body = JSON.parse(call.bytes.toString()) as { name: string }; assert.deepEqual(Object.keys(body), ["name"]); current.name = body.name;
      return { json: { id: current.id } };
    }
    if (call.method === "DELETE") { assert.equal(call.headers["if-match"], current.eTag); stored.delete(current.id); return { status: 204 }; }
    assert.fail(`Unexpected fixture mutation ${call.method} ${call.url}`);
  });
  const client = createOneDriveClientTransport({ request: fixture.request });
  await client.mkdir(config(), tokens, cloudNamePath("", "Ordner"));
  await client.upload(config(), tokens, cloudNamePath("", "Neu ü.txt"), Buffer.from([0, 1, 255]));
  const created = [...stored.values()].find(value => value.name === "Neu ü.txt"); assert.ok(created); assert.deepEqual(created.bytes, Buffer.from([0, 1, 255]));
  const path = cloudItemPath("", created.id); await client.rename(config(), tokens, path, cloudNamePath("", "Anders.txt")); assert.equal(created.name, "Anders.txt");
  const writes = fixture.requests.filter(call => ["PUT", "POST", "PATCH", "DELETE"].includes(call.method)).length;
  await assert.rejects(client.upload(config(), tokens, cloudNamePath("", "Vorhanden.txt"), Buffer.from("x")), { code: "CLOUD_TARGET_EXISTS" });
  await assert.rejects(client.rename(config(), tokens, path, cloudNamePath("", "Vorhanden.txt")), { code: "CLOUD_TARGET_EXISTS" });
  assert.equal(fixture.requests.filter(call => ["PUT", "POST", "PATCH", "DELETE"].includes(call.method)).length, writes);
  await client.remove(config(), tokens, path, "file"); assert.equal(stored.has(created.id), false);
});

test("OneDrive validates every parent/drive association and blocks remote packages, folder deletion and reparenting", async () => {
  let bad = item("outside", "Outside.txt", "different-root"), requests: string[] = [];
  const request = async (input: string | URL): Promise<CloudHttpResponse> => {
    const url = new URL(input); requests.push(url.pathname);
    if (url.pathname === BASE) return json({ id: DRIVE }); if (url.pathname.endsWith(`/${ROOT}`)) return json(root);
    if (url.pathname.endsWith("/children")) return json({ value: [bad] }); return json(bad);
  };
  const client = createOneDriveClientTransport({ request });
  await assert.rejects(client.list(config(), tokens, ""), { code: "CLOUD_PATH_INVALID" });
  await assert.rejects(client.download(config(), tokens, cloudItemPath("", bad.id)), { code: "CLOUD_PATH_INVALID" });
  bad = { ...item("outside", "WrongDrive"), parentReference: { id: ROOT, driveId: "another-drive" } };
  await assert.rejects(client.list(config(), tokens, ""), { code: "CLOUD_PATH_INVALID" });
  bad = { ...item("outside", "Shortcut"), remoteItem: {} } as typeof bad;
  assert.equal((await client.list(config(), tokens, "")).entries[0]?.unsupported, true);
  await assert.rejects(client.download(config(), tokens, cloudItemPath("", bad.id)), { code: "CLOUD_UNSUPPORTED" });
  const count = requests.length;
  await assert.rejects(client.remove(config(), tokens, cloudItemPath("", "folder"), "directory"), { code: "CLOUD_DIRECTORY_DELETE_UNSUPPORTED" });
  await assert.rejects(client.rename(config(), tokens, cloudItemPath("", "a"), cloudNamePath(cloudItemPath("", "b"), "new")), { code: "CLOUD_UNSUPPORTED" });
  await assert.rejects(client.probe(config({ folder: ".." }), tokens), { code: "CLOUD_PATH_INVALID" });
  assert.equal(requests.length, count);
  assert.ok(requests.every(path => path.startsWith(BASE)));
});

test("OneDrive pagination follows only the exact fixed Graph collection and enforces page/entry bounds", async () => {
  let next = `https://graph.microsoft.com${BASE}/items/${ROOT}/children?$skiptoken=second`, calls = 0;
  const client = createOneDriveClientTransport({ request: async input => {
    const url = new URL(input); if (url.pathname === BASE) return json({ id: DRIVE }); if (url.pathname.endsWith(`/${ROOT}`)) return json(root);
    calls++;
    if (url.searchParams.get("$skiptoken") === "second") return json({ value: [item("b", "B.txt")] });
    return json({ value: [item("a", "A.txt")], "@odata.nextLink": next });
  } });
  assert.equal((await client.list(config(), tokens, "")).entries.length, 2); assert.equal(calls, 2);
  for (next of [`https://evil.invalid${BASE}/items/${ROOT}/children`, `https://graph.microsoft.com${BASE}/items/other/children`, `https://token@graph.microsoft.com${BASE}/items/${ROOT}/children`])
    await assert.rejects(client.list(config(), tokens, ""), { code: "CLOUD_HOST_FORBIDDEN" });
  const many = createOneDriveClientTransport({ request: async input => new URL(input).pathname === BASE ? json({ id: DRIVE }) : new URL(input).pathname.endsWith(`/${ROOT}`) ? json(root)
    : json({ value: Array.from({ length: 5001 }, (_, index) => item(`id${index}`, `File${index}`)) }) });
  await assert.rejects(many.list(config(), tokens, ""), { code: "CLOUD_OUTPUT_LIMIT" });
});

test("OneDrive content redirects never forward Bearer tokens or follow an arbitrary/second redirect", async t => {
  let location = "https://tenant.sharepoint.com/download.aspx?synthetic=only", secondRedirect = false;
  const file = item("file", "File.txt");
  const fixture = await localCloudProviderFixture(t, call => {
    const host = String(call.headers.host).split(":")[0], url = new URL(call.url, "https://graph.microsoft.com");
    if (host === "tenant.sharepoint.com") { assert.equal(call.headers.authorization, undefined); return secondRedirect ? { status: 302, headers: { Location: "https://evil.invalid/" } } : { body: "abc" }; }
    if (url.pathname === BASE) return { json: { id: DRIVE } }; if (url.pathname.endsWith(`/${ROOT}`)) return { json: root };
    if (url.pathname.endsWith("/content")) return { status: 302, headers: { Location: location } }; return { json: file };
  });
  const client = createOneDriveClientTransport({ request: fixture.request }), path = cloudItemPath("", file.id);
  assert.deepEqual(await client.download(config(), tokens, path), Buffer.from("abc"));
  for (location of ["http://dl.files.1drv.com/x", "https://evil.files.1drv.com.attacker.invalid/x", "https://user:secret@dl.files.1drv.com/x", "https://dl.files.1drv.com:444/x", "https://127.0.0.1/x"]) {
    const before = fixture.attempts.filter(call => call.policy === "download").length;
    await assert.rejects(client.download(config(), tokens, path), { code: "CLOUD_REDIRECT_REJECTED" });
    assert.equal(fixture.attempts.filter(call => call.policy === "download").length, before);
  }
  location = "https://tenant.sharepoint.com/download.aspx"; secondRedirect = true;
  await assert.rejects(client.download(config(), tokens, path), { code: "CLOUD_REDIRECT_REJECTED" });
  assert.ok(fixture.attempts.filter(call => call.policy === "download").every(call => Object.keys(call.headers).length === 0));
});

test("OneDrive enforces read-only, file size, strong ETags, response identity and sanitized provider errors", async t => {
  let file = item("file", "File.txt"), status = 200, binary = Buffer.from("abc");
  const fixture = await localCloudProviderFixture(t, call => {
    const url = new URL(call.url, "https://graph.microsoft.com");
    if (status !== 200) return { status, json: { error: { message: "token=private-access-secret" } } };
    if (url.pathname === BASE) return { json: { id: DRIVE } }; if (url.pathname.endsWith(`/${ROOT}`)) return { json: root };
    if (url.pathname.endsWith("/content")) return { body: binary }; return { json: file };
  });
  const client = createOneDriveClientTransport({ request: fixture.request, maxFileBytes: 8 }), path = cloudItemPath("", file.id);
  const readOnly = config({ readOnly: true });
  for (const work of [() => client.upload(readOnly, tokens, cloudNamePath("", "new"), Buffer.from("x")), () => client.mkdir(readOnly, tokens, cloudNamePath("", "new")),
    () => client.rename(readOnly, tokens, path, cloudNamePath("", "new")), () => client.remove(readOnly, tokens, path, "file")]) await assert.rejects(work(), { code: "CLOUD_READ_ONLY" });
  assert.equal(fixture.requests.length, 0);
  file = { ...file, eTag: 'W/"weak"' }; await assert.rejects(client.download(config(), tokens, path), { code: "CLOUD_PRECONDITION_FAILED" });
  assert.ok(!fixture.requests.some(call => call.url.includes("/content")));
  file = item("file", "File.txt"); binary = Buffer.alloc(9); await assert.rejects(client.download(config(), tokens, path), { code: "CLOUD_FILE_TOO_LARGE" });
  binary = Buffer.from("short"); await assert.rejects(client.download(config(), tokens, path), { code: "CLOUD_PRECONDITION_FAILED" });
  file = { ...file, id: "mismatch" }; await assert.rejects(client.download(config(), tokens, path), { code: "CLOUD_RESPONSE_INVALID" });
  status = 401; await assert.rejects(client.probe(config(), tokens), error => { assert.ok(error instanceof CloudClientError); assert.equal(error.code, "CLOUD_AUTH_FAILED"); assert.ok(!JSON.stringify(error).includes("private-access-secret")); return true; });
});
