import { z } from 'zod';

export const PRESENCE_CONTRACT_VERSION = 'bonni.presence/v1' as const;
// These identifiers are existing opaque Core references, not UUIDs.
export const presenceMemberParamsSchema = z.object({ memberId: z.string() }).strict();
export const presenceBridgeParamsSchema = z.object({ id: z.string() }).strict();
export const presenceMarkSchema = z.object({
  memberId: z.string().min(1).max(100).optional(),
  code: z.string().min(1).max(128).optional(),
  status: z.enum(['IN', 'OUT', 'UNKNOWN']),
  expectedVersion: z.number().int().nonnegative().optional(),
}).strict().refine(value => Boolean(value.memberId) !== Boolean(value.code))
  .describe('Exactly one of memberId and code is required.')
  .meta({ anyOf: [
    { required: ['memberId'], not: { required: ['code'] } },
    { required: ['code'], not: { required: ['memberId'] } },
  ] });
export const presenceSettingsSchema = z.object({ timeoutMinutes: z.number().int().min(5).max(1440) }).strict();
export const presenceBridgeCreateSchema = z.object({ label: z.string().trim().min(1).max(80), scope: z.enum(['COUNT', 'MEMBERS']) }).strict();

const instant = z.iso.datetime();
export const presenceStateSchema = z.object({
  memberId: z.string(), status: z.enum(['IN', 'OUT', 'UNKNOWN', 'EXPIRED']), present: z.boolean().nullable(),
  changedAt: instant.nullable(), version: z.number().int().nonnegative(), lastSeenAt: instant.nullable(),
  secondsSinceLastSeen: z.number().int().nonnegative().nullable(), presentUntil: instant.nullable(),
}).strict();
export const presenceSettingsResponseSchema = presenceSettingsSchema;
export const presenceCountsSchema = z.object({
  asOf: instant, timeoutMinutes: z.number().int().min(5).max(1440),
  memberCount: z.number().int().nonnegative(), presentCount: z.number().int().nonnegative(),
  absentCount: z.number().int().nonnegative(), expiredCount: z.number().int().nonnegative(), unknownCount: z.number().int().nonnegative(),
}).strict();
export const presenceOverviewSchema = presenceCountsSchema.extend({
  truncated: z.boolean(), members: z.array(presenceStateSchema.extend({ displayName: z.string() }).strict()),
}).strict();
export const presenceBridgeRecordSchema = z.object({
  id: z.string(), label: z.string(), scope: z.enum(['COUNT', 'MEMBERS']),
  createdAt: instant, expiresAt: instant, revokedAt: instant.nullable(),
}).strict();
export const presenceBridgesSchema = z.array(presenceBridgeRecordSchema);
export const presenceBridgeCreatedSchema = presenceBridgeRecordSchema.extend({ token: z.string().regex(/^bonni-presence-[A-Za-z0-9_-]{43}$/) }).strict();
export const presenceBridgeRevokedSchema = z.object({ ok: z.literal(true) }).strict();
export const presenceBridgeMemberSchema = presenceStateSchema.extend({ asOf: instant, timeoutMinutes: z.number().int().min(5).max(1440) }).strict();
export const presenceErrorSchema = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }).strict();
export const presenceAuthenticationErrorSchema = z.object({ error: z.string() }).passthrough();
const authError = z.union([presenceErrorSchema, presenceAuthenticationErrorSchema]);
const errors = { 400: presenceErrorSchema, 401: authError, 403: authError, 404: presenceErrorSchema, 405: authError,
  409: presenceErrorSchema, 423: authError, 429: presenceErrorSchema, 503: authError };
const emptyQuery = z.object({}).strip();
const base = '/api/system/user/presence', bridge = '/api/bridge/presence';
export const presenceApiContracts = {
  presenceOverview: { auth: true, method: 'GET', path: base, query: emptyQuery, response: presenceOverviewSchema, errorResponses: errors },
  presenceMark: { auth: true, method: 'POST', path: base, query: emptyQuery, body: presenceMarkSchema, response: presenceStateSchema, errorResponses: errors },
  presenceSettings: { auth: true, method: 'POST', path: base + '/settings', query: emptyQuery, body: presenceSettingsSchema, response: presenceSettingsResponseSchema, errorResponses: errors },
  presenceBridges: { auth: true, method: 'GET', path: base + '/bridges', query: emptyQuery, response: presenceBridgesSchema, errorResponses: errors },
  presenceBridgeCreate: { auth: true, method: 'POST', path: base + '/bridges', query: emptyQuery, body: presenceBridgeCreateSchema, response: presenceBridgeCreatedSchema, errorResponses: errors },
  presenceBridgeRevoke: { auth: true, method: 'POST', path: base + '/bridges/{id}/revoke', params: presenceBridgeParamsSchema, query: emptyQuery, response: presenceBridgeRevokedSchema, errorResponses: errors },
  // This Bearer is a separately scoped bridge token, never a Core session.
  presenceBridgeRead: { auth: true, authKind: 'presence-bridge', method: 'GET', path: bridge, query: emptyQuery, response: presenceCountsSchema, errorResponses: errors },
  presenceBridgeMemberRead: { auth: true, authKind: 'presence-bridge', method: 'GET', path: bridge + '/members/{memberId}', params: presenceMemberParamsSchema, query: emptyQuery, response: presenceBridgeMemberSchema, errorResponses: errors },
} as const;
export type PresenceMarkInput = z.input<typeof presenceMarkSchema>;
export type PresenceSettingsInput = z.input<typeof presenceSettingsSchema>;
export type PresenceBridgeCreateInput = z.input<typeof presenceBridgeCreateSchema>;
export type PresenceState = z.output<typeof presenceStateSchema>;
export type PresenceOverview = z.output<typeof presenceOverviewSchema>;
export type PresenceBridgeRecord = z.output<typeof presenceBridgeRecordSchema>;
