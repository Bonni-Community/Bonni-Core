import assert from "node:assert/strict";
import { before, after, afterEach, test } from "node:test";
import fs from "node:fs/promises";
import { build } from "esbuild";
import { Window } from "happy-dom";
import React, { act } from "react";

const window = new Window({ url: "http://localhost/" });
Object.assign(globalThis, {
  window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import("react-dom/client");
const bundle = new URL(`./.core-update-${process.pid}.bundle.mjs`, import.meta.url);
let Page, Popover, host, root;
before(async () => {
  await build({
    stdin: {
      resolveDir: new URL("../src/platform/control-center/update/", import.meta.url).pathname,
      contents: 'export { default as Page } from "./CoreUpdatePage.jsx"; export { default as Popover } from "./CoreUpdatePopover.jsx";',
    },
    outfile: bundle.pathname, bundle: true, platform: "node", format: "esm", jsx: "automatic",
    external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{
      name: "test-update-status",
      setup(build) {
        build.onLoad({ filter: /coreUpdateApi\.js$/ }, () => ({ contents: `
          export const fetchCoreUpdateStatus = async () => globalThis.testUpdateStatus;
          export const checkCoreUpdate = async () => ({ ok: true }), checkLocalSourceUpdate = checkCoreUpdate;
          export const installCoreUpdate = () => { throw new Error("Unexpected installation"); };
          export const installLocalSourceUpdate = installCoreUpdate, rollbackCoreDeploymentLifecycle = installCoreUpdate;
          export const finalizeCoreDeploymentLifecycle = installCoreUpdate;
        ` }));
      },
    }],
  });
  ({ Page, Popover } = await import(bundle));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete globalThis.testUpdateStatus;
});
after(async () => { await fs.rm(bundle, { force: true }); window.happyDOM.abort(); });

const targetCoreVersion = "0.1.22-x-DEV80";
async function mount(updateKind, compatibility, localOverrides = {}) {
  globalThis.testUpdateStatus = {
    updateKind, updateAvailable: true, targetVersion: targetCoreVersion, currentVersion: "0.1.22-x-DEV60",
    compatibility, releaseRunner: { available: updateKind === "release" },
    localSourceUpdate: updateKind === "local-source" ? {
      updateAvailable: true, state: "available", to: { coreVersion: targetCoreVersion },
      runner: { available: true, monitor: { available: true } }, ...localOverrides,
    } : null,
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(React.createElement(Page, { token: "test" })));
  const install = host.querySelector(".cc-update-offer-actions .cc-update-page-primary");
  assert.ok(install, host.textContent);
  return install;
}
const app = { key: "app.stueberlapp", name: "StüberlApp", version: "0.1.1-x-DEV9", ok: true, enabled: true, state: "unchanged",
  compatibility: { compatibilityProfile: "Core x DEV38" } };
const addon = { key: "addon.gourmet", name: "Gourmet", version: "1.2.3", ok: true, enabled: false, state: "inactive" };
for (const kind of ["release", "local-source"]) {
  test(`${kind} shows unchanged versions and inactive add-ons without preventing installation`, async () => {
    const install = await mount(kind, { ok: true, targetCoreVersion, modules: [app, addon] });
    assert.equal(install.disabled, false);
    const details = host.querySelector(".cc-update-modules details");
    assert.equal(details.open, false);
    assert.equal(details.querySelector("summary").textContent, "2 Pakete behalten ihre Version");
    assert.match(details.textContent, /StüberlApp · 0\.1\.1-x-DEV9.*Unverändert/);
    assert.match(details.textContent, /Kompatibilitätsprofil Core x DEV38/);
    assert.match(details.textContent, /Gourmet · 1\.2\.3.*Bleibt deaktiviert/);
  });
  test(`${kind} prevents installation and explains each conflict once without exposing internals`, async () => {
    const conflict = { ...app, state: "blocked", ok: false,
      reasons: ["Bonni Core 1.0.0 oder neuer wird benötigt.", "Error https://private.invalid/?token=foo"] };
    const install = await mount(kind, { ok: false, targetCoreVersion, modules: [conflict, addon], incompatible: [conflict] });
    assert.equal(install.disabled, true);
    assert.equal(host.querySelectorAll(".cc-update-modules__conflict").length, 1);
    assert.match(host.textContent, /StüberlApp.*1\.0\.0 oder neuer/);
    assert.doesNotMatch(host.textContent, /private|token=foo/);
    assert.match(host.textContent, /1 Paket behält seine Version/);
    await act(async () => root.render(React.createElement(Popover, { status: globalThis.testUpdateStatus })));
    assert.equal(host.querySelector(".cc-update-state").textContent, "Installation gesperrt");
    assert.match(host.textContent, /StüberlApp/);
  });
  test(`${kind} without compatibility data retains the original flow`, async () => {
    const install = await mount(kind, null);
    assert.equal(install.disabled, false);
    assert.equal(host.querySelector(".cc-update-modules"), null);
  });
}

const localPackage = {
  from: { kontorAppVersion: "1.0.0" },
  to: { coreVersion: targetCoreVersion, kontorAppVersion: "1.0.0" },
  components: [{ path: "SYSTEM/backend" }],
  releaseNotes: { summary: "Core verbessert. KontorApp repariert." },
};
test("Core-only packages hide unrelated Kontor changes", async () => {
  await mount("local-source", null, localPackage);
  assert.equal(host.querySelector(".cc-update-page-components b").textContent, "Bonni Core");
  assert.doesNotMatch(host.textContent, /KontorApp repariert/);
});
test("A same-version Kontor repair stays visible when included alongside Core", async () => {
  await mount("local-source", null, {
    ...localPackage, components: [...localPackage.components, { path: "SYSTEM/app/kontorapp" }],
  });
  assert.equal(host.querySelector(".cc-update-page-components b").textContent, "Bonni Core und KontorApp");
  assert.match(host.textContent, /KontorApp repariert/);
});
test("A Kontor-only repair has an accurate technical summary", async () => {
  await mount("local-source", null, { components: [{ path: "SYSTEM/app/kontorapp" }] });
  assert.equal(host.querySelector(".cc-update-page-components b").textContent, "KontorApp");
  assert.match(host.textContent, /Programmdateien von KontorApp/);
});

test("A successful compatibility check cannot override the local monitor requirement", async () => {
  const install = await mount("local-source", { ok: true, targetCoreVersion, modules: [app] }, {
    runner: { available: true, monitor: { available: false } },
  });
  assert.equal(install.disabled, true);
  assert.match(host.textContent, /Installationsserver ist noch nicht aktiv/);
});
