import { Client, FTPError, type FileInfo, type FTPContext, type FTPResponse } from "basic-ftp";
import { connectForPassiveTransfer } from "basic-ftp/dist/transfer.js";
import { isIP, type Socket } from "node:net";
import { checkServerIdentity } from "node:tls";
import { Readable, Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { TransferClientError, type TransferConfig, type TransferEntry, type TransferErrorCode, type TransferTransport } from "./transfer-contracts.js";
import { getTransferPath, normalizeTransferConfig, normalizeTransferPath, resolveTransferAddress, type TransferNetworkOptions } from "./transfer-common.js";

export type FtpClientOptions = Omit<TransferNetworkOptions, "testOnly"> & {
  testOnly?: NonNullable<TransferNetworkOptions["testOnly"]> & { socketFactory?: () => Socket };
  timeoutMs?: number; maxFileBytes?: number; maxListingBytes?: number; maxConcurrent?: number;
};
type Context = { client: Client; config: TransferConfig; check: () => void; command: <T>(work: () => Promise<T>) => Promise<T> };
const fail = (code: TransferErrorCode): never => { throw new TransferClientError(code); };
function bounded(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) return fail("TRANSFER_CONFIG_INVALID");
  return value;
}
function sameIp(first: string, second: string): boolean { return first.toLowerCase().replace(/^::ffff:/u, "") === second.toLowerCase().replace(/^::ffff:/u, ""); }
function safeError(error: unknown): TransferClientError {
  if (error instanceof TransferClientError) return error;
  const value = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  const code = String(value.code || ""), message = typeof value.message === "string" ? value.message : "";
  const mapped: TransferErrorCode = /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/u.test(code) ? "TRANSFER_TLS_FAILED"
    : code === "530" || code === "532" ? "TRANSFER_AUTH_FAILED"
      : /timeout|timed out/iu.test(message) || code === "ETIMEDOUT" ? "TRANSFER_TIMEOUT"
        : /listing.*(?:large|limit)|maximum.*(?:length|size)|response.*maximum|Max directory listing size exceeded/iu.test(message) ? "TRANSFER_OUTPUT_LIMIT"
          : /directory.*not empty|not empty|non.empty/iu.test(message) ? "TRANSFER_DIRECTORY_NOT_EMPTY"
            : code === "550" ? "TRANSFER_ACCESS_DENIED" : code === "553" ? "TRANSFER_TARGET_EXISTS"
              : /parse|listing|PASV|EPSV/iu.test(message) ? "TRANSFER_RESPONSE_INVALID"
                : ["500", "501", "502", "503", "504", "522"].includes(code) ? "TRANSFER_PROTOCOL_FAILED"
                  : /ECONN|ENET|EHOST|EPIPE|ECANCELED/u.test(code) || /closed|FIN packet|connection/iu.test(message) ? "TRANSFER_NETWORK_FAILED" : "TRANSFER_OPERATION_FAILED";
  return new TransferClientError(mapped);
}

/** Only passive data sockets to the already pinned control peer. No PORT/EPRT. */
async function preparePassive(ftp: FTPContext): Promise<FTPResponse> {
  const host = ftp.socket.remoteAddress;
  if (!host) return fail("TRANSFER_NETWORK_FAILED");
  try {
    const reply = await ftp.request("EPSV"), match = /\(([!-/:-~])\1\1([0-9]{1,5})\1\)/u.exec(reply.message);
    const port = match ? Number(match[2]) : 0;
    if (reply.code !== 229 || !match || port < 1 || port > 65535) return fail("TRANSFER_RESPONSE_INVALID");
    await connectForPassiveTransfer(host, port, ftp); return reply;
  } catch (error) {
    if (!(error instanceof FTPError) || ![500, 502, 522].includes(error.code) || isIP(host.replace(/^::ffff:/u, "")) !== 4) throw error;
  }
  const reply = await ftp.request("PASV"), match = /\(([0-9]{1,3}),([0-9]{1,3}),([0-9]{1,3}),([0-9]{1,3}),([0-9]{1,3}),([0-9]{1,3})\)/u.exec(reply.message);
  if (reply.code !== 227 || !match) return fail("TRANSFER_RESPONSE_INVALID");
  const parts = match.slice(1).map(Number);
  if (parts.some(value => value > 255)) return fail("TRANSFER_RESPONSE_INVALID");
  const advertised = parts.slice(0, 4).join("."), port = parts[4]! * 256 + parts[5]!;
  if (!sameIp(advertised, host)) return fail("TRANSFER_HOST_FORBIDDEN");
  if (port < 1 || port > 65535) return fail("TRANSFER_RESPONSE_INVALID");
  await connectForPassiveTransfer(host, port, ftp); return reply;
}

