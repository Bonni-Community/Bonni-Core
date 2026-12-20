import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { build } from "esbuild";
import { Window } from "happy-dom";
import {
  DEFAULT_DESKTOP_PREFERENCES, desktopPreferencesKey, normalizeDesktopPreferences,
  readDesktopPreferences, saveDesktopPreferences,
} from "../src/system/desktop/views/desktop/desktopPreferences.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const memoryStorage = () => {
  const contents = new Map();
  return { contents, getItem: key => contents.get(key) ?? null, setItem: (key, value) => contents.set(key, value) };
};

test("existing desktop settings acquire tiles while a saved view survives reopening only in its account", () => {
  const storage = memoryStorage(), scope = "view-owner";
  storage.setItem(desktopPreferencesKey(scope), JSON.stringify({ version: 1, preferences: { showFolderTree: false, pathSeparator: "\\" } }));
  const previous = readDesktopPreferences(scope, storage).preferences;
  assert.equal(previous.viewMode, "tiles");
  assert.equal(previous.showFolderTree, false);
  saveDesktopPreferences(scope, { ...previous, viewMode: "details" }, storage);
  assert.equal(readDesktopPreferences(scope, storage).preferences.viewMode, "details");
  assert.equal(readDesktopPreferences("other-view-owner", storage).preferences.viewMode, "tiles");
  saveDesktopPreferences(scope, { ...previous, viewMode: "unrecognized-old-value" }, storage);
  assert.equal(readDesktopPreferences(scope, storage).preferences.viewMode, "tiles");
  assert.equal(readDesktopPreferences(scope, storage).preferences.pathSeparator, "\\");
});

test("desktop preference persistence separates account and organization and stores only display choices", () => {
  const storage = memoryStorage();
  const owner = JSON.stringify(["https://core.example", "club-a", "member-a"]);
  const next = { ...DEFAULT_DESKTOP_PREFERENCES, folderMode: "new", openMode: "single", pathSeparator: "\\", locale: "en-GB",
    token: "never-store-this-fixture", filePath: "/never-store-this-fixture" };
  const saved = saveDesktopPreferences(owner, next, storage);
  assert.equal(saved.persistent, true);
  assert.equal(readDesktopPreferences(owner, storage).preferences.pathSeparator, "\\");
  assert.equal(readDesktopPreferences(owner, storage).preferences.locale, "en-GB");
  assert.deepEqual(readDesktopPreferences(JSON.stringify(["https://core.example", "club-b", "member-a"]), storage).preferences, DEFAULT_DESKTOP_PREFERENCES);
  assert.deepEqual(readDesktopPreferences(JSON.stringify(["https://core.example", "club-a", "member-b"]), storage).preferences, DEFAULT_DESKTOP_PREFERENCES);
  const raw = storage.contents.get(desktopPreferencesKey(owner));
  assert.ok(!raw.includes("never-store"));
  saved.preferences.pathSeparator = "/";
  assert.equal(readDesktopPreferences(owner, storage).preferences.pathSeparator, "\\");
});

test("invalid, oversized or unavailable browser storage has a bounded owner-specific fallback", () => {
  const storage = memoryStorage(), scope = "fallback-owner-a";
  storage.setItem(desktopPreferencesKey(scope), "not-json");
  assert.equal(readDesktopPreferences(scope, storage).persistent, false);
  assert.deepEqual(readDesktopPreferences(scope, storage).preferences, DEFAULT_DESKTOP_PREFERENCES);
  storage.setItem(desktopPreferencesKey(scope), "x".repeat(20000));
  assert.equal(readDesktopPreferences(scope, storage).persistent, false);
  const blocked = { getItem() { throw new Error("Unavailable"); }, setItem() { throw new Error("Unavailable"); } };
  assert.equal(saveDesktopPreferences(scope, { ...DEFAULT_DESKTOP_PREFERENCES, taskbarHeight: 32 }, blocked).persistent, false);
  assert.equal(readDesktopPreferences(scope, blocked).preferences.taskbarHeight, 32);
  assert.equal(readDesktopPreferences("fallback-owner-b", blocked).preferences.taskbarHeight, 36);
  assert.equal(desktopPreferencesKey(""), null);
  assert.equal(desktopPreferencesKey("x".repeat(2001)), null);
});

test("unsupported values cannot create arbitrary CSS dimensions, locales or path separators", () => {
  assert.deepEqual(normalizeDesktopPreferences({ folderMode: "everywhere", openMode: 1, pathSeparator: "../../",
    showFolderTree: "false", iconSize: "9999px", taskbarHeight: -1, taskbarLabels: "false", locale: "unsupported" }), DEFAULT_DESKTOP_PREFERENCES);
  const normalized = normalizeDesktopPreferences(JSON.parse('{"__proto__":{"polluted":true},"folderMode":"new"}'));
  assert.equal(normalized.folderMode, "new"); assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(normalizeDesktopPreferences([]), DEFAULT_DESKTOP_PREFERENCES);
});

