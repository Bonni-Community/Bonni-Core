import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from "node:child_process";
import { createSmbClientTransport, normalizeSmbConfig, normalizeSmbRelativePath, type SmbClientOptions } from "../apps/backend/dist/system/routes/explorer/smb/smb-client.js";
import { SmbClientError, type SmbConfig } from "../apps/backend/dist/system/routes/explorer/smb/smb-contracts.js";

const config = (changes: Partial<SmbConfig> = {}): SmbConfig => ({ name: "NAS", server: "nas.example.test", share: "Verein", mode: "auto", port: 445,
  protocol: "auto", folder: "Gemeinsam", protection: "sign", readOnly: false,
  credentials: { username: "SMB-ONLY-TEST-USER", password: "SMB-ONLY-TEST-PASSWORD", domain: "TESTDOMAIN" }, ...changes });
type Reply = { stdout?: string | Buffer; stderr?: string; code?: number; hang?: boolean };
type Call = { command: string; args: string[]; options: SpawnOptionsWithoutStdio; child: FakeChild };
class FakeChild extends EventEmitter {
  stdin = new PassThrough(); stdout = new PassThrough(); stderr = new PassThrough();
  signals: Array<NodeJS.Signals | number | undefined> = [];
  closed = false;
  kill(signal?: NodeJS.Signals | number) { this.signals.push(signal); this.close(null); return true; }
  close(code: number | null) { if (!this.closed) { this.closed = true; queueMicrotask(() => this.emit("close", code)); } }
}
async function fixture(t: TestContext, handler: (call: Call) => Reply | Promise<Reply> = () => ({}), options: SmbClientOptions = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "bonni-smb-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls: Call[] = [], failures: unknown[] = [];
  const transport = createSmbClientTransport({ temporaryRoot: directory, timeoutMs: 2000,
    policy: { trustServerReferrals: true }, lookup: async () => [{ address: "192.168.10.15", family: 4 }], localAddresses: () => [],
    ...options,
    spawn(command, args, settings) {
      const child = new FakeChild(), call = { command, args, options: settings, child }; calls.push(call);
      queueMicrotask(async () => {
        try {
          const reply = await handler(call);
          if (reply.hang || child.closed) return;
          if (reply.stdout !== undefined) child.stdout.write(reply.stdout);
          if (reply.stderr) child.stderr.write(reply.stderr);
          child.close(reply.code ?? 0);
        } catch (error) { failures.push(error); child.emit("error", error); }
      });
      return child as unknown as ChildProcessWithoutNullStreams;
    },
  });
  t.after(() => assert.deepEqual(failures, [], "Fake process assertions must pass"));
  return { transport, calls, directory };
}
const commandOf = (call: Call | undefined): string => {
  assert.ok(call); const command = call.args[call.args.indexOf("-c") + 1]; assert.ok(typeof command === "string"); return command;
};

test("SMB requires explicit operator referral trust before DNS, temp files or any process", async t => {
  let resolutions = 0;
  const { transport, calls, directory } = await fixture(t, () => ({}), { policy: { trustServerReferrals: false }, lookup: async () => { resolutions++; return []; } });
  assert.deepEqual(await transport.health(), { available: false, client: "smbclient", version: null, code: "SMB_REFERRAL_POLICY_REQUIRED" });
  await assert.rejects(transport.probe(config()), { code: "SMB_REFERRAL_POLICY_REQUIRED", statusCode: 503 });
  assert.equal(calls.length, 0); assert.equal(resolutions, 0); assert.deepEqual(await readdir(directory), []);
  const input = { ...config(), trustServerReferrals: true, policy: { trustServerReferrals: true } };
  await assert.rejects(transport.probe(input), { code: "SMB_REFERRAL_POLICY_REQUIRED" });
});

