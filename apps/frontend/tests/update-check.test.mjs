import test from "node:test";
import assert from "node:assert/strict";
import { checkNotice, sourceNotice, developmentBuild, releaseBlock } from "../src/platform/control-center/update/updateCheck.ts";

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
