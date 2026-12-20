import { spawn as spawnProcess, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { lookup as lookupHost } from "node:dns/promises";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SmbClientError, type SmbConfig, type SmbEntry, type SmbErrorCode, type SmbHealth, type SmbTransport } from "./smb-contracts.js";

export { SmbClientError } from "./smb-contracts.js";
export type { SmbConfig, SmbEntry, SmbTransport } from "./smb-contracts.js";

const FORBIDDEN_COMPONENT = /[;"'\u0000-\u001f\u007f*?\[\]<>|:]/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const DEFAULT_FILE_LIMIT = 25 * 1024 * 1024;

function invalid(code: SmbErrorCode = "SMB_CONFIG_INVALID"): never { throw new SmbClientError(code); }
function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
  return input as Record<string, unknown>;
}
function text(value: unknown, maximum: number, allowEmpty = false): string {
  if (typeof value !== "string") return invalid();
  const result = value.trim();
  if ((!allowEmpty && !result) || result.length > maximum || CONTROL.test(result)) return invalid();
  return result;
}

/** Relative provider paths only: display slash preferences never enter this contract. */
export function normalizeSmbRelativePath(input: unknown, { allowEmpty = true }: { allowEmpty?: boolean } = {}): string {
  if (typeof input !== "string" || Buffer.byteLength(input, "utf8") > 2048) return invalid("SMB_PATH_INVALID");
  const normalized = input.replace(/\\/gu, "/");
  if (!normalized && allowEmpty) return "";
  if (!normalized || normalized.startsWith("/") || normalized.endsWith("/")) return invalid("SMB_PATH_INVALID");
  const components = normalized.split("/");
  for (const component of components) {
    if (!component || component === "." || component === "..") return invalid("SMB_PATH_INVALID");
    if (component !== component.trim() || /[. ]$/u.test(component) || Buffer.byteLength(component, "utf8") > 255 || FORBIDDEN_COMPONENT.test(component)) return invalid("SMB_NAME_UNSUPPORTED");
  }
  return normalized;
}