test("Samba subprocess uses protected ephemeral auth, pinned IP, safe defaults and no credential environment", async t => {
  const old = process.env.PASSWD; process.env.PASSWD = "PARENT-SECRET-MUST-NOT-BE-INHERITED";
  t.after(() => { if (old === undefined) delete process.env.PASSWD; else process.env.PASSWD = old; });
  let authPath = "", tempPath = "";
  const { transport, calls, directory } = await fixture(t, async call => {
    assert.equal(call.command, "/usr/bin/smbclient"); assert.equal(call.options.shell, false);
    tempPath = String(call.options.cwd); authPath = call.args[call.args.indexOf("-A") + 1]!;
    assert.equal((await stat(tempPath)).mode & 0o777, 0o700); assert.equal((await stat(authPath)).mode & 0o777, 0o600);
    assert.equal(await readFile(authPath, "utf8"), "username = SMB-ONLY-TEST-USER\npassword = SMB-ONLY-TEST-PASSWORD\ndomain = TESTDOMAIN\n");
    assert.equal(call.args[call.args.indexOf("-I") + 1], "192.168.10.15");
    assert.ok(call.args.includes("--option=client min protocol=SMB2_02")); assert.ok(call.args.includes("--option=client max protocol=SMB3"));
    assert.ok(call.args.includes("--client-protection=sign")); assert.ok(call.args.includes("--use-kerberos=off"));
    assert.ok(call.args.includes("--configfile=/dev/null")); assert.equal(commandOf(call), 'cd "\\Gemeinsam"');
    const processText = JSON.stringify({ args: call.args, env: call.options.env });
    for (const secret of [config().credentials.username, config().credentials.password, config().credentials.domain, process.env.PASSWD!]) assert.ok(!processText.includes(secret));
    assert.deepEqual(Object.keys(call.options.env!).sort(), ["HOME", "LANG", "LC_ALL", "PATH", "TZ"]);
    return {};
  });
  const result = await transport.probe(config()); assert.equal(result.ok, true); assert.ok(!Number.isNaN(Date.parse(result.checkedAt)));
  assert.equal(calls.length, 1); assert.deepEqual(await readdir(directory), []);
  await assert.rejects(stat(authPath), { code: "ENOENT" }); await assert.rejects(stat(tempPath), { code: "ENOENT" });
});

test("configuration and path validation reject protocols, traversal and Samba command/mask syntax", () => {
  const normalized = normalizeSmbConfig(config({ mode: "manual", port: 1445, protocol: "smb3", protection: "encrypt", folder: "A\\B" }));
  assert.equal(normalized.folder, "A/B"); assert.equal(normalized.port, 1445);
  assert.equal(normalizeSmbRelativePath("Ein Ordner\\Datei ü.txt"), "Ein Ordner/Datei ü.txt");
  assert.equal(normalizeSmbRelativePath(""), "");
  for (const value of ["/absolute", "\\absolute", "..", "a/../b", "a/./b", "a//b", "a/", "a;quit", 'a"b', "a'b", "a\nb", "a\rb", "a\0b", "*.txt", "?.txt", "[a].txt", "file:stream", "name. ", " "])
    assert.throws(() => normalizeSmbRelativePath(value), SmbClientError, value);
  for (const value of [{ protocol: "nt1" }, { protocol: "SMB1" }, { protection: "off" }, { port: 0 }, { port: 65536 }, { port: "445" },
    { server: "smb://nas/share" }, { server: "name@nas" }, { server: "nas:445" }, { server: "nas/share" }, { share: "a/b" }])
    assert.throws(() => normalizeSmbConfig({ ...config(), ...value }), SmbClientError);
  for (const username of ["x\ny", "x\ry", "x\0y", " edge "]) assert.throws(() => normalizeSmbConfig({ ...config(), credentials: { ...config().credentials, username } }), { code: "SMB_CREDENTIAL_UNSUPPORTED" });
});

test("host policy allows the NAS LAN address and ULA while rejecting mixed DNS, metadata and public plaintext", async t => {
  for (const server of ["0.0.0.0", "127.0.0.1", "169.254.169.254", "224.0.0.1", "100.100.100.200", "::", "::1", "::ffff:127.0.0.1", "fe80::1", "ff02::1", "8.8.8.8"]) {
    const { transport, calls } = await fixture(t);
    await assert.rejects(transport.probe(config({ server })), { code: "SMB_HOST_FORBIDDEN" }); assert.equal(calls.length, 0);
  }
  const mixed = await fixture(t, () => ({}), { lookup: async () => [{ address: "192.168.1.2", family: 4 }, { address: "127.0.0.1", family: 4 }] });
  await assert.rejects(mixed.transport.probe(config()), { code: "SMB_HOST_FORBIDDEN" }); assert.equal(mixed.calls.length, 0);
  const nas = await fixture(t, () => ({}), { localAddresses: () => ["192.168.1.2", "fd00::1"] });
  await nas.transport.probe(config({ server: "192.168.1.2" })); await nas.transport.probe(config({ server: "fd00::1" })); assert.equal(nas.calls.length, 2);
  const selfDenied = await fixture(t, () => ({}), { policy: { trustServerReferrals: true, allowSameHost: false }, localAddresses: () => ["192.168.1.2"] });
  await assert.rejects(selfDenied.transport.probe(config({ server: "192.168.1.2" })), { code: "SMB_HOST_FORBIDDEN" });
  await assert.rejects(selfDenied.transport.probe(config({ server: "::ffff:192.168.1.2" })), { code: "SMB_HOST_FORBIDDEN" });
  const internet = await fixture(t, () => ({}), { policy: { trustServerReferrals: true, allowPublicHosts: true } });
  await assert.rejects(internet.transport.probe(config({ server: "8.8.8.8" })), { code: "SMB_HOST_FORBIDDEN" });
  await internet.transport.probe(config({ server: "8.8.8.8", protection: "encrypt" }));
});

