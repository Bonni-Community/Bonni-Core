import test from "node:test";
import assert from "node:assert/strict";
import { checkNotice, sourceNotice, developmentBuild, moduleImpact, releaseBlock } from "../src/platform/control-center/update/updateCheck.ts";

test("An HTTP-successful check can still carry a warning or a local failure", () => {
  const local = { ok: true, localSourceUpdate: { state: "disabled" } };
  assert.match(checkNotice({ ok: true, warning: "Updatequelle antwortet mit HTTP 404." }, local), /Manifest.*404/);
  assert.match(checkNotice({ ok: true }, { ok: false }), /lokale Updatepaket/);
  assert.match(checkNotice({ ok: false }, local), /nicht bestätigt/);
  assert.equal(checkNotice({ ok: true }, local), "");
  assert.equal(checkNotice({ ok: true }), "");
  assert.match(checkNotice(null), /nicht bestätigt/);
});
test("Do not display remote error bodies or private addresses", () => {
  const error = "HTTP 503 from https://private.invalid/?key=example";
  assert.match(checkNotice({warning: error}), /503/);
  assert.doesNotMatch(checkNotice({warning: error}), /private|example/);
  assert.match(checkNotice({warning: "INVALID_SIGNATURE"}), /Signatur/);
  assert.match(checkNotice({warning: "fetch failed"}), /erreichbar/);
});
test("An unconfigured source is distinct from a successful online check", () => {
  assert.match(sourceNotice({releaseSource:{manifestConfigured:false}}), /nicht eingerichtet/);
  assert.equal(sourceNotice({releaseSource:{manifestConfigured:true}}), "");
  assert.equal(sourceNotice(), "");
  assert.ok(developmentBuild("0.1.22-x-DEV29"));
  assert.ok(developmentBuild("0.1.22+x-DEV.36"));
  assert.ok(!developmentBuild("0.1.22"));
});
test("Explain module conflicts and missing update runners without blocking a local package", () => {
  const status = { updateAvailable: true, updateKind: "release", releaseRunner: { available: false, reason: "Dienst fehlt" }, installation: {allowed:false,reason:"Wartezeit"} };
  assert.equal(releaseBlock(status), "Dienst fehlt");
  assert.match(releaseBlock({...status,compatibility:{ok:false,incompatible:[{name:"Network"}]}}), /Network/);
  assert.equal(releaseBlock({...status, updateKind:"local-source"}), "");
  assert.equal(releaseBlock({...status, updateAvailable:false}), "");
  assert.equal(releaseBlock({...status, releaseRunner:{available:true}}), "Wartezeit");
  assert.equal(releaseBlock({...status, releaseRunner:{available:true}, installation:{allowed:true}}), "");
});

test("A local package ignores checks for a different online target", () => {
  const local = {
    updateAvailable: true, updateKind: "local-source", localSourceUpdate: { to: { coreVersion: "1.2.0" } },
    compatibility: { ok: false, targetCoreVersion: "1.3.0", incompatible: [{ name: "KontorApp" }] },
  };
  assert.equal(moduleImpact(local), null);
  assert.equal(releaseBlock(local), "");
  assert.match(releaseBlock({ ...local, localSourceUpdate: { to: { coreVersion: "1.3.0" } } }), /KontorApp/);
});

test("Unknown checks are not listed as compatible and technical errors stay private", () => {
  const result = moduleImpact({ updateAvailable: true, compatibility: { ok: false, modules: [
    { key: "app.unknown", name: "Offen" },
    { key: "app.kontor", name: "https://private.invalid", version: "/tmp/secret", ok: false,
      reasons: ["Bonni Core 2.0.0 ist neuer als die unterstützte Version 1.0.0.", "/tmp/secret", "Error at line 42"] },
  ] } });
  assert.equal(result.kept.length, 0);
  assert.equal(result.blocked.length, 1);
  assert.match(result.block, /app.kontor/);
  assert.match(result.blocked[0].reasons[0], /bis Version 1.0.0/);
  assert.doesNotMatch(JSON.stringify(result), /secret|private|line 42/);
});

test("Core conflicts identify the reviewed failure without displaying arbitrary messages", () => {
  const reasons = [
    "Das aktive Paket fehlt oder kann nicht eindeutig zugeordnet werden.",
    "Paketversion oder Schnittstellen stimmen nicht mit der installierten Fassung überein.",
    "Schnittstelle requestIdentity in Version bonni.request-identity/v9 ist nicht verfügbar.",
    "Schnittstelle requestIdentity in Version https://private.invalid/key ist nicht verfügbar.",
  ];
  const result = moduleImpact({ updateAvailable: true, compatibility: { ok: false,
    modules: [{ key: "app.consumer", ok: false, reasons }],
  } });
  assert.deepEqual(result.blocked[0].reasons.slice(0, 2), reasons.slice(0, 2));
  assert.match(result.blocked[0].reasons[2], /bonni\.request-identity\/v9/);
  assert.doesNotMatch(JSON.stringify(result), /private\.invalid/);
});
