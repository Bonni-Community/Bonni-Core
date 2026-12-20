import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourceFileId = "cm5xq8vea000010p9h86hf001", targetFolderId = "cm5j8a0x10000q5sqb4j3k2l1";
const target = { id: targetFolderId, name: "Eigener Ordner", type: "folder", kind: "CUSTOM", shared: false, readOnly: false, permissions: { read: true, copy: true, write: true } };
const source = { id: sourceFileId, sourceFileId, type: "file", displayName: "Bericht.pdf", originalName: "Bericht.pdf", mimeType: "application/pdf", sizeBytes: 120, canCopy: true, canRename: false };
const mocks = {
  "MemberFileStorageView.jsx": `import {createElement as h} from 'react';import {useMemberDesktop} from ${JSON.stringify(path.join(root, "src/system/desktop/views/desktop/MemberDesktopContext.jsx"))};
    export default function View(p){const desktop=useMemberDesktop();return h('div',{'data-archive-view':true,'data-document-archive':String(p.documentArchiveLevel),'data-paste':String(p.canPasteReference)},
      h('output',{'data-clipboard':true},JSON.stringify(desktop?.archiveClipboard??null)),h('output',{'data-notice':true},p.notice),h('output',{'data-error':true},p.error),
      h('button',{'data-open-archive':true,onClick:p.onOpenDocumentArchive},'Open archive'),
      h('button',{'data-open-target':true,onClick:()=>p.onOpenFolder(globalThis.__archiveTarget)},'Open target'),
      h('button',{'data-copy':true,onClick:()=>p.onCopyFile?.(p.files?.[0])},'Copy'),
      h('button',{'data-new-window':true,onClick:p.onOpenNewWindow},'Another window'),
      h('button',{'data-force-paste':true,onClick:p.onPasteReference},'Invoke paste'),
      h('button',{'data-paste-reference':true,disabled:!p.canPasteReference,onClick:p.onPasteReference},'Paste'));}`,
  "MemberDesktopGrid.jsx": "import {createElement as h} from 'react';export default function Grid(p){return h('div',null,p.items.map(i=>h('div',{key:i.id},i.content)));}",
  "desktopProgramsApi.js": "export async function fetchDesktopPrograms(){return [];}export async function startDesktopProgram(){throw new Error('No fake program installed');}export async function openDesktopArchiveTools(){throw new Error('No fake archive tool installed');}",
  "DesktopStorePanel.jsx": "export default function Store(){return null;}",
  "MemberStoragePreviewPage.jsx": "import {createElement as h} from 'react';export default function Preview(p){return h('button',{'data-preview-archive':true,onClick:p.onOpenDocumentArchive},'Real archive');}",
};

