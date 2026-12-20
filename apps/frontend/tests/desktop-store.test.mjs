import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDesktopProgramsApi, desktopProgramError, fetchDesktopPrograms,
  normalizeDesktopProgramsOverview, openDesktopArchiveTools, startDesktopProgram } from "../src/system/desktop/views/desktop/desktopProgramsApi.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const card = (extra = {}) => ({ id: "notes", name: "Notizen", description: "Persönliche Notizen", version: "2.0",
  installed: false, verified: true, ...extra });
const overview = (catalog = [card()], extra = {}) => ({ catalog, runtime: { ready: true, gatewayReady: true }, ...extra });
const updateOverview = extra => overview([card({ installed: true, installedVersion: "1.0", updateAvailable: true, canUpdate: true, ...extra })],
  { capabilities: { updatePrograms: true } });
const session = extra => ({ id: "session-1", programId: "notes", status: "running", viewerReady: true, ...extra });
const clone = value => structuredClone(value);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const button = (host, text) => [...host.querySelectorAll("button")].find(node => node.textContent === text);

function recordingRequest(handler) {
  const calls = [];
  return { calls, request: async (route, options) => { calls.push({ route, options }); return handler(route, options); } };
}

test("program lists contain only actual assignments and old add-ons never imply update availability", async () => {
  const fixture = overview([card(), card({ id: "mail", name: "Mail", installed: true })]);
  const { request } = recordingRequest(() => clone(fixture));
  assert.deepEqual((await fetchDesktopPrograms("owner-a", { request })).map(item => item.id), ["mail"]);
  const normalized = normalizeDesktopProgramsOverview(fixture);
  assert.equal(normalized.updatesSupported, false);
  assert.ok(normalized.catalog.every(item => !item.canUpdate && !item.updateAvailable && item.installedVersion === null));
});

test("native 7-Zip checks the personal installed assignment and never enters the remote-viewer start path", async () => {
  const native = card({ id: "sevenzip", name: "7-Zip", kind: "archive-tool", installed: true, runtimeReady: true });
  const payload = overview([native], { runtime: { ready: false, gatewayReady: false } });
  const { calls, request } = recordingRequest(() => clone(payload));
  const program = await openDesktopArchiveTools("owner-a", { request });
  assert.equal(program.id, "sevenzip"); assert.equal(program.runtimeReady, true);
  await assert.rejects(startDesktopProgram("owner-a", "sevenzip", { request }), { code: "PROGRAM_NATIVE_TOOL" });
  assert.ok(calls.every(call => call.route.endsWith("/overview") && call.options.method === "GET"));
  for (const extra of [{ installed: false }, { verified: false }, { runtimeReady: false }]) {
    await assert.rejects(openDesktopArchiveTools("owner-a", { request: async () => overview([{ ...native, ...extra }]) }), { code: "PROGRAM_NOT_AVAILABLE" });
  }
  assert.throws(() => normalizeDesktopProgramsOverview(overview([card({ id: "arbitrary", kind: "archive-tool" })])), { code: "PROGRAM_STATUS_INVALID" });
});

test("incomplete, duplicate or contradictory assignment and update payloads are rejected", () => {
  for (const payload of [null, {}, overview([card({ installed: undefined })]), overview([card(), card()]),
    overview([card({ id: "../admin" })]), overview([card({ session: session({ programId: "other" }) })]),
    overview([card({ installed: true })], { capabilities: { updatePrograms: true } }),
    overview([card({ installed: true, installedVersion: "1.0", updateAvailable: true })], { capabilities: { updatePrograms: true } })]) {
    assert.throws(() => normalizeDesktopProgramsOverview(payload), { code: "PROGRAM_STATUS_INVALID" });
  }
  assert.equal(normalizeDesktopProgramsOverview(updateOverview({ session: session() })).catalog[0].canUpdate, false);
});

