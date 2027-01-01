import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDocumentArchiveApi, documentArchiveError } from "../src/system/desktop/api/documentArchiveApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const base = "/api/system/explorer/workspace/document-archive";
const id = "3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a";
const reply = { ok: true, documentArchive: true, documentArchivePath: "documents/y-2026", file: { id, type: "file", privateServerPath: "/private/blob" } };

test("archive intake uses one fixed authenticated sensitive binary POST with no destination or owner fields", async () => {
  const file = new File(["PDF"], "Bericht.pdf", { type: "application/pdf" }), calls = [];
  const api = createDocumentArchiveApi("owner-a", { request: async (route, options) => { calls.push({ route, options }); return reply; } });
  const result = await api.upload({ file, displayName: "Mein Bericht", folderId: "forged", ownerId: "forged", path: "/forged" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, base + "/files");
  const options = calls[0].options;
  assert.equal(options.body, file);
  assert.deepEqual(options.headers, { "Content-Type": "application/octet-stream", "X-Archive-Original-Name": "Bericht.pdf", "X-Archive-Display-Name": "Mein%20Bericht", "X-Archive-Content-Type": "application%2Fpdf" });
  for (const [key, value] of Object.entries({ token: "owner-a", method: "POST", sensitive: true, allowFailover: false, cache: "no-store", credentials: "same-origin" })) assert.equal(options[key], value);
  assert.deepEqual(result, { ok: true, documentArchive: true, documentArchivePath: "documents/y-2026", file: { id, type: "file" } });
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("invalid intake and pre-aborted requests never send, failures never replay or expose backend text", async () => {
  const api = createDocumentArchiveApi("owner-a", { request: async () => assert.fail("invalid input must not send") });
  for (const input of [null, {}, { file: {} }, { file: new File(["x"], "a.pdf"), displayName: "x".repeat(181) }, { file: new File(["x"], "bad\nname") }]) {
    await assert.rejects(api.upload(input), { code: "DOCUMENT_ARCHIVE_INPUT_INVALID" });
  }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(api.upload({ file: new File(["x"], "a.pdf") }, { signal: controller.signal }), { name: "AbortError" });
  let calls = 0;
  await assert.rejects(createDocumentArchiveApi("owner-a", { request: async () => { calls++; throw Object.assign(new Error("/private/server?token=hidden"), { status: 403, data: { secret: "hidden" } }); } }).upload({ file: new File(["x"], "a.pdf") }), error => {
    assert.equal(error.status, 403); assert.equal(error.message.includes("private"), false); assert.equal(error.message.includes("hidden"), false); assert.equal(Object.hasOwn(error, "data"), false); return true;
  });
  assert.equal(calls, 1);
  assert.equal(documentArchiveError(new Error("/private/blob")).includes("private"), false);
  await assert.rejects(createDocumentArchiveApi("owner-a", { request: async () => {
    throw Object.assign(new Error("private capacity details"), { status: 413, code: "DOCUMENT_ARCHIVE_LIMIT" });
  } }).upload({ file: new File(["x"], "a.pdf") }), error => {
    assert.equal(error.code, "DOCUMENT_ARCHIVE_LIMIT");
    assert.equal(error.message, "Die Dokumentenablage hat ihre aktuelle Kapazitätsgrenze erreicht.");
    return true;
  });
  for (const extra of [{ documentArchive: false }, { documentArchivePath: "../private" }, { file: { id: "doc-archive:documents", type: "file" } }]) {
    await assert.rejects(createDocumentArchiveApi("owner-a", { request: async () => ({ ...reply, ...extra }) }).upload({ file: new File(["x"], "a.pdf") }), { code: "DOCUMENT_ARCHIVE_RESPONSE_INVALID" });
  }
});

test("stable upload jobs send their id and reconcile only a matching authenticated server status", async () => {
  const uploadId = "a98cf3ae-394e-4e15-8595-a8d9476d1886", calls = [];
  const api = createDocumentArchiveApi("owner-a", { request: async (route, options) => {
    calls.push({ route, options });
    return route.endsWith("/files") ? reply : { ...reply, uploaded: true, uploadId };
  } });
  await api.upload({ file: new File(["PDF"], "Bericht.pdf"), uploadId });
  assert.equal(calls[0].options.headers["X-Archive-Upload-Id"], uploadId);
  const result = await api.uploadStatus(uploadId);
  assert.equal(calls[1].route, base + "/uploads/" + uploadId);
  assert.equal(calls[1].options.method, "GET"); assert.equal(calls[1].options.allowFailover, false);
  assert.equal(result.uploaded, true); assert.equal(Object.hasOwn(result.file, "privateServerPath"), false);
  await assert.rejects(api.uploadStatus("../forged"), { code: "DOCUMENT_ARCHIVE_INPUT_INVALID" });
  await assert.rejects(createDocumentArchiveApi("owner-a", { request: async () => ({ ...reply, uploaded: true, uploadId: "another" }) }).uploadStatus(uploadId), { code: "DOCUMENT_ARCHIVE_RESPONSE_INVALID" });
  assert.deepEqual(await createDocumentArchiveApi("owner-a", { request: async () => ({ ok: true, uploadId, uploaded: false }) }).uploadStatus(uploadId), { ok: true, uploadId, uploaded: false });
});

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/" });
  const keys = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "__archiveIntakeRequest", "__archiveQueueFactory"];
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys.slice(0, 7)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const temporary = await mkdtemp(path.join(root, "node_modules/.document-archive-upload-")), output = path.join(temporary, "page.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/pages/MemberFileStoragePage.jsx")], outfile: output, bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "dedicated-intake-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onResolve({ filter: /documentArchiveUploadQueue\.js$/ }, () => ({ path: "queue", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: args.path === "queue"
        ? "export const createDocumentArchiveUploadQueue=(...args)=>globalThis.__archiveQueueFactory(...args);"
        : "export class ApiError extends Error{};export const apiRequest=(...args)=>globalThis.__archiveIntakeRequest(...args);export const apiFetch=apiRequest;export const normalizeBrowserApiUrl=value=>value;", loader: "js" }));
    } }] });
  const Page = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host), calls = [], stored = new Map(), queueRows = new Map(), receipts = new Map();
  let queueFailure = false, queueRead = async entries => entries;
  globalThis.__archiveQueueFactory = owner => {
    const rows = () => { if (!queueRows.has(owner)) queueRows.set(owner, new Map()); return queueRows.get(owner); };
    const check = () => { if (queueFailure) throw new Error("Synthetic storage quota failure"); };
    return {
      async list() { check(); return queueRead([...rows().values()], owner); },
      async upsert(entries) { check(); for (const entry of entries) rows().set(entry.id, { ...entry }); },
      async remove(ids) { check(); for (const id of ids) rows().delete(id); },
      async clear() { check(); rows().clear(); },
    };
  };
  const rootFolder = { id: "doc-archive:", name: "Dokumentenablage", documentArchivePath: "", documentArchive: true, readOnly: true, permissions: { read: true, write: false } };
  const category = { ...rootFolder, id: "doc-archive:documents", name: "Dokumente", documentArchivePath: "documents" };
  const markReceipt = options => { receipts.set(options.token + ":" + options.headers["X-Archive-Upload-Id"], reply); stored.set(options.token, true); };
  let upload = async () => reply;
  let rootRead = async value => value;
  globalThis.__archiveIntakeRequest = async (route, options = {}) => {
    calls.push({ route, options });
    if (route === base + "/files") { const value = await upload(route, options); markReceipt(options); return value; }
    if (route.startsWith(base + "/uploads/")) {
      const uploadId = route.slice((base + "/uploads/").length), value = receipts.get(options.token + ":" + uploadId);
      return value ? { ...value, uploadId, uploaded: true } : { ok: true, uploadId, uploaded: false };
    }
    if (route === base + "?path=") return rootRead({ folder: rootFolder, entries: stored.get(options.token) ? [category] : [], files: [], trail: [rootFolder], capabilities: { upload: true }, documentArchive: true, maxFolders: 7 }, options);
    if (route === base + "?path=documents") return { folder: category, entries: [], files: [{ ...reply.file, displayName: "Bericht", originalName: "Bericht.pdf", mimeType: "application/pdf", sizeBytes: 3, canCopy: true }], trail: [rootFolder, category], capabilities: { upload: false }, documentArchive: true, maxFolders: 7 };
    throw new Error("Unexpected request " + route);
  };
  const flush = async () => { for (let count = 0; count < 30; count++) await Promise.resolve(); };
  const settle = work => act(async () => { await work?.(); await flush(); });
  const props = { token: "owner-a", ownerKey: "member-a", windowed: true, initialLocation: { documentArchive: true }, desktopPreferences: { showFolderTree: true, openMode: "double", folderMode: "same", viewMode: "tiles" } };
  const render = (overrides = {}, count = 1) => settle(() => mount.render(React.createElement(React.Fragment, null, Array.from({ length: count }, (_, index) => React.createElement(Page, { ...props, ...overrides, key: index })))));
  const click = node => settle(() => { assert.ok(node); node.click(); });
  const drop = (node, files = [new window.File(["PDF"], "Bericht.pdf", { type: "application/pdf" })]) => settle(() => {
    assert.ok(node); const event = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files } }); node.dispatchEvent(event);
  });
  const submit = section => settle(() => {
    const form = section.querySelector(".member-file-storage-upload"); assert.ok(form); form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  try { await work({ window, host, render, click, drop, submit, settle, calls, queueRows, markReceipt,
    setQueueFailure: next => { queueFailure = next; }, setQueueRead: next => { queueRead = next; },
    setUpload: next => { upload = next; }, setRootRead: next => { rootRead = next; } }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close(); await rm(temporary, { recursive: true, force: true });
    for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("an empty real archive accepts staged root drops, sends only its dedicated upload and refreshes the generated tree", async () => browser(async ({ window, host, render, click, drop, submit, settle, calls }) => {
  await render();
  assert.ok(host.querySelector('[aria-label="Dateien zur Dokumentenablage hinzufügen"]'));
  assert.equal(host.querySelector('[aria-label="Dokumente öffnen"]'), null);
  assert.equal(host.querySelector('input[type="file"]').disabled, false);
  await drop(host.querySelector(".member-file-storage__content"));
  assert.ok(host.querySelector(".member-file-storage-upload"));
  assert.equal(calls.some(call => call.options.method === "POST"), false, "drop stages files until the user submits");
  await submit(host);
  const post = calls.filter(call => call.options.method === "POST");
  assert.equal(post.length, 1); assert.equal(post[0].route, base + "/files");
  assert.equal(post[0].options.body.name, "Bericht.pdf");
  assert.ok(host.querySelector('[aria-label="Dokumente öffnen"]'));
  assert.ok(host.querySelector('[aria-label="Dokumentenablage"] [aria-label="Ordner"]')?.textContent.includes("Dokumente"));
  assert.match(host.textContent, /automatisch einsortiert/);
  await settle(() => host.querySelector('[aria-label="Dokumente öffnen"]').dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, detail: 2 })));
  assert.equal(host.querySelector('input[type="file"]').disabled, true);
  await drop(host.querySelector(".member-file-storage__content"));
  assert.equal(host.querySelector(".member-file-storage-upload"), null);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
  assert.equal(calls.some(call => call.route.includes("/folders/")), false);
}));

test("root upload updates another open archive window without sharing credentials or source paths", async () => browser(async ({ host, render, drop, submit, calls }) => {
  await render({}, 2);
  const sections = host.querySelectorAll(".member-file-storage");
  assert.equal(sections.length, 2);
  await drop(sections[0].querySelector(".member-file-storage__content")); await submit(sections[0]);
  assert.ok(sections[0].querySelector('[aria-label="Dokumente öffnen"]'));
  assert.ok(sections[1].querySelector('[aria-label="Dokumente öffnen"]'));
  assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
}));

test("a delayed old root read consumes queued cross-window invalidations once and then shows the new category", async () => browser(async ({ window, host, render, drop, submit, settle, calls, setRootRead }) => {
  let reads = 0, releaseOld;
  setRootRead(async value => {
    reads++;
    if (reads === 2) return new Promise(resolve => { releaseOld = () => resolve(value); });
    return value;
  });
  await render({}, 2);
  const sections = host.querySelectorAll(".member-file-storage");
  assert.match(sections[1].textContent, /Dateiablage wird geladen/);
  await drop(sections[0].querySelector(".member-file-storage__content")); await submit(sections[0]);
  assert.ok(sections[0].querySelector('[aria-label="Dokumente öffnen"]'));
  assert.equal(sections[1].querySelector('[aria-label="Dokumente öffnen"]'), null);
  assert.equal(reads, 3, "a loading window defers the refresh until its old read finishes");
  await settle(() => {
    window.dispatchEvent(new window.CustomEvent("bonni:document-archive-changed", { detail: { ownerKey: "member-a", source: {} } }));
    releaseOld();
  });
  assert.ok(sections[1].querySelector('[aria-label="Dokumente öffnen"]'), "the old empty result is followed by a fresh index read");
  assert.equal(reads, 5, "the already loaded first window refreshes once and the delayed second window consumes its coalesced queue once");
  const completedReads = reads;
  await settle(); await settle();
  assert.equal(reads, completedReads, "consuming queued invalidations must not start a reload loop");
  assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
}));

test("queued invalidations and delayed reads from the old owner cannot refresh the next owner's archive", async () => browser(async ({ host, render, drop, submit, settle, calls, setRootRead }) => {
  let reads = 0, releaseOld;
  setRootRead(async (value, options) => {
    if (options.token === "owner-a" && ++reads === 2) return new Promise(resolve => { releaseOld = () => resolve(value); });
    return value;
  });
  await render({}, 2);
  const first = host.querySelector(".member-file-storage");
  await drop(first.querySelector(".member-file-storage__content")); await submit(first);
  await render({ token: "owner-b", ownerKey: "member-b" }, 2);
  const ownerBReads = () => calls.filter(call => call.route === base + "?path=" && call.options.token === "owner-b").length;
  assert.equal(ownerBReads(), 2);
  await settle(() => releaseOld()); await settle();
  assert.equal(ownerBReads(), 2, "an old queued notification must not issue an extra request with the new owner's credentials");
  assert.equal(host.querySelectorAll('[aria-label="Dateien zur Dokumentenablage hinzufügen"]').length, 2);
  assert.equal(host.querySelector('[aria-label="Dokumente öffnen"]'), null);
}));

test("an owner change aborts an in-flight root upload and suppresses its late result and notice", async () => browser(async ({ host, render, drop, submit, settle, calls, setUpload }) => {
  let resolve;
  setUpload(() => new Promise(done => { resolve = done; }));
  await render(); await drop(host.querySelector(".member-file-storage__content")); await submit(host);
  const signal = calls.find(call => call.options.method === "POST").options.signal;
  await render({ token: "owner-b", ownerKey: "member-b" });
  assert.equal(signal.aborted, true);
  await settle(() => resolve(reply));
  assert.ok(host.querySelector('[aria-label="Dateien zur Dokumentenablage hinzufügen"]'));
  assert.equal(host.textContent.includes("automatisch einsortiert"), false);
  assert.equal(host.querySelector('[aria-label="Dokumente öffnen"]'), null);
}));

test("pending file selection is restored after reopening and waits for explicit Fortsetzen", async () => browser(async ({ host, render, drop, submit, calls, queueRows }) => {
  await render(); await drop(host.querySelector(".member-file-storage__content"));
  assert.equal(queueRows.get("member-a").size, 1);
  assert.match(host.textContent, /Dateiauswahl auf diesem Gerät gespeichert/);
  await render({}, 0); await render();
  assert.ok(host.querySelector('form[aria-label="Upload-Warteschlange"]'));
  assert.match(host.textContent, /Upload-Warteschlange wiederhergestellt/);
  assert.match(host.textContent, /Bericht.pdf/);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 0);
  assert.equal(calls.some(call => call.route.includes("/uploads/")), false);
  assert.ok([...host.querySelectorAll('button[type="submit"]')].some(button => button.textContent === "Fortsetzen"));
  await submit(host);
  assert.equal(queueRows.get("member-a").size, 0);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
}));

