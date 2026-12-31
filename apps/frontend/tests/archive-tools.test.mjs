import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { archiveToolsError, archiveToolsOperationId, clearArchiveToolsOperation, createArchiveToolsApi, isSupportedArchive } from "../src/system/desktop/api/archiveToolsApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const base = "/api/system/explorer/workspace";
const fileId = "3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a";
const fileId2 = "bdfe8fa8-a2b1-42b8-9107-83dbd936ec25";
const operationId = "a2d287db-3c22-4cf0-aafd-a63b8bddf186";
const capability = extra => ({ ok: true, programId: "sevenzip", installed: true, available: true, message: "", ...extra });
const listing = { ok: true, sourceFileId: fileId, format: "zip", entries: [
  { id: "f1", path: "Rechnungen/Rechnung.pdf", size: 12, type: "file" },
  { id: "f2", path: "Foto.jpg", size: 8, type: "file" },
  { id: "d1", path: "Rechnungen", size: 0, type: "directory" },
] };
const clone = value => structuredClone(value);
const file = { id: fileId, displayName: "Meine Unterlagen", originalName: "Unterlagen.zip", mimeType: "application/zip", sizeBytes: 40 };

test("archive requests use fixed sensitive authenticated routes and strip unexpected response data", async () => {
  const calls = [];
  const api = createArchiveToolsApi("member-token", { request: async (route, options) => {
    calls.push({ route, options });
    if (route.endsWith("/archive-tools")) return { ...capability(), privateKey: "not-for-ui" };
    if (options.method === "POST") return { ok: true, completed: [{ entryId: "f1", fileId: fileId2, objectKey: "private" }], pendingEntryIds: [], privatePath: "hidden" };
    return { ...clone(listing), privatePath: "hidden" };
  } });
  assert.deepEqual(await api.capability(), capability());
  assert.deepEqual(await api.inspect(fileId), listing);
  assert.deepEqual(await api.extract(fileId, { operationId, entryIds: ["f1"], ownerId: "forged", outputPath: "/forged" }), { ok: true, completed: [{ entryId: "f1", fileId: fileId2 }], pendingEntryIds: [] });
  assert.deepEqual(calls.map(call => call.route), [base + "/archive-tools", base + `/files/${fileId}/archive`, base + `/files/${fileId}/archive/extract`]);
  for (const { options } of calls) {
    for (const [key, value] of Object.entries({ token: "member-token", sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" })) assert.equal(options[key], value);
  }
  assert.deepEqual(calls[2].options.body, { operationId, entryIds: ["f1"] });
});

test("invalid choices never send and archive responses cannot introduce paths, duplicate entries or partial-result gaps", async () => {
  let sends = 0;
  const api = createArchiveToolsApi("member-token", { request: async () => { sends++; return listing; } });
  for (const id of ["../private", "doc-archive:archives", ""] ) await assert.rejects(api.inspect(id), { code: "ARCHIVE_TOOLS_INPUT_INVALID" });
  for (const input of [{ operationId: "bad", entryIds: ["f1"] }, { operationId, entryIds: ["f1", "f1"] }, { operationId, entryIds: [] }]) await assert.rejects(api.extract(fileId, input), { code: "ARCHIVE_TOOLS_INPUT_INVALID" });
  await assert.rejects(api.inspect(fileId, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(sends, 0);
  for (const entries of [[{ ...listing.entries[0], path: "../private" }], [{ ...listing.entries[0], path: "/private" }], [listing.entries[0], listing.entries[0]], [{ ...listing.entries[0], path: "a\\b" }]]) {
    await assert.rejects(createArchiveToolsApi("member-token", { request: async () => ({ ...listing, entries }) }).inspect(fileId), { code: "ARCHIVE_TOOLS_RESULT_INVALID" });
  }
  await assert.rejects(createArchiveToolsApi("member-token", { request: async () => ({ ok: true, completed: [], pendingEntryIds: [] }) }).extract(fileId, { operationId, entryIds: ["f1"] }), { code: "ARCHIVE_TOOLS_RESULT_INVALID" });
  assert.equal(isSupportedArchive({ originalName: "safe.pdf", displayName: "fake.zip" }), false);
  assert.equal(isSupportedArchive(file), true);
  assert.equal(isSupportedArchive({ originalName: "Inhalt.RAR" }), true);
  assert.equal(isSupportedArchive({ originalName: "Inhalt.7z" }), true);
});

test("operation numbers survive reload scope and public failures never expose backend text", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const rows = new Map();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: key => rows.get(key) || null, setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key) } });
  try {
    const first = archiveToolsOperationId("member-a", fileId);
    assert.equal(archiveToolsOperationId("member-a", fileId), first);
    assert.notEqual(archiveToolsOperationId("member-b", fileId), first);
    clearArchiveToolsOperation("member-a", fileId);
    assert.notEqual(archiveToolsOperationId("member-a", fileId), first);
    assert.equal(archiveToolsError(new Error("/private/container?key=hidden")).includes("private"), false);
    assert.equal(archiveToolsError({ code: "ARCHIVE_TOOLS_ENCRYPTED" }), "Passwortgeschützte Archive können hier noch nicht entpackt werden.");
  } finally { if (previous) Object.defineProperty(globalThis, "sessionStorage", previous); else delete globalThis.sessionStorage; }
});

