import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const bundledChromium = require("@sparticuz/chromium").default;
const { chromium } = require("playwright-core");
const source = fileURLToPath(new URL("../src/system/desktop/api/documentArchiveUploadQueue.js", import.meta.url));
const modulePath = "/documentArchiveUploadQueue.js";
let server, browser, origin;

before(async () => {
  server = createServer(async (req, res) => {
    if (new URL(req.url, "http://test").pathname === modulePath) {
      res.setHeader("Content-Type", "text/javascript"); res.end(await readFile(source));
    } else { res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><title>Upload queue test</title>"); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: await bundledChromium.executablePath(), headless: true, args: bundledChromium.args });
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});
async function pageFor(work) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin);
  try { return await work(page, context); }
  finally { await context.close(); }
}

test("real IndexedDB preserves document bytes and File metadata over an actual page reload", async () => pageFor(async page => {
  await page.evaluate(async () => {
    const { createDocumentArchiveUploadQueue } = await import("/documentArchiveUploadQueue.js");
    const queue = createDocumentArchiveUploadQueue("member-a");
    await queue.upsert([{ id: "00000000-0000-4000-8000-000000000001", displayName: "Mein Bericht", file: new File([new Uint8Array([0, 1, 200, 255])], "Bericht.pdf", { type: "application/pdf", lastModified: 123456 }) }]);
  });
  await page.reload();
  const restored = await page.evaluate(async () => {
    const { createDocumentArchiveUploadQueue } = await import("/documentArchiveUploadQueue.js");
    const queue = createDocumentArchiveUploadQueue("member-a");
    const [entry] = await queue.list();
    return { id: entry.id, displayName: entry.displayName, name: entry.file.name, type: entry.file.type, lastModified: entry.file.lastModified,
      file: entry.file instanceof File, bytes: [...new Uint8Array(await entry.file.arrayBuffer())] };
  });
  assert.deepEqual(restored, { id: "00000000-0000-4000-8000-000000000001", displayName: "Mein Bericht", name: "Bericht.pdf", type: "application/pdf", lastModified: 123456,
    file: true, bytes: [0, 1, 200, 255] });
}));

test("owner isolation, successful-file removal, atomic capacity limits and expiry preserve only unfinished jobs", async () => pageFor(async page => {
  const result = await page.evaluate(async () => {
    const { createDocumentArchiveUploadQueue } = await import("/documentArchiveUploadQueue.js");
    let clock = 1000;
    const alice = createDocumentArchiveUploadQueue("member-a", { now: () => clock, maxEntries: 2, maxBytes: 5, ttlMs: 100 });
    const bob = createDocumentArchiveUploadQueue("member-b");
    const entry = (number, bytes = "12") => ({ id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`, displayName: `Datei ${number}`, file: new File([bytes], `${number}.pdf`, { type: "application/pdf", lastModified: 100 }) });
    await alice.upsert([entry(1), entry(2)]);
    await bob.upsert([entry(3)]);
    clock = 1050;
    await alice.upsert([{ ...entry(2), displayName: "Geändert" }]);
    const retainedTime = (await alice.list()).find(row => row.id.endsWith("2")).createdAt;
    await alice.remove([entry(1).id]);
    let capacityCode;
    try { await alice.upsert([entry(1), entry(4, "12345")]); } catch (error) { capacityCode = error.code; }
    const afterRejectedBatch = (await alice.list()).map(row => row.displayName);
    clock = 1100;
    const expired = await alice.list();
    const bobNames = (await bob.list()).map(row => row.displayName);
    await bob.clear();
    return { retainedTime, capacityCode, afterRejectedBatch, expired: expired.length, bobNames, cleared: (await bob.list()).length };
  });
  assert.deepEqual(result, { retainedTime: 1000, capacityCode: "DOCUMENT_UPLOAD_QUEUE_FULL", afterRejectedBatch: ["Geändert"], expired: 0, bobNames: ["Datei 3"], cleared: 0 });
}));

test("invalid or corrupted local records never return partial data or another account's files", async () => pageFor(async page => {
  const result = await page.evaluate(async () => {
    const { createDocumentArchiveUploadQueue } = await import("/documentArchiveUploadQueue.js");
    const queue = createDocumentArchiveUploadQueue("member-a");
    let invalidCode, corruptCode;
    try { await queue.upsert([{ id: "not-an-upload-id", file: new File(["x"], "a.pdf"), displayName: "A" }]); } catch (error) { invalidCode = error.code; }
    await queue.upsert([{ id: "00000000-0000-4000-8000-000000000001", file: new File(["abc"], "a.pdf"), displayName: "A" }]);
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("bonni-document-upload-queue-v1", 1);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("uploads", "readwrite"), store = tx.objectStore("uploads");
        const get = store.get(JSON.stringify(["member-a", "00000000-0000-4000-8000-000000000001"]));
        get.onsuccess = () => store.put({ ...get.result, size: 999 });
        tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => { db.close(); reject(tx.error); };
      };
      request.onerror = () => reject(request.error);
    });
    try { await queue.list(); } catch (error) { corruptCode = error.code; }
    return { invalidCode, corruptCode, other: (await createDocumentArchiveUploadQueue("member-b").list()).length };
  });
  assert.deepEqual(result, { invalidCode: "DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT", corruptCode: "DOCUMENT_UPLOAD_QUEUE_CORRUPT", other: 0 });
}));

test("logout revokes a writer still opening IndexedDB and a later login cannot recover its old file", async () => pageFor(async page => {
  const result = await page.evaluate(async () => {
    const module = await import("/documentArchiveUploadQueue.js");
    let release, delayed = false;
    const factory = { open(name, version) {
      const actual = indexedDB.open(name, version), facade = {};
      for (const property of ["result", "transaction", "error"]) Object.defineProperty(facade, property, { get: () => actual[property] });
      actual.onupgradeneeded = event => facade.onupgradeneeded?.(event);
      actual.onerror = event => facade.onerror?.(event);
      actual.onblocked = event => facade.onblocked?.(event);
      actual.onsuccess = event => {
        if (!delayed) { delayed = true; release = () => facade.onsuccess?.(event); }
        else facade.onsuccess?.(event);
      };
      return facade;
    } };
    const old = module.createDocumentArchiveUploadQueue("member-a", { indexedDB: factory });
    const pending = old.upsert([{ id: "00000000-0000-4000-8000-000000000001", file: new File(["private"], "a.pdf"), displayName: "A" }]).then(() => "unexpected-success", error => error.code);
    while (!release) await new Promise(resolve => setTimeout(resolve, 0));
    await module.clearDocumentArchiveUploadQueues();
    release();
    const pendingCode = await pending;
    let oldCode;
    try { await old.list(); } catch (error) { oldCode = error.code; }
    return { pendingCode, oldCode, afterLogin: (await module.createDocumentArchiveUploadQueue("member-a").list()).length };
  });
  assert.deepEqual(result, { pendingCode: "DOCUMENT_UPLOAD_QUEUE_STALE", oldCode: "DOCUMENT_UPLOAD_QUEUE_STALE", afterLogin: 0 });
}));

test("logout in one real tab invalidates existing upload writers in another tab", async () => pageFor(async (first, context) => {
  const second = await context.newPage(); await second.goto(origin);
  await second.evaluate(async () => {
    const module = await import("/documentArchiveUploadQueue.js");
    window.queueModule = module; window.oldQueue = module.createDocumentArchiveUploadQueue("member-a");
    await window.oldQueue.upsert([{ id: "00000000-0000-4000-8000-000000000001", file: new File(["private"], "a.pdf"), displayName: "A" }]);
  });
  await first.evaluate(async () => (await import("/documentArchiveUploadQueue.js")).clearDocumentArchiveUploadQueues());
  await second.waitForFunction(async () => { try { await window.oldQueue.list(); return false; } catch (error) { return error.code === "DOCUMENT_UPLOAD_QUEUE_STALE"; } });
  const result = await second.evaluate(async () => {
    let code;
    try { await window.oldQueue.upsert([{ id: "00000000-0000-4000-8000-000000000002", file: new File(["late"], "late.pdf"), displayName: "Late" }]); } catch (error) { code = error.code; }
    return { code, remaining: (await window.queueModule.createDocumentArchiveUploadQueue("member-a").list()).length };
  });
  assert.deepEqual(result, { code: "DOCUMENT_UPLOAD_QUEUE_STALE", remaining: 0 });
}));

test("unavailable, blocked and stalled browser stores produce safe explicit errors", async () => pageFor(async page => {
  const result = await page.evaluate(async () => {
    const module = await import("/documentArchiveUploadQueue.js");
    const unavailable = module.createDocumentArchiveUploadQueue("member-a", { indexedDB: null });
    const blockedFactory = { open() { const request = {}; setTimeout(() => request.onblocked?.(), 0); return request; } };
    const stalledFactory = { open() { return {}; } };
    const cases = [unavailable, module.createDocumentArchiveUploadQueue("member-a", { indexedDB: blockedFactory }),
      module.createDocumentArchiveUploadQueue("member-a", { indexedDB: stalledFactory, openTimeoutMs: 10 })];
    const codes = [];
    for (const queue of cases) { try { await queue.list(); } catch (error) { codes.push(error.code); } }
    return { codes, sanitized: module.documentArchiveUploadQueueError(new Error("/private/file?token=hidden")) };
  });
  assert.deepEqual(result.codes, ["DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE", "DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE", "DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE"]);
  assert.equal(/private|hidden|token/u.test(result.sanitized), false);
}));
