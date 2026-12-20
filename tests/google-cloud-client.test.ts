import assert from "node:assert/strict";
import { test } from "node:test";
import { createGoogleClientTransport } from "../apps/backend/src/system/routes/explorer/cloud/providers/google-client.ts";
import { cloudItemPath, cloudNamePath } from "../apps/backend/src/system/routes/explorer/cloud/cloud-paths.ts";
import type { CloudConfig, CloudTokens } from "../apps/backend/src/system/routes/explorer/cloud/cloud-contracts.ts";
import type { CloudHttpResponse } from "../apps/backend/src/system/routes/explorer/cloud/cloud-http.ts";
import { localCloudProviderFixture } from "./fixtures/local-cloud-provider-fixture.ts";

const FOLDER = "application/vnd.google-apps.folder";
const ROOT = "configured-root";
const tokens: CloudTokens = { accessToken: "Synthetic-Google-Access-Only", tokenType: "Bearer" };
const config = (changes: Partial<CloudConfig> = {}): CloudConfig => ({ name: "Google Fixture", provider: "google", folder: ROOT, readOnly: false, ...changes });
const item = (id: string, name: string, parent = ROOT, mimeType = "application/octet-stream", size = 3) => ({ id, name, mimeType, parents: [parent],
  ...(mimeType.startsWith("application/vnd.google-apps.") ? {} : { size: String(size) }), modifiedTime: "2026-12-18T12:00:00.000Z", trashed: false });
const root = { id: ROOT, name: "Selected root", mimeType: FOLDER, parents: [], trashed: false };
const json = (value: unknown, status = 200): CloudHttpResponse => ({ status, headers: {}, bytes: Buffer.from(JSON.stringify(value)) });

