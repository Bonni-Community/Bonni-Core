import assert from "node:assert/strict";
import { before, after, beforeEach, afterEach, test } from "node:test";
import fs from "node:fs/promises";
import { build } from "esbuild";
import { Window } from "happy-dom";
import React, { act } from "react";

const window = new Window({ url: "http://localhost/" });
globalThis.window = window; globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement; globalThis.Node = window.Node;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import("react-dom/client");
const { Simulate } = await import("react-dom/test-utils");
const bundle = new URL("./.contacts-ui-test.bundle.mjs", import.meta.url);
let ContactsPage, root, host, api, saved, calls, removed;
const group = { id: "00000000-0000-4000-8000-000000000010", name: "Gast", baseKind: "GUEST", revision: 3,
  proposedPermissions: [], template: { id: "00000000-0000-4000-8000-000000000011", revision: 0, fields: [] } };
const contact = { id: "00000000-0000-4000-8000-000000000020", displayName: "Sabine Krüger", firstName: "Sabine", lastName: "Krüger", kind: "PERSON", name: "",
  photo: null, group: structuredClone(group), groupId: group.id, groupName: group.name, revision: 4, personUpdatedAt: "2026-01-01T00:00:00.000Z", values: {}, connections: [] };
const buttons = text => [...host.querySelectorAll("button")].filter(button => button.textContent.trim() === text);
const button = text => { const result = buttons(text)[0]; assert.ok(result, `Missing button: ${text}`); return result; };
const aria = label => { const element = host.querySelector(`[aria-label="${label}"]`); assert.ok(element, label); return element; };
const click = async element => act(async () => { element.click(); });
const change = async (element, value) => act(async () => { element.value = value; Simulate.change(element, { target: { value } }); });
before(async () => {
  await build({ entryPoints: [new URL("../src/core/modules/organization/contacts/ContactsPage.jsx", import.meta.url).pathname], outfile: bundle.pathname,
    bundle: true, platform: "node", format: "esm", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" }, logLevel: "silent" });
  ContactsPage = (await import(bundle.href)).default;
});
beforeEach(() => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host); calls = []; saved = []; removed = [];
  api = { importPeople: async () => ({ nextCursor: null }), groups: async () => [structuredClone(group)],
    list: async ({ query = "" } = {}) => { calls.push(query); return { contacts: query && !"Sabine Krüger".toLowerCase().includes(query.toLowerCase()) ? [] : [structuredClone(contact)], nextCursor: null }; },
    read: async () => structuredClone(contact), createGroup: async input => ({ ...structuredClone(group), ...input }),
    save: async (id, payload) => { saved.push({ id, payload }); return { ...structuredClone(contact), firstName: payload.firstName, group: { ...structuredClone(group), template: { ...group.template, fields: payload.templateFields || [] } }, values: payload.values }; },
    deletionInfo: async () => ({ revision: 4, groupRevision: 3, deleteGroup: true, groupName: "Gast" }),
    remove: async (id, versions) => { removed.push({ id, versions }); return { deleted: true, groupDeleted: true }; },
  };
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
after(async () => { await fs.rm(bundle, { force: true }); window.happyDOM.abort(); });
async function mount() { await act(async () => { root.render(React.createElement(ContactsPage, { api, editable: true })); }); }
async function openEdit() { await mount(); await click(host.querySelector(".bc-list-row")); await click(button("Bearbeiten")); }

test("live search changes the large plus into a clear button and restores the list", async () => {
  await mount(); assert.ok(aria("Kontakt hinzufügen"));
  assert.equal(host.textContent.includes("Alle Kontakte"), false); assert.equal(host.querySelector("h1"), null);
  await change(aria("Kontakte suchen"), "Sab"); assert.equal(calls.at(-1), "Sab"); assert.ok(aria("Suche löschen"));
  await click(aria("Suche löschen")); assert.equal(aria("Kontakte suchen").value, ""); assert.ok(aria("Kontakt hinzufügen"));
});
test("the contact view shows filled first and last names below its group, with only edit on the right", async () => {
  await mount(); await click(host.querySelector(".bc-list-row"));
  assert.ok(button("Bearbeiten")); assert.equal(host.querySelector(".bc-group-pill").textContent, "Gast");
  assert.deepEqual([...host.querySelectorAll(".bc-base-fields .bc-field-row")].map(row => row.textContent), ["VornameSabine", "NachnameKrüger"]);
  assert.equal(host.querySelector(".bc-add-field"), null); assert.equal(host.querySelector(".bc-delete-contact"), null);
});
test("field changes stay in the draft until saving and cancel does not change the group template", async () => {
  await openEdit(); assert.equal(host.textContent.includes("Firma"), false);
  await click(host.querySelector(".bc-add-field")); await click(button("Notiz")); await click(button("Übernehmen"));
  assert.ok(aria("Notiz: Vorlage bearbeiten")); assert.equal(saved.length, 0);
  await click(aria("Bearbeitung abbrechen")); assert.equal(host.querySelector("textarea"), null);
  assert.deepEqual((await api.groups())[0].template.fields, []);
});
test("saving sends contact values and the shared template in one request after the group-wide notice", async () => {
  await openEdit(); await click(host.querySelector(".bc-add-field")); await click(button("Notiz")); await click(button("Übernehmen"));
  await change(aria("Notiz"), "Nur ein Beispiel");
  await act(async () => { host.querySelector(".bc-contact-card").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
  assert.ok(host.querySelector('[role="dialog"]').textContent.includes("alle Kontakte")); assert.equal(saved.length, 0);
  await click(button("Speichern")); assert.equal(saved.length, 1);
  assert.equal(saved[0].payload.templateFields[0].spacing, 16);
  assert.equal(saved[0].payload.values[saved[0].payload.templateFields[0].id], "Nur ein Beispiel");
  assert.equal(saved[0].payload.expectedRevision, 4); assert.equal(saved[0].payload.expectedTemplateRevision, 0);
});
test("deleting the last contact explicitly names the group and uses the confirmed revisions", async () => {
  await openEdit(); await click(button("Kontakt löschen"));
  const dialog = host.querySelector('[role="dialog"]'); assert.ok(dialog.textContent.includes("Die Gruppe wird ebenfalls gelöscht"));
  assert.ok(dialog.textContent.includes("Accounts")); assert.equal(removed.length, 0);
  await click(button("Löschen")); assert.deepEqual(removed, [{ id: contact.id, versions: { expectedRevision: 4, expectedGroupRevision: 3 } }]);
});
test("the large plus offers both manual contact creation and CSV import, while search keeps its clear action", async () => {
  await mount(); await click(aria("Kontakt hinzufügen"));
  assert.ok(button("Kontakt erstellen")); assert.ok(button("CSV importieren"));
  await click(button("Kontakt erstellen")); assert.ok(aria("Kontakt speichern")); assert.equal(host.querySelector(".bc-group-pill").textContent, "Gast");
});
test("CSV import previews a selected file and sends only the explicitly selected, valid rows", async () => {
  const imported = [];
  api.previewCsv = async input => ({ headers: ["Vorname", "Nachname"], delimiter: ";", templateRevision: 0,
    mapping: [{ column: 0, target: "firstName" }, { column: 1, target: "lastName" }], fields: [], addedFields: [],
    rows: [{ row: 1, displayName: "Neu CSV", values: {}, error: "", possibleDuplicate: false }, { row: 2, displayName: "Sabine Krüger", values: {}, error: "", possibleDuplicate: true }] });
  api.importCsv = async input => { imported.push(input); return { imported: 1, skipped: 1 }; };
  await mount(); await click(aria("Kontakt hinzufügen")); await click(button("CSV importieren"));
  const bytes = new TextEncoder().encode("Vorname;Nachname\nNeu;CSV\nSabine;Krüger");
  await act(async () => { Simulate.change(aria("CSV-Datei"), { target: { value: "", files: [{ name: "Kontakte.csv", size: bytes.length, arrayBuffer: async () => bytes.buffer }] } }); });
  assert.equal(aria("Datensatz 1 importieren").checked, true); assert.equal(aria("Datensatz 2 importieren").checked, false);
  assert.equal(imported.length, 0); await click(button("1 Kontakt importieren"));
  assert.deepEqual(imported[0].selectedRows, [1]); assert.equal(imported[0].expectedTemplateRevision, 0);
  assert.ok(host.textContent.includes("1 Kontakt importiert"));
});
