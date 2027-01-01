import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createSmbWorkspaceBrowserApi, MAX_SMB_UPLOAD_BYTES, normalizeSmbListing, smbEntryPath, smbRelativePath } from "../src/system/desktop/api/smbWorkspaceBrowserApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const ID = "0c332885-63fa-4a14-8acd-6ee2b2805234";
const BASE = "/api/system/explorer/workspace/connections";
const connection = (extra = {}) => ({ id: ID, name: "NAS Archiv", server: "storage.example.invalid", share: "Team", username: "tester", domain: "",
  folder: "", mode: "auto", port: 445, protocol: "auto", protection: "sign", readOnly: false, revision: 1, hasPassword: true, credentialsConfigured: true, ...extra });
const entry = (name, type = "file", parent = "") => ({ name, path: parent ? `${parent}/${name}` : name, type, size: type === "file" ? 123 : 0, modifiedAt: "2026-12-19T12:00:00Z" });
const listing = (entries = [], path = "", extra = {}) => ({ connection: connection(extra), path, entries });
const prefs = { folderMode: "same", openMode: "double", pathSeparator: "/", showFolderTree: true, iconSize: "small", locale: "de-DE" };

test("SMB browser validates provider identifiers, paths and returned ownership before accepting content", async () => {
  for (const value of ["../escape", "/absolute", "a//b", "a/../b", "a\\b", "a;get secret", "a*", "a\nget"]) assert.throws(() => smbRelativePath(value));
  assert.equal(smbEntryPath("Fotos", "Urlaub 2026.jpg"), "Fotos/Urlaub 2026.jpg");
  assert.throws(() => smbEntryPath("", "../hidden"));
  assert.throws(() => normalizeSmbListing(listing([], "other"), ID, ""));
  assert.throws(() => normalizeSmbListing({ ...listing(), connection: connection({ id: "another-owner" }) }, ID, ""));
  assert.throws(() => normalizeSmbListing(listing([{ ...entry("file"), path: "other/file" }]), ID, ""));
  assert.throws(() => normalizeSmbListing(listing([entry("file"), entry("file")]), ID, ""));
  let calls = 0;
  const api = createSmbWorkspaceBrowserApi("owner-a", { request: async () => { calls++; return listing(); } });
  await assert.rejects(api.entries("../another")); await assert.rejects(api.entries(ID, "../escape"));
  await assert.rejects(createSmbWorkspaceBrowserApi("", { request: async () => calls++ }).entries(ID));
  assert.equal(calls, 0);
});

