import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { buildDomainPrismaSchema } from "../scripts/database/domain-prisma-schema.mjs";
import { ContactsService } from "../src/core/modules/organization/contacts/service.ts";
import { parseContactCsv, prepareContactCsv } from "../src/core/modules/organization/contacts/csv.ts";
import { runWithVerifiedRequestIdentity } from "../src/platform/auth/request-identity/request-identity-context.ts";

const databaseUrl = process.env.CONTACTS_TEST_DATABASE_URL;
const enabled = Boolean(databaseUrl);
const identity = { accountId: "account-one", loginName: "one", type: "MEMBER", roles: ["ADMIN"], permissions: [], allowedApps: [], personId: "original-person", memberId: "original-member", credentialRevision: 7 };
const as = (who, work) => runWithVerifiedRequestIdentity(who, work);
const admin = work => as(identity, work);
let db, service, sql, temp, accountSnapshot, memberSnapshot;
let originalContact;
const input = (group, extra = {}) => ({ kind: "PERSON", groupId: group.id, firstName: "Ada", lastName: "Test",
  name: "", photo: null, values: {}, connections: [], expectedTemplateRevision: group.template.revision, ...extra });
const existing = contact => ({ kind: contact.kind, groupId: contact.group.id, firstName: contact.firstName,
  lastName: contact.lastName, name: contact.name, photo: contact.photo, values: contact.values,
  connections: contact.connections.map(edge => ({ targetId: edge.target.id, kind: edge.kind, reverse: edge.reverse })),
  expectedRevision: contact.revision, expectedPersonUpdatedAt: contact.personUpdatedAt, expectedTemplateRevision: contact.group.template.revision });
const accountState = async () => ({ accounts: await db.account.findMany({ orderBy: { id: "asc" } }),
  roles: await db.accountRole.findMany({ orderBy: { accountId: "asc" } }), sessions: await db.session.findMany({ orderBy: { id: "asc" } }),
  links: await db.accountPersonLinkRequest.findMany({ orderBy: { id: "asc" } }) });
async function group(name, baseKind = "GUEST") { return admin(() => service.createGroup({ name, baseKind, proposedPermissions: baseKind === "MEMBER" ? ["contacts.write"] : [] })); }

