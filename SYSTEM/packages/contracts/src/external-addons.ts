import { z } from 'zod';

export const EXTERNAL_ADDON_CONTRACT = 'bonni.external-addon/v1' as const;
export const EXTERNAL_ADDON_PROTOCOL = 'bonni.external-addon-frame/v1' as const;
export const EXTERNAL_ADDON_MAX_JSON_BYTES = 1024 * 1024;
const identifier = z.string().regex(/^[a-z][a-zA-Z0-9-]{0,63}$/);
const moduleKeySchema = z.string().regex(/^(?:addon|plugin|app)\.[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100);
export function moduleApiNamespace(moduleKey: string): string {
  const [kind, slug] = moduleKeySchema.parse(moduleKey).split('.');
  return `/api/${kind}s/${slug}`;
}
function safeRoute(value: string) {
  if (value === '/') return true;
  if (!value.startsWith('/') || value.endsWith('/') || value.length > 256 || /^\/api(?:\/|$)/i.test(value)) return false;
  const parts = value.slice(1).split('/'), params = parts.filter(part => part.startsWith(':'));
  return parts.length <= 16 && params.length <= 8 && new Set(params).size === params.length
    && parts.every(part => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(part) || /^:[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(part));
}
export const externalAddonRouteSchema = z.object({
  method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']), path: z.string().refine(safeRoute),
  /** Omission means SYSTEM_ADMIN only. This never grants a profile. */
  profile: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional(),
  body: z.enum(['none', 'json', 'text']).default('none'), response: z.enum(['json', 'text']).default('json'),
  maxRequestBytes: z.number().int().min(1).max(EXTERNAL_ADDON_MAX_JSON_BYTES).default(64 * 1024),
  maxResponseBytes: z.number().int().min(1).max(EXTERNAL_ADDON_MAX_JSON_BYTES).default(256 * 1024),
}).strict().refine(route => !['GET', 'HEAD'].includes(route.method) || route.body === 'none');
export const externalAddonDeclarationSchema = z.object({
  contractVersion: z.literal(EXTERNAL_ADDON_CONTRACT), routes: z.array(externalAddonRouteSchema).max(64),
  /** A trusted Core broker must separately implement every requested name. */
  capabilities: z.array(identifier).max(16).default([]),
}).strict().refine(value => new Set(value.routes.map(route => `${route.method === 'HEAD' ? 'GET' : route.method}:${route.path.toLowerCase().replace(/:[^/]+/g, ':param')}`)).size === value.routes.length
  && new Set(value.capabilities).size === value.capabilities.length);
export type ExternalAddonDeclaration = z.output<typeof externalAddonDeclarationSchema>;
export type ExternalAddonRoute = z.output<typeof externalAddonRouteSchema>;
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** No prototypes, cycles, accessors or unbounded nesting cross IPC. */
export function boundedJson(value: unknown, maximumBytes = EXTERNAL_ADDON_MAX_JSON_BYTES): JsonValue {
  let nodes = 0;
  const seen = new Set<object>();
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 20_000 || depth > 24) throw new Error('EXTERNAL_ADDON_JSON_INVALID');
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (!item || typeof item !== 'object' || seen.has(item)) throw new Error('EXTERNAL_ADDON_JSON_INVALID');
    if (!Array.isArray(item) && ![null, Object.prototype].includes(Object.getPrototypeOf(item))) throw new Error('EXTERNAL_ADDON_JSON_INVALID');
    seen.add(item);
    for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
      if (Array.isArray(item) && key === 'length') continue;
      if (['__proto__', 'prototype', 'constructor'].includes(key) || !('value' in property)) throw new Error('EXTERNAL_ADDON_JSON_INVALID');
      visit(property.value, depth + 1);
    }
    if (Object.getOwnPropertySymbols(item).length) throw new Error('EXTERNAL_ADDON_JSON_INVALID');
    seen.delete(item);
  };
  visit(value, 0);
  const json = JSON.stringify(value);
  if (!json || new TextEncoder().encode(json).byteLength > maximumBytes) throw new Error('EXTERNAL_ADDON_JSON_LIMIT');
  return JSON.parse(json) as JsonValue;
}
const jsonSchema = z.unknown().transform(value => boundedJson(value));
const stringMap = z.record(z.string().max(100), z.string().max(2048)).refine(value => Object.keys(value).length <= 64);
export const externalAddonRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('http'), method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']), path: z.string().max(2048), params: stringMap,
    query: z.record(z.string().max(100), z.union([z.string().max(2048), z.array(z.string().max(2048)).max(32)]))
      .refine(value => Object.keys(value).length <= 64), body: jsonSchema.optional(), contentType: z.enum(['application/json', 'text/plain']).optional(),
  }).strict(),
  z.object({ kind: z.literal('service'), id: identifier, version: z.string().regex(/^[a-z][a-z0-9.-]{1,90}\/v[1-9][0-9]*$/),
    operation: identifier, input: jsonSchema }).strict(),
  z.object({ kind: z.literal('probe') }).strict(),
]);
export const externalAddonResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('http'), status: z.number().int().min(200).max(599), contentType: z.enum(['application/json', 'text/plain']), body: jsonSchema,
  }).strict().refine(response => response.contentType !== 'text/plain' || typeof response.body === 'string'),
  z.object({ kind: z.literal('service'), output: jsonSchema }).strict(),
  z.object({ kind: z.literal('probe'), ready: z.literal(true) }).strict(),
]);
export type ExternalAddonRequest = z.output<typeof externalAddonRequestSchema>;
export type ExternalAddonResponse = z.output<typeof externalAddonResponseSchema>;
const binding = { protocol: z.literal(EXTERNAL_ADDON_PROTOCOL), generation: z.uuid(), nonce: z.string().regex(/^[a-f0-9]{64}$/), jobId: z.uuid() };
export const externalAddonWorkerFrameSchema = z.discriminatedUnion('type', [
  z.object({ ...binding, type: z.literal('result'), response: externalAddonResponseSchema }).strict(),
  z.object({ ...binding, type: z.literal('failure'), code: z.literal('EXTERNAL_ADDON_EXECUTION_FAILED') }).strict(),
  z.object({ ...binding, type: z.literal('call'), callId: z.uuid(), capability: identifier, input: jsonSchema }).strict(),
]);
export const externalAddonJobSchema = z.object({ ...binding, type: z.literal('invoke'), contractVersion: z.literal(EXTERNAL_ADDON_CONTRACT),
  request: externalAddonRequestSchema, capabilities: z.array(identifier).max(16), maxOutputBytes: z.number().int().min(1).max(EXTERNAL_ADDON_MAX_JSON_BYTES),
}).strict();
export function externalAddonError(code: string, statusCode = 503): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(code), { code, statusCode });
}
