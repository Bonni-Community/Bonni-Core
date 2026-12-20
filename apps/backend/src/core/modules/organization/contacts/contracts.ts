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

export class ContactsError extends Error {
  constructor(public code: string, public statusCode = 400) { super(code); }
}
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ContactsError("CONTACTS_PAYLOAD_INVALID");
  return parsed.data;
}
export function normalizeConnection(fromId: string, input: z.infer<typeof connectionSchema>) {
  let from = input.reverse ? input.targetId : fromId;
  let to = input.reverse ? fromId : input.targetId;
  if (from === to) throw new ContactsError("CONTACTS_SELF_CONNECTION");
  if (["PARTNER_OF", "RELATED_TO"].includes(input.kind) && from > to) [from, to] = [to, from];
  return { fromId: from, toId: to, kind: input.kind };
}