test("manual settings constrain protocol and port, health checks only the local client", async t => {
  let lookups = 0;
  const { transport, calls } = await fixture(t, call => call.args.includes("--version") ? { stdout: "Version 4.22.1-Debian\n" } : {},
    { lookup: async () => { lookups++; return [{ address: "10.20.30.40", family: 4 }]; } });
  assert.deepEqual(await transport.health(), { available: true, client: "smbclient", version: "4.22.1-Debian" }); assert.equal(lookups, 0);
  for (const protocol of ["smb2", "smb3"] as const) await transport.probe(config({ mode: "manual", protocol, port: 1445, protection: "encrypt" }));
  assert.ok(calls[1]!.args.includes("--option=client min protocol=SMB2_02")); assert.ok(calls[1]!.args.includes("--option=client max protocol=SMB2_10"));
  assert.ok(calls[2]!.args.includes("--option=client min protocol=SMB3_00")); assert.ok(calls[2]!.args.includes("--option=client max protocol=SMB3"));
  assert.equal(calls[2]!.args[calls[2]!.args.indexOf("-p") + 1], "1445"); assert.equal(lookups, 2);
});

test("listing parses bounded C-locale records, keeps provider paths and rejects ambiguous output", async t => {
  const output = "  .                                   D        0  Fri Dec 18 12:00:00 2026\n  ..                                  D        0  Fri Dec 18 12:00:00 2026\n  Bilder                              D        0  Fri Dec 18 12:00:00 2026\n  Beleg Januar.pdf                    A     1536  Fri Dec 18 12:00:00 2026\n\n\t1000 blocks of size 1024. 800 blocks available\n";
  const { transport, calls } = await fixture(t, () => ({ stdout: output }));
  assert.deepEqual(await transport.list(config(), "Eingang"), [
    { name: "Bilder", path: "Eingang/Bilder", type: "directory", size: 0, modifiedAt: "2026-12-18T12:00:00.000Z" },
    { name: "Beleg Januar.pdf", path: "Eingang/Beleg Januar.pdf", type: "file", size: 1536, modifiedAt: "2026-12-18T12:00:00.000Z" },
  ]);
  assert.equal(commandOf(calls[0]), 'ls "\\Gemeinsam\\Eingang\\*"'); assert.ok(!calls[0]!.args.includes("-E"));
  const invalid = await fixture(t, () => ({ stdout: "  a;quit A 1 Fri Dec 18 12:00:00 2026\n" }));
  await assert.rejects(invalid.transport.list(config(), ""), { code: "SMB_NAME_UNSUPPORTED" });
  const malformed = await fixture(t, () => ({ stdout: "unrecognized format\n" }));
  await assert.rejects(malformed.transport.list(config(), ""), { code: "SMB_LISTING_INVALID" });
});

test("binary downloads keep bytes separate from diagnostics and enforce the byte limit", async t => {
  const contents = Buffer.from([0, 1, 255, 17, 0, 4]);
  const { transport, calls, directory } = await fixture(t, () => ({ stdout: contents, stderr: "getting file (6 bytes)\n" }));
  assert.deepEqual(await transport.download(config(), "Bilder/a.bin"), contents);
  assert.equal(commandOf(calls[0]), 'get "\\Gemeinsam\\Bilder\\a.bin" "-"'); assert.ok(calls[0]!.args.includes("-E")); assert.deepEqual(await readdir(directory), []);
  const limited = await fixture(t, () => ({ stdout: Buffer.alloc(17) }), { maxFileBytes: 16 });
  await assert.rejects(limited.transport.download(config(), "a.bin"), { code: "SMB_FILE_TOO_LARGE" });
  assert.ok(limited.calls[0]!.child.signals.includes("SIGTERM")); assert.deepEqual(await readdir(limited.directory), []);
});

