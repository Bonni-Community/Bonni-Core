import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTransferWorkspaceBrowserApi, MAX_TRANSFER_UPLOAD_BYTES, normalizeTransferListing, transferEntryPath, transferRelativePath } from "../src/system/desktop/api/transferWorkspaceBrowserApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const ID = "0c332885-63fa-4a14-8acd-6ee2b2805234";
const BASE = "/api/system/explorer/workspace/transfer-connections";
const connection = (extra = {}) => ({ id: ID, name: "SFTP Archiv", server: "transfer.example.invalid", protocol: "sftp", mode: "auto", port: 22,
  ftpsMode: "explicit", folder: "/", readOnly: false, allowInsecure: false, hostFingerprint: `SHA256:${"A".repeat(43)}`, username: "tester",
  revision: 1, hasPassword: true, credentialsConfigured: true, ...extra });
const entry = (name, type = "file", parent = "") => ({ name, path: parent ? `${parent}/${name}` : name, type, size: type === "file" ? 123 : 0, modifiedAt: "2026-12-19T12:00:00Z" });
const listing = (entries = [], path = "", extra = {}, capabilities = {}) => ({ connection: connection(extra), path, entries, capabilities: { upload:true, rename:true, folderDelete:true, atomicNoReplace:extra.protocol !== "ftp" && extra.protocol !== "ftps", ...capabilities } });
const prefs = { folderMode: "same", openMode: "double", pathSeparator: "/", showFolderTree: true, iconSize: "small", locale: "de-DE" };

test("TRANSFER browser validates provider identifiers, paths and returned ownership before accepting content", async () => {
  for (const value of ["../escape", "/absolute", "a//b", "a/../b", "a\\b", "a*", "a\nget"]) assert.throws(() => transferRelativePath(value));
  assert.equal(transferEntryPath("Fotos", "Urlaub 2026.jpg"), "Fotos/Urlaub 2026.jpg");
  assert.throws(() => transferEntryPath("", "../hidden"));
  assert.throws(() => normalizeTransferListing(listing([], "other"), ID, ""));
  assert.throws(() => normalizeTransferListing({ ...listing(), connection: connection({ id: "another-owner" }) }, ID, ""));
  assert.throws(() => normalizeTransferListing(listing([{ ...entry("file"), path: "other/file" }]), ID, ""));
  assert.throws(() => normalizeTransferListing(listing([entry("file"), entry("file")]), ID, ""));
  assert.throws(() => normalizeTransferListing({ ...listing(), capabilities: { upload: true } }, ID, ""));
  assert.throws(() => normalizeTransferListing(listing([], "", { protocol: "http" }), ID, ""));
  assert.throws(() => normalizeTransferListing(listing([{ ...entry("device"), type: "device" }]), ID, ""));
  assert.equal(normalizeTransferListing(listing([entry("Link", "symlink")]), ID, "").entries[0].type, "symlink");
  let calls = 0;
  const api = createTransferWorkspaceBrowserApi("owner-a", { request: async () => { calls++; return listing(); } });
  await assert.rejects(api.entries("../another")); await assert.rejects(api.entries(ID, "../escape"));
  await assert.rejects(createTransferWorkspaceBrowserApi("", { request: async () => calls++ }).entries(ID));
  assert.equal(calls, 0);
});