test("a committed upload with a lost response is checked after reopening and never sent twice", async () => browser(async ({ window, host, render, drop, submit, calls, queueRows, markReceipt, setUpload }) => {
  await render();
  await drop(host.querySelector(".member-file-storage__content"), [new window.File(["A"], "a.pdf"), new window.File(["B"], "b.pdf")]);
  setUpload(async (_route, options) => { markReceipt(options); throw new Error("Synthetic lost response"); });
  await submit(host);
  assert.equal(queueRows.get("member-a").size, 2, "unconfirmed work survives the network failure");
  await render({}, 0); await render();
  assert.ok(host.querySelector('[aria-label="Dokumente öffnen"]'), "restored work must also be visible when the archive already has content");
  assert.match(host.textContent, /Upload-Warteschlange wiederhergestellt/);
  setUpload(async () => reply); await submit(host);
  const posts = calls.filter(call => call.options.method === "POST");
  assert.deepEqual(posts.map(call => call.options.body.name), ["a.pdf", "b.pdf"]);
  assert.equal(queueRows.get("member-a").size, 0);
}));

test("confirmed files leave the durable queue before the next file is sent and partial failure keeps the remainder", async () => browser(async ({ window, host, render, drop, submit, calls, queueRows, setUpload }) => {
  await render();
  await drop(host.querySelector(".member-file-storage__content"), [new window.File(["A"], "a.pdf"), new window.File(["B"], "b.pdf")]);
  setUpload(async (_route, options) => {
    if (options.body.name === "b.pdf") {
      assert.deepEqual([...queueRows.get("member-a").values()].map(entry => entry.file.name), ["b.pdf"]);
      throw new Error("Synthetic offline");
    }
    return reply;
  });
  await submit(host);
  assert.deepEqual([...queueRows.get("member-a").values()].map(entry => entry.file.name), ["b.pdf"]);
  await render({}, 0); await render();
  assert.equal(host.querySelector('.member-file-storage-upload input[value="a"]'), null);
  assert.match(host.querySelector(".member-file-storage-upload").textContent, /b.pdf/);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 2);
}));

