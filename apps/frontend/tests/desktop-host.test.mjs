import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getInitialActiveTarget, isPersonalDesktopTarget } from "../src/system/auth/appShellRouting.js";
import { getLaunchTarget } from "../src/system/auth/accessPolicy.js";
import { desktopApplications, desktopOwnerKey } from "../src/system/desktop/desktopHostModel.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const user = { accountId: "member-a", type: "MEMBER", displayName: "Mario",
  allowedApps: ["app.stueberlapp", "app.kontorapp", "app.missing", "app.disabled"] };
const shell = { identity: { accountId: "member-a", type: "MEMBER", organizationId: "club-a" },
  permissions: { navigation: [{ appRoute: "app.stueberlapp", label: "StüberlApp" },
    { appRoute: "app.kontorapp", label: "KontorApp" }] } };

test("shared desktop bookmarks preserve the existing login/launcher and application start policies", () => {
  assert.equal(getInitialActiveTarget("/dashboard", "home"), "dashboard");
  assert.equal(getInitialActiveTarget("/dashboard/document-archive/", "app.kontorapp"), "document-archive");
  assert.ok(isPersonalDesktopTarget("document-archive"));
  assert.equal(getInitialActiveTarget("/dashboard/document-archive/anything", "home"), "home");
  assert.equal(getInitialActiveTarget("/dashboard/", "app.stueberlapp"), "dashboard");
  assert.equal(getInitialActiveTarget("/my-documents", "app.kontorapp"), "my-documents");
  assert.equal(getInitialActiveTarget("/", "app.kontorapp"), "app.kontorapp");
  assert.equal(getInitialActiveTarget("/members", "app.kontorapp"), "home");
  assert.ok(isPersonalDesktopTarget("dashboard"));
  assert.ok(isPersonalDesktopTarget("my-documents"));
  assert.equal(isPersonalDesktopTarget("app.stueberlapp"), false);
  assert.equal(getLaunchTarget(user, shell), "home");
});

test("program shortcuts use the intersection of real active modules and assigned application access", () => {
  const opened = [];
  const modules = [{ key: "app.stueberlapp", enabled: true }, { key: "app.kontorapp", enabled: true },
    { key: "app.unassigned", enabled: true }, { key: "app.disabled", enabled: false },
    { key: "app.stueberlapp", enabled: true }];
  const programs = desktopApplications(user, shell, modules, id => opened.push(id));
  assert.deepEqual(programs.map(({ id, title }) => [id, title]), [["app.stueberlapp", "StüberlApp"], ["app.kontorapp", "KontorApp"]]);
  programs[1].onOpen();
  assert.deepEqual(opened, ["app.kontorapp"]);
  assert.deepEqual(desktopApplications({ ...user, allowedApps: [] }, {}, modules, () => {}), []);
  assert.deepEqual(desktopApplications(user, shell, [], () => {}), []);
  const targets = [{ id: "stueberl", available: true }, { id: "kontor", available: false }];
  const drops = desktopApplications(user, shell, modules, () => {}, targets);
  assert.equal(drops[0].documentTarget, "stueberl");
  assert.equal(drops[1].documentTarget, undefined);
});

test("personal desktop storage is scoped to account, organization and Core origin rather than application", () => {
  const key = desktopOwnerKey(user, shell, "https://core-a.example");
  assert.equal(key, desktopOwnerKey(user, { ...shell, currentApp: "app.kontorapp" }, "https://core-a.example"));
  assert.notEqual(key, desktopOwnerKey({ ...user, accountId: "member-b" }, shell, "https://core-a.example"));
  assert.notEqual(key, desktopOwnerKey(user, { identity: { organizationId: "club-b" } }, "https://core-a.example"));
  assert.notEqual(key, desktopOwnerKey(user, shell, "https://core-b.example"));
  assert.equal(desktopOwnerKey({}, {}, "https://core-a.example"), "");
});

