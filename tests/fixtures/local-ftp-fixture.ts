import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createServer as tcpServer, type Socket, type Server as TcpServer } from "node:net";
import { createServer as tlsServer, createSecureContext, TLSSocket, type Server as TlsServer } from "node:tls";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type FtpFixtureFile = { type: "file" | "directory" | "symlink"; bytes: Buffer };
export type FtpFixtureCommand = { command: string; argument: string; encrypted: boolean };
export type FtpFixtureOptions = {
  mode?: "ftp" | "explicit" | "implicit"; rejectEpsv?: boolean; pasvHost?: string; malformedEpsv?: boolean;
  rejectProt?: boolean; hangGreeting?: boolean; greeting?: string; listing?: string; downloadBytes?: Buffer;
  pwdAlias?: string; afterStore?: (files: Map<string, FtpFixtureFile>, storedPath: string) => void;
};

/** Local, in-memory test server only. It never opens a non-loopback listener or reads real user files. */
export async function localFtpFixture(t: TestContext, options: FtpFixtureOptions = {}) {
  const mode = options.mode || "ftp", commands: FtpFixtureCommand[] = [], failures: unknown[] = [];
  const files = new Map<string, FtpFixtureFile>([["/vault", { type: "directory", bytes: Buffer.alloc(0) }],
    ["/vault/Beleg.txt", { type: "file", bytes: Buffer.from("Beispiel") }]]);
  const sockets = new Set<Socket>(), servers = new Set<TcpServer | TlsServer>();
  const dataEncryption: boolean[] = [];
  let key: Buffer | undefined, ca: Buffer | undefined, temporary = "";
  if (mode !== "ftp") {
    temporary = await mkdtemp(path.join(tmpdir(), "bonni-ftp-tls-test-"));
    const keyFile = path.join(temporary, "key.pem"), certFile = path.join(temporary, "cert.pem");
    await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=ftp.test",
      "-addext", "subjectAltName=DNS:ftp.test", "-keyout", keyFile, "-out", certFile], { timeout: 15_000 });
    [key, ca] = await Promise.all([readFile(keyFile), readFile(certFile)]);
  }
  const secureContext = key && ca ? createSecureContext({ key, cert: ca }) : undefined;
  const track = (socket: Socket) => { sockets.add(socket); socket.on("error", () => undefined); socket.on("close", () => sockets.delete(socket)); return socket; };
  function connection(initial: Socket, implicit: boolean) {
    let control = track(initial), encrypted = implicit, cwd = "/", pendingRename = "";
    let buffer = "", chain = Promise.resolve(), passive: TcpServer | TlsServer | undefined, pendingData: Promise<Socket> | undefined;
    const send = (value: string) => { if (!control.destroyed) control.write(`${value}\r\n`); };
    const absolute = (name: string) => path.posix.resolve(cwd, name);
    async function passiveServer() {
      if (passive?.listening) passive.close();
      pendingData = new Promise<Socket>(resolve => {
        const accept = (socket: Socket) => { track(socket); dataEncryption.push("encrypted" in socket); resolve(socket); };
        passive = encrypted ? tlsServer({ key: key!, cert: ca! }, accept) : tcpServer(accept);
        passive.on("error", error => { if (!control.destroyed) failures.push(error); });
        if ("setSecureContext" in passive) passive.on("tlsClientError", () => undefined);
        servers.add(passive);
      });
      await new Promise<void>(resolve => passive!.listen(0, "127.0.0.1", resolve));
      const address = passive!.address(); assert.ok(address && typeof address === "object"); return address.port;
    }
    async function transfer(body: Buffer) {
      if (!pendingData) { send("425 Use passive mode"); return; }
      send("150 Opening data connection"); const socket = await pendingData;
      socket.end(body, () => { send("226 Transfer complete"); if (passive?.listening) passive.close(); }); pendingData = undefined;
    }
    function attach(socket: Socket) { socket.setEncoding("utf8"); socket.on("data", onData); }
    async function execute(line: string) {
      const index = line.indexOf(" "), command = (index < 0 ? line : line.slice(0, index)).toUpperCase(), argument = index < 0 ? "" : line.slice(index + 1);
      commands.push({ command, argument, encrypted });
      switch (command) {
        case "AUTH": {
          if (mode !== "explicit" || encrypted || argument !== "TLS") { send("502 AUTH TLS unavailable"); return; }
          control.removeListener("data", onData); buffer = "";
          await new Promise<void>((resolve, reject) => control.write("234 Ready for TLS\r\n", error => error ? reject(error) : resolve()));
          control = track(new TLSSocket(control, { isServer: true, secureContext: secureContext! })); encrypted = true; attach(control); return;
        }
        case "USER": send("331 Password required"); return;
        case "PASS": send(argument === "Synthetic-Ftp-Password" ? "230 Logged in" : "530 Authentication failed"); return;
        case "FEAT": send("211-Features\r\n MLST type*;size*;modify*;\r\n UTF8\r\n211 End"); return;
        case "OPTS": case "TYPE": case "STRU": send("200 OK"); return;
        case "PBSZ": send(encrypted ? "200 PBSZ accepted" : "503 TLS required"); return;
        case "PROT": send(encrypted && argument === "P" && !options.rejectProt ? "200 Protected data accepted" : "534 Protected data unavailable"); return;
        case "PWD": send(`257 "${options.pwdAlias || cwd}" is current directory`); return;
        case "CWD": {
          const target = absolute(argument), entry = files.get(target);
          if (target !== "/" && entry?.type !== "directory") { send("550 Not a directory"); return; }
          cwd = target; send("250 Directory changed"); return;
        }
        case "EPSV": {
          if (options.rejectEpsv) { send("502 EPSV unsupported"); return; }
          if (options.malformedEpsv) { send("229 Entering Extended Passive Mode (|||99999|)"); return; }
          const port = await passiveServer(); send(`229 Entering Extended Passive Mode (|||${port}|)`); return;
        }
        case "PASV": { const port = await passiveServer(); send(`227 Entering Passive Mode (${(options.pasvHost || "127.0.0.1").replace(/\./gu, ",")},${port >> 8},${port & 255})`); return; }
        case "MLSD": case "LIST": {
          const listing = options.listing ?? [...files].filter(([name]) => name.startsWith(`${cwd === "/" ? "" : cwd}/`) && !name.slice(cwd === "/" ? 1 : cwd.length + 1).includes("/"))
            .map(([name, entry]) => `type=${entry.type === "directory" ? "dir" : entry.type === "symlink" ? "OS.unix=symlink" : "file"};size=${entry.bytes.length};modify=20261218120000;unique=${Buffer.from(name).toString("hex")}; ${path.posix.basename(name)}\r\n`).join("");
          await transfer(Buffer.from(listing)); return;
        }
        case "RETR": { const entry = files.get(absolute(argument)); if (entry?.type !== "file") { send("550 File missing"); return; } await transfer(options.downloadBytes ?? entry.bytes); return; }
        case "STOR": {
          if (!pendingData) { send("425 Use passive mode"); return; }
          send("150 Ready for upload"); const socket = await pendingData; pendingData = undefined;
          const chunks: Buffer[] = []; for await (const chunk of socket) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          const target = absolute(argument); files.set(target, { type: "file", bytes: Buffer.concat(chunks) }); options.afterStore?.(files, target);
          send("226 Upload complete"); if (passive?.listening) passive.close(); return;
        }
        case "MKD": { const target = absolute(argument); if (files.has(target)) { send("550 Already exists"); return; } files.set(target, { type: "directory", bytes: Buffer.alloc(0) }); send(`257 "${target}" created`); return; }
        case "RNFR": { pendingRename = absolute(argument); send(files.has(pendingRename) ? "350 Rename ready" : "550 Missing"); return; }
        case "RNTO": {
          const entry = files.get(pendingRename), target = absolute(argument); if (!entry) { send("550 Missing"); return; }
          // Ordinary FTP RNTO may overwrite: the client must precheck and must
          // not advertise an atomic no-replace guarantee for this protocol.
          files.set(target, entry); files.delete(pendingRename); pendingRename = ""; send("250 Renamed"); return;
        }
        case "DELE": { const target = absolute(argument), entry = files.get(target); if (entry?.type !== "file") { send("550 Not a file"); return; } files.delete(target); send("250 Deleted"); return; }
        case "RMD": {
          const target = absolute(argument);
          if ([...files.keys()].some(name => name.startsWith(`${target}/`))) { send("550 Directory not empty"); return; }
          if (files.get(target)?.type !== "directory") { send("550 Not a directory"); return; }
          files.delete(target); send("250 Removed"); return;
        }
        case "QUIT": send("221 Goodbye"); control.end(); return;
        default: send("502 Unsupported"); return;
      }
    }
    function onData(value: string | Buffer) {
      buffer += value.toString(); let position: number;
      while ((position = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, position); buffer = buffer.slice(position + 2);
        chain = chain.then(() => execute(line)).catch(error => { if (!control.destroyed) { failures.push(error); send("451 Fixture failed"); } });
      }
    }
    attach(control);
    if (!options.hangGreeting) send(options.greeting || "220 Loopback FTP fixture");
  }
  const server = mode === "implicit" ? tlsServer({ key: key!, cert: ca! }, socket => connection(socket, true)) : tcpServer(socket => connection(socket, false));
  if (mode === "implicit") server.on("tlsClientError", () => undefined);
  servers.add(server); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all([...servers].map(value => value.listening ? new Promise<void>(resolve => value.close(() => resolve())) : Promise.resolve()));
    key?.fill(0); if (temporary) await rm(temporary, { recursive: true, force: true }); assert.deepEqual(failures, []);
  });
  return { port: address.port, commands, files, ca, dataEncryption };
}
