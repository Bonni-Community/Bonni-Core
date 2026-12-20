import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  readdir,
  symlink,
  writeFile,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CountryIndex } from "../apps/backend/dist/core/http/country-index.js";
import { CountryLibrary } from "../apps/backend/dist/core/http/country-library.js";

function sample() {
  const lines = ["2001:db8::,2001:db8::ffff,FR"];
  for (let i = 0; i < 100000; i++) {
    const ip = "192." + (i >> 16) + "." + ((i >> 8) & 255) + "." + (i & 255);
    const code =
      i === 0
        ? "DE"
        : String.fromCharCode(65 + (i % 26), 65 + (Math.floor(i / 26) % 26));
    lines.push([ip, ip, code].join(","));
  }
  return gzipSync(lines.join("\n"));
}
async function fixture(t: import("node:test").TestContext) {
  const base = await mkdtemp(join(tmpdir(), "bonni-country-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const reqs: string[] = [];
  let response = (url: string) => new Response(new Uint8Array(sample()));
  let resets = 0;
  const index = new CountryIndex();
  const open = (manual = "") =>
    new CountryLibrary(
      index,
      () => {
        resets++;
      },
      manual,
      () => base,
      async (url, opts) => {
        assert.equal(opts.redirect, "error");
        assert.equal(opts.credentials, "omit");
        assert.deepEqual(opts.headers, { "accept-encoding": "identity" });
        reqs.push(url);
        return response(url);
      },
      () => new Date("2026-01-03T00:00:00Z"),
    );
  const service = open();
  await service.ready;
  return {
    base,
    service,
    index,
    open,
    reqs,
    resets: () => resets,
    respond: (fn: typeof response) => {
      response = fn;
    },
  };
}
test("Lokale Einrichtung, Vorjahreswechsel, Neustart ohne Internet, sicherer Rückfall und Entfernen", async (t) => {
  const f = await fixture(t);
  assert.equal(f.reqs.length, 0);
  const start = f.service.status();
  assert.equal(await f.service.change("remove", start.revision), false);
  f.respond((url) =>
    url.includes("2026-01")
      ? new Response(null, { status: 404 })
      : new Response(new Uint8Array(sample())),
  );
  const task = f.service.change("install", start.revision);
  assert.equal(await f.service.change("install", start.revision), false);
  assert.equal(await task, true);
  assert.deepEqual(f.reqs, [
    "https://download.db-ip.com/free/dbip-country-lite-2026-01.csv.gz",
    "https://download.db-ip.com/free/dbip-country-lite-2025-12.csv.gz",
  ]);
  assert.equal(f.index.lookup("192.0.0.0"), "DE");
  assert.equal(f.index.lookup("2001:db8::1"), "FR");
  const reloaded = f.open();
  await reloaded.ready;
  assert.equal(f.reqs.length, 2);
  assert.equal(reloaded.status().updateDue, true);
  assert.equal(reloaded.status().edition, "2025-12");
  assert.equal(await reloaded.change("remove", start.revision), false);
  f.respond(() => new Response("invalid"));
  assert.equal(
    await reloaded.change("update", reloaded.status().revision),
    false,
  );
  assert.equal(reloaded.status().problem, "file");
  assert.equal(f.index.lookup("192.0.0.0"), "DE");
  f.respond(() => new Response(new Uint8Array(sample())));
  assert.ok(await reloaded.change("update", reloaded.status().revision));
  assert.equal(reloaded.status().edition, "2026-01");
  assert.equal(reloaded.status().updateDue, false);
  assert.equal(reloaded.status().problem, null);
  assert.ok(await reloaded.change("remove", reloaded.status().revision));
  assert.equal(f.index.state, "off");
  assert.equal(f.resets(), 1);
  assert.deepEqual(
    await readdir(join(f.base, "system", "country-protection")),
    [],
  );
});
test("Netzfehler, unvollständige Dateien und zu große Daten lassen das Gerät ohne Zuordnung weiterlaufen", async (t) => {
  const f = await fixture(t);
  for (const fn of [
    () => {
      throw Error("offline");
    },
    () => new Response(null, { status: 503 }),
    () => new Response("a", { headers: { "content-length": "1000000000" } }),
    () => new Response(new Uint8Array(gzipSync("192.0.2.0,192.0.2.100,DE\n"))),
    () => new Response(new Uint8Array(gzipSync("x".repeat(100000)))),
  ]) {
    f.respond(fn);
    assert.equal(
      await f.service.change("install", f.service.status().revision),
      false,
    );
    assert.equal(f.index.state, "off");
    assert.equal(f.service.status().installed, false);
    assert.deepEqual(
      await readdir(join(f.base, "system", "country-protection")),
      [],
    );
  }
});
test("Manuelle Datei hat Vorrang. Kein Überschreiben und keine Umleitung durch Dateiverweise", async (t) => {
  const f = await fixture(t);
  const file = join(f.base, "local.csv");
  const source = "192.0.2.0,192.0.2.255,DE";
  await writeFile(file, source);
  const manual = f.open(file);
  await manual.ready;
  assert.equal(manual.status().mode, "custom");
  assert.equal(f.index.lookup("192.0.2.70"), "DE");
  assert.equal(await manual.change("install", manual.status().revision), false);
  await symlink(f.base, join(f.base, "system"), "dir");
  assert.equal(
    await f.service.change("install", f.service.status().revision),
    false,
  );
  assert.equal(f.service.status().problem, "storage");
  assert.equal(await readFile(file, "utf8"), source);
  assert.deepEqual(f.reqs, []);
});
