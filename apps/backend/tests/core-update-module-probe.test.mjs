import assert from "node:assert/strict";
import { test } from "node:test";

import { UpdateRunner } from "../src/system/update-runner/update-runner.mjs";

const before = "0.1.22-x-DEV62";
const after = "0.1.22-x-DEV63";
const app = { key: "app.stueberlapp", status: "loaded", version: "0.1.22-x-DEV40" };
const addon = { key: "addon.gourmet", status: "loaded", version: "0.1.22-x-DEV20" };
const plugin = { key: "plugin.example", status: "skipped", version: "1.2.0" };

function runner(health) {
  return new UpdateRunner({
    config: { healthAttempts: 3, healthRequiredSuccesses: 3 },
    docker: { health }, sleep: async () => {},
  });
}

function probe(role, version, modules) {
  const summary = { modules, counts: { total: modules.length, error: 0 } };
  return {
    ok: true, state: "ready", database: { ready: true },
    runtime: { slotRole: role, version },
    ...(role === "candidate" ? { probe: { modules: summary } } : { modules: summary }),
  };
}

test("Docker keeps old app versions across Core promotion, independent of registration order", async () => {
  let activeVersion = before;
  const calls = [];
  const update = runner(async (service, url) => {
    calls.push(service);
    if (service === "backend-active") {
      assert.equal(url, "http://127.0.0.1:4000/api/health/local-update-ready");
      return probe("active", activeVersion, [app, addon, plugin]);
    }
    assert.equal(url, "http://127.0.0.1:4000/api/health/update-probe");
    return probe("candidate", after, [plugin, addon, app]);
  });
  const expected = await update.waitForModuleHealth("active", before, "alt");
  assert.match(expected, /^[a-f0-9]{64}$/u);
  assert.equal(await update.waitForModuleHealth("candidate", after, "Test", expected), expected);
  activeVersion = after;
  assert.equal(await update.waitForModuleHealth("active", after, "neu", expected), expected);
  assert.deepEqual(calls, ["active", "candidate", "active"].flatMap(role => Array(3).fill("backend-" + role)));
});

test("zero reported errors cannot hide missing, replaced, newly skipped or duplicated packages", async () => {
  const baseline = runner(async () => probe("active", before, [app, addon]));
  const expected = await baseline.waitForModuleHealth("active", before, "alt");
  for (const role of ["candidate", "active"]) {
    for (const modules of [
      [addon], [{ ...app, version: "2.0.0" }, addon], [app, { ...addon, status: "skipped" }],
      [app, addon, plugin], [app, app],
    ]) {
      const update = runner(async () => probe(role, after, modules));
      await assert.rejects(update.waitForModuleHealth(role, after, "neu", expected), /Ladestatus|ungültige Einträge/u);
    }
  }
});

test("only an old Core without the endpoint falls back to original readiness", async () => {
  const unavailable = runner(async (_service, url) => {
    if (url) throw new Error("HTTP 404");
    return probe("active", before, []);
  });
  assert.equal(await unavailable.waitForModuleHealth("active", before, "alt"), undefined);
  await assert.rejects(unavailable.waitForModuleHealth("candidate", after, "Test"), /HTTP 404/u);
  await assert.rejects(unavailable.waitForModuleHealth("active", after, "neu", "expected"), /HTTP 404/u);
  const failed = runner(async (_service, url) => {
    if (url) throw new Error("HTTP 503");
    return probe("active", before, []);
  });
  await assert.rejects(failed.waitForModuleHealth("active", before, "alt"), /HTTP 503/u);
});
