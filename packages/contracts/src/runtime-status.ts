import { z } from 'zod';

export const runtimeIdentitySchema = z.object({
    slotName: z.string(), slotRole: z.enum(['active', 'emergency', 'candidate', 'previous', 'idle', 'installer']),
    version: z.string(), imageVersion: z.string().nullable(), updateProbeMode: z.boolean(),
    emergencyHoldDays: z.number(), bootKeyRequired: z.boolean(), startedAt: z.iso.datetime(),
    uptimeSeconds: z.number().int().nonnegative(), pid: z.number().int().positive(),
}).strict();
export const runtimeLiveSchema = z.object({
  ok: z.literal(true), state: z.literal('live'),
  runtime: runtimeIdentitySchema, checkedAt: z.iso.datetime(),
}).strict();

const databaseTargetSchema = z.enum(['normal', 'redundant']);
const databaseConnectionStatusSchema = z.object({ configured: z.boolean(), value: z.string().nullable() }).strict();
export const runtimeDatabaseSchema = z.object({
  ok: z.boolean(), operationMode: z.enum(['local-only', 'server-only', 'local-to-server']),
  syncMode: z.enum(['disabled', 'manual']), syncDirection: z.literal('local-to-server'), serverToLocalAllowed: z.literal(false),
  rules: z.object({ localOnly: z.string(), serverOnly: z.string(), localToServer: z.string(), noServerToLocal: z.string() }).strict(),
  urls: z.object({ local: databaseConnectionStatusSchema, server: databaseConnectionStatusSchema, legacyDatabaseUrl: databaseConnectionStatusSchema }).strict(),
  ports: z.object({ server: z.number(), local: z.number(), localBind: z.string() }).strict(),
  surfaces: z.object({ platform: z.object({ role: z.enum(['local', 'server']) }).strict(), local: z.object({ role: z.enum(['local', 'server']) }).strict() }).strict(),
  routing: z.object({
    mode: z.enum(['normal', 'redundant', 'both']),
    writeTargets: z.object({ normal: z.boolean(), redundant: z.boolean() }).strict(), primary: databaseTargetSchema,
    configured: z.object({ normal: z.boolean(), redundant: z.boolean() }).strict(),
    jsonEmergency: z.object({ enabled: z.boolean() }).strict(), revision: z.number().int().nonnegative(), degraded: z.boolean(),
    lastFailure: z.object({ target: databaseTargetSchema, operation: z.string(), code: z.string(), message: z.string(), at: z.string() }).strict().nullable(),
    // This historical record is read from the persisted routing file. Keep its
    // existing string timestamps and additional metadata; it is not an ISO-only DTO.
    lastFullSync: z.object({ source: databaseTargetSchema, target: databaseTargetSchema, completedAt: z.string() }).passthrough().nullable(),
    maintenance: z.object({ source: databaseTargetSchema, target: databaseTargetSchema, startedAt: z.string() }).strict().nullable(),
    policy: z.literal('normal-primary-redundant-best-effort-json-emergency-manual-replay'),
  }).strict(),
  ready: z.boolean(), message: z.string(),
}).strict();
export const runtimeRestrictionsSchema = z.object({
  writes: z.enum(['database-required', 'limited-json-queue']), allowed: z.array(z.string()), blocked: z.array(z.string()),
}).strict();
export const runtimeFallbackSchema = z.object({
  ok: z.boolean(), mode: z.enum(['database', 'json', 'auto']), slot: z.enum(['active', 'candidate', 'emergency']), active: z.boolean(),
  state: z.enum(['database', 'notlauf', 'unavailable']), reason: z.string().nullable(),
  runtimeSource: z.enum(['database', 'json']), fallbackSource: z.literal('json'),
  database: z.object({ ok: z.boolean(), required: z.boolean(), checkedAt: z.string(), error: z.string().nullable() }).strict(),
  json: z.object({
    ok: z.boolean(), slot: z.enum(['active', 'candidate', 'emergency']), runtimePath: z.string(), installedRuntimePath: z.string(),
    runtimeAvailable: z.boolean(), installedRuntimeAvailable: z.boolean(),
  }).strict(),
  restrictions: runtimeRestrictionsSchema,
}).strict();
export const runtimeReadySchema = runtimeLiveSchema.extend({
  ok: z.boolean(), state: z.enum(['ready', 'degraded', 'unready']), database: runtimeDatabaseSchema,
  runtimeFallback: runtimeFallbackSchema,
  notlauf: z.object({ active: z.boolean(), source: z.enum(['database', 'json']), reason: z.string().nullable(), restrictions: runtimeRestrictionsSchema }).strict(),
});
export const runtimeModuleSummarySchema = z.object({
  ok: z.boolean(),
  modules: z.array(z.object({
    key: z.string(), kind: z.string(), name: z.string(), version: z.string(),
    status: z.enum(['loaded', 'skipped', 'error']), route: z.string().optional(), error: z.string().optional(),
  }).strict()),
  counts: z.object({ total: z.number().int().nonnegative(), loaded: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), error: z.number().int().nonnegative() }).strict(),
}).strict();
export const runtimeLocalUpdateReadySchema = runtimeReadySchema.extend({ modules: runtimeModuleSummarySchema });
export const runtimeUpdateProbeSchema = runtimeReadySchema.extend({
  probe: z.object({
    enabled: z.boolean(), expectedRole: z.literal('candidate'), roleMatches: z.boolean(), imageVersion: z.string().nullable(),
    imageVersionMatches: z.boolean(), databaseRequired: z.literal(true), modules: runtimeModuleSummarySchema,
  }).strict(),
});
export const runtimeSlotConfigSchema = runtimeIdentitySchema.omit({ uptimeSeconds: true });
export const runtimeSlotResponseSchema = z.object({ ok: z.literal(true), runtime: runtimeSlotConfigSchema }).strict();
export type RuntimeSlotResponse = z.infer<typeof runtimeSlotResponseSchema>;
export type RuntimeFallbackResponse = z.infer<typeof runtimeFallbackSchema>;
export type RuntimeLiveResponse = z.infer<typeof runtimeLiveSchema>;