before(async () => {
  if (!enabled) return;
  const url = new URL(databaseUrl);
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/contacts_test" || url.searchParams.get("schema") !== "core") throw new Error("Use only the disposable local contacts_test database with schema=core.");
  const pgUrl = new URL(url); pgUrl.searchParams.delete("schema");
  sql = new pg.Client({ connectionString: pgUrl.href }); await sql.connect();
  await sql.query('DROP SCHEMA IF EXISTS "core" CASCADE; CREATE SCHEMA "core"');
  let baseline = await buildDomainPrismaSchema(process.cwd(), "core");
  baseline = baseline.replace(/\/\/ ---- prisma\/domains\/system\/identity\/contacts.prisma ----[\s\S]*?(?=\/\/ ----|$)/, "").replace(/^\s*contact\s+Contact\?\s*$/m, "");
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "bonni-contacts-test-"));
  const file = path.join(temp, "baseline.prisma"); await fs.writeFile(file, baseline);
  execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), "db", "push", "--schema", file, "--skip-generate"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: "pipe" });
  const beforeColumns = await sql.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='core' AND table_name='Account' ORDER BY ordinal_position`);
  const beforeConstraints = await sql.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='core."Account"'::regclass ORDER BY conname`);
  const migration = await fs.readFile("ops/migrations/20261202-core-contacts.sql", "utf8");
  await sql.query(migration); await sql.query(migration);
  assert.deepEqual((await sql.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='core' AND table_name='Account' ORDER BY ordinal_position`)).rows, beforeColumns.rows);
  assert.deepEqual((await sql.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='core."Account"'::regclass ORDER BY conname`)).rows, beforeConstraints.rows);
  db = new PrismaClient({ datasourceUrl: databaseUrl }); service = new ContactsService(db);
  const provider = await db.authProvider.create({ data: { key: "contacts-test", name: "Test", type: "LOCAL" } });
  await db.person.create({ data: { id: "original-person", displayName: "Original Mitglied", firstName: "Original", lastName: "Mitglied", email: "person@example.test",
    member: { create: { id: "original-member", memberNumber: "M001" } } } });
  const role = await db.role.create({ data: { key: "keep-this-role", label: "Keep" } });
  for (let index = 1; index <= 3; index++) {
    await db.account.create({ data: { id: `account-${["one", "two", "three"][index - 1]}`, type: index === 1 ? "ADMIN" : "MEMBER", loginName: `contact-test-${index}`,
      personId: "original-person", authProviderId: provider.id, personAccountRole: index === 1 ? "PRIMARY" : "SUB_ACCOUNT", credentialRevision: 7,
      email: `login-${index}@example.test`, passwordHash: `synthetic-hash-${index}`, twoFactorProviderId: "totp", linkedAt: new Date("2026-01-01"),
      roles: { create: { roleId: role.id } }, sessions: { create: { id: `session-${index}`, credentialRevision: 7, tokenHash: `synthetic-token-${index}` } } } });
  }
  await db.accountPersonLinkRequest.create({ data: { id: "confirmed-link", status: "ACCEPTED", primaryPersonId: "original-person", requestedByAccountId: "account-one", targetAccountId: "account-two", targetApprovedAt: new Date(), expiresAt: new Date("2027-01-01") } });
  accountSnapshot = await accountState(); memberSnapshot = await db.memberProfile.findUnique({ where: { id: "original-member" } });
});
after(async () => { await db?.$disconnect(); await sql?.end(); if (temp) await fs.rm(temp, { recursive: true, force: true }); });
const check = (name, work) => test(name, { skip: !enabled }, work);