async function desktop(work) {
  const window = new Window({ url: "https://bonni.example/dashboard" });
  const keys = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT", "__archiveReferenceRequest", "__archiveTarget"];
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys.slice(0, 6)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__archiveTarget = target;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const temp = await mkdtemp(path.join(root, "node_modules/.archive-clipboard-")), output = path.join(temp, "workspace.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/pages/MemberDesktopPage.jsx")], outfile: output, bundle: true, format: "esm", platform: "node", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "archive-workspace-boundaries", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "api-fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "api-fixture" }, () => ({ contents: "export class ApiError extends Error{};export const apiRequest=(...args)=>globalThis.__archiveReferenceRequest(...args);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;", loader: "js" }));
      plugin.onResolve({ filter: /.*/ }, args => { const name = Object.keys(mocks).find(key => args.path.endsWith(key)); return name ? { path: name, namespace: "view-fixture" } : undefined; });
      plugin.onLoad({ filter: /.*/, namespace: "view-fixture" }, args => ({ contents: mocks[args.path], loader: "js", resolveDir: root }));
    } }] });
  const Desktop = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const calls = [];
  let mutation = async () => ({ ok: true, file: { ...source, folderId: targetFolderId, fileReference: true, canRename: false } });
  globalThis.__archiveReferenceRequest = async (route, options = {}) => {
    calls.push({ route, options });
    if (route === "/api/system/explorer/workspace/file-references") return mutation(route, options);
    if (route.startsWith("/api/system/explorer/workspace/document-archive?")) return { folder: null, entries: [], files: [source], trail: [], documentArchive: true };
    if (route === `/api/system/explorer/workspace/folders/${targetFolderId}`) return { folder: { ...globalThis.__archiveTarget }, entries: [], files: [] };
    if (route === "/api/system/explorer/workspace") return { accountId: "member-a", roots: [target], shared: [] };
    if (route.endsWith("connections")) return { connections: [], configured: false, volumes: [], providers: [], capabilities: { available: true } };
    throw new Error("Unexpected request " + route);
  };
  const flush = async () => { for (let count = 0; count < 30; count++) await Promise.resolve(); };
  const settle = work => act(async () => { await work?.(); await flush(); });
  const render = props => settle(() => mount.render(React.createElement(Desktop, { token: "session-a", ownerKey: "owner-a", user: { accountId: "member-a" }, shell: {}, ...props })));
  const click = element => settle(() => { assert.ok(element); element.click(); });
  const open = async () => { await click(host.querySelector('[aria-label="Arbeitsplatz öffnen"]')); return [...host.querySelectorAll("[data-archive-view]")].at(-1); };
  try { await work({ window, host, render, click, open, settle, calls, setMutation: next => { mutation = next; } }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); await rm(temp, { recursive: true, force: true });
    for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("the actual Desktop shares one in-memory copy across real archive windows and clears it on token or owner changes", async () => desktop(async ({ window, host, render, click, open }) => {
  await render(); const first = await open(); await click(first.querySelector("[data-open-archive]"));
  const storageBefore = JSON.stringify(Object.entries(window.localStorage));
  await click(first.querySelector("[data-copy]"));
  assert.deepEqual(JSON.parse(first.querySelector("[data-clipboard]").textContent), { sourceFileId, displayName: "Bericht.pdf", ownerKey: "owner-a" });
  assert.equal(first.dataset.paste, "false", "read-only archive cannot receive a paste");
  await click(first.querySelector("[data-new-window]"));
  const second = [...host.querySelectorAll("[data-archive-view]")].at(-1);
  assert.equal(second.querySelector("[data-clipboard]").textContent, first.querySelector("[data-clipboard]").textContent);
  assert.equal(JSON.stringify(Object.entries(window.localStorage)), storageBefore);
  await render({ token: "session-rotated" });
  assert.equal((await open()).querySelector("[data-clipboard]").textContent, "null");
  await render({ ownerKey: "owner-b", user: { accountId: "member-b" } });
  assert.equal((await open()).querySelector("[data-clipboard]").textContent, "null");
}));

test("the actual Page pastes one original reference, refreshes the destination and rejects late session results", async () => desktop(async ({ host, render, click, open, calls, settle, setMutation }) => {
  await render(); const view = await open(); await click(view.querySelector("[data-open-archive]")); await click(view.querySelector("[data-copy]"));
  await click(view.querySelector("[data-open-target]"));
  assert.equal(view.dataset.paste, "true");
  const before = calls.filter(call => call.route.endsWith(`/folders/${targetFolderId}`)).length;
  await click(view.querySelector("[data-paste-reference]"));
  assert.equal(calls.filter(call => call.route.endsWith("/file-references")).length, 1);
  assert.deepEqual(calls.find(call => call.route.endsWith("/file-references")).options.body, { sourceFileId, targetFolderId });
  assert.ok(calls.filter(call => call.route.endsWith(`/folders/${targetFolderId}`)).length > before);
  assert.match(view.querySelector("[data-notice]").textContent, /wurde eingefügt/);
  let resolve;
  setMutation(() => new Promise(done => { resolve = done; }));
  await settle(() => { view.querySelector("[data-paste-reference]").click(); view.querySelector("[data-paste-reference]").click(); });
  assert.equal(calls.filter(call => call.route.endsWith("/file-references")).length, 2, "rapid clicks share one in-flight mutation");
  const signal = calls.at(-1).options.signal;
  await render({ token: "session-b", ownerKey: "owner-b", user: { accountId: "member-b" } });
  assert.equal(signal.aborted, true);
  await settle(() => resolve({ ok: true, file: { ...source, folderId: targetFolderId, fileReference: true, canRename: false } }));
  assert.equal(host.textContent.includes("wurde eingefügt"), false);
}));

test("a preview adapter hands off the archive to a real Page instead of the example data", async () => desktop(async ({ host, render, click }) => {
  await render({ shell: { memberStoragePreview: { adapter: { listDrives() {}, listEntries() {} } } } });
  await click(host.querySelector('[aria-label="Arbeitsplatz öffnen"]'));
  assert.ok(host.querySelector("[data-preview-archive]"));
  await click(host.querySelector("[data-preview-archive]"));
  assert.equal(host.querySelector('[data-archive-view][data-document-archive="true"]')?.dataset.documentArchive, "true");
}));

test("read-only, shared and virtual destinations cannot send a reference mutation even if invoked directly", async () => desktop(async ({ render, click, open, calls }) => {
  await render(); const view = await open(); await click(view.querySelector("[data-open-archive]")); await click(view.querySelector("[data-copy]"));
  await click(view.querySelector("[data-force-paste]"));
  for (const extra of [{ shared: true }, { shared: undefined }, { readOnly: true }, { permissions: { read: true, write: false } },
    { kind: "DOCUMENTS" }, { virtualDocuments: true }, { documentArchive: true }, { documentArchivePath: "documents" }]) {
    globalThis.__archiveTarget = { ...target, ...extra };
    await click(view.querySelector("[data-open-target]"));
    assert.equal(view.dataset.paste, "false");
    await click(view.querySelector("[data-force-paste]"));
  }
  assert.equal(calls.some(call => call.route.endsWith("/file-references")), false);
}));
