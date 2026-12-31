import { z } from "zod";

export const CONTACTS_CONTRACT_VERSION = "bonni.contacts/v1" as const;
export const STANDARD_TEMPLATE_ID = "00000000-0000-4000-8000-000000000001";
export const fieldSchema = z.object({
  id: z.uuid(), label: z.string().trim().min(1).max(80),
  type: z.enum(["text", "multiline", "email", "phone", "date", "number", "checkbox", "url"]),
  spacing: z.union([z.literal(0), z.literal(16), z.literal(32)]),
  builtin: z.enum(["email", "phone", "birthDate"]).optional(),
}).strict();
export type ContactField = z.infer<typeof fieldSchema>;
export const templateFieldsSchema = z.array(fieldSchema).max(80).refine(
  fields => new Set(fields.map(f => f.id)).size === fields.length
    && new Set(fields.filter(f => f.builtin).map(f => f.builtin)).size === fields.filter(f => f.builtin).length
    && fields.every(f => !f.builtin || ({email:"email",phone:"phone",birthDate:"date"}[f.builtin] === f.type)),
);
export const groupSchema = z.object({
  name: z.string().trim().min(1).max(80), baseKind: z.enum(["GUEST", "MEMBER"]),
  proposedPermissions: z.array(z.string().regex(/^[a-zA-Z0-9._:-]{1,120}$/)).max(40).default([]),
  copyGroupId: z.uuid().optional(),
}).strict().refine(v => v.baseKind === "MEMBER" || v.proposedPermissions.length === 0);

// Store each edge once; inverse labels are a presentation of that same edge.
export const connectionKinds = {
  PARENT_OF: ["Elternteil von", "Kind von"],
  PARTNER_OF: ["Partner von", "Partner von"],
  MEMBER_OF_FAMILY: ["Familienmitglied von", "Familie von"],
  PARENT_COMPANY_OF: ["Mutterunternehmen von", "Tochterunternehmen von"],
  OWNS: ["Beteiligt an", "Beteiligung von"],
  EMPLOYEE_OF: ["Beschäftigt bei", "Arbeitgeber von"],
  CONTACT_FOR: ["Ansprechperson für", "Kontaktperson"],
  DIRECTOR_OF: ["Geschäftsführung von", "Geführt von"],
  RELATED_TO: ["Verbunden mit", "Verbunden mit"],
} as const;
export type ConnectionKind = keyof typeof connectionKinds;
export const connectionSchema = z.object({
  targetId: z.uuid(), kind: z.enum(Object.keys(connectionKinds) as [ConnectionKind, ...ConnectionKind[]]),
  reverse: z.boolean().default(false),
}).strict();
export const contactInputSchema = z.object({
  kind: z.enum(["PERSON", "FAMILY", "ORGANIZATION"]), groupId: z.uuid(),
  firstName: z.string().trim().max(120).default(""), lastName: z.string().trim().max(120).default(""),
  name: z.string().trim().max(240).default(""),
  values: z.record(z.string(), z.union([z.string().max(10000), z.number().finite(), z.boolean(), z.null()])),
  photo: z.string().max(180000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).nullable().default(null),
  connections: z.array(connectionSchema).max(100).default([]),
  expectedRevision: z.number().int().nonnegative().optional(),
  expectedPersonUpdatedAt: z.iso.datetime().nullable().optional(),
  expectedTemplateRevision: z.number().int().nonnegative(),
  templateFields: templateFieldsSchema.optional(),
}).strict().refine(v => v.kind === "PERSON" ? Boolean(v.firstName || v.lastName) : Boolean(v.name));
export type ContactInput = z.infer<typeof contactInputSchema>;
export const contactCsvSchema = z.object({
  importId: z.uuid(), text: z.string().min(1).max(500000), delimiter: z.enum(["auto", ";", ",", "\t"]).default("auto"),
  kind: z.enum(["PERSON", "FAMILY", "ORGANIZATION"]), groupId: z.uuid().optional(),
  newGroupName: z.string().trim().min(1).max(80).optional(),
  mapping: z.array(z.object({ column: z.number().int().min(0).max(79), target: z.string().max(80) }).strict()).max(80).optional(),
  expectedTemplateRevision: z.number().int().nonnegative().optional(),
  selectedRows: z.array(z.number().int().min(1).max(500)).max(500).refine(rows => new Set(rows).size === rows.length).optional(),
}).strict().refine(input => Boolean(input.groupId) !== Boolean(input.newGroupName));
export type ContactCsvInput = z.infer<typeof contactCsvSchema>;

