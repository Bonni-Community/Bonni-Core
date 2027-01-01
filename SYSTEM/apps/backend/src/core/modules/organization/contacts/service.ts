import { createHash, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { assertContactsAccess } from "./access.js";
import {
  CONTACTS_CONTRACT_VERSION, STANDARD_TEMPLATE_ID, ContactsError, contactInputSchema,
  groupSchema, normalizeConnection, parseInput, templateFieldsSchema,
  contactCsvSchema, type ContactField, type ContactInput, type ContactCsvInput,
} from "./contracts.js";
import { prepareContactCsv } from "./csv.js";

type Tx = Prisma.TransactionClient;
const personSelect = { id: true, firstName: true, lastName: true, displayName: true,
  email: true, phone: true, birthDate: true, updatedAt: true } as const;
const detailInclude = { person: { select: personSelect }, group: { include: { template: true } } } as const;
type ContactProjection = Prisma.ContactGetPayload<{ include: typeof detailInclude }>;
type GroupProjection = Prisma.ContactGroupGetPayload<{ include: { template: true } }>;
const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const live = { deletedAt: null };

function display(contact: ContactProjection) {
  return contact.kind === "PERSON"
    ? [contact.person?.firstName, contact.person?.lastName].filter(Boolean).join(" ") || contact.person?.displayName || "Ohne Namen"
    : contact.name || "Ohne Namen";
}
function groupDto(group: GroupProjection) {
  return { id: group.id, name: group.name, baseKind: group.baseKind,
    proposedPermissions: group.proposedPermissions, revision: group.revision,
    template: { id: group.template.id, revision: group.template.revision, fields: group.template.fields } };
}
function summary(contact: ContactProjection) {
  return { id: contact.id, kind: contact.kind, displayName: display(contact),
    firstName: contact.person?.firstName || (!contact.person?.lastName ? contact.person?.displayName || "" : ""), lastName: contact.person?.lastName || "",
    groupId: contact.groupId, groupName: contact.group.name, photo: contact.photo };
}
function canonicalValues(contact: ContactProjection, fields: ContactField[]) {
  const values: Record<string, unknown> = {};
  const stored = contact.values && typeof contact.values === "object" && !Array.isArray(contact.values) ? contact.values : {};
  for (const field of fields) {
    values[field.id] = field.builtin && contact.person
      ? field.builtin === "birthDate" ? iso(contact.person.birthDate)?.slice(0, 10) ?? "" : contact.person[field.builtin] ?? ""
      : stored[field.id] ?? "";
  }
  return values;
}
function validatedValues(input: ContactInput, fields: ContactField[]) {
  const byId = new Map(fields.map(field => [field.id, field]));
  const result: Record<string, string | number | boolean | null> = {};
  for (const [id, value] of Object.entries(input.values)) {
    const field = byId.get(id);
    if (!field) throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
    if (value !== "" && value !== null) {
      const valid = field.type === "checkbox" ? typeof value === "boolean"
        : field.type === "number" ? typeof value === "number"
        : typeof value === "string";
      if (!valid) throw new ContactsError("CONTACTS_VALUE_INVALID");
      if (field.type === "date" && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)
        || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw new ContactsError("CONTACTS_VALUE_INVALID");
      if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value))) throw new ContactsError("CONTACTS_VALUE_INVALID");
      if (field.type === "url" && !/^https?:\/\/[^\s]+$/i.test(String(value))) throw new ContactsError("CONTACTS_VALUE_INVALID");
    }
    result[id] = value;
  }
  return result;
}
function assertTemplateCompatible(previous: ContactField[], next: ContactField[]) {
  for (const field of next) {
    const old = previous.find(candidate => candidate.id === field.id);
    if (old && (old.type !== field.type || old.builtin !== field.builtin)) throw new ContactsError("CONTACTS_FIELD_TYPE_IMMUTABLE", 409);
  }
}

/** Core-owned storage, deliberately without Account/Role/Session write delegates. */
export class ContactsService {
  constructor(private readonly db: PrismaClient) {}

