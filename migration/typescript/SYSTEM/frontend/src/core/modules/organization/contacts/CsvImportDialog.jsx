import { useRef, useState } from "react";
import Modal from "./ContactDialog.jsx";
import { errorText, hasValue } from "./contactPresentation.js";

export default function CsvImportDialog({ api, groups, onClose, onBusy, onImported }) {
  const [groupId, setGroupId] = useState(groups.find(group => group.baseKind === "GUEST")?.id || groups[0]?.id || "new");
  const [newGroupName, setNewGroupName] = useState("Gast"), [kind, setKind] = useState("PERSON");
  const [delimiter, setDelimiter] = useState("auto"), [fileName, setFileName] = useState(""), [text, setText] = useState("");
  const [importId, setImportId] = useState(() => crypto.randomUUID()), [mapping, setMapping] = useState();
  const [preview, setPreview] = useState(null), [reviewed, setReviewed] = useState(null), [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [limit, setLimit] = useState(20);
  const [encoding, setEncoding] = useState(""), [reading, setReading] = useState(false);
  const fileInput = useRef(null), previewSequence = useRef(0);
  const fields = groups.find(group => group.id === groupId)?.template.fields || [];
  const reset = () => { previewSequence.current++; setPreview(null); setReviewed(null); setMapping(undefined); setSelected([]); setError(""); };
  function payload(overrides = {}) {
    return { importId, text, delimiter, kind, ...(groupId === "new" ? { newGroupName } : { groupId }), ...(mapping ? { mapping } : {}), ...overrides };
  }
  async function loadPreview(overrides = {}) {
    const sequence = ++previewSequence.current;
    setReading(true); setError(""); setReviewed(null);
    const input = payload(overrides);
    try {
      const result = await api.previewCsv(input);
      if (sequence !== previewSequence.current) return;
      setPreview(result); setMapping(result.mapping); setReviewed({ ...input, mapping: result.mapping, expectedTemplateRevision: result.templateRevision });
      setSelected(result.rows.filter(row => !row.error && !row.possibleDuplicate).map(row => row.row)); setLimit(20);
    } catch (issue) { if (sequence === previewSequence.current) setError(errorText(issue)); }
    finally { if (sequence === previewSequence.current) setReading(false); }
  }
  async function chooseFile(event) {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
    reset(); setText(""); setFileName(""); setReading(true);
    try {
      if (file.size > 500000) throw { code: "CONTACTS_CSV_SIZE" };
      const bytes = await file.arrayBuffer();
      let decoded, detected = "UTF-8";
      try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { decoded = new TextDecoder("windows-1252").decode(bytes); detected = "Windows-1252"; }
      const nextId = crypto.randomUUID(); setImportId(nextId); setEncoding(detected); setText(decoded); setFileName(file.name);
      await loadPreview({ text: decoded, importId: nextId, mapping: undefined });
    } catch (issue) { setError(errorText(issue)); }
    finally { setReading(false); }
  }
  return <Modal title="CSV importieren" onClose={onClose} busy={busy}>
    <div className="bc-csv-import">
      <fieldset disabled={busy || reading} className="bc-csv-settings">
        <label>Zielgruppe<select value={groupId} onChange={event => { setGroupId(event.target.value); reset(); }}>
          {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}<option value="new">Neue Gruppe …</option>
        </select></label>
        {groupId === "new" && <label>Neue Gruppe<input value={newGroupName} maxLength={80} onChange={event => { setNewGroupName(event.target.value); reset(); }} /><small>Neue Gruppen starten ohne Benutzerzugang.</small></label>}
        <div className="bc-csv-two"><label>Kontaktart<select value={kind} onChange={event => { setKind(event.target.value); reset(); }}>
          <option value="PERSON">Personen</option><option value="FAMILY">Familien</option><option value="ORGANIZATION">Unternehmen / Organisationen</option>
        </select></label><label>Trennzeichen<select value={delimiter} onChange={event => { setDelimiter(event.target.value); reset(); }}>
          <option value="auto">Automatisch</option><option value=";">Semikolon</option><option value=",">Komma</option><option value={"\t"}>Tabulator</option>
        </select></label></div>
        <input ref={fileInput} hidden aria-label="CSV-Datei" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" onChange={chooseFile} />
        <button type="button" className="bc-csv-file" onClick={() => fileInput.current.click()}>{fileName || "CSV-Datei auswählen"}</button>
        <p className="bc-hint">Kopfzeile erforderlich · bis 500 Kontakte / 500 KB{encoding ? ` · ${encoding}` : ""}</p>
        {!text && <a className="bc-csv-example" download="Kontakte-Beispiel.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFFVorname;Nachname;E-Mail;Telefon\r\nAnna;Beispiel;anna@example.test;089 123456\r\n')}`}>Beispieldatei herunterladen</a>}
        {preview && <section className="bc-csv-mapping" aria-label="Spalten zuordnen"><h3>Spalten zuordnen</h3>
          {preview.headers.map((header, column) => <label key={column}><span>{header}</span><select aria-label={`Spalte ${column + 1}: ${header}`} value={mapping?.find(item => item.column === column)?.target || "ignore"}
            onChange={event => { setMapping(previous => [...(previous || []).filter(item => item.column !== column), { column, target: event.target.value }].sort((a, b) => a.column - b.column)); setReviewed(null); setSelected([]); }}>
            <option value="ignore">Nicht übernehmen</option>
            {kind === "PERSON" ? <><option value="firstName">Vorname</option><option value="lastName">Nachname</option><option value="displayName">Vollständiger Name</option></> : <option value="name">Name</option>}
            {fields.map(field => <option key={field.id} value={`field:${field.id}`}>{field.label}</option>)}
            {[["email", "E-Mail"], ["phone", "Telefon"], ["birthDate", "Geburtsdatum"]].filter(([key]) => !fields.some(field => field.builtin === key)).map(([key, label]) => <option key={key} value={`builtin:${key}`}>{label}</option>)}
            <option value={`new:${column}`}>Neues Feld: {header}</option>
          </select></label>)}
        </section>}
        {text && (!reviewed || reading) && <button className="bc-primary" type="button" disabled={reading || groupId === "new" && !newGroupName.trim()} onClick={() => loadPreview()}>{reading ? "Wird geprüft …" : "Vorschau aktualisieren"}</button>}
      </fieldset>
      {reading && <p role="status" className="bc-hint">Datei wird geprüft …</p>}
      {error && <p role="alert" className="bc-error">{error}</p>}
      {preview && reviewed && <section aria-label="Importvorschau" className="bc-csv-review">
        <h3>{preview.rows.length} {preview.rows.length === 1 ? "Datensatz" : "Datensätze"} · {selected.length} ausgewählt</h3>
        {preview.addedFields.length > 0 && <p className="bc-hint">Neue Felder für die gesamte Gruppe: {preview.addedFields.map(field => field.label).join(", ")}.</p>}
        {mapping?.some(item => item.target === "ignore") && <p className="bc-hint">Nicht zugeordnete Spalten werden ausgelassen.</p>}
        {preview.rows.some(row => row.possibleDuplicate) && <p className="bc-hint">Mögliche Namens- oder E-Mail-Treffer sind zunächst abgewählt. Bei Bedarf kannst du sie ausdrücklich als neue Kontakte anlegen.</p>}
        <div className="bc-csv-selection"><button disabled={busy} onClick={() => setSelected(preview.rows.filter(row => !row.error && !row.possibleDuplicate).map(row => row.row))}>Ohne Treffer auswählen</button><button disabled={busy} onClick={() => setSelected([])}>Auswahl leeren</button></div>
        <div className="bc-csv-rows">{preview.rows.slice(0, limit).map(row => <label key={row.row} className="bc-csv-row">
          <input type="checkbox" aria-label={`Datensatz ${row.row} importieren`} disabled={busy || Boolean(row.error)} checked={selected.includes(row.row)} onChange={event => setSelected(previous => event.target.checked ? [...previous, row.row] : previous.filter(id => id !== row.row))} />
          <span><strong>{row.displayName || `Datensatz ${row.row}`}</strong><small className={row.error ? "bc-csv-invalid" : ""}>{row.error || (row.possibleDuplicate ? "Möglicher Treffer – wird als neuer Kontakt angelegt" : "Bereit")}</small>
            <details><summary>Felder ansehen</summary>{preview.fields.filter(field => hasValue(row.values[field.id])).map(field => <small key={field.id}>{field.label}: {typeof row.values[field.id] === "boolean" ? row.values[field.id] ? "Ja" : "Nein" : String(row.values[field.id])}</small>)}</details>
          </span>
        </label>)}</div>
        {preview.rows.length > limit && <button className="bc-load-more" disabled={busy} onClick={() => setLimit(previous => previous + 50)}>Weitere Zeilen anzeigen</button>}
        <p className="bc-hint">Vorhandene Kontakte bleiben unverändert. Es werden keine Accounts angelegt oder Rechte vergeben.</p>
        <button className="bc-primary bc-csv-submit" disabled={busy || !selected.length} onClick={async () => {
          setBusy(true); onBusy(true); setError("");
          try { const result = await api.importCsv({ ...reviewed, selectedRows: [...selected].sort((a, b) => a - b) }); await onImported(result); }
          catch (issue) { setError(errorText(issue)); }
          finally { setBusy(false); onBusy(false); }
        }}>{busy ? "Wird importiert …" : `${selected.length} ${selected.length === 1 ? "Kontakt importieren" : "Kontakte importieren"}`}</button>
      </section>}
    </div>
  </Modal>;
}