// Response contracts preserve the existing projection, including empty legacy
// strings and nullable photos. Input refinements remain authoritative.
export const contactRevisionSchema = z.number().int().nonnegative();
export const contactIdSchema = z.uuid();
export const contactIdParamsSchema = z.object({ id: contactIdSchema }).strict();
export const contactListQuerySchema = z.object({ query: z.string().max(160).optional(), cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional() }).strict();
export const contactTemplateUpdateSchema = z.object({ expectedRevision: contactRevisionSchema, fields: templateFieldsSchema }).strict();
// The old HTTP envelope is validated before permission checks; field semantics
// are validated by the domain service after write authorization.
export const contactTemplateUpdateEnvelopeSchema = z.object({ expectedRevision: contactRevisionSchema, fields: z.unknown() }).strict();
export const contactDeleteInputSchema = z.object({ expectedRevision: contactRevisionSchema, expectedGroupRevision: contactRevisionSchema }).strict();
export const contactImportPeopleInputSchema = z.object({ cursor: z.string().min(1).max(100).optional() }).strict();
export const contactGroupResponseSchema = z.object({ id: z.uuid(), name: z.string(), baseKind: z.enum(['GUEST', 'MEMBER']),
  proposedPermissions: z.array(z.string()), revision: contactRevisionSchema,
  template: z.object({ id: z.uuid(), revision: contactRevisionSchema, fields: templateFieldsSchema }).strict() }).strict();
export const contactGroupsResponseSchema = z.array(contactGroupResponseSchema);
export const contactSummarySchema = z.object({ id: z.uuid(), kind: z.enum(['PERSON', 'FAMILY', 'ORGANIZATION']),
  displayName: z.string(), firstName: z.string(), lastName: z.string(), groupId: z.uuid(), groupName: z.string(), photo: z.string().nullable() }).strict();
export const contactListResponseSchema = z.object({ contacts: z.array(contactSummarySchema), nextCursor: z.uuid().nullable() }).strict();
export const contactDetailSchema = contactSummarySchema.extend({ name: z.string(), revision: contactRevisionSchema,
  personUpdatedAt: z.iso.datetime().nullable(), group: contactGroupResponseSchema,
  values: z.record(z.string(), z.json()), connections: z.array(z.object({ id: z.uuid(), kind: z.enum(Object.keys(connectionKinds) as [ConnectionKind, ...ConnectionKind[]]),
    reverse: z.boolean(), target: contactSummarySchema }).strict()) }).strict();
export const contactDeletionInfoSchema = z.object({ revision: contactRevisionSchema, groupRevision: contactRevisionSchema,
  groupName: z.string(), deleteGroup: z.boolean() }).strict();
export const contactDeletedSchema = z.object({ deleted: z.literal(true), groupDeleted: z.boolean() }).strict();
export const contactPeopleImportedSchema = z.object({ contractVersion: z.literal(CONTACTS_CONTRACT_VERSION), imported: contactRevisionSchema, nextCursor: z.string().nullable() }).strict();
export const contactCsvImportedSchema = z.object({ imported: contactRevisionSchema, skipped: contactRevisionSchema,
  contactIds: z.array(z.uuid()), groupId: z.uuid() }).strict();