test("discarding restored jobs removes their local copies without sending an upload", async () => browser(async ({ host, render, drop, click, calls, queueRows }) => {
  await render(); await drop(host.querySelector(".member-file-storage__content"));
  await render({}, 0); await render();
  await click([...host.querySelectorAll("button")].find(button => button.textContent === "Verwerfen"));
  assert.equal(queueRows.get("member-a").size, 0);
  await render({}, 0); await render();
  assert.equal(host.querySelector(".member-file-storage-upload"), null);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 0);
}));

test("unavailable local storage shows a session-only fallback while direct uploads remain usable", async () => browser(async ({ host, render, drop, submit, calls, setQueueFailure }) => {
  setQueueFailure(true);
  await render(); await drop(host.querySelector(".member-file-storage__content"));
  assert.match(host.textContent, /Lass diese Seite bis zum Ende des Uploads geöffnet/);
  assert.equal(host.textContent.includes("Dateiauswahl auf diesem Gerät gespeichert"), false);
  await submit(host);
  assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
  assert.ok(host.querySelector('[aria-label="Dokumente öffnen"]'));
}));

test("a delayed restoration cannot overwrite newly selected files or expose the previous owner's selection", async () => browser(async ({ window, host, render, drop, settle, queueRows, setQueueRead }) => {
  const old = { id: "6057cc2e-a17b-4858-8ee8-abf826eeb26f", file: new window.File(["old"], "old.pdf"), displayName: "old" };
  queueRows.set("member-a", new Map([[old.id, old]]));
  let release;
  setQueueRead((entries, owner) => owner === "member-a" ? new Promise(resolve => { release = () => resolve(entries); }) : entries);
  await render(); await drop(host.querySelector(".member-file-storage__content"), [new window.File(["new"], "new.pdf")]);
  await settle(() => release());
  assert.deepEqual([...host.querySelectorAll(".member-file-storage-upload__item strong")].map(node => node.textContent).sort(), ["new.pdf", "old.pdf"]);
  await render({ token: "owner-b", ownerKey: "member-b" });
  assert.equal(host.querySelector(".member-file-storage-upload"), null);
  assert.equal(host.textContent.includes("old.pdf"), false);
}));
