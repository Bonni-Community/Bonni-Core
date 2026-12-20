import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createNextcloudWorkspaceBrowserApi, MAX_NEXTCLOUD_UPLOAD_BYTES, normalizeNextcloudListing, nextcloudEntryPath, nextcloudRelativePath } from "../src/system/desktop/api/nextcloudWorkspaceBrowserApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const ID = "0c332885-63fa-4a14-8acd-6ee2b2805234";
const BASE = "/api/system/explorer/workspace/nextcloud-connections";
const connection = (extra = {}) => ({ id: ID, name: "Nextcloud Archiv", server: "https://cloud.example.invalid", username: "tester",
  webdavUrl: "https://cloud.example.invalid/remote.php/dav/files/tester/", folder: "", mode: "auto", readOnly: false,
  revision: 1, hasPassword: true, credentialsConfigured: true, ...extra });
const entry = (name, type = "file", parent = "") => ({ name, path: parent ? `${parent}/${name}` : name, type, size: type === "file" ? 123 : 0, modifiedAt: "2026-12-19T12:00:00Z" });
const listing = (entries = [], path = "", extra = {}) => ({ connection: connection(extra), path, entries });
const prefs = { folderMode: "same", openMode: "double", pathSeparator: "/", showFolderTree: true, iconSize: "small", locale: "de-DE" };

test("NEXTCLOUD browser validates provider identifiers, paths and returned ownership before accepting content", async () => {
  for (const value of ["../escape", "/absolute", "a//b", "a/../b", "a\\b", "a\nget", "a%2fb", "%252e%252e", "a%255Cb"]) assert.throws(() => nextcloudRelativePath(value));
  assert.equal(nextcloudEntryPath("Fotos", "Urlaub 2026.jpg"), "Fotos/Urlaub 2026.jpg");
  assert.equal(nextcloudEntryPath("Fotos", "Urlaub's #1 [2026] 100%;?.jpg"), "Fotos/Urlaub's #1 [2026] 100%;?.jpg");
  assert.equal(nextcloudEntryPath("Fotos", "100% und %20.txt"), "Fotos/100% und %20.txt");
  assert.throws(() => nextcloudEntryPath("", "../hidden"));
  assert.throws(() => normalizeNextcloudListing(listing([], "other"), ID, ""));
  assert.throws(() => normalizeNextcloudListing({ ...listing(), connection: connection({ id: "another-owner" }) }, ID, ""));
  assert.throws(() => normalizeNextcloudListing(listing([{ ...entry("file"), path: "other/file" }]), ID, ""));
  assert.throws(() => normalizeNextcloudListing(listing([entry("file"), entry("file")]), ID, ""));
  let calls = 0;
  const api = createNextcloudWorkspaceBrowserApi("owner-a", { request: async () => { calls++; return listing(); } });
  await assert.rejects(api.entries("../another")); await assert.rejects(api.entries(ID, "../escape"));
  assert.throws(() => api.mkdir(ID, "a%2fb"));
  await assert.rejects(api.upload(ID, "%252e%252e", new Blob(["bytes"])));
  await assert.rejects(createNextcloudWorkspaceBrowserApi("", { request: async () => calls++ }).entries(ID));
  assert.equal(calls, 0);
});

