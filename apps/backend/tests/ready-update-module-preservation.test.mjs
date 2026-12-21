import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { collectDevelopmentTree } from "../scripts/development/release-assembly.mjs";
import { buildDeterministicUpdateZip } from "../scripts/signature-release/certified-github-release.mjs";
import { prepareUpdatePackage } from "../scripts/setup/prepare-update-package.mjs";
import {
  applyReadyUpdateBootstrap, installReadyUpdatePackage,
} from "../scripts/setup/install-ready-update-package.mjs";
import {
  computePayloadTreeSha256, createUnsignedDevelopmentUpdatePackageManifest,
} from "../scripts/setup/update-package-manifest.mjs";

const verificationPolicy = {
  verificationMode: "development", nodeEnv: "test",
  allowUnsignedDevelopment: true, packageSource: "local",
};
const version = "0.1.22-x-DEV63";
const app = "SYSTEM/app/stueberlapp/package.json";
const plugin = "RUN_SYSTEM/extensions/plugins/counter/version";
const installed = {
  [app]: '{"version":"0.1.22-x-DEV40"}',
  "SYSTEM/app/kontorapp/manifest.ts": "old kontor",
  "SYSTEM/add-on/gourmet/manifest.ts": "old gourmet",
  "SYSTEM/plugins/local/index.js": "old plugin",
  "SYSTEM/bridge/example/manifest.json": "{}",
  "SYSTEM/backend/storage/modules/status": "enabled",
  [plugin]: "old counter",
  "RUN_SYSTEM/storage/modules/counter/settings": "saved",
  "RUN_SYSTEM/runtime/app-install/registry.json": "[]",
  "RUN_SYSTEM/runtime/storage/modules/receipts/document": "preserved",
};

async function write(root, file, contents) {
  const location = path.join(root, file);
  await fs.mkdir(path.dirname(location), { recursive: true });
  await fs.writeFile(location, contents);
}

async function prepareCore(productRoot, releaseSequence, windows = false) {
  const coreVersion = "0.1.22-x-DEV" + releaseSequence;
  const source = path.join(productRoot, "source");
  await write(source, "PAYLOAD/SYSTEM/backend/version", coreVersion);
  await write(source, "PAYLOAD/SYSTEM/app/stueberlapp/package.json", '{"version":"new"}');
  await write(source, "PAYLOAD/SYSTEM/addons/extra/version", "unrequested");
  if (windows) await write(source, "PAYLOAD/WINDOWS/start.cmd", "echo updated");
  const payloads = [];
  for (const component of windows ? ["SYSTEM", "WINDOWS"] : ["SYSTEM"]) {
    const location = "PAYLOAD/" + component;
    const { files } = await collectDevelopmentTree(path.join(source, location));
    payloads.push({
      component, platform: component === "SYSTEM" ? "any" : "windows-x64",
      version: coreVersion, path: location, files, fileCount: files.length,
      totalBytes: files.reduce((total, file) => total + file.sizeBytes, 0),
      treeSha256: computePayloadTreeSha256(files),
    });
  }
  const manifest = createUnsignedDevelopmentUpdatePackageManifest({
    updateId: "test-" + releaseSequence, channel: "development", releaseSequence,
    createdAt: new Date().toISOString(), payloads,
  });
  await write(source, "UPDATE-MANIFEST.json", JSON.stringify(manifest));
  const zip = await buildDeterministicUpdateZip(source, await collectDevelopmentTree(source));
  await write(productRoot, "UPDATE/core.zip", zip);
  return (await prepareUpdatePackage({ productRoot, verificationPolicy })).receiptFile;
}

async function fixture(t, { windows = false } = {}) {
  const productRoot = await fs.mkdtemp(path.join(os.tmpdir(), "bonni-ready-"));
  t.after(() => fs.rm(productRoot, { recursive: true, force: true }));
  for (const dir of ["RUN_INSTALL", "BACKUP"]) await fs.mkdir(path.join(productRoot, dir));
  for (const [file, contents] of Object.entries(installed)) await write(productRoot, file, contents);
  await write(productRoot, "SYSTEM/backend/version", "before");
  const preparedReceiptFile = await prepareCore(productRoot, 63, windows);
  const _testHooks = {
    runtimePlatform: { platform: "win32", arch: "x64" },
    assertStopped: async () => {},
    prepareSystemCandidate: async ({ candidateRunSystem, componentVersion }) => {
      await write(candidateRunSystem, "program-slots/active/version", componentVersion);
    },
    migrationController: { preflight: async () => ({ pending: 0 }), apply: async () => {} },
  };
  return { productRoot, verificationPolicy, preparedReceiptFile, _testHooks };
}

