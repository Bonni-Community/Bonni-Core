export const RELATIONS = {
  PARENT_OF: ["Elternteil von", "Kind von"], PARTNER_OF: ["Partner von", "Partner von"],
  MEMBER_OF_FAMILY: ["Familienmitglied von", "Familie von"],
  PARENT_COMPANY_OF: ["Mutterunternehmen von", "Tochterunternehmen von"],
  OWNS: ["Beteiligt an", "Beteiligung von"], EMPLOYEE_OF: ["Beschäftigt bei", "Arbeitgeber von"],
  CONTACT_FOR: ["Ansprechperson für", "Kontaktperson"], DIRECTOR_OF: ["Geschäftsführung von", "Geführt von"],
  RELATED_TO: ["Verbunden mit", "Verbunden mit"],
};
export const relationLabel = edge => RELATIONS[edge.kind]?.[edge.reverse ? 1 : 0] || "Verbunden mit";
export const hasValue = value => value !== "" && value !== null && value !== undefined;
export function canWriteContacts(user) {
  return ["MEMBER", "ADMIN"].includes(user?.type)
    && ((user.roles || []).some(role => ["ADMIN", "SYSTEM_ADMIN", "SYSTEM.ADMIN"].includes(String(role).toUpperCase()))
      || (user.permissions || []).some(key => ["*", "contacts.write"].includes(String(key).toLowerCase().replaceAll("_", "."))));
}
export function contactSections(contacts) {
  const sorted = [...contacts].sort((a, b) => (
    (a.lastName || a.displayName).localeCompare(b.lastName || b.displayName, "de", { sensitivity: "base" })
    || a.displayName.localeCompare(b.displayName, "de", { sensitivity: "base" })
  ));
  const groups = new Map();
  for (const contact of sorted) {
    const first = (contact.lastName || contact.displayName || "#").normalize("NFD").replace(/[\u0300-\u036f]/g, "").charAt(0).toUpperCase();
    const letter = /^[A-Z]$/.test(first) ? first : "#";
    if (!groups.has(letter)) groups.set(letter, []);
    groups.get(letter).push(contact);
  }
  return [...groups];
}
export function makeDraft(contact, group) {
  return {
    id: contact?.id || null, kind: contact?.kind || "PERSON", firstName: contact?.firstName || "",
    lastName: contact?.lastName || "", name: contact?.name || "", photo: contact?.photo || null,
    group: structuredClone(group || contact?.group), values: { ...contact?.values },
    revision: contact?.revision, personUpdatedAt: contact?.personUpdatedAt ?? null,
    connections: (contact?.connections || []).map(edge => ({ kind: edge.kind, reverse: edge.reverse, target: edge.target })),
  };
}
export function draftPayload(draft, originalFields) {
  const fields = draft.group.template.fields;
  return {
    kind: draft.kind, groupId: draft.group.id, firstName: draft.firstName, lastName: draft.lastName,
    name: draft.name, photo: draft.photo,
    values: Object.fromEntries(fields.filter(field => field.id in draft.values).map(field => [field.id, draft.values[field.id]])),
    connections: draft.connections.map(edge => ({ targetId: edge.target.id, kind: edge.kind, reverse: edge.reverse })),
    ...(draft.id ? { expectedRevision: draft.revision, expectedPersonUpdatedAt: draft.personUpdatedAt } : {}),
    expectedTemplateRevision: draft.group.template.revision,
    ...(JSON.stringify(fields) !== JSON.stringify(originalFields) ? { templateFields: fields } : {}),
  };
}
export const CONTACT_ERRORS = {
  CONTACTS_CSV_SIZE: "Bitte wähle eine CSV-Datei mit höchstens 500 KB.",
  CONTACTS_CSV_EMPTY: "Die Datei benötigt eine Kopfzeile und mindestens einen Datensatz.",
  CONTACTS_CSV_ROWS: "Bitte importiere höchstens 500 Kontakte auf einmal.",
  CONTACTS_CSV_COLUMNS: "Die Anzahl der Spalten passt nicht. Prüfe das Trennzeichen (höchstens 80 Spalten).",
  CONTACTS_CSV_QUOTES: "Anführungszeichen in der CSV-Datei sind nicht korrekt geschlossen.",
  CONTACTS_CSV_CELL_SIZE: "Ein Feld enthält mehr als 10.000 Zeichen.",
  CONTACTS_CSV_MAPPING: "Bitte ordne jede Spalte und jedes Zielfeld höchstens einmal zu.",
  CONTACTS_CSV_SELECTION: "Bitte wähle mindestens eine fehlerfreie Zeile aus und aktualisiere die Vorschau.",
  CONTACTS_CSV_IMPORT_CHANGED: "Dieser Import wurde bereits mit anderen Angaben durchgeführt. Öffne einen neuen Import.",
  CONTACTS_CHANGED: "Der Kontakt wurde inzwischen geändert. Öffne ihn erneut, bevor du speicherst.",
  CONTACTS_TEMPLATE_CHANGED: "Die Aktenvorlage wurde inzwischen geändert. Öffne den Kontakt erneut.",
  CONTACTS_GROUP_EXISTS: "Eine Gruppe mit diesem Namen gibt es bereits.",
  CONTACTS_GROUP_NOT_FOUND: "Diese Gruppe wurde inzwischen gelöscht. Wähle eine andere Gruppe.",
  CONTACTS_NOT_FOUND: "Dieser Kontakt ist nicht mehr vorhanden.",
  CONTACTS_DUPLICATE_CONNECTION: "Diese Verbindung ist bereits vorhanden.",
  CONTACTS_VALUE_INVALID: "Bitte prüfe die eingegebenen Werte.",
  CONTACTS_PAYLOAD_INVALID: "Bitte prüfe die Eingaben und trage einen Namen ein.",
  PASSWORD_RECOVERY_LOCKED: "Für diese Person läuft eine Kontowiederherstellung. Änderungen sind vorübergehend gesperrt.",
  FORBIDDEN: "Für diese Kontaktverwaltung fehlt dir die Berechtigung.",
};
export const errorText = error => CONTACT_ERRORS[error?.code || error?.data?.code] || "Die Kontakte konnten nicht geladen oder gespeichert werden. Bitte versuche es erneut.";
