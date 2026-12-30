import { z } from "zod";
import { connectionSchema } from "@bonni/core-contracts";
export { CONTACTS_CONTRACT_VERSION, STANDARD_TEMPLATE_ID, fieldSchema, templateFieldsSchema, groupSchema, connectionKinds, connectionSchema, contactInputSchema, contactCsvSchema } from "@bonni/core-contracts";
export type { ContactField, ContactInput, ContactCsvInput, ConnectionKind } from "@bonni/core-contracts";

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