test("missing authentication, invalid identifiers and aborted requests never reach the API", async () => {
  const { calls, request } = recordingRequest(() => ({ ok: true }));
  await assert.rejects(createDesktopProgramsApi("", { request }).install("notes"), { code: "UNAUTHENTICATED" });
  assert.throws(() => createDesktopProgramsApi("owner-a", { request }).install("../notes"), { code: "PROGRAM_ID_INVALID" });
  const signal = AbortSignal.abort(new DOMException("Abgebrochen", "AbortError"));
  await assert.rejects(createDesktopProgramsApi("owner-a", { request }).overview({ signal }), { name: "AbortError" });
  assert.equal(calls.length, 0);
});

test("all program mutations use fixed Core routes with per-request idempotency and no emergency replay", async () => {
  const { calls, request } = recordingRequest(() => ({ ok: true }));
  const api = createDesktopProgramsApi("owner-secret", { request });
  await api.install("notes"); await api.remove("notes"); await api.start("notes"); await api.stop("session-1");
  assert.deepEqual(calls.map(item => item.route), ["/api/addons/docker/programs/notes/install",
    "/api/addons/docker/programs/notes/uninstall", "/api/addons/docker/programs/notes/start", "/api/addons/docker/sessions/session-1/stop"]);
  const keys = new Set();
  for (const { options } of calls) {
    assert.equal(options.token, "owner-secret"); assert.equal(options.method, "POST");
    assert.equal(options.allowFailover, false); assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store"); assert.ok(options.signal instanceof AbortSignal);
    assert.match(options.headers["Idempotency-Key"], /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
    assert.ok(!JSON.stringify(options.body).includes("owner-secret")); keys.add(options.headers["Idempotency-Key"]);
  }
  assert.equal(keys.size, 4); assert.deepEqual(calls[1].options.body, { keepProfile: true });
  const incomplete = createDesktopProgramsApi("owner-a", { request: async () => ({}) });
  await assert.rejects(incomplete.install("notes"), { code: "PROGRAM_STATUS_INVALID" });
});

test("software updates require explicit backend support, a verified assignment and a stopped session", async () => {
  for (const payload of [overview([card({ installed: true })]), updateOverview({ verified: false }), updateOverview({ session: session() }),
    updateOverview({ session: session({ status: "error", active: true, viewerReady: false }) }),
    updateOverview({ session: session({ status: "error", viewerReady: false }) }),
    updateOverview({ canUpdate: false, updateBlockReason: "Bitte erst das Programm beenden." })]) {
    const { calls, request } = recordingRequest(() => clone(payload));
    await assert.rejects(createDesktopProgramsApi("owner-a", { request }).update("notes"));
    assert.equal(calls.length, 1); assert.equal(calls[0].options.method, "GET");
  }
  const { calls, request } = recordingRequest(route => route.endsWith("/overview") ? updateOverview() : { ok: true });
  const { update } = createDesktopProgramsApi("owner-a", { request });
  await update("notes");
  assert.equal(calls[1].route, "/api/addons/docker/programs/notes/update");
  assert.equal(calls[1].options.method, "POST"); assert.equal(calls[1].options.allowFailover, false);
});

test("active error sessions and legacy unknown errors never imply a stopped assignment or allow another start", async () => {
  for (const [extra, expected] of [[{ active: true }, "PROGRAM_ACTIVE_SESSION"], [{}, "PROGRAM_SESSION_UNKNOWN"]]) {
    const payload = overview([card({ installed: true, session: session({ status: "error", viewerReady: false, ...extra }) })]);
    const normalized = normalizeDesktopProgramsOverview(payload).catalog[0].session;
    assert.equal(normalized.active, extra.active ?? null);
    const { calls, request } = recordingRequest(() => clone(payload));
    await assert.rejects(startDesktopProgram("owner-a", "notes", { request }), { code: expected });
    assert.equal(calls.length, 1);
  }
  const stopped = normalizeDesktopProgramsOverview(overview([card({ session: session({ status: "stopped", viewerReady: false }) })]));
  assert.equal(stopped.catalog[0].session.active, false);
});

test("only the exact Core bootstrap URL for the requested session can open a program", async () => {
  for (const url of ["https://outside.example/", "//outside.example/", "/api/addons/docker/viewer/another-session",
    "/api/addons/docker/viewer/session-1?token=secret", "/api/addons/docker/viewer/session-1#x", "/apps/docker/viewer/session-1"]) {
    const api = createDesktopProgramsApi("owner-a", { request: async () => ({ url }) });
    await assert.rejects(api.viewer("session-1"), { code: "PROGRAM_VIEWER_INVALID" });
  }
  const api = createDesktopProgramsApi("owner-a", { request: async () => ({ url: "/api/addons/docker/viewer/session-1" }) });
  assert.equal(await api.viewer("session-1"), "/api/addons/docker/viewer/session-1");
});

test("starting a real installed program reuses a ready session and validates newly started sessions", async () => {
  const ready = recordingRequest(route => route.endsWith("/overview") ? overview([card({ installed: true, session: session() })])
    : { url: "/api/addons/docker/viewer/session-1" });
  assert.equal(await startDesktopProgram("owner-a", "notes", { request: ready.request }), "/api/addons/docker/viewer/session-1");
  assert.ok(ready.calls.every(item => item.options.method === "GET"));
  const started = recordingRequest(route => route.endsWith("/overview") ? overview([card({ installed: true })])
    : route.endsWith("/start") ? { ok: true, session: session() } : { url: "/api/addons/docker/viewer/session-1" });
  await startDesktopProgram("owner-a", "notes", { request: started.request });
  assert.equal(started.calls[1].route, "/api/addons/docker/programs/notes/start");
  for (const fixture of [overview([card()]), overview([card({ installed: true, verified: false })]),
    overview([card({ installed: true })], { runtime: { ready: false } })]) {
    const { calls, request } = recordingRequest(() => fixture);
    await assert.rejects(startDesktopProgram("owner-a", "notes", { request }), { code: "PROGRAM_NOT_AVAILABLE" });
    assert.equal(calls.length, 1);
  }
  const wrong = recordingRequest(route => route.endsWith("/overview") ? overview([card({ installed: true })])
    : { ok: true, session: session({ programId: "mail" }) });
  await assert.rejects(startDesktopProgram("owner-a", "notes", { request: wrong.request }), { code: "PROGRAM_VIEWER_INVALID" });
  assert.equal(wrong.calls.length, 2);
  const outdated = recordingRequest(() => updateOverview());
  await assert.rejects(startDesktopProgram("owner-a", "notes", { request: outdated.request }), { code: "PROGRAM_UPDATE_REQUIRED" });
  assert.equal(outdated.calls.length, 1);
});

test("cancellation reaches the current request once and public errors do not expose raw backend details", async () => {
  const controller = new AbortController(); let calls = 0;
  const api = createDesktopProgramsApi("owner-a", { request: async (_route, { signal }) => {
    calls++; return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  const pending = api.install("notes", { signal: controller.signal });
  controller.abort(new DOMException("Abgebrochen", "AbortError"));
  await assert.rejects(pending, { name: "AbortError" }); assert.equal(calls, 1);
  assert.equal(desktopProgramError({ status: 401 }), "Bitte melde dich erneut an.");
  assert.equal(desktopProgramError({ name: "AbortError" }), "");
  assert.ok(!desktopProgramError(new Error("/secret/docker.sock token=abc")).includes("secret"));
});

async function browser(work) {
  const window = new Window({ url: "https://core.example/dashboard", settings: { disableIframePageLoading: true } });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT", "__desktopStoreRequest"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 6)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const temp = await mkdtemp(path.join(root, "node_modules/.desktop-store-"));
  const output = path.join(temp, "view.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/views/desktop/DesktopStorePanel.jsx")], outfile: output,
    bundle: true, format: "esm", platform: "node", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "store-api-fixture", setup(plugin) {
      plugin.onResolve({ filter: /apiClient\.js$/ }, () => ({ path: "api", namespace: "fixture" }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const apiRequest=(...args)=>globalThis.__desktopStoreRequest(...args);", loader: "js" }));
    } }] });
  const Panel = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const render = props => act(async () => { mount.render(React.createElement(Panel, props)); await flush(); });
  const click = node => act(async () => { assert.ok(node); node.click(); await flush(); });
  try { return await work({ window, host, React, act, render, click, flush, unmount: () => act(() => mount.unmount()) }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(temp, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("optional 7-Zip installs for the member and opens natively without a VNC gateway", async () => browser(async ({ host, render, click }) => {
  let installed = false, opened = 0; const calls = [];
  globalThis.__desktopStoreRequest = async (route, options) => {
    calls.push({ route, options });
    if (route.endsWith("/overview")) return overview([card({ id: "sevenzip", name: "7-Zip", kind: "archive-tool", installed, runtimeReady: true })], { runtime: { ready: false, gatewayReady: false } });
    if (route.endsWith("/install")) { installed = true; return { ok: true }; }
    assert.fail("native archive tool must not request a remote viewer: " + route);
  };
  await render({ token: "owner-a", onOpenArchiveTools(program) { assert.equal(program.id, "sevenzip"); opened++; } });
  assert.equal(button(host, "Für mich installieren").disabled, false);
  assert.equal(calls.some(call => call.options.method === "POST"), false);
  await click(button(host, "Für mich installieren"));
  assert.equal(calls.filter(call => call.route.endsWith("/install")).length, 1);
  assert.equal(button(host, "Öffnen").disabled, false);
  await click(button(host, "Öffnen"));
  assert.equal(opened, 1);
  assert.equal(calls.some(call => /\/(?:start|viewer)$/u.test(call.route)), false);
}));

test("the real Store renders catalog data, installs once on repeated clicks and refreshes the installed menu", async () => browser(async ({ host, act, render, flush }) => {
  let installed = false, changes = 0; const installing = deferred(); const calls = [];
  globalThis.__desktopStoreRequest = async (route, options) => {
    calls.push({ route, options });
    if (route.endsWith("/overview")) return overview([card({ installed })]);
    await installing.promise; installed = true; return { ok: true };
  };
  await render({ token: "owner-a", onOpenProgram() {}, onInstalledProgramsChange() { changes++; } });
  assert.match(host.textContent, /Notizen/); assert.ok(!host.textContent.includes("Thunderbird"));
  const install = button(host, "Für mich installieren");
  await act(async () => { install.click(); install.click(); await flush(); });
  assert.equal(calls.filter(item => item.options.method === "POST").length, 1);
  assert.equal(button(host, "Wird installiert …").disabled, true);
  await act(async () => { installing.resolve(); await flush(); });
  assert.equal(changes, 1); assert.ok(button(host, "Starten"));
}));

test("update UI is capability aware and only updates a real outdated stopped assignment", async () => browser(async ({ host, render, click }) => {
  let payload = overview([card({ installed: true })]); const calls = [];
  globalThis.__desktopStoreRequest = async (route, options) => { calls.push({ route, options }); return route.endsWith("/overview") ? clone(payload) : { ok: true }; };
  await render({ token: "owner-a", initialView: "updates" });
  assert.match(host.textContent, /noch nicht verfügbar/); assert.ok(!host.textContent.includes("Deine Programme sind aktuell"));
  payload = updateOverview(); await click(button(host, "Nach Aktualisierungen suchen"));
  assert.match(host.textContent, /Installiert: 1.0/); await click(button(host, "Software aktualisieren"));
  assert.equal(calls.filter(item => item.route.endsWith("/update")).length, 1);
  assert.match(host.textContent, /wurde aktualisiert/);
}));

test("the Store can stop a still-active error session and treats a legacy error status as unknown", async () => browser(async ({ host, render, click }) => {
  let payload = updateOverview({ session: session({ status: "error", active: true, viewerReady: false }) }); const calls = [];
  globalThis.__desktopStoreRequest = async (route, options) => { calls.push({ route, options }); return route.endsWith("/overview") ? clone(payload) : { ok: true }; };
  await render({ token: "owner-a", initialView: "updates" });
  assert.match(host.textContent, /Sitzung aktiv/); assert.equal(button(host, "Software aktualisieren").disabled, true);
  await click(button(host, "Beenden"));
  await click(button(host.querySelector('[role="alertdialog"]'), "Programm beenden"));
  assert.equal(calls.filter(item => item.route === "/api/addons/docker/sessions/session-1/stop").length, 1);
  payload = overview([card({ installed: true, session: session({ status: "error", viewerReady: false }) })]);
  await render({ token: "owner-b", onOpenProgram() {}, initialView: "installed" });
  assert.match(host.textContent, /Sitzungsstatus unklar/); assert.equal(button(host, "Starten").disabled, true);
  assert.equal(button(host, "Entfernen"), undefined); assert.ok(button(host, "Beenden"));
  await click(button(host, "Beenden"));
  payload = overview([card({ installed: true, session: session({ status: "stopped", viewerReady: false }) })]);
  await click(button(host.querySelector('[role="alertdialog"]'), "Programm beenden"));
  assert.equal(calls.filter(item => item.options.token === "owner-b" && item.route.endsWith("/stop")).length, 1);
  assert.equal(calls.filter(item => item.options.token === "owner-b" && item.route.endsWith("/start")).length, 0);
  assert.equal(button(host, "Starten").disabled, false);
}));

test("open uses the verified bootstrap and real title while remove confirmation traps focus and preserves profiles", async () => browser(async ({ window, host, act, render, click }) => {
  let opened; const calls = [];
  globalThis.__desktopStoreRequest = async (route, options) => {
    calls.push({ route, options });
    if (route.endsWith("/overview")) return overview([card({ installed: true })]);
    if (route.endsWith("/start")) return { ok: true, session: session() };
    if (route.endsWith("/viewer")) return { url: "/api/addons/docker/viewer/session-1" };
    return { ok: true };
  };
  await render({ token: "owner-a", onOpenProgram: (...args) => { opened = args; } });
  await click(button(host, "Starten"));
  assert.deepEqual(opened, ["/api/addons/docker/viewer/session-1", { id: "notes", title: "Notizen" }]);
  const remove = button(host, "Entfernen"); remove.focus(); await click(remove);
  const dialog = host.querySelector('[role="alertdialog"]'); assert.ok(dialog);
  const cancel = button(dialog, "Abbrechen"), confirm = button(dialog, "Programm entfernen");
  assert.equal(document.activeElement, cancel);
  await act(() => cancel.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })));
  assert.equal(document.activeElement, confirm);
  await act(() => confirm.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
  assert.equal(document.activeElement, cancel);
  await click(cancel); assert.equal(document.activeElement, remove);
  assert.equal(calls.filter(item => item.route.endsWith("/uninstall")).length, 0);
  await click(remove); await click(button(host.querySelector('[role="alertdialog"]'), "Programm entfernen"));
  assert.deepEqual(calls.find(item => item.route.endsWith("/uninstall")).options.body, { keepProfile: true });
}));

test("account switches abort stale catalog and mutations without showing another member's data or callbacks", async () => browser(async ({ host, act, render, click, flush, unmount }) => {
  const lateCatalog = deferred(), lateInstall = deferred(); const records = []; let changed = 0;
  globalThis.__desktopStoreRequest = async (route, options) => {
    records.push({ route, options });
    if (options.token === "owner-a") return lateCatalog.promise;
    if (route.endsWith("/install")) return lateInstall.promise;
    return overview([card({ id: "reader", name: "Lesen" })]);
  };
  await render({ token: "owner-a", onInstalledProgramsChange() { changed++; } });
  const oldSignal = records[0].options.signal;
  await render({ token: "owner-b", onInstalledProgramsChange() { changed++; } });
  assert.equal(oldSignal.aborted, true); assert.match(host.textContent, /Lesen/);
  await act(async () => { lateCatalog.resolve(overview([card({ name: "Geheime Notizen" })])); await flush(); });
  assert.ok(!host.textContent.includes("Geheime Notizen"));
  await click(button(host, "Für mich installieren"));
  const mutationSignal = records.find(item => item.route.endsWith("/install")).options.signal;
  await unmount(); assert.equal(mutationSignal.aborted, true);
  await act(async () => { lateInstall.resolve({ ok: true }); await flush(); });
  assert.equal(changed, 0);
}));