function serverName(input: unknown): string {
  const source = text(input, 253).toLowerCase();
  const name = source.startsWith("[") && source.endsWith("]") ? source.slice(1, -1) : source;
  if (isIP(name)) return name;
  if (!/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(name)
    || name.split(".").some(label => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) return invalid();
  return name;
}

function credential(input: unknown, allowEmpty: boolean): string {
  if (typeof input !== "string" || input.length > 4096 || (!allowEmpty && !input)
    || input !== input.trim() || CONTROL.test(input)) return invalid("SMB_CREDENTIAL_UNSUPPORTED");
  return input;
}

export function normalizeSmbConfig(input: unknown): SmbConfig {
  const source = record(input), credentials = record(source.credentials);
  const mode = source.mode === undefined ? "auto" : source.mode;
  if (mode !== "auto" && mode !== "manual") return invalid();
  const protocol = source.protocol === undefined ? "auto" : source.protocol;
  if (!["auto", "smb2", "smb3"].includes(String(protocol))) return invalid();
  const protection = source.protection === undefined ? "sign" : source.protection;
  if (protection !== "sign" && protection !== "encrypt") return invalid();
  const port = source.port === undefined ? 445 : source.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return invalid();
  const share = normalizeSmbRelativePath(text(source.share, 255), { allowEmpty: false });
  if (share.includes("/")) return invalid();
  const folderInput = source.folder === undefined || source.folder === "/" || source.folder === "\\" ? "" : source.folder;
  if (source.readOnly !== undefined && typeof source.readOnly !== "boolean") return invalid();
  return {
    name: text(source.name, 100), server: serverName(source.server), share, mode,
    port, protocol: protocol as SmbConfig["protocol"], folder: normalizeSmbRelativePath(folderInput), protection,
    readOnly: source.readOnly !== false,
    credentials: { username: credential(credentials.username, false), password: credential(credentials.password, true),
      domain: credentials.domain === undefined ? "" : credential(credentials.domain, true) },
  };
}

export type SmbClientPolicy = { allowSameHost: boolean; allowLoopback: boolean; allowPublicHosts: boolean; trustServerReferrals: boolean };
type Address = { address: string; family: number };
type Spawn = (command: string, args: string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;
export type SmbClientOptions = {
  policy?: Partial<SmbClientPolicy>;
  spawn?: Spawn;
  lookup?: (host: string) => Promise<Address[]>;
  localAddresses?: () => string[];
  temporaryRoot?: string;
  timeoutMs?: number;
  maxFileBytes?: number;
  maxOutputBytes?: number;
  maxConcurrent?: number;
};

type Ipv6Words = [number, number, number, number, number, number, number, number];
function ipv6Words(input: string): Ipv6Words | null {
  let value = input.toLowerCase();
  if (value.includes("%")) return null;
  if (value.includes(".")) {
    const index = value.lastIndexOf(":"), tail = value.slice(index + 1);
    if (isIP(tail) !== 4) return null;
    const parts = tail.split(".").map(Number) as [number, number, number, number];
    value = `${value.slice(0, index)}:${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
  }
  const pieces = value.split("::");
  if (pieces.length > 2) return null;
  const left = pieces[0] ? pieces[0].split(":") : [], right = pieces[1] ? pieces[1].split(":") : [];
  const gap = 8 - left.length - right.length;
  if ((pieces.length === 1 && gap !== 0) || (pieces.length === 2 && gap < 1)) return null;
  const words = [...left, ...Array(pieces.length === 2 ? gap : 0).fill("0"), ...right].map(word => Number.parseInt(word, 16));
  return words.length === 8 && words.every(word => Number.isInteger(word) && word >= 0 && word <= 65535) ? words as Ipv6Words : null;
}

type AddressKind = "private" | "public" | "loopback" | "forbidden";
function addressKind(address: string): AddressKind {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number, number, number];
    if (a === 127) return "loopback";
    if (a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
      || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))) return "forbidden";
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ? "private" : "public";
  }
  if (isIP(address) !== 6) return "forbidden";
  const words = ipv6Words(address);
  if (!words) return "forbidden";
  if (words.slice(0, 7).every(word => word === 0) && words[7] === 1) return "loopback";
  if (words.slice(0, 5).every(word => word === 0) && words[5] === 0xffff) {
    return addressKind(`${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`);
  }
  if ((words[0] & 0xfe00) === 0xfc00) return "private";
  return (words[0] & 0xe000) === 0x2000 ? "public" : "forbidden";
}

function sameAddress(first: string, second: string): boolean {
  const identity = (value: string): string | null => {
    if (isIP(value) === 4) return value;
    const words = ipv6Words(value);
    if (!words) return null;
    if (words.slice(0, 5).every(word => word === 0) && words[5] === 0xffff) return `${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`;
    return words.join(":");
  };
  const normalized = identity(first);
  return normalized !== null && normalized === identity(second);
}

function bounded(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) return invalid();
  return value;
}

function publicError(error: unknown, auto = false): SmbClientError {
  if (error instanceof SmbClientError) return error;
  return new SmbClientError("SMB_OPERATION_FAILED", auto);
}

function processError(stderr: string, auto: boolean): SmbClientError {
  // Never expose arbitrary Samba output: it may contain user names, paths or credentials.
  const code: SmbErrorCode = /NT_STATUS_LOGON_FAILURE|NT_STATUS_WRONG_PASSWORD|NT_STATUS_ACCOUNT_DISABLED|NT_STATUS_PASSWORD_EXPIRED|NT_STATUS_ACCOUNT_LOCKED_OUT/u.test(stderr) ? "SMB_AUTH_FAILED"
    : /NT_STATUS_ACCESS_DENIED|NT_STATUS_PRIVILEGE_NOT_HELD/u.test(stderr) ? "SMB_ACCESS_DENIED"
      : /NT_STATUS_BAD_NETWORK_NAME/u.test(stderr) ? "SMB_SHARE_NOT_FOUND"
        : /NT_STATUS_OBJECT_NAME_COLLISION|NT_STATUS_FILE_IS_A_DIRECTORY/u.test(stderr) ? "SMB_TARGET_EXISTS"
          : /NT_STATUS_DIRECTORY_NOT_EMPTY/u.test(stderr) ? "SMB_DIRECTORY_NOT_EMPTY"
            : /NT_STATUS_OBJECT_NAME_NOT_FOUND|NT_STATUS_OBJECT_PATH_NOT_FOUND|NT_STATUS_NO_SUCH_FILE/u.test(stderr) ? "SMB_NOT_FOUND"
              : /NT_STATUS_NOT_SUPPORTED|NT_STATUS_INVALID_NETWORK_RESPONSE|protocol negotiation failed|encryption required|signing required/iu.test(stderr) ? "SMB_PROTOCOL_FAILED"
                : /NT_STATUS_IO_TIMEOUT|NT_STATUS_CONNECTION_TIMEOUT|timed out/iu.test(stderr) ? "SMB_TIMEOUT"
                  : /NT_STATUS_HOST_UNREACHABLE|NT_STATUS_NETWORK_UNREACHABLE|NT_STATUS_CONNECTION_REFUSED|NT_STATUS_CONNECTION_DISCONNECTED|NT_STATUS_UNSUCCESSFUL|Connection to .* failed/iu.test(stderr) ? "SMB_NETWORK_FAILED" : "SMB_OPERATION_FAILED";
  return new SmbClientError(code, auto && ["SMB_AUTH_FAILED", "SMB_SHARE_NOT_FOUND", "SMB_PROTOCOL_FAILED", "SMB_NETWORK_FAILED", "SMB_TIMEOUT"].includes(code));
}

function remotePath(config: SmbConfig, relative: string, allowEmpty = true): string {
  const name = normalizeSmbRelativePath(relative, { allowEmpty });
  const combined = [config.folder, name].filter(Boolean).join("/");
  if (Buffer.byteLength(combined, "utf8") > 2048) return invalid("SMB_PATH_INVALID");
  return `\\${combined.replace(/\//gu, "\\")}`;
}
function quoted(value: string): string {
  if (/[;"'\r\n\0]/u.test(value)) return invalid("SMB_NAME_UNSUPPORTED");
  return `"${value}"`;
}

function parseListing(output: string, relative: string): SmbEntry[] {
  const entries: SmbEntry[] = [];
  for (const line of output.split(/\r?\n/u)) {
    if (!line.trim() || /^\s*\d+ blocks of size \d+\. \d+ blocks available\s*$/u.test(line)) continue;
    const match = /^  (.+?)\s+([A-Z]+)\s+(\d+)\s+((?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/u.exec(line);
    if (!match) throw new SmbClientError("SMB_LISTING_INVALID");
    const name = match[1]!, attributes = match[2]!;
    if (name === "." || name === "..") continue;
    if (name.includes("/") || name.includes("\\")) throw new SmbClientError("SMB_LISTING_INVALID");
    normalizeSmbRelativePath(name, { allowEmpty: false });
    const size = Number(match[3]), date = new Date(`${match[4]} UTC`);
    if (!Number.isSafeInteger(size) || size < 0 || Number.isNaN(date.getTime()) || !/^[DASHRN]+$/u.test(attributes)) throw new SmbClientError("SMB_LISTING_INVALID");
    entries.push({ name, path: [relative, name].filter(Boolean).join("/"), type: attributes.includes("D") ? "directory" : "file", size, modifiedAt: date.toISOString() });
    if (entries.length > 5000) throw new SmbClientError("SMB_OUTPUT_LIMIT");
  }
  return entries;
}

/** Outbound Samba client only. No shell, mount, server daemon or browse/scan command. */
export function createSmbClientTransport(options: SmbClientOptions = {}): SmbTransport {
  // Samba may follow DFS referrals. This operator gate is NOT a network sandbox.
  // The chosen NAS and its referrals must be trusted or confined by the operator.
  const policy: SmbClientPolicy = { allowSameHost: true, allowLoopback: false, allowPublicHosts: false, trustServerReferrals: false, ...options.policy };
  const spawn = options.spawn || (spawnProcess as Spawn);
  const lookup = options.lookup || (async host => lookupHost(host, { all: true, verbatim: true }));
  const localAddresses = options.localAddresses || (() => Object.values(networkInterfaces()).flatMap(entries => (entries || []).map(entry => entry.address)));
  const timeoutMs = bounded(options.timeoutMs, 15_000, 10, 120_000);
  const maxFileBytes = bounded(options.maxFileBytes, DEFAULT_FILE_LIMIT, 1, 100 * 1024 * 1024);
  const maxOutputBytes = bounded(options.maxOutputBytes, 2 * 1024 * 1024, 256, 8 * 1024 * 1024);
  const maxConcurrent = bounded(options.maxConcurrent, 4, 1, 16);
  let active = 0;

  async function resolve(config: SmbConfig): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let addresses: Address[];
    try {
      addresses = isIP(config.server) ? [{ address: config.server, family: isIP(config.server) }]
        : await Promise.race([lookup(config.server), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SmbClientError("SMB_DNS_FAILED", config.mode === "auto")), timeoutMs); })]);
    } catch { throw new SmbClientError("SMB_DNS_FAILED", config.mode === "auto"); }
    finally { clearTimeout(timer); }
    if (!addresses.length || addresses.length > 32) throw new SmbClientError("SMB_HOST_FORBIDDEN");
    const local = localAddresses();
    for (const { address } of addresses) {
      const kind = addressKind(address);
      if (kind === "forbidden" || (kind === "loopback" && !policy.allowLoopback)
        || (kind === "public" && (!policy.allowPublicHosts || config.protection !== "encrypt"))
        || (kind !== "loopback" && local.some(value => sameAddress(value, address)) && !policy.allowSameHost)) throw new SmbClientError("SMB_HOST_FORBIDDEN");
    }
    // Every DNS answer must be permitted, then exactly one is pinned for this operation.
    return addresses[0]!.address;
  }

  async function run(args: string[], directory: string, outputLimit = maxOutputBytes, binary = false): Promise<Buffer> {
    return new Promise<Buffer>((resolveResult, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn("/usr/bin/smbclient", args, { shell: false, windowsHide: true, cwd: directory,
          env: { PATH: "/usr/bin:/bin", HOME: directory, LANG: "C", LC_ALL: "C", TZ: "UTC" } });
      } catch { reject(new SmbClientError("SMB_CLIENT_UNAVAILABLE")); return; }
      const chunks: Buffer[] = []; let bytes = 0, errorBytes = 0, diagnostic = "", failure: SmbClientError | null = null;
      let settled = false, killTimer: ReturnType<typeof setTimeout> | undefined;
      function stop(error: SmbClientError) {
        if (failure) return;
        failure = error; child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 100);
      }
      const timer = setTimeout(() => stop(new SmbClientError("SMB_TIMEOUT")), timeoutMs);
      const finish = (error?: SmbClientError) => {
        if (settled) return; settled = true; clearTimeout(timer); clearTimeout(killTimer);
        if (error) reject(error); else resolveResult(Buffer.concat(chunks, bytes));
      };
      child.stdout.on("data", (value: Buffer | string) => {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        bytes += chunk.length;
        if (bytes > outputLimit) { stop(new SmbClientError(binary ? "SMB_FILE_TOO_LARGE" : "SMB_OUTPUT_LIMIT")); return; }
        chunks.push(chunk);
      });
      child.stderr.on("data", (value: Buffer | string) => {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value); errorBytes += chunk.length;
        if (errorBytes > maxOutputBytes) { stop(new SmbClientError("SMB_OUTPUT_LIMIT")); return; }
        diagnostic += chunk.toString("utf8");
      });
      child.on("error", () => finish(new SmbClientError("SMB_CLIENT_UNAVAILABLE")));
      child.on("close", code => {
        const messages = diagnostic + (binary || failure ? "" : Buffer.concat(chunks, bytes).toString("utf8"));
        if (failure) finish(failure);
        else if (code !== 0 || /NT_STATUS_[A-Z_]+|protocol negotiation failed/iu.test(messages)) finish(processError(messages, false));
        else finish();
      });
      child.stdin.end();
    });
  }

  async function operation<T>(rawConfig: SmbConfig, write: boolean, work: (context: { config: SmbConfig; args: string[]; directory: string }) => Promise<T>): Promise<T> {
    const config = normalizeSmbConfig(rawConfig);
    if (!policy.trustServerReferrals) throw new SmbClientError("SMB_REFERRAL_POLICY_REQUIRED");
    if (write && config.readOnly) throw new SmbClientError("SMB_READ_ONLY");
    if (active >= maxConcurrent) throw new SmbClientError("SMB_BUSY");
    active++;
    let directory = "";
    try {
      const address = await resolve(config);
      directory = await mkdtemp(path.join(options.temporaryRoot || tmpdir(), "bonni-smb-"));
      await chmod(directory, 0o700);
      const authFile = path.join(directory, "credentials");
      await writeFile(authFile, `username = ${config.credentials.username}\npassword = ${config.credentials.password}\ndomain = ${config.credentials.domain}\n`, { flag: "wx", mode: 0o600 });
      const minimum = config.protocol === "smb3" ? "SMB3_00" : "SMB2_02", maximum = config.protocol === "smb2" ? "SMB2_10" : "SMB3";
      const args = [`//${config.server}/${config.share}`, "-I", address, "-p", String(config.port), "-A", authFile,
        "--configfile=/dev/null", "--use-kerberos=off", `--client-protection=${config.protection}`,
        `--option=client min protocol=${minimum}`, `--option=client max protocol=${maximum}`, "-t", String(Math.max(1, Math.ceil(timeoutMs / 1000))), "-d", "0", "-E"];
      return await work({ config, args, directory });
    } catch (error) {
      const safe = publicError(error, config.mode === "auto");
      if (config.mode === "auto" && ["SMB_AUTH_FAILED", "SMB_SHARE_NOT_FOUND", "SMB_PROTOCOL_FAILED", "SMB_NETWORK_FAILED", "SMB_TIMEOUT"].includes(safe.code)) throw new SmbClientError(safe.code, true);
      throw safe;
    } finally { if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined); active--; }
  }

  async function simple(config: SmbConfig, write: boolean, command: (config: SmbConfig) => string): Promise<void> {
    await operation(config, write, async context => { await run([...context.args, "-c", command(context.config)], context.directory); });
  }
  return {
    async health(): Promise<SmbHealth> {
      if (!policy.trustServerReferrals) return { available: false, client: "smbclient", version: null, code: "SMB_REFERRAL_POLICY_REQUIRED" };
      if (active >= maxConcurrent) return { available: false, client: "smbclient", version: null, code: "SMB_BUSY" };
      active++;
      let directory = "";
      try {
        directory = await mkdtemp(path.join(options.temporaryRoot || tmpdir(), "bonni-smb-")); await chmod(directory, 0o700);
        const result = (await run(["--version"], directory, 4096)).toString("utf8").trim();
        const version = /^Version ([0-9]+\.[0-9]+\.[0-9]+(?:[A-Za-z0-9.+~_-]*)?)$/u.exec(result)?.[1];
        if (!version) throw new SmbClientError("SMB_CLIENT_UNAVAILABLE");
        return { available: true, client: "smbclient", version };
      } catch { return { available: false, client: "smbclient", version: null, code: "SMB_CLIENT_UNAVAILABLE" }; }
      finally { if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined); active--; }
    },
    async probe(config) {
      await simple(config, false, current => `cd ${quoted(remotePath(current, ""))}`);
      return { ok: true, checkedAt: new Date().toISOString() };
    },
    async list(config, relative) {
      const normalized = normalizeSmbRelativePath(relative);
      return operation(config, false, async context => {
        const prefix = remotePath(context.config, normalized).replace(/\\$/u, "");
        // -E redirects d_printf() too, including the directory listing. Keep it
        // for binary downloads/mutations, but parse normal ls output on stdout.
        const result = await run([...context.args.filter(argument => argument !== "-E"), "-c", `ls ${quoted(`${prefix}\\*`)}`], context.directory);
        return parseListing(result.toString("utf8"), normalized);
      });
    },
    async download(config, relative) {
      normalizeSmbRelativePath(relative, { allowEmpty: false });
      // Samba's get command recognizes '-' as stdout. -E keeps all d_printf
      // messages separate from those bytes; no downloaded file is put on disk.
      return operation(config, false, async context => run([...context.args, "-c", `get ${quoted(remotePath(context.config, relative, false))} "-"`], context.directory, maxFileBytes, true));
    },
    async upload(config, relative, value) {
      const target = normalizeSmbRelativePath(relative, { allowEmpty: false });
      if (!(value instanceof Uint8Array) || value.byteLength > maxFileBytes) throw new SmbClientError("SMB_FILE_TOO_LARGE");
      await operation(config, true, async context => {
        const temporary = [...target.split("/").slice(0, -1), `.bonni-upload-${randomUUID()}`].join("/");
        const local = path.join(context.directory, "upload");
        await writeFile(local, value, { flag: "wx", mode: 0o600 });
        let uploaded = false;
        try {
          await run([...context.args, "-c", `put ${quoted(local)} ${quoted(remotePath(context.config, temporary, false))}`], context.directory);
          uploaded = true;
          await run([...context.args, "-c", `rename ${quoted(remotePath(context.config, temporary, false))} ${quoted(remotePath(context.config, target, false))}`], context.directory);
        } catch (error) {
          // A failed put can leave a partial staging file. Only a confirmed put
          // authorizes cleanup; never delete the user's destination on failure.
          if (uploaded) await run([...context.args, "-c", `del ${quoted(remotePath(context.config, temporary, false))}`], context.directory).catch(() => undefined);
          throw error;
        }
      });
    },
    async mkdir(config, relative) {
      normalizeSmbRelativePath(relative, { allowEmpty: false });
      await simple(config, true, current => `mkdir ${quoted(remotePath(current, relative, false))}`);
    },
    async rename(config, from, to) {
      normalizeSmbRelativePath(from, { allowEmpty: false }); normalizeSmbRelativePath(to, { allowEmpty: false });
      await simple(config, true, current => `rename ${quoted(remotePath(current, from, false))} ${quoted(remotePath(current, to, false))}`);
    },
    async remove(config, relative, kind) {
      normalizeSmbRelativePath(relative, { allowEmpty: false });
      if (kind !== "file" && kind !== "directory") return invalid();
      await simple(config, true, current => `${kind === "directory" ? "rmdir" : "del"} ${quoted(remotePath(current, relative, false))}`);
    },
  };
}

export const smbClientTransport = createSmbClientTransport({ policy: {
  allowSameHost: true,
  allowLoopback: process.env.BONNI_SMB_ALLOW_LOOPBACK === "true",
  allowPublicHosts: process.env.BONNI_SMB_ALLOW_PUBLIC_HOSTS === "true",
  trustServerReferrals: process.env.BONNI_SMB_TRUST_SERVER_REFERRALS === "true",
} });

export default smbClientTransport;