function validateListing(entries: FileInfo[]): FileInfo[] {
  if (entries.length > 5000) return fail("TRANSFER_OUTPUT_LIMIT");
  const names = new Set<string>();
  return entries.filter(entry => entry.name !== "." && entry.name !== "..").map(entry => {
    normalizeTransferPath(entry.name, { allowEmpty: false });
    if (entry.name.includes("/") || names.has(entry.name) || (!entry.isFile && !entry.isDirectory && !entry.isSymbolicLink)
      || !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.name.includes("\ufffd")) return fail("TRANSFER_RESPONSE_INVALID");
    names.add(entry.name); return entry;
  });
}
async function listCurrent(context: Context): Promise<FileInfo[]> { return validateListing(await context.command(() => context.client.list())); }
async function checkPwd(context: Context, relative: string): Promise<void> {
  const actual = await context.command(() => context.client.pwd());
  if (actual !== getTransferPath(context.config, relative)) return fail("TRANSFER_PATH_INVALID");
}
async function walkDirectory(context: Context, relative: string): Promise<void> {
  const parts = normalizeTransferPath(relative).split("/").filter(Boolean);
  await context.command(() => context.client.cd(context.config.folder)); await checkPwd(context, "");
  const visited: string[] = [];
  for (const name of parts) {
    const entry = (await listCurrent(context)).find(item => item.name === name);
    if (!entry) return fail("TRANSFER_NOT_FOUND");
    if (entry.isSymbolicLink) return fail("TRANSFER_SYMLINK_UNSUPPORTED");
    if (!entry.isDirectory) return fail("TRANSFER_PATH_INVALID");
    await context.command(() => context.client.cd(name)); visited.push(name); await checkPwd(context, visited.join("/"));
  }
}
async function lookupEntry(context: Context, relative: string): Promise<FileInfo> {
  const parts = normalizeTransferPath(relative, { allowEmpty: false }).split("/"), name = parts.pop()!;
  await walkDirectory(context, parts.join("/"));
  const entry = (await listCurrent(context)).find(item => item.name === name);
  if (!entry) return fail("TRANSFER_NOT_FOUND");
  if (entry.isSymbolicLink) return fail("TRANSFER_SYMLINK_UNSUPPORTED");
  return entry;
}
async function requireAbsent(context: Context, relative: string): Promise<void> {
  const parts = normalizeTransferPath(relative, { allowEmpty: false }).split("/"), name = parts.pop()!;
  await walkDirectory(context, parts.join("/"));
  // Case-fold conservatively for servers with case-insensitive namespaces.
  if ((await listCurrent(context)).some(entry => entry.name.toLocaleLowerCase("en-US") === name.toLocaleLowerCase("en-US"))) return fail("TRANSFER_TARGET_EXISTS");
}

