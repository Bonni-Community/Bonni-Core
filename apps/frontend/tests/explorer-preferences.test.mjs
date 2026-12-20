import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const basePreferences = { folderMode: "same", openMode: "double", pathSeparator: "/", showFolderTree: true, iconSize: "small", locale: "de-DE" };

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT", "__archiveFixture", "fetch"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 6)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = window.fetch = async () => { throw new Error("External network is disabled in this isolated archive fixture."); };
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  const temp = await mkdtemp(path.join(root, "node_modules/.explorer-preferences-"));
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  let sequence = 0;
  async function component(entry, mocks = {}) {
    mocks = { "cloudConnectionsApi.js": "export const CLOUD_PROVIDER_LABELS={onedrive:'OneDrive',google:'Google Drive',dropbox:'Dropbox',box:'Box'};export const cloudConnectionError=()=> 'Cloud is outside this fixture';export function createCloudConnectionsApi(){return {async list(){return {items:[],connections:[],providers:[],capabilities:{folderDelete:false}};},async providerConfig(){return {configured:false};}};}", "usbConnectionsApi.js": "export const usbConnectionError=()=> 'USB is outside this fixture';export function createUsbConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};},async volumes(){return {volumes:[]};}};}", "webdavConnectionsApi.js": "export const webdavConnectionError=()=> 'WebDAV is outside this fixture';export function webdavAutomaticUrl(server){return server;}export function createWebdavConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};}};}", "transferConnectionsApi.js": "export const transferConnectionError=()=> 'Transfer is outside this fixture';export function defaultTransferPort(config){return config?.protocol==='sftp'?22:config?.protocol==='ftps'&&config?.ftpsMode==='implicit'?990:21;}export function transferObservedFingerprint(){return '';}export function createTransferConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};}};}", "nextcloudConnectionsApi.js": "export const nextcloudConnectionError=()=> 'Nextcloud is outside this archive fixture';export function nextcloudAutomaticDavUrl(){return '';}export function createNextcloudConnectionsApi(){return {async list(){return {items:[],connections:[],capabilities:{available:true}};}};}", "smbConnectionsApi.js": "export const smbConnectionError=()=> 'SMB is outside this archive fixture';export function createSmbConnectionsApi(){return {async list(){return {items:[],capabilities:{available:true}};}};}", ...mocks };
    const output = path.join(temp, `view-${sequence++}.mjs`);
    await build({ entryPoints: [path.join(root, "src/system/desktop", entry)], outfile: output, bundle: true,
      format: "esm", platform: "node", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
      plugins: [{ name: "archive-fixtures", setup(plugin) {
        plugin.onResolve({ filter: /.*/ }, args => {
          const match = Object.keys(mocks).find(key => (args.path === key || args.path.endsWith("/" + key)));
          return match ? { path: match, namespace: "fixture" } : undefined;
        });
        plugin.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: mocks[args.path], loader: "js" }));
      } }],
    });
    return (await import(pathToFileURL(output).href)).default;
  }
  const render = node => act(async () => { mount.render(node); await Promise.resolve(); });
  const pointer = (node, type = "click", options = {}) => act(async () => {
    assert.ok(node, `Missing ${type} target`);
    node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, detail: type === "dblclick" ? 2 : 1, ...options }));
    await Promise.resolve();
  });
  const menu = async (label, item) => {
    await pointer([...host.querySelectorAll('[role="menubar"] > div > button')].find(node => node.textContent === label));
    await pointer([...host.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')].find(node => node.textContent.replace(/^[✓\s]+/u, "") === item));
  };
  try { return await work({ window, host, React, act, component, render, pointer, menu }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(temp, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

const archiveApiMock = `
export const fetchPersonalArchive = async (...args) => globalThis.__archiveFixture.root(...args);
export const fetchPersonalArchiveFolder = async (...args) => globalThis.__archiveFixture.folder(...args);
export const searchPersonalArchive = async () => ({folders:[],files:[]});
export const createPersonalArchiveFolder = async () => {};
export const downloadPersonalArchiveFile = async () => {};
export const renamePersonalArchiveFile = async () => {};
export const uploadPersonalArchiveFile = async () => {};
`;

test("the actual archive page opens folders according to preferences without rewriting IDs or breadcrumb history", async () => browser(async ({ host, React, component, render, pointer, menu }) => {
  const parent = { id: "root/provider\\opaque", name: "Ablage", permissions: { read: true, write: true } };
  const child = { id: "child/provider\\opaque", name: "Fotos", permissions: { read: true, write: true } };
  const reads = [], opened = [], changed = []; let options = 0;
  globalThis.__archiveFixture = {
    root: async () => ({ accountId: "member-a", roots: [parent], shared: [] }),
    folder: async (token, id) => { reads.push([token, id]); return { folder: id === parent.id ? parent : child, entries: id === parent.id ? [child] : [], files: [] }; },
  };
  const Page = await component("pages/MemberFileStoragePage.jsx", { "archiveApi.js": archiveApiMock });
  const initialLocation = { folder: parent, trail: [parent] };
  let preferences = { ...basePreferences, pathSeparator: "\\", folderMode: "new" };
  const props = { token: "token-a", user: { id: "member-a" }, ownerKey: "member-a", windowed: true, initialLocation,
    onOpenNewWindow: request => opened.push(request), onOpenFolderOptions: () => options++, onDesktopPreferencesChange: next => changed.push(next) };
  const draw = () => render(React.createElement(Page, { ...props, desktopPreferences: preferences }));
  await draw();
  assert.equal(host.querySelector("section").getAttribute("aria-label"), "Arbeitsplatz");
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent, "Arbeitsplatz\\Festplatte\\Ablage");
  const folder = () => host.querySelector('.member-desktop-icon[aria-label="Fotos öffnen"]');
  await pointer(folder());
  assert.equal(folder().getAttribute("aria-pressed"), "true");
  assert.equal(opened.length, 0); assert.deepEqual(reads, [["token-a", parent.id]]);
  await pointer(folder(), "dblclick");
  assert.equal(opened.length, 1); assert.equal(opened[0].folder.id, child.id);
  assert.deepEqual(opened[0].trail.map(item => item.id), [parent.id, child.id]);
  assert.deepEqual(reads, [["token-a", parent.id]]);
  await menu("Extras", "Ordneroptionen …"); assert.equal(options, 1);
  preferences = { ...preferences, showFolderTree: false }; await draw();
  assert.equal(host.querySelector(".member-file-storage-tree"), null);
  assert.equal(changed.length, 0, "controlled preferences do not write themselves back");
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent, "Arbeitsplatz\\Festplatte\\Ablage");
  // An unrelated preference update preserves the configured tree visibility.
  preferences = { ...preferences, iconSize: "medium" }; await draw();
  assert.equal(host.querySelector(".member-file-storage-tree"), null);
  preferences = { ...preferences, folderMode: "same", openMode: "single", showFolderTree: false }; await draw();
  await pointer(folder(), "click", { ctrlKey: true }); assert.equal(reads.length, 1);
  await pointer(folder());
  assert.equal(reads.at(-1)[1], child.id); assert.equal(opened.length, 1);
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent, "Arbeitsplatz\\Festplatte\\Ablage\\Fotos");
  preferences = { ...preferences, folderMode: "new", pathSeparator: "/" }; await draw();
  await pointer(host.querySelector('[aria-label="Zurück"]'));
  assert.equal(reads.at(-1)[1], parent.id); assert.equal(opened.length, 1);
  await pointer(host.querySelector('[aria-label="Vor"]'));
  assert.equal(reads.at(-1)[1], child.id); assert.equal(opened.length, 1);
  await pointer([...host.querySelectorAll('[aria-label="Dateipfad"] button')].find(node => node.textContent === "Ablage"));
  assert.equal(reads.at(-1)[1], parent.id); assert.equal(opened.length, 1);
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent, "Arbeitsplatz/Festplatte/Ablage");
}));

test("real archive files keep selection, context actions and keyboard activation while click mode changes", async () => browser(async ({ window, host, React, act, component, render, pointer }) => {
  const View = await component("views/file-storage/MemberFileStorageView.jsx");
  const file = { id: "file/opaque\\id", displayName: "Beleg", originalName: "receipt.pdf", mimeType: "application/pdf", sizeBytes: 1536 };
  const downloads = []; let preferences = { ...basePreferences };
  const draw = () => render(React.createElement(View, { windowed: true, ownerKey: "member-a", files: [file], desktopPreferences: preferences,
    onDownloadFile: item => downloads.push(item.id) }));
  await draw();
  const tile = () => host.querySelector('.member-desktop-icon[aria-label="Beleg herunterladen"]');
  await pointer(tile()); assert.equal(downloads.length, 0); assert.equal(tile().getAttribute("aria-pressed"), "true");
  await pointer(tile(), "dblclick"); assert.deepEqual(downloads, [file.id]);
  await pointer(tile(), "contextmenu");
  assert.ok([...host.querySelectorAll('[role="menuitem"]')].some(node => node.textContent.includes("Herunterladen")));
  await act(() => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  preferences = { ...preferences, openMode: "single", locale: "en-GB" }; await draw();
  assert.ok(tile().textContent.includes("1.5 KB"));
  await pointer(tile(), "click", { shiftKey: true }); assert.equal(downloads.length, 1);
  await pointer(tile()); assert.equal(downloads.length, 2);
  await pointer(tile(), "click", { detail: 2 }); await pointer(tile(), "dblclick"); assert.equal(downloads.length, 2);
  preferences = { ...preferences, openMode: "double" }; await draw();
  await pointer(tile(), "click", { detail: 0 }); assert.equal(downloads.length, 3);
}));

test("virtual cloud folders preserve provider IDs, multi-selection and transfers with both opening modes", async () => browser(async ({ host, React, component, render, pointer, menu }) => {
  const drive = { id: "one/drive\\opaque", name: "OneDrive", provider: "onedrive", rootId: "root/path\\opaque", capabilities: { read: true, write: true, delete: true } };
  const folder = { id: "folder/path\\opaque", driveId: drive.id, name: "Bilder", type: "folder" };
  const files = [1, 2].map(n => ({ id: `file/${n}\\opaque`, driveId: drive.id, name: `Datei ${n}`, type: "file", sizeBytes: 1536 }));
  const reads = [], opened = [], transfers = [], selections = []; let options = 0, preferences = { ...basePreferences, pathSeparator: "\\", folderMode: "new" };
  const adapter = { listDrives: async () => [drive], listInvitations: async () => [],
    listEntries: async (id, folderId) => { reads.push([id, folderId]); return folderId === folder.id ? files : [folder]; },
    openFile: async (driveId, id) => { opened.push({ driveId, id }); return { name: "Beispiel", text: "Nur eine Vorschau" }; },
    transfer: async value => { transfers.push(value); return {}; }, search: async () => [] };
  const Page = await component("pages/MemberStoragePreviewPage.jsx");
  const initialLocation = { driveId: drive.id, folderId: drive.rootId, trail: [] };
  const windows = [], changed = [];
  const props = { adapter, initialLocation, onOpenNewWindow: request => windows.push(request), onOpenFolderOptions: () => options++,
    onDesktopPreferencesChange: next => changed.push(next), onClipboardChange: value => selections.push(value) };
  const draw = extra => render(React.createElement(Page, { ...props, desktopPreferences: preferences, ...extra }));
  await draw();
  const tile = name => [...host.querySelectorAll(".member-storage-preview-tile")].find(node => node.getAttribute("aria-label") === `${name} markieren`);
  await pointer(tile("Bilder")); assert.equal(windows.length, 0); assert.equal(reads.length, 1);
  await pointer(tile("Bilder"), "dblclick");
  assert.deepEqual(windows[0], { driveId: drive.id, folderId: folder.id, trail: [{ id: folder.id, name: folder.name }] });
  assert.deepEqual(reads, [[drive.id, drive.rootId]]);
  preferences = { ...preferences, folderMode: "same", openMode: "single" }; await draw();
  await pointer(tile("Bilder"), "click", { ctrlKey: true }); assert.equal(reads.length, 1);
  await pointer(tile("Bilder")); assert.deepEqual(reads.at(-1), [drive.id, folder.id]);
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent, "Arbeitsplatz\\OneDrive\\Bilder");
  await pointer(tile("Datei 1")); assert.deepEqual(opened, [{ driveId: drive.id, id: files[0].id }]);
  await pointer(document.querySelector('[aria-label="Beispiel schließen"]'));
  await menu("Bearbeiten", "Auswahl aufheben");
  await pointer(tile("Datei 1"), "click", { ctrlKey: true });
  await pointer(tile("Datei 2"), "click", { ctrlKey: true });
  assert.equal(opened.length, 1); assert.equal(host.querySelectorAll('.member-storage-preview-entry.is-selected').length, 2);
  await menu("Bearbeiten", "Kopieren");
  assert.deepEqual(selections.at(-1), { mode: "copy", entries: files.map(({ driveId, id }) => ({ driveId, id })) });
  await draw({ sharedClipboard: selections.at(-1) });
  await menu("Bearbeiten", "Einfügen");
  assert.deepEqual(transfers[0], { entries: files.map(({ driveId, id }) => ({ driveId, id })), targetDriveId: drive.id, targetFolderId: folder.id, mode: "copy" });
  await menu("Extras", "Ordneroptionen …"); assert.equal(options, 1);
  // Address and history buttons stay in their window even with "new window" selected.
  preferences = { ...preferences, folderMode: "new", pathSeparator: "/" }; await draw();
  await pointer([...host.querySelectorAll('[aria-label="Dateipfad"] button')].find(node => node.textContent === "OneDrive"));
  assert.deepEqual(reads.at(-1), [drive.id, drive.rootId]); assert.equal(windows.length, 1);
  assert.equal(host.querySelector('[aria-label="Dateipfad"]').textContent, "Arbeitsplatz/OneDrive");
  preferences = { ...preferences, showFolderTree: false }; await draw();
  assert.equal(changed.length, 0, "controlled preferences do not write themselves back");
  assert.equal(host.querySelector(".member-file-storage-tree"), null);
  assert.ok(host.textContent.includes("Keine echte Verbindung"));
}));

test("settings connections entry opens the chooser in both pages without inventing a drive location", async () => browser(async ({ host, React, component, render }) => {
  let listCalls = 0;
  const adapter = { listDrives: async () => [], listEntries: async () => { listCalls++; return []; } };
  const Preview = await component("pages/MemberStoragePreviewPage.jsx");
  await render(React.createElement(Preview, { adapter, initialLocation: { openConnections: true } }));
  assert.equal(listCalls, 0); assert.ok(document.querySelector('[role="dialog"]'));
  await render(null);
  globalThis.__archiveFixture = { root: async () => ({ roots: [], shared: [] }), folder: async () => { throw new Error("Unexpected folder request"); } };
  const Archive = await component("pages/MemberFileStoragePage.jsx", { "archiveApi.js": archiveApiMock });
  await render(React.createElement(Archive, { token: "token-a", user: { id: "member-a" }, windowed: true, initialLocation: { openConnections: true } }));
  assert.ok(document.querySelector('[role="dialog"]'));
  assert.ok(host.querySelector('.member-desktop-icon[aria-label="Festplatte öffnen"]'));
  assert.equal(host.querySelector('[role="alert"]'), null);
}));
