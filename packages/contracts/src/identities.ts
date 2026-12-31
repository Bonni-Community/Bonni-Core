import { z } from 'zod';

export const IDENTITIES_CONTRACT_VERSION = 'bonni.identities/v1' as const;
// Core Person IDs include CUIDs and idempotent identity-* references, not UUIDs.
export const identityIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/);
export const identityIdParamsSchema = z.object({ identityId: identityIdSchema }).strict();
export const identityCodeParamsSchema = identityIdParamsSchema.extend({ codeId: identityIdSchema }).strict();
export const identityCreateSchema = z.object({ displayName: z.string().trim().min(1).max(160) }).strict();
// The existing service owns calendar/expiry validation and its precise errors.
export const identityIssueCodeSchema = z.object({ label: z.string().trim().min(1).max(80), expiresAt: z.string().max(80).nullable().optional() }).strict();
export const identityIdentifySchema = z.object({ code: z.string().min(1).max(200) }).strict();
export const identityEmptyInputSchema = z.object({}).strict();
export const identityCreateHeadersSchema = z.object({ 'Idempotency-Key': z.string().uuid() }).strict();
// Unknown query fields were ignored. Empty q/after retain their legacy meaning.
export const identityListQuerySchema = z.object({ q: z.string().max(160).optional(), after: z.union([z.literal(''), identityIdSchema]).optional() }).strip();
export const identityReferenceSchema = z.object({ identityId: identityIdSchema, personId: identityIdSchema, displayName: z.string(),
  memberId: z.string().nullable(), memberStatus: z.string().nullable() }).strict();
export const identityListResponseSchema = z.object({ identities: z.array(identityReferenceSchema), nextCursor: identityIdSchema.nullable() }).strict();
export const identityCodeSchema = z.object({ id: identityIdSchema, personId: identityIdSchema, label: z.string(),
  createdAt: z.iso.datetime(), expiresAt: z.iso.datetime().nullable(), revokedAt: z.iso.datetime().nullable(), lastUsedAt: z.iso.datetime().nullable() }).strict();
export const identityCodeListSchema = z.array(identityCodeSchema);
export const identityCodeDisplaySchema = z.object({ credential: identityCodeSchema,
  code: z.string().regex(/^BONNI:IDENTITY:v1:[A-Za-z0-9_-]{43}$/), qrCodeDataUrl: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/) }).strict();
export const identityIdentificationSchema = identityReferenceSchema.extend({ medium: z.enum(['QR', 'NFC_OR_BARCODE']), identificationOnly: z.literal(true) }).strict();
export const identityRevokedSchema = z.object({ revoked: z.literal(true) }).strict();
export const identityErrorSchema = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }).strict();
// Existing shared authentication runs before the controller and retains its
// established envelopes, including master-key and permission metadata.
export const identityAuthenticationErrorSchema = z.object({ error: z.string() }).passthrough();
const authError = z.union([identityErrorSchema, identityAuthenticationErrorSchema]);
const errors = { 400: identityErrorSchema, 401: authError, 403: authError, 404: identityErrorSchema,
  409: identityErrorSchema, 423: authError, 429: identityErrorSchema, 503: authError };
const emptyQuery = z.object({}).strip();
const base = '/api/system/user/identities';
export const identitiesApiContracts = {
  identitiesList: { auth: true, method: 'GET', path: base, query: identityListQuerySchema, response: identityListResponseSchema, errorResponses: errors },
  identitiesCreate: { auth: true, method: 'POST', path: base, query: emptyQuery, headers: identityCreateHeadersSchema, body: identityCreateSchema, response: identityReferenceSchema, errorResponses: errors },
  identitiesIdentify: { auth: true, method: 'POST', path: base + '/identify', query: emptyQuery, body: identityIdentifySchema, response: identityIdentificationSchema, errorResponses: errors },
  identitiesRead: { auth: true, method: 'GET', path: base + '/{identityId}', params: identityIdParamsSchema, query: emptyQuery, response: identityReferenceSchema, errorResponses: errors },
  identitiesCodes: { auth: true, method: 'GET', path: base + '/{identityId}/codes', params: identityIdParamsSchema, query: emptyQuery, response: identityCodeListSchema, errorResponses: errors },
  identitiesIssueCode: { auth: true, method: 'POST', path: base + '/{identityId}/codes', params: identityIdParamsSchema, query: emptyQuery, body: identityIssueCodeSchema, response: identityCodeDisplaySchema, errorResponses: errors },
  identitiesDisplayCode: { auth: true, method: 'POST', path: base + '/{identityId}/codes/{codeId}/display', params: identityCodeParamsSchema, query: emptyQuery, body: identityEmptyInputSchema, response: identityCodeDisplaySchema, errorResponses: errors },
  identitiesRevokeCode: { auth: true, method: 'POST', path: base + '/{identityId}/codes/{codeId}/revoke', params: identityCodeParamsSchema, query: emptyQuery, body: identityEmptyInputSchema, response: identityRevokedSchema, errorResponses: errors },
} as const;
export type IdentityCreateInput = z.input<typeof identityCreateSchema>;
export type IdentityIssueCodeInput = z.input<typeof identityIssueCodeSchema>;
export type IdentityIdentifyInput = z.input<typeof identityIdentifySchema>;
export type IdentityListQuery = z.input<typeof identityListQuerySchema>;
export type IdentityCreateHeaders = z.input<typeof identityCreateHeadersSchema>;
export type IdentityReference = z.output<typeof identityReferenceSchema>;
export type IdentityCode = z.output<typeof identityCodeSchema>;
export type IdentityCodeDisplay = z.output<typeof identityCodeDisplaySchema>;
export type IdentityIdentification = z.output<typeof identityIdentificationSchema>;
