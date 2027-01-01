import test from "node:test";
import assert from "node:assert/strict";
import { parseLiveLogLine } from "../src/platform/control-center/terminal/terminalLogTone.js";
import { diagnosticEntries, groupDiagnostics } from "../src/platform/control-center/diagnostics/diagnosticRows.ts";
import { applicationId, filterLiveLogEntries } from "../src/platform/control-center/diagnostics/liveLogFilter.js";

const parse = lines => lines.map((line, i) => parseLiveLogLine(`2026-12-12T15:40:${String(i).padStart(2, "0")}.000Z ` + line));
test("only warnings, errors and critical messages pass, including old lines", () => {
  const input = parse(["INFO Login", "DEBUG Test", "INFO ERROR in a search", "WARN Retry", "ERROR Offline", "CRITICAL Disk"]);
  input.push(...["[ERROR] Failed", "[WARN] Legacy", "Ordinary line"].map(parseLiveLogLine));
  assert.deepEqual(diagnosticEntries(input).map(e => e.tone), ["warning","error","error","error","warning"]);
  assert.equal(input.length, 9);
});
test("failed HTTP responses stay visible even when logged as INFO", () => {
  const input = parse([200, 304, 399, 400, 404, 499, 500, 503, 599, 600, "500"].map(statusCode =>
    "INFO HTTP request " + JSON.stringify({statusCode})));
  assert.deepEqual(diagnosticEntries(input).map(e => e.tone), ["warning","warning","warning","error","error","error"]);
  assert.ok(input.every(e => e.tone === "system"));
});
test("match an error with its HTTP response without counting twice or mutating the source", () => {
  const input = parse(['ERROR Timeout {"requestId":"a"}','INFO HTTP request {"requestId":"a","path":"/test","statusCode":503,"moduleId":"app.test"}',
    'INFO HTTP request {"requestId":"b","path":"/other","statusCode":503}']);
  const result = diagnosticEntries(input);
  assert.equal(result.length, 2);
  assert.equal(result[0].metadata.statusCode, 503);
  assert.equal(result[0].moduleId, "app.test");
  assert.equal(input[0].metadata.statusCode, undefined);
});
test("group repeated messages inside the snapshot, keep the latest details and chronological order", () => {
  const input = parse(['ERROR Sync {"moduleId":"app.a","requestId":"a","durationMs":22}', 'WARN Retry',
    'ERROR Sync {"moduleId":"app.a","requestId":"b","durationMs":37}']);
  const rows = groupDiagnostics(diagnosticEntries(input));
  assert.deepEqual(rows.map(e => e.occurrences), [1,2]);
  assert.equal(rows[1].firstSeen, input[0].timestamp);
  assert.equal(rows[1].timestamp, input[2].timestamp);
  assert.equal(rows[1].metadata.requestId, "b");
  assert.equal(groupDiagnostics(diagnosticEntries(input.slice(1)))[1].occurrences, 1);
});
test("different modules, severities, codes and routes never merge on redacted messages", () => {
  const input = parse([{},{moduleId:"app.test"},{code:"A"},{code:"B"},{path:"/one"},{path:"/two"},{statusCode:500},{statusCode:502}]
    .map(data => "ERROR [Ausgabe ausgelassen] " + JSON.stringify(data)).concat("WARN [Ausgabe ausgelassen]","CRITICAL [Ausgabe ausgelassen]"));
  assert.equal(groupDiagnostics(diagnosticEntries(input)).length,input.length);
});
test("filter application submodules and search before grouping", () => {
  const names = new Map([["app.stueberlapp","StüberlApp"]]);
  const input = parse(['ERROR Sync {"moduleId":"app.stueberlapp.products"}','ERROR Sync {"moduleId":"app.test"}']);
  const matching = filterLiveLogEntries(diagnosticEntries(input),{query:"stueberl sync",hiddenTones:new Set(),application:"app.stueberlapp"},names);
  assert.equal(groupDiagnostics(matching).length,1);
  assert.equal(applicationId(matching[0].moduleId,names),"app.stueberlapp");
});