check("backfill creates one UUID contact for a person with three accounts, without changing any accounts", async () => {
  assert.equal((await admin(() => service.importPeople())).imported, 1);
  assert.equal((await admin(() => service.importPeople())).imported, 0);
  const list = await admin(() => service.list()); assert.equal(list.contacts.length, 1);
  originalContact = await admin(() => service.read(list.contacts[0].id));
  assert.match(originalContact.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(originalContact.firstName, "Original");
  assert.deepEqual(await accountState(), accountSnapshot);
  assert.equal(JSON.stringify(originalContact).includes("synthetic-hash"), false);
  assert.equal(JSON.stringify(originalContact).includes("account-one"), false);
});
check("editing and changing group preserve all three accounts, their roles, sessions and membership", async () => {
  const nextGroup = await group("Vorstand", "MEMBER");
  originalContact = await admin(() => service.save(originalContact.id, { ...existing(originalContact), groupId: nextGroup.id, expectedTemplateRevision: nextGroup.template.revision, values: {}, firstName: "Geändert" }));
  assert.equal(originalContact.firstName, "Geändert"); assert.equal(originalContact.group.name, "Vorstand");
  assert.deepEqual(await accountState(), accountSnapshot);
  assert.deepEqual(await db.memberProfile.findUnique({ where: { id: "original-member" } }), memberSnapshot);
  assert.equal((await db.person.findUnique({ where: { id: "original-person" } })).firstName, "Geändert");
});
check("stale contact forms cannot overwrite changes from native member management", async () => {
  const stale = existing(originalContact);
  await db.person.update({ where: { id: "original-person" }, data: { firstName: "Extern geändert", updatedAt: new Date(Date.now() + 1000) } });
  await assert.rejects(admin(() => service.save(originalContact.id, stale)), { code: "CONTACTS_CHANGED" });
  originalContact = await admin(() => service.read(originalContact.id));
});
check("a recovery lock on any sub-account blocks contact mutations", async () => {
  await db.account.update({ where: { id: "account-three" }, data: { passwordRecoveryLockedAt: new Date() } });
  await assert.rejects(admin(() => service.save(originalContact.id, existing(originalContact))), { code: "PASSWORD_RECOVERY_LOCKED" });
  await db.account.update({ where: { id: "account-three" }, data: { passwordRecoveryLockedAt: null } });
  // The explicit test lock update changes updatedAt; capture the restored baseline.
  accountSnapshot = await accountState();
});
check("anonymous, terminal and unprivileged accounts cannot read contacts or inherit a group's proposed rights", async () => {
  for (const who of [null, { ...identity, type: "TERMINAL" }, { ...identity, roles: [], permissions: [] }]) {
    await assert.rejects(as(who, () => service.groups()), error => [401, 403].includes(error.statusCode));
  }
  await assert.rejects(as({ ...identity, roles: [], permissions: ["contacts.read"] }, () => service.createGroup({ name: "Forbidden", baseKind: "MEMBER" })), { code: "FORBIDDEN" });
  assert.ok((await as({ ...identity, roles: [], permissions: ["contacts.read"] }, () => service.groups())).length > 0);
});
check("templates are copied, fields and spacing apply to the group, and failed contact saves roll back template changes", async () => {
  const source = await group("Kunden");
  const field = { id: randomUUID(), label: "Kundennummer", type: "text", spacing: 32 };
  const withField = await admin(() => service.updateTemplate(source.id, 0, [field]));
  const copy = await admin(() => service.createGroup({ name: "Lieferanten", baseKind: "GUEST", copyGroupId: source.id }));
  assert.notEqual(copy.template.id, withField.template.id); assert.deepEqual(copy.template.fields, withField.template.fields);
  const one = await admin(() => service.save(null, input(withField, { values: { [field.id]: "K-42" } })));
  const two = await admin(() => service.save(null, input(withField, { firstName: "Zweite" })));
  const changed = { ...field, spacing: 16 };
  await assert.rejects(admin(() => service.save(one.id, { ...existing(one), templateFields: [changed], connections: [{ targetId: one.id, kind: "RELATED_TO", reverse: false }] })), { code: "CONTACTS_SELF_CONNECTION" });
  assert.equal((await admin(() => service.read(two.id))).group.template.revision, 1);
  const saved = await admin(() => service.save(one.id, { ...existing(one), templateFields: [changed] }));
  assert.equal((await admin(() => service.read(two.id))).group.template.fields[0].spacing, 16);
  assert.equal((await admin(() => service.groups())).find(g => g.id === copy.id).template.fields[0].spacing, 32);
  await assert.rejects(admin(() => service.save(two.id, existing(two))), { code: "CONTACTS_TEMPLATE_CHANGED" });
  assert.equal(saved.values[field.id], "K-42");
});
check("families, multiple parents and holding companies use reciprocal, stable connections", async () => {
  const networkGroup = await group("Netzwerk");
  const family = await admin(() => service.save(null, input(networkGroup, { kind: "FAMILY", name: "Familie Schneider" })));
  const mother = await admin(() => service.save(null, input(networkGroup, { firstName: "Mutter" })));
  const father = await admin(() => service.save(null, input(networkGroup, { firstName: "Vater" })));
  const child = await admin(() => service.save(null, input(networkGroup, { firstName: "Kind", connections: [
    { targetId: mother.id, kind: "PARENT_OF", reverse: true }, { targetId: father.id, kind: "PARENT_OF", reverse: true },
    { targetId: family.id, kind: "MEMBER_OF_FAMILY", reverse: false },
  ] })));
  assert.equal(child.connections.length, 3);
  const inverse = await admin(() => service.read(mother.id));
  assert.equal(inverse.connections[0].target.id, child.id); assert.equal(inverse.connections[0].reverse, false);
  const edgeId = inverse.connections[0].id;
  const saved = await admin(() => service.save(inverse.id, existing(inverse)));
  assert.equal(saved.connections[0].id, edgeId);
  const holding = await admin(() => service.save(null, input(networkGroup, { kind: "ORGANIZATION", name: "Holding" })));
  const company = await admin(() => service.save(null, input(networkGroup, { kind: "ORGANIZATION", name: "Tochter", connections: [{ targetId: holding.id, kind: "PARENT_COMPANY_OF", reverse: true }] })));
  assert.equal((await admin(() => service.read(holding.id))).connections[0].target.id, company.id);
  assert.equal(await db.account.count(), 3); // Creating contacts/relations never provisions users.
});
check("deleting the last contact removes the group from view and preserves person, membership and every account", async () => {
  originalContact = await admin(() => service.read(originalContact.id));
  const info = await admin(() => service.deletionInfo(originalContact.id)); assert.equal(info.deleteGroup, true);
  const result = await admin(() => service.remove(originalContact.id, info.revision, info.groupRevision)); assert.equal(result.groupDeleted, true);
  assert.equal((await admin(() => service.groups())).some(group => group.id === originalContact.groupId), false);
  assert.ok(await db.person.findUnique({ where: { id: "original-person" } }));
  assert.deepEqual(await accountState(), accountSnapshot);
  assert.deepEqual(await db.memberProfile.findUnique({ where: { id: "original-member" } }), memberSnapshot);
  await admin(() => service.importPeople());
  await assert.rejects(admin(() => service.read(originalContact.id)), { code: "CONTACTS_NOT_FOUND" });
  assert.equal(await db.contact.count({ where: { personId: "original-person" } }), 1);
});
check("a changed last-contact confirmation cannot silently delete a newly populated group", async () => {
  const g = await group("Parallel"); const one = await admin(() => service.save(null, input(g)));
  const info = await admin(() => service.deletionInfo(one.id));
  await admin(() => service.save(null, input(g, { firstName: "Neu" })));
  await assert.rejects(admin(() => service.remove(one.id, info.revision, info.groupRevision)), { code: "CONTACTS_CHANGED" });
  assert.equal(await db.contact.count({ where: { groupId: g.id, deletedAt: null } }), 2);
});
check("native Core person deletion still removes its dependent contact and connections without touching other accounts", async () => {
  const g = await group("Native Löschung");
  const target = await admin(() => service.save(null, input(g, { kind: "ORGANIZATION", name: "Bleibt erhalten" })));
  const personContact = await admin(() => service.save(null, input(g, { connections: [{ targetId: target.id, kind: "CONTACT_FOR", reverse: false }] })));
  const stored = await db.contact.findUnique({ where: { id: personContact.id } });
  await db.person.delete({ where: { id: stored.personId } });
  assert.equal(await db.contact.findUnique({ where: { id: personContact.id } }), null);
  assert.equal((await admin(() => service.read(target.id))).connections.length, 0);
  assert.deepEqual(await accountState(), accountSnapshot);
});
test("CSV parser handles BOM, semicolons, escaped quotes, multiline cells and empty trailing columns", () => {
  const parsed = parseContactCsv('\uFEFFVorname;Nachname;Notiz;Leer\r\nAnna;Test;"Zeile 1\r\nEr sagte ""Hallo""";\r\n');
  assert.equal(parsed.delimiter, ";"); assert.deepEqual(parsed.records, [["Anna", "Test", 'Zeile 1\nEr sagte "Hallo"', ""]]);
  assert.equal(parseContactCsv('Name,E-Mail\n"Firma, GmbH",mail@example.test').delimiter, ",");
  assert.equal(parseContactCsv('Name\tE-Mail\nFirma\tmail@example.test').delimiter, "\t");
  assert.throws(() => parseContactCsv('Name;Notiz\nAnna;"offen'), { code: "CONTACTS_CSV_QUOTES" });
  assert.throws(() => parseContactCsv('Name;Notiz\nAnna;mehr;als erwartet'), { code: "CONTACTS_CSV_COLUMNS" });
});
test("CSV mapping validates dates, preserves text and never treats imported IDs as system identities", () => {
  const config = { importId: randomUUID(), text: 'Vorname;Nachname;Geburtsdatum;ID;Notiz\nAnna;Test;31.02.2020;external-id;=1+1\nBob;Test;1.2.2000;other-id;Text', delimiter: "auto", kind: "PERSON" };
  let preview = prepareContactCsv(config, []);
  assert.equal(preview.mapping[3].target, "ignore"); assert.ok(preview.rows[0].error); assert.equal(preview.rows[1].error, "");
  preview = prepareContactCsv({ ...config, mapping: preview.mapping.map(entry => entry.column === 4 ? { column: 4, target: "new:4" } : entry) }, []);
  const note = preview.fields.find(field => field.label === "Notiz");
  assert.equal(preview.rows[0].values[note.id], "=1+1");
  assert.equal(prepareContactCsv({ ...config, mapping: [{ column: 0, target: "firstName" }] }, []).rows[0].firstName, "Anna");
  assert.throws(() => prepareContactCsv({ ...config, mapping: [{ column: 0, target: "personId" }] }, []), { code: "CONTACTS_CSV_MAPPING" });
});
check("CSV preview writes nothing, flags existing email matches and imports selected rows without changing accounts", async () => {
  const id = randomUUID(), beforeCount = await db.contact.count(), beforeGroups = await db.contactGroup.count();
  const config = { importId: id, text: "Vorname;Nachname;E-Mail\nAlt;Mitglied;person@example.test\nNeu;CSV;neu@example.test\nDefekt;CSV;ungueltig", delimiter: "auto", kind: "PERSON", newGroupName: "CSV Gäste" };
  const preview = await admin(() => service.previewCsv(config));
  assert.equal(preview.rows[0].possibleDuplicate, true); assert.equal(preview.rows[1].error, ""); assert.ok(preview.rows[2].error);
  assert.equal(await db.contact.count(), beforeCount); assert.equal(await db.contactGroup.count(), beforeGroups);
  const command = { ...config, mapping: preview.mapping, selectedRows: [2], expectedTemplateRevision: 0 };
  const result = await admin(() => service.importCsv(command)); assert.equal(result.imported, 1); assert.equal(result.skipped, 2);
  assert.equal(await db.contact.count(), beforeCount + 1);
  const imported = await admin(() => service.read(result.contactIds[0])); assert.equal(imported.displayName, "Neu CSV"); assert.match(imported.id, /^[0-9a-f-]{36}$/);
  assert.equal(imported.group.template.fields[0].builtin, "email");
  assert.deepEqual(await admin(() => service.importCsv(command)), result); assert.equal(await db.contact.count(), beforeCount + 1);
  assert.deepEqual(await accountState(), accountSnapshot);
});
check("invalid CSV selection rolls back the entire batch and cannot leave a new group or partial contacts", async () => {
  const beforeCount = await db.contact.count(), beforeGroups = await db.contactGroup.count();
  const config = { importId: randomUUID(), text: "Vorname;E-Mail\nOkay;okay@example.test\nDefekt;falsch", delimiter: "auto", kind: "PERSON", newGroupName: "Darf nicht entstehen", selectedRows: [1, 2], expectedTemplateRevision: 0 };
  await assert.rejects(admin(() => service.importCsv(config)), { code: "CONTACTS_CSV_SELECTION" });
  assert.equal(await db.contact.count(), beforeCount); assert.equal(await db.contactGroup.count(), beforeGroups);
});
check("concurrent retries of the same CSV import create each contact only once", async () => {
  const g = await group("CSV Parallel"), beforeCount = await db.contact.count();
  const command = { importId: randomUUID(), text: "Vorname;Nachname\nNur;Einmal", delimiter: "auto", kind: "PERSON", groupId: g.id, selectedRows: [1], expectedTemplateRevision: 0 };
  const [a, b] = await Promise.all([admin(() => service.importCsv(command)), admin(() => service.importCsv(command))]);
  assert.deepEqual(a, b); assert.equal(await db.contact.count(), beforeCount + 1); assert.deepEqual(await accountState(), accountSnapshot);
});