test("real fixed TRANSFER routes carry only relative paths and raw file bytes, without failover or invented mutations", async () => {
  const calls = [], blob = new Blob(["example"]);
  const api = createTransferWorkspaceBrowserApi("owner-a", { request: async (route, options) => {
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
  assert.throws(() => api.upload(ID, "large", { arrayBuffer() {}, size: MAX_TRANSFER_UPLOAD_BYTES + 1 }));
  assert.throws(() => api.remove(ID, "file", "recursive"));
  assert.equal(calls.length, 6);
});

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__transferRequest", "fetch"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External network is disabled in this isolated TRANSFER fixture."); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const directory = await mkdtemp(path.join(root, "node_modules/.transfer-browser-"));
  const output = path.join(directory, "browser.mjs");
  await build({ stdin: { contents: `export {default as Archive} from './src/system/desktop/pages/MemberFileStoragePage.jsx';export {default as Transfer} from './src/system/desktop/pages/MemberTransferStoragePage.jsx';`, resolveDir: root },
    outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "owned-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const apiRequest = (...args) => globalThis.__transferRequest(...args);", loader: "js" }));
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

test("Arbeitsplatz displays saved TRANSFER drives and opens their real provider browser without a preview adapter", async () => browser(async ({ host, Archive, render, pointer }) => {
  const calls = [];
  globalThis.__transferRequest = async (route, options) => {
    calls.push([route, options]);
    if (route === "/api/system/explorer/workspace/nextcloud-connections") return { connections: [], capabilities: { available: true } };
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
  const disk = () => host.querySelector('.member-desktop-icon[aria-label="SFTP Archiv öffnen"]');
  assert.ok(disk()); assert.equal(host.querySelector(".member-storage-preview"), null);
  await pointer(disk()); assert.equal(calls.filter(([route]) => route.includes("/entries?")).length, 0);
  await pointer(disk(), "dblclick");
  assert.ok(host.querySelector(`[data-transfer-connection="${ID}"]`));
  assert.ok(host.querySelector('[aria-label="Fotos öffnen"]')); assert.ok(host.querySelector('[aria-label="Bericht.txt herunterladen"]'));
  await pointer([...host.querySelectorAll('[aria-label="Netzwerkpfad"] button')].find(node => node.textContent === "Arbeitsplatz"));
  assert.equal(host.querySelector("[data-transfer-connection]"), null); assert.ok(disk());
}));

test("TRANSFER navigation follows click/window preferences and displays backslashes without changing provider paths", async () => browser(async ({ host, Transfer, render, pointer, menu }) => {
  const reads = [], opened = [], changed = [];
  globalThis.__transferRequest = async route => {
    const requestedPath = new URL(route, "https://bonni.example").searchParams.get("path"); reads.push(requestedPath);
    return requestedPath ? listing([entry("Bild.jpg", "file", "Fotos")], "Fotos") : listing([entry("Fotos", "directory")]);
  };
  const props = { desktopPreferences: { ...prefs, openMode: "single", pathSeparator: "\\" }, onOpenNewWindow: request => opened.push(request), onDesktopPreferencesChange: next => changed.push(next) };
  await render(Transfer, props); await pointer(host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]'));
  assert.deepEqual(reads, ["", "Fotos"]); assert.equal(host.querySelector('[aria-label="Netzwerkpfad"]').textContent, "Arbeitsplatz\\SFTP Archiv\\Fotos");
  await pointer(host.querySelector('[aria-label="Zurück"]')); assert.equal(reads.at(-1), "");
  await pointer(host.querySelector('[aria-label="Vor"]')); assert.equal(reads.at(-1), "Fotos");
  await render(Transfer, { ...props, desktopPreferences: { ...props.desktopPreferences, showFolderTree: false } });
  assert.equal(host.querySelector(".member-file-storage-tree"), null);
  assert.equal(changed.length, 0, "controlled preferences do not write themselves back");
  await render(Transfer, { ...props, desktopPreferences: { ...props.desktopPreferences, folderMode: "new" } });
  await pointer(host.querySelector('[aria-label="Zurück"]'));
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]'));
  assert.deepEqual(opened, [{ transferConnectionId: ID, transferPath: "Fotos" }]); assert.equal(reads.at(-1), "");
  await menu("Bearbeiten", "Kopieren");
  assert.equal(reads.at(-1), "");
}));

test("TRANSFER write actions use confirmed server operations, preserve read-only gates and disable unsupported transfers", async () => browser(async ({ host, window, Transfer, render, pointer, menu, input, settle, reopenRoot }) => {
  const writes = [], rows = [entry("Bericht.txt"), entry("Leer", "directory")]; let readOnly = false;
  globalThis.__transferRequest = async (route, options) => {
    if (options.method === "GET") return listing([...rows], "", { readOnly });
    writes.push({ route, options });
    if (route.endsWith("/folders")) rows.push(entry(options.body.path, "directory"));
    else if (route.endsWith("/rename")) { const row = rows.find(row => row.path === options.body.from); row.path = options.body.to; row.name = options.body.to; }
    else if (route.includes("/entry?")) rows.splice(rows.findIndex(row => row.path === new URL(route, "https://bonni.example").searchParams.get("path")), 1);
    return { ok: true };
  };
  await render(Transfer);
  await menu("Datei", "Neuer Ordner …"); await input(host.querySelector('[aria-label="Netzwerkordner erstellen"] input'), "Neu");
  await settle(() => host.querySelector('[aria-label="Netzwerkordner erstellen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(writes.length, 1); assert.deepEqual(writes[0].options.body, { path: "Neu" });
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Bericht.txt herunterladen"]'));
  await menu("Bearbeiten", "Umbenennen …"); await input(host.querySelector('[aria-label="Netzwerkeintrag umbenennen"] input'), "Neu.txt");
  await settle(() => host.querySelector('[aria-label="Netzwerkeintrag umbenennen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.deepEqual(writes[1].options.body, { from: "Bericht.txt", to: "Neu.txt" });
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Leer öffnen"]'));
  await menu("Bearbeiten", "Löschen …"); assert.equal(writes.length, 2);
  await pointer([...host.querySelectorAll("button")].find(node => node.textContent === "Endgültig löschen"));
  assert.ok(writes[2].route.includes("kind=directory"));
  readOnly = true; await reopenRoot(); await menu("Datei", "Neuer Ordner …");
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"]'), null);
  assert.equal(host.querySelector(".member-remote-storage__status > span"), null); assert.equal(host.querySelector('input[type="file"]').disabled, true); assert.equal(writes.length, 3);
  await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === "Bearbeiten"));
  for (const label of ["Kopieren", "Ausschneiden", "Einfügen"]) assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === label).disabled, true);
}));

test("an owner change aborts pending TRANSFER reads and stale replies cannot display another member's files", async () => browser(async ({ host, Transfer, render, settle }) => {
  let resolveOld, oldSignal;
  globalThis.__transferRequest = (route, options) => options.token === "owner-a" ? new Promise(resolve => { resolveOld = resolve; oldSignal = options.signal; }) : Promise.resolve(listing([entry("Aktuell.txt")]));
  await render(Transfer); assert.ok(oldSignal);
  await render(Transfer, { token: "owner-b", ownerKey: "scope-b" }); assert.equal(oldSignal.aborted, true);
  await settle(() => resolveOld(listing([entry("Privat-vorher.txt")])));
  assert.ok(host.querySelector('[aria-label="Aktuell.txt herunterladen"]'));
  assert.equal(host.querySelector('[aria-label="Privat-vorher.txt herunterladen"]'), null);
}));

test("actual file input uploads once and a read-only TRANSFER file remains downloadable", async () => browser(async ({ host, window, Transfer, render, settle, pointer, menu, reopenRoot }) => {
  const rows = [], writes = [], downloads = []; let readOnly = false;
  globalThis.__transferRequest = async (route, options) => {
    if (route.includes("/entries?")) return listing([...rows], "", { readOnly });
    if (route.includes("/download?")) { downloads.push(route); return new Blob(["confirmed file bytes"]); }
    if (route.includes("/upload?")) {
      writes.push(options); rows.push(entry("Upload.txt")); return { ok: true };
    }
    throw new Error("Unexpected route");
  };
  await render(Transfer);
  const input = host.querySelector('input[type="file"]'), file = new window.File(["file content"], "Upload.txt", { type: "text/plain" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await settle(() => { input.dispatchEvent(new window.Event("change", { bubbles: true })); input.dispatchEvent(new window.Event("change", { bubbles: true })); });
  assert.equal(writes.length, 1); assert.equal(writes[0].body, file); assert.equal(writes[0].headers["Content-Type"], "application/octet-stream");
  assert.ok(host.querySelector('[aria-label="Upload.txt herunterladen"]'));
  readOnly = true; await reopenRoot();
  const oldClick = window.HTMLAnchorElement.prototype.click, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  const offered = [], revoked = [];
  window.HTMLAnchorElement.prototype.click = function () { offered.push([this.download, this.href]); };
  URL.createObjectURL = () => "blob:controlled-transfer-download"; URL.revokeObjectURL = value => revoked.push(value);
  try {
    await pointer(host.querySelector('[aria-label="Upload.txt herunterladen"]'), "dblclick");
    assert.equal(downloads.length, 1); assert.deepEqual(offered, [["Upload.txt", "blob:controlled-transfer-download"]]);
    await render(Transfer, { token: "owner-b", ownerKey: "scope-b" });
    assert.deepEqual(revoked, ["blob:controlled-transfer-download"]);
  } finally { window.HTMLAnchorElement.prototype.click = oldClick; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
}));

test("server rejection closes write access until an explicit fresh listing and never reports a successful mutation", async () => browser(async ({ host, window, Transfer, render, menu, input, settle, reopenRoot }) => {
  let writes = 0, readOnly = false;
  globalThis.__transferRequest = async (route, options) => {
    if (options.method === "GET") return listing([], "", { readOnly });
    writes++; readOnly = true; throw Object.assign(new Error("untrusted NAS detail must not be shown"), { status: 403, code: "TRANSFER_READ_ONLY" });
  };
  await render(Transfer); await menu("Datei", "Neuer Ordner …");
  await input(host.querySelector('[aria-label="Netzwerkordner erstellen"] input'), "Ordner");
  await settle(() => host.querySelector('[aria-label="Netzwerkordner erstellen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(writes, 1); assert.ok(host.querySelector('[role="alert"]').textContent.includes("schreibgeschützt"));
  assert.ok(!host.textContent.includes("untrusted NAS")); assert.ok(!host.textContent.includes("Ordner wurde erstellt"));
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"] button[type="submit"]').disabled, true);
  await reopenRoot();
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"]'), null); assert.equal(host.querySelector(".member-remote-storage__status > span"), null); assert.equal(host.querySelector('input[type="file"]').disabled, true); assert.equal(writes, 1);
}));

test("an invalid initial provider path never reaches TRANSFER and leaves an explicit recoverable unloaded state", async () => browser(async ({ host, Transfer, render, pointer }) => {
  let requests = 0;
  globalThis.__transferRequest = async () => { requests++; return listing(); };
  await render(Transfer, { initialPath: "../outside" });
  assert.equal(requests, 0); assert.ok(host.querySelector('[role="alert"]')); assert.ok(host.textContent.includes("Nicht geladen"));
  assert.equal(host.querySelector('[aria-label="FTP-/SFTP-Dateiverwaltung"]').getAttribute("aria-busy"), "false");
  const retry = [...host.querySelectorAll("button")].find(node => node.textContent === "Ordner erneut laden");
  assert.equal(retry.disabled, false); await pointer(retry);
  assert.equal(requests, 1); assert.equal(host.querySelector(".member-remote-storage__status > span"), null);
  assert.equal(host.querySelector('[role="alert"]'), null); assert.equal(host.querySelector('input[type="file"]').disabled, false);
}));

test("server capabilities disable upload, rename and directory deletion without blocking ordinary browsing", async () => browser(async ({ host, window, Transfer, render, pointer, menu, settle, reopenRoot }) => {
  let allowed = false; const writes = [];
  globalThis.__transferRequest = async (route, options) => {
    if (options.method === "GET") return listing([entry("Datei.txt"), entry("Leer", "directory")], "",
      { protocol: "ftp", allowInsecure: true, hostFingerprint: "", port: 21 }, { upload: allowed, rename: allowed, folderDelete: allowed, atomicNoReplace: false });
    writes.push(route); return { ok: true };
  };
  await render(Transfer); assert.equal(host.querySelector(".member-remote-storage__status > span"), null);
  assert.equal(host.querySelector('input[type="file"]').disabled, true);
  await pointer(host.querySelector('[aria-label="Datei.txt herunterladen"]'));
  await menu("Bearbeiten", "Umbenennen …");
  assert.equal(host.querySelector('[aria-label="Netzwerkeintrag umbenennen"]'), null);
  await settle(() => host.querySelector('[aria-label="Datei.txt herunterladen"]').dispatchEvent(new window.KeyboardEvent("keydown", { key: "F2", bubbles: true })));
  assert.equal(host.querySelector('[aria-label="Netzwerkeintrag umbenennen"]'), null);
  await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === "Bearbeiten"));
  await pointer(host.querySelector('[aria-label="Leer öffnen"]'));
  await menu("Bearbeiten", "Löschen …");
  assert.equal([...host.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === "Löschen …").disabled, true);
  assert.equal(writes.length, 0);
  allowed = true; await reopenRoot();
  assert.equal(host.querySelector('input[type="file"]').disabled, false);
  await pointer(host.querySelector('[aria-label="Leer öffnen"]')); await menu("Bearbeiten", "Löschen …");
  await pointer(host.querySelector('[aria-label="Netzwerkeintrag löschen"] button[type="submit"]'));
  assert.equal(writes.length, 1); assert.ok(writes[0].includes("kind=directory"));
}));

test("server symlinks remain visible but disabled and cannot trigger file or mutation routes", async () => browser(async ({ host, window, Transfer, render, pointer, settle }) => {
  const calls = [];
  globalThis.__transferRequest = async (route, options) => { calls.push([route, options.method]); return listing([entry("Link", "symlink"), entry("Normal.txt")]); };
  await render(Transfer);
  const link = host.querySelector('[aria-label="Link · Verknüpfung wird nicht unterstützt"]');
  assert.ok(link); assert.equal(link.disabled, true); assert.ok(host.querySelector('[aria-label="Normal.txt herunterladen"]'));
  await pointer(link, "dblclick"); await pointer(link, "contextmenu");
  await settle(() => { link.dispatchEvent(new window.KeyboardEvent("keydown", { key: "F2", bubbles: true })); link.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
  assert.equal(host.querySelector('[aria-label="Netzwerkeintrag umbenennen"]'), null); assert.equal(host.querySelector('[aria-label="Netzwerkeintrag löschen"]'), null);
  assert.equal(document.querySelector('[aria-label="Netzwerkeintrag"]'), null);
  assert.deepEqual(calls, [[`${BASE}/${ID}/entries?path=`, "GET"]]);
}));

test("saved FTP, FTPS and SFTP drives show the exact protocol and dispatch only their own connection IDs", async () => browser(async ({ host, Archive, render, pointer }) => {
  const connections = ["ftp", "ftps", "sftp"].map((protocol, index) => connection({ protocol, id: `${ID.slice(0, -1)}${index}`,
    name: `${protocol.toUpperCase()} Ablage`, port: protocol === "sftp" ? 22 : protocol === "ftps" ? 990 : 21,
    ftpsMode: protocol === "ftps" ? "implicit" : "explicit", allowInsecure: protocol === "ftp", hostFingerprint: protocol === "sftp" ? `SHA256:${"A".repeat(43)}` : "" }));
  const reads = [];
  globalThis.__transferRequest = async route => {
    if (route === BASE) return { connections, capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/cloud-connections") return { connections: [], providers: [], capabilities: { folderDelete: false } };
    if (route === "/api/system/explorer/workspace/usb-connections") return { connections: [], volumes: [], configured: false };
    if (["/api/system/explorer/workspace/connections", "/api/system/explorer/workspace/nextcloud-connections", "/api/system/explorer/workspace/webdav-connections"].includes(route)) return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace") return { accountId: "member-a", roots: [], shared: [] };
    const config = connections.find(item => route === `${BASE}/${item.id}/entries?path=`);
    assert.ok(config, `Unexpected route ${route}`); reads.push(config.id); return listing([], "", config);
  };
  await render(Archive, { windowed: true, initialLocation: { computer: true } });
  for (const config of connections) {
    const card = host.querySelector(`.member-desktop-icon[aria-label="${config.name} öffnen"]`);
    assert.ok(card.textContent.includes(config.protocol.toUpperCase())); await pointer(card, "dblclick");
    assert.equal(host.querySelector('[data-transfer-connection]').getAttribute("data-transfer-connection"), config.id);
    assert.ok(host.querySelector("footer").textContent.includes(config.protocol.toUpperCase()));
    await pointer([...host.querySelectorAll('[aria-label="Netzwerkpfad"] button')].find(node => node.textContent === "Arbeitsplatz"));
  }
  assert.deepEqual(reads, connections.map(item => item.id));
}));
