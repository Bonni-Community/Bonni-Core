import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isTransferFingerprint, TransferClientError, type TransferConfig, type TransferErrorCode } from "./transfer-contracts.js";

const CONTROL = /[\u0000-\u001f\u007f]/u;
const fail = (code: TransferErrorCode): never => { throw new TransferClientError(code); };
function text(value: unknown, limit: number, empty = false): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || value.length > limit || CONTROL.test(value)) return fail("TRANSFER_CONFIG_INVALID");
  return value.trim();
}
export function normalizeTransferServer(input: unknown): string {
  const raw = text(input, 253).replace(/^\[([^\]]+)\]$/u, "$1");
  if (isIP(raw)) return raw.toLowerCase();
  if (/[\s:/\\@?#%]/u.test(raw)) return fail("TRANSFER_CONFIG_INVALID");
  let host: string;
  try { host = new URL(`https://${raw}`).hostname.replace(/\.$/u, ""); } catch { return fail("TRANSFER_CONFIG_INVALID"); }
  if (isIP(host)) return host;
  if (!host || host.length > 253 || host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(label))) return fail("TRANSFER_CONFIG_INVALID");
  return host.toLowerCase();
}

/** Relative provider paths; FTP wildcard and command-control characters are rejected for every protocol. */
export function normalizeTransferPath(input: unknown, { allowEmpty = true }: { allowEmpty?: boolean } = {}): string {
  if (typeof input !== "string" || Buffer.byteLength(input, "utf8") > 2048 || CONTROL.test(input) || /[\\*?\[\]]/u.test(input)) return fail("TRANSFER_PATH_INVALID");
  if (!input && allowEmpty) return "";
  if (!input || input.startsWith("/") || input.endsWith("/")) return fail("TRANSFER_PATH_INVALID");
  for (const part of input.split("/")) if (!part || part === "." || part === ".." || Buffer.byteLength(part, "utf8") > 255) return fail("TRANSFER_PATH_INVALID");
  return input;
}
function folder(input: unknown): string {
  if (input === undefined || input === "" || input === "/") return "/";
  if (typeof input !== "string" || !input.startsWith("/") || input.startsWith("//")) return fail("TRANSFER_PATH_INVALID");
  const relative = input.slice(1).replace(/\/$/u, "");
  normalizeTransferPath(relative, { allowEmpty: false }); return `/${relative}`;
}
export function normalizeTransferConfig(input: unknown): TransferConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("TRANSFER_CONFIG_INVALID");
  const source = input as Record<string, unknown>;
  if (!source.credentials || typeof source.credentials !== "object" || Array.isArray(source.credentials)) return fail("TRANSFER_CREDENTIAL_INVALID");
  const credentials = source.credentials as Record<string, unknown>;
  const secret = (value: unknown, limit: number) => {
    if (typeof value !== "string" || !value || value.length > limit || CONTROL.test(value)) return fail("TRANSFER_CREDENTIAL_INVALID");
    return value;
  };
  const protocol = source.protocol ?? "ftps", mode = source.mode ?? "auto", ftpsMode = source.ftpsMode ?? "explicit";
  if (typeof protocol !== "string" || !["ftp", "ftps", "sftp"].includes(protocol) || typeof mode !== "string" || !["auto", "manual"].includes(mode)
    || typeof ftpsMode !== "string" || !["explicit", "implicit"].includes(ftpsMode)) return fail("TRANSFER_CONFIG_INVALID");
  const port = source.port ?? (protocol === "sftp" ? 22 : protocol === "ftps" && ftpsMode === "implicit" ? 990 : 21);
  if (typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535) return fail("TRANSFER_CONFIG_INVALID");
  if (["readOnly", "allowInsecure"].some(key => source[key] !== undefined && typeof source[key] !== "boolean")) return fail("TRANSFER_CONFIG_INVALID");
  if (protocol === "ftp" && source.allowInsecure !== true) return fail("TRANSFER_INSECURE_NOT_CONFIRMED");
  const hostFingerprint = source.hostFingerprint === undefined ? "" : text(source.hostFingerprint, 60, true);
  if (hostFingerprint && !isTransferFingerprint(hostFingerprint)) return fail("TRANSFER_CONFIG_INVALID");
  return { name: text(source.name, 100), server: normalizeTransferServer(source.server), protocol: protocol as TransferConfig["protocol"],
    mode: mode as TransferConfig["mode"], port, ftpsMode: ftpsMode as TransferConfig["ftpsMode"], folder: folder(source.folder),
    readOnly: source.readOnly !== false, allowInsecure: source.allowInsecure === true, hostFingerprint,
    credentials: { username: secret(credentials.username, 255), password: secret(credentials.password, 4096) } };
}
export function getTransferPath(config: Pick<TransferConfig, "folder">, relative: string): string {
  const root = folder(config.folder), path = normalizeTransferPath(relative);
  const result = path ? `${root === "/" ? "" : root}/${path}` : root;
  if (Buffer.byteLength(result, "utf8") > 4096) return fail("TRANSFER_PATH_INVALID");
  return result;
}
export type TransferAddress = { address: string; family: 4 | 6 };
export type TransferNetworkOptions = {
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  /** Fixture-only constructor options; never filled from request JSON or an operator bypass. */
  testOnly?: { allowLoopback: boolean; ca?: string | Buffer };
};
function ipv6Words(input: string): number[] | null {
  let value = input.toLowerCase();
  if (value.includes("%")) return null;
  if (value.includes(".")) {
    const index = value.lastIndexOf(":"), tail = value.slice(index + 1);
    if (isIP(tail) !== 4) return null;
    const [a, b, c, d] = tail.split(".").map(Number) as [number, number, number, number];
    value = `${value.slice(0, index)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const pieces = value.split("::"), left = pieces[0] ? pieces[0].split(":") : [], right = pieces[1] ? pieces[1].split(":") : [];
  const gap = 8 - left.length - right.length;
  if (pieces.length > 2 || pieces.length === 1 && gap !== 0 || pieces.length === 2 && gap < 1) return null;
  const words = [...left, ...Array(pieces.length === 2 ? gap : 0).fill("0"), ...right].map(word => Number.parseInt(word, 16));
  return words.length === 8 && words.every(word => Number.isInteger(word) && word >= 0 && word <= 65535) ? words : null;
}
function allowedAddress(address: string, allowLoopback: boolean): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    if (a === 127) return allowLoopback;
    return !(a === 0 || a >= 224 || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127 || a === 192 && b === 0 || a === 198 && (b === 18 || b === 19));
  }
  if (isIP(address) !== 6) return false;
  const w = ipv6Words(address); if (!w) return false;
  if (w.slice(0, 7).every(n => n === 0) && w[7] === 1) return allowLoopback;
  if (w.slice(0, 5).every(n => n === 0) && w[5] === 0xffff) return allowedAddress(`${w[6]! >> 8}.${w[6]! & 255}.${w[7]! >> 8}.${w[7]! & 255}`, allowLoopback);
  return (w[0]! & 0xfe00) === 0xfc00 || (w[0]! & 0xe000) === 0x2000;
}
export async function resolveTransferAddress(server: string, deadline: number, options: TransferNetworkOptions = {}): Promise<TransferAddress> {
  const host = normalizeTransferServer(server);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const lookup = options.lookup ?? (async (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await Promise.race([
      lookup(host), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TransferClientError("TRANSFER_DNS_FAILED")), Math.max(1, deadline - Date.now())); }),
    ]);
    if (!Array.isArray(addresses) || !addresses.length || addresses.length > 32 || addresses.some(entry => !entry || !allowedAddress(entry.address, options.testOnly?.allowLoopback === true)
      || entry.family !== isIP(entry.address))) return fail("TRANSFER_HOST_FORBIDDEN");
    const first = addresses[0]!; return { address: first.address, family: first.family as 4 | 6 };
  } catch (error) { if (error instanceof TransferClientError) throw error; return fail("TRANSFER_DNS_FAILED"); }
  finally { clearTimeout(timer); }
}