async function browser(work) {
  const window = new Window({ url: "https://bonni.example/dashboard" });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 6)) Object.defineProperty(globalThis, key, {
    value: key === "window" ? window : window[key], configurable: true,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  const temporary = await mkdtemp(path.join(root, "node_modules/.desktop-preferences-"));
  const output = path.join(temporary, "panels.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/views/desktop/DesktopSettingsPanels.jsx")],
    outfile: output, bundle: true, format: "esm", platform: "node", jsx: "automatic",
    external: ["react", "react-dom"], loader: { ".css": "empty" } });
  const panels = await import(pathToFileURL(output).href);
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const render = element => act(async () => { mount.render(element); await Promise.resolve(); });
  const click = node => act(async () => { node.click(); await Promise.resolve(); });
  const button = text => [...host.querySelectorAll("button")].find(node => node.textContent === text);
  const choice = text => [...host.querySelectorAll("label")].find(node => node.textContent === text)?.querySelector("input");
  try { return await work({ window, host, React, act, panels, render, click, button, choice }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(temporary, { recursive: true, force: true });
    for (const key of names) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
}

test("folder options preserve the requested two tabs, exact two radio choices per section and all three icons", async () => browser(async ({ host, React, panels, render, click, button, choice }) => {
  await render(React.createElement(panels.DesktopFolderOptions, { value: DEFAULT_DESKTOP_PREFERENCES, onApply() {}, onClose() {} }));
  assert.deepEqual([...host.querySelectorAll('[role="tab"]')].map(node => node.textContent), ["Allgemein", "Ansicht"]);
  assert.equal(host.querySelectorAll("fieldset").length, 3);
  assert.equal(host.querySelectorAll("fieldset .desktop-preferences-group__icon").length, 3);
  assert.equal(host.querySelectorAll('input[type="radio"]').length, 6);
  assert.equal(choice("Öffnen durch Doppelklick").checked, true);
  assert.equal(choice("Backslash (\\)").value, "\\");
  assert.ok(!/Standardwert|Favoriten anzeigen|automatisch erweitern|unterstreichen/.test(host.textContent));
  await click(button("Ansicht"));
  assert.equal(choice("Ordnerbereich anzeigen").checked, true);
  assert.ok(choice("Kleine Symbole"));
}));

test("Cancel discards edits while Apply commits exact backslash and folder opening preferences without closing", async () => browser(async ({ React, panels, render, click, button, choice }) => {
  const applied = []; let closed = 0;
  await render(React.createElement(panels.DesktopFolderOptions, { value: DEFAULT_DESKTOP_PREFERENCES,
    onApply: next => applied.push(next), onClose: () => closed++ }));
  assert.equal(button("Übernehmen").disabled, true);
  await click(choice("Jeden Ordner in einem eigenen Fenster öffnen"));
  await click(choice("Öffnen durch Einfachklick"));
  await click(choice("Backslash (\\)"));
  await click(button("Abbrechen"));
  assert.equal(applied.length, 0); assert.equal(closed, 1);
  assert.equal(choice("Öffnen durch Doppelklick").checked, true);
  assert.equal(choice("Jeden Ordner im selben Fenster öffnen").checked, true);
  assert.equal(choice("Slash (/)").checked, true);
  assert.equal(button("Übernehmen").disabled, true);
  await click(choice("Jeden Ordner in einem eigenen Fenster öffnen"));
  await click(choice("Öffnen durch Einfachklick"));
  await click(choice("Backslash (\\)"));
  await click(button("Übernehmen"));
  assert.equal(applied.length, 1);
  assert.equal(applied[0].folderMode, "new"); assert.equal(applied[0].openMode, "single");
  assert.equal(applied[0].pathSeparator, "\\"); assert.equal(applied[0].pathSeparator.length, 1);
  assert.equal(closed, 1); assert.equal(button("Übernehmen").disabled, true);
  await click(button("OK")); assert.equal(applied.length, 1); assert.equal(closed, 2);
}));

test("failed preference application retains the draft and keeps the window open", async () => browser(async ({ host, React, panels, render, click, button, choice }) => {
  let closed = 0;
  await render(React.createElement(panels.DesktopFolderOptions, { value: DEFAULT_DESKTOP_PREFERENCES,
    onApply: () => false, onClose: () => closed++ }));
  await click(choice("Öffnen durch Einfachklick"));
  await click(button("OK"));
  assert.equal(closed, 0); assert.equal(choice("Öffnen durch Einfachklick").checked, true);
  assert.ok(host.querySelector('[role="alert"]')); assert.equal(button("Übernehmen").disabled, false);
}));

test("desktop settings hub routes its four entries and profile artwork contains a single person", async () => browser(async ({ host, React, panels, render, click }) => {
  const opened = [];
  await render(React.createElement(panels.DesktopSettingsHub, { onOpenSection: key => opened.push(key) }));
  const buttons = [...host.querySelectorAll("button")];
  assert.deepEqual(buttons.map(node => node.textContent), ["Profil", "Darstellung", "Sprachoption", "Verbindungen"]);
  assert.equal(buttons[0].querySelectorAll("circle").length, 1);
  for (const node of buttons) await click(node);
  assert.deepEqual(opened, ["profile", "display", "language", "connections"]);
}));

test("display choices apply actual compact taskbar height and task labels", async () => browser(async ({ host, window, React, act, panels, render, click, button, choice }) => {
  const applied = [];
  await render(React.createElement(panels.DesktopDisplaySettings, { value: DEFAULT_DESKTOP_PREFERENCES, onApply: next => applied.push(next) }));
  await act(async () => {
    const select = host.querySelector("select"); select.value = "32"; select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await click(choice("Beschriftungen in der Taskleiste anzeigen"));
  await click(button("Übernehmen"));
  assert.equal(applied[0].taskbarHeight, 32); assert.equal(applied[0].taskbarLabels, false);
}));

test("regional preference updates real date and number previews and is applied as an allowed locale", async () => browser(async ({ host, React, panels, render, click, button, choice }) => {
  const applied = [];
  await render(React.createElement(panels.DesktopLanguageSettings, { value: DEFAULT_DESKTOP_PREFERENCES, onApply: next => applied.push(next) }));
  assert.match(host.textContent, /1\.234,50/);
  await click(choice("Englisch (Großbritannien)"));
  assert.match(host.textContent, /January/); assert.match(host.textContent, /1,234\.50/);
  await click(button("Übernehmen"));
  assert.equal(applied[0].locale, "en-GB");
}));
