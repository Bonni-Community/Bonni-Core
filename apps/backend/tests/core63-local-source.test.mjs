import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLocalSourceUpdate } from "../scripts/setup/create-local-source-update.mjs";
import { assertLocalCandidateCompatibility } from "../scripts/setup/local-candidate-compatibility.mjs";
import {
  applyLocalSourceUpdate,
  finalizeLocalSourceUpdate,
  preflightLocalSourceUpdate,
} from "../scripts/setup/local-source-update.mjs";
import { getLocalSourceUpdateStatus } from "../src/system/routes/control-api/update-center/local-source-inbox.service.ts";

const oldCore = "0.1.22-x-DEV62";
const nextCore = "0.1.22-x-DEV63";

async function write(root, file, value) {
  const target = path.join(root, "SYSTEM", file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, typeof value === "string" ? value : JSON.stringify(value));
}

async function core(root, version) {
  const scripts = {
    setup: "node scripts/setup/setup-system.mjs",
    update: "node scripts/setup/update-system.mjs",
    prestart: "node scripts/runtime/local-source-update-start-gate.mjs",
    predev: "node scripts/setup/local-source-update-gate.mjs",
    start: "node scripts/runtime/run-host-backend-entry.mjs start",
  };
  for (const component of ["backend", "frontend"]) {
    await write(root, component + "/package.json", { version, scripts });
    await write(root, component + "/package-lock.json", { version, packages: { "": { version } } });
  }
  for (const script of [
    "setup/local-source-update", "setup/local-source-update-gate", "setup/local-source-update-supervisor",
    "setup/prebuilt-frontend", "setup/setup-system", "setup/update-system", "runtime/local-source-update-start-gate",
    "runtime/run-host-backend-entry", "runtime/runtime-mode-exclusion", "runtime/start-backend",
  ]) await write(root, "backend/scripts/" + script + ".mjs", "// fixture");
}

async function kontor(root, version) {
  for (const sub of ["", "backend/", "frontend/"]) {
    for (const file of ["package.json", "package-lock.json"]) {
      await write(root, "app/kontorapp/" + sub + file, { version });
    }
  }
  await write(root, "app/kontorapp/manifest.ts", 'const manifest = { key: "app.kontorapp", version: "' + version + '" };');
}

