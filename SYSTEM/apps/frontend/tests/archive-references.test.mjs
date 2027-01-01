import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveReferenceError, createArchiveReferencesApi, isArchiveFileId, isArchiveFolderId } from "../src/system/desktop/api/archiveReferencesApi.js";
import { archiveClipboardEntry } from "../src/system/desktop/views/desktop/desktopArchiveClipboard.js";

const sourceFileId = "cm5xq8vea000010p9h86hf001", targetFolderId = "cm5j8a0x10000q5sqb4j3k2l1";
const input = { sourceFileId, targetFolderId };
const file = extra => ({ id: sourceFileId, type: "file", folderId: targetFolderId, displayName: "Bericht.pdf", originalName: "Bericht.pdf",
  mimeType: "application/pdf", sizeBytes: 120, fileReference: true, canRename: false, ...extra });
const reply = extra => ({ ok: true, file: file(extra) });
const uploadedFileId = "3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a";

test("uploaded UUID files retain their original ID through the clipboard and copy API while target folders stay CUID-only", async () => {
  const uploaded = file({ id: uploadedFileId, sourceFileId: uploadedFileId, canCopy: true });
  const entry = archiveClipboardEntry(uploaded, "owner-a:club-a");
  assert.deepEqual(entry, { sourceFileId: uploadedFileId, displayName: "Bericht.pdf", ownerKey: "owner-a:club-a" });
  assert.equal(isArchiveFileId(uploadedFileId), true);
  assert.equal(isArchiveFolderId(uploadedFileId), false);
  assert.equal(isArchiveFolderId(targetFolderId), true);
  const calls = [];
  const api = createArchiveReferencesApi("session-a", { request: async (route, options) => {
    calls.push({ route, options });
    return { ok: true, file: uploaded };
  } });
  const result = await api.create({ sourceFileId: entry.sourceFileId, targetFolderId });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options.body, { sourceFileId: uploadedFileId, targetFolderId });
  assert.equal(result.file.id, uploadedFileId);
  assert.equal(result.file.folderId, targetFolderId);
  await assert.rejects(api.create({ sourceFileId: uploadedFileId, targetFolderId: uploadedFileId }), { code: "FILE_REFERENCE_INPUT_INVALID" });
  assert.equal(calls.length, 1, "a UUID target must never be sent as an archive folder");
});

test("archive copy sends one sensitive authenticated metadata-only mutation and returns a bounded public result", async () => {
  const calls = [];
  const api = createArchiveReferencesApi("session-a", { request: async (route, options) => {
    calls.push({ route, options });
    return reply({ referenceId: "00112233-4455-6677-8899-aabbccddeeff", objectKey: "/private/blob", secret: "private-token", folder: { token: "forbidden" } });
  } });
  const result = await api.create({ ...input, ownerId: "forged", objectKey: "/forged", token: "forged" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, "/api/system/explorer/workspace/file-references");
  assert.deepEqual(calls[0].options.body, input);
  for (const [key, expected] of Object.entries({ token: "session-a", method: "POST", sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" })) {
    assert.equal(calls[0].options[key], expected);
  }
  assert.equal(result.ok, true);
  assert.equal(result.file.id, sourceFileId);
  assert.equal(result.file.folderId, targetFolderId);
  assert.equal(JSON.stringify(result).includes("private"), false);
  assert.equal(Object.hasOwn(result.file, "folder"), false);
});

test("invalid original IDs, missing authentication and pre-aborted mutations never issue a request", async () => {
  const request = async () => assert.fail("invalid input must never be sent");
  const api = createArchiveReferencesApi("session-a", { request });
  for (const value of [null, {}, { ...input, sourceFileId: "doc-archive:documents" }, { ...input, sourceFileId: "00112233-4455-6677-8899-aabbccddeefg" }, { ...input, targetFolderId: uploadedFileId },
    { ...input, targetFolderId: "preview-folder" }, { ...input, targetFolderId: targetFolderId + " " }]) {
    await assert.rejects(api.create(value), { code: "FILE_REFERENCE_INPUT_INVALID" });
  }
  await assert.rejects(createArchiveReferencesApi("", { request }).create(input), { code: "UNAUTHENTICATED" });
  const controller = new AbortController(); controller.abort(new Error("/private/abort-reason"));
  await assert.rejects(api.create(input, { signal: controller.signal }), { name: "AbortError", message: "Abgebrochen" });
});

test("mismatched and malformed success responses cannot claim a copied file", async () => {
  for (const extra of [{ id: targetFolderId }, { folderId: sourceFileId }, { type: "folder" }, { fileReference: false }, { canRename: true },
    { displayName: "secret\npath" }, { sizeBytes: -1 }, { originalName: undefined }, { referenceId: "/private/blob" }, { createdAt: "/private/blob" }]) {
    await assert.rejects(createArchiveReferencesApi("session-a", { request: async () => reply(extra) }).create(input), { code: "FILE_REFERENCE_RESPONSE_INVALID" });
  }
  await assert.rejects(createArchiveReferencesApi("session-a", { request: async () => ({ ok: false, file: file() }) }).create(input), { code: "FILE_REFERENCE_RESPONSE_INVALID" });
});

test("a failed mutation is never replayed and backend bodies or secrets never enter errors", async () => {
  let calls = 0;
  const api = createArchiveReferencesApi("session-a", { request: async () => {
    calls++; throw Object.assign(new Error("/private/server/path?token=secret"), { status: 403, code: "PRIVATE_BACKEND_SECRET", data: { token: "secret" } });
  } });
  await assert.rejects(api.create(input), error => {
    assert.equal(error.status, 403);
    assert.equal(error.code, "FILE_REFERENCE_FAILED");
    assert.equal(error.message.includes("secret"), false);
    assert.equal(error.message.includes("/private"), false);
    assert.equal(Object.hasOwn(error, "data"), false);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(archiveReferenceError(new Error("/private/token" )).includes("/private"), false);
});

test("session cancellation suppresses a late success without replay", async () => {
  let resolve, calls = 0;
  const pending = new Promise(done => { resolve = done; });
  const controller = new AbortController();
  const task = createArchiveReferencesApi("session-a", { request: async (_route, options) => {
    calls++; assert.equal(options.signal.aborted, false); return pending;
  } }).create(input, { signal: controller.signal });
  controller.abort(new Error("private abort reason")); resolve(reply());
  await assert.rejects(task, { name: "AbortError", message: "Abgebrochen" });
  assert.equal(calls, 1);
});

test("the session clipboard holds one original file reference and rejects non-copyable sources", () => {
  const source = file({ canCopy: true, sourceFileId, sourceFolderId: targetFolderId, objectKey: "secret", token: "secret", bytes: "secret" });
  const entry = archiveClipboardEntry(source, "owner-a:club-a");
  assert.deepEqual(entry, { sourceFileId, displayName: "Bericht.pdf", ownerKey: "owner-a:club-a" });
  assert.equal(Object.isFrozen(entry), true);
  for (const extra of [{ id: "doc-archive:documents" }, { type: "folder" }, { canCopy: false }, { canCopy: undefined }, { sourceFileId: targetFolderId },
    { permissions: { read: false, copy: true } }, { folder: { permissions: { read: true, copy: false } } }, { displayName: "private\npath" }]) {
    assert.equal(archiveClipboardEntry({ ...source, ...extra }, "owner-a:club-a"), null);
  }
  assert.equal(archiveClipboardEntry(source, ""), null);
  assert.notEqual(archiveClipboardEntry(source, "owner-b:club-a").ownerKey, entry.ownerKey);
});
