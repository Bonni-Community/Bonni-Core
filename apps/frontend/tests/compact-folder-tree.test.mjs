import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const folder = (id, name, extra = {}) => ({ id, name, type: "directory", ...extra });
const pending = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, -1)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const directory = await mkdtemp(path.join(root, "node_modules/.compact-folder-tree-"));
  const output = path.join(directory, "tree.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/views/file-storage/CompactFolderTree.jsx")],
    outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" } });
  const Tree = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const settle = work => act(async () => { await work?.(); await Promise.resolve(); await Promise.resolve(); });
  const render = props => settle(() => mount.render(React.createElement(Tree, props)));
  const button = name => [...host.querySelectorAll("button")].find(node => (node.getAttribute("aria-label") || node.textContent.trim()) === name);
  const click = name => settle(() => { const node = button(name); assert.ok(node, `Missing button: ${name}`); node.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
  try { return await work({ host, window, render, button, click, settle }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(directory, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("folder plus reads lazily without opening; folder labels open the selected node", async () => browser(async ({ host, render, button, click }) => {
  const parent = folder("root", "Dokumente"), child = folder("reports", "Berichte");
  const reads = [], opened = [];
  await render({ nodes: [parent], scopeKey: "member-a", loadChildren: async (node, { signal }) => { reads.push({ node, signal }); return [child]; }, onOpen: node => opened.push(node) });
  assert.equal(reads.length, 0); assert.equal(opened.length, 0);
  await click("Dokumente erweitern");
  assert.equal(reads.length, 1); assert.equal(reads[0].node, parent); assert.equal(reads[0].signal.aborted, false);
  assert.equal(button("Dokumente reduzieren").getAttribute("aria-expanded"), "true");
  assert.equal(Boolean(button("Berichte")), true); assert.equal(opened.length, 0);
  await click("Berichte");
  assert.deepEqual(opened, [child]); assert.equal(reads.length, 1);
  await click("Dokumente reduzieren");
  assert.equal(Boolean(button("Berichte")), false);
  assert.equal(host.querySelectorAll('[role="group"]').length, 0);
}));

test("collapse aborts its read and an old response cannot replace a newer expanded branch", async () => browser(async ({ render, button, click, settle }) => {
  const reads = [];
  await render({ nodes: [folder("root", "Ablage")], scopeKey: "member-a", loadChildren: (_node, { signal }) => { const read = { ...pending(), signal }; reads.push(read); return read.promise; } });
  await click("Ablage erweitern");
  await click("Ablage reduzieren"); assert.equal(reads[0].signal.aborted, true);
  await click("Ablage erweitern"); assert.equal(reads.length, 2);
  await settle(() => reads[0].resolve([folder("old", "Veraltet")]));
  assert.equal(Boolean(button("Veraltet")), false);
  await settle(() => reads[1].resolve([folder("current", "Aktuell")]));
  assert.equal(Boolean(button("Aktuell")), true); assert.equal(Boolean(button("Veraltet")), false);
}));

test("changing the owner scope aborts and discards another owner's outstanding folder reply", async () => browser(async ({ render, button, click, settle }) => {
  const reads = [], opened = [];
  const loadChildren = (node, { signal }) => { const read = { ...pending(), signal, node }; reads.push(read); return read.promise; };
  const common = { loadChildren, onOpen: node => opened.push(node) };
  await render({ ...common, nodes: [folder("same-root", "Ablage A")], scopeKey: "owner-a" });
  await click("Ablage A erweitern");
  await render({ ...common, nodes: [folder("same-root", "Ablage B")], scopeKey: "owner-b" });
  assert.equal(reads[0].signal.aborted, true);
  await click("Ablage B erweitern");
  await settle(() => reads[0].resolve([folder("private-a", "Privat A")]));
  assert.equal(Boolean(button("Privat A")), false);
  const own = folder("private-b", "Privat B");
  await settle(() => reads[1].resolve([own]));
  assert.equal(Boolean(button("Privat B")), true); assert.equal(Boolean(button("Privat A")), false);
  await click("Privat B"); assert.deepEqual(opened, [own]);
}));

test("cycles, duplicate rows and unsupported entries cannot create a navigable recursive branch", async () => browser(async ({ host, render, button, click }) => {
  const parent = folder("root", "Stamm"), calls = [];
  await render({ nodes: [parent, folder("root", "Doppelter Stamm"), { id: "file", name: "Datei.txt", type: "file" }], maxDepth: 2,
    loadChildren: async node => { calls.push(node.id); return [parent, folder("child", "Unterordner"), folder("child", "Duplikat"), folder("blocked", "Gesperrt", { unsupported: true }), { id: "link", name: "Verknüpfung", type: "symlink" }]; } });
  assert.equal(Boolean(button("Doppelter Stamm")), false); assert.equal(Boolean(button("Datei.txt")), false);
  await click("Stamm erweitern");
  assert.deepEqual(calls, ["root"]);
  assert.equal(host.querySelectorAll('[role="treeitem"]').length, 3);
  assert.equal(Boolean(button("Duplikat")), false); assert.equal(Boolean(button("Verknüpfung")), false);
  assert.equal(button("Gesperrt").disabled, true);
  assert.equal(Boolean(button("Gesperrt erweitern")), false);
  assert.equal(Boolean(button("Unterordner erweitern")), false, "maximum depth prevents another read");
}));

test("an excessive child listing fails closed and an explicit retry can recover without exposing it", async () => browser(async ({ host, render, button, click }) => {
  let reads = 0;
  await render({ nodes: [folder("root", "Stamm")], loadChildren: async () => ++reads === 1
    ? Array.from({ length: 5001 }, (_, index) => folder(`oversize-${index}`, `Versteckt ${index}`))
    : [folder("safe", "Sichtbar")] });
  await click("Stamm erweitern");
  assert.equal(reads, 1); assert.equal(host.querySelectorAll('[role="treeitem"]').length, 1);
  assert.equal(host.textContent.includes("Versteckt"), false); assert.equal(Boolean(button("Stamm erneut laden")), true);
  await click("Stamm erneut laden");
  assert.equal(reads, 2); assert.equal(Boolean(button("Sichtbar")), true); assert.equal(Boolean(button("Stamm erneut laden")), false);
}));
