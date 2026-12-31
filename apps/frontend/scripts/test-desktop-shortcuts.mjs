import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDesktopShortcut, desktopOwnerScope, normalizeDesktopShortcuts, readDesktopShortcuts,
  removeDesktopShortcut, renameDesktopShortcut, saveDesktopShortcuts, shortcutLocation, shortcutStorageKey,
} from "../src/system/desktop/views/desktop/memberDesktopShortcuts.ts";

const folder = { id: "private-folder", name: "Einkauf", permissions: { write: true }, token: "must-not-be-saved" };
const ref = () => createDesktopShortcut({ title: "Meine Einkäufe", target: { kind: "folder", folder, trail: [folder] } }, "shortcut-test-folder");
const memoryStorage = () => { const data = new Map(); return { getItem(key) { return data.get(key) ?? null; }, setItem(key, value) { data.set(key, value); } }; };

test("personal names and desktop reference removal never alter the source", () => {
  const original = structuredClone(folder), shortcut = ref();
  const renamed = renameDesktopShortcut([shortcut], shortcut.id, "  Für die Kasse  ");
  assert.equal(renamed[0].title, "Für die Kasse");
  assert.deepEqual(renamed[0].target.folder, { id: folder.id, name: folder.name });
  assert.equal(renamed[0].target.folder.name, "Einkauf");
  assert.deepEqual(removeDesktopShortcut(renamed, shortcut.id), []);
  assert.deepEqual(folder, original);
  assert.equal(shortcutLocation(shortcut.target).folder.id, folder.id);
  assert.equal("permissions" in shortcut.target.folder, false);
  assert.equal("token" in shortcut.target.folder, false);
});

test("persistence is isolated by both account and organization", () => {
  const store = memoryStorage(), scope = desktopOwnerScope("alice", "verein-a");
  saveDesktopShortcuts(scope, [ref()], store);
  assert.equal(readDesktopShortcuts(scope, store).shortcuts.length, 1);
  assert.equal(readDesktopShortcuts(desktopOwnerScope("bob", "verein-a"), store).shortcuts.length, 0);
  assert.equal(readDesktopShortcuts(desktopOwnerScope("alice", "verein-b"), store).shortcuts.length, 0);
  assert.notEqual(shortcutStorageKey(desktopOwnerScope("a:b", "c")), shortcutStorageKey(desktopOwnerScope("b", "c:a")));
  assert.equal(saveDesktopShortcuts(null, [ref()], store).shortcuts.length, 0);
});

test("opaque sandbox retains session names and references without claiming persistence", () => {
  const scope = desktopOwnerScope("opaque-user", "org"), denied = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(saveDesktopShortcuts(scope, [ref()], denied).persistent, false);
  const restored = readDesktopShortcuts(scope, denied);
  assert.equal(restored.persistent, false);
  assert.equal(restored.shortcuts[0].title, "Meine Einkäufe");
  saveDesktopShortcuts(scope, [], denied);
  assert.deepEqual(readDesktopShortcuts(scope, denied).shortcuts, []);
});

test("Meine Dokumente is a reference to the existing protected document view", () => {
  const entry = createDesktopShortcut({ title: "Meine Dokumente", target: { kind: "documents", token: "ignore" } }, "shortcut-documents");
  assert.deepEqual(entry.target, { kind: "documents" });
  assert.deepEqual(shortcutLocation(entry.target), { documents: true, folder: null, trail: [] });
});

test("application references retain a registry ID, never a launch callback or URL", () => {
  const entry = createDesktopShortcut({ title: "KontorApp", target: {
    kind: "application", applicationId: "authorized-module", onOpen() {}, url: "javascript:alert(1)",
  } }, "shortcut-application");
  assert.deepEqual(entry.target, { kind: "application", applicationId: "authorized-module" });
  assert.equal(shortcutLocation(entry.target), null);
});

test("malformed or unsupported shortcut targets cannot launch code or URL schemes", () => {
  assert.equal(createDesktopShortcut({ title: "Danger", target: { kind: "url", href: "javascript:alert(1)" } }), null);
  assert.equal(createDesktopShortcut({ title: "", target: { kind: "documents" } }), null);
  const valid = ref();
  assert.deepEqual(normalizeDesktopShortcuts([valid, valid, { ...valid, id: "computer" }]), [valid]);
  const store = { getItem() { return '{bad json'; }, setItem() {} };
  assert.deepEqual(readDesktopShortcuts(desktopOwnerScope("corrupted"), store).shortcuts, []);
});

import { parseArchiveFileDrop } from "../src/system/desktop/views/desktop/desktopArchiveDrag.ts";

test("document drops require matching account/Core scope and a matching immutable file ID", () => {
  const payload = {ownerKey:"core:org:alice",fileId:"archive-a",file:{id:"archive-a",displayName:"Rechnung.pdf",originalName:"upload.pdf",mimeType:"application/pdf",sizeBytes:500}};
  assert.equal(parseArchiveFileDrop(JSON.stringify(payload),"core:org:alice").id,"archive-a");
  assert.equal(parseArchiveFileDrop(JSON.stringify(payload),"core:org:bob"),null);
  assert.equal(parseArchiveFileDrop(JSON.stringify({...payload,fileId:"other"}),"core:org:alice"),null);
  assert.equal(parseArchiveFileDrop("invalid-json","core:org:alice"),null);
});

test("document-drop metadata cannot supply a launch URL, permissions or code", () => {
  const payload = {ownerKey:"scope",fileId:"a",file:{id:"a",displayName:"Document",href:"javascript:alert(1)",permissions:{write:true},token:"private"}};
  const file = parseArchiveFileDrop(JSON.stringify(payload),"scope");
  assert.deepEqual(file,{id:"a",displayName:"Document",originalName:"",mimeType:"application/octet-stream"});
  assert.equal(parseArchiveFileDrop("a".repeat(32769),"scope"),null);
});
