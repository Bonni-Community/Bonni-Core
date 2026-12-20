import { createHash, randomUUID } from "node:crypto";
import { assertContactsAccess } from "./access.js";
import { CONTACTS_CONTRACT_VERSION, STANDARD_TEMPLATE_ID, ContactsError, contactInputSchema, groupSchema, normalizeConnection, parseInput, templateFieldsSchema, contactCsvSchema, } from "./contracts.js";
import { prepareContactCsv } from "./csv.js";
const personSelect = { id: true, firstName: true, lastName: true, displayName: true,
    email: true, phone: true, birthDate: true, updatedAt: true };
const detailInclude = { person: { select: personSelect }, group: { include: { template: true } } };
const iso = (value) => value?.toISOString() ?? null;
const json = (value) => value;
const live = { deletedAt: null };
function display(contact) {
    return contact.kind === "PERSON"
        ? [contact.person?.firstName, contact.person?.lastName].filter(Boolean).join(" ") || contact.person?.displayName || "Ohne Namen"
        : contact.name || "Ohne Namen";
}
function groupDto(group) {
    return { id: group.id, name: group.name, baseKind: group.baseKind,
        proposedPermissions: group.proposedPermissions, revision: group.revision,
        template: { id: group.template.id, revision: group.template.revision, fields: group.template.fields } };
}
function summary(contact) {
    return { id: contact.id, kind: contact.kind, displayName: display(contact),
        firstName: contact.person?.firstName || (!contact.person?.lastName ? contact.person?.displayName || "" : ""), lastName: contact.person?.lastName || "",
        groupId: contact.groupId, groupName: contact.group.name, photo: contact.photo };
}
function canonicalValues(contact, fields) {
    const values = {};
    for (const field of fields) {
        values[field.id] = field.builtin && contact.person
            ? field.builtin === "birthDate" ? iso(contact.person.birthDate)?.slice(0, 10) ?? "" : contact.person[field.builtin] ?? ""
            : contact.values?.[field.id] ?? "";
    }
    return values;
}
function validatedValues(input, fields) {
    const byId = new Map(fields.map(field => [field.id, field]));
    const result = {};
    for (const [id, value] of Object.entries(input.values)) {
        const field = byId.get(id);
        if (!field)
            throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
        if (value !== "" && value !== null) {
            const valid = field.type === "checkbox" ? typeof value === "boolean"
                : field.type === "number" ? typeof value === "number"
                    : typeof value === "string";
            if (!valid)
                throw new ContactsError("CONTACTS_VALUE_INVALID");
            if (field.type === "date" && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)
                || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value))
                throw new ContactsError("CONTACTS_VALUE_INVALID");
            if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value)))
                throw new ContactsError("CONTACTS_VALUE_INVALID");
            if (field.type === "url" && !/^https?:\/\/[^\s]+$/i.test(String(value)))
                throw new ContactsError("CONTACTS_VALUE_INVALID");
        }
        result[id] = value;
    }
    return result;
}
function assertTemplateCompatible(previous, next) {
    for (const field of next) {
        const old = previous.find(candidate => candidate.id === field.id);
        if (old && (old.type !== field.type || old.builtin !== field.builtin))
            throw new ContactsError("CONTACTS_FIELD_TYPE_IMMUTABLE", 409);
    }
}
/** Core-owned storage, deliberately without Account/Role/Session write delegates. */
export class ContactsService {
    db;
    constructor(db) {
        this.db = db;
    }
    async transaction(work) {
        for (let attempt = 0;; attempt++) {
            try {
                return await this.db.$transaction(work, { isolationLevel: "Serializable", timeout: 30000 });
            }
            catch (error) {
                if (error?.code === "P2034" && attempt < 3)
                    continue;
                throw error;
            }
        }
    }
    async audit(tx, event, targetId, accountId) {
        await tx.auditLog.create({ data: { category: "DATA", event, result: "SUCCESS", accountId, targetType: "Contact", targetId } });
    }
    async assertPersonWritable(tx, personId) {
        if (personId && await tx.account.findFirst({ where: { personId, passwordRecoveryLockedAt: { not: null } }, select: { id: true } })) {
            throw new ContactsError("PASSWORD_RECOVERY_LOCKED", 423);
        }
    }
    async group(tx, id) {
        const group = await tx.contactGroup.findFirst({ where: { id, ...live }, include: { template: true } });
        if (!group)
            throw new ContactsError("CONTACTS_GROUP_NOT_FOUND", 404);
        return group;
    }
    async contact(tx, id) {
        const contact = await tx.contact.findFirst({ where: { id, ...live }, include: detailInclude });
        if (!contact)
            throw new ContactsError("CONTACTS_NOT_FOUND", 404);
        return contact;
    }
    async lockGroup(tx, id) {
        if (!(await tx.contactGroup.updateMany({ where: { id, ...live }, data: { revision: { increment: 1 } } })).count) {
            throw new ContactsError("CONTACTS_GROUP_NOT_FOUND", 404);
        }
    }
    async removeEmptyGroup(tx, id) {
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
    async createGroup(value) {
        const actor = assertContactsAccess("write");
        const input = parseInput(groupSchema, value);
        return this.transaction(async (tx) => {
            if (await tx.contactGroup.findFirst({ where: { ...live, name: { equals: input.name, mode: "insensitive" } } })) {
                throw new ContactsError("CONTACTS_GROUP_EXISTS", 409);
            }
            const source = input.copyGroupId ? (await this.group(tx, input.copyGroupId)).template : await tx.contactTemplate.upsert({
                where: { id: STANDARD_TEMPLATE_ID }, create: { id: STANDARD_TEMPLATE_ID, fields: [] }, update: {},
            });
            const group = await tx.contactGroup.create({ data: {
                    name: input.name, baseKind: input.baseKind, proposedPermissions: input.proposedPermissions,
                    template: { create: { fields: source.fields } },
                }, include: { template: true } });
            await this.audit(tx, "CONTACT_GROUP_CREATED", group.id, actor.accountId);
            return groupDto(group);
        });
    }
    async updateTemplate(groupId, expectedRevision, value) {
        const actor = assertContactsAccess("write");
        const fields = parseInput(templateFieldsSchema, value);
        return this.transaction(async (tx) => {
            const group = await this.group(tx, groupId);
            assertTemplateCompatible(group.template.fields, fields);
            await this.lockGroup(tx, groupId);
            const changed = await tx.contactTemplate.updateMany({
                where: { id: group.templateId, revision: expectedRevision }, data: { fields: json(fields), revision: { increment: 1 } },
            });
            if (!changed.count)
                throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
            await this.audit(tx, "CONTACT_TEMPLATE_UPDATED", groupId, actor.accountId);
            return groupDto(await this.group(tx, groupId));
        });
    }
    async list(options = {}) {
        assertContactsAccess("read");
        const query = String(options.query || "").trim().slice(0, 160);
        const limit = Math.max(1, Math.min(100, options.limit || 100));
        const where = { ...live, ...(query ? { OR: [
                    { name: { contains: query, mode: "insensitive" } },
                    { person: { displayName: { contains: query, mode: "insensitive" } } },
                    { person: { firstName: { contains: query, mode: "insensitive" } } },
                    { person: { lastName: { contains: query, mode: "insensitive" } } },
                ] } : {}) };
        const rows = await this.db.contact.findMany({ where, include: detailInclude,
            orderBy: [{ person: { lastName: "asc" } }, { name: "asc" }, { id: "asc" }],
            ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}), take: limit + 1 });
        return { contacts: rows.slice(0, limit).map(summary), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
    }
    async read(id) {
        assertContactsAccess("read");
        const contact = await this.contact(this.db, id);
        const edges = await this.db.contactConnection.findMany({
            where: { OR: [{ fromId: id }, { toId: id }], from: live, to: live },
            include: { from: { include: detailInclude }, to: { include: detailInclude } }, orderBy: { createdAt: "asc" },
        });
        return { ...summary(contact), name: contact.name || "", revision: contact.revision,
            personUpdatedAt: iso(contact.person?.updatedAt), group: groupDto(contact.group),
            values: canonicalValues(contact, contact.group.template.fields),
            connections: edges.map(edge => ({ id: edge.id, kind: edge.kind, reverse: edge.toId === id,
                target: summary(edge.toId === id ? edge.from : edge.to) })), };
    }
    async save(id, value) {
        const actor = assertContactsAccess("write");
        const input = parseInput(contactInputSchema, value);
        const resultId = await this.transaction(tx => this.saveContact(tx, id, input, actor.accountId));
        return this.read(resultId);
    }
    async saveContact(tx, id, input, accountId) {
        const current = id ? await this.contact(tx, id) : null;
        if (current && (input.expectedRevision !== current.revision || input.kind !== current.kind
            || iso(current.person?.updatedAt) !== (input.expectedPersonUpdatedAt ?? null)))
            throw new ContactsError("CONTACTS_CHANGED", 409);
        await this.assertPersonWritable(tx, current?.personId || null);
        const group = await this.group(tx, input.groupId);
        // Serializes membership moves, creation and deleting the last contact.
        for (const groupId of [...new Set([input.groupId, current?.groupId].filter(Boolean))].sort())
            await this.lockGroup(tx, groupId);
        if (group.template.revision !== input.expectedTemplateRevision)
            throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
        const fields = input.templateFields ?? group.template.fields;
        assertTemplateCompatible(group.template.fields, fields);
        if (input.templateFields) {
            await tx.contactTemplate.update({ where: { id: group.templateId }, data: { fields: json(fields), revision: { increment: 1 } } });
            await this.audit(tx, "CONTACT_TEMPLATE_UPDATED", group.id, accountId);
        }
        const values = validatedValues(input, fields);
        const personData = { firstName: input.firstName || null, lastName: input.lastName || null,
            displayName: [input.firstName, input.lastName].filter(Boolean).join(" ") };
        const storedValues = { ...(current?.values || {}) };
        for (const field of fields) {
            if (!(field.id in values))
                continue;
            if (field.builtin && input.kind === "PERSON")
                personData[field.builtin] = values[field.id] === "" || values[field.id] === null
                    ? null : field.builtin === "birthDate" ? new Date(`${values[field.id]}T00:00:00.000Z`) : values[field.id];
            else
                storedValues[field.id] = values[field.id];
        }
        let personId = current?.personId ?? null;
        if (input.kind === "PERSON") {
            if (personId) {
                const updated = await tx.person.updateMany({ where: { id: personId, updatedAt: current.person.updatedAt }, data: personData });
                if (!updated.count)
                    throw new ContactsError("CONTACTS_CHANGED", 409);
            }
            else
                personId = (await tx.person.create({ data: personData })).id;
        }
        const data = { groupId: group.id, name: input.kind === "PERSON" ? null : input.name,
            values: json(storedValues), photo: input.photo };
        const contact = current ? await tx.contact.update({ where: { id: current.id }, data: { ...data, revision: { increment: 1 } } })
            : await tx.contact.create({ data: { ...data, id: randomUUID(), personId, kind: input.kind } });
        const desired = input.connections.map(connection => normalizeConnection(contact.id, connection));
        for (const targetId of [...new Set(input.connections.map(edge => edge.targetId))])
            await this.contact(tx, targetId);
        const key = (edge) => `${edge.fromId}:${edge.toId}:${edge.kind}`;
        if (new Set(desired.map(key)).size !== desired.length)
            throw new ContactsError("CONTACTS_DUPLICATE_CONNECTION");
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
        if (removed.length)
            await tx.contactConnection.deleteMany({ where: { id: { in: removed.map(edge => edge.id) } } });
        for (const edge of added)
            await tx.contactConnection.create({ data: { ...edge, id: randomUUID() } });
        if (current && current.groupId !== input.groupId)
            await this.removeEmptyGroup(tx, current.groupId);
        await this.audit(tx, current ? "CONTACT_UPDATED" : "CONTACT_CREATED", contact.id, accountId);
        return contact.id;
    }
    async deletionInfo(id) {
        assertContactsAccess("write");
        const contact = await this.contact(this.db, id);
        const count = await this.db.contact.count({ where: { ...live, groupId: contact.groupId } });
        return { revision: contact.revision, groupRevision: contact.group.revision,
            groupName: contact.group.name, deleteGroup: count === 1 };
    }
    async csvPreview(tx, input) {
        const group = input.groupId ? await this.group(tx, input.groupId) : null;
        const standard = group ? null : await tx.contactTemplate.findUnique({ where: { id: STANDARD_TEMPLATE_ID } });
        const templateRevision = group?.template.revision ?? 0;
        if (input.expectedTemplateRevision !== undefined && input.expectedTemplateRevision !== templateRevision)
            throw new ContactsError("CONTACTS_TEMPLATE_CHANGED", 409);
        const preview = prepareContactCsv(input, (group?.template.fields ?? standard?.fields ?? []));
        const names = new Set(), emails = new Set();
        const emailField = preview.fields.find(field => field.builtin === "email");
        for (const row of preview.rows) {
            if (row.error)
                continue;
            const email = String(emailField ? row.values[emailField.id] ?? "" : "").toLowerCase();
            const name = row.displayName.toLocaleLowerCase("de");
            const existing = input.kind === "PERSON" ? await tx.person.findFirst({ where: { OR: [
                        { displayName: { equals: row.displayName, mode: "insensitive" } },
                        ...(email ? [{ email: { equals: email, mode: "insensitive" } }] : []),
                    ] }, select: { id: true } }) : await tx.contact.findFirst({ where: { ...live, kind: input.kind, name: { equals: row.name, mode: "insensitive" } }, select: { id: true } });
            row.possibleDuplicate = Boolean(existing || names.has(name) || email && emails.has(email));
            names.add(name);
            if (email)
                emails.add(email);
        }
        return { ...preview, templateRevision };
    }
    async previewCsv(value) {
        assertContactsAccess("write");
        const input = parseInput(contactCsvSchema, value);
        return this.transaction(tx => this.csvPreview(tx, input));
    }
    async importCsv(value) {
        const actor = assertContactsAccess("write");
        const input = parseInput(contactCsvSchema, value);
        if (!input.selectedRows?.length || input.expectedTemplateRevision === undefined)
            throw new ContactsError("CONTACTS_CSV_SELECTION");
        const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
        return this.transaction(async (tx) => {
            // Replaying the same import after a lost response must not create duplicates.
            const previous = await tx.auditLog.findFirst({ where: { event: "CONTACT_CSV_IMPORTED", targetId: input.importId, targetType: "ContactCsvImport" } });
            if (previous) {
                const stored = previous.metadataJson;
                if (previous.accountId !== actor.accountId || stored?.digest !== digest || !stored.result)
                    throw new ContactsError("CONTACTS_CSV_IMPORT_CHANGED", 409);
                return stored.result;
            }
            const preview = await this.csvPreview(tx, input);
            const selected = preview.rows.filter(row => input.selectedRows.includes(row.row));
            if (selected.length !== input.selectedRows.length || selected.some(row => row.error))
                throw new ContactsError("CONTACTS_CSV_SELECTION");
            const fields = parseInput(templateFieldsSchema, preview.fields);
            let group;
            if (input.groupId)
                group = await this.group(tx, input.groupId);
            else {
                if (await tx.contactGroup.findFirst({ where: { ...live, name: { equals: input.newGroupName, mode: "insensitive" } } }))
                    throw new ContactsError("CONTACTS_GROUP_EXISTS", 409);
                group = await tx.contactGroup.create({ data: { name: input.newGroupName, baseKind: "GUEST", proposedPermissions: [], template: { create: { fields: json(fields) } } }, include: { template: true } });
            }
            let revision = group.template.revision;
            if (input.groupId && preview.addedFields.length) {
                await this.lockGroup(tx, group.id);
                await tx.contactTemplate.update({ where: { id: group.templateId }, data: { fields: json(fields), revision: { increment: 1 } } });
                revision++;
                await this.audit(tx, "CONTACT_TEMPLATE_UPDATED", group.id, actor.accountId);
            }
            const contactIds = [];
            for (const row of selected)
                contactIds.push(await this.saveContact(tx, null, parseInput(contactInputSchema, {
                    kind: input.kind, groupId: group.id, firstName: row.firstName, lastName: row.lastName, name: row.name,
                    values: row.values, photo: null, connections: [], expectedTemplateRevision: revision,
                }), actor.accountId));
            const result = { imported: contactIds.length, skipped: preview.rows.length - selected.length, contactIds, groupId: group.id };
            await tx.auditLog.create({ data: { category: "DATA", event: "CONTACT_CSV_IMPORTED", result: "SUCCESS", accountId: actor.accountId,
                    targetType: "ContactCsvImport", targetId: input.importId, metadataJson: json({ digest, result }) } });
            return result;
        });
    }
    async remove(id, expectedRevision, expectedGroupRevision) {
        const actor = assertContactsAccess("write");
        return this.transaction(async (tx) => {
            const contact = await this.contact(tx, id);
            if (contact.revision !== expectedRevision || contact.group.revision !== expectedGroupRevision)
                throw new ContactsError("CONTACTS_CHANGED", 409);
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
    async importPeople(cursor) {
        const actor = assertContactsAccess("write");
        return this.transaction(async (tx) => {
            const rows = await tx.person.findMany({
                where: { contact: null, OR: [{ accounts: { none: {} } }, { accounts: { some: { type: { in: ["MEMBER", "ADMIN"] }, isSandbox: false } } }] },
                include: { member: { select: { id: true } } }, orderBy: { id: "asc" }, take: 200,
                ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            });
            let imported = 0;
            for (const person of rows) {
                // Recovery-locked identities remain untouched; a later import can retry.
                if (await tx.account.findFirst({ where: { personId: person.id, passwordRecoveryLockedAt: { not: null } }, select: { id: true } }))
                    continue;
                const baseKind = person.member ? "MEMBER" : "GUEST";
                let group = await tx.contactGroup.findFirst({ where: { ...live, baseKind, name: baseKind === "MEMBER" ? "Mitglieder" : "Gast" }, orderBy: { createdAt: "asc" } });
                if (!group)
                    group = await tx.contactGroup.create({ data: { name: baseKind === "MEMBER" ? "Mitglieder" : "Gast", baseKind, proposedPermissions: [],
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
            if (imported)
                await this.audit(tx, "CONTACTS_PEOPLE_IMPORTED", "registry", actor.accountId);
            return { contractVersion: CONTACTS_CONTRACT_VERSION, imported, nextCursor: rows.length === 200 ? rows[rows.length - 1].id : null };
        });
    }
}