/** Bounded FTP/FTPS client. FTP STOR/RNTO has no atomic no-replace contract. */
export function createFtpClientTransport(options: FtpClientOptions = {}): TransferTransport {
  const timeoutMs = bounded(options.timeoutMs, 15_000, 10, 120_000), maxConcurrent = bounded(options.maxConcurrent, 4, 1, 16);
  const maxFileBytes = bounded(options.maxFileBytes, 25 * 1024 * 1024, 1, 100 * 1024 * 1024);
  const maxListingBytes = bounded(options.maxListingBytes, 2 * 1024 * 1024, 256, 8 * 1024 * 1024);
  let active = 0;
  async function operation<T>(input: TransferConfig, write: boolean, work: (context: Context) => Promise<T>): Promise<T> {
    const config = normalizeTransferConfig(input);
    if (config.protocol !== "ftp" && config.protocol !== "ftps") return fail("TRANSFER_CONFIG_INVALID");
    if (write && config.readOnly) return fail("TRANSFER_READ_ONLY");
    if (active >= maxConcurrent) return fail("TRANSFER_BUSY");
    active++; const deadline = Date.now() + timeoutMs;
    const client = new Client(timeoutMs, { allowSeparateTransferHost: false, maxListingBytes });
    client.ftp.verbose = false; client.ftp.log = () => undefined; client.prepareTransfer = preparePassive;
    let aborted = false, timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => { if (aborted || Date.now() >= deadline) return fail("TRANSFER_TIMEOUT"); };
    // basic-ftp assigns a passive socket to dataSocket only after TCP connect.
    // Track pending raw sockets too so the operation deadline closes them.
    const rawSockets = new Set<Socket>(), newSocket = client.ftp._newSocket.bind(client.ftp);
    client.ftp._newSocket = () => {
      check(); const socket = options.testOnly?.socketFactory?.() || newSocket(); rawSockets.add(socket);
      socket.once("close", () => rawSockets.delete(socket)); return socket;
    };
    const close = () => { client.close(); for (const socket of rawSockets) socket.destroy(); };
    const command = async <R>(action: () => Promise<R>): Promise<R> => { check(); const result = await action(); check(); return result; };
    const context: Context = { client, config, check, command };
    try {
      return await Promise.race([ (async () => {
        const address = await resolveTransferAddress(config.server, deadline, options); check(); client.ftp.ipFamily = address.family;
        const tls = { rejectUnauthorized: true, minVersion: "TLSv1.2" as const,
          ...(isIP(config.server) ? {} : { servername: config.server }),
          checkServerIdentity: (_hostname: string, certificate: Parameters<typeof checkServerIdentity>[1]) => checkServerIdentity(config.server, certificate),
          ...(options.testOnly?.ca ? { ca: options.testOnly.ca } : {}) };
        await command(() => client.access({ host: address.address, port: config.port, user: config.credentials.username, password: config.credentials.password,
          secure: config.protocol === "ftps" ? config.ftpsMode === "implicit" ? "implicit" : true : false, secureOptions: tls }));
        if (config.protocol === "ftps") {
          // basic-ftp's defaults ignore server errors here; require explicit
          // confirmation before opening any protected data channel.
          if (!client.ftp.hasTLS) return fail("TRANSFER_TLS_FAILED");
          await command(() => client.send("PBSZ 0")); await command(() => client.send("PROT P"));
        }
        let controlBytes = 0;
        client.ftp.socket.on("data", (value: string | Buffer) => {
          controlBytes += Buffer.byteLength(value); if (controlBytes > 2 * 1024 * 1024) client.ftp.closeWithError(new TransferClientError("TRANSFER_OUTPUT_LIMIT"));
        });
        await command(() => client.cd(config.folder)); await checkPwd(context, "");
        return work(context);
      })(), new Promise<never>((_, reject) => { timer = setTimeout(() => { aborted = true; close(); reject(new TransferClientError("TRANSFER_TIMEOUT")); }, timeoutMs); }) ]);
    } catch (error) {
      const safe = aborted ? new TransferClientError("TRANSFER_TIMEOUT") : safeError(error);
      throw new TransferClientError(safe.code, config.mode === "auto" && ["TRANSFER_PROTOCOL_FAILED", "TRANSFER_NETWORK_FAILED", "TRANSFER_NOT_FOUND"].includes(safe.code));
    } finally { aborted = true; clearTimeout(timer); close(); active--; }
  }
  return {
    async health() { return { available: true, client: "ftp-ftps", version: null }; },
    async probe(config) { await operation(config, false, async () => undefined); return { ok: true, checkedAt: new Date().toISOString() }; },
    async list(config, input) {
      const relative = normalizeTransferPath(input);
      return operation(config, false, async context => {
        await walkDirectory(context, relative);
        return (await listCurrent(context)).map((entry): TransferEntry => ({ name: entry.name, path: [relative, entry.name].filter(Boolean).join("/"),
          type: entry.isSymbolicLink ? "symlink" : entry.isDirectory ? "directory" : "file", size: entry.isDirectory ? 0 : entry.size,
          modifiedAt: entry.modifiedAt && !Number.isNaN(entry.modifiedAt.getTime()) ? entry.modifiedAt.toISOString() : null }));
      });
    },
    async download(config, input) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      return operation(config, false, async context => {
        const entry = await lookupEntry(context, relative); if (!entry.isFile) return fail("TRANSFER_PATH_INVALID");
        if (entry.size > maxFileBytes) return fail("TRANSFER_FILE_TOO_LARGE");
        const chunks: Buffer[] = []; let size = 0;
        const destination = new Writable({ write(value: Buffer, _encoding, callback) {
          size += value.length;
          if (size > maxFileBytes) { callback(new TransferClientError("TRANSFER_FILE_TOO_LARGE")); return; }
          chunks.push(Buffer.from(value)); callback();
        } });
        try { await context.command(() => context.client.downloadTo(destination, getTransferPath(context.config, relative))); }
        finally { destination.destroy(); }
        if (size !== entry.size) return fail("TRANSFER_PRECONDITION_FAILED");
        return Buffer.concat(chunks, size);
      });
    },
    async upload(config, input, bytes) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFileBytes) return fail("TRANSFER_FILE_TOO_LARGE");
      await operation(config, true, async context => {
        await requireAbsent(context, relative);
        const temporary = [...relative.split("/").slice(0, -1), `.bonni-upload-${randomUUID()}`].join("/");
        await requireAbsent(context, temporary);
        let uploaded = false;
        try {
          await context.command(() => context.client.uploadFrom(Readable.from([Buffer.from(bytes)]), getTransferPath(context.config, temporary))); uploaded = true;
          await requireAbsent(context, relative);
          // FTP provides no universally atomic RNTO no-replace. Do not claim
          // atomicity: a concurrent server-side change can still race this check.
          await context.command(() => context.client.rename(getTransferPath(context.config, temporary), getTransferPath(context.config, relative)));
        } catch (error) {
          // Never clean the requested destination. A failed transfer can leave
          // a partial staging file; only a confirmed STOR authorizes cleanup.
          if (uploaded && !context.client.closed) {
            await context.command(() => context.client.remove(getTransferPath(context.config, temporary))).catch(() => undefined);
          }
          throw error;
        }
      });
    },
    async mkdir(config, input) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      await operation(config, true, async context => { await requireAbsent(context, relative); await context.command(() => context.client.send(`MKD ${getTransferPath(context.config, relative)}`)); });
    },
    async rename(config, from, to) {
      const source = normalizeTransferPath(from, { allowEmpty: false }), target = normalizeTransferPath(to, { allowEmpty: false });
      if (source === target || target.startsWith(`${source}/`)) return fail("TRANSFER_PATH_INVALID");
      await operation(config, true, async context => {
        await lookupEntry(context, source); await requireAbsent(context, target);
        await context.command(() => context.client.rename(getTransferPath(context.config, source), getTransferPath(context.config, target)));
      });
    },
    async remove(config, input, kind) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      if (kind !== "file" && kind !== "directory") return fail("TRANSFER_CONFIG_INVALID");
      await operation(config, true, async context => {
        const entry = await lookupEntry(context, relative);
        if ((kind === "file") !== entry.isFile) return fail("TRANSFER_PATH_INVALID");
        if (kind === "directory") await context.command(() => context.client.removeEmptyDir(getTransferPath(context.config, relative)));
        else await context.command(() => context.client.remove(getTransferPath(context.config, relative)));
      });
    },
  };
}

export const ftpClientTransport = createFtpClientTransport();
export default ftpClientTransport;
