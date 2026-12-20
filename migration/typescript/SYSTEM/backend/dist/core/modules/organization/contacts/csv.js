export class ContactCsvError extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
    }
}
const fail = (code) => { throw new ContactCsvError(code); };
const normal = (value) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ß/g, "ss").replace(/[^a-z0-9]/g, "");
export function parseContactCsv(text, separator = "auto") {
    if (!text || text.length > 500000 || text.includes("\0"))
        fail("CONTACTS_CSV_SIZE");
    text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    let delimiter = separator;
    if (delimiter === "auto") {
        const counts = { ";": 0, ",": 0, "\t": 0 };
        let quoted = false;
        for (let i = 0; i < text.length; i++) {
            if (text[i] === '"') {
                if (quoted && text[i + 1] === '"')
                    i++;
                else
                    quoted = !quoted;
            }
            else if (!quoted && text[i] === "\n")
                break;
            else if (!quoted && text[i] in counts)
                counts[text[i]]++;
        }
        delimiter = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    }
    const records = [];
    let row = [], cell = "", quoted = false, closed = false;
    const pushCell = () => { if (cell.length > 10000)
        fail("CONTACTS_CSV_CELL_SIZE"); row.push(cell); cell = ""; closed = false; if (row.length > 80)
        fail("CONTACTS_CSV_COLUMNS"); };
    const pushRow = () => { pushCell(); if (row.some(value => value.trim()))
        records.push(row); row = []; if (records.length > 501)
        fail("CONTACTS_CSV_ROWS"); };
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '"') {
                if (text[i + 1] === '"') {
                    cell += '"';
                    i++;
                }
                else {
                    quoted = false;
                    closed = true;
                }
            }
            else
                cell += char;
        }
        else if (char === delimiter)
            pushCell();
        else if (char === "\n")
            pushRow();
        else if (closed) {
            if (char !== " " && char !== "\t")
                fail("CONTACTS_CSV_QUOTES");
        }
        else if (char === '"') {
            if (cell)
                fail("CONTACTS_CSV_QUOTES");
            quoted = true;
        }
        else
            cell += char;
    }
    if (quoted)
        fail("CONTACTS_CSV_QUOTES");
    if (cell || row.length || closed)
        pushRow();
    if (records.length < 2)
        fail("CONTACTS_CSV_EMPTY");
    const headers = records.shift().map((header, index) => header.trim() || `Spalte ${index + 1}`);
    for (const cells of records) {
        if (cells.length > headers.length)
            fail("CONTACTS_CSV_COLUMNS");
        while (cells.length < headers.length)
            cells.push("");
    }
    return { headers, records, delimiter };
}
export function suggestCsvMapping(headers, fields, kind) {
    const aliases = {
        firstName: ["vorname", "firstname", "givenname", "rufname"], lastName: ["nachname", "lastname", "surname", "familienname"],
        displayName: ["name", "fullname", "vollstandigername"], name: ["name", "firma", "company", "unternehmen", "organisation", "firmenname"],
        "builtin:email": ["email", "emailadresse", "mail"], "builtin:phone": ["telefon", "telefonnummer", "phone", "mobil", "mobile"],
        "builtin:birthDate": ["geburtsdatum", "birthday", "birthdate", "geburtstag"],
    };
    const used = new Set();
    return headers.map((header, column) => {
        const key = normal(header), field = fields.find(field => normal(field.label) === key);
        let target = field ? `field:${field.id}` : Object.keys(aliases).find(target => (kind === "PERSON" ? target !== "name" : !["displayName", "firstName", "lastName"].includes(target)) && aliases[target].includes(key)) || "ignore";
        if (used.has(target))
            target = "ignore";
        if (target !== "ignore")
            used.add(target);
        return { column, target };
    });
}
function dateValue(value) {
    const german = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (german)
        value = `${german[3]}-${german[2].padStart(2, "0")}-${german[1].padStart(2, "0")}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
        throw new Error("Datum ungültig");
    return value;
}
function typedValue(value, field) {
    value = value.trim();
    if (!value)
        return "";
    if (field.type === "number") {
        const number = Number(value.includes(",") ? value.replace(/[.\s]/g, "").replace(",", ".") : value);
        if (!Number.isFinite(number))
            throw new Error("Zahl ungültig");
        return number;
    }
    if (field.type === "checkbox") {
        if (/^(ja|true|1|x)$/i.test(value))
            return true;
        if (/^(nein|false|0)$/i.test(value))
            return false;
        throw new Error("Ja/Nein ungültig");
    }
    if (field.type === "date")
        return dateValue(value);
    if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
        throw new Error("E-Mail ungültig");
    if (field.type === "url" && !/^https?:\/\/[^\s]+$/i.test(value))
        throw new Error("Webadresse ungültig");
    return value;
}
export function prepareContactCsv(config, existingFields) {
    const parsed = parseContactCsv(config.text, config.delimiter);
    const mapping = config.mapping ?? suggestCsvMapping(parsed.headers, existingFields, config.kind);
    const columns = new Set(), targets = new Set(), fields = existingFields.map(field => ({ ...field }));
    const addedFields = [], resolved = new Map();
    for (const entry of mapping) {
        if (!Number.isInteger(entry.column) || entry.column < 0 || entry.column >= parsed.headers.length || columns.has(entry.column))
            fail("CONTACTS_CSV_MAPPING");
        columns.add(entry.column);
        if (entry.target === "ignore")
            continue;
        if (targets.has(entry.target))
            fail("CONTACTS_CSV_MAPPING");
        targets.add(entry.target);
        let target = entry.target;
        if (target.startsWith("builtin:")) {
            const key = target.slice(8), definitions = { email: ["E-Mail", "email", 1000], phone: ["Telefon", "phone", 1001], birthDate: ["Geburtsdatum", "date", 1002] };
            const definition = definitions[key];
            if (!definition)
                fail("CONTACTS_CSV_MAPPING");
            let field = fields.find(field => field.builtin === key);
            if (!field) {
                field = { id: config.importId.slice(0, -4) + definition[2].toString(16).padStart(4, "0"), label: definition[0], type: definition[1], builtin: key, spacing: 16 };
                fields.push(field);
                addedFields.push(field);
            }
            target = `field:${field.id}`;
        }
        else if (target.startsWith("new:")) {
            if (target !== `new:${entry.column}`)
                fail("CONTACTS_CSV_MAPPING");
            const field = { id: config.importId.slice(0, -4) + entry.column.toString(16).padStart(4, "0"), label: parsed.headers[entry.column].slice(0, 80), type: "text", spacing: 16 };
            fields.push(field);
            addedFields.push(field);
            target = `field:${field.id}`;
        }
        if (target.startsWith("field:")) {
            if (!fields.some(field => field.id === target.slice(6)))
                fail("CONTACTS_CSV_MAPPING");
        }
        else if (!(config.kind === "PERSON" ? ["firstName", "lastName", "displayName"] : ["name"]).includes(target))
            fail("CONTACTS_CSV_MAPPING");
        if ([...resolved.values()].includes(target))
            fail("CONTACTS_CSV_MAPPING");
        resolved.set(entry.column, target);
    }
    if (new Set(fields.map(field => field.id)).size !== fields.length || fields.length > 80)
        fail("CONTACTS_CSV_MAPPING");
    const rows = parsed.records.map((cells, index) => {
        let firstName = "", lastName = "", name = "", fullName = "", error = "";
        const values = {};
        for (const [column, target] of resolved) {
            const value = cells[column].trim();
            if (target === "firstName")
                firstName = value;
            else if (target === "lastName")
                lastName = value;
            else if (target === "displayName")
                fullName = value;
            else if (target === "name")
                name = value;
            else {
                const field = fields.find(field => field.id === target.slice(6));
                try {
                    values[field.id] = typedValue(value, field);
                }
                catch (issue) {
                    error = `${field.label}: ${issue.message}`;
                }
            }
        }
        if (config.kind === "PERSON" && !firstName && !lastName)
            firstName = fullName;
        const displayName = config.kind === "PERSON" ? [firstName, lastName].filter(Boolean).join(" ") : name;
        if (!displayName)
            error = "Name fehlt";
        if (firstName.length > 120 || lastName.length > 120 || name.length > 240)
            error = "Name zu lang";
        return { row: index + 1, cells, firstName, lastName, name, displayName, values, error, possibleDuplicate: false };
    });
    return { headers: parsed.headers, delimiter: parsed.delimiter, mapping, fields, addedFields, rows };
}