  private async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.db.$transaction(work, { isolationLevel: "Serializable", timeout: 30000 }); }
      catch (error) {
        if ((error as { code?: unknown } | null)?.code === "P2034" && attempt < 3) continue;
        throw error;
      }
    }
  }
  private async audit(tx: Tx, event: string, targetId: string, accountId: string) {
    await tx.auditLog.create({ data: { category: "DATA", event, result: "SUCCESS", accountId, targetType: "Contact", targetId } });
  }
  private async assertPersonWritable(tx: Tx, personId: string | null) {
    if (personId && await tx.account.findFirst({ where: { personId, passwordRecoveryLockedAt: { not: null } }, select: { id: true } })) {
      throw new ContactsError("PASSWORD_RECOVERY_LOCKED", 423);
    }
  }
  private async group(tx: Tx, id: string) {
    const group = await tx.contactGroup.findFirst({ where: { id, ...live }, include: { template: true } });
    if (!group) throw new ContactsError("CONTACTS_GROUP_NOT_FOUND", 404);
    return group;
  }
  private async contact(tx: Tx, id: string) {
    const contact = await tx.contact.findFirst({ where: { id, ...live }, include: detailInclude });
    if (!contact) throw new ContactsError("CONTACTS_NOT_FOUND", 404);
    return contact;
  }
  private async lockGroup(tx: Tx, id: string) {
    if (!(await tx.contactGroup.updateMany({ where: { id, ...live }, data: { revision: { increment: 1 } } })).count) {
      throw new ContactsError("CONTACTS_GROUP_NOT_FOUND", 404);
    }
  }
  private async removeEmptyGroup(tx: Tx, id: string) {
    if (!await tx.contact.count({ where: { groupId: id, ...live } })) {
      await tx.contactGroup.update({ where: { id }, data: { deletedAt: new Date(), revision: { increment: 1 } } });
      return true;
    }
    return false;
  }

  async groups() {
    assertContactsAccess("read");
    return (await this.db.contactGroup.findMany({ where: live, include: { template: true }, orderBy: { name: "asc" } })).map(groupDto);
  }
  async createGroup(value: unknown) {
    const actor = assertContactsAccess("write");
    const input = parseInput(groupSchema, value);
    return this.transaction(async tx => {
      if (await tx.contactGroup.findFirst({ where: { ...live, name: { equals: input.name, mode: "insensitive" } } })) {
        throw new ContactsError("CONTACTS_GROUP_EXISTS", 409);
      }
      const source = input.copyGroupId ? (await this.group(tx, input.copyGroupId)).template : await tx.contactTemplate.upsert({
        where: { id: STANDARD_TEMPLATE_ID }, create: { id: STANDARD_TEMPLATE_ID, fields: [] }, update: {},
      });
      const group = await tx.contactGroup.create({ data: {
        name: input.name, baseKind: input.baseKind, proposedPermissions: input.proposedPermissions,
        template: { create: { fields: source.fields as Prisma.InputJsonValue } },
      }, include: { template: true } });
      await this.audit(tx, "CONTACT_GROUP_CREATED", group.id, actor.accountId);
      return groupDto(group);
    });
  }
  async updateTemplate(groupId: string, expectedRevision: number, value: unknown) {
    const actor = assertContactsAccess("write");
    const fields = parseInput(templateFieldsSchema, value);
    return this.transaction(async tx => {
      const group = await this.group(tx, groupId);
      assertTemplateCompatible(group.template.fields as ContactField[], fields);
      await this.lockGroup(tx, groupId);
      const changed = await tx.contactTemplate.updateMany({
        where: { id: group.templateId, revision: expectedRevision }, data: { fields: json(fields), revision: { increment: 1 } },
      });
      if (!changed.count) throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
      await this.audit(tx, "CONTACT_TEMPLATE_UPDATED", groupId, actor.accountId);
      return groupDto(await this.group(tx, groupId));
    });
  }
  async list(options: { query?: string; cursor?: string; limit?: number } = {}) {
    assertContactsAccess("read");
    const query = String(options.query || "").trim().slice(0, 160);
    const limit = Math.max(1, Math.min(100, options.limit || 100));
    const where = { ...live, ...(query ? { OR: [
      { name: { contains: query, mode: "insensitive" as const } },
      { person: { displayName: { contains: query, mode: "insensitive" as const } } },
      { person: { firstName: { contains: query, mode: "insensitive" as const } } },
      { person: { lastName: { contains: query, mode: "insensitive" as const } } },
    ] } : {}) };
    const rows = await this.db.contact.findMany({ where, include: detailInclude,
      orderBy: [{ person: { lastName: "asc" } }, { name: "asc" }, { id: "asc" }],
      ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}), take: limit + 1 });
    return { contacts: rows.slice(0, limit).map(summary), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
  }
  async read(id: string) {
    assertContactsAccess("read");
    const contact = await this.contact(this.db, id);
    const edges = await this.db.contactConnection.findMany({
      where: { OR: [{ fromId: id }, { toId: id }], from: live, to: live },
      include: { from: { include: detailInclude }, to: { include: detailInclude } }, orderBy: { createdAt: "asc" },
    });
    return { ...summary(contact), name: contact.name || "", revision: contact.revision,
      personUpdatedAt: iso(contact.person?.updatedAt), group: groupDto(contact.group),
      values: canonicalValues(contact, contact.group.template.fields as ContactField[]),
      connections: edges.map(edge => ({ id: edge.id, kind: edge.kind, reverse: edge.toId === id,
        target: summary(edge.toId === id ? edge.from : edge.to) })),
    };
  }
  async save(id: string | null, value: unknown) {
    const actor = assertContactsAccess("write");
    const input = parseInput(contactInputSchema, value);
    const resultId = await this.transaction(tx => this.saveContact(tx, id, input, actor.accountId));
    return this.read(resultId);
  }
  private async saveContact(tx: Tx, id: string | null, input: ContactInput, accountId: string) {
    const current = id ? await this.contact(tx, id) : null;
    if (current && (input.expectedRevision !== current.revision || input.kind !== current.kind
      || iso(current.person?.updatedAt) !== (input.expectedPersonUpdatedAt ?? null))) throw new ContactsError("CONTACTS_CHANGED", 409);
    await this.assertPersonWritable(tx, current?.personId || null);
    const group = await this.group(tx, input.groupId);
    // Serializes membership moves, creation and deleting the last contact.
    for (const groupId of [...new Set([input.groupId, current?.groupId].filter(Boolean) as string[])].sort()) await this.lockGroup(tx, groupId);
    if (group.template.revision !== input.expectedTemplateRevision) throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
    const fields = input.templateFields ?? group.template.fields as ContactField[];
    assertTemplateCompatible(group.template.fields as ContactField[], fields);
    if (input.templateFields) {
      await tx.contactTemplate.update({ where: { id: group.templateId }, data: { fields: json(fields), revision: { increment: 1 } } });
      await this.audit(tx, "CONTACT_TEMPLATE_UPDATED", group.id, accountId);
    }
    const values = validatedValues(input, fields);
    const personData: Prisma.PersonUncheckedCreateInput = { firstName: input.firstName || null, lastName: input.lastName || null,
      displayName: [input.firstName, input.lastName].filter(Boolean).join(" ") };
    const storedValues = { ...(current?.values as Record<string, unknown> || {}) };
    for (const field of fields) {
      if (!(field.id in values)) continue;
      if (field.builtin && input.kind === "PERSON") {
        const value = values[field.id];
        if (value !== null && value !== '' && typeof value !== 'string') throw new ContactsError('CONTACTS_VALUE_INVALID');
        if (field.builtin === 'birthDate') personData.birthDate = value === '' || value === null ? null : new Date(`${value}T00:00:00.000Z`);
        else personData[field.builtin] = value === '' ? null : value;
      } else storedValues[field.id] = values[field.id];
    }
    let personId = current?.personId ?? null;
    if (input.kind === "PERSON") {
      if (personId) {
        const updated = await tx.person.updateMany({ where: { id: personId, updatedAt: current!.person!.updatedAt }, data: personData });
        if (!updated.count) throw new ContactsError("CONTACTS_CHANGED", 409);
      } else personId = (await tx.person.create({ data: personData })).id;
    }
    const data = { groupId: group.id, name: input.kind === "PERSON" ? null : input.name,
      values: json(storedValues), photo: input.photo };
    const contact = current ? await tx.contact.update({ where: { id: current.id }, data: { ...data, revision: { increment: 1 } } })
      : await tx.contact.create({ data: { ...data, id: randomUUID(), personId, kind: input.kind } });
    const desired = input.connections.map(connection => normalizeConnection(contact.id, connection));
    for (const targetId of [...new Set(input.connections.map(edge => edge.targetId))]) await this.contact(tx, targetId);
    const key = (edge: { fromId: string; toId: string; kind: string }) => `${edge.fromId}:${edge.toId}:${edge.kind}`;
    if (new Set(desired.map(key)).size !== desired.length) throw new ContactsError("CONTACTS_DUPLICATE_CONNECTION");
    const previous = await tx.contactConnection.findMany({ where: { OR: [{ fromId: contact.id }, { toId: contact.id }] } });
    const wantedKeys = new Set(desired.map(key)), oldKeys = new Set(previous.map(key));
    const added = desired.filter(edge => !oldKeys.has(key(edge)));
    const removed = previous.filter(edge => !wantedKeys.has(key(edge)));
    const affectedIds = [...new Set([...added, ...removed].flatMap(edge => [edge.fromId, edge.toId]))].filter(targetId => targetId !== contact.id).sort();
    for (const targetId of affectedIds) {
      const target = await this.contact(tx, targetId);
      await this.assertPersonWritable(tx, target.personId);
      await tx.contact.update({ where: { id: targetId }, data: { revision: { increment: 1 } } });
    }
    if (removed.length) await tx.contactConnection.deleteMany({ where: { id: { in: removed.map(edge => edge.id) } } });
    for (const edge of added) await tx.contactConnection.create({ data: { ...edge, id: randomUUID() } });
    if (current && current.groupId !== input.groupId) await this.removeEmptyGroup(tx, current.groupId);
    await this.audit(tx, current ? "CONTACT_UPDATED" : "CONTACT_CREATED", contact.id, accountId);
    return contact.id;
  }
  async deletionInfo(id: string) {
    assertContactsAccess("write");
    const contact = await this.contact(this.db, id);
    const count = await this.db.contact.count({ where: { ...live, groupId: contact.groupId } });
    return { revision: contact.revision, groupRevision: contact.group.revision,
      groupName: contact.group.name, deleteGroup: count === 1 };
  }

  private async csvPreview(tx: Tx, input: ContactCsvInput) {
    const group = input.groupId ? await this.group(tx, input.groupId) : null;
    const standard = group ? null : await tx.contactTemplate.findUnique({ where: { id: STANDARD_TEMPLATE_ID } });
    const templateRevision = group?.template.revision ?? 0;
    if (input.expectedTemplateRevision !== undefined && input.expectedTemplateRevision !== templateRevision) throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
    const preview = prepareContactCsv(input, (group?.template.fields ?? standard?.fields ?? []) as ContactField[]);
    const names = new Set<string>(), emails = new Set<string>();
    const emailField = preview.fields.find(field => field.builtin === "email");
    for (const row of preview.rows) {
      if (row.error) continue;
      const email = String(emailField ? row.values[emailField.id] ?? "" : "").toLowerCase();
      const name = row.displayName.toLocaleLowerCase("de");
      const existing = input.kind === "PERSON" ? await tx.person.findFirst({ where: { OR: [
        { displayName: { equals: row.displayName, mode: "insensitive" } },
        ...(email ? [{ email: { equals: email, mode: "insensitive" as const } }] : []),
      ] }, select: { id: true } }) : await tx.contact.findFirst({ where: { ...live, kind: input.kind, name: { equals: row.name, mode: "insensitive" } }, select: { id: true } });
      row.possibleDuplicate = Boolean(existing || names.has(name) || email && emails.has(email));
      names.add(name); if (email) emails.add(email);
    }
    return { ...preview, templateRevision };
  }
  async previewCsv(value: unknown) {
    assertContactsAccess("write");
    const input = parseInput(contactCsvSchema, value);
    return this.transaction(tx => this.csvPreview(tx, input));
  }
  async importCsv(value: unknown) {
    const actor = assertContactsAccess("write");
    const input = parseInput(contactCsvSchema, value);
    if (!input.selectedRows?.length || input.expectedTemplateRevision === undefined) throw new ContactsError("CONTACTS_CSV_SELECTION");
    const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return this.transaction(async tx => {
      // Replaying the same import after a lost response must not create duplicates.
      const previous = await tx.auditLog.findFirst({ where: { event: "CONTACT_CSV_IMPORTED", targetId: input.importId, targetType: "ContactCsvImport" } });
      if (previous) {
        const stored = previous.metadataJson as { digest?: string; result?: Prisma.JsonObject } | null;
        if (previous.accountId !== actor.accountId || stored?.digest !== digest || !stored.result) throw new ContactsError("CONTACTS_CSV_IMPORT_CHANGED", 409);
        return stored.result;
      }
      const preview = await this.csvPreview(tx, input);
      const selected = preview.rows.filter(row => input.selectedRows!.includes(row.row));
      if (selected.length !== input.selectedRows!.length || selected.some(row => row.error)) throw new ContactsError("CONTACTS_CSV_SELECTION");
      const fields = parseInput(templateFieldsSchema, preview.fields);
      let group;
      if (input.groupId) group = await this.group(tx, input.groupId);
      else {
        if (await tx.contactGroup.findFirst({ where: { ...live, name: { equals: input.newGroupName!, mode: "insensitive" } } })) throw new ContactsError("CONTACTS_GROUP_EXISTS", 409);
        group = await tx.contactGroup.create({ data: { name: input.newGroupName!, baseKind: "GUEST", proposedPermissions: [], template: { create: { fields: json(fields) } } }, include: { template: true } });
      }
      let revision = group.template.revision;
      if (input.groupId && preview.addedFields.length) {
        await this.lockGroup(tx, group.id);
        await tx.contactTemplate.update({ where: { id: group.templateId }, data: { fields: json(fields), revision: { increment: 1 } } });
        revision++;
        await this.audit(tx, "CONTACT_TEMPLATE_UPDATED", group.id, actor.accountId);
      }
      const contactIds = [];
      for (const row of selected) contactIds.push(await this.saveContact(tx, null, parseInput(contactInputSchema, {
        kind: input.kind, groupId: group.id, firstName: row.firstName, lastName: row.lastName, name: row.name,
        values: row.values, photo: null, connections: [], expectedTemplateRevision: revision,
      }), actor.accountId));
      const result = { imported: contactIds.length, skipped: preview.rows.length - selected.length, contactIds, groupId: group.id };
      await tx.auditLog.create({ data: { category: "DATA", event: "CONTACT_CSV_IMPORTED", result: "SUCCESS", accountId: actor.accountId,
        targetType: "ContactCsvImport", targetId: input.importId, metadataJson: json({ digest, result }) } });
      return result;
    });
  }
  async remove(id: string, expectedRevision: number, expectedGroupRevision: number) {
    const actor = assertContactsAccess("write");
    return this.transaction(async tx => {
      const contact = await this.contact(tx, id);
      if (contact.revision !== expectedRevision || contact.group.revision !== expectedGroupRevision) throw new ContactsError("CONTACTS_CHANGED", 409);
      await this.assertPersonWritable(tx, contact.personId);
      await this.lockGroup(tx, contact.groupId);
      // Do not delete Person, MemberProfile, Account, credentials, roles or sessions.
      await tx.contact.update({ where: { id }, data: { deletedAt: new Date(), revision: { increment: 1 } } });
      const groupDeleted = await this.removeEmptyGroup(tx, contact.groupId);
      await this.audit(tx, "CONTACT_DELETED", id, actor.accountId);
      return { deleted: true, groupDeleted };
    });
  }

  /** Explicit, repeatable backfill. No account is created, linked or altered. */
  async importPeople(cursor?: string) {
    const actor = assertContactsAccess("write");
    return this.transaction(async tx => {
      const rows = await tx.person.findMany({
        where: { contact: null, OR: [{ accounts: { none: {} } }, { accounts: { some: { type: { in: ["MEMBER", "ADMIN"] }, isSandbox: false } } }] },
        include: { member: { select: { id: true } } }, orderBy: { id: "asc" }, take: 200,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      let imported = 0;
      for (const person of rows) {
        // Recovery-locked identities remain untouched; a later import can retry.
        if (await tx.account.findFirst({ where: { personId: person.id, passwordRecoveryLockedAt: { not: null } }, select: { id: true } })) continue;
        const baseKind = person.member ? "MEMBER" : "GUEST";
        let group = await tx.contactGroup.findFirst({ where: { ...live, baseKind, name: baseKind === "MEMBER" ? "Mitglieder" : "Gast" }, orderBy: { createdAt: "asc" } });
        if (!group) group = await tx.contactGroup.create({ data: { name: baseKind === "MEMBER" ? "Mitglieder" : "Gast", baseKind, proposedPermissions: [],
          template: { create: { fields: json([
            { id: randomUUID(), label: "E-Mail", type: "email", builtin: "email", spacing: 16 },
            { id: randomUUID(), label: "Telefon", type: "phone", builtin: "phone", spacing: 0 },
            { id: randomUUID(), label: "Geburtsdatum", type: "date", builtin: "birthDate", spacing: 16 },
          ]) } },
        } });
        await this.lockGroup(tx, group.id);
        await tx.contact.create({ data: { id: randomUUID(), personId: person.id, groupId: group.id, values: {} } });
        imported++;
      }
      if (imported) await this.audit(tx, "CONTACTS_PEOPLE_IMPORTED", "registry", actor.accountId);
      return { contractVersion: CONTACTS_CONTRACT_VERSION, imported, nextCursor: rows.length === 200 ? rows[rows.length - 1].id : null };
    });
  }
}