export const contactCsvPreviewSchema = z.object({ headers: z.array(z.string()), delimiter: z.enum([';', ',', '\t']),
  mapping: z.array(z.object({ column: z.number().int().nonnegative(), target: z.string() }).strict()),
  fields: z.array(fieldSchema), addedFields: z.array(fieldSchema), templateRevision: contactRevisionSchema,
  rows: z.array(z.object({ row: z.number().int().positive(), cells: z.array(z.string()), firstName: z.string(), lastName: z.string(),
    name: z.string(), displayName: z.string(), values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    error: z.string(), possibleDuplicate: z.boolean() }).strict()) }).strict();
export const contactsErrorSchema = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }).strict();
const emptyQuery = z.object({}).strict();
const errors = { 400: contactsErrorSchema, 403: contactsErrorSchema, 404: contactsErrorSchema,
  409: contactsErrorSchema, 423: contactsErrorSchema, 503: contactsErrorSchema };
export const contactsApiContracts = {
  contactsList: { auth: true, method: 'GET', path: '/api/contacts', query: contactListQuerySchema, response: contactListResponseSchema, errorResponses: errors },
  contactsCreate: { auth: true, method: 'POST', path: '/api/contacts', query: emptyQuery, body: contactInputSchema, response: contactDetailSchema, errorResponses: errors },
  contactsRead: { auth: true, method: 'GET', path: '/api/contacts/{id}', params: contactIdParamsSchema, query: emptyQuery, response: contactDetailSchema, errorResponses: errors },
  contactsUpdate: { auth: true, method: 'PUT', path: '/api/contacts/{id}', params: contactIdParamsSchema, query: emptyQuery, body: contactInputSchema, response: contactDetailSchema, errorResponses: errors },
  contactsDelete: { auth: true, method: 'DELETE', path: '/api/contacts/{id}', params: contactIdParamsSchema, query: emptyQuery, body: contactDeleteInputSchema, response: contactDeletedSchema, errorResponses: errors },
  contactsDeletionInfo: { auth: true, method: 'GET', path: '/api/contacts/{id}/deletion', params: contactIdParamsSchema, query: emptyQuery, response: contactDeletionInfoSchema, errorResponses: errors },
  contactsGroups: { auth: true, method: 'GET', path: '/api/contacts/groups', query: emptyQuery, response: contactGroupsResponseSchema, errorResponses: errors },
  contactsCreateGroup: { auth: true, method: 'POST', path: '/api/contacts/groups', query: emptyQuery, body: groupSchema, response: contactGroupResponseSchema, errorResponses: errors },
  contactsUpdateTemplate: { auth: true, method: 'PUT', path: '/api/contacts/groups/{id}/template', params: contactIdParamsSchema, query: emptyQuery, body: contactTemplateUpdateSchema, response: contactGroupResponseSchema, errorResponses: errors },
  contactsImportPeople: { auth: true, method: 'POST', path: '/api/contacts/import-people', query: emptyQuery, body: contactImportPeopleInputSchema, response: contactPeopleImportedSchema, errorResponses: errors },
  contactsPreviewCsv: { auth: true, method: 'POST', path: '/api/contacts/csv/preview', query: emptyQuery, body: contactCsvSchema, response: contactCsvPreviewSchema, errorResponses: errors },
  contactsImportCsv: { auth: true, method: 'POST', path: '/api/contacts/csv/import', query: emptyQuery, body: contactCsvSchema, response: contactCsvImportedSchema, errorResponses: errors },
} as const;
export type ContactDetail = z.output<typeof contactDetailSchema>;
export type ContactGroup = z.output<typeof contactGroupResponseSchema>;
export type ContactListQuery = z.input<typeof contactListQuerySchema>;
export type ContactWriteInput = z.input<typeof contactInputSchema>;
export type ContactGroupInput = z.input<typeof groupSchema>;
export type ContactCsvRequest = z.input<typeof contactCsvSchema>;
export type ContactTemplateUpdate = z.input<typeof contactTemplateUpdateSchema>;
export type ContactDeleteInput = z.input<typeof contactDeleteInputSchema>;