test("real fixed SMB routes carry only relative paths and raw file bytes, without failover or invented mutations", async () => {
  const calls = [], blob = new Blob(["example"]);
  const api = createSmbWorkspaceBrowserApi("owner-a", { request: async (route, options) => {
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
  assert.throws(() => api.upload(ID, "large", { arrayBuffer() {}, size: MAX_SMB_UPLOAD_BYTES + 1 }));
  assert.throws(() => api.remove(ID, "file", "recursive"));
  assert.equal(calls.length, 6);
});

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__smbRequest", "fetch"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External network is disabled in this isolated SMB fixture."); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const directory = await mkdtemp(path.join(root, "node_modules/.smb-browser-"));
  const output = path.join(directory, "browser.mjs");
  await build({ stdin: { contents: `export {default as Archive} from './src/system/desktop/pages/MemberFileStoragePage.jsx';export {default as Smb} from './src/system/desktop/pages/MemberSmbStoragePage.jsx';`, resolveDir: root },
    outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "owned-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const apiRequest = (...args) => globalThis.__smbRequest(...args);", loader: "js" }));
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

test("Arbeitsplatz displays saved SMB drives and opens their real provider browser without a preview adapter", async () => browser(async ({ host, Archive, render, pointer }) => {
  const calls = [];
  globalThis.__smbRequest = async (route, options) => {
    calls.push([route, options]);
    if (route === "/api/system/explorer/workspace/nextcloud-connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/transfer-connections") return { connections: [], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace/webdav-connections") return { connections: [], capabilities: { available: true } };
    if (route === BASE) return { connections: [connection()], capabilities: { available: true } };
    if (route === "/api/system/explorer/workspace") return { accountId: "member-a", roots: [], shared: [] };
    if (route === `${BASE}/${ID}/entries?path=`) return listing([entry("Fotos", "directory"), entry("Bericht.txt")]);
    throw new Error(`Unexpected request: ${route}`);
  };
  await render(Archive, { windowed: true, initialLocation: { computer: true } });
  const disk = () => host.querySelector('.member-desktop-icon[aria-label="NAS Archiv öffnen"]');
  assert.ok(disk()); assert.equal(host.querySelector(".member-storage-preview"), null);
  await pointer(disk()); assert.equal(calls.filter(([route]) => route.includes("/entries?")).length, 0);
  await pointer(disk(), "dblclick");
  assert.ok(host.querySelector(`[data-smb-connection="${ID}"]`));
  assert.ok(host.querySelector('[aria-label="Fotos öffnen"]')); assert.ok(host.querySelector('[aria-label="Bericht.txt herunterladen"]'));
  await pointer([...host.querySelectorAll('[aria-label="Netzwerkpfad"] button')].find(node => node.textContent === "Arbeitsplatz"));
  assert.equal(host.querySelector("[data-smb-connection]"), null); assert.ok(disk());
}));

test("SMB navigation follows click/window preferences and displays backslashes without changing provider paths", async () => browser(async ({ host, Smb, render, pointer, menu }) => {
  const reads = [], opened = [], changed = [];
  globalThis.__smbRequest = async route => {
    const requestedPath = new URL(route, "https://bonni.example").searchParams.get("path"); reads.push(requestedPath);
    return requestedPath ? listing([entry("Bild.jpg", "file", "Fotos")], "Fotos") : listing([entry("Fotos", "directory")]);
  };
  const props = { desktopPreferences: { ...prefs, openMode: "single", pathSeparator: "\\" }, onOpenNewWindow: request => opened.push(request), onDesktopPreferencesChange: next => changed.push(next) };
  await render(Smb, props); await pointer(host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]'));
  assert.deepEqual(reads, ["", "Fotos"]); assert.equal(host.querySelector('[aria-label="Netzwerkpfad"]').textContent, "Arbeitsplatz\\NAS Archiv\\Fotos");
  await pointer(host.querySelector('[aria-label="Zurück"]')); assert.equal(reads.at(-1), "");
  await pointer(host.querySelector('[aria-label="Vor"]')); assert.equal(reads.at(-1), "Fotos");
  await render(Smb, { ...props, desktopPreferences: { ...props.desktopPreferences, showFolderTree: false } });
  assert.equal(host.querySelector(".member-file-storage-tree"), null);
  assert.equal(changed.length, 0, "controlled preferences do not write themselves back");
  await render(Smb, { ...props, desktopPreferences: { ...props.desktopPreferences, folderMode: "new" } });
  await pointer(host.querySelector('[aria-label="Zurück"]'));
  await pointer(host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]'));
  assert.deepEqual(opened, [{ smbConnectionId: ID, smbPath: "Fotos" }]); assert.equal(reads.at(-1), "");
  await menu("Bearbeiten", "Kopieren");
  assert.equal(reads.at(-1), "");
}));

test("SMB write actions use confirmed server operations, preserve read-only gates and disable unsupported transfers", async () => browser(async ({ host, window, Smb, render, pointer, menu, input, settle, reopenRoot }) => {
  const writes = [], rows = [entry("Bericht.txt"), entry("Leer", "directory")]; let readOnly = false;
  globalThis.__smbRequest = async (route, options) => {
    if (options.method === "GET") return listing([...rows], "", { readOnly });
    writes.push({ route, options });
    if (route.endsWith("/folders")) rows.push(entry(options.body.path, "directory"));
    else if (route.endsWith("/rename")) { const row = rows.find(row => row.path === options.body.from); row.path = options.body.to; row.name = options.body.to; }
    else if (route.includes("/entry?")) rows.splice(rows.findIndex(row => row.path === new URL(route, "https://bonni.example").searchParams.get("path")), 1);
    return { ok: true };
  };
  await render(Smb);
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

test("an owner change aborts pending SMB reads and stale replies cannot display another member's files", async () => browser(async ({ host, Smb, render, settle }) => {
  let resolveOld, oldSignal;
  globalThis.__smbRequest = (route, options) => options.token === "owner-a" ? new Promise(resolve => { resolveOld = resolve; oldSignal = options.signal; }) : Promise.resolve(listing([entry("Aktuell.txt")]));
  await render(Smb); assert.ok(oldSignal);
  await render(Smb, { token: "owner-b", ownerKey: "scope-b" }); assert.equal(oldSignal.aborted, true);
  await settle(() => resolveOld(listing([entry("Privat-vorher.txt")])));
  assert.ok(host.querySelector('[aria-label="Aktuell.txt herunterladen"]'));
  assert.equal(host.querySelector('[aria-label="Privat-vorher.txt herunterladen"]'), null);
}));

test("actual file input uploads once and a read-only SMB file remains downloadable", async () => browser(async ({ host, window, Smb, render, settle, pointer, menu, reopenRoot }) => {
  const rows = [], writes = [], downloads = []; let readOnly = false;
  globalThis.__smbRequest = async (route, options) => {
    if (route.includes("/entries?")) return listing([...rows], "", { readOnly });
    if (route.includes("/download?")) { downloads.push(route); return new Blob(["confirmed file bytes"]); }
    if (route.includes("/upload?")) {
      writes.push(options); rows.push(entry("Upload.txt")); return { ok: true };
    }
    throw new Error("Unexpected route");
  };
  await render(Smb);
  const input = host.querySelector('input[type="file"]'), file = new window.File(["file content"], "Upload.txt", { type: "text/plain" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await settle(() => { input.dispatchEvent(new window.Event("change", { bubbles: true })); input.dispatchEvent(new window.Event("change", { bubbles: true })); });
  assert.equal(writes.length, 1); assert.equal(writes[0].body, file); assert.equal(writes[0].headers["Content-Type"], "application/octet-stream");
  assert.ok(host.querySelector('[aria-label="Upload.txt herunterladen"]'));
  readOnly = true; await reopenRoot();
  const oldClick = window.HTMLAnchorElement.prototype.click, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  const offered = [], revoked = [];
  window.HTMLAnchorElement.prototype.click = function () { offered.push([this.download, this.href]); };
  URL.createObjectURL = () => "blob:controlled-smb-download"; URL.revokeObjectURL = value => revoked.push(value);
  try {
    await pointer(host.querySelector('[aria-label="Upload.txt herunterladen"]'), "dblclick");
    assert.equal(downloads.length, 1); assert.deepEqual(offered, [["Upload.txt", "blob:controlled-smb-download"]]);
    await render(Smb, { token: "owner-b", ownerKey: "scope-b" });
    assert.deepEqual(revoked, ["blob:controlled-smb-download"]);
  } finally { window.HTMLAnchorElement.prototype.click = oldClick; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
}));

test("server rejection closes write access until an explicit fresh listing and never reports a successful mutation", async () => browser(async ({ host, window, Smb, render, menu, input, settle, reopenRoot }) => {
  let writes = 0, readOnly = false;
  globalThis.__smbRequest = async (route, options) => {
    if (options.method === "GET") return listing([], "", { readOnly });
    writes++; readOnly = true; throw Object.assign(new Error("untrusted NAS detail must not be shown"), { status: 403, code: "SMB_READ_ONLY" });
  };
  await render(Smb); await menu("Datei", "Neuer Ordner …");
  await input(host.querySelector('[aria-label="Netzwerkordner erstellen"] input'), "Ordner");
  await settle(() => host.querySelector('[aria-label="Netzwerkordner erstellen"]').dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(writes, 1); assert.ok(host.querySelector('[role="alert"]').textContent.includes("schreibgeschützt"));
  assert.ok(!host.textContent.includes("untrusted NAS")); assert.ok(!host.textContent.includes("Ordner wurde erstellt"));
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"] button[type="submit"]').disabled, true);
  await reopenRoot();
  assert.equal(host.querySelector('[aria-label="Netzwerkordner erstellen"]'), null); assert.equal(host.querySelector(".member-remote-storage__status > span"), null); assert.equal(host.querySelector('input[type="file"]').disabled, true); assert.equal(writes, 1);
}));

test("an invalid initial provider path never reaches SMB and leaves an explicit recoverable unloaded state", async () => browser(async ({ host, Smb, render, pointer }) => {
  let requests = 0;
  globalThis.__smbRequest = async () => { requests++; return listing(); };
  await render(Smb, { initialPath: "../outside" });
  assert.equal(requests, 0); assert.ok(host.querySelector('[role="alert"]')); assert.ok(host.textContent.includes("Nicht geladen"));
  assert.equal(host.querySelector('[aria-label="SMB-Dateiverwaltung"]').getAttribute("aria-busy"), "false");
  const retry = [...host.querySelectorAll("button")].find(node => node.textContent === "Ordner erneut laden");
  assert.equal(retry.disabled, false); await pointer(retry);
  assert.equal(requests, 1); assert.equal(host.querySelector(".member-remote-storage__status > span"), null);
  assert.equal(host.querySelector('[role="alert"]'), null); assert.equal(host.querySelector('input[type="file"]').disabled, false);
}));