async function browser(url, work) {
  const window = new Window({ url, settings: { disableIframePageLoading: true } });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT",
    "__desktopSession", "__desktopProps", "__featureProps", "__desktopProviderCalls", "__desktopRegistry"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 6)) Object.defineProperty(globalThis, key, {
    value: key === "window" ? window : window[key], configurable: true,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  const temp = await mkdtemp(path.join(root, "node_modules/.desktop-host-"));
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  async function component(entry, mocks = {}, exportName = "default") {
    const output = path.join(temp, "view.mjs");
    await build({ entryPoints: [path.join(root, "src", entry)], outfile: output, bundle: true,
      format: "esm", platform: "node", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
      plugins: [{ name: "desktop-fixtures", setup(plugin) {
        plugin.onResolve({ filter: /.*/ }, args => {
          const match = Object.keys(mocks).find(key => args.path.endsWith(key));
          return match ? { path: match, namespace: "fixture" } : undefined;
        });
        plugin.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: mocks[args.path], loader: "js" }));
      } }],
    });
    return (await import(pathToFileURL(output).href))[exportName];
  }
  try { return await work({ window, host, React, act, component, render: node => act(async () => { mount.render(node); await Promise.resolve(); }) }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(temp, { recursive: true, force: true });
    for (const key of names) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

const mockBrand = "export function useBranding(){return {branding:{displayName:'Bonni Core',logo:{width:40,height:40}}};}";
const shellMocks = {
  "featureModuleApi.js": "export async function fetchFeatureModule(){return null;}export function featureModuleId(m){return String(m?.key||m?.id||\"\").trim();}export function featureModuleDisplayName(m){const manifest=m?.manifest&&typeof m.manifest===\"object\"?m.manifest:{};return m?.displayName||m?.name||m?.label||manifest.name||manifest.label||featureModuleId(m)||\"Modulpaket\";}export function isFeatureModuleActive(m){return Boolean(m?.enabled);}",
  "useSession.js": "export default function useSession(){return globalThis.__desktopSession;}",
  "LoginView.jsx": "import {createElement as h} from 'react';export default function View(){return h('main',null,'Anmelden');}",
  "BrandContext.jsx": mockBrand,
  "BrandLogo.jsx": "export default function View(){return null;}",
  "BrandSloganBanner.jsx": "export default function View(){return null;}",
  "ControlCenter.jsx": "export default function View(){return null;}",
  "BonniDesktopPage.jsx": "import {createElement as h} from 'react';export default function View(p){globalThis.__desktopProps=p;return h('main',{'data-shared-desktop':true},h('button',{onClick:p.onBack},'Desktop schließen'),h('button',{onClick:p.onOpenMyDocuments},'Meine Dokumente öffnen'));}",
  "FeatureModuleHost.jsx": "import {createElement as h} from 'react';export default function View(p){globalThis.__featureProps=p;return h('main',{'data-app':p.moduleId},h('button',{onClick:p.onOpenDashboard},'Dashboard öffnen'));}",
  "ShellAddonDock.jsx": "export default function View(){return null;}",
  "MySettingsPage.jsx": "export default function View(){return null;}",
  "moduleMediaQueue.ts": "export function setMediaUploadSession(){}",
  "runtimeEndpointRouter.js": "export function getRuntimeEndpointState(){return {mode:'normal'};}export function subscribeRuntimeEndpoint(){return ()=>{};}export function resetRuntimeEndpoint(){}",
};
function session() { return { token: "session-a", user, shell, shellLoading: false, allowedWorkspaces: ["MEMBER"], activeArea: "MEMBER",
  setActiveArea() {}, logout() {}, endRevokedSession() {}, suspendRevokedSession() {}, applyOwnProfile() {} }; }

test("a global Dashboard entry appears in the actual user panel and invokes the supplied host action", async () => browser("https://bonni.example/", async ({ host, React, act, component, render }) => {
  let opened = 0;
  const Panel = await component("system/auth/UserPanel.jsx");
  await render(React.createElement(Panel, { user, shell, onOpenDashboard: () => opened++ }));
  await act(() => host.querySelector(".bonni-user-panel__trigger").click());
  const item = [...host.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === "Dashboard");
  assert.ok(item);
  await act(() => item.click());
  assert.equal(opened, 1);
  assert.equal(host.querySelector('[role="menu"]'), null);
}));

test("the desktop profile menu groups settings and documents above the Portal separator and logs out directly", async () => browser("https://bonni.example/", async ({ host, React, act, component, render }) => {
  const calls = [];
  const Panel = await component("system/auth/UserPanel.jsx");
  await render(React.createElement(Panel, { user, shell, desktopMenu: true,
    onOpenIndex: () => calls.push("portal"), onOpenDashboard: () => calls.push("dashboard"),
    onOpenMySettings: () => calls.push("settings"), onOpenMyDocuments: () => calls.push("documents"), onLogout: () => calls.push("logout") }));
  await act(() => host.querySelector(".bonni-user-panel__trigger").click());
  const items = [...host.querySelectorAll('[role="menuitem"]')];
  assert.deepEqual(items.map(item => item.textContent), ["Einstellungen", "Dokumente", "Portal", "Ausloggen"]);
  assert.equal(items[2].previousElementSibling.getAttribute("role"), "separator");
  await act(() => items[2].click()); assert.deepEqual(calls, ["portal"]);
  await act(() => host.querySelector(".bonni-user-panel__trigger").click());
  await act(() => [...host.querySelectorAll('[role="menuitem"]')].at(-1).click());
  assert.deepEqual(calls, ["portal", "logout"]); assert.equal(host.querySelector('[role="menu"]'), null);
}));

test("the actual Core shell opens one shared desktop from every authorized app and returns to that app", async () => browser("https://bonni.example/", async ({ host, React, act, component, render }) => {
  globalThis.__desktopSession = session();
  const Shell = await component("system/auth/AppShell.jsx", shellMocks);
  await render(React.createElement(Shell));
  assert.equal(host.querySelectorAll("[data-index-slot]").length, 24);
  for (const label of ["StüberlApp", "KontorApp"]) {
    const tile = [...host.querySelectorAll(".bonni-launcher__tile")].find(node => node.getAttribute("aria-label")?.startsWith(`${label} öffnen`));
    assert.ok(tile); await act(() => tile.click());
    const applicationId = globalThis.__featureProps.moduleId;
    assert.ok(typeof globalThis.__featureProps.onOpenDashboard === "function");
    await act(() => globalThis.__featureProps.onOpenMyDocuments("document-archive"));
    assert.equal(window.location.pathname, "/dashboard/document-archive");
    assert.equal(globalThis.__desktopProps.initialOpen, "document-archive");
    await act(() => globalThis.__desktopProps.onBack());
    assert.equal(host.querySelector("[data-app]").getAttribute("data-app"), applicationId);
    await act(() => host.querySelector("[data-app] button").click());
    assert.equal(window.location.pathname, "/dashboard");
    assert.ok(host.querySelector("[data-shared-desktop]"));
    assert.equal(globalThis.__desktopProps.initialOpen, undefined);
    await act(() => [...host.querySelectorAll("button")].find(node => node.textContent === "Meine Dokumente öffnen").click());
    assert.equal(window.location.pathname, "/my-documents");
    assert.equal(globalThis.__desktopProps.initialOpen, "documents");
    await act(() => [...host.querySelectorAll("button")].find(node => node.textContent === "Desktop schließen").click());
    assert.equal(globalThis.__featureProps.moduleId, applicationId);
    await act(() => globalThis.__featureProps.onBack());
    assert.equal(host.querySelectorAll("[data-index-slot]").length, 24);
  }
}));

test("a dashboard deep link remains behind authentication and does not replace ordinary application startup", async () => browser("https://bonni.example/dashboard", async ({ host, React, component, render }) => {
  globalThis.__desktopSession = { ...session(), token: null, user: null, shell: null };
  const Shell = await component("system/auth/AppShell.jsx", shellMocks);
  await render(React.createElement(Shell));
  assert.match(host.textContent, /Anmelden/);
  assert.equal(host.querySelector("[data-shared-desktop]"), null);
  globalThis.__desktopSession = session();
  await render(React.createElement(Shell));
  assert.ok(host.querySelector("[data-shared-desktop]"));
  assert.equal(window.location.pathname, "/dashboard");
}));

test("the actual wrapper cancels stale program registries and separates document providers when accounts change", async () => browser("https://bonni.example/dashboard", async ({ React, act, component, render }) => {
  globalThis.__desktopProviderCalls = [];
  globalThis.__desktopRegistry = new Map();
  const mocks = {
    "MemberDesktopPage.jsx": "export default function View(p){globalThis.__desktopProps=p;return null;}",
    "BrandLogo.jsx": "export default function View(){return null;}",
    "featureModuleApi.js": `export function fetchFeatureModules(token){return new Promise(resolve=>globalThis.__desktopRegistry.set(token,resolve));}
      export function featureModuleDisplayName(m){return m.key;}export function featureModuleId(m){return m.key;}export function isFeatureModuleActive(m){return Boolean(m.enabled);}`,
    "dashboardDocumentsApi.js": `export function createDashboardDocumentIntegration(p){const record={...p,disposed:false};globalThis.__desktopProviderCalls.push(record);return {loadTargets:async()=>({targets:[{id:'stueberl',available:true},{id:'kontor',available:false}]}),dispose(){record.disposed=true;}};}`,
  };
  const View = await component("system/desktop/BonniDesktopPage.jsx", mocks);
  const props = { token: "token-a", user, shell, onOpenTarget() {} };
  await render(React.createElement(View, props));
  const keyA = globalThis.__desktopProps.ownerKey;
  const providerA = globalThis.__desktopProviderCalls.at(-1);
  assert.equal(providerA.stueberlInstalled, false);
  const userB = { ...user, accountId: "member-b", allowedApps: ["app.kontorapp"] };
  const shellB = { ...shell, identity: { ...shell.identity, accountId: "member-b" } };
  await render(React.createElement(View, { ...props, token: "token-b", user: userB, shell: shellB }));
  assert.notEqual(globalThis.__desktopProps.ownerKey, keyA);
  assert.equal(providerA.disposed, true);
  assert.deepEqual(globalThis.__desktopProps.shell.desktopApplications, []);
  await act(async () => {
    globalThis.__desktopRegistry.get("token-b")([{ key: "app.kontorapp", enabled: true }]);
    await Promise.resolve();
  });
  assert.deepEqual(globalThis.__desktopProps.shell.desktopApplications.map(p => p.id), ["app.kontorapp"]);
  await act(async () => {
    globalThis.__desktopRegistry.get("token-a")([{ key: "app.stueberlapp", enabled: true }]);
    await Promise.resolve();
  });
  assert.deepEqual(globalThis.__desktopProps.shell.desktopApplications.map(p => p.id), ["app.kontorapp"]);
  assert.equal(globalThis.__desktopProviderCalls.at(-1).stueberlInstalled, false);
}));

test("opaque app frames advertise desktop navigation without exposing credentials and reject unrelated senders", async () => browser("https://bonni.example/", async ({ window, host, React, act, component, render }) => {
  const Frame = await component("system/feature-modules/FeatureModuleHost.jsx", {
    "moduleMediaQueue.ts": "export const MODULE_MEDIA_REQUEST='media';export const MODULE_MEDIA_CAPABILITY={version:1};export function registerMediaContext(){}export async function mediaEntries(){return [];}export function changeMedia(){}",
    "moduleMediaCapture.tsx": "export function openMediaCapture(){}",
    "worksLicense.ts": "export function openWorksLicense(){}",
    "moduleDiagnostics.js": "export const MODULE_DIAGNOSTIC_MESSAGE='diagnostic';export const MODULE_DIAGNOSTIC_CAPABILITY={version:1};export function createModuleDiagnosticReporter(){return {destroy(){},report(){},start(){return {};},finish(){}};}",
  }, "FeatureModuleFrame");
  const calls = [];
  await render(React.createElement(Frame, { entry: "/feature-modules/example/index.html", moduleId: "app.example",
    token: "secret-session", user, shell, transport: "opaque-rpc-v1", rpcContract: { routes: [] }, sandboxCapabilities: ["downloads"],
    onOpenDashboard: () => calls.push("dashboard"), onOpenMyDocuments: section => calls.push(section || "documents") }));
  const frame = host.querySelector("iframe"), frameWindow = { postMessage() {} };
  // Page loading is disabled in this DOM fixture; provide its inert WindowProxy.
  Object.defineProperty(frame, "contentWindow", { configurable: true, value: frameWindow });
  const src = new URL(frame.src);
  const rpcSessionId = new URLSearchParams(src.hash.slice(1)).get("bonni-rpc-session");
  assert.ok(rpcSessionId);
  assert.ok(!frame.getAttribute("sandbox").includes("allow-same-origin"));
  const posted = [];
  frameWindow.postMessage = value => posted.push(value);
  const send = (data, origin = "null", source = frameWindow) => window.dispatchEvent(new window.MessageEvent("message", { source, origin, data: { moduleId: "app.example", rpcSessionId, ...data } }));
  await act(() => send({ type: "bonni:module-ready" }));
  const context = posted.find(value => value.type === "bonni:module-context");
  assert.equal(context.payload.canOpenDashboard, true);
  assert.equal(context.payload.canOpenMyDocuments, true);
  assert.ok(!JSON.stringify(context.payload).includes("secret-session"));
  await act(() => {
    send({ type: "bonni:module-action", action: "open-dashboard" }, "https://unrelated.example");
    send({ type: "bonni:module-action", action: "open-dashboard", rpcSessionId: "stale-session" });
    send({ type: "bonni:module-action", action: "open-my-documents", payload: { section: "document-archive" }, rpcSessionId: "stale-session" });
    send({ type: "bonni:module-action", action: "open-dashboard", moduleId: "app.other" });
  });
  assert.deepEqual(calls, []);
  await act(() => {
    send({ type: "bonni:module-action", action: "open-dashboard" });
    send({ type: "bonni:module-action", action: "open-my-documents" });
  });
  assert.deepEqual(calls, ["dashboard", "documents"]);
  await act(() => {
    send({ type: "bonni:module-action", action: "open-my-documents", payload: { section: "document-archive", accountId: "ignored", folderId: "ignored" } });
    send({ type: "bonni:module-action", action: "open-my-documents", payload: { section: "arbitrary-app-path" } });
  });
  assert.deepEqual(calls.slice(2), ["document-archive", "documents"]);
}));