test("Google real local TLS fixture exercises ID browsing, duplicate names, binary content and same-parent mutations", async t => {
  type Stored = ReturnType<typeof item> & { bytes?: Buffer };
  const stored = new Map<string, Stored>([
    ["duplicate-a", { ...item("duplicate-a", "Same.txt"), bytes: Buffer.from("one") }],
    ["duplicate-b", { ...item("duplicate-b", "Same.txt"), bytes: Buffer.from("two") }],
    ["native-doc", item("native-doc", "Document", ROOT, "application/vnd.google-apps.document")],
    ["shortcut", item("shortcut", "Shortcut", ROOT, "application/vnd.google-apps.shortcut")],
  ]);
  let sequence = 0, pending: { name: string; parents: string[]; mimeType: string } | undefined;
  const fixture = await localCloudProviderFixture(t, call => {
    assert.equal(call.headers.authorization, `Bearer ${tokens.accessToken}`);
    const url = new URL(call.url, "https://www.googleapis.com"), id = decodeURIComponent(url.pathname.slice("/drive/v3/files/".length));
    if (url.pathname === "/upload/drive/v3/files" && call.method === "POST") {
      assert.equal(url.searchParams.get("uploadType"), "resumable");
      assert.equal(call.headers["x-upload-content-type"], "application/octet-stream");
      pending = JSON.parse(call.bytes.toString()) as typeof pending;
      assert.ok(pending); assert.equal(pending.parents.length, 1);
      return { headers: { Location: "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture-only" } };
    }
    if (url.pathname === "/upload/drive/v3/files" && call.method === "PUT") {
      assert.ok(pending); assert.equal(url.searchParams.get("upload_id"), "fixture-only");
      const created = { ...item(`created-${++sequence}`, pending.name, pending.parents[0], pending.mimeType, call.bytes.length), bytes: call.bytes };
      stored.set(created.id, created); pending = undefined;
      return { json: created };
    }
    if (url.pathname === "/drive/v3/files" && call.method === "GET") {
      const query = url.searchParams.get("q") || "", parent = /^'([^']+)' in parents and trashed = false/u.exec(query)?.[1];
      assert.ok(parent); assert.equal(url.searchParams.get("spaces"), "drive");
      assert.equal(url.searchParams.get("supportsAllDrives"), "true"); assert.equal(url.searchParams.get("includeItemsFromAllDrives"), "true");
      const rawName = / and name = '(.*)'$/u.exec(query)?.[1], name = rawName?.replace(/\\(['\\])/gu, "$1");
      return { json: { files: [...stored.values()].filter(value => value.parents.includes(parent) && (name === undefined || value.name === name)) } };
    }
    if (url.pathname === "/drive/v3/files" && call.method === "POST") {
      const body = JSON.parse(call.bytes.toString()) as { name: string; mimeType: string; parents: string[] };
      assert.equal(body.mimeType, FOLDER); assert.equal(body.parents.length, 1);
      const created = item(`folder-${++sequence}`, body.name, body.parents[0], FOLDER); stored.set(created.id, created);
      return { json: created };
    }
    if (url.pathname.startsWith("/drive/v3/files/") && call.method === "GET") {
      assert.equal(url.searchParams.get("supportsAllDrives"), "true");
      if (id === ROOT || id === "root") return { json: root };
      const found = stored.get(id); if (!found) return { status: 404 };
      if (url.searchParams.get("alt") === "media") return { body: found.bytes || Buffer.alloc(0) };
      assert.ok(url.searchParams.get("fields")?.includes("parents")); return { json: found };
    }
    if (url.pathname.startsWith("/drive/v3/files/") && call.method === "PATCH") {
      const found = stored.get(id); assert.ok(found);
      assert.equal(call.headers["if-match"], undefined, "Drive v3 has no fabricated ETag precondition");
      const body = JSON.parse(call.bytes.toString()) as { name: string }; assert.deepEqual(Object.keys(body), ["name"]);
      found.name = body.name; return { json: found };
    }
    if (url.pathname.startsWith("/drive/v3/files/") && call.method === "DELETE") {
      const found = stored.get(id); assert.ok(found); assert.notEqual(found.mimeType, FOLDER);
      stored.delete(id); return { status: 204 };
    }
    assert.fail(`Unexpected fixture request ${call.method} ${call.url}`);
  });
  const client = createGoogleClientTransport({ request: fixture.request });
  assert.equal((await client.probe(config(), tokens)).ok, true);
  assert.equal((await client.probe(config({ folder: "" }), tokens)).ok, true, "Empty configured root uses the provider root alias");
  const listing = await client.list(config(), tokens, "");
  const same = listing.entries.filter(value => value.name === "Same.txt"); assert.equal(same.length, 2); assert.notEqual(same[0]?.path, same[1]?.path);
  assert.deepEqual(listing.trail, []);
  assert.equal(listing.entries.find(value => value.name === "Document")?.unsupported, true);
  assert.equal(listing.entries.find(value => value.name === "Shortcut")?.unsupported, true);
  assert.deepEqual(await client.download(config(), tokens, cloudItemPath("", "duplicate-a")), Buffer.from("one"));
  assert.deepEqual(await client.download(config(), tokens, cloudItemPath("", "duplicate-b")), Buffer.from("two"));
  const beforeNative = fixture.requests.length;
  await assert.rejects(client.download(config(), tokens, cloudItemPath("", "native-doc")), { code: "CLOUD_UNSUPPORTED" });
  assert.equal(fixture.requests.slice(beforeNative).some(call => new URL(call.url, "https://www.googleapis.com").searchParams.get("alt") === "media"), false);
  await client.mkdir(config(), tokens, cloudNamePath("", "Ordner"));
  const directory = (await client.list(config(), tokens, "")).entries.find(value => value.name === "Ordner"); assert.ok(directory);
  const nested = await client.list(config(), tokens, directory.path); assert.deepEqual(nested.trail, [{ name: "Ordner", path: directory.path }]);
  const name = "Beleg ' [1] ?#:%.txt";
  await client.upload(config(), tokens, cloudNamePath(directory.path, name), Buffer.from([0, 1, 255]));
  const created = (await client.list(config(), tokens, directory.path)).entries[0]; assert.ok(created);
  assert.deepEqual(await client.download(config(), tokens, created.path), Buffer.from([0, 1, 255]));
  await assert.rejects(client.upload(config(), tokens, cloudNamePath(directory.path, name), Buffer.from("must not overwrite")), { code: "CLOUD_TARGET_EXISTS" });
  const beforeRename = fixture.requests.filter(call => call.method === "PATCH").length;
  await client.rename(config(), tokens, cloudItemPath("", "duplicate-a"), cloudNamePath("", "Same.txt"));
  assert.equal(fixture.requests.filter(call => call.method === "PATCH").length, beforeRename, "Same-name rename is a no-op even where duplicate names already exist");
  await client.rename(config(), tokens, created.path, cloudNamePath(directory.path, "Neu.txt"));
  await client.rename(config(), tokens, cloudItemPath("", "duplicate-a"), cloudNamePath("", "Neu.txt"));
  await assert.rejects(client.rename(config(), tokens, cloudItemPath("", "duplicate-b"), cloudNamePath("", "Neu.txt")), { code: "CLOUD_TARGET_EXISTS" });
  await client.remove(config(), tokens, created.path, "file"); assert.equal((await client.list(config(), tokens, directory.path)).entries.length, 0);
  const beforeDirectoryDelete = fixture.requests.length;
  await assert.rejects(client.remove(config(), tokens, directory.path, "directory"), { code: "CLOUD_DIRECTORY_DELETE_UNSUPPORTED" });
  assert.equal(fixture.requests.length, beforeDirectoryDelete);
  assert.ok(fixture.requests.every(call => call.headers.host === `www.googleapis.com:${fixture.port}`));
  assert.ok(fixture.attempts.every(attempt => new URL(attempt.url).origin === "https://www.googleapis.com" && attempt.policy === "api"));
});

test("Google walks every ID parent association and refuses foreign, cyclic or mismatched identities before content", async t => {
  let child = item("wanted", "Foreign.txt", "outside-root"), mode = "metadata";
  const fixture = await localCloudProviderFixture(t, call => {
    const url = new URL(call.url, "https://www.googleapis.com");
    if (url.pathname === `/drive/v3/files/${ROOT}`) return { json: root };
    if (url.pathname === "/drive/v3/files/wanted") return { json: child };
    if (url.pathname === "/drive/v3/files" && mode === "listing") return { json: { files: [child] } };
    assert.fail("A rejected path must not issue content or mutation requests");
  });
  const client = createGoogleClientTransport({ request: fixture.request });
  await assert.rejects(client.download(config(), tokens, cloudItemPath("", "wanted")), { code: "CLOUD_PATH_INVALID" });
  mode = "listing";
  await assert.rejects(client.list(config(), tokens, ""), { code: "CLOUD_PATH_INVALID" });
  child = { ...child, id: "different-id", parents: [ROOT] };
  await assert.rejects(client.download(config(), tokens, cloudItemPath("", "wanted")), { code: "CLOUD_RESPONSE_INVALID" });
  const before = fixture.requests.length;
  await assert.rejects(client.list(config(), tokens, cloudItemPath("", ROOT)), { code: "CLOUD_PATH_INVALID" });
  assert.equal(fixture.requests.length, before + 1, "A root ID cannot be repeated as a relative child");
  assert.equal(fixture.requests.some(call => call.url.includes("alt=media") || call.method !== "GET"), false);
});

test("Google follows page tokens as opaque data and rejects repeated, incomplete, duplicate-ID and oversized listings", async t => {
  let mode = "pages", lists = 0;
  const fixture = await localCloudProviderFixture(t, call => {
    const url = new URL(call.url, "https://www.googleapis.com");
    if (url.pathname === `/drive/v3/files/${ROOT}`) return { json: root };
    assert.equal(url.pathname, "/drive/v3/files"); lists++;
    if (mode === "pages") return { json: url.searchParams.has("pageToken")
      ? { files: [item("two", "Same.txt") ] }
      : { files: [item("one", "Same.txt")], nextPageToken: "https://foreign.invalid/opaque?x=1" } };
    if (mode === "repeat") return { json: { files: [], nextPageToken: "repeated" } };
    if (mode === "incomplete") return { json: { files: [], incompleteSearch: true } };
    if (mode === "duplicates") return { json: { files: [item("same", "A"), item("same", "B")] } };
    if (mode === "oversized") return { json: { files: Array.from({ length: 5001 }, (_, index) => item(`id${index}`, `File${index}`)) } };
    return { json: { files: [{ ...item("bad-size", "A"), size: "9007199254740992" }] } };
  });
  const client = createGoogleClientTransport({ request: fixture.request });
  const result = await client.list(config(), tokens, ""); assert.equal(result.entries.length, 2); assert.equal(lists, 2);
  assert.equal(new URL(fixture.requests.at(-1)!.url, "https://www.googleapis.com").searchParams.get("pageToken"), "https://foreign.invalid/opaque?x=1");
  for (const [value, code] of [["repeat", "CLOUD_RESPONSE_INVALID"], ["incomplete", "CLOUD_RESPONSE_INVALID"], ["duplicates", "CLOUD_RESPONSE_INVALID"],
    ["oversized", "CLOUD_OUTPUT_LIMIT"], ["bad-size", "CLOUD_RESPONSE_INVALID"]]) {
    mode = value!; await assert.rejects(client.list(config(), tokens, ""), { code });
  }
});

test("Google upload session URLs cannot forward bearer credentials outside the fixed Drive upload endpoint", async t => {
  let location: string | undefined;
  const fixture = await localCloudProviderFixture(t, call => {
    const url = new URL(call.url, "https://www.googleapis.com");
    if (url.pathname === `/drive/v3/files/${ROOT}`) return { json: root };
    if (url.pathname === "/drive/v3/files") return { json: { files: [] } };
    if (url.pathname === "/upload/drive/v3/files" && call.method === "POST") return { ...(location ? { headers: { Location: location } } : {}) };
    assert.fail("Rejected upload session must never be used");
  });
  const client = createGoogleClientTransport({ request: fixture.request });
  const sessions = ["https://evil.invalid/upload/drive/v3/files?uploadType=resumable&upload_id=x",
    "http://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x",
    "https://www.googleapis.com:444/upload/drive/v3/files?uploadType=resumable&upload_id=x",
    "https://user:password@www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x",
    "https://www.googleapis.com/other?uploadType=resumable&upload_id=x",
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x#fragment"];
  for (const value of sessions) {
    location = value;
    await assert.rejects(client.upload(config(), tokens, cloudNamePath("", "New.txt"), Buffer.from("x")), { code: "CLOUD_HOST_FORBIDDEN" });
  }
  location = undefined;
  await assert.rejects(client.upload(config(), tokens, cloudNamePath("", "New.txt"), Buffer.from("x")), { code: "CLOUD_RESPONSE_INVALID" });
  assert.equal(fixture.requests.some(call => call.method === "PUT"), false);
  assert.ok(fixture.attempts.every(attempt => new URL(attempt.url).hostname === "www.googleapis.com"));
});

test("Google enforces read-only, file size, unsupported entries, target identity and stable provider error codes", async t => {
  let failure = 0, unsupported = false, size = 4;
  const fixture = await localCloudProviderFixture(t, call => {
    if (failure) return { status: failure, json: { error: { message: "sensitive provider text must never escape" } } };
    const url = new URL(call.url, "https://www.googleapis.com");
    if (url.pathname === `/drive/v3/files/${ROOT}`) return { json: root };
    if (url.searchParams.get("alt") === "media") return { body: Buffer.from("too large") };
    if (url.pathname === "/drive/v3/files/file") return { json: item("file", "File.txt", ROOT, unsupported ? "application/vnd.google-apps.shortcut" : "application/octet-stream", size) };
    assert.fail(`Unexpected fixture request ${call.method} ${call.url}`);
  });
  const client = createGoogleClientTransport({ request: fixture.request, maxFileBytes: 3 }), readOnly = config({ readOnly: true });
  const existing = cloudItemPath("", "file"), target = cloudNamePath("", "New.txt");
  await assert.rejects(client.upload(readOnly, tokens, target, Buffer.from("x")), { code: "CLOUD_READ_ONLY" });
  await assert.rejects(client.mkdir(readOnly, tokens, target), { code: "CLOUD_READ_ONLY" });
  await assert.rejects(client.rename(readOnly, tokens, existing, target), { code: "CLOUD_READ_ONLY" });
  await assert.rejects(client.remove(readOnly, tokens, existing, "file"), { code: "CLOUD_READ_ONLY" });
  await assert.rejects(client.upload(config(), tokens, target, Buffer.from("1234")), { code: "CLOUD_FILE_TOO_LARGE" });
  await assert.rejects(client.download(config(), tokens, "name-based.txt"), { code: "CLOUD_PATH_INVALID" });
  await assert.rejects(client.download(config(), tokens, ""), { code: "CLOUD_PATH_INVALID" });
  await assert.rejects(client.upload(config(), tokens, existing, Buffer.from("x")), { code: "CLOUD_PATH_INVALID" });
  await assert.rejects(client.rename(config(), tokens, existing, cloudNamePath(cloudItemPath("", "folder"), "New.txt")), { code: "CLOUD_UNSUPPORTED" });
  assert.equal(fixture.requests.length, 0, "Input guards run before any provider request");
  await assert.rejects(client.download(config(), tokens, existing), { code: "CLOUD_FILE_TOO_LARGE" });
  assert.equal(fixture.requests.some(call => call.url.includes("alt=media")), false);
  size = 3;
  await assert.rejects(client.download(config(), tokens, existing), { code: "CLOUD_FILE_TOO_LARGE" });
  assert.equal(fixture.requests.some(call => call.url.includes("alt=media")), true, "Actual downloaded bytes remain bounded when metadata understates the size");
  unsupported = true;
  for (const operation of [() => client.download(config(), tokens, existing), () => client.rename(config(), tokens, existing, target), () => client.remove(config(), tokens, existing, "file")])
    await assert.rejects(operation(), { code: "CLOUD_UNSUPPORTED" });
  for (const [status, code] of [[401, "CLOUD_AUTH_FAILED"], [403, "CLOUD_ACCESS_DENIED"], [404, "CLOUD_NOT_FOUND"], [409, "CLOUD_TARGET_EXISTS"],
    [412, "CLOUD_PRECONDITION_FAILED"], [429, "CLOUD_RATE_LIMITED"], [503, "CLOUD_OPERATION_FAILED"], [302, "CLOUD_REDIRECT_REJECTED"]] as const) {
    failure = status; await assert.rejects(client.probe(config(), tokens), error => {
      assert.equal((error as { code: string }).code, code); assert.equal(String(error).includes("sensitive"), false); return true;
    });
  }
  assert.throws(() => createGoogleClientTransport({ maxFileBytes: 25 * 1024 * 1024 + 1 }), { code: "CLOUD_CONFIG_INVALID" });
});

test("Google requires complete binary bytes and final operation statuses instead of treating accepted work as complete", async t => {
  let mode = "download", status = 200, body = Buffer.from("abc");
  const fixture = await localCloudProviderFixture(t, call => {
    const url = new URL(call.url, "https://www.googleapis.com");
    if (url.pathname === `/drive/v3/files/${ROOT}`) return { json: root };
    if (url.pathname === "/drive/v3/files/file" && call.method === "GET") {
      if (url.searchParams.get("alt") === "media") return { status, body, headers: { "Transfer-Encoding": "chunked" } };
      return { json: item("file", "Old.txt") };
    }
    if (url.pathname === "/drive/v3/files" && call.method === "GET") return { json: { files: [] } };
    if (url.pathname === "/drive/v3/files/file" && call.method === "DELETE") return { status };
    if (url.pathname === "/drive/v3/files/file" && call.method === "PATCH") return { status, json: item("file", "New.txt") };
    if (url.pathname === "/drive/v3/files" && call.method === "POST") return { status, json: item("new-folder", "New.txt", ROOT, FOLDER) };
    if (url.pathname === "/upload/drive/v3/files" && call.method === "POST") return {
      status: mode === "init" ? status : 200,
      headers: { Location: "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture-only" },
    };
    if (url.pathname === "/upload/drive/v3/files" && call.method === "PUT") return { status, json: item("uploaded", "New.txt", ROOT, "application/octet-stream", 1) };
    assert.fail(`Unexpected fixture request ${call.method} ${call.url}`);
  });
  const client = createGoogleClientTransport({ request: fixture.request }), existing = cloudItemPath("", "file"), target = cloudNamePath("", "New.txt");
  for (const value of [202, 206]) {
    status = value; await assert.rejects(client.download(config(), tokens, existing), { code: "CLOUD_RESPONSE_INVALID" });
  }
  status = 200;
  for (const value of ["a", "abcd"]) {
    body = Buffer.from(value); await assert.rejects(client.download(config(), tokens, existing), { code: "CLOUD_PRECONDITION_FAILED" });
  }
  body = Buffer.from("abc"); assert.deepEqual(await client.download(config(), tokens, existing), body);
  status = 202;
  await assert.rejects(client.remove(config(), tokens, existing, "file"), { code: "CLOUD_RESPONSE_INVALID" });
  await assert.rejects(client.rename(config(), tokens, existing, target), { code: "CLOUD_RESPONSE_INVALID" });
  await assert.rejects(client.mkdir(config(), tokens, target), { code: "CLOUD_RESPONSE_INVALID" });
  mode = "init";
  const putsBefore = fixture.requests.filter(call => call.method === "PUT").length;
  await assert.rejects(client.upload(config(), tokens, target, Buffer.from("x")), { code: "CLOUD_RESPONSE_INVALID" });
  assert.equal(fixture.requests.filter(call => call.method === "PUT").length, putsBefore, "An incomplete initiation cannot start a content upload");
  mode = "final";
  await assert.rejects(client.upload(config(), tokens, target, Buffer.from("x")), { code: "CLOUD_RESPONSE_INVALID" });
  status = 201;
  await client.mkdir(config(), tokens, target);
  await client.upload(config(), tokens, target, Buffer.from("x"));
});

test("Google rejects malformed JSON/metadata and checks configured root identity using injected requests only", async () => {
  const malformed = createGoogleClientTransport({ request: async () => ({ status: 200, headers: {}, bytes: Buffer.from("not JSON") }) });
  await assert.rejects(malformed.probe(config(), tokens), { code: "CLOUD_RESPONSE_INVALID" });
  for (const value of [[], { ...root, id: "another-root" }, { ...root, mimeType: "application/octet-stream", size: "0" }, { ...root, trashed: true },
    { ...root, name: "bad\nname" }, { ...root, parents: ["one", "two"] }]) {
    const client = createGoogleClientTransport({ request: async () => json(value) });
    await assert.rejects(client.probe(config(), tokens));
  }
  let calls = 0;
  const client = createGoogleClientTransport({ request: async () => { calls++; return json(root); } });
  await assert.rejects(client.probe(config({ provider: "onedrive" }), tokens), { code: "CLOUD_CONFIG_INVALID" });
  await assert.rejects(client.probe(config({ folder: ".." }), tokens), { code: "CLOUD_PATH_INVALID" });
  await assert.rejects(client.probe(config(), { ...tokens, accessToken: "bad\r\nheader" }), { code: "CLOUD_AUTH_FAILED" });
  assert.equal(calls, 0);
});
