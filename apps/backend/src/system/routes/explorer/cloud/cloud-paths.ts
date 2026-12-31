import { TextDecoder } from "node:util";
import { CLOUD_PROVIDERS, CloudClientError, type CloudConfig } from "./cloud-contracts.js";
const bad = (): never => { throw new CloudClientError("CLOUD_PATH_INVALID"); };
const controls = /[\u0000-\u001f\u007f]/u;
export function cloudFilename(input: unknown): string {
 if (typeof input !== "string" || !input || input === "." || input === ".." || /[/\\]/u.test(input) || controls.test(input) || Buffer.byteLength(input, "utf8") > 255) return bad();
 return input;
}
function value(value: unknown): string {
 if (typeof value !== "string" || !value || controls.test(value) || Buffer.byteLength(value, "utf8") > 1024) return bad(); return value;
}
function segment(input: string): { type: "id" | "name"; value: string } {
 const match = /^(i|n)~([A-Za-z0-9_-]+)$/u.exec(input); if (!match) return bad();
 const bytes = Buffer.from(match[2]!, "base64url"); if (!bytes.length || bytes.toString("base64url") !== match[2]) return bad();
 let decoded: string; try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return bad(); }
 return match[1] === "i" ? { type: "id", value: value(decoded) } : { type: "name", value: cloudFilename(decoded) };
}
export function decodeCloudPath(input: unknown, options: { target?: boolean; allowEmpty?: boolean } = {}): { ids: string[]; name?: string } {
 if (typeof input !== "string" || input.length > 8192 || input.startsWith("/") || input.endsWith("/") || input.includes("\\") || (!input && options.allowEmpty === false)) return bad();
 if (!input) return { ids: [] };
 const parts = input.split("/").map(segment); if (parts.length > 64 || parts.some((part, index) => part.type === "name" && (!options.target || index !== parts.length - 1))) return bad();
 const last = parts.at(-1)!;
 if (options.target && last.type !== "name") return bad();
 return { ids: parts.filter(part => part.type === "id").map(part => part.value), ...(last.type === "name" ? { name: last.value } : {}) };
}
export const parseCloudPath = decodeCloudPath;
export function normalizeCloudPath(input: unknown, options: { target?: boolean; allowEmpty?: boolean } = {}): string { decodeCloudPath(input, options); return input as string; }
export function cloudItemPath(parent: string, id: string): string {
 normalizeCloudPath(parent); const part = `i~${Buffer.from(value(id), "utf8").toString("base64url")}`; return normalizeCloudPath(parent ? `${parent}/${part}` : part);
}
export function cloudNamePath(parent: string, name: string): string {
 normalizeCloudPath(parent); const part = `n~${Buffer.from(cloudFilename(name), "utf8").toString("base64url")}`; return normalizeCloudPath(parent ? `${parent}/${part}` : part, { target: true, allowEmpty: false });
}
export function cloudParentPath(input: string, target = false): string { normalizeCloudPath(input, { target, allowEmpty: false }); return input.split("/").slice(0, -1).join("/"); }
export function normalizeCloudConfig(input: unknown): CloudConfig {
 if (!input || typeof input !== "object" || Array.isArray(input)) throw new CloudClientError("CLOUD_CONFIG_INVALID");
 const raw = input as Record<string, unknown>;
 if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > 100 || controls.test(raw.name) || typeof raw.provider !== "string"
  || !CLOUD_PROVIDERS.includes(raw.provider as CloudConfig["provider"]) || raw.readOnly !== undefined && typeof raw.readOnly !== "boolean"
  || raw.folder !== undefined && (typeof raw.folder !== "string" || raw.folder.length > 1024 || controls.test(raw.folder))) throw new CloudClientError("CLOUD_CONFIG_INVALID");
 return { name: raw.name.trim(), provider: raw.provider as CloudConfig["provider"], folder: (raw.folder as string) || "", readOnly: raw.readOnly !== false };
}