async function fixture(t, fromCoreVersion = oldCore, toCoreVersion = nextCore) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bonni-dev63-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const productRoot = path.join(root, "installed");
  const baselineProduct = path.join(root, "old");
  const sourceProduct = path.join(root, "next");
  const options = {
    baselineProduct, sourceProduct, output: path.join(productRoot, "UPDATE", "inbox"),
    fromCoreVersion, updateId: "test-core-only",
  };
  for (const [key, value] of Object.entries({
    BONNI_PROGRAM_ROOT: productRoot, BONNI_PRODUCT_ROOT: productRoot,
    NODE_ENV: "test", BONNI_LOCAL_SOURCE_UPDATES: "true",
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  await core(baselineProduct, fromCoreVersion);
  await core(productRoot, fromCoreVersion);
  await core(sourceProduct, toCoreVersion);
  await kontor(baselineProduct, "1.2.0");
  await kontor(sourceProduct, "1.3.0");
  return { productRoot, options };
}

for (const version of ["0.19.3+b-DEV.136", null]) {
  test("Core-only receipt retains the installed Kontor state " + (version || "(absent)"), async (t) => {
    const { productRoot, options } = await fixture(t);
    if (version) await kontor(productRoot, version);
    const app = path.join(productRoot, "SYSTEM/app/kontorapp/package.json");
    await write(productRoot, "app/stueberlapp/package.json", { version: "2.0.0" });
    await write(options.sourceProduct, "app/kontorapp/manifest.ts", "invalid for a combined update");
    // A prior Core package may have recorded the developer's Kontor version.
    // The local installation, including an independently removed app, takes precedence.
    await write(productRoot, ".bonni-source-update/active-manifest.json", {
      schemaVersion: "bonni.local-source-update/v1", updateId: "older-core",
      manifestSha256: "1".repeat(64), completedAt: new Date().toISOString(),
      versions: { coreVersion: oldCore, kontorAppVersion: "1.2.0" },
      components: [], files: [],
    });
    const { manifest, manifestPath } = await createLocalSourceUpdate(options);
    assert.deepEqual(manifest.components.map((entry) => entry.path), ["SYSTEM/backend", "SYSTEM/frontend"]);
    assert.equal(assertLocalCandidateCompatibility(manifest).mode, "code-only");
    assert.equal(manifest.from.kontorAppVersion, "0.0.0");
    assert.equal(manifest.to.kontorAppVersion, "0.0.0");
    assert.ok([...manifest.files, ...manifest.delete].every((entry) => !entry.path.startsWith("SYSTEM/app/")));
    const status = await getLocalSourceUpdateStatus();
    assert.equal(status.state, "available");
    assert.equal(status.components.length, 2);
    const expectedManifestSha256 = createHash("sha256").update(await fs.readFile(manifestPath)).digest("hex");
    const proof = { productRoot, expectedUpdateId: manifest.updateId, expectedManifestSha256 };
    await assert.rejects(preflightLocalSourceUpdate({ ...proof, expectedManifestSha256: "f".repeat(64) }),
      /SOURCE_UPDATE_EXPECTED_PROOF_MISMATCH/);
    assert.equal((await preflightLocalSourceUpdate(proof)).phase, "preflight");
    const transaction = await applyLocalSourceUpdate(proof);
    const active = await finalizeLocalSourceUpdate({ productRoot, transaction });
    assert.deepEqual(active.versions, { coreVersion: nextCore, kontorAppVersion: version || "0.0.0" });
    if (version) assert.equal(await fs.readFile(app, "utf8"), JSON.stringify({ version }));
    else await assert.rejects(fs.stat(path.dirname(app)), { code: "ENOENT" });
    assert.equal(await fs.readFile(path.join(productRoot, "SYSTEM/app/stueberlapp/package.json"), "utf8"),
      JSON.stringify({ version: "2.0.0" }));
  });
}

test("CLI omits Kontor in repair packages and retains required predecessor proofs", async (t) => {
  const { productRoot, options } = await fixture(t);
  const cli = fileURLToPath(new URL("../scripts/setup/create-local-source-update.mjs", import.meta.url));
  execFileSync(process.execPath, [
    cli, "--source-product", options.sourceProduct, "--baseline-product", options.baselineProduct,
    "--output", options.output, "--update-id", options.updateId, "--from-core", oldCore,
    "--payload-mode", "repair", "--requires-update-id", "prior", "--requires-manifest-sha256", "d".repeat(64),
  ]);
  const status = await getLocalSourceUpdateStatus();
  assert.equal(status.errorCode, "LOCAL_SOURCE_REQUIRED_PREDECESSOR_MISSING");
  assert.ok(status.components.every((item) => !item.path.startsWith("SYSTEM/app/")));
  await assert.rejects(preflightLocalSourceUpdate({ productRoot }), /SOURCE_UPDATE_REQUIRED_PREDECESSOR_MISSING/);
});

test("An explicit same-version Kontor repair stays visible and checks the installed version", async (t) => {
  const { productRoot, options } = await fixture(t);
  await kontor(options.sourceProduct, "1.2.0");
  await write(options.sourceProduct, "app/kontorapp/new.ts", "export {};");
  await kontor(productRoot, "1.1.0");
  await createLocalSourceUpdate({ ...options, fromKontorAppVersion: "1.2.0" });
  const status = await getLocalSourceUpdateStatus();
  assert.equal(status.errorCode, "LOCAL_SOURCE_FROM_VERSION_MISMATCH");
  assert.ok(status.components.some((entry) => entry.path === "SYSTEM/app/kontorapp"));
  await assert.rejects(preflightLocalSourceUpdate({ productRoot }), /SOURCE_UPDATE_KONTOR_VERSION_MISMATCH/);
  await kontor(productRoot, "1.2.0");
  assert.equal((await preflightLocalSourceUpdate({ productRoot })).phase, "preflight");
});

test("An undeclared app deletion cannot be advertised or applied as Core-only", async (t) => {
  const { productRoot, options } = await fixture(t);
  const { manifest, manifestPath } = await createLocalSourceUpdate(options);
  manifest.delete.push({ path: "SYSTEM/app/kontorapp/example.ts", expectedSha256: "1".repeat(64), reason: "test" });
  assert.throws(() => assertLocalCandidateCompatibility(manifest), /LOCAL_CANDIDATE_CORE_ONLY_REQUIRED/);
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  assert.equal((await getLocalSourceUpdateStatus()).state, "invalid");
  await assert.rejects(preflightLocalSourceUpdate({ productRoot }), /SOURCE_UPDATE_.*(COMPONENT|MANAGED|ALLOWED)/);
});

test("Core-only preflight requires the exact Core base and unmodified payload", async (t) => {
  const { productRoot, options } = await fixture(t);
  const { packageRoot } = await createLocalSourceUpdate(options);
  await core(productRoot, "0.1.22-x-DEV61");
  await assert.rejects(preflightLocalSourceUpdate({ productRoot }), /SOURCE_UPDATE_CORE_VERSION_MISMATCH/);
  await core(productRoot, oldCore);
  const payload = path.join(packageRoot, "payload");
  const file = path.join(payload, (await fs.readdir(payload))[0]);
  const data = await fs.readFile(file);
  data[0] ^= 1;
  await fs.writeFile(file, data);
  await assert.rejects(preflightLocalSourceUpdate({ productRoot }), /SOURCE_UPDATE_HASH_MISMATCH/);
});

test("The standalone updater treats x-DEV100 as newer than x-DEV99", async (t) => {
  const { productRoot, options } = await fixture(t, "0.1.22-x-DEV99", "0.1.22-x-DEV100");
  await createLocalSourceUpdate(options);
  assert.equal((await preflightLocalSourceUpdate({ productRoot })).phase, "preflight");
});

test("Combined updates keep explicit Kontor version and downgrade checks", async (t) => {
  const { productRoot, options } = await fixture(t);
  await assert.rejects(createLocalSourceUpdate({ ...options, fromKontorAppVersion: "1.1.0" }),
    /LOCAL_SOURCE_UPDATE_BASELINE_VERSION_MISMATCH/);
  const combined = { ...options, fromKontorAppVersion: "1.2.0" };
  await kontor(options.sourceProduct, "1.0.0");
  await assert.rejects(createLocalSourceUpdate(combined), /LOCAL_SOURCE_UPDATE_APP_DOWNGRADE_FORBIDDEN/);
  await kontor(options.sourceProduct, "1.3.0");
  await kontor(productRoot, "1.2.0");
  const { manifest } = await createLocalSourceUpdate(combined);
  assert.throws(() => assertLocalCandidateCompatibility(manifest), /LOCAL_CANDIDATE_CORE_ONLY_REQUIRED/);
  const transaction = await applyLocalSourceUpdate({ productRoot });
  const active = await finalizeLocalSourceUpdate({ productRoot, transaction });
  assert.equal(active.versions.kontorAppVersion, "1.3.0");
});