async function checkInstalled(productRoot, changes = {}) {
  for (const [file, value] of Object.entries({ ...installed, ...changes })) {
    assert.equal(await fs.readFile(path.join(productRoot, file), "utf8"), value, file);
  }
  await assert.rejects(fs.stat(path.join(productRoot, "SYSTEM/addons/extra")), { code: "ENOENT" });
}

test("successive Core-only READY installations keep independent packages, backups and storage", async (t) => {
  const options = await fixture(t);
  const { productRoot } = options;
  assert.equal((await installReadyUpdatePackage(options)).status, "installed");
  await checkInstalled(productRoot, { "SYSTEM/backend/version": version });
  await checkInstalled(path.join(productRoot, "BACKUP/PREVIOUS"), { "SYSTEM/backend/version": "before" });
  const base = path.join(productRoot, "DEVELOPMENT/BASES", version);
  assert.equal(await fs.readFile(path.join(base, app), "utf8"), '{"version":"new"}');
  assert.equal((await installReadyUpdatePackage(options)).status, "installed");
  await write(productRoot, app, "later app update");
  options.preparedReceiptFile = await prepareCore(productRoot, 64);
  assert.equal((await installReadyUpdatePackage(options)).status, "installed");
  await checkInstalled(productRoot, { [app]: "later app update", "SYSTEM/backend/version": "0.1.22-x-DEV64" });
});

test("delayed bootstrap refuses to overwrite a newer app before database migration", async (t) => {
  const options = await fixture(t, { windows: true });
  const { productRoot, _testHooks } = options;
  const { status, transactionRoot } = await installReadyUpdatePackage(options);
  assert.equal(status, "bootstrap-required");
  await write(productRoot, app, "later app update");
  _testHooks.migrationController.preflight = () => assert.fail("unexpected migration");
  await assert.rejects(applyReadyUpdateBootstrap({ ...options, transactionRoot }), {
    code: "READY_UPDATE_INSTALL_MODULE_STATE_CHANGED",
  });
  await checkInstalled(productRoot, { [app]: "later app update", "SYSTEM/backend/version": "before" });
});

test("first installation of a runtime extension during a pending bootstrap survives abort and retry", async (t) => {
  const options = await fixture(t, { windows: true });
  const { productRoot } = options;
  await fs.rm(path.join(productRoot, "RUN_SYSTEM"), { recursive: true });
  const pending = await installReadyUpdatePackage(options);
  await write(productRoot, plugin, "new plugin");
  await assert.rejects(applyReadyUpdateBootstrap({ ...options, transactionRoot: pending.transactionRoot }), {
    code: "READY_UPDATE_INSTALL_MODULE_STATE_CHANGED",
  });
  assert.equal(await fs.readFile(path.join(productRoot, plugin), "utf8"), "new plugin");
  const retry = await installReadyUpdatePackage(options);
  const result = await applyReadyUpdateBootstrap({ ...options, transactionRoot: retry.transactionRoot });
  assert.equal(result.status, "installed");
  assert.equal(await fs.readFile(path.join(productRoot, plugin), "utf8"), "new plugin");
});

test("rollback keeps the latest plugin when it changes at Core cutover", async (t) => {
  const options = await fixture(t);
  const { productRoot, _testHooks } = options;
  _testHooks.beforeFirstLiveMutation = () => write(productRoot, plugin, "later plugin");
  await assert.rejects(installReadyUpdatePackage(options), {
    code: "READY_UPDATE_INSTALL_MODULE_STATE_CHANGED",
  });
  await checkInstalled(productRoot, { [plugin]: "later plugin", "SYSTEM/backend/version": "before" });
});
