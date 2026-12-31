import { z } from 'zod';

export const NFC_MANAGEMENT_CONTRACT_VERSION = 'bonni.nfc-management/v1' as const;
// Existing member/tag references are opaque; they are not restricted to UUIDs.
export const nfcReferenceSchema = z.string().min(1);
export const nfcMemberParamsSchema = z.object({ memberId: nfcReferenceSchema }).strict();
export const nfcTagParamsSchema = nfcMemberParamsSchema.extend({ tagId: nfcReferenceSchema }).strict();
export const nfcRegisterSchema = z.object({
  code: z.string().min(1).max(128),
  label: z.string().trim().min(1).max(80),
  kind: z.enum(['NFC', 'BARCODE']).optional(),
  loginAccountId: z.string().min(1).max(100).nullable().optional(),
}).strict();
export const nfcTagSchema = z.object({
  id: nfcReferenceSchema,
  memberId: nfcReferenceSchema,
  loginAccountId: z.string().nullable(),
  label: z.string(),
  // The stored public kind is a string in the existing model, whereas new
  // registrations accept only the two currently supported input kinds.
  kind: z.string(),
  createdAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
  lastUsedAt: z.iso.datetime().nullable(),
}).strict();
// Only active registrations are capped at twenty; revoked history is unbounded.
export const nfcTagListSchema = z.array(nfcTagSchema);
export const nfcRevokedSchema = z.object({ ok: z.literal(true) }).strict();
export const nfcErrorSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  message: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
}).strict();
export const nfcAuthenticationErrorSchema = z.object({ error: z.string() }).passthrough();
const authError = z.union([nfcErrorSchema, nfcAuthenticationErrorSchema]);
const errors = { 400: nfcErrorSchema, 401: authError, 403: authError, 404: nfcErrorSchema,
  409: nfcErrorSchema, 423: authError, 429: nfcErrorSchema, 503: authError };
const query = z.object({}).strip();
const base = '/api/system/user/members/{memberId}/nfc';
export const nfcApiContracts = {
  nfcList: { auth: true, method: 'GET', path: base, params: nfcMemberParamsSchema, query,
    response: nfcTagListSchema, errorResponses: errors },
  nfcRegister: { auth: true, method: 'POST', path: base, params: nfcMemberParamsSchema, query,
    body: nfcRegisterSchema, response: nfcTagSchema, errorResponses: errors },
  // Legacy revoke ignores its body. The SDK may omit it, and no new strict
  // empty-object validator may reject an old caller's additional body fields.
  nfcRevoke: { auth: true, method: 'POST', path: base + '/{tagId}/revoke', params: nfcTagParamsSchema, query,
    response: nfcRevokedSchema, errorResponses: errors },
} as const;
export type NfcRegisterInput = z.input<typeof nfcRegisterSchema>;
export type NfcTag = z.output<typeof nfcTagSchema>;
export type NfcTagList = z.output<typeof nfcTagListSchema>;
export type NfcRevoked = z.output<typeof nfcRevokedSchema>;
