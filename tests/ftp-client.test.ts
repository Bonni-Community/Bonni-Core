import assert from "node:assert/strict";
import { test } from "node:test";
import { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { createFtpClientTransport } from "../apps/backend/dist/system/routes/explorer/transfer/ftp-client.js";
import { TransferClientError, transferCapabilities, type TransferConfig } from "../apps/backend/dist/system/routes/explorer/transfer/transfer-contracts.js";
import { localFtpFixture } from "./fixtures/local-ftp-fixture.js";

const config = (port: number, changes: Partial<TransferConfig> = {}): TransferConfig => ({ name: "Dateiserver", server: "ftp.test", protocol: "ftp", mode: "manual",
  port, ftpsMode: "explicit", folder: "/vault", readOnly: false, allowInsecure: true, hostFingerprint: "",
  credentials: { username: "Synthetic-Ftp-User", password: "Synthetic-Ftp-Password" }, ...changes });
const lookup = async () => [{ address: "127.0.0.1", family: 4 }];
const fixtureTransport = (ca?: Buffer) => createFtpClientTransport({ lookup, testOnly: { allowLoopback: true, ...(ca ? { ca } : {}) }, timeoutMs: 2000 });

test("actual loopback FTP performs bounded list/download/create/staged upload/rename/file delete/empty RMD", async t => {
  const fixture = await localFtpFixture(t), transport = fixtureTransport(), connection = config(fixture.port);
  assert.equal((await transport.probe(connection)).ok, true);
  assert.deepEqual(await transport.list(connection, ""), [{ name: "Beleg.txt", path: "Beleg.txt", type: "file", size: 8, modifiedAt: "2026-12-18T12:00:00.000Z" }]);
  assert.deepEqual(await transport.download(connection, "Beleg.txt"), Buffer.from("Beispiel"));
  await transport.mkdir(connection, "Ordner");
  const name = 'Ordner/Beleg; "#.txt'; await transport.upload(connection, name, Buffer.from([0, 1, 255]));
  assert.deepEqual(fixture.files.get(`/vault/${name}`)?.bytes, Buffer.from([0, 1, 255]));
  const stores = fixture.commands.filter(item => item.command === "STOR"); assert.equal(stores.length, 1); assert.match(stores[0]!.argument, /^\/vault\/Ordner\/\.bonni-upload-[0-9a-f-]+$/u);
  await assert.rejects(transport.upload(connection, name, Buffer.from("do not overwrite")), { code: "TRANSFER_TARGET_EXISTS" });
  assert.equal(fixture.commands.filter(item => item.command === "STOR").length, 1);
  await transport.rename(connection, name, "Ordner/Neu.txt");
  await assert.rejects(transport.rename(connection, "Ordner/Neu.txt", "Beleg.txt"), { code: "TRANSFER_TARGET_EXISTS" });
  await assert.rejects(transport.remove(connection, "Ordner", "directory"), { code: "TRANSFER_DIRECTORY_NOT_EMPTY" });
  await transport.remove(connection, "Ordner/Neu.txt", "file"); await transport.remove(connection, "Ordner", "directory");
  assert.equal(fixture.files.has("/vault/Ordner"), false); assert.deepEqual(fixture.files.get("/vault/Beleg.txt")?.bytes, Buffer.from("Beispiel"));
  assert.ok(fixture.commands.every(item => !["PORT", "EPRT", "STOU", "APPE"].includes(item.command)));
  assert.equal(transferCapabilities(connection).atomicNoReplace, false, "FTP's prechecked RNTO is explicitly not an atomic no-replace contract");
});

test("FTP second absence check prevents observed concurrent collisions and cleans only its staging file", async t => {
  const fixture = await localFtpFixture(t, { afterStore(files) { files.set("/vault/Nebenbei.txt", { type: "file", bytes: Buffer.from("concurrent file") }); } });
  const transport = fixtureTransport();
  await assert.rejects(transport.upload(config(fixture.port), "Nebenbei.txt", Buffer.from("upload")), { code: "TRANSFER_TARGET_EXISTS" });
  assert.deepEqual(fixture.files.get("/vault/Nebenbei.txt")?.bytes, Buffer.from("concurrent file"));
  assert.equal([...fixture.files.keys()].filter(name => name.includes(".bonni-upload-")).length, 0);
  const deletes = fixture.commands.filter(item => item.command === "DELE"); assert.equal(deletes.length, 1); assert.match(deletes[0]!.argument, /^\/vault\/\.bonni-upload-[0-9a-f-]+$/u);
  assert.equal(fixture.commands.filter(item => item.command === "RNTO").length, 0);
});

for (const mode of ["explicit", "implicit"] as const) test(`actual loopback ${mode} FTPS authenticates and transfers only over verified TLS`, async t => {
  const fixture = await localFtpFixture(t, { mode }), transport = fixtureTransport(fixture.ca), connection = config(fixture.port, { protocol: "ftps", ftpsMode: mode, allowInsecure: false });
  assert.equal((await transport.probe(connection)).ok, true);
  assert.equal((await transport.list(connection, "")).length, 1);
  assert.deepEqual(await transport.download(connection, "Beleg.txt"), Buffer.from("Beispiel"));
  await transport.upload(connection, "Neu.txt", Buffer.from("TLS")); assert.deepEqual(fixture.files.get("/vault/Neu.txt")?.bytes, Buffer.from("TLS"));
  assert.ok(fixture.commands.filter(item => ["USER", "PASS"].includes(item.command)).every(item => item.encrypted));
  assert.ok(fixture.dataEncryption.length > 0 && fixture.dataEncryption.every(Boolean));
  assert.ok(fixture.commands.some(item => item.command === "PROT" && item.argument === "P"));
  assert.ok(fixture.commands.every(item => !["PORT", "EPRT"].includes(item.command)));
});

test("FTPS validates the original hostname and CA, and never falls back to plaintext on TLS refusal", async t => {
  const secure = await localFtpFixture(t, { mode: "explicit" });
  await assert.rejects(fixtureTransport().probe(config(secure.port, { protocol: "ftps", allowInsecure: false })), { code: "TRANSFER_TLS_FAILED" });
  assert.ok(!secure.commands.some(item => item.command === "USER"));
  await assert.rejects(fixtureTransport(secure.ca).probe(config(secure.port, { protocol: "ftps", server: "wrong.test", allowInsecure: false })), { code: "TRANSFER_TLS_FAILED" });
  assert.ok(!secure.commands.some(item => item.command === "USER"));
  const plain = await localFtpFixture(t);
  await assert.rejects(fixtureTransport().probe(config(plain.port, { protocol: "ftps", allowInsecure: false })), { code: "TRANSFER_PROTOCOL_FAILED" });
  assert.ok(!plain.commands.some(item => item.command === "USER" || item.command === "PASS"));
  await assert.rejects(fixtureTransport().probe(config(plain.port, { allowInsecure: false })), { code: "TRANSFER_INSECURE_NOT_CONFIRMED" });
  const noProtectedData = await localFtpFixture(t, { mode: "explicit", rejectProt: true });
  await assert.rejects(fixtureTransport(noProtectedData.ca).list(config(noProtectedData.port, { protocol: "ftps", allowInsecure: false }), ""), TransferClientError);
  assert.equal(noProtectedData.dataEncryption.length, 0); assert.ok(!noProtectedData.commands.some(item => item.command === "PROT" && item.argument === "C"));
});

test("passive fallback stays at the pinned control IP and rejects bounce hosts or invalid ports", async t => {
  const fallback = await localFtpFixture(t, { rejectEpsv: true });
  assert.equal((await fixtureTransport().list(config(fallback.port), "")).length, 1); assert.ok(fallback.commands.some(item => item.command === "PASV"));
  const bounce = await localFtpFixture(t, { rejectEpsv: true, pasvHost: "169.254.169.254" });
  await assert.rejects(fixtureTransport().list(config(bounce.port), ""), { code: "TRANSFER_HOST_FORBIDDEN" }); assert.equal(bounce.dataEncryption.length, 0);
  const invalid = await localFtpFixture(t, { malformedEpsv: true });
  await assert.rejects(fixtureTransport().list(config(invalid.port), ""), { code: "TRANSFER_RESPONSE_INVALID" }); assert.equal(invalid.dataEncryption.length, 0);
});

test("links are visible but never traversed, read or mutated; root aliases fail closed", async t => {
  const fixture = await localFtpFixture(t), transport = fixtureTransport(), connection = config(fixture.port);
  fixture.files.set("/vault/Link", { type: "symlink", bytes: Buffer.alloc(0) });
  assert.equal((await transport.list(connection, "")).find(entry => entry.name === "Link")?.type, "symlink");
  for (const work of [() => transport.list(connection, "Link/inner"), () => transport.download(connection, "Link"), () => transport.rename(connection, "Link", "Elsewhere"),
    () => transport.remove(connection, "Link", "file"), () => transport.remove(connection, "Link", "directory"), () => transport.upload(connection, "Link/new", Buffer.from("x"))]) await assert.rejects(work(), { code: "TRANSFER_SYMLINK_UNSUPPORTED" });
  assert.ok(!fixture.commands.some(item => ["RETR", "STOR", "DELE", "RMD", "RNFR", "RNTO"].includes(item.command)));
  const alias = await localFtpFixture(t, { pwdAlias: "/outside" });
  await assert.rejects(fixtureTransport().probe(config(alias.port)), { code: "TRANSFER_PATH_INVALID" });
});

test("read-only, masks, traversal, control injection and unapproved host policies stop before connection", async t => {
  const fixture = await localFtpFixture(t), transport = fixtureTransport(), readOnly = config(fixture.port, { readOnly: true });
  for (const work of [() => transport.mkdir(readOnly, "a"), () => transport.upload(readOnly, "a", Buffer.from("x")), () => transport.rename(readOnly, "a", "b"), () => transport.remove(readOnly, "a", "file")]) await assert.rejects(work(), { code: "TRANSFER_READ_ONLY" });
  for (const value of ["", "/absolute", "../outside", "a/../b", "a\\b", "*.txt", "?.txt", "[a].txt", "a\r\nDELE other", "a\0b"])
    await assert.rejects(transport.download(config(fixture.port), value), { code: "TRANSFER_PATH_INVALID" });
  const strict = createFtpClientTransport({ lookup });
  await assert.rejects(strict.probe(config(fixture.port)), { code: "TRANSFER_HOST_FORBIDDEN" });
  const injection = { ...config(fixture.port), testOnly: { allowLoopback: true } };
  await assert.rejects(strict.probe(injection), { code: "TRANSFER_HOST_FORBIDDEN" });
  assert.equal(fixture.commands.length, 0);
});

test("file length, stream/listing limits and raw server errors cannot become successful downloads", async t => {
  const short = await localFtpFixture(t, { downloadBytes: Buffer.from("short") });
  await assert.rejects(fixtureTransport().download(config(short.port), "Beleg.txt"), { code: "TRANSFER_PRECONDITION_FAILED" });
  const oversized = await localFtpFixture(t, { downloadBytes: Buffer.alloc(17) });
  const limited = createFtpClientTransport({ lookup, testOnly: { allowLoopback: true }, maxFileBytes: 16 });
  await assert.rejects(limited.download(config(oversized.port), "Beleg.txt"), { code: "TRANSFER_FILE_TOO_LARGE" });
  const listing = await localFtpFixture(t, { listing: "x".repeat(257) });
  await assert.rejects(createFtpClientTransport({ lookup, testOnly: { allowLoopback: true }, maxListingBytes: 256 }).list(config(listing.port), ""), { code: "TRANSFER_OUTPUT_LIMIT" });
  const entries = Array.from({ length: 5001 }, (_, index) => `type=file;size=0;modify=20261218120000; file-${index}\r\n`).join("");
  const count = await localFtpFixture(t, { listing: entries });
  await assert.rejects(fixtureTransport().list(config(count.port), ""), { code: "TRANSFER_OUTPUT_LIMIT" });
  const auth = await localFtpFixture(t);
  await assert.rejects(fixtureTransport().probe(config(auth.port, { credentials: { username: "Synthetic-User", password: "wrong-secret-must-not-leak" } })), error => {
    assert.ok(error instanceof TransferClientError); assert.equal(error.code, "TRANSFER_AUTH_FAILED"); assert.ok(!JSON.stringify(error).includes("wrong-secret")); return true;
  });
});

test("operation deadline and concurrency destroy pending passive sockets and prevent late connects", async t => {
  const fixture = await localFtpFixture(t), created: Socket[] = [];
  let factoryCalls = 0, delayedConnects = 0;
  const transport = createFtpClientTransport({ lookup, timeoutMs: 100, maxConcurrent: 1, testOnly: { allowLoopback: true, socketFactory() {
    const socket = new Socket(); created.push(socket); factoryCalls++;
    if (factoryCalls > 1) {
      const original = socket.connect;
      Object.defineProperty(socket, "connect", { value: (...args: unknown[]) => {
        setTimeout(() => { if (!socket.destroyed) { delayedConnects++; Reflect.apply(original, socket, args); } }, 180); return socket;
      } });
    }
    return socket;
  } } });
  const first = transport.list(config(fixture.port), "");
  await assert.rejects(transport.probe(config(fixture.port)), { code: "TRANSFER_BUSY" });
  await assert.rejects(first, { code: "TRANSFER_TIMEOUT" });
  await delay(220); assert.ok(created.length >= 2); assert.ok(created.every(socket => socket.destroyed)); assert.equal(delayedConnects, 0); assert.equal(fixture.dataEncryption.length, 0);
  assert.ok(!fixture.commands.some(item => item.command === "MLSD" || item.command === "RETR" || item.command === "STOR"));
  const hanging = await localFtpFixture(t, { hangGreeting: true });
  await assert.rejects(createFtpClientTransport({ lookup, timeoutMs: 30, testOnly: { allowLoopback: true } }).probe(config(hanging.port)), { code: "TRANSFER_TIMEOUT" });
});
