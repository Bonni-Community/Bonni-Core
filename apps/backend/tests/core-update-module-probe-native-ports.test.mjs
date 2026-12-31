import assert from "node:assert/strict";
import { test } from "node:test";

import { UpdateRunner } from "../src/system/update-runner/update-runner.mjs";

test("module inventory probes retain the managed deployment's bound URLs", async () => {
  const calls = [];
  const update = new UpdateRunner({
    config: {
      healthAttempts: 1,
      healthRequiredSuccesses: 1,
      moduleHealthUrl: "http://127.0.0.1:3110/api/health/local-update-ready",
      candidateHealthUrl: "http://127.0.0.1:3110/api/health/update-probe",
    },
    docker: {
      async health(service, url) {
        calls.push([service, url]);
        const role = service === "backend-active" ? "active" : "candidate";
        const summary = { modules: [], counts: { total: 0, error: 0 } };
        return {
          ok: true, state: "ready", database: { ready: true },
          runtime: { slotRole: role, version: "0.1.24" },
          ...(role === "active" ? { modules: summary } : { probe: { modules: summary } }),
        };
      },
    },
  });
  const expected = await update.waitForModuleHealth("active", "0.1.24", "Active");
  assert.equal(await update.waitForModuleHealth("candidate", "0.1.24", "Candidate", expected), expected);
  assert.deepEqual(calls, [
    ["backend-active", "http://127.0.0.1:3110/api/health/local-update-ready"],
    ["backend-candidate", "http://127.0.0.1:3110/api/health/update-probe"],
  ]);
});