test("uploads stage privately then rename without overwrite and clean only the staging name on collision", async t => {
  const contents = Buffer.from("test bytes");
  const successful = await fixture(t, async call => {
    if (commandOf(call).startsWith("put ")) {
      const local = path.join(String(call.options.cwd), "upload");
      assert.deepEqual(await readFile(local), contents); assert.equal((await stat(local)).mode & 0o777, 0o600);
    }
    return {};
  });
  await successful.transport.upload(config(), "Ordner/Ziel.txt", contents);
  assert.equal(successful.calls.length, 2);
  const put = commandOf(successful.calls[0]), rename = commandOf(successful.calls[1]);
  assert.match(put, /put ".*\/upload" "\\Gemeinsam\\Ordner\\\.bonni-upload-[0-9a-f-]+"$/u);
  const stage = put.match(/ ("\\Gemeinsam\\Ordner\\\.bonni-upload-[0-9a-f-]+")$/u)![1]!;
  assert.equal(rename, `rename ${stage} "\\Gemeinsam\\Ordner\\Ziel.txt"`);
  // A random UUID may contain "-f". Only a standalone option requests overwriting.
  assert.doesNotMatch(rename, /(?:^|\s)-f(?:\s|$)/u);
  assert.deepEqual(await readdir(successful.directory), []);
  const collision = await fixture(t, call => commandOf(call).startsWith("rename ") ? { code: 1, stderr: "NT_STATUS_OBJECT_NAME_COLLISION" } : {});
  await assert.rejects(collision.transport.upload(config(), "Ziel.txt", contents), { code: "SMB_TARGET_EXISTS" });
  assert.equal(collision.calls.length, 3); assert.match(commandOf(collision.calls[2]), /^del "\\Gemeinsam\\\.bonni-upload-[0-9a-f-]+"$/u);
  assert.ok(!commandOf(collision.calls[2]).includes("Ziel.txt"));
  const failedPut = await fixture(t, () => ({ code: 1, stderr: "NT_STATUS_ACCESS_DENIED" }));
  await assert.rejects(failedPut.transport.upload(config(), "Ziel.txt", contents), { code: "SMB_ACCESS_DENIED" });
  assert.equal(failedPut.calls.length, 1);
});

test("mutations are rooted, nonrecursive, read-only aware and never expose generic commands", async t => {
  const { transport, calls } = await fixture(t);
  await transport.mkdir(config(), "Ordner"); await transport.rename(config(), "Alt.txt", "Neu.txt");
  await transport.remove(config(), "Ordner", "directory"); await transport.remove(config(), "Neu.txt", "file");
  assert.deepEqual(calls.map(commandOf), ['mkdir "\\Gemeinsam\\Ordner"', 'rename "\\Gemeinsam\\Alt.txt" "\\Gemeinsam\\Neu.txt"', 'rmdir "\\Gemeinsam\\Ordner"', 'del "\\Gemeinsam\\Neu.txt"']);
  const count = calls.length;
  for (const operation of [() => transport.mkdir(config({ readOnly: true }), "Ordner"), () => transport.remove(config({ readOnly: true }), "a", "file"),
    () => transport.rename(config({ readOnly: true }), "a", "b"), () => transport.upload(config({ readOnly: true }), "a", Buffer.from("a"))]) await assert.rejects(operation(), { code: "SMB_READ_ONLY" });
  for (const value of ["", "..", "*", 'file";quit']) await assert.rejects(transport.remove(config(), value, "file"), SmbClientError);
  assert.equal(calls.length, count); assert.equal("command" in transport, false);
});

test("timeouts, output limits, concurrency and raw Samba errors stay bounded and sanitized", async t => {
  const timeout = await fixture(t, () => ({ hang: true }), { timeoutMs: 10, maxConcurrent: 1 });
  const first = timeout.transport.probe(config());
  await assert.rejects(timeout.transport.probe(config()), { code: "SMB_BUSY" });
  await assert.rejects(first, { code: "SMB_TIMEOUT", retryWithManual: true }); assert.deepEqual(await readdir(timeout.directory), []);
  const tooMuch = await fixture(t, () => ({ stdout: "x".repeat(257) }), { maxOutputBytes: 256 });
  await assert.rejects(tooMuch.transport.list(config(), ""), { code: "SMB_OUTPUT_LIMIT" });
  const unsafe = "NT_STATUS_LOGON_FAILURE secret=SMB-ONLY-TEST-PASSWORD user=SMB-ONLY-TEST-USER";
  const failure = await fixture(t, () => ({ code: 1, stderr: unsafe }));
  await assert.rejects(failure.transport.probe(config()), error => {
    assert.ok(error instanceof SmbClientError); assert.equal(error.code, "SMB_AUTH_FAILED"); assert.equal(error.retryWithManual, true);
    assert.ok(!error.message.includes("TEST-PASSWORD")); assert.ok(!JSON.stringify(error).includes("TEST-USER")); return true;
  });
  assert.deepEqual(await readdir(failure.directory), []);
});