test("real fixed NEXTCLOUD routes carry only relative paths and raw file bytes, without failover or invented mutations", async () => {
  const calls = [], blob = new Blob(["example"]);
  const api = createNextcloudWorkspaceBrowserApi("owner-a", { request: async (route, options) => {
    calls.push({ route, options });
    return route.includes("/entries?") ? listing() : route.includes("/download?") ? blob : { ok: true };
  } });
  const controller = new AbortController();
  await api.entries(ID, "", { signal: controller.signal });
  assert.equal(await api.download(ID, "file.txt"), blob);
  await api.upload(ID, "new.txt", blob); await api.mkdir(ID, "Fotos");
  await api.rename(ID, "new.txt", "renamed.txt"); await api.remove(ID, "renamed.txt", "file");
  assert.deepEqual(calls.map(call => call.route), [`${BASE}/${ID}/entries?path=`, `${BASE}/${ID}/download?path=file.txt`,
    `${BASE}/${ID}/upload?path=new.txt`, `${BASE}/${ID}/folders`, `${BASE}/${ID}/rename`, `${BASE}/${ID}/entry?kind=file&path=renamed.txt`]);
  for (const call of calls) {
    assert.equal(call.options.token, "owner-a"); assert.equal(call.options.allowFailover, false); assert.equal(call.options.cache, "no-store");
    assert.equal(call.options.sensitive, true); assert.equal(call.options.credentials, "same-origin");
  }
  assert.equal(calls[0].options.signal, controller.signal); assert.equal(calls[2].options.body, blob);
  assert.equal(calls[2].options.headers["Content-Type"], "application/octet-stream");
  assert.deepEqual(calls[4].options.body, { from: "new.txt", to: "renamed.txt" });
  assert.throws(() => api.upload(ID, "large", { arrayBuffer() {}, size: MAX_NEXTCLOUD_UPLOAD_BYTES + 1 }));
  assert.throws(() => api.remove(ID, "file", "recursive"));
  assert.throws(() => api.remove(ID, "folder", "directory"), { code: "NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED" });
  assert.equal(calls.length, 6);
});

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__nextcloudRequest", "fetch"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External network is disabled in this isolated NEXTCLOUD fixture."); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const directory = await mkdtemp(path.join(root, "node_modules/.nextcloud-browser-"));
  const output = path.join(directory, "browser.mjs");
  await build({ stdin: { contents: `export {default as Archive} from './src/system/desktop/pages/MemberFileStoragePage.jsx';export {default as Nextcloud} from './src/system/desktop/pages/MemberNextcloudStoragePage.jsx';`, resolveDir: root },
    outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "owned-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const apiRequest = (...args) => globalThis.__nextcloudRequest(...args);", loader: "js" }));
    } }] });
  const components = await import(pathToFileURL(output).href);
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const settle = fn => act(async () => { await fn?.(); await Promise.resolve(); await Promise.resolve(); });
  const render = (View, props) => settle(() => mount.render(React.createElement(View, { token: "owner-a", ownerKey: "scope-a", user: { accountId: "member-a" }, desktopPreferences: prefs, connectionId: ID, ...props })));
  const pointer = (node, type = "click", extra = {}) => settle(() => { assert.ok(node, `Missing ${type} target`); node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, detail: type === "dblclick" ? 2 : 1, ...extra })); });
  const reopenRoot = async () => {
    const button = host.querySelector(".member-file-storage-breadcrumb > button:nth-of-type(2)");
    await pointer(button, "pointerdown"); await pointer(button);
  };
  const menu = async (label, item) => {
    await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === label));
    await pointer([...host.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')].find(node => node.textContent.replace(/^[✓\s]+/u, "") === item));
  };
  const input = (node, value) => settle(() => {
    const previous = node.value;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(node, value);
    node._valueTracker?.setValue(previous);
    node.dispatchEvent(new window.Event("input", { bubbles: true })); node.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  try { return await work({ window, host, React, act, ...components, render, settle, pointer, menu, reopenRoot, input }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(directory, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("Arbeitsplatz displays saved NEXTCLOUD drives and opens their real provider browser without a preview adapter", async () => browser(async ({ host, Archive, render, pointer }) => {
  const calls = [];
  globalThis.__nextcloudRequest = async (route, options) => {
    calls.push([route, options]);
    if (route === "/api/system/explorer/workspace/transfer-connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/webdav-connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/cloud-connections") return { connections: [], providers: [], capabilities: { folderDelete: false } };
    if (route === "/api/system/explorer/workspace/usb-connections") return { connections: [], volumes: [], configured: false };
    if (route === "/api/system/explorer/workspace/connections") return { connections: [], capabilities: { available: true } };
    if (route === BASE) return { connections: [connection()], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace") return { accountId: "member-a", roots: [], shared: [] };
    if (route === `${BASE}/${ID}/entries?path=`) return listing([entry("Fotos", "directory"), entry("Bericht.txt")]);
    throw new Error(`Unexpected request: ${route}`);
  };
  await render(Archive, { windowed: true, initialLocation: { computer: true } });
  const disk = () => host.querySelector('.member-desktop-icon[aria-label="Nextcloud Archiv öffnen"]');
  assert.ok(disk()); assert.equal(host.querySelector(".member-storage-preview"), null);
  await pointer(disk()); assert.equal(calls.filter(([route]) => route.includes("/entries?")).length, 0);
  await pointer(disk(), "dblclick");
  assert.ok(host.querySelector(`[data-nextcloud-connection="${ID}"]`));
  assert.ok(host.querySelector('[aria-label="Fotos öffnen"]')); assert.ok(host.querySelector('[aria-label="Bericht.txt herunterladen"]'));
  await pointer([...host.querySelectorAll('[aria-label="Netzwerkpfad"] button')].find(node => node.textContent === "Arbeitsplatz"));
  assert.equal(host.querySelector("[data-nextcloud-connection]"), null); assert.ok(disk());
}));

test("NEXTCLOUD navigation follows click/window preferences and displays backslashes without changing provider paths", async () => browser(async ({ host, Nextcloud, render, pointer, menu }) => {
  const reads = [], opened = [], changed = [];
  globalThis.__nextcloudRequest = async route => {
    const requestedPath = new URL(route, "https://bonni.example").searchParams.get("path"); reads.push(requestedPath);
    return requestedPath ? listing([entry("Bild.jpg", "file", "Fotos")], "Fotos") : listing([entry("Fotos", "directory")]);
  };
  const props = { desktopPreferences: { ...prefs, openMode: "single", pathSeparator: "\\" }, onOpenNewWindow: request => opened.push(request), onDesktopPreferencesChange: next => changed.push(next) };
  await render(Nextcloud, props); await pointer(host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]'));
  assert.deepEqual(reads, ["", "Fotos"]); assert.equal(host.querySelector('[aria-label="Netzwerkpfad"]').textContent, "Arbeitsplatz\\Nextcloud Archiv\\Fotos");
  await pointer(host.querySelector('[aria-label="Zurück"]')); assert.equal(reads.at(-1), "");
  await pointer(host.querySelector('[aria-label="Vor"]')); assert.equal(reads.at(-1), "Fotos");
  await render(Nextcloud, { ...props, desktopPreferences: { ...props.desktopPreferences, showFolderTree: false } });
  assert.equal(host.querySelector(".member-file-storage-tree"), null);
  assert.equal(changed.length, 0, "controlled preferences do not write themselves back");
  await render(Nextcloud, { ...props, desktopPreferences: { ...props.desktopPreferences, folderMode: "new" } });
  await pointer(host.querySelector('[aria-label="Zurück"]'));
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]'));
  assert.deepEqual(opened, [{ nextcloudConnectionId: ID, nextcloudPath: "Fotos" }]); assert.equal(reads.at(-1), "");
  await menu("Bearbeiten", "Kopieren");
  assert.equal(reads.at(-1), "");
}));

test("NEXTCLOUD write actions use confirmed server operations, preserve read-only gates and disable unsupported transfers", async () => browser(async ({ host, window, Nextcloud, render, pointer, menu, input, settle, reopenRoot }) => {
  const writes = [], rows = [entry("Bericht.txt"), entry("Leer", "directory")]; let readOnly = false;
  globalThis.__nextcloudRequest = async (route, options) => {
    if (options.method === "GET") return listing([...rows], "", { readOnly });
    writes.push({ route, options });
    if (route.endsWith("/folders")) rows.push(entry(options.body.path, "directory"));
    else if (route.endsWith("/rename")) { const row = rows.find(row => row.path === options.body.from); row.path = options.body.to; row.name = options.body.to; }
    else if (route.includes("/entry?")) rows.splice(rows.findIndex(row => row.path === new URL(route, "https://bonni.example").searchParams.get("path")), 1);
    return { ok: true };
  };
  await render(Nextcloud);
  await menu("Datei", "Neuer Ordner …"); await input(host.querySelector('[aria-label="Netzwerkordner erstellen"] input'), "Neu");
  await settle(() => host.querySelector('[aria-label="Netzwerkordner erstellen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(writes.length, 1); assert.deepEqual(writes[0].options.body, { path: "Neu" });
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Bericht.txt herunterladen"]'));
  await menu("Bearbeiten", "Umbenennen …"); await input(host.querySelector('[aria-label="Netzwerkeintrag umbenennen"] input'), "Neu.txt");
  await settle(() => host.querySelector('[aria-label="Netzwerkeintrag umbenennen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.deepEqual(writes[1].options.body, { from: "Bericht.txt", to: "Neu.txt" });
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Leer öffnen"]'));
  await menu("Bearbeiten", "Löschen …"); assert.equal(writes.length, 2);
  assert.equal(host.querySelector('[aria-label="Netzwerkeintrag löschen"]'), null, 'WebDAV directory deletion remains disabled');
  assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === "Löschen …").disabled, true);
  await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === "Bearbeiten"));
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Neu.txt herunterladen"]'));
  await menu("Bearbeiten", "Löschen …");
  assert.ok(host.textContent.includes("Datei in Nextcloud löschen?")); assert.ok(!host.textContent.includes("endgültig"));
  await pointer(host.querySelector('[aria-label="Netzwerkeintrag löschen"] button[type="submit"]'));
  assert.ok(writes[2].route.includes("kind=file"));
  readOnly = true; await reopenRoot(); await menu("Datei", "Neuer Ordner …");
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"]'), null);
  assert.equal(host.querySelector(".member-remote-storage__status > span"), null); assert.equal(host.querySelector('input[type="file"]').disabled, true); assert.equal(writes.length, 3);
  await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === "Bearbeiten"));
  for (const label of ["Kopieren", "Ausschneiden", "Einfügen"]) assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === label).disabled, true);
}));

test("an owner change aborts pending NEXTCLOUD reads and stale replies cannot display another member's files", async () => browser(async ({ host, Nextcloud, render, settle }) => {
  let resolveOld, oldSignal;
  globalThis.__nextcloudRequest = (route, options) => options.token === "owner-a" ? new Promise(resolve => { resolveOld = resolve; oldSignal = options.signal; }) : Promise.resolve(listing([entry("Aktuell.txt")]));
  await render(Nextcloud); assert.ok(oldSignal);
  await render(Nextcloud, { token: "owner-b", ownerKey: "scope-b" }); assert.equal(oldSignal.aborted, true);
  await settle(() => resolveOld(listing([entry("Privat-vorher.txt")])));
  assert.ok(host.querySelector('[aria-label="Aktuell.txt herunterladen"]'));
  assert.equal(host.querySelector('[aria-label="Privat-vorher.txt herunterladen"]'), null);
}));

test("actual file input uploads once and a read-only NEXTCLOUD file remains downloadable", async () => browser(async ({ host, window, Nextcloud, render, settle, pointer, menu, reopenRoot }) => {
  const rows = [], writes = [], downloads = []; let readOnly = false;
  globalThis.__nextcloudRequest = async (route, options) => {
    if (route.includes("/entries?")) return listing([...rows], "", { readOnly });
    if (route.includes("/download?")) { downloads.push(route); return new Blob(["confirmed file bytes"]); }
    if (route.includes("/upload?")) {
      writes.push(options); rows.push(entry("Upload.txt")); return { ok: true };
    }
    throw new Error("Unexpected route");
  };
  await render(Nextcloud);
  const input = host.querySelector('input[type="file"]'), file = new window.File(["file content"], "Upload.txt", { type: "text/plain" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await settle(() => { input.dispatchEvent(new window.Event("change", { bubbles: true })); input.dispatchEvent(new window.Event("change", { bubbles: true })); });
  assert.equal(writes.length, 1); assert.equal(writes[0].body, file); assert.equal(writes[0].headers["Content-Type"], "application/octet-stream");
  assert.ok(host.querySelector('[aria-label="Upload.txt herunterladen"]'));
  readOnly = true; await reopenRoot();
  const oldClick = window.HTMLAnchorElement.prototype.click, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  const offered = [], revoked = [];
  window.HTMLAnchorElement.prototype.click = function () { offered.push([this.download, this.href]); };
  URL.createObjectURL = () => "blob:controlled-nextcloud-download"; URL.revokeObjectURL = value => revoked.push(value);
  try {
    await pointer(host.querySelector('[aria-label="Upload.txt herunterladen"]'), "dblclick");
    assert.equal(downloads.length, 1); assert.deepEqual(offered, [["Upload.txt", "blob:controlled-nextcloud-download"]]);
    await render(Nextcloud, { token: "owner-b", ownerKey: "scope-b" });
    assert.deepEqual(revoked, ["blob:controlled-nextcloud-download"]);
  } finally { window.HTMLAnchorElement.prototype.click = oldClick; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
}));

test("server rejection closes write access until an explicit fresh listing and never reports a successful mutation", async () => browser(async ({ host, window, Nextcloud, render, menu, input, settle, reopenRoot }) => {
  let writes = 0, readOnly = false;
  globalThis.__nextcloudRequest = async (route, options) => {
    if (options.method === "GET") return listing([], "", { readOnly });
    writes++; readOnly = true; throw Object.assign(new Error("untrusted NAS detail must not be shown"), { status: 403, code: "NEXTCLOUD_READ_ONLY" });
  };
  await render(Nextcloud); await menu("Datei", "Neuer Ordner …");
  await input(host.querySelector('[aria-label="Netzwerkordner erstellen"] input'), "Ordner");
  await settle(() => host.querySelector('[aria-label="Netzwerkordner erstellen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(writes, 1); assert.ok(host.querySelector('[role="alert"]').textContent.includes("schreibgeschützt"));
  assert.ok(!host.textContent.includes("untrusted NAS")); assert.ok(!host.textContent.includes("Ordner wurde erstellt"));
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"] button[type="submit"]').disabled, true);
  await reopenRoot();
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"]'), null); assert.equal(host.querySelector(".member-remote-storage__status > span"), null); assert.equal(host.querySelector('input[type="file"]').disabled, true); assert.equal(writes, 1);
}));

test("an invalid initial provider path never reaches NEXTCLOUD and leaves an explicit recoverable unloaded state", async () => browser(async ({ host, Nextcloud, render, pointer }) => {
  let requests = 0;
  globalThis.__nextcloudRequest = async () => { requests++; return listing(); };
  await render(Nextcloud, { initialPath: "../outside" });
  assert.equal(requests, 0); assert.ok(host.querySelector('[role="alert"]')); assert.ok(host.textContent.includes("Nicht geladen"));
  assert.equal(host.querySelector('[aria-label="Nextcloud-Dateiverwaltung"]').getAttribute("aria-busy"), "false");
  const retry = [...host.querySelectorAll("button")].find(node => node.textContent === "Ordner erneut laden");
  assert.equal(retry.disabled, false); await pointer(retry);
  assert.equal(requests, 1); assert.equal(host.querySelector(".member-remote-storage__status > span"), null);
  assert.equal(host.querySelector('[role="alert"]'), null); assert.equal(host.querySelector('input[type="file"]').disabled, false);
}));

test("the actual connection dialog exposes the three tabs and opens real Nextcloud and Bonni targets without extra fetches", async () => browser(async ({ host, Archive, render, pointer, menu }) => {
  const share = { id: "shared:opaque/folder\\id", name: "Teambelege", shared: true, readOnly: true, permissions: { read: true, write: false } };
  const routes = [];
  globalThis.__nextcloudRequest = async route => {
    routes.push(route);
    if (route === BASE) return { connections: [connection()], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/transfer-connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/webdav-connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/cloud-connections") return { connections: [], providers: [], capabilities: { folderDelete: false } };
    if (route === "/api/system/explorer/workspace/usb-connections") return { connections: [], volumes: [], configured: false };
    if (route === "/api/system/explorer/workspace/connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace") return { accountId: "member-a", roots: [], shared: [share] };
    if (route === `/api/system/explorer/workspace/folders/${encodeURIComponent(share.id)}`) return { folder: share, entries: [], files: [] };
    throw new Error(`Unexpected route: ${route}`);
  };
  await render(Archive, { windowed: true, initialLocation: { computer: true } });
  await menu("Extras", "Verbinden");
  const dialog = () => document.querySelector('[role="dialog"][aria-label="Verbinden"]');
  assert.ok(dialog());
  assert.deepEqual([...dialog().querySelectorAll('[role="tab"]')].map(tab => tab.textContent.trim()), ["Meine Verbindungen", "Bonni-Freigaben", "Neue Verbindungen"]);
  assert.ok(dialog().querySelector('[aria-label="Nextcloud Archiv öffnen"]')); const before = routes.length;
  await pointer([...dialog().querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim() === "Neue Verbindungen"));
  assert.ok(dialog().querySelector('[aria-label="Mobilgeräte"]')); assert.equal(routes.length, before);
  await pointer([...dialog().querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim() === "Bonni-Freigaben"));
  await pointer(dialog().querySelector('[aria-label="Teambelege öffnen"]'));
  assert.equal(dialog(), null); assert.equal(routes.at(-1), `/api/system/explorer/workspace/folders/${encodeURIComponent(share.id)}`);
  assert.ok(host.querySelector('[aria-label="Dateipfad"]').textContent.includes("Teambelege"));
}));

test("Bonni share state remains explicitly unloaded until the real archive workspace has replied", async () => browser(async ({ Archive, render, pointer, menu, settle }) => {
  let resolveWorkspace;
  globalThis.__nextcloudRequest = route => {
    if (route === "/api/system/explorer/workspace/transfer-connections") return Promise.resolve({ connections: [], capabilities: { available: true } });
    if (route === "/api/system/explorer/workspace/webdav-connections") return Promise.resolve({ connections: [], capabilities: { available: true } });
    if (route === "/api/system/explorer/workspace/cloud-connections") return { connections: [], providers: [], capabilities: { folderDelete: false } };
    if (route === "/api/system/explorer/workspace/usb-connections") return { connections: [], volumes: [], configured: false };
    if (route === BASE || route === "/api/system/explorer/workspace/connections") return Promise.resolve({ connections: [], capabilities: { available: true } });
    if (route === "/api/system/explorer/workspace") return new Promise(resolve => { resolveWorkspace = resolve; });
    throw new Error(`Unexpected route: ${route}`);
  };
  await render(Archive, { windowed: true, initialLocation: { computer: true } });
  await menu("Extras", "Verbinden");
  const dialog = document.querySelector('[role="dialog"][aria-label="Verbinden"]');
  await pointer([...dialog.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim() === "Bonni-Freigaben"));
  assert.ok(dialog.textContent.includes("noch nicht geladen")); assert.ok(!dialog.textContent.includes("keine Bonni-Freigaben vorhanden"));
  await settle(() => resolveWorkspace({ accountId: "member-a", roots: [], shared: [{ id: "real-share", name: "Echte Freigabe", readOnly: true }] }));
  assert.ok(dialog.querySelector('[aria-label="Echte Freigabe öffnen"]'));
}));