async function browser(work, entry = "ArchiveToolsDialog.jsx") {
  const window = new Window({ url: "https://bonni.example/" });
  const keys = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__archiveToolsRequest", "sessionStorage"];
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: window.sessionStorage, configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const temporary = await mkdtemp(path.join(root, "node_modules/.archive-tools-")), output = path.join(temporary, "view.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/views/file-storage", entry)], outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "archive-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export class ApiError extends Error{};export const apiRequest=(...args)=>globalThis.__archiveToolsRequest(...args);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;", loader: "js" }));
    } }] });
  const View = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const flush = async () => { for (let count = 0; count < 30; count++) await Promise.resolve(); };
  const render = props => act(async () => { mount.render(React.createElement(View, props)); await flush(); });
  const click = node => act(async () => { assert.ok(node); node.click(); await flush(); });
  const button = name => [...document.querySelectorAll("button")].find(node => node.textContent === name);
  try { await work({ window, host, render, click, button, act, flush }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); await rm(temporary, { recursive: true, force: true });
    for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("archive dialog requests personal installation before reading contents and never installs automatically", async () => browser(async ({ render, click, button }) => {
  const calls = []; let openedStore = 0, closed = 0;
  globalThis.__archiveToolsRequest = async (route, options) => { calls.push({ route, options }); return capability({ installed: false, available: false, message: "Im Store installieren." }); };
  await render({ token: "member-a", ownerKey: "member-a", file, onOpenStore() { openedStore++; }, onClose() { closed++; } });
  assert.ok(document.body.textContent.includes("7-Zip ist für dich noch nicht installiert."));
  assert.equal(button("Auswahl entpacken").disabled, true);
  assert.deepEqual(calls.map(call => call.route), [base + "/archive-tools"]);
  await click(button("7-Zip im Store installieren"));
  assert.equal(openedStore, 1); assert.equal(closed, 1);
  assert.equal(calls.some(call => call.options.method !== "GET"), false);
}));

test("partial extraction keeps the operation number, marks confirmed files and retries only the unfinished selection", async () => browser(async ({ render, click, button }) => {
  const calls = []; let stored = 0, attempt = 0;
  globalThis.__archiveToolsRequest = async (route, options) => {
    calls.push({ route, options });
    if (route.endsWith("/archive-tools")) return capability();
    if (options.method !== "POST") return clone(listing);
    if (++attempt === 1) return { ok: true, completed: [{ entryId: "f1", fileId: fileId2 }], pendingEntryIds: ["f2"], error: { code: "ARCHIVE_TOOLS_BUSY", message: "private/container/path" } };
    return { ok: true, completed: [{ entryId: "f2", fileId: fileId }], pendingEntryIds: [] };
  };
  await render({ token: "member-a", ownerKey: "member-a", file, onStored(items) { stored += items.length; }, onClose() {} });
  assert.equal(document.querySelector('[aria-label="Rechnungen/Rechnung.pdf auswählen"]').checked, true);
  await click(button("Auswahl entpacken"));
  assert.equal(stored, 1);
  assert.equal(document.querySelector('[aria-label="Rechnungen/Rechnung.pdf auswählen"]').disabled, true);
  assert.equal(document.querySelector('[aria-label="Foto.jpg auswählen"]').checked, true);
  assert.ok(!document.body.textContent.includes("private/container/path"));
  await click(button("Auswahl entpacken"));
  assert.equal(stored, 2);
  const writes = calls.filter(call => call.options.method === "POST");
  assert.deepEqual(writes.map(call => call.options.body.entryIds), [["f1", "f2"], ["f2"]]);
  assert.equal(writes[0].options.body.operationId, writes[1].options.body.operationId);
  assert.equal(button("Alles entpacken").disabled, true);
}));

test("an archive opens through its file action while explicit download remains available", async () => browser(async ({ window, host, render, act, flush }) => {
  let opened = 0, downloaded = 0;
  await render({ files: [file], entries: [], loading: false, desktopPreferences: { openMode: "double", viewMode: "tiles" }, onOpenArchive(value) { assert.equal(value.id, fileId); opened++; }, onDownloadFile() { downloaded++; } });
  const open = host.querySelector('[aria-label="Meine Unterlagen öffnen"]'); assert.ok(open);
  await act(async () => { open.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, detail: 2 })); await flush(); });
  assert.equal(opened, 1); assert.equal(downloaded, 0);
  await act(async () => { open.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, clientX: 100, clientY: 100 })); await flush(); });
  const download = [...document.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === "Herunterladen");
  await act(async () => { download.click(); await flush(); });
  assert.equal(downloaded, 1);
}, "MemberFileStorageView.jsx"));
