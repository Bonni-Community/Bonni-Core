import test from "node:test";
import assert from "node:assert/strict";
import { backendStatus, databaseStatus, overviewSummary, overviewReport } from "../src/platform/control-center/layout/overviewStatus.ts";
import { filterLiveLogEntries } from "../src/platform/control-center/diagnostics/liveLogFilter.js";
import { parseLiveLogLine } from "../src/platform/control-center/terminal/terminalLogTone.js";

const db = (more = {}, online = true) => databaseStatus({
  online, routing: { primary: "normal", mode: "normal", ...more },
});
test("A responding reserve does not change the active instance", () => {
  const b = backendStatus({ online: true, slotRole: "active", reserve: "online" });
  assert.equal(b.label, "Normal aktiv");
  assert.equal(b.detail, "Reserve online");
  assert.equal(backendStatus({ online: true, slotRole: "emergency" }).label, "Redundant aktiv");
  assert.equal(backendStatus({ online: true, slotRole: "candidate" }).label, "Kandidat");
  assert.deepEqual(db({ peer: "online" }), { label: "Normal aktiv", detail: "Reserve online", state: "ok" });
  assert.equal(db({ mode: "redundant", primary: "redundant" }).label, "Redundant aktiv");
  assert.equal(db({ mode: "local", primary: "local" }).label, "Lokal aktiv");
});
test("No success indication for failed mirror, missing response, maintenance or emergency queue", () => {
  assert.equal(db({ mode: "both", peer: "online" }).label, "Normal + Redundant");
  assert.equal(db({ mode: "both", peer: "online", mirrorDelayed: true }).state, "warning");
  assert.equal(db({ mode: "both", peer: "offline" }).detail, "Spiegel offline");
  assert.equal(db({ mode: "maintenance", primary: "redundant" }).label, "Redundant aktiv");
  assert.equal(db({ emergency: true }, false).label, "JSON-Notlauf");
  assert.equal(db({ peer: "online" }, false).state, "failed");
  assert.equal(databaseStatus({ online: true, routing: null }).state, "unknown");
  assert.equal(overviewSummary(null).backend.state, "unknown");
  assert.ok(overviewSummary(null).gauges.every(x => x.percent === null));
});
test("Report uses only display fields and distinguishes missing measurements from zero", () => {
  const data = {
    checkedAt: new Date().toISOString(), backend: { online: true, slotRole: "active", startedAt: new Date().toISOString() },
    database: { online: true, label: "PostgreSQL 18", message: "private-message" },
    system: { hostname: "test-node", cpu: { percent: 0 }, storage: { percent: 0, available: false } },
    accounts: { active: 3, total: 4 }, members: { active: 10, created: 12 }, shell: ["private-entry"],
  };
  assert.deepEqual(overviewSummary(data).gauges.map(g => g.percent), [0, null, null]);
  const text = overviewReport(data);
  assert.match(text, /3 von 4 aktiv/);
  assert.doesNotMatch(text, /private-|10 von 12/);
});
test("Terminal combines application, spelling variants, severity and multiple search terms", () => {
  const names = new Map([["app.stueberlapp","StüberlApp"], ["app.kontorapp","KontorApp"]]);
  const entries = [
    'INFO Produkte geladen {"moduleId":"app.stueberlapp"}',
    'WARN Produkte fehlen {"moduleId":"app.stueberlapp"}',
    'ERROR Produkte fehlen {"moduleId":"app.kontorapp"}',
    'INFO Anmeldung {"module":"auth"}',
  ].map(line => parseLiveLogLine("2026-12-12T12:34:56.000Z " + line));
  const select = (query, application, hide) => filterLiveLogEntries(entries, {
    query, application, hiddenTones: new Set(hide),
  }, names).map(row => row.tone);
  assert.deepEqual(select("stueberl Produkte", "all", ["warning"]), ["application"]);
  assert.deepEqual(select("produkte","app.kontorapp",[]), ["error"]);
  assert.deepEqual(select("", "none", []), ["login"]);
});
