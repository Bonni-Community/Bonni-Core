import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const prefs = { showFolderTree: true, openMode: "double", folderMode: "same", viewMode: "details" };
const archiveRoot = { id: "doc-archive:", name: "Dokumentenablage", documentArchivePath: "", readOnly: true, permissions: { read: true, write: false } };
const rootFolder = { ...archiveRoot, id: "doc-archive:documents", documentArchivePath: "documents", name: "Belege" };
const childFolder = { ...rootFolder, id: "doc-archive:documents/2026", documentArchivePath: "documents/2026", name: "2026" };
const file = { id: "archive-file", displayName: "Bericht.pdf", originalName: "Bericht.pdf", sizeBytes: 120, mimeType: "application/pdf", canRename: true };

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const keys = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__documentArchiveRequest", "fetch"];
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External requests are not approved in this fixture"); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const temporary = await mkdtemp(path.join(root, "node_modules/.document-archive-")), output = path.join(temporary, "page.mjs");
  await build({ stdin: { contents: "export {default} from './src/system/desktop/pages/MemberFileStoragePage.jsx';export {default as Remote} from './src/system/desktop/pages/MemberRemoteStoragePage.jsx';export {default as Preview} from './src/system/desktop/pages/MemberStoragePreviewPage.jsx';", resolveDir: root }, outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "authorized-read-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export class ApiError extends Error{};export const apiRequest=(...args)=>globalThis.__documentArchiveRequest(...args);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;", loader: "js" }));
    } }] });
  const { default: Page, Remote, Preview } = await import(pathToFileURL(output).href);
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const calls = [];
  globalThis.__documentArchiveRequest = async (route, options = {}) => {
    calls.push({ route, method: options.method || "GET" });
    assert.equal(options.method || "GET", "GET", "the read-only view must never send a mutation");
    if (route === "/api/system/explorer/workspace/document-archive?path=") return { folder: archiveRoot, entries: [rootFolder], files: [], trail: [archiveRoot], documentArchive: true, maxFolders: 7 };
    if (route === "/api/system/explorer/workspace/document-archive?path=documents") return { folder: rootFolder, entries: [childFolder], files: [], trail: [archiveRoot, rootFolder], documentArchive: true, maxFolders: 7 };
    if (route === "/api/system/explorer/workspace/document-archive?path=documents%2F2026") return { folder: childFolder, entries: [], files: [file], trail: [archiveRoot, rootFolder, childFolder], documentArchive: true, maxFolders: 7 };
    if (route.endsWith("/connections") || route.endsWith("-connections")) return { connections: [], configured: false, volumes: [], providers: [], capabilities: { available: true } };
    throw new Error("Unexpected request " + route);
  };
  const settle = fn => act(async () => { await fn?.(); await Promise.resolve(); await Promise.resolve(); });
  const render = props => settle(() => mount.render(React.createElement(Page, { token: "owner-a", ownerKey: "member-a", windowed: true, initialLocation: { documentArchive: true }, desktopPreferences: prefs, ...props })));
  const renderComponent = (Component, props) => settle(() => mount.render(React.createElement(Component, props)));
  const pointer = (node, type = "click") => settle(() => { assert.ok(node); node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, detail: type === "dblclick" ? 2 : 1 })); });
  const menu = async label => pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(button => button.textContent === label));
  try { await work({ window, host, render, renderComponent, Remote, Preview, pointer, menu, settle, calls }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); await rm(temporary, { recursive: true, force: true });
    for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("Dokumentenablage sits above Arbeitsplatz and keeps its authorized virtual descendants read-only", async () => browser(async ({ window, host, render, pointer, menu, settle, calls }) => {
  await render();
  const tree = host.querySelector('[aria-label="Ordner"]');
  const buttons = [...tree.querySelectorAll("button")];
  assert.ok(buttons.indexOf(tree.querySelector('[aria-label="Dokumentenablage anzeigen"]')) < buttons.indexOf(tree.querySelector('[aria-label="Arbeitsplatz anzeigen"]')));
  await pointer(host.querySelector('[aria-label="Belege öffnen"]'), "dblclick");
  await pointer(host.querySelector('[aria-label="2026 öffnen"]'), "dblclick");
  assert.ok(host.querySelector('[aria-label="Dateipfad"]').textContent.includes("Dokumentenablage"));
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent.match(/Dokumentenablage/g).length, 1);
  await menu("Datei");
  for (const label of ["Neuer Ordner …", "Dateien hochladen …"]) assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(button => button.textContent.trim() === label).disabled, true);
  assert.equal(host.querySelector('input[type="file"]').disabled, true);
  await pointer(host.querySelector('[aria-label="Bericht.pdf öffnen"]') || host.querySelector('[aria-label="Bericht.pdf herunterladen"]'));
  await menu("Bearbeiten");
  assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(button => button.textContent.trim() === "Anzeigenamen ändern …").disabled, true);
  const drop = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { types: ["Files"], files: [new window.File(["never-upload"], "new.txt")] } });
  await settle(() => host.querySelector('.member-file-storage__content').dispatchEvent(drop));
  assert.equal(calls.some(call => call.method !== "GET"), false);
  assert.equal(calls.some(call => call.route.includes("/folders/")), false, "virtual index IDs must never reach normal archive folder routes");
}));

test("remote and example browsers hand Dokumentenablage to the real archive callback above Arbeitsplatz", async () => browser(async ({ host, renderComponent, Remote, Preview, pointer }) => {
  let opened = 0, remoteReads = 0, previewReads = 0;
  const openArchive = () => opened++;
  const assertEntry = async () => {
    const tree = host.querySelector('[aria-label="Ordner"]');
    const buttons = [...tree.querySelectorAll("button")];
    const archive = tree.querySelector('[aria-label="Dokumentenablage anzeigen"]');
    assert.ok(buttons.indexOf(archive) < buttons.indexOf(tree.querySelector('[aria-label="Arbeitsplatz anzeigen"]')));
    assert.equal(archive.disabled, false);
    await pointer(archive);
  };
  const provider = { id: "fixture", label: "Fixture", ariaLabel: "Fixture provider", connectionAttribute: "data-fixture-connection", contentChanged: "fixture:changed", path: value => value || "", error: error => error.message,
    createApi: () => ({ entries: async () => { remoteReads++; return { connection: { id: "fixture", name: "Fixture", readOnly: true }, path: "", entries: [] }; } }) };
  await renderComponent(Remote, { provider, token: "owner-a", ownerKey: "member-a", connectionId: "fixture", desktopPreferences: prefs, onOpenComputer() {}, onOpenDocumentArchive: openArchive });
  await assertEntry();
  assert.equal(opened, 1);
  assert.equal(remoteReads, 1, "opening Bonni's archive must not call a remote-provider folder route");
  const adapter = { listDrives: async () => [], listInvitations: async () => [], listEntries: async () => { previewReads++; return []; } };
  await renderComponent(Preview, { adapter, desktopPreferences: prefs, onOpenDocumentArchive: openArchive });
  await assertEntry();
  assert.equal(opened, 2);
  assert.equal(previewReads, 0, "opening the real archive must not invent an example drive");
}));

test("opening a descendant in another window carries the document archive read-only context", async () => browser(async ({ host, render, pointer, calls }) => {
  const opened = [];
  await render({ desktopPreferences: { ...prefs, folderMode: "new" }, onOpenNewWindow: location => opened.push(location) });
  await pointer(host.querySelector('[aria-label="Belege öffnen"]'), "dblclick");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].documentArchive, true);
  assert.equal(opened[0].folder.id, rootFolder.id);
  assert.equal(calls.some(call => call.method !== "GET"), false);
}));
